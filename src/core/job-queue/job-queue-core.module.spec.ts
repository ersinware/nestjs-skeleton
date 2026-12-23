/**
 * @file job-queue-core.module.spec.ts
 * @description Verifies queue startup policy, error reporting, and resource cleanup.
 */

import type { TestingModule } from '@nestjs/testing';
import { EventEmitter } from 'node:events';
import { PgBoss, type PgBossEventMap, type QueueResult } from 'pg-boss';
import { ENV, Environment } from 'src/core/config';
import { JobQueueDatabaseAdapter } from 'src/core/job-queue/adapter/job-queue-database.adapter';
import { JOB_QUEUE_DEAD_LETTER } from 'src/core/job-queue/dead-letter-queue.constant';
import { TOKEN_JOB_QUEUE_CLIENT } from 'src/core/job-queue/job-queue-client.token';
import { JobQueueCoreModule } from 'src/core/job-queue/job-queue-core.module';
import { TOKEN_ERROR_REPORTER_PORT, type IErrorReporterPort } from 'src/core/observability/error-reporter';
import { DependencyUnavailableException, SystemException } from 'src/shared/exception';
import { createTestConfigModule, createTestModule } from 'test/shared/test-module';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

// The production factory constructs its client directly. Replace that boundary to keep Nest startup offline.
vi.mock('pg-boss', () => ({ PgBoss: vi.fn<typeof PgBoss>() }));

describe('JobQueueCoreModule', () => {
    let /**
         * Controls pg-boss startup.
         */
        start: Mock<PgBoss['start']>,
        /**
         * Controls worker shutdown.
         */
        stop: Mock<PgBoss['stop']>,
        /**
         * Detects any attempt to create operational queues.
         */
        createQueue: Mock<PgBoss['createQueue']>,
        /**
         * Reports persisted settings observed at startup.
         */
        getQueue: Mock<PgBoss['getQueue']>,
        /**
         * Detects any attempt to change operational queue settings.
         */
        updateQueue: Mock<PgBoss['updateQueue']>,
        /**
         * Captures queue-pool shutdown.
         */
        close: Mock<JobQueueDatabaseAdapter['close']>,
        /**
         * Records unexpected queue failures.
         */
        report: Mock<IErrorReporterPort['report']>;

    /**
     * Instantiates the production module with isolated client and pool boundaries.
     *
     * @param nodeEnv Overrides the runtime environment for migration-policy scenarios.
     * @returns Nest fixture for exercising the queue provider
     */
    function createModule(nodeEnv?: Environment): Promise<TestingModule> {
        return createTestModule({
            imports: [createTestConfigModule(nodeEnv && { values: { [ENV.NODE_ENV]: nodeEnv } }), JobQueueCoreModule],
            providerOverrides: [
                {
                    provide: JobQueueDatabaseAdapter,
                    useValue: { close } satisfies Pick<JobQueueDatabaseAdapter, 'close'>,
                },
                { provide: TOKEN_ERROR_REPORTER_PORT, useValue: { report } satisfies IErrorReporterPort },
            ],
            init: false,
        });
    }

    /**
     * Supplies persisted queue metadata matching the operational queue defaults.
     *
     * @returns Metadata returned by pg-boss
     */
    function createQueueResult(): QueueResult {
        return {
            name: JOB_QUEUE_DEAD_LETTER,
            policy: 'standard',
            partition: false,
            notify: false,
            retryLimit: 10,
            retryDelay: 15,
            retryBackoff: true,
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
        };
    }

    beforeEach(() => {
        start = vi.fn<PgBoss['start']>();
        stop = vi.fn<PgBoss['stop']>().mockResolvedValue(undefined);
        createQueue = vi.fn<PgBoss['createQueue']>().mockResolvedValue(undefined);
        updateQueue = vi.fn<PgBoss['updateQueue']>();
        getQueue = vi.fn<PgBoss['getQueue']>().mockResolvedValue(createQueueResult());
        close = vi.fn<JobQueueDatabaseAdapter['close']>().mockResolvedValue(undefined);
        report = vi.fn<IErrorReporterPort['report']>();

        vi.mocked(PgBoss).mockImplementation(function () {
            const client = Object.assign(new EventEmitter<PgBossEventMap>(), {
                start,
                stop,
                createQueue,
                getQueue,
                updateQueue,
            }) as unknown as PgBoss;

            start.mockResolvedValue(client);

            return client;
        });
    });

    describe.each([
        { label: 'production', nodeEnv: Environment.PRODUCTION },
        { label: 'test', nodeEnv: Environment.TEST },
        { label: 'development', nodeEnv: Environment.DEVELOPMENT },
    ])('$label migration policy', ({ nodeEnv }) => {
        /**
         * Owns the queue client configured for the selected environment.
         */
        let module: TestingModule;

        beforeEach(async () => {
            module = await createModule(nodeEnv);
        });

        afterEach(async () => {
            await module?.close();
        });

        it('disables runtime schema migrations', () => {
            expect(PgBoss).toHaveBeenCalledExactlyOnceWith({
                db: { close },
                migrate: false,
                schedule: false,
                useListenNotify: true,
            });
        });
    });

    describe('initialized provider', () => {
        /**
         * Owns the production queue provider until scenario teardown.
         */
        let module: TestingModule;

        beforeEach(async () => {
            module = await createModule();
        });

        afterEach(async () => {
            await module?.close();
        });

        it('verifies the shared dead-letter queue without changing its settings', () => {
            expect(getQueue).toHaveBeenCalledExactlyOnceWith(JOB_QUEUE_DEAD_LETTER);
            expect(createQueue).not.toHaveBeenCalled();
            expect(updateQueue).not.toHaveBeenCalled();
        });

        it('reports unexpected client errors and suppresses recognized connection failures', () => {
            const client = module.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT),
                unexpected = new Error('Unexpected queue failure.');

            client.emit('error', Object.assign(new Error('Connection lost.'), { code: 'ECONNRESET' }));
            client.emit('error', unexpected);

            expect(report).toHaveBeenCalledExactlyOnceWith(unexpected, {
                class: JobQueueCoreModule.name,
                method: 'boss.on',
            });
        });

        it('reports dependency exceptions without a recognized database outage', () => {
            const error = new DependencyUnavailableException();

            module.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT).emit('error', error);

            expect(report).toHaveBeenCalledExactlyOnceWith(error, {
                class: JobQueueCoreModule.name,
                method: 'boss.on',
            });
            expect(report.mock.calls[0]?.[0]).toBe(error);
        });

        it('preserves unmatched worker suffixes during outage classification', () => {
            const message = 'Connection terminated (Queue: email, Worker: other)';

            module
                .get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT)
                .emit('error', { message, queue: 'email', worker: 'current' } as unknown as Error);

            expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message }), {
                class: JobQueueCoreModule.name,
                method: 'boss.on',
                data: { queue: 'email', worker: 'current' },
            });
        });

        it('suppresses plain-object connection failures emitted by pg-boss', () => {
            const client = module.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT);

            client.emit('error', {
                message: 'Connection terminated due to connection timeout (Queue: user.welcome, Worker: worker-1)',
                stack: 'Error: Connection terminated due to connection timeout\n    at pool.js:1:1',
                queue: 'user.welcome',
                worker: 'worker-1',
            } as unknown as Error);
            client.emit('error', { message: 'Worker failed.', cause: new Error('Connection terminated') } as Error);
            client.emit('error', {
                message: 'Connection lost (Queue: user.welcome, Worker: worker-1)',
                stack: 'Error: Connection lost\n    at socket.js:1:1',
                code: 'ECONNRESET',
                queue: 'user.welcome',
                worker: 'worker-1',
            } as unknown as Error);

            expect(report).not.toHaveBeenCalled();
        });

        it('normalizes plain-object unexpected worker errors into Error instances with queue metadata', () => {
            const client = module.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT),
                cause = new Error('Underlying driver failure.'),
                stack = 'DatabaseError: relation "missing" does not exist\n    at query.js:1:1';

            client.emit('error', {
                name: 'DatabaseError',
                message: 'relation "missing" does not exist (Queue: user.welcome, Worker: worker-1)',
                stack,
                code: '42P01',
                cause,
                queue: 'user.welcome',
                worker: 'worker-1',
            } as unknown as Error);

            expect(report).toHaveBeenCalledTimes(1);

            const [reportedError, context] = report.mock.calls[0]!;

            expect(reportedError).toBeInstanceOf(Error);
            expect(reportedError).toMatchObject({
                name: 'DatabaseError',
                message: 'relation "missing" does not exist',
                stack,
                code: '42P01',
                cause,
            });
            expect(context).toEqual({
                class: JobQueueCoreModule.name,
                method: 'boss.on',
                data: { queue: 'user.welcome', worker: 'worker-1' },
            });
        });

        it('normalizes plain-object client errors without worker metadata and omits data', () => {
            const client = module.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT),
                stack = 'Error: Queue cache refresh failed.\n    at manager.js:1081:1';

            client.emit('error', {
                message: 'Queue cache refresh failed.',
                stack,
            } as unknown as Error);

            expect(report).toHaveBeenCalledTimes(1);

            const [reportedError, context] = report.mock.calls[0]!;

            expect(reportedError).toBeInstanceOf(Error);
            expect(reportedError).toMatchObject({
                message: 'Queue cache refresh failed.',
                stack,
            });
            expect(context).toEqual({
                class: JobQueueCoreModule.name,
                method: 'boss.on',
            });
        });
    });

    it('stops the client and closes the pool when the shared dead-letter queue is missing', async () => {
        getQueue.mockResolvedValueOnce(null);

        const modulePromise = createModule();

        try {
            await expect(modulePromise).rejects.toThrow(SystemException);
            expect(createQueue).not.toHaveBeenCalled();
            expect(updateQueue).not.toHaveBeenCalled();
            expect(stop).toHaveBeenCalledExactlyOnceWith({ graceful: false });
            expect(close).toHaveBeenCalledTimes(1);
            expect(stop).toHaveBeenCalledBefore(close);
        } finally {
            await (await modulePromise.catch(() => undefined))?.close();
        }
    });

    it('stops the client and closes the pool when queue verification fails', async () => {
        const error = new Error('Queue verification failed.');
        getQueue.mockRejectedValueOnce(error);

        const modulePromise = createModule();

        try {
            await expect(modulePromise).rejects.toBe(error);
            expect(stop).toHaveBeenCalledExactlyOnceWith({ graceful: false });
            expect(close).toHaveBeenCalledTimes(1);
            expect(stop).toHaveBeenCalledBefore(close);
        } finally {
            await (await modulePromise.catch(() => undefined))?.close();
        }
    });

    it('closes the pool and preserves the startup error when stopping the client fails', async () => {
        const startupError = new Error('Queue startup failed.'),
            stopError = new Error('Queue client could not stop.');

        start.mockRejectedValueOnce(startupError);
        stop.mockRejectedValueOnce(stopError);

        const modulePromise = createModule();

        try {
            await expect(modulePromise).rejects.toBe(startupError);

            expect(createQueue).not.toHaveBeenCalled();
            expect(stop).toHaveBeenCalledExactlyOnceWith({ graceful: false });
            expect(close).toHaveBeenCalledTimes(1);
            expect(stop).toHaveBeenCalledBefore(close);
            expect(report).toHaveBeenCalledExactlyOnceWith(stopError, {
                class: JobQueueCoreModule.name,
                method: 'boss.stop',
            });
        } finally {
            await (await modulePromise.catch(() => undefined))?.close();
        }
    });

    it('preserves the startup error when cleanup and reporting fail', async () => {
        const startupError = new Error('Queue verification failed.'),
            stopError = new Error('Queue client could not stop.'),
            closeError = new Error('Queue pool could not close.');

        getQueue.mockRejectedValueOnce(startupError);
        stop.mockRejectedValueOnce(stopError);
        close.mockRejectedValueOnce(closeError);
        report.mockImplementationOnce(() => {
            throw new Error('Error reporter unavailable.');
        });

        const modulePromise = createModule();

        try {
            await expect(modulePromise).rejects.toBe(startupError);

            expect(report.mock.calls).toEqual([
                [stopError, { class: JobQueueCoreModule.name, method: 'boss.stop' }],
                [closeError, { class: JobQueueCoreModule.name, method: 'jobQueueDatabaseAdapter.close' }],
            ]);
        } finally {
            await (await modulePromise.catch(() => undefined))?.close();
        }
    });

    it('closes the pool even when graceful shutdown fails', async () => {
        const module = await createModule(),
            error = new Error('Worker shutdown failed.');

        stop.mockRejectedValueOnce(error);

        // Exercise the real Nest shutdown hook installed by the module.
        await expect(module.close()).rejects.toBe(error);

        expect(stop).toHaveBeenCalledExactlyOnceWith({ graceful: true, timeout: 30_000 });
        expect(close).toHaveBeenCalledTimes(1);
        expect(stop).toHaveBeenCalledBefore(close);
    });
});
