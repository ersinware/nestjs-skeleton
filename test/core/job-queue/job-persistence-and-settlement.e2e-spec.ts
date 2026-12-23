/**
 * @file job-persistence-and-settlement.e2e-spec.ts
 * @description Verifies job persistence, transactional effects, retries, and dead-letter settlement.
 */

import type { TestingModule } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import assert from 'node:assert/strict';
import type { PgBoss } from 'pg-boss';
import {
    DatabaseModule,
    TOKEN_DATABASE_CLIENT,
    TOKEN_TRANSACTION_PORT,
    type ITransactionPort,
} from 'src/core/database';
import { JOB_QUEUE_DEAD_LETTER, JOB_QUEUE_DEAD_LETTER_REDRIVE, JobQueueModule, type Job } from 'src/core/job-queue';
import { JobQueueDatabaseAdapter } from 'src/core/job-queue/adapter/job-queue-database.adapter';
import { TOKEN_JOB_QUEUE_CLIENT } from 'src/core/job-queue/job-queue-client.token';
import { JOB_QUEUE_PROVISION_DEFAULT_OPTIONS } from 'src/core/job-queue/job-queue-provision-options';
import { provisionJobQueue, verifyJobQueue } from 'src/core/job-queue/job-queue-provisioner';
import { TOKEN_JOB_QUEUE_WRITER_PORT, type IJobQueueWriterPort } from 'src/core/job-queue/port/job-queue-writer.port';
import { TOKEN_ERROR_REPORTER_PORT, type IErrorReporterPort } from 'src/core/observability/error-reporter';
import { ExceptionKind, SystemException } from 'src/shared/exception';
import {
    CHILD_QUEUE,
    FAILURE_AGGREGATE_ID,
    PROBE_QUEUE,
    SETTLEMENT_QUEUE,
    SettlementProbeConsumer,
    TransactionalProbeConsumer,
} from 'test/core/job-queue/job-persistence-and-settlement.fixture';
import { TestCleaner } from 'test/shared/cleanup/test.cleaner';
import { createTestConfigModule, createTestModule } from 'test/shared/test-module';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('Job persistence and settlement', () => {
    TestCleaner.registerForSuite();

    let /**
         * Owns the workers and connections for the current scenario.
         */
        module: TestingModule,
        /**
         * Observes records and states in the actual pg-boss queues.
         */
        boss: PgBoss,
        /**
         * Writes and observes application rows on the primary database.
         */
        database: NodePgDatabase,
        /**
         * Publishes real jobs through the primary database transaction.
         */
        writer: IJobQueueWriterPort,
        /**
         * Owns the publishing-side PostgreSQL transaction.
         */
        transaction: ITransactionPort,
        /**
         * Captures worker and consumer failures.
         */
        report: Mock<IErrorReporterPort['report']>;

    beforeEach(async () => {
        report = vi.fn<IErrorReporterPort['report']>();
        module = await createTestModule({
            imports: [
                createTestConfigModule(),
                DatabaseModule,
                JobQueueModule,
                JobQueueModule.forFeature(
                    [TransactionalProbeConsumer, SettlementProbeConsumer],
                    [DatabaseModule, JobQueueModule],
                ),
            ],
            providerOverrides: [
                { provide: TOKEN_ERROR_REPORTER_PORT, useValue: { report } satisfies IErrorReporterPort },
            ],
            init: false,
        });
        boss = module.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT);
        database = module.get<NodePgDatabase>(TOKEN_DATABASE_CLIENT);
        writer = module.get<IJobQueueWriterPort>(TOKEN_JOB_QUEUE_WRITER_PORT);
        transaction = module.get<ITransactionPort>(TOKEN_TRANSACTION_PORT);

        await boss.createQueue(CHILD_QUEUE, { policy: 'standard' });
        await provisionJobQueue(boss, PROBE_QUEUE, JOB_QUEUE_PROVISION_DEFAULT_OPTIONS);
        await provisionJobQueue(boss, SETTLEMENT_QUEUE, JOB_QUEUE_PROVISION_DEFAULT_OPTIONS);
        await database.execute(sql`
            CREATE TABLE public.job_queue_transaction_probe (
                id text PRIMARY KEY DEFERRABLE INITIALLY DEFERRED
            )
        `);

        await module.init();
    });

    afterEach(async () => {
        try {
            if (module) {
                try {
                    for (const queue of [PROBE_QUEUE, SETTLEMENT_QUEUE, CHILD_QUEUE]) {
                        await boss.offWork(queue);
                        await boss.deleteQueue(queue);
                    }
                } finally {
                    await database.execute(sql`DROP TABLE IF EXISTS public.job_queue_transaction_probe`);
                }
            }
        } finally {
            await module?.close();
        }
    });

    it('reports a PostgreSQL fetch failure with its original diagnostics and the emitting worker identity', async () => {
        await expect
            .poll(() => boss.getWipData().find(({ name }) => name === SETTLEMENT_QUEUE)?.lastFetchedOn)
            .toBeTypeOf('number');

        const worker = boss.getWipData().find(({ name }) => name === SETTLEMENT_QUEUE),
            adapter = module.get(JobQueueDatabaseAdapter),
            executeSql = adapter.executeSql.bind(adapter);

        assert(worker);

        const fault = vi.spyOn(adapter, 'executeSql').mockImplementation((text, values) => {
            if (text.includes(SETTLEMENT_QUEUE)) {
                fault.mockRestore();

                return executeSql('SELECT 1 / 0');
            }

            return executeSql(text, values);
        });

        boss.notifyWorker(worker.id);

        await expect.poll(() => report.mock.calls).toHaveLength(1);

        const [error, context] = report.mock.calls[0]!;

        expect(error).toBeInstanceOf(Error);
        expect(error).toMatchObject({ code: '22012', message: 'division by zero' });
        expect(context).toStrictEqual({
            class: 'JobQueueCoreModule',
            method: 'boss.on',
            data: { queue: SETTLEMENT_QUEUE, worker: worker.id },
        });
    });

    it('reconciles an existing queue without recreating its definition or deleting its jobs', async () => {
        await boss.updateQueue(CHILD_QUEUE, { retryLimit: 1, notify: false, deadLetter: null });

        const existingQueue = await boss.getQueue(CHILD_QUEUE);

        expect(existingQueue).toMatchObject({ retryLimit: 1, notify: false });

        const jobId = await boss.send(CHILD_QUEUE, { deliveryId: 'retained', aggregateId: 'probe' });
        assert(jobId !== null);

        await provisionJobQueue(boss, CHILD_QUEUE, { policy: 'standard', disableDeadLetter: false, notify: true });

        expect(await boss.getQueue(CHILD_QUEUE)).toMatchObject({
            createdOn: existingQueue?.createdOn,
            policy: 'standard',
            retryLimit: 10,
            retryDelay: 15,
            retryBackoff: true,
            notify: true,
            deadLetter: JOB_QUEUE_DEAD_LETTER,
        });
        expect(await boss.findJobs(CHILD_QUEUE, { id: jobId })).toMatchObject([
            { id: jobId, state: 'created', data: { deliveryId: 'retained' } },
        ]);
        await expect(
            verifyJobQueue(boss, CHILD_QUEUE, { policy: 'standard', disableDeadLetter: false, notify: true }),
        ).resolves.toBeUndefined();
    });

    it('rejects missing or drifted queues during read-only verification without mutating them', async () => {
        const missingQueue = 'test.missing-verification-queue';

        await expect(verifyJobQueue(boss, missingQueue, JOB_QUEUE_PROVISION_DEFAULT_OPTIONS)).rejects.toThrow(
            SystemException,
        );
        expect(await boss.getQueue(missingQueue)).toBeNull();

        await boss.updateQueue(CHILD_QUEUE, { retryLimit: 1, notify: false, deadLetter: null });

        await expect(verifyJobQueue(boss, CHILD_QUEUE, JOB_QUEUE_PROVISION_DEFAULT_OPTIONS)).rejects.toThrow(
            SystemException,
        );
        expect(await boss.getQueue(CHILD_QUEUE)).toMatchObject({ retryLimit: 1, notify: false });
    });

    it('commits producer writes and enqueued jobs together, leaving neither after rollback', async () => {
        const rollbackError = new Error('Intentional producer rollback.');
        await expect(
            transaction.start(async () => {
                await database.execute(sql`INSERT INTO public.job_queue_transaction_probe VALUES ('rolled-back')`);
                await writer.enqueue([{ queueName: CHILD_QUEUE, deliveryId: 'rolled-back', aggregateId: 'probe' }]);
                throw rollbackError;
            }),
        ).rejects.toBe(rollbackError);

        expect((await database.execute(sql`SELECT id FROM public.job_queue_transaction_probe`)).rows).toStrictEqual([]);
        expect(await boss.findJobs(CHILD_QUEUE)).toStrictEqual([]);

        await transaction.start(async () => {
            await database.execute(sql`INSERT INTO public.job_queue_transaction_probe VALUES ('committed')`);
            await writer.enqueue([{ queueName: CHILD_QUEUE, deliveryId: 'committed', aggregateId: 'probe' }]);
        });

        expect((await database.execute(sql`SELECT id FROM public.job_queue_transaction_probe`)).rows).toStrictEqual([
            { id: 'committed' },
        ]);
        expect(await boss.findJobs<Job>(CHILD_QUEUE)).toMatchObject([
            { state: 'created', data: { deliveryId: 'committed', aggregateId: 'probe' } },
        ]);
    });

    it.each(['fail-at-commit', 'terminal'])(
        'rolls back effects and retries transactional %s failures',
        async (aggregateId) => {
            const deliveryId = `transactional-${aggregateId}`,
                jobId = await boss.send(PROBE_QUEUE, { deliveryId, aggregateId });

            assert(jobId !== null);

            await expect
                .poll(async () => (await boss.findJobs(PROBE_QUEUE, { id: jobId }))[0]?.state, {
                    timeout: 10_000,
                    interval: 100,
                })
                .toBe('retry');

            const { rows } = await database.execute(sql`
                SELECT id FROM public.job_queue_transaction_probe WHERE id = ${deliveryId}
            `);

            expect(rows).toEqual([]);
            expect((await boss.findJobs<Job>(CHILD_QUEUE)).some((job) => job.data.deliveryId === deliveryId)).toBe(
                false,
            );
            expect((await boss.findJobs<Job>(JOB_QUEUE_DEAD_LETTER)).some((job) => job.sourceId === jobId)).toBe(false);
        },
    );

    it('retries a dependency outage without reporting it while settling a terminal failure immediately', async () => {
        const terminalJobId = await boss.send(SETTLEMENT_QUEUE, {
            deliveryId: 'terminal-delivery',
            aggregateId: 'terminal',
        });
        assert(terminalJobId !== null);

        const retryableJobId = await boss.send(SETTLEMENT_QUEUE, {
            deliveryId: 'retry-delivery',
            aggregateId: 'dependency-unavailable',
        });
        assert(retryableJobId !== null);

        await expect
            .poll(async () => (await boss.findJobs(SETTLEMENT_QUEUE, { id: terminalJobId }))[0]?.state, {
                timeout: 10_000,
                interval: 100,
            })
            .toBe('failed');
        await expect
            .poll(async () => (await boss.findJobs(SETTLEMENT_QUEUE, { id: retryableJobId }))[0]?.state, {
                timeout: 10_000,
                interval: 100,
            })
            .toBe('retry');

        const deadLetterJobs = (await boss.findJobs<Job>(JOB_QUEUE_DEAD_LETTER)).filter(
            (job) => job.sourceId === terminalJobId,
        );

        expect(deadLetterJobs).toHaveLength(1);
        expect(deadLetterJobs[0]).toMatchObject({
            sourceName: SETTLEMENT_QUEUE,
            sourceRetryCount: 0,
            data: { aggregateId: 'terminal', deliveryId: 'terminal-delivery' },
        });
        expect((await boss.findJobs<Job>(JOB_QUEUE_DEAD_LETTER)).some((job) => job.sourceId === retryableJobId)).toBe(
            false,
        );
        expect(report).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ kind: ExceptionKind.TERMINAL_JOB }),
            expect.anything(),
        );
    });

    it('settles a real mixed non-transactional batch without failing successful peers', async () => {
        const jobIds = await boss.insert(
            SETTLEMENT_QUEUE,
            ['first', 'retry', 'terminal', 'last'].map((deliveryId) => ({
                data: {
                    deliveryId: `mixed-${deliveryId}`,
                    aggregateId: deliveryId === 'first' || deliveryId === 'last' ? 'complete' : deliveryId,
                },
            })),
            { returnId: true },
        );

        assert(jobIds);

        expect(jobIds).toHaveLength(4);
        await expect
            .poll(
                async () => {
                    const jobs = await boss.findJobs(SETTLEMENT_QUEUE);

                    return jobIds.map((id) => jobs.find((job) => job.id === id)?.state);
                },
                { timeout: 10_000, interval: 50 },
            )
            .toEqual(['completed', 'retry', 'failed', 'completed']);

        const deadLetterJobs = (await boss.findJobs<Job>(JOB_QUEUE_DEAD_LETTER)).filter(
            (job) => job.sourceId !== null && jobIds.includes(job.sourceId),
        );

        expect(deadLetterJobs).toHaveLength(1);
        expect(deadLetterJobs[0]?.data.deliveryId).toBe('mixed-terminal');
    });

    it('rolls application writes and child jobs back before retrying a failed job', async () => {
        const deliveryId = '00000000-0000-7000-8000-000000000001',
            jobId = await boss.send(PROBE_QUEUE, { deliveryId, aggregateId: FAILURE_AGGREGATE_ID });

        assert(jobId !== null);

        await expect
            .poll(async () => (await boss.findJobs(PROBE_QUEUE, { id: jobId }))[0]?.state, {
                timeout: 10_000,
                interval: 100,
            })
            .toBe('retry');

        const { rows } = await database.execute<{ readonly id: string }>(sql`
            SELECT id FROM public.job_queue_transaction_probe WHERE id = ${deliveryId}
        `);

        expect(rows).toHaveLength(0);
        expect((await boss.findJobs<Job>(CHILD_QUEUE)).some((job) => job.data.deliveryId === deliveryId)).toBe(false);
        expect(report).toHaveBeenCalledWith(
            expect.objectContaining({ message: 'Intentional transactional consumer failure.' }),
            expect.objectContaining({ class: 'JobQueueFeatureModule' }),
        );
    });

    it('rolls back writes and child jobs on completion failure, then retries atomically', async () => {
        let completionFailed = false;

        const adapter = module.get(JobQueueDatabaseAdapter),
            beginTransaction = adapter.beginTransaction.bind(adapter);

        vi.spyOn(adapter, 'beginTransaction').mockImplementation(async () => {
            const workerTransaction = await beginTransaction(),
                executeSql = workerTransaction.executeSql.bind(workerTransaction);

            vi.spyOn(workerTransaction, 'executeSql').mockImplementation(async (text, values) => {
                const result = await executeSql(text, values);

                if (!completionFailed && values?.[0] === PROBE_QUEUE && text.includes("state = 'completed'")) {
                    completionFailed = true;
                    throw new Error('Injected error after transactional completion SQL');
                }

                return result;
            });

            return workerTransaction;
        });

        const deliveryId = 'completion-failure-then-retry',
            jobId = await boss.send(
                PROBE_QUEUE,
                { deliveryId, aggregateId: 'successful-consumer' },
                { retryDelay: 0, retryBackoff: false },
            );

        assert(jobId !== null);

        await expect
            .poll(async () => (await boss.findJobs(PROBE_QUEUE, { id: jobId }))[0]?.state, {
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
            .poll(async () => (await boss.findJobs(PROBE_QUEUE, { id: jobId }))[0]?.state, {
                timeout: 5_000,
                interval: 25,
            })
            .toBe('completed');
        expect((await boss.findJobs(PROBE_QUEUE, { id: jobId }))[0]?.retryCount).toBe(1);
        expect(
            (await database.execute(sql`SELECT id FROM public.job_queue_transaction_probe WHERE id = ${deliveryId}`))
                .rows,
        ).toEqual([{ id: deliveryId }]);
        expect(
            (await boss.findJobs<Job>(CHILD_QUEUE)).filter((job) => job.data.deliveryId === deliveryId),
        ).toHaveLength(1);
    });

    it('commits application writes, child jobs, and job completion together', async () => {
        const deliveryId = '00000000-0000-7000-8000-000000000002',
            jobId = await boss.send(PROBE_QUEUE, { deliveryId, aggregateId: 'successful-consumer' });

        assert(jobId !== null);

        await expect
            .poll(async () => (await boss.findJobs(PROBE_QUEUE, { id: jobId }))[0]?.state, {
                timeout: 10_000,
                interval: 100,
            })
            .toBe('completed');

        const { rows } = await database.execute<{ readonly id: string }>(sql`
            SELECT id FROM public.job_queue_transaction_probe WHERE id = ${deliveryId}
        `);

        expect(rows).toStrictEqual([{ id: deliveryId }]);
        expect((await boss.findJobs<Job>(CHILD_QUEUE)).some((job) => job.data.deliveryId === deliveryId)).toBe(true);
    });

    it('routes an exhausted source job into the shared DLQ with provenance and no committed effects', async () => {
        const deliveryId = '00000000-0000-7000-8000-000000000003',
            jobId = await boss.send(PROBE_QUEUE, { deliveryId, aggregateId: FAILURE_AGGREGATE_ID }, { retryLimit: 0 });

        assert(jobId !== null);

        await expect
            .poll(async () => (await boss.findJobs(PROBE_QUEUE, { id: jobId }))[0]?.state, {
                timeout: 10_000,
                interval: 100,
            })
            .toBe('failed');

        const deadLetterJobs = (await boss.findJobs<Job>(JOB_QUEUE_DEAD_LETTER)).filter(
            (job) => job.sourceId === jobId,
        );

        expect(deadLetterJobs).toHaveLength(1);
        expect(deadLetterJobs[0]?.sourceCreatedOn).toBeInstanceOf(Date);
        expect(deadLetterJobs[0]).toMatchObject({
            state: 'created',
            sourceName: PROBE_QUEUE,
            sourceId: jobId,
            sourceRetryCount: 0,
            data: { deliveryId, aggregateId: FAILURE_AGGREGATE_ID },
        });

        const { rows } = await database.execute(sql`
            SELECT id FROM public.job_queue_transaction_probe WHERE id = ${deliveryId}
        `);

        expect(rows).toHaveLength(0);
        expect((await boss.findJobs<Job>(CHILD_QUEUE)).some((job) => job.data.deliveryId === deliveryId)).toBe(false);

        const redriveQueue = await boss.getQueue(JOB_QUEUE_DEAD_LETTER_REDRIVE);

        expect(redriveQueue?.policy).toBe('exclusive');
        expect(redriveQueue?.deadLetter ?? null).toBeNull();
    });
});
