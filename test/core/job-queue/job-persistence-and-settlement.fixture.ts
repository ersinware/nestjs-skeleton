/**
 * @file job-persistence-and-settlement.fixture.ts
 * @description Defines the test consumers and queue identities for job persistence and settlement.
 */

import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { TOKEN_DATABASE_CLIENT, TOKEN_TRANSACTION_PORT, type ITransactionPort } from 'src/core/database';
import { JobQueueWorkerProfile, type IJobConsumer, type Job } from 'src/core/job-queue';
import { TOKEN_JOB_QUEUE_WRITER_PORT, type IJobQueueWriterPort } from 'src/core/job-queue/port/job-queue-writer.port';
import { DependencyUnavailableException, SystemException, TerminalJobException } from 'src/shared/exception';

/**
 * Queue consumed inside the pg-boss transaction.
 */
export const PROBE_QUEUE = 'test.transactional-consumer.probe.queue.v1';

/**
 * Queue receiving jobs from the probe transaction.
 */
export const CHILD_QUEUE = 'test.transactional-consumer.child.queue.v1';

/**
 * Aggregate identifier that triggers probe rollback.
 */
export const FAILURE_AGGREGATE_ID = 'fail-after-inner-transaction';

/**
 * Non-transactional queue used to verify real retry and terminal settlement.
 */
export const SETTLEMENT_QUEUE = 'test.consumer.settlement.queue.v1';

/**
 * Exercises application writes and child jobs inside a transactional worker.
 */
@Injectable()
export class TransactionalProbeConsumer implements IJobConsumer {
    /**
     * Queue handled by the probe.
     */
    readonly name = PROBE_QUEUE;

    /**
     * Runs probe effects and job completion in one transaction.
     */
    readonly transactional = true;

    /**
     * Preserves single-job transactions and prompt probe delivery.
     */
    readonly workerOptions = { profile: JobQueueWorkerProfile.CRITICAL, localConcurrency: 3, batchSize: 1 } as const;

    /**
     * Initializes the probe with the transaction-aware dependencies under test.
     *
     * @param database Primary database proxy that must select the pg-boss transaction.
     * @param transactionPort Application transaction boundary that explicitly joins the ambient transaction.
     * @param jobQueueWriterPort Child-job writer that must enqueue through the same transaction.
     */
    constructor(
        @Inject(TOKEN_DATABASE_CLIENT) private readonly database: NodePgDatabase,
        @Inject(TOKEN_TRANSACTION_PORT) private readonly transactionPort: ITransactionPort,
        @Inject(TOKEN_JOB_QUEUE_WRITER_PORT) private readonly jobQueueWriterPort: IJobQueueWriterPort,
    ) {}

    /**
     * Persists one probe row and one child job, then optionally fails the outer worker transaction.
     *
     * @param job Probe job.
     */
    async consume(job: Job) {
        await this.transactionPort.join(async () => {
            await this.database.execute(sql`
                INSERT INTO public.job_queue_transaction_probe (id)
                VALUES (${job.deliveryId})
            `);
            await this.jobQueueWriterPort.enqueue([
                {
                    deliveryId: job.deliveryId,
                    aggregateId: job.aggregateId,
                    queueName: CHILD_QUEUE,
                },
            ]);

            if (job.aggregateId === 'fail-at-commit') {
                // The deferred primary key rejects the duplicate only at outer COMMIT.
                await this.database.execute(sql`
                    INSERT INTO public.job_queue_transaction_probe (id) VALUES (${job.deliveryId})
                `);
            }
        });

        if (job.aggregateId === FAILURE_AGGREGATE_ID) {
            throw new Error('Intentional transactional consumer failure.');
        }

        if (job.aggregateId === 'terminal') {
            throw new TerminalJobException('Intentional transactional terminal failure.', {
                context: { class: this.constructor.name, method: this.consume.name },
            });
        }
    }
}

/**
 * Emits explicit failure kinds through the production worker boundary.
 */
@Injectable()
export class SettlementProbeConsumer implements IJobConsumer {
    /**
     * Queue owned by this test.
     */
    readonly name = SETTLEMENT_QUEUE;

    /**
     * Allows per-job terminal settlement.
     */
    readonly transactional = false;

    /**
     * Preserves independent retry and terminal settlement for each probe delivery.
     */
    readonly workerOptions = { profile: JobQueueWorkerProfile.CRITICAL, localConcurrency: 1, batchSize: 4 } as const;

    /**
     * Produces the failure requested by the test payload.
     *
     * @param job Delivery selecting retry or terminal disposition.
     */
    consume(job: Job) {
        if (job.aggregateId === 'complete') {
            return Promise.resolve();
        }

        if (job.aggregateId === 'terminal') {
            return Promise.reject(
                new TerminalJobException('Intentional terminal failure.', {
                    context: { class: this.constructor.name, method: this.consume.name },
                }),
            );
        }

        if (job.aggregateId === 'dependency-unavailable') {
            return Promise.reject(new DependencyUnavailableException());
        }

        return Promise.reject(
            new SystemException('Intentional retryable failure.', {
                context: { class: this.constructor.name, method: this.consume.name },
            }),
        );
    }
}
