/**
 * @file apply-db-grants.spec.ts
 * @description Verifies schema-level grant policies, fail-closed role checks, rollback handling, and secret non-leakage in apply-db-grants.mjs.
 */

import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('apply-db-grants.mjs', () => {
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
         * Sentinel database password used to verify zero secret leakage in logs.
         */
        DB_SECRET = 'APPLY_GRANTS_SECRET_SENTINEL_999',
        /**
         * Valid migration connection URL containing the sentinel secret.
         */
        DATABASE_URL = `postgresql://app_migration:${DB_SECRET}@rds-writer.internal:5432/app_db`;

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
         * Role names returned by the mocked `pg_roles` lookup.
         */
        existingRoles: readonly string[],
        /**
         * Schema names returned by the mocked `pg_namespace` lookup.
         */
        ownedSchemas: readonly string[],
        /**
         * Optional SQL substring triggering a driver error.
         */
        failOnSqlSubstring: string | undefined,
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
        await import('infrastructure/script/db/apply-db-grants.mjs');
    }

    beforeEach(() => {
        vi.resetModules();
        originalExitCode = process.exitCode;
        process.exitCode = undefined;

        clientConfigs = [];
        queries = [];
        existingRoles = ['app_runtime', 'app_replica'];
        ownedSchemas = [];
        failOnSqlSubstring = undefined;
        stdoutChunks = [];
        stderrChunks = [];

        vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
            stdoutChunks.push(`${args.map(String).join(' ')}\n`);
        });
        vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
            stderrChunks.push(`${args.map(String).join(' ')}\n`);
        });

        connectMock = vi.fn<() => Promise<void>>(() => Promise.resolve());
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
                    Object.assign(new Error(`permission denied on ${DATABASE_URL} (${DB_SECRET})`), {
                        code: '42501',
                    }),
                );
            }

            if (sql.includes('FROM pg_namespace')) {
                return Promise.resolve({ rows: ownedSchemas.map((nspname) => ({ nspname })) });
            }

            if (sql.includes('FROM pg_roles')) {
                return Promise.resolve({ rows: existingRoles.map((rolname) => ({ rolname })) });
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
            },
        }));

        vi.stubEnv('DATABASE_URL', DATABASE_URL);
    });

    afterEach(() => {
        process.exitCode = originalExitCode;
        vi.unstubAllEnvs();
        vi.doUnmock('pg');
    });

    describe('environment and role existence preconditions', () => {
        it.each(['', '   '])('fails closed with code 1 when DATABASE_URL is %j', async (value) => {
            vi.stubEnv('DATABASE_URL', value);

            await runScript();

            expect(process.exitCode).toBe(1);
            expect(stdoutChunks.join('')).toBe('');
            expect(stderrChunks.join('')).toBe('Environment variable "DATABASE_URL" is required.\n');
            expect(clientConfigs).toHaveLength(0);
        });

        it.each([
            { present: [], missing: 'app_runtime, app_replica' },
            { present: ['app_runtime'], missing: 'app_replica' },
            { present: ['app_replica'], missing: 'app_runtime' },
        ])('fails closed with code 1 when required roles are missing ($missing)', async ({ present, missing }) => {
            existingRoles = present;

            await runScript();

            const stderr = stderrChunks.join('');

            expect(process.exitCode).toBe(1);
            expect(stdoutChunks.join('')).toBe('');
            expect(stderr).toBe(`Missing required database role(s): ${missing}.\n`);
            expect(stderr).not.toContain(DB_SECRET);
            expect(queries).toHaveLength(1);
            expect(endMock).toHaveBeenCalledTimes(1);
        });
    });

    describe('schema-level grant policy', () => {
        it('applies schema-level grants across owned application schemas in one transaction', async () => {
            ownedSchemas = ['admin', 'audit', 'idempotency', 'order', 'pgboss', 'user'];

            await runScript();

            const stdout = stdoutChunks.join('');

            expect(process.exitCode).toBe(0);
            expect(stderrChunks.join('')).toBe('');
            expect(stdout).toBe(
                'Applied schema-level grants for 6 schema(s) ([admin, audit, idempotency, order, pgboss, user]).\n',
            );
            expect(stdout).not.toContain(DB_SECRET);
            expect(clientConfigs).toEqual([{ connectionString: DATABASE_URL }]);
            expect(connectMock).toHaveBeenCalledTimes(1);
            expect(endMock).toHaveBeenCalledTimes(1);
            expect(queries).toHaveLength(3);

            const discoveryQuery = queries[1];

            expect(discoveryQuery?.sql).toContain('nspowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)');
            expect(discoveryQuery?.sql).toContain('NOT (nspname = ANY($1::text[]))');
            expect(discoveryQuery?.sql).toContain("nspname NOT LIKE 'pg\\_%' ESCAPE '\\'");
            expect(discoveryQuery?.values).toEqual([['public', 'drizzle', 'information_schema']]);

            const batchSql = queries[2]?.sql ?? '';

            expect(batchSql.startsWith('BEGIN;')).toBe(true);
            expect(batchSql.endsWith('COMMIT;')).toBe(true);

            // Every owned schema revokes PUBLIC routine execution.
            for (const schema of ownedSchemas) {
                expect(batchSql).toContain(`REVOKE EXECUTE ON ALL ROUTINES IN SCHEMA "${schema}" FROM PUBLIC;`);
            }

            // Exception 1: audit is append-only for app_runtime and read-only for app_replica.
            expect(batchSql).toContain('REVOKE ALL ON ALL TABLES IN SCHEMA "audit" FROM app_runtime;');
            expect(batchSql).toContain('GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA "audit" TO app_runtime;');
            expect(batchSql).toContain(
                'ALTER DEFAULT PRIVILEGES IN SCHEMA "audit" REVOKE ALL ON TABLES FROM app_runtime;',
            );
            expect(batchSql).toContain(
                'ALTER DEFAULT PRIVILEGES IN SCHEMA "audit" GRANT SELECT, INSERT ON TABLES TO app_runtime;',
            );
            expect(batchSql).not.toContain(
                'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "audit" TO app_runtime;',
            );
            expect(batchSql).toContain('GRANT SELECT ON ALL TABLES IN SCHEMA "audit" TO app_replica;');

            // Exception 2: idempotency and pgboss are closed to app_replica; pgboss grants routine EXECUTE to app_runtime.
            for (const internalSchema of ['idempotency', 'pgboss']) {
                expect(batchSql).toContain(
                    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${internalSchema}" TO app_runtime;`,
                );
                expect(batchSql).toContain(`REVOKE ALL ON ALL TABLES IN SCHEMA "${internalSchema}" FROM app_replica;`);
                expect(batchSql).toContain(
                    `REVOKE ALL ON ALL SEQUENCES IN SCHEMA "${internalSchema}" FROM app_replica;`,
                );
                expect(batchSql).toContain(
                    `REVOKE ALL ON ALL ROUTINES IN SCHEMA "${internalSchema}" FROM app_replica;`,
                );
                expect(batchSql).toContain(`REVOKE ALL ON SCHEMA "${internalSchema}" FROM app_replica;`);
                expect(batchSql).not.toContain(`GRANT USAGE ON SCHEMA "${internalSchema}" TO app_replica;`);
            }

            expect(batchSql).toContain('GRANT EXECUTE ON ALL ROUTINES IN SCHEMA "pgboss" TO app_runtime;');
            expect(batchSql).not.toContain('GRANT EXECUTE ON ALL ROUTINES IN SCHEMA "idempotency" TO app_runtime;');

            // Standard schemas (including future schemas like "order" and reserved-word "user"): full DML + replica SELECT.
            for (const standardSchema of ['admin', 'order', 'user']) {
                expect(batchSql).toContain(`GRANT USAGE ON SCHEMA "${standardSchema}" TO app_runtime;`);
                expect(batchSql).toContain(
                    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${standardSchema}" TO app_runtime;`,
                );
                expect(batchSql).toContain(
                    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "${standardSchema}" TO app_runtime;`,
                );
                expect(batchSql).toContain(`GRANT USAGE ON SCHEMA "${standardSchema}" TO app_replica;`);
                expect(batchSql).toContain(`GRANT SELECT ON ALL TABLES IN SCHEMA "${standardSchema}" TO app_replica;`);
                expect(batchSql).toContain(
                    `REVOKE ALL ON ALL SEQUENCES IN SCHEMA "${standardSchema}" FROM app_replica;`,
                );
            }
        });

        it('succeeds cleanly when zero owned application schemas exist yet', async () => {
            await runScript();

            expect(process.exitCode).toBe(0);
            expect(stderrChunks.join('')).toBe('');
            expect(stdoutChunks.join('')).toBe('Applied schema-level grants for 0 schema(s) ([]).\n');
            expect(queries).toHaveLength(2);
            expect(endMock).toHaveBeenCalledTimes(1);
        });
    });

    describe('database failure handling and secret sanitization', () => {
        it('rolls back, closes the client, and logs only the error code on SQL failure', async () => {
            ownedSchemas = ['admin', 'audit'];
            failOnSqlSubstring = 'IN SCHEMA "audit"';

            await runScript();

            const stderr = stderrChunks.join('');

            expect(process.exitCode).toBe(1);
            expect(stdoutChunks.join('')).toBe('');
            expect(stderr).toBe('Database grant application failed (code: 42501)\n');
            expect(stderr).not.toContain(DB_SECRET);
            expect(stderr).not.toContain('postgresql://');
            expect(queries.map(({ sql }) => sql)).toContain('ROLLBACK');
            expect(endMock).toHaveBeenCalledTimes(1);
        });
    });

    describe('CLI entrypoint', () => {
        it('runs as an executable CLI and fails closed when DATABASE_URL is absent', () => {
            const result = spawnSync(resolve(__dirname, 'apply-db-grants.mjs'), [], {
                encoding: 'utf8',
                env: { PATH: process.env['PATH'] },
            });

            expect(result.status).toBe(1);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain('Environment variable "DATABASE_URL" is required.');
        });
    });
});
