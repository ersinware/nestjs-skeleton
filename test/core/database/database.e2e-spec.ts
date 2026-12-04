/**
 * @file database.e2e-spec.ts
 * @description Verifies PostgreSQL connection routing, shutdown, and transaction boundaries.
 */

import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { ENV, validateConfig } from 'src/core/config';
import {
    DatabaseModule,
    TOKEN_DATABASE_CLIENT,
    TOKEN_DATABASE_HEALTH_PORT,
    TOKEN_DATABASE_REPLICA_CLIENT,
    TOKEN_DATABASE_REPLICA_HEALTH_PORT,
    TOKEN_TRANSACTION_PORT,
    type IDatabaseHealthPort,
    type ITransactionPort,
} from 'src/core/database';
import { ExceptionKind } from 'src/shared/exception';
import { TestCleaner } from 'test/shared/cleanup/test.cleaner';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('PostgreSQL database module', () => {
    TestCleaner.registerForSuite();

    /**
     * Boots the production database module with distinguishable connection URLs on the same test server.
     *
     * @param configureReplica Whether the replica has its own connection URL.
     * @returns The scenario-owned module.
     */
    async function createDatabaseTestModule(configureReplica = false): Promise<TestingModule> {
        const primaryUrl = new URL(validateConfig(process.env).DATABASE_URL),
            replicaUrl = new URL(primaryUrl);

        primaryUrl.searchParams.set('application_name', 'database-e2e-primary');
        replicaUrl.searchParams.set('application_name', 'database-e2e-replica');

        const module = await Test.createTestingModule({
            imports: [
                ConfigModule.forRoot({
                    isGlobal: true,
                    ignoreEnvFile: true,
                    skipProcessEnv: true,
                    validate: () =>
                        validateConfig({
                            ...process.env,
                            [ENV.DATABASE_URL]: primaryUrl.href,
                            [ENV.DATABASE_REPLICA_URL]: configureReplica ? replicaUrl.href : '',
                        }),
                }),
                DatabaseModule,
            ],
        }).compile();

        try {
            return await module.init();
        } catch (error) {
            await module.close();

            throw error;
        }
    }

    describe('connections', () => {
        /**
         * Driver failure that distinguishes a closed pool from an unavailable server.
         */
        const poolError = { cause: { message: 'Cannot use a pool after calling end on the pool' } };

        it('reuses the primary client and health probe when the replica is unset, then closes the shared pool', async () => {
            const module = await createDatabaseTestModule(),
                primary = module.get<NodePgDatabase>(TOKEN_DATABASE_CLIENT),
                replica = module.get<NodePgDatabase>(TOKEN_DATABASE_REPLICA_CLIENT);

            try {
                expect(replica).toBe(primary);
                expect(module.get<IDatabaseHealthPort>(TOKEN_DATABASE_REPLICA_HEALTH_PORT)).toBe(
                    module.get<IDatabaseHealthPort>(TOKEN_DATABASE_HEALTH_PORT),
                );

                const { rows } = await replica.execute(sql`
                    SELECT current_setting('application_name') AS name, current_setting('TimeZone') AS timezone
                `);

                expect(rows).toStrictEqual([{ name: 'database-e2e-primary', timezone: 'UTC' }]);
            } finally {
                await module.close();
            }

            await expect(primary.execute(sql`SELECT 1`)).rejects.toMatchObject(poolError);
        });

        it('routes configured replica reads outside the primary transaction and closes both pools', async () => {
            const module = await createDatabaseTestModule(true),
                primary = module.get<NodePgDatabase>(TOKEN_DATABASE_CLIENT),
                replica = module.get<NodePgDatabase>(TOKEN_DATABASE_REPLICA_CLIENT);

            try {
                expect(module.get<IDatabaseHealthPort>(TOKEN_DATABASE_REPLICA_HEALTH_PORT)).not.toBe(
                    module.get<IDatabaseHealthPort>(TOKEN_DATABASE_HEALTH_PORT),
                );

                const transactionPort = module.get<ITransactionPort>(TOKEN_TRANSACTION_PORT);
                await transactionPort.start(async () => {
                    const { rows: primaryRows } = await primary.execute(sql`
                        SELECT current_setting('application_name') AS name
                    `);

                    expect(primaryRows).toStrictEqual([{ name: 'database-e2e-primary' }]);

                    const { rows: replicaRows } = await replica.execute(sql`
                        SELECT current_setting('application_name') AS name, current_setting('TimeZone') AS timezone
                    `);

                    expect(replicaRows).toStrictEqual([{ name: 'database-e2e-replica', timezone: 'UTC' }]);
                });
            } finally {
                await module.close();
            }

            await expect(primary.execute(sql`SELECT 1`)).rejects.toMatchObject(poolError);
            await expect(replica.execute(sql`SELECT 1`)).rejects.toMatchObject(poolError);
        });
    });

    describe('transaction boundary', () => {
        /**
         * Independent PostgreSQL connection for observing committed rows.
         */
        let observerPool: Pool;

        /**
         * Scopes the production transaction port and injected client to one scenario.
         *
         * @param run Scenario that exercises the real transaction boundary.
         */
        async function withDatabaseModule(
            run: (transaction: ITransactionPort, database: NodePgDatabase) => Promise<void>,
        ) {
            const module = await createDatabaseTestModule();

            try {
                await run(
                    module.get<ITransactionPort>(TOKEN_TRANSACTION_PORT),
                    module.get<NodePgDatabase>(TOKEN_DATABASE_CLIENT),
                );
            } finally {
                await module.close();
            }
        }

        /**
         * Reads committed probe rows through a separate PostgreSQL connection.
         *
         * @returns The ordered probe IDs visible to the observer.
         */
        async function readCommittedIds(): Promise<readonly string[]> {
            const { rows } = await observerPool.query<{ readonly id: string }>(
                'SELECT id FROM public.database_transaction_probe ORDER BY id',
            );

            return rows.map(({ id }) => id);
        }

        beforeAll(async () => {
            observerPool = new Pool({ connectionString: validateConfig(process.env).DATABASE_URL, max: 1 });
            await observerPool.query(`
                CREATE TABLE public.database_transaction_probe (
                    id text PRIMARY KEY DEFERRABLE INITIALLY DEFERRED
                )
            `);
        });

        afterAll(async () => {
            try {
                await observerPool?.query('DROP TABLE IF EXISTS public.database_transaction_probe');
            } finally {
                await observerPool?.end();
            }
        });

        it('makes owner and joined writes visible together only after start commits', async () => {
            await withDatabaseModule(async (transaction, database) => {
                const result = await transaction.start(async () => {
                    await database.execute(sql`INSERT INTO public.database_transaction_probe VALUES ('owner')`);

                    const joined = await transaction.join(async () => {
                        await database.execute(sql`INSERT INTO public.database_transaction_probe VALUES ('joined')`);

                        return database.execute(sql`SELECT id FROM public.database_transaction_probe ORDER BY id`);
                    });

                    expect(joined.rows).toStrictEqual([{ id: 'joined' }, { id: 'owner' }]);
                    expect(await readCommittedIds()).toStrictEqual([]);
                    await expect(
                        transaction.start(() =>
                            database.execute(sql`
                        INSERT INTO public.database_transaction_probe VALUES ('nested')
                    `),
                        ),
                    ).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });

                    return 'committed-result';
                });

                expect(result).toBe('committed-result');
                expect(await readCommittedIds()).toStrictEqual(['joined', 'owner']);
            });
        });

        it('rolls back owner and joined writes when the owner fails after join returns', async () => {
            await withDatabaseModule(async (transaction, database) => {
                const error = new Error('Failure after join returned');

                await expect(
                    transaction.start(async () => {
                        await database.execute(sql`INSERT INTO public.database_transaction_probe VALUES ('owner')`);
                        await transaction.join(() =>
                            database.execute(sql`INSERT INTO public.database_transaction_probe VALUES ('joined')`),
                        );

                        throw error;
                    }),
                ).rejects.toBe(error);

                expect(await readCommittedIds()).toStrictEqual([]);
            });
        });

        it('rejects start when PostgreSQL fails the commit after the callback completes', async () => {
            await withDatabaseModule(async (transaction, database) => {
                let callbackCompleted = false;

                await expect(
                    transaction.start(async () => {
                        await database.execute(
                            sql`INSERT INTO public.database_transaction_probe VALUES ('duplicate'), ('duplicate')`,
                        );
                        callbackCompleted = true;
                    }),
                ).rejects.toMatchObject({
                    cause: { code: '23505', constraint: 'database_transaction_probe_pkey' },
                });

                expect(callbackCompleted).toBe(true);
                expect(await readCommittedIds()).toStrictEqual([]);
            });
        });
    });
});
