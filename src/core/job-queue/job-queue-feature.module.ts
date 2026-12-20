/**
 * @file job-queue-feature.module.ts
 * @description Registers feature consumers and starts their pg-boss workers.
 */

import { Inject, Module, OnApplicationBootstrap, OnModuleInit } from '@nestjs/common';
import { PgBoss, type JobResult, type Job as PgBossJob } from 'pg-boss';
import { isDatabaseUnavailable } from 'src/core/database';
import { JobQueueDatabaseAdapter } from 'src/core/job-queue/adapter/job-queue-database.adapter';
import { JOB_QUEUE_DEAD_LETTER } from 'src/core/job-queue/dead-letter-queue.constant';
import type { IJobConsumer } from 'src/core/job-queue/job-consumer.interface';
import { TOKEN_JOB_QUEUE_CLIENT } from 'src/core/job-queue/job-queue-client.token';
import { JOB_QUEUE_PROVISION_DEFAULT_OPTIONS } from 'src/core/job-queue/job-queue-provision-options';
import { verifyJobQueue } from 'src/core/job-queue/job-queue-provisioner';
import { JobQueueWorkerProfile } from 'src/core/job-queue/job-queue-worker-profile.enum';
import { runInJobConsumerSpan } from 'src/core/job-queue/job-trace-context';
import { Job } from 'src/core/job-queue/job.type';
import { TOKEN_ERROR_REPORTER_PORT, type IErrorReporterPort } from 'src/core/observability/error-reporter';
import { ExceptionKind, SystemException, isAppException, isExceptionOfKind, toError } from 'src/shared/exception';

/**
 * Maps workload profiles to pg-boss backstop polling, including listener outages.
 */
const JOB_QUEUE_POLLING_CADENCE = {
    [JobQueueWorkerProfile.CRITICAL]: { notifyPollingIntervalSeconds: 31 },
    [JobQueueWorkerProfile.HIGH]: { notifyPollingIntervalSeconds: 61 },
    [JobQueueWorkerProfile.MEDIUM]: { notifyPollingIntervalSeconds: 127 },
    [JobQueueWorkerProfile.LOW]: { notifyPollingIntervalSeconds: 251 },
} as const satisfies Readonly<Record<JobQueueWorkerProfile, { readonly notifyPollingIntervalSeconds: number }>>;

/**
 * Selects actionable taxonomy failures without coupling worker reporting to HTTP statuses.
 */
const REPORT_CONSUMER_FAILURE_BY_KIND = {
    [ExceptionKind.RESOURCE_NOT_FOUND]: false,
    [ExceptionKind.RESOURCE_CONFLICT]: false,
    [ExceptionKind.UNAUTHENTICATED]: false,
    [ExceptionKind.ACCESS_DENIED]: false,
    [ExceptionKind.INVALID_INPUT]: false,
    [ExceptionKind.RATE_LIMITED]: false,
    [ExceptionKind.DEPENDENCY_UNAVAILABLE]: false,
    [ExceptionKind.SYSTEM]: true,
    [ExceptionKind.TERMINAL_JOB]: true,
} as const satisfies Readonly<Record<ExceptionKind, boolean>>;

/**
 * Identifies the {@link IJobConsumer} instances registered by a feature module.
 */
export const TOKEN_FEATURE_CONSUMERS = Symbol();

/**
 * Verifies provisioned queues and runs workers for a feature's consumers.
 */
@Module({})
export class JobQueueFeatureModule implements OnModuleInit, OnApplicationBootstrap {
    /**
     * Initializes the module with the registered consumers and worker dependencies.
     *
     * @param boss Shared pg-boss client
     * @param jobQueueDatabaseAdapter Bridges transactional workers into the database context
     * @param errorReporterPort Reports actionable consumer failures
     * @param consumers Consumers registered by the feature
     */
    constructor(
        @Inject(TOKEN_JOB_QUEUE_CLIENT) private readonly boss: PgBoss,
        private readonly jobQueueDatabaseAdapter: JobQueueDatabaseAdapter,
        @Inject(TOKEN_ERROR_REPORTER_PORT) private readonly errorReporterPort: IErrorReporterPort,
        @Inject(TOKEN_FEATURE_CONSUMERS) private readonly consumers: readonly IJobConsumer[],
    ) {}

    /**
     * Checks each feature queue before Nest starts any workers at application bootstrap.
     */
    async onModuleInit() {
        for (const consumer of this.consumers) {
            try {
                if (consumer.transactional && consumer.workerOptions.batchSize !== 1) {
                    throw new SystemException('Transactional consumers require batchSize: 1.', {
                        context: { class: this.constructor.name, method: this.onModuleInit.name },
                    });
                }

                if (consumer.name === JOB_QUEUE_DEAD_LETTER) {
                    throw new SystemException('The shared dead-letter queue cannot register a worker.', {
                        context: { class: this.constructor.name, method: this.onModuleInit.name },
                    });
                }

                await verifyJobQueue(this.boss, consumer.name, {
                    policy: consumer.queueOptions?.policy ?? JOB_QUEUE_PROVISION_DEFAULT_OPTIONS.policy,
                    disableDeadLetter:
                        consumer.queueOptions?.disableDeadLetter ??
                        JOB_QUEUE_PROVISION_DEFAULT_OPTIONS.disableDeadLetter,
                    notify: JOB_QUEUE_PROVISION_DEFAULT_OPTIONS.notify,
                });
            } catch (error) {
                if (!isExceptionOfKind(error, ExceptionKind.DEPENDENCY_UNAVAILABLE) && !isDatabaseUnavailable(error)) {
                    this.errorReporterPort.report(error, {
                        class: this.constructor.name,
                        method: this.onModuleInit.name,
                    });
                }

                throw error;
            }
        }
    }

    /**
     * Starts each verified worker in its declared transaction mode.
     */
    async onApplicationBootstrap() {
        for (const consumer of this.consumers) {
            const options = {
                batchSize: consumer.workerOptions.batchSize,
                ...JOB_QUEUE_POLLING_CADENCE[consumer.workerOptions.profile],
                localConcurrency: consumer.workerOptions.localConcurrency,
            } as const;

            if (consumer.transactional) {
                // pg-boss forbids perJobResults with transactional workers. Propagate every failure,
                // including TerminalJobException, so consumer writes roll back before normal retries.
                // Exhausted retries still follow the configured DLQ routing. Returning a deadletter
                // result here would instead count as success and commit the consumer's writes.
                const transactionalOptions = {
                    ...options,
                    transactional: true,
                } as const;

                await this.boss.work<Job, void, typeof transactionalOptions>(
                    consumer.name,
                    transactionalOptions,
                    (jobs, transaction) =>
                        this.jobQueueDatabaseAdapter.runInTransactionContext(transaction, () =>
                            this.consume(consumer, jobs),
                        ),
                );
            } else {
                const nonTransactionalOptions = { ...options, perJobResults: true } as const;

                await this.boss.work<Job, Error, typeof nonTransactionalOptions>(
                    consumer.name,
                    nonTransactionalOptions,
                    (jobs) => this.consumeWithResults(consumer, jobs),
                );
            }
        }
    }

    /**
     * Settles non-transactional work individually, bypassing retries only for explicit terminal failures.
     *
     * @param consumer Registered non-transactional consumer
     * @param jobs Claimed pg-boss jobs
     * @returns Completion, retry, or terminal failure dispositions for pg-boss to persist
     */
    private async consumeWithResults(
        consumer: IJobConsumer,
        jobs: readonly PgBossJob<Job>[],
    ): Promise<JobResult<Error>[]> {
        const results: JobResult<Error>[] = [];

        for (const job of jobs) {
            try {
                await this.consume(consumer, [job]);
                results.push({ id: job.id, status: 'completed' });
            } catch (error) {
                results.push({
                    id: job.id,
                    status: isExceptionOfKind(error, ExceptionKind.TERMINAL_JOB) ? 'deadletter' : 'failed',
                    output: toError(error),
                });
            }
        }

        return results;
    }

    /**
     * Traces and reports claimed deliveries before propagating failures to worker settlement.
     *
     * @param consumer Registered job consumer
     * @param jobs Claimed pg-boss jobs
     */
    private async consume(consumer: IJobConsumer, jobs: readonly PgBossJob<Job>[]) {
        for (const job of jobs) {
            const { id, data } = job;

            await runInJobConsumerSpan(consumer.name, id, data.deliveryId, data.traceparent, async () => {
                try {
                    await consumer.consume(data);
                } catch (error) {
                    if (!isAppException(error) || REPORT_CONSUMER_FAILURE_BY_KIND[error.kind]) {
                        this.errorReporterPort.report(error, {
                            class: this.constructor.name,
                            method: this.consume.name,
                            data: {
                                jobId: id,
                                queueName: consumer.name,
                                aggregateId: data.aggregateId,
                                deliveryId: data.deliveryId,
                            },
                        });
                    }

                    throw error;
                }
            });
        }
    }
}
