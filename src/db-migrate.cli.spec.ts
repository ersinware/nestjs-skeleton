/**
 * @file db-migrate.cli.spec.ts
 * @description Verifies database migration CLI URL propagation, exit codes, and error reporting.
 */

import { Logger as NestLogger } from '@nestjs/common';
import type { SpawnSyncReturns } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from 'vitest';

describe('db-migrate CLI', () => {
    /**
     * Resolved writer URL passed to the migration script.
     */
    const databaseUrl = 'postgres://postgres:postgres@127.0.0.1:5432/postgres';

    let /**
         * Preserves the caller's exit code across CLI executions.
         */
        originalExitCode: typeof process.exitCode,
        /**
         * Supplies the resolved writer URL without reading dotenv files.
         */
        resolveDatabaseUrl: Mock<() => string>,
        /**
         * Captures child-process invocations for `db:migrate:apply`.
         */
        spawnSync: Mock<
            (command: string, args: readonly string[], options: unknown) => Partial<SpawnSyncReturns<Buffer>>
        >,
        /**
         * Captures CLI failure logs.
         */
        logError: MockInstance<NestLogger['error']>;

    beforeEach(() => {
        vi.resetModules();
        originalExitCode = process.exitCode;
        process.exitCode = undefined;

        resolveDatabaseUrl = vi.fn<() => string>().mockReturnValue(databaseUrl);
        spawnSync = vi.fn().mockReturnValue({ status: 0 });
        logError = vi.spyOn(NestLogger.prototype, 'error').mockImplementation(() => undefined);

        vi.doMock('src/core/config', () => ({ resolveDatabaseUrl }));
        vi.doMock('node:child_process', () => ({ spawnSync }));
    });

    afterEach(() => {
        process.exitCode = originalExitCode;
        vi.doUnmock('src/core/config');
        vi.doUnmock('node:child_process');
    });

    it.each([0, 2])('propagates the resolved URL to Drizzle and pg-boss and forwards exit code %i', async (status) => {
        spawnSync.mockReturnValueOnce({ status });

        await import('src/db-migrate.cli.js');

        expect(spawnSync).toHaveBeenCalledExactlyOnceWith(
            'npm',
            ['run', 'db:migrate:apply'],
            expect.objectContaining({
                stdio: 'inherit',
                env: expect.objectContaining({
                    DATABASE_URL: databaseUrl,
                    PGBOSS_DATABASE_URL: databaseUrl,
                }) as unknown,
            }),
        );
        expect(process.exitCode).toBe(status);
        expect(logError).not.toHaveBeenCalled();
    });

    it('reports a SystemException and sets exitCode 1 when the child process terminates without status', async () => {
        const cause = new Error('ENOENT');
        spawnSync.mockReturnValueOnce({ status: null, error: cause });

        await import('src/db-migrate.cli.js');

        expect(process.exitCode).toBe(1);
        expect(logError).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                class: 'db-migrate.cli.ts',
                method: 'migrate',
                message: 'Database migration failed.',
                error: expect.objectContaining({
                    cause,
                    context: { class: 'db-migrate.cli.ts', method: 'migrate' },
                }) as unknown,
            }),
        );
    });

    it('reports URL resolution failures and sets exitCode 1 without spawning the script', async () => {
        const error = new Error('DATABASE_URL missing');
        resolveDatabaseUrl.mockImplementationOnce(() => {
            throw error;
        });

        await import('src/db-migrate.cli.js');

        expect(spawnSync).not.toHaveBeenCalled();
        expect(process.exitCode).toBe(1);
        expect(logError).toHaveBeenCalledExactlyOnceWith({
            class: 'db-migrate.cli.ts',
            method: 'migrate',
            message: 'Database migration failed.',
            error,
        });
    });
});
