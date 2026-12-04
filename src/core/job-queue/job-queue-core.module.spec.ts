/**
 * @file job-queue-core.module.spec.ts
 * @description Verifies queue startup policy, error reporting, and resource cleanup.
 */

import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { EventEmitter } from 'node:events';
import { PgBoss, type PgBossEventMap } from 'pg-boss';
import { ENV, Environment } from 'src/core/config';
import { JobQueueDatabaseAdapter } from 'src/core/job-queue/adapter/job-queue-database.adapter';
import { JOB_QUEUE_DEAD_LETTER, JOB_QUEUE_DEAD_LETTER_REDRIVE } from 'src/core/job-queue/dead-letter-queue.constant';
import { TOKEN_JOB_QUEUE_CLIENT } from 'src/core/job-queue/job-queue-client.token';
import { JobQueueCoreModule } from 'src/core/job-queue/job-queue-core.module';
import { TOKEN_ERROR_REPORTER_PORT, type IErrorReporterPort } from 'src/core/observability/error-reporter';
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
        report: Mock<IErrorReporterPort['report']>,
        /**
         * Nest fixture owning the queue provider and lifecycle.
         */
        module: TestingModule | undefined;

    /**
     * Instantiates the production module with isolated client and pool boundaries.
     *
     * @param environment Runtime environment used to select migration behavior
     * @returns Nest fixture for exercising the queue provider
     */
    async function createModule(environment: Environment): Promise<TestingModule> {
        module = await Test.createTestingModule({
            imports: [
                ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, skipProcessEnv: true }),
                JobQueueCoreModule,
            ],
        })
            .overrideProvider(ConfigService)
            .useValue(new ConfigService({ [ENV.NODE_ENV]: environment }))
            .overrideProvider(JobQueueDatabaseAdapter)
            .useValue({ close })
            .overrideProvider(TOKEN_ERROR_REPORTER_PORT)
            .useValue({ report } satisfies IErrorReporterPort)
            .compile();

        return module;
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
        module = undefined;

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

    afterEach(async () => {
        await module?.close();
    });

    it.each([
        { environment: Environment.PRODUCTION, migrate: false },
        { environment: Environment.TEST, migrate: true },
    ])('sets migrate to $migrate in $environment', async ({ environment, migrate }) => {
        await createModule(environment);

        expect(PgBoss).toHaveBeenCalledExactlyOnceWith({
            db: { close },
            migrate,
            schedule: false,
            useListenNotify: true,
        });
    });

    it('provisions the shared DLQ before the exclusive redrive queue', async () => {
        await createModule(Environment.TEST);

        expect(createQueue.mock.calls.map(([name, options]) => [name, options?.policy, options?.notify])).toEqual([
            [JOB_QUEUE_DEAD_LETTER, 'standard', false],
            [JOB_QUEUE_DEAD_LETTER_REDRIVE, 'exclusive', true],
        ]);
    });

    it('reports unexpected client errors and suppresses recognized connection failures', async () => {
        const module = await createModule(Environment.TEST),
            client = module.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT),
            unexpected = new Error('Unexpected queue failure.');

        client.emit('error', Object.assign(new Error('Connection lost.'), { code: 'ECONNRESET' }));
        client.emit('error', unexpected);

        expect(report).toHaveBeenCalledExactlyOnceWith(unexpected, {
            class: JobQueueCoreModule.name,
            method: 'boss.on',
        });
    });

    it('stops the client and closes the pool when provisioning fails', async () => {
        const error = new Error('Queue provisioning failed.');
        createQueue.mockRejectedValueOnce(error);

        await expect(createModule(Environment.TEST)).rejects.toBe(error);
        expect(stop).toHaveBeenCalledExactlyOnceWith({ graceful: false });
        expect(close).toHaveBeenCalledTimes(1);
        expect(stop).toHaveBeenCalledBefore(close);
    });

    it('closes the pool and preserves the startup error when stopping the client fails', async () => {
        const startupError = new Error('Queue startup failed.'),
            stopError = new Error('Queue client could not stop.');

        start.mockRejectedValueOnce(startupError);
        stop.mockRejectedValueOnce(stopError);

        await expect(createModule(Environment.TEST)).rejects.toBe(startupError);

        expect(createQueue).not.toHaveBeenCalled();
        expect(stop).toHaveBeenCalledExactlyOnceWith({ graceful: false });
        expect(close).toHaveBeenCalledTimes(1);
        expect(stop).toHaveBeenCalledBefore(close);
        expect(report).toHaveBeenCalledExactlyOnceWith(stopError, {
            class: JobQueueCoreModule.name,
            method: 'boss.stop',
        });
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

        await expect(createModule(Environment.TEST)).rejects.toBe(startupError);

        expect(report.mock.calls).toEqual([
            [stopError, { class: JobQueueCoreModule.name, method: 'boss.stop' }],
            [closeError, { class: JobQueueCoreModule.name, method: 'jobQueueDatabaseAdapter.close' }],
        ]);
    });

    it('closes the pool even when graceful shutdown fails', async () => {
        const moduleToClose = await createModule(Environment.TEST),
            error = new Error('Worker shutdown failed.');

        stop.mockRejectedValueOnce(error);

        // Exercise the real Nest shutdown hook installed by the module.
        module = undefined;
        await expect(moduleToClose.close()).rejects.toBe(error);

        expect(stop).toHaveBeenCalledExactlyOnceWith({ graceful: true, timeout: 30_000 });
        expect(close).toHaveBeenCalledTimes(1);
        expect(stop).toHaveBeenCalledBefore(close);
    });
});
