/**
 * @file job-queue-feature.module.spec.ts
 * @description Verifies worker registration, delivery tracing, job dispositions, and failure reporting.
 */

import { context, propagation, SpanKind, trace, TraceFlags } from '@opentelemetry/api';
import { core, node, tracing } from '@opentelemetry/sdk-node';
import type { Db, JobResult, PgBoss, Job as PgBossJob, QueueResult, WorkOptions } from 'pg-boss';
import type { JobQueueDatabaseAdapter } from 'src/core/job-queue/adapter/job-queue-database.adapter';
import { JOB_QUEUE_DEAD_LETTER, JOB_QUEUE_DEAD_LETTER_REDRIVE } from 'src/core/job-queue/dead-letter-queue.constant';
import type { IJobConsumer } from 'src/core/job-queue/job-consumer.interface';
import { JobQueueFeatureModule } from 'src/core/job-queue/job-queue-feature.module';
import { JobQueueWorkerProfile } from 'src/core/job-queue/job-queue-worker-profile.enum';
import type { Job } from 'src/core/job-queue/job.type';
import type { IErrorReporterPort } from 'src/core/observability/error-reporter';
import {
    DependencyUnavailableException,
    InvalidInputException,
    SystemException,
    TerminalJobException,
} from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('JobQueueFeatureModule', () => {
    /**
     * Worker callback variants installed at the pg-boss boundary.
     */
    type Worker =
        | ((jobs: PgBossJob<Job>[]) => Promise<JobResult<Error>[]>)
        | ((jobs: PgBossJob<Job>[], transaction: Db) => Promise<void>);

    let /**
         * Detects any attempt to create a queue.
         */
        createQueue: Mock<PgBoss['createQueue']>,
        /**
         * Supplies persisted queue configuration.
         */
        getQueue: Mock<PgBoss['getQueue']>,
        /**
         * Detects any attempt to change a queue.
         */
        updateQueue: Mock<PgBoss['updateQueue']>,
        /**
         * Captures the options and callback given to the worker runtime.
         */
        work: Mock<(name: string, options: WorkOptions, worker: Worker) => Promise<string>>,
        /**
         * Records unexpected or terminal consumer failures.
         */
        report: Mock<IErrorReporterPort['report']>,
        /**
         * Invokes the consumer for each delivered record.
         */
        consume: Mock<IJobConsumer['consume']>,
        /**
         * Simulated pg-boss transaction handle.
         */
        transaction: Db,
        /**
         * Captures the transaction supplied to application work.
         */
        runInTransactionContext: Mock<(transaction: Db, work: () => Promise<void>) => Promise<void>>;

    /**
     * Creates a worker feature with one consumer and isolated runtime dependencies.
     *
     * @param overrides Consumer settings specific to the test
     * @returns Feature provider whose lifecycle hook registers the worker
     */
    function createFeature(overrides: Partial<IJobConsumer> = {}): JobQueueFeatureModule {
        return new JobQueueFeatureModule(
            { createQueue, getQueue, updateQueue, work } as unknown as PgBoss,
            { runInTransactionContext } as unknown as JobQueueDatabaseAdapter,
            { report },
            [
                {
                    name: 'email',
                    transactional: false,
                    workerOptions: { profile: JobQueueWorkerProfile.CRITICAL, localConcurrency: 1, batchSize: 1 },
                    consume,
                    ...overrides,
                },
            ],
        );
    }

    /**
     * Builds the worker-visible job envelope for an attempt.
     *
     * @param id Physical job identifier
     * @returns Claimed job with logical delivery data
     */
    function createJob(id: string): PgBossJob<Job> {
        return {
            id,
            name: 'email',
            data: { aggregateId: 'account', deliveryId: `delivery-${id}` },
            expireInSeconds: 60,
            heartbeatSeconds: null,
            retryCount: 0,
            signal: new AbortController().signal,
        };
    }

    /**
     * Supplies the settings observed after queue creation.
     *
     * @param overrides Persisted settings specific to the scenario
     * @returns Queue metadata returned by pg-boss
     */
    function createQueueResult(overrides: Readonly<Partial<QueueResult>> = {}): QueueResult {
        return {
            name: 'email',
            policy: 'standard',
            partition: false,
            retryLimit: 10,
            retryDelay: 15,
            retryBackoff: true,
            notify: true,
            deadLetter: JOB_QUEUE_DEAD_LETTER,
            deferredCount: 0,
            blockedCount: 0,
            queuedCount: 0,
            readyCount: 0,
            activeCount: 0,
            failedCount: 0,
            totalCount: 0,
            completedDelta: 0,
            failedDelta: 0,
            createdDelta: 0,
            deltaSeconds: null,
            deltaOn: null,
            waitBins: null,
            runBins: null,
            readyOldestSeconds: null,
            table: 'job',
            paused: false,
            pausedOn: null,
            createdOn: new Date('2026-01-01T00:00:00Z'),
            updatedOn: new Date('2026-01-01T00:00:00Z'),
            singletonsActive: null,
            ...overrides,
        };
    }

    beforeEach(() => {
        createQueue = vi.fn<PgBoss['createQueue']>().mockResolvedValue(undefined);
        getQueue = vi.fn<PgBoss['getQueue']>().mockResolvedValue(createQueueResult());
        updateQueue = vi.fn<PgBoss['updateQueue']>().mockResolvedValue(undefined);
        work = vi
            .fn<(name: string, options: WorkOptions, worker: Worker) => Promise<string>>()
            .mockResolvedValue('worker');
        report = vi.fn<IErrorReporterPort['report']>();
        consume = vi.fn<IJobConsumer['consume']>().mockResolvedValue(undefined);
        transaction = { executeSql: vi.fn<Db['executeSql']>() };
        runInTransactionContext = vi.fn<(transaction: Db, work: () => Promise<void>) => Promise<void>>(
            (_transaction, work) => work(),
        );
    });

    describe('startup', () => {
        it('verifies an exclusive queue with dead-letter routing disabled before its worker starts', async () => {
            const queue = createQueueResult({ name: JOB_QUEUE_DEAD_LETTER_REDRIVE, policy: 'exclusive' });
            delete queue.deadLetter;
            getQueue.mockResolvedValueOnce(queue);

            const feature = createFeature({
                name: JOB_QUEUE_DEAD_LETTER_REDRIVE,
                queueOptions: { policy: 'exclusive', disableDeadLetter: true },
            });
            await feature.onModuleInit();

            expect(work).not.toHaveBeenCalled();

            await feature.onApplicationBootstrap();

            expect(getQueue).toHaveBeenCalledExactlyOnceWith(JOB_QUEUE_DEAD_LETTER_REDRIVE);
            expect(createQueue).not.toHaveBeenCalled();
            expect(updateQueue).not.toHaveBeenCalled();
            expect(work).toHaveBeenCalledTimes(1);
        });

        it.each([null, { policy: 'exclusive' }, { partition: true }, { retryLimit: 1 }, { notify: false }] as const)(
            'rejects a missing or incompatible queue without writing or starting workers (%j)',
            async (overrides) => {
                getQueue.mockResolvedValueOnce(overrides === null ? null : createQueueResult(overrides));

                await expect(createFeature().onModuleInit()).rejects.toThrow(SystemException);

                expect(createQueue).not.toHaveBeenCalled();
                expect(updateQueue).not.toHaveBeenCalled();
                expect(work).not.toHaveBeenCalled();
                expect(report).toHaveBeenCalledExactlyOnceWith(expect.any(SystemException), {
                    class: JobQueueFeatureModule.name,
                    method: 'onModuleInit',
                });
            },
        );

        it.each([
            [JobQueueWorkerProfile.CRITICAL, 31],
            [JobQueueWorkerProfile.HIGH, 61],
            [JobQueueWorkerProfile.MEDIUM, 127],
            [JobQueueWorkerProfile.LOW, 251],
        ])('registers profile %s with its polling fallback', async (profile, notifyPollingIntervalSeconds) => {
            await createFeature({
                workerOptions: { profile, localConcurrency: 2, batchSize: 3 },
            }).onApplicationBootstrap();

            expect(work).toHaveBeenCalledExactlyOnceWith(
                'email',
                {
                    notifyPollingIntervalSeconds,
                    localConcurrency: 2,
                    batchSize: 3,
                    perJobResults: true,
                },
                expect.any(Function),
            );
        });

        it.each([
            { name: JOB_QUEUE_DEAD_LETTER },
            {
                transactional: true,
                workerOptions: { profile: JobQueueWorkerProfile.CRITICAL, localConcurrency: 1, batchSize: 2 },
            },
        ])('rejects an invalid worker configuration before checking the queue (%j)', async (overrides) => {
            await expect(createFeature(overrides).onModuleInit()).rejects.toThrow(SystemException);
            expect(getQueue).not.toHaveBeenCalled();
            expect(createQueue).not.toHaveBeenCalled();
            expect(work).not.toHaveBeenCalled();
            expect(report).toHaveBeenCalledExactlyOnceWith(expect.any(SystemException), {
                class: JobQueueFeatureModule.name,
                method: 'onModuleInit',
            });
        });

        it.each([
            new DependencyUnavailableException(),
            Object.assign(new Error('Connection lost.'), { code: 'ECONNRESET' }),
        ])(
            'propagates an outage during queue verification without registering a worker or reporting it again (%s)',
            async (error) => {
                getQueue.mockRejectedValueOnce(error);

                await expect(createFeature().onModuleInit()).rejects.toBe(error);
                expect(work).not.toHaveBeenCalled();
                expect(report).not.toHaveBeenCalled();
            },
        );
    });

    describe('nontransactional worker', () => {
        /**
         * Retrieves the per-job result callback registered for this group.
         *
         * @returns Callback invoked by a nontransactional worker
         */
        function getWorker(): (jobs: PgBossJob<Job>[]) => Promise<JobResult<Error>[]> {
            const handler = work.mock.calls[0]?.[2] as
                ((jobs: PgBossJob<Job>[]) => Promise<JobResult<Error>[]>) | undefined;

            expect(handler).toBeDefined();

            return handler!;
        }

        it('completes delivery and links its consumer span to the persisted producer context', async () => {
            const exporter = new tracing.InMemorySpanExporter(),
                provider = new node.NodeTracerProvider({
                    sampler: new tracing.AlwaysOnSampler(),
                    spanProcessors: [new tracing.SimpleSpanProcessor(exporter)],
                }),
                producerTraceId = '12345678901234567890123456789012',
                producerSpanId = '1234567890123456',
                claimed = createJob('first'),
                job = {
                    ...claimed,
                    data: { ...claimed.data, traceparent: `00-${producerTraceId}-${producerSpanId}-01` },
                } as const;

            provider.register({ propagator: new core.W3CTraceContextPropagator() });

            try {
                await createFeature().onApplicationBootstrap();

                await expect(getWorker()([job])).resolves.toEqual([{ id: job.id, status: 'completed' }]);

                expect(consume).toHaveBeenCalledExactlyOnceWith(job.data);
                expect(report).not.toHaveBeenCalled();
                expect(exporter.getFinishedSpans()).toMatchObject([
                    {
                        name: 'consume email',
                        kind: SpanKind.CONSUMER,
                        links: [
                            {
                                context: {
                                    traceId: producerTraceId,
                                    spanId: producerSpanId,
                                    traceFlags: TraceFlags.SAMPLED,
                                },
                            },
                        ],
                    },
                ]);
            } finally {
                context.disable();
                propagation.disable();
                trace.disable();
                await provider.shutdown();
            }
        });

        it.each([new DependencyUnavailableException(), new InvalidInputException('Invalid input.')])(
            'returns a failed result without reporting an already handled error (%s)',
            async (error) => {
                consume.mockRejectedValueOnce(error);
                await createFeature().onApplicationBootstrap();

                await expect(getWorker()([createJob('first')])).resolves.toEqual([
                    { id: 'first', status: 'failed', output: error },
                ]);
                expect(report).not.toHaveBeenCalled();
            },
        );

        it.each([
            {
                error: new SystemException('Unexpected system failure.', {
                    context: { class: 'JobQueueFeatureModuleSpec', method: 'consume' },
                }),
                status: 'failed',
            },
            { error: new Error('Unexpected runtime failure.'), status: 'failed' },
            { error: Object.assign(new Error('Connection lost.'), { code: 'ECONNRESET' }), status: 'failed' },
            {
                error: new TerminalJobException('Permanent failure.', {
                    context: { class: 'JobQueueFeatureModuleSpec', method: 'consume' },
                }),
                status: 'deadletter',
            },
        ])('returns $status and reports $error with delivery correlation', async ({ error, status }) => {
            consume.mockRejectedValueOnce(error);
            await createFeature().onApplicationBootstrap();

            await expect(getWorker()([createJob('first')])).resolves.toEqual([{ id: 'first', status, output: error }]);
            expect(report).toHaveBeenCalledExactlyOnceWith(error, {
                class: JobQueueFeatureModule.name,
                method: 'consume',
                data: { queueName: 'email', jobId: 'first', aggregateId: 'account', deliveryId: 'delivery-first' },
            });
        });

        it('waits for an active job and continues the batch after a failed attempt', async () => {
            let complete!: () => void;

            const active = new Promise<void>((resolve) => {
                    complete = resolve;
                }),
                failure = new DependencyUnavailableException();

            consume.mockReturnValueOnce(active).mockRejectedValueOnce(failure);
            await createFeature().onApplicationBootstrap();

            const first = createJob('first'),
                result = getWorker()([first, createJob('second'), createJob('third')]);

            try {
                expect(consume).toHaveBeenCalledExactlyOnceWith(first.data);
            } finally {
                complete();
            }

            await expect(result).resolves.toEqual([
                { id: 'first', status: 'completed' },
                { id: 'second', status: 'failed', output: failure },
                { id: 'third', status: 'completed' },
            ]);
        });
    });

    describe('transactional worker', () => {
        it('passes the transaction through and propagates terminal failures to pg-boss', async () => {
            const error = new TerminalJobException('Permanent failure.', {
                context: { class: 'JobQueueFeatureModuleSpec', method: 'consume' },
            });
            consume.mockRejectedValueOnce(error);
            await createFeature({ transactional: true }).onApplicationBootstrap();

            expect(work).toHaveBeenCalledExactlyOnceWith(
                'email',
                {
                    notifyPollingIntervalSeconds: 31,
                    localConcurrency: 1,
                    batchSize: 1,
                    transactional: true,
                },
                expect.any(Function),
            );

            const handler = work.mock.calls[0]![2],
                job = createJob('first');

            await expect(handler([job], transaction)).rejects.toBe(error);
            expect(runInTransactionContext).toHaveBeenCalledExactlyOnceWith(transaction, expect.any(Function));
            expect(consume).toHaveBeenCalledExactlyOnceWith(job.data);
        });
    });
});
