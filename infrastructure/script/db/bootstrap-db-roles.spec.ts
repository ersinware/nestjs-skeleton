/**
 * @file bootstrap-db-roles.spec.ts
 * @description Verifies idempotent role creation, SCRAM-SHA-256 password sync, fail-closed validation, and secret non-leakage in bootstrap-db-roles.mjs.
 */

import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('bootstrap-db-roles.mjs', () => {
    /**
     * Recorded SQL statement and optional bind parameters.
     */
    type RecordedQuery = {
        /**
         * SQL statement string passed to `client.query`.
         */
        readonly sql: string;

        /**
         * Optional parameter list passed to `client.query`.
         */
        readonly values?: readonly unknown[];
    };

    const /**
         * Sentinel master password used to verify zero secret leakage in logs.
         */
        MASTER_SECRET = 'MASTER_SECRET_SENTINEL_123',
        /**
         * Sentinel migration role password including a quote and percent-encoded characters.
         */
        MIGRATION_SECRET = "MIGRATION_P'ASS%20SENTINEL",
        /**
         * Sentinel runtime role password used to verify zero secret leakage in logs.
         */
        RUNTIME_SECRET = 'RUNTIME_SECRET_SENTINEL_456',
        /**
         * Sentinel replica role password used to verify zero secret leakage in logs.
         */
        REPLICA_SECRET = 'REPLICA_SECRET_SENTINEL_789';

    let /**
         * Preserves the caller's exit code across CLI executions.
         */
        originalExitCode: typeof process.exitCode,
        /**
         * Captures connection config passed to `new pg.Client(...)`.
         */
        clientConfigs: pg.ClientConfig[],
        /**
         * Records SQL statements executed against the mocked client.
         */
        queries: RecordedQuery[],
        /**
         * Optional SQL substring triggering a driver error.
         */
        failOnSqlSubstring: string | undefined,
        /**
         * Optional error thrown during `client.connect()`.
         */
        failOnConnect: Error | undefined,
        /**
         * Captures `client.connect()` calls.
         */
        connectMock: Mock<() => Promise<void>>,
        /**
         * Captures `client.end()` calls.
         */
        endMock: Mock<() => Promise<void>>,
        /**
         * Captures `console.log` messages.
         */
        stdoutChunks: string[],
        /**
         * Captures `console.error` messages.
         */
        stderrChunks: string[];

    /**
     * Imports and runs the CLI entrypoint under the current mocked environment.
     */
    async function runScript(): Promise<void> {
        await import('infrastructure/script/db/bootstrap-db-roles.mjs');
    }

    /**
     * Stubs a valid bootstrap environment map with optional key overrides.
     *
     * @param overrides Environment keys to override.
     */
    function stubBootstrapEnv(overrides: Readonly<Record<string, string | undefined>> = {}): void {
        for (const [key, value] of Object.entries({
            DB_HOST: 'rds-writer.internal',
            DB_PORT: '5432',
            DB_NAME: 'app_db',
            DB_MASTER_USERNAME: 'postgres',
            DB_MASTER_PASSWORD: MASTER_SECRET,
            DB_MIGRATION_URL: `postgresql://app_migration:${encodeURIComponent(MIGRATION_SECRET)}@rds-writer.internal:5432/app_db`,
            DATABASE_URL: `postgresql://app_runtime:${encodeURIComponent(RUNTIME_SECRET)}@rds-writer.internal:5432/app_db`,
            DATABASE_REPLICA_URL: `postgresql://app_replica:${encodeURIComponent(REPLICA_SECRET)}@rds-reader.internal:5432/app_db`,
            ...overrides,
        } as const)) {
            vi.stubEnv(key, value);
        }
    }

    /**
     * Verifies that none of the sentinel secrets appear in output text.
     *
     * @param output Combined stdout and stderr text.
     */
    function expectNoSecretLeak(output: string): void {
        expect(output).not.toContain(MASTER_SECRET);
        expect(output).not.toContain(MIGRATION_SECRET);
        expect(output).not.toContain(encodeURIComponent(MIGRATION_SECRET));
        expect(output).not.toContain(RUNTIME_SECRET);
        expect(output).not.toContain(REPLICA_SECRET);
        expect(output).not.toContain('rds-writer.internal');
        expect(output).not.toContain('rds-reader.internal');
    }

    beforeEach(() => {
        vi.resetModules();
        originalExitCode = process.exitCode;
        process.exitCode = undefined;

        clientConfigs = [];
        queries = [];
        failOnSqlSubstring = undefined;
        failOnConnect = undefined;
        stdoutChunks = [];
        stderrChunks = [];

        vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
            stdoutChunks.push(`${args.map(String).join(' ')}\n`);
        });
        vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
            stderrChunks.push(`${args.map(String).join(' ')}\n`);
        });

        connectMock = vi.fn<() => Promise<void>>(() =>
            failOnConnect ? Promise.reject(failOnConnect) : Promise.resolve(),
        );
        endMock = vi.fn<() => Promise<void>>(() => Promise.resolve());

        /**
         * Records the CLI's SQL and simulates the configured database response.
         *
         * @param sql Statement sent to PostgreSQL.
         * @param values Bound parameters, if supplied.
         * @returns Rows visible to the CLI.
         */
        function query(
            sql: string,
            values?: readonly unknown[],
        ): Promise<{ readonly rows: ReadonlyArray<Record<string, unknown>> }> {
            queries.push(values !== undefined ? { sql, values } : { sql });

            if (failOnSqlSubstring && sql.includes(failOnSqlSubstring)) {
                return Promise.reject(
                    Object.assign(new Error(`syntax error near ${RUNTIME_SECRET} in ${sql} (${MASTER_SECRET})`), {
                        code: '42601',
                    }),
                );
            }

            return Promise.resolve({ rows: [] });
        }

        vi.doMock('pg', () => ({
            default: {
                Client: vi.fn(function (config: pg.ClientConfig) {
                    clientConfigs.push(config);

                    return {
                        connect: connectMock,
                        query,
                        end: endMock,
                    };
                }),
                escapeIdentifier: pg.escapeIdentifier,
                escapeLiteral: pg.escapeLiteral,
            },
        }));

        stubBootstrapEnv();
    });

    afterEach(() => {
        process.exitCode = originalExitCode;
        vi.unstubAllEnvs();
        vi.doUnmock('pg');
    });

    describe('successful idempotent bootstrap', () => {
        it('executes a single transactional SQL batch creating roles, syncing SCRAM-SHA-256 passwords, and locking down PUBLIC privileges', async () => {
            await runScript();

            const stdout = stdoutChunks.join(''),
                stderr = stderrChunks.join('');

            expect(process.exitCode).toBe(0);
            expect(stderr).toBe('');
            expect(stdout).toBe('Database roles bootstrapped.\n');
            expectNoSecretLeak(stdout + stderr);
            expect(clientConfigs).toEqual([
                {
                    host: 'rds-writer.internal',
                    port: 5432,
                    database: 'app_db',
                    user: 'postgres',
                    password: MASTER_SECRET,
                },
            ]);
            expect(connectMock).toHaveBeenCalledTimes(1);
            expect(endMock).toHaveBeenCalledTimes(1);
            expect(queries).toHaveLength(1);

            const batchSql = queries[0]?.sql ?? '';

            expect(batchSql.startsWith('BEGIN;')).toBe(true);
            expect(batchSql.endsWith('COMMIT;')).toBe(true);
            expect(batchSql).toContain("SET LOCAL password_encryption = 'scram-sha-256';");
            expect(batchSql).toContain(
                "IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_migration') THEN CREATE ROLE app_migration LOGIN; END IF;",
            );
            expect(batchSql).toContain(
                "IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_runtime') THEN CREATE ROLE app_runtime LOGIN; END IF;",
            );
            expect(batchSql).toContain(
                "IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_replica') THEN CREATE ROLE app_replica LOGIN; END IF;",
            );
            expect(batchSql).toContain(`ALTER ROLE app_migration WITH LOGIN PASSWORD 'MIGRATION_P''ASS%20SENTINEL';`);
            expect(batchSql).toContain(`ALTER ROLE app_runtime WITH LOGIN PASSWORD '${RUNTIME_SECRET}';`);
            expect(batchSql).toContain(`ALTER ROLE app_replica WITH LOGIN PASSWORD '${REPLICA_SECRET}';`);
            expect(batchSql).toContain('REVOKE ALL ON DATABASE "app_db" FROM PUBLIC;');
            expect(batchSql).toContain('REVOKE ALL ON SCHEMA public FROM PUBLIC;');
            expect(batchSql).toContain('GRANT CONNECT, CREATE ON DATABASE "app_db" TO app_migration;');
            expect(batchSql).toContain('GRANT CONNECT ON DATABASE "app_db" TO app_runtime, app_replica;');
            expect(batchSql).toContain('GRANT app_migration TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;');
            expect(batchSql).toContain('SET LOCAL ROLE app_migration;');
            expect(batchSql).toContain('ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON ROUTINES FROM PUBLIC;');
        });
    });

    describe('fail-closed environment validation', () => {
        it.each([
            'DB_HOST',
            'DB_PORT',
            'DB_NAME',
            'DB_MASTER_USERNAME',
            'DB_MASTER_PASSWORD',
            'DB_MIGRATION_URL',
            'DATABASE_URL',
            'DATABASE_REPLICA_URL',
        ])('exits with code 1 when %s is missing or blank without connecting', async (missingKey) => {
            vi.stubEnv(missingKey, '   ');

            await runScript();

            const stderr = stderrChunks.join('');

            expect(process.exitCode).toBe(1);
            expect(stdoutChunks.join('')).toBe('');
            expect(stderr).toBe(`Environment variable "${missingKey}" is required.\n`);
            expectNoSecretLeak(stderr);
            expect(clientConfigs).toEqual([]);
        });

        it.each(['abc', '0', '65536', '54.32'])('rejects invalid DB_PORT "%s"', async (invalidPort) => {
            vi.stubEnv('DB_PORT', invalidPort);

            await runScript();

            expect(process.exitCode).toBe(1);
            expect(stderrChunks.join('')).toContain('DB_PORT');
            expect(clientConfigs).toEqual([]);
        });

        it.each([
            {
                label: 'malformed URL',
                overrides: { DB_MIGRATION_URL: `not-a-url-${MIGRATION_SECRET}` },
                expectedMessage: 'must be a valid PostgreSQL URL',
            },
            {
                label: 'non-PostgreSQL scheme',
                overrides: { DATABASE_URL: `https://app_runtime:${RUNTIME_SECRET}@rds-writer.internal:5432/app_db` },
                expectedMessage: 'postgres:// or postgresql://',
            },
            {
                label: 'mismatched role username',
                overrides: {
                    DATABASE_REPLICA_URL: `postgresql://wrong_user:${REPLICA_SECRET}@rds-reader.internal:5432/app_db`,
                },
                expectedMessage: 'username must be "app_replica"',
            },
            {
                label: 'empty password',
                overrides: { DATABASE_URL: 'postgresql://app_runtime@rds-writer.internal:5432/app_db' },
                expectedMessage: 'non-empty password',
            },
        ])('rejects $label without leaking URLs or passwords', async ({ overrides, expectedMessage }) => {
            stubBootstrapEnv(overrides);

            await runScript();

            const stderr = stderrChunks.join('');

            expect(process.exitCode).toBe(1);
            expect(stdoutChunks.join('')).toBe('');
            expect(stderr).toContain(expectedMessage);
            expectNoSecretLeak(stderr);
            expect(clientConfigs).toEqual([]);
        });
    });

    describe('database failure handling and secret sanitization', () => {
        it('rolls back the transaction, closes the client, and logs only the error code on SQL failure', async () => {
            failOnSqlSubstring = 'ALTER ROLE app_runtime';

            await runScript();

            const stdout = stdoutChunks.join(''),
                stderr = stderrChunks.join('');

            expect(process.exitCode).toBe(1);
            expect(stdout).toBe('');
            expect(stderr).toBe('Database role bootstrap failed (code: 42601)\n');
            expectNoSecretLeak(stdout + stderr);
            expect(queries.map(({ sql }) => sql)).toContain('ROLLBACK');
            expect(endMock).toHaveBeenCalledTimes(1);
        });

        it('exits with code 1 and logs only the error code when initial connect fails', async () => {
            failOnConnect = Object.assign(new Error(`auth failed for ${MASTER_SECRET}`), {
                code: '28P01',
            });

            await runScript();

            const stderr = stderrChunks.join('');

            expect(process.exitCode).toBe(1);
            expect(stderr).toBe('Database role bootstrap failed (code: 28P01)\n');
            expectNoSecretLeak(stderr);
            expect(endMock).toHaveBeenCalledTimes(1);
        });
    });

    describe('CLI entrypoint', () => {
        it('runs as an executable CLI and fails closed when required env vars are absent', () => {
            const result = spawnSync(resolve(__dirname, 'bootstrap-db-roles.mjs'), [], {
                encoding: 'utf8',
                env: { PATH: process.env['PATH'] },
            });

            expect(result.status).toBe(1);
            expect(result.stdout).toBe('');
            expect(result.stderr).toMatch(/Environment variable ".+" is required\./);
        });
    });
});
