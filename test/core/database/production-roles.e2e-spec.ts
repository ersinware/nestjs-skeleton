/**
 * @file production-roles.e2e-spec.ts
 * @description Exercises the operator bootstrap and migration grants against an isolated database on the disposable test cluster.
 */

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv, promisify } from 'node:util';
import { Client, escapeIdentifier } from 'pg';
import { describe, expect, it } from 'vitest';

describe('PostgreSQL production role lifecycle', () => {
    /**
     * Connects as the requested login so PostgreSQL enforces authentication and effective permissions.
     *
     * @param connectionString Scenario-owned database URL.
     * @param action Work to perform before disconnecting.
     */
    async function withLogin(connectionString: string, action: (client: Client) => Promise<void>): Promise<void> {
        const client = new Client({ connectionString });

        try {
            await client.connect();
            await action(client);
        } finally {
            await client.end();
        }
    }

    it('reconciles grants after migration while preserving append-only audit and replica isolation', async () => {
        const service = new URL(
            process.env['DATABASE_URL'] ?? parseEnv(readFileSync('.env.test', 'utf8'))['DATABASE_URL'] ?? '',
        );

        // Bootstrap changes cluster-wide logins. Never reuse an existing application role.
        expect(service.hostname).toBe('127.0.0.1');
        expect(service.username).toBe('postgres');
        expect(service.pathname).toBe('/postgres');
        expect(service.search).toBe('');

        await withLogin(service.href, async (admin) => {
            expect(
                (
                    await admin.query(
                        "SELECT rolname FROM pg_roles WHERE rolname IN ('app_migration','app_runtime','app_replica')",
                    )
                ).rows,
            ).toEqual([]);

            const database = 'roles_' + randomUUID().replaceAll('-', ''),
                quotedDatabase = escapeIdentifier(database);

            await admin.query(`CREATE DATABASE ${quotedDatabase}`);

            try {
                const target = `${service.host}/${database}`,
                    migration = `postgres://app_migration:migration-test@${target}`,
                    runtime = `postgres://app_runtime:runtime-test@${target}`,
                    replica = `postgres://app_replica:replica-test@${target}`,
                    path = process.env['PATH'],
                    operator = {
                        PATH: path,
                        DB_HOST: service.hostname,
                        DB_PORT: service.port,
                        DB_NAME: database,
                        DB_MASTER_USERNAME: service.username,
                        DB_MASTER_PASSWORD: decodeURIComponent(service.password),
                        DB_MIGRATION_URL: migration,
                        DATABASE_URL: runtime,
                        DATABASE_REPLICA_URL: replica,
                    } as const satisfies NodeJS.ProcessEnv,
                    run = promisify(execFile),
                    bootstrap = ['run', 'db:bootstrap'] as const;

                await run('npm', bootstrap, {
                    env: { ...operator, DATABASE_URL: `postgres://app_runtime:initial-test@${target}` },
                });
                await run('npm', bootstrap, { env: operator });

                const owner = { PATH: path, DATABASE_URL: migration } as const satisfies NodeJS.ProcessEnv;
                await run('npm', ['run', 'db:migrate'], { env: owner });

                const applyGrants = ['run', 'db:grants:apply'] as const;
                await run('npm', applyGrants, { env: owner });
                await withLogin(migration, async (client) => {
                    await client.query('GRANT DELETE ON audit.audit TO app_runtime');
                    await client.query('GRANT USAGE ON SCHEMA idempotency TO app_replica');
                    await client.query('GRANT SELECT ON idempotency.idempotency TO app_replica');
                    await client.query('CREATE TABLE admin.role_probe (id serial PRIMARY KEY)');
                    await client.query(
                        'CREATE FUNCTION pgboss.role_probe() RETURNS integer LANGUAGE SQL AS $$ SELECT 1 $$',
                    );
                });

                await run('npm', applyGrants, { env: owner });
                // Exercise owner defaults before another reconciliation can repair missing privileges.
                await withLogin(migration, async (client) => {
                    await client.query('CREATE TABLE audit.future_entry (id integer)');
                    await client.query(
                        'CREATE FUNCTION admin.private_probe() RETURNS integer LANGUAGE SQL AS $$ SELECT 1 $$',
                    );
                });

                const id = randomUUID(),
                    auditAction = 'role-test',
                    denied = { code: '42501' } as const,
                    privateProbe = 'SELECT admin.private_probe()',
                    createSchema = 'CREATE SCHEMA unexpected',
                    selectJob = 'SELECT id FROM pgboss.job LIMIT 1',
                    callJobRoutine = 'SELECT pgboss.role_probe() AS value';

                await withLogin(runtime, async (client) => {
                    await client.query('INSERT INTO audit.audit (id, action, occurred_at) VALUES ($1, $2, now())', [
                        id,
                        auditAction,
                    ]);
                    await client.query('INSERT INTO audit.future_entry VALUES (1)');
                    await client.query('INSERT INTO admin.role_probe DEFAULT VALUES');

                    expect((await client.query('UPDATE admin.role_probe SET id = 2 RETURNING id')).rows).toEqual([
                        { id: 2 },
                    ]);
                    expect((await client.query('DELETE FROM admin.role_probe')).rowCount).toBe(1);

                    await client.query("INSERT INTO idempotency.idempotency (key, fingerprint) VALUES ($1, 'test')", [
                        id,
                    ]);
                    await client.query(selectJob);

                    expect((await client.query(callJobRoutine)).rows).toEqual([{ value: 1 }]);

                    for (const sql of [
                        'DELETE FROM audit.audit',
                        "UPDATE audit.audit SET action = 'edited'",
                        'TRUNCATE audit.audit',
                        'DELETE FROM audit.future_entry',
                        'CREATE TABLE admin.unexpected (id integer)',
                        privateProbe,
                        createSchema,
                        'SELECT * FROM drizzle.__drizzle_migrations',
                    ]) {
                        await expect(client.query(sql), sql).rejects.toMatchObject(denied);
                    }
                });

                await withLogin(replica, async (client) => {
                    expect((await client.query('SELECT action FROM audit.audit WHERE id = $1', [id])).rows).toEqual([
                        { action: auditAction },
                    ]);

                    await client.query('SELECT id FROM admin.admin LIMIT 1');
                    await client.query('SELECT id FROM "user"."user" LIMIT 1');

                    for (const sql of [
                        'DELETE FROM admin.admin',
                        'INSERT INTO audit.future_entry VALUES (2)',
                        'SELECT * FROM idempotency.idempotency',
                        selectJob,
                        callJobRoutine,
                        privateProbe,
                        createSchema,
                    ]) {
                        await expect(client.query(sql), sql).rejects.toMatchObject(denied);
                    }
                });
            } finally {
                await admin.query(`DROP DATABASE ${quotedDatabase}`);
                await admin.query('DROP ROLE IF EXISTS app_runtime, app_replica, app_migration');
            }
        });
    }, 30_000);
});
