/**
 * @file transactional-consumer.e2e-spec.ts
 * @description Verifies atomic commit and rollback for transactional pg-boss consumers.
 */

import { Inject, Injectable } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { PgBoss } from 'pg-boss';
import { resolveEnvFilePath, validateConfig } from 'src/core/config';
import {
    DatabaseModule,
    TOKEN_DATABASE_CLIENT,
    TOKEN_TRANSACTION_PORT,
    runOutsideDatabaseTransaction,
    type ITransactionPort,
} from 'src/core/database';
import {
    JOB_QUEUE_DEAD_LETTER,
    JOB_QUEUE_DEAD_LETTER_REDRIVE,
    JobQueueModule,
    JobQueueWorkerProfile,
    type IJobConsumer,
    type Job,
} from 'src/core/job-queue';
import { JobQueueDatabaseAdapter } from 'src/core/job-queue/adapter/job-queue-database.adapter';
import { TOKEN_JOB_QUEUE_CLIENT } from 'src/core/job-queue/job-queue-client.token';
import { TOKEN_JOB_QUEUE_WRITER_PORT, type IJobQueueWriterPort } from 'src/core/job-queue/port/job-queue-writer.port';
import { TOKEN_ERROR_REPORTER_PORT, type IErrorReporterPort } from 'src/core/observability/error-reporter';
import { ExceptionKind, SystemException, TerminalJobException } from 'src/shared/exception';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * Queue consumed inside the pg-boss transaction.
 */
const PROBE_QUEUE = 'test.transactional-consumer.probe.queue.v1';

/**
 * Queue receiving jobs from the probe transaction.
 */
const CHILD_QUEUE = 'test.transactional-consumer.child.queue.v1';

/**
 * Aggregate identifier that triggers probe rollback.
 */
const FAILURE_AGGREGATE_ID = 'fail-after-inner-transaction';

/**
 * Exercises application writes and child jobs inside a transactional worker.
 */
@Injectable()
class TransactionalProbeConsumer implements IJobConsumer {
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
     * @param database Primary database proxy that must select the pg-boss transaction
     * @param transactionPort Application transaction boundary that explicitly joins the ambient transaction
     * @param jobQueueWriterPort Child-job writer that must enqueue through the same transaction
     */
    constructor(
        @Inject(TOKEN_DATABASE_CLIENT) private readonly database: NodePgDatabase,
        @Inject(TOKEN_TRANSACTION_PORT) private readonly transactionPort: ITransactionPort,
        @Inject(TOKEN_JOB_QUEUE_WRITER_PORT) private readonly jobQueueWriterPort: IJobQueueWriterPort,
    ) {}

    /**
     * Persists one probe row and one child job, then optionally fails the outer worker transaction.
     *
     * @param job Probe job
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
                // The deferred primary key accepts this statement and fails only at outer COMMIT.
                await this.database.execute(sql`
                    INSERT INTO public.job_queue_transaction_probe (id) VALUES (${job.deliveryId})
                `);
            }
        });

        if (job.aggregateId === FAILURE_AGGREGATE_ID) {
            throw new Error('Intentional transactional consumer failure.');
        }

        if (job.aggregateId === 'terminal') {
            throw new TerminalJobException('Intentional transactional terminal failure.');
        }
    }
}

/**
 * Non-transactional queue used to verify real retry and terminal settlement.
 */
const SETTLEMENT_QUEUE = 'test.consumer.settlement.queue.v1';

/**
 * Emits explicit failure kinds through the production worker boundary.
 */
@Injectable()
class SettlementProbeConsumer implements IJobConsumer {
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
     * @param job Delivery selecting retry or terminal disposition
     */
    consume(job: Job): Promise<void> {
        if (job.aggregateId === 'complete') {
            return Promise.resolve();
        }
        if (job.aggregateId === 'terminal') {
            return Promise.reject(new TerminalJobException('Intentional terminal failure.'));
        }
        return Promise.reject(new SystemException('Intentional retryable failure.'));
    }
}

describe('Transactional pg-boss consumer', () => {
    let module: TestingModule;
    let boss: PgBoss;
    let database: NodePgDatabase;
    let transactionPort: ITransactionPort;

    /**
     * Captures intentional consumer failures.
     */
    const report = vi.fn();

    /**
     * Prevents intentional failures from reaching external telemetry.
     */
    const errorReporterPort: IErrorReporterPort = {
        report,
    };

    beforeAll(async () => {
        const builder = Test.createTestingModule({
            imports: [
                ConfigModule.forRoot({
                    isGlobal: true,
                    envFilePath: resolveEnvFilePath(),
                    validate: validateConfig,
                }),
                DatabaseModule,
                JobQueueModule,
                JobQueueModule.forFeature(
                    [TransactionalProbeConsumer, SettlementProbeConsumer],
                    [DatabaseModule, JobQueueModule],
                ),
            ],
        });

        builder.overrideProvider(TOKEN_ERROR_REPORTER_PORT).useValue(errorReporterPort);
        module = await builder.compile();
        boss = module.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT);
        database = module.get<NodePgDatabase>(TOKEN_DATABASE_CLIENT);
        transactionPort = module.get<ITransactionPort>(TOKEN_TRANSACTION_PORT);

        await boss.deleteQueue(SETTLEMENT_QUEUE);
        await boss.deleteQueue(PROBE_QUEUE);
        await boss.deleteQueue(CHILD_QUEUE);
        await boss.createQueue(CHILD_QUEUE, { policy: 'standard' });
        await database.execute(sql`
            CREATE TABLE IF NOT EXISTS public.job_queue_transaction_probe (
                id text PRIMARY KEY DEFERRABLE INITIALLY DEFERRED
            )
        `);
        await database.execute(sql`TRUNCATE TABLE public.job_queue_transaction_probe`);

        await module.init();
    });

    afterAll(async () => {
        if (!boss || !database || !module) {
            return;
        }

        await boss.offWork(SETTLEMENT_QUEUE);
        await boss.deleteQueue(SETTLEMENT_QUEUE);
        await boss.offWork(PROBE_QUEUE);
        await boss.deleteQueue(PROBE_QUEUE);
        await boss.deleteQueue(CHILD_QUEUE);
        await database.execute(sql`DROP TABLE public.job_queue_transaction_probe`);
        await module.close();
    });

    it('rejects join outside a transaction without executing its callback', async () => {
        const work = vi.fn();

        await expect(transactionPort.join(work)).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });
        expect(work).not.toHaveBeenCalled();
    });

    it('keeps joined writes invisible until start commits and rejects a nested start', async () => {
        const deliveryId = 'owned-commit';
        const nestedWork = vi.fn();
        const result = await transactionPort.start(async () => {
            await transactionPort.join(async () => {
                await database.execute(sql`
                    INSERT INTO public.job_queue_transaction_probe (id) VALUES (${deliveryId})
                `);
            });
            const visibleBeforeCommit = await runOutsideDatabaseTransaction(() =>
                database.execute(sql`SELECT id FROM public.job_queue_transaction_probe WHERE id = ${deliveryId}`),
            );
            expect(visibleBeforeCommit.rows).toEqual([]);
            await expect(transactionPort.start(nestedWork)).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });
            return 'committed-result';
        });

        expect(result).toBe('committed-result');
        expect(nestedWork).not.toHaveBeenCalled();
        const rows = await database.execute(sql`
            SELECT id FROM public.job_queue_transaction_probe WHERE id = ${deliveryId}
        `);
        expect(rows.rows).toEqual([{ id: deliveryId }]);
    });

    it('rolls joined writes back when the start owner fails after join returns', async () => {
        const deliveryId = 'owned-rollback';
        const failure = new Error('Failure after join returned');

        await expect(
            transactionPort.start(async () => {
                await transactionPort.join(async () => {
                    await database.execute(sql`
                        INSERT INTO public.job_queue_transaction_probe (id) VALUES (${deliveryId})
                    `);
                });
                throw failure;
            }),
        ).rejects.toBe(failure);

        const rows = await database.execute(sql`
            SELECT id FROM public.job_queue_transaction_probe WHERE id = ${deliveryId}
        `);
        expect(rows.rows).toEqual([]);
    });

    it('rejects start on a real commit failure before running post-commit effects', async () => {
        const deliveryId = 'owned-commit-failure';
        const afterCommit = vi.fn();
        let callbackCompleted = false;
        const result = transactionPort
            .start(async () => {
                await database.execute(sql`
                    INSERT INTO public.job_queue_transaction_probe (id) VALUES (${deliveryId}), (${deliveryId})
                `);
                callbackCompleted = true;
            })
            .then(afterCommit);

        await expect(result).rejects.toThrow();
        expect(callbackCompleted).toBe(true);
        expect(afterCommit).not.toHaveBeenCalled();
        const rows = await database.execute(sql`
            SELECT id FROM public.job_queue_transaction_probe WHERE id = ${deliveryId}
        `);
        expect(rows.rows).toEqual([]);
    });

    it.each(['fail-at-commit', 'terminal'])(
        'rolls back effects and retries transactional %s failures',
        async (aggregateId) => {
            const deliveryId = `transactional-${aggregateId}`;
            const jobId = await boss.send(PROBE_QUEUE, { deliveryId, aggregateId });

            expect(jobId).not.toBeNull();
            await expect
                .poll(async () => (await boss.findJobs(PROBE_QUEUE, { id: jobId! }))[0]?.state, {
                    timeout: 10_000,
                    interval: 100,
                })
                .toBe('retry');

            const rows = await database.execute(sql`
                SELECT id FROM public.job_queue_transaction_probe WHERE id = ${deliveryId}
            `);
            expect(rows.rows).toEqual([]);
            expect((await boss.findJobs<Job>(CHILD_QUEUE)).some((job) => job.data.deliveryId === deliveryId)).toBe(
                false,
            );
            expect((await boss.findJobs<Job>(JOB_QUEUE_DEAD_LETTER)).some((job) => job.sourceId === jobId)).toBe(false);
        },
    );

    it('bypasses configured retries only for terminal non-transactional failures', async () => {
        const terminalId = await boss.send(SETTLEMENT_QUEUE, {
            deliveryId: 'terminal-delivery',
            aggregateId: 'terminal',
        });
        const retryId = await boss.send(SETTLEMENT_QUEUE, { deliveryId: 'retry-delivery', aggregateId: 'retry' });
        expect(terminalId).not.toBeNull();
        expect(retryId).not.toBeNull();
        try {
            await expect
                .poll(async () => (await boss.findJobs(SETTLEMENT_QUEUE, { id: terminalId! }))[0]?.state, {
                    timeout: 10_000,
                    interval: 100,
                })
                .toBe('failed');
            await expect
                .poll(async () => (await boss.findJobs(SETTLEMENT_QUEUE, { id: retryId! }))[0]?.state, {
                    timeout: 10_000,
                    interval: 100,
                })
                .toBe('retry');
            const copies = (await boss.findJobs<Job>(JOB_QUEUE_DEAD_LETTER)).filter(
                (job) => job.sourceId === terminalId,
            );
            expect(copies).toHaveLength(1);
            expect(copies[0]).toMatchObject({
                sourceName: SETTLEMENT_QUEUE,
                sourceRetryCount: 0,
                data: { aggregateId: 'terminal', deliveryId: 'terminal-delivery' },
            });
            expect((await boss.findJobs<Job>(JOB_QUEUE_DEAD_LETTER)).some((job) => job.sourceId === retryId)).toBe(
                false,
            );
        } finally {
            const copies = (await boss.findJobs<Job>(JOB_QUEUE_DEAD_LETTER)).filter(
                (job) => job.sourceId === terminalId,
            );
            if (copies.length) {
                await boss.deleteJob(
                    JOB_QUEUE_DEAD_LETTER,
                    copies.map((job) => job.id),
                );
            }
        }
    });

    it('settles a real mixed non-transactional batch without failing successful peers', async () => {
        const ids = ['first', 'retry', 'terminal', 'last'].map((deliveryId) => ({
            data: {
                deliveryId: `mixed-${deliveryId}`,
                aggregateId: deliveryId === 'first' || deliveryId === 'last' ? 'complete' : deliveryId,
            },
        }));
        const inserted = await boss.insert(SETTLEMENT_QUEUE, ids, { returnId: true });
        expect(inserted).toHaveLength(4);
        try {
            await expect
                .poll(
                    async () =>
                        Promise.all(
                            inserted!.map(async (id) => (await boss.findJobs(SETTLEMENT_QUEUE, { id }))[0]?.state),
                        ),
                    { timeout: 10_000, interval: 50 },
                )
                .toEqual(['completed', 'retry', 'failed', 'completed']);
            const dead = (await boss.findJobs<Job>(JOB_QUEUE_DEAD_LETTER)).filter((job) =>
                inserted!.includes(job.sourceId!),
            );
            expect(dead).toHaveLength(1);
            expect(dead[0]?.data.deliveryId).toBe('mixed-terminal');
        } finally {
            const dead = (await boss.findJobs<Job>(JOB_QUEUE_DEAD_LETTER)).filter((job) =>
                inserted!.includes(job.sourceId!),
            );
            if (dead.length) {
                await boss.deleteJob(
                    JOB_QUEUE_DEAD_LETTER,
                    dead.map((job) => job.id),
                );
            }
        }
    });

    it('rolls application writes and child jobs back before retrying a failed job', async () => {
        const deliveryId = '00000000-0000-7000-8000-000000000001';
        const jobId = await boss.send(PROBE_QUEUE, { deliveryId, aggregateId: FAILURE_AGGREGATE_ID });

        expect(jobId).not.toBeNull();
        await expect
            .poll(async () => (await boss.findJobs(PROBE_QUEUE, { id: jobId! }))[0]?.state, {
                timeout: 10_000,
                interval: 100,
            })
            .toBe('retry');

        const rows = await database.execute<{ readonly id: string }>(sql`
            SELECT id FROM public.job_queue_transaction_probe WHERE id = ${deliveryId}
        `);
        const childJobs = await boss.findJobs<Job>(CHILD_QUEUE);

        expect(rows.rows).toHaveLength(0);
        expect(childJobs.some((job) => job.data.deliveryId === deliveryId)).toBe(false);
        expect(report).toHaveBeenCalledWith(
            expect.objectContaining({ message: 'Intentional transactional consumer failure.' }),
            expect.objectContaining({ class: 'JobQueueFeatureModule' }),
        );
    });

    it('rolls business writes, follow-up jobs, and completion back when completion fails, then retries atomically', async () => {
        const deliveryId = 'completion-failure-then-retry';
        const adapter = module.get(JobQueueDatabaseAdapter);
        const begin = adapter.beginTransaction.bind(adapter);
        let completionFailed = false;
        vi.spyOn(adapter, 'beginTransaction').mockImplementation(async () => {
            const transaction = await begin();
            const execute = transaction.executeSql.bind(transaction);
            vi.spyOn(transaction, 'executeSql').mockImplementation(async (text, values) => {
                const result = await execute(text, values);
                if (!completionFailed && values?.[0] === PROBE_QUEUE && text.includes("state = 'completed'")) {
                    completionFailed = true;
                    throw new Error('Injected error after transactional completion SQL');
                }
                return result;
            });
            return transaction;
        });
        const id = await boss.send(
            PROBE_QUEUE,
            { deliveryId, aggregateId: 'successful-consumer' },
            {
                retryDelay: 0,
                retryBackoff: false,
            },
        );
        await expect
            .poll(async () => (await boss.findJobs(PROBE_QUEUE, { id: id! }))[0]?.state, {
                timeout: 5_000,
                interval: 25,
            })
            .toBe('retry');
        expect(completionFailed).toBe(true);
        expect(
            (await database.execute(sql`SELECT id FROM public.job_queue_transaction_probe WHERE id = ${deliveryId}`))
                .rows,
        ).toEqual([]);
        expect((await boss.findJobs<Job>(CHILD_QUEUE)).filter((job) => job.data.deliveryId === deliveryId)).toEqual([]);
        for (const worker of boss.getWipData().filter((worker) => worker.name === PROBE_QUEUE)) {
            boss.notifyWorker(worker.id);
        }
        await expect
            .poll(async () => (await boss.findJobs(PROBE_QUEUE, { id: id! }))[0]?.state, {
                timeout: 5_000,
                interval: 25,
            })
            .toBe('completed');
        expect((await boss.findJobs(PROBE_QUEUE, { id: id! }))[0]?.retryCount).toBe(1);
        expect(
            (await database.execute(sql`SELECT id FROM public.job_queue_transaction_probe WHERE id = ${deliveryId}`))
                .rows,
        ).toEqual([{ id: deliveryId }]);
        expect(
            (await boss.findJobs<Job>(CHILD_QUEUE)).filter((job) => job.data.deliveryId === deliveryId),
        ).toHaveLength(1);
    });

    it('commits application writes, child jobs, and job completion together', async () => {
        const deliveryId = '00000000-0000-7000-8000-000000000002';
        const jobId = await boss.send(PROBE_QUEUE, { deliveryId, aggregateId: 'successful-consumer' });

        expect(jobId).not.toBeNull();
        await expect
            .poll(async () => (await boss.findJobs(PROBE_QUEUE, { id: jobId! }))[0]?.state, {
                timeout: 10_000,
                interval: 100,
            })
            .toBe('completed');

        const rows = await database.execute<{ readonly id: string }>(sql`
            SELECT id FROM public.job_queue_transaction_probe WHERE id = ${deliveryId}
        `);
        const childJobs = await boss.findJobs<Job>(CHILD_QUEUE);

        expect(rows.rows).toStrictEqual([{ id: deliveryId }]);
        expect(childJobs.some((job) => job.data.deliveryId === deliveryId)).toBe(true);
    });

    it('routes an exhausted source job into the shared DLQ with provenance and no committed effects', async () => {
        const deliveryId = '00000000-0000-7000-8000-000000000003';
        const jobId = await boss.send(
            PROBE_QUEUE,
            { deliveryId, aggregateId: FAILURE_AGGREGATE_ID },
            { retryLimit: 0 },
        );

        expect(jobId).not.toBeNull();
        try {
            await expect
                .poll(async () => (await boss.findJobs(PROBE_QUEUE, { id: jobId! }))[0]?.state, {
                    timeout: 10_000,
                    interval: 100,
                })
                .toBe('failed');

            const copies = (await boss.findJobs<Job>(JOB_QUEUE_DEAD_LETTER)).filter((job) => job.sourceId === jobId);
            expect(copies).toHaveLength(1);
            expect(copies[0]?.sourceCreatedOn).toBeInstanceOf(Date);
            expect(copies[0]).toMatchObject({
                state: 'created',
                sourceName: PROBE_QUEUE,
                sourceId: jobId,
                sourceRetryCount: 0,
                data: { deliveryId, aggregateId: FAILURE_AGGREGATE_ID },
            });
            const rows = await database.execute(sql`
                SELECT id FROM public.job_queue_transaction_probe WHERE id = ${deliveryId}
            `);
            expect(rows.rows).toHaveLength(0);
            expect((await boss.findJobs<Job>(CHILD_QUEUE)).some((job) => job.data.deliveryId === deliveryId)).toBe(
                false,
            );

            const redriveQueue = await boss.getQueue(JOB_QUEUE_DEAD_LETTER_REDRIVE);
            expect(redriveQueue?.policy).toBe('exclusive');
            expect(redriveQueue?.deadLetter ?? null).toBeNull();
        } finally {
            const copies = (await boss.findJobs<Job>(JOB_QUEUE_DEAD_LETTER)).filter((job) => job.sourceId === jobId);
            if (copies.length > 0) {
                await boss.deleteJob(
                    JOB_QUEUE_DEAD_LETTER,
                    copies.map((job) => job.id),
                );
            }
        }
    });
});
