/**
 * @file pg-boss-provision.cli.spec.ts
 * @description Verifies standalone pg-boss queue provisioning, error reporting, and cleanup behavior.
 */

import { Logger as NestLogger } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import type { PgBoss } from 'pg-boss';
import {
    JOB_QUEUE_DEAD_LETTER,
    JOB_QUEUE_DEAD_LETTER_OPTIONS,
    JOB_QUEUE_DEAD_LETTER_REDRIVE,
    JOB_QUEUE_DEAD_LETTER_REDRIVE_PROVISION_OPTIONS,
    JOB_QUEUE_PROVISION_DEFAULT_OPTIONS,
} from 'src/core/job-queue';
import { AdminJobQueue } from 'src/module/admin/domain/job/admin-job-queue.enum';
import { UserJobQueue } from 'src/module/user/domain/job/user-job-queue.enum';
import { AdminSessionRevocationJobQueue } from 'src/shared/domain/admin';
import { UserSessionRevocationJobQueue } from 'src/shared/domain/user';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from 'vitest';

describe('pg-boss-provision CLI', () => {
    /**
     * Event signatures accepted by the mocked PgBoss emitter.
     */
    type PgBossEventMap = { error: [Error] };

    /**
     * Resolved writer URL passed to the standalone PgBoss client.
     */
    const databaseUrl = 'postgres://postgres:postgres@127.0.0.1:5432/postgres';

    let /**
         * Preserves the caller's exit code across CLI executions.
         */
        originalExitCode: typeof process.exitCode,
        /**
         * Captures PgBoss constructor options.
         */
        bossOptions: unknown,
        /**
         * Emits asynchronous pg-boss client errors.
         */
        bossEmitter: EventEmitter<PgBossEventMap>,
        /**
         * Supplies the resolved writer URL without reading dotenv files.
         */
        resolveDatabaseUrl: Mock<() => string>,
        /**
         * Captures client startup.
         */
        start: Mock<PgBoss['start']>,
        /**
         * Captures client shutdown.
         */
        stop: Mock<PgBoss['stop']>,
        /**
         * Captures queue provisioning calls.
         */
        provisionJobQueue: Mock<(...args: unknown[]) => Promise<void>>,
        /**
         * Captures CLI error logs.
         */
        logError: MockInstance<NestLogger['error']>;

    beforeEach(() => {
        vi.resetModules();
        originalExitCode = process.exitCode;
        process.exitCode = undefined;

        bossOptions = undefined;
        bossEmitter = new EventEmitter<PgBossEventMap>();
        resolveDatabaseUrl = vi.fn<() => string>().mockReturnValue(databaseUrl);
        start = vi.fn<PgBoss['start']>();
        stop = vi.fn<PgBoss['stop']>().mockResolvedValue(undefined);
        provisionJobQueue = vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
        logError = vi.spyOn(NestLogger.prototype, 'error').mockImplementation(() => undefined);

        const PgBossMock = vi.fn(function (options: unknown) {
            bossOptions = options;

            const client = Object.assign(bossEmitter, {
                start,
                stop,
            }) as unknown as PgBoss;

            start.mockResolvedValue(client);

            return client;
        });

        vi.doMock('pg-boss', () => ({ PgBoss: PgBossMock }));
        vi.doMock('src/core/config', () => ({
            resolveDatabaseUrl,
        }));
        vi.doMock('src/core/job-queue', () => ({
            JOB_QUEUE_DEAD_LETTER,
            JOB_QUEUE_DEAD_LETTER_OPTIONS,
            JOB_QUEUE_DEAD_LETTER_REDRIVE,
            JOB_QUEUE_DEAD_LETTER_REDRIVE_PROVISION_OPTIONS,
            JOB_QUEUE_PROVISION_DEFAULT_OPTIONS,
            provisionJobQueue,
        }));
    });

    afterEach(() => {
        process.exitCode = originalExitCode;
        vi.doUnmock('pg-boss');
        vi.doUnmock('src/core/config');
        vi.doUnmock('src/core/job-queue');
    });

    it('provisions dead-letter and all domain queues with background services disabled and stops cleanly', async () => {
        await import('src/pg-boss-provision.cli.js');

        await vi.waitFor(() => {
            expect(stop).toHaveBeenCalledExactlyOnceWith({ graceful: false });
        });

        expect(bossOptions).toEqual({
            connectionString: databaseUrl,
            migrate: false,
            schedule: false,
            supervise: false,
            useListenNotify: false,
        });
        const domainQueues = [
            ...Object.values(AdminJobQueue),
            ...Object.values(AdminSessionRevocationJobQueue),
            ...Object.values(UserJobQueue),
            ...Object.values(UserSessionRevocationJobQueue),
        ];

        expect(provisionJobQueue.mock.calls.map(([, name, options]) => [name, options])).toEqual([
            [JOB_QUEUE_DEAD_LETTER, JOB_QUEUE_DEAD_LETTER_OPTIONS],
            [JOB_QUEUE_DEAD_LETTER_REDRIVE, JOB_QUEUE_DEAD_LETTER_REDRIVE_PROVISION_OPTIONS],
            ...domainQueues.map((queue) => [queue, JOB_QUEUE_PROVISION_DEFAULT_OPTIONS]),
        ]);
        expect(process.exitCode).toBeUndefined();
        expect(logError).not.toHaveBeenCalled();
    });

    it('reports provisioning failures, sets exitCode 1, and still stops the client', async () => {
        const error = new Error('Queue topology mismatch.');
        provisionJobQueue.mockRejectedValueOnce(error);

        await import('src/pg-boss-provision.cli.js');

        await vi.waitFor(() => {
            expect(logError).toHaveBeenCalledOnce();
        });

        expect(logError).toHaveBeenCalledExactlyOnceWith({
            class: 'pg-boss-provision.cli.ts',
            method: 'provision',
            message: 'pg-boss queue provisioning failed.',
            error,
        });
        expect(stop).toHaveBeenCalledExactlyOnceWith({ graceful: false });
        expect(process.exitCode).toBe(1);
    });

    it('reports URL resolution failures and sets exitCode 1 without starting pg-boss', async () => {
        const error = new Error('DATABASE_URL missing.');
        resolveDatabaseUrl.mockImplementationOnce(() => {
            throw error;
        });

        await import('src/pg-boss-provision.cli.js');

        await vi.waitFor(() => {
            expect(logError).toHaveBeenCalledOnce();
        });

        expect(logError).toHaveBeenCalledExactlyOnceWith({
            class: 'pg-boss-provision.cli.ts',
            method: 'provision',
            message: 'pg-boss queue provisioning failed.',
            error,
        });
        expect(bossOptions).toBeUndefined();
        expect(start).not.toHaveBeenCalled();
        expect(stop).not.toHaveBeenCalled();
        expect(process.exitCode).toBe(1);
    });

    it('logs client error events and stop failures while setting exitCode 1', async () => {
        const clientError = new Error('client error'),
            stopError = new Error('stop error');

        stop.mockRejectedValueOnce(stopError);
        provisionJobQueue.mockImplementationOnce(() => {
            bossEmitter.emit('error', clientError);
            return Promise.resolve();
        });

        await import('src/pg-boss-provision.cli.js');

        await vi.waitFor(() => {
            expect(logError).toHaveBeenCalledTimes(2);
        });

        expect(logError.mock.calls).toEqual([
            [
                {
                    class: 'pg-boss-provision.cli.ts',
                    method: 'boss.on',
                    message: 'pg-boss emitted an error during queue provisioning.',
                    error: clientError,
                },
            ],
            [
                {
                    class: 'pg-boss-provision.cli.ts',
                    method: 'boss.stop',
                    message: 'Failed to close the pg-boss provisioning client.',
                    error: stopError,
                },
            ],
        ]);
        expect(process.exitCode).toBe(1);
    });
});
