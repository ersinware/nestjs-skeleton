/**
 * @file job-queue-core.module.spec.ts
 * @description Verifies queue startup policy, error reporting, and resource cleanup.
 */

import type { TestingModule } from '@nestjs/testing';
import { EventEmitter } from 'node:events';
import { PgBoss, type PgBossEventMap } from 'pg-boss';
import { ENV, Environment } from 'src/core/config';
import { JobQueueDatabaseAdapter } from 'src/core/job-queue/adapter/job-queue-database.adapter';
import { JOB_QUEUE_DEAD_LETTER, JOB_QUEUE_DEAD_LETTER_REDRIVE } from 'src/core/job-queue/dead-letter-queue.constant';
import { TOKEN_JOB_QUEUE_CLIENT } from 'src/core/job-queue/job-queue-client.token';
import { JobQueueCoreModule } from 'src/core/job-queue/job-queue-core.module';
import { TOKEN_ERROR_REPORTER_PORT, type IErrorReporterPort } from 'src/core/observability/error-reporter';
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
         * Captures creation of the operational queues.
         */
        createQueue: Mock<PgBoss['createQueue']>,
        /**
         * Reports persisted settings observed by the provisioner.
         */
        getQueue: Mock<PgBoss['getQueue']>,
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

    beforeEach(() => {
        start = vi.fn<PgBoss['start']>();
        stop = vi.fn<PgBoss['stop']>().mockResolvedValue(undefined);
        createQueue = vi.fn<PgBoss['createQueue']>().mockResolvedValue(undefined);
        getQueue = vi.fn<PgBoss['getQueue']>().mockImplementation((name) =>
            Promise.resolve({
                name,
                policy: name === JOB_QUEUE_DEAD_LETTER_REDRIVE ? 'exclusive' : 'standard',
                partition: false,
                notify: name === JOB_QUEUE_DEAD_LETTER_REDRIVE,
                retryLimit: 10,
                retryDelay: 15,
                retryBackoff: true,
                deferredCount: 0,
                queuedCount: 0,
                readyCount: 0,
                activeCount: 0,
                failedCount: 0,
                totalCount: 0,
                table: 'job',
                createdOn: new Date('2026-01-01T00:00:00Z'),
                updatedOn: new Date('2026-01-01T00:00:00Z'),
                singletonsActive: null,
            }),
        );
        close = vi.fn<JobQueueDatabaseAdapter['close']>().mockResolvedValue(undefined);
        report = vi.fn<IErrorReporterPort['report']>();

        vi.mocked(PgBoss).mockImplementation(function () {
            const client = Object.assign(new EventEmitter<PgBossEventMap>(), {
                start,
                stop,
                createQueue,
                getQueue,
            }) as unknown as PgBoss;

            start.mockResolvedValue(client);

            return client;
        });
    });

    describe.each([
        { label: 'production', nodeEnv: Environment.PRODUCTION, migrate: false },
        { label: 'the test environment', migrate: true },
    ])('$label migration policy', ({ nodeEnv, migrate }) => {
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

        it('sets migrate to the expected value', () => {
            expect(PgBoss).toHaveBeenCalledExactlyOnceWith({
                db: { close },
                migrate,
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

        it('provisions the shared DLQ before the exclusive redrive queue', () => {
            expect(createQueue.mock.calls.map(([name, options]) => [name, options?.policy, options?.notify])).toEqual([
                [JOB_QUEUE_DEAD_LETTER, 'standard', false],
                [JOB_QUEUE_DEAD_LETTER_REDRIVE, 'exclusive', true],
            ]);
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
    });

    it('stops the client and closes the pool when provisioning fails', async () => {
        const error = new Error('Queue provisioning failed.');
        createQueue.mockRejectedValueOnce(error);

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
        const startupError = new Error('Queue provisioning failed.'),
            stopError = new Error('Queue client could not stop.'),
            closeError = new Error('Queue pool could not close.');

        createQueue.mockRejectedValueOnce(startupError);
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
