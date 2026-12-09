/**
 * @file database.e2e-spec.ts
 * @description Verifies PostgreSQL connection routing, shutdown, and transaction boundaries.
 */

import type { TestingModule } from '@nestjs/testing';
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
import { createTestConfigModule, createTestModule } from 'test/shared/test-module';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

describe('PostgreSQL database module', () => {
    /**
     * Base connection URL for the PostgreSQL server provisioned for this suite.
     */
    let databaseUrl: string;

    TestCleaner.registerForSuite();

    beforeAll(() => {
        databaseUrl = validateConfig(process.env).DATABASE_URL;
    });

    /**
     * Boots the production database module with distinguishable connection URLs on the same test server.
     *
     * @param configureReplica Whether the replica has its own connection URL.
     * @returns The scenario-owned module.
     */
    function createDatabaseTestModule(configureReplica = false): Promise<TestingModule> {
        const primaryUrl = new URL(databaseUrl),
            replicaUrl = new URL(databaseUrl);

        primaryUrl.searchParams.set('application_name', 'database-e2e-primary');
        replicaUrl.searchParams.set('application_name', 'database-e2e-replica');

        return createTestModule({
            imports: [
                createTestConfigModule({
                    values: {
                        [ENV.DATABASE_URL]: primaryUrl.href,
                        [ENV.DATABASE_REPLICA_URL]: configureReplica ? replicaUrl.href : '',
                    },
                }),
                DatabaseModule,
            ],
        });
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

                await module.get<ITransactionPort>(TOKEN_TRANSACTION_PORT).start(async () => {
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
        let /**
             * Independent PostgreSQL connection for observing committed rows.
             */
            observerPool: Pool,
            /**
             * Owns the production transaction providers for the scenario.
             */
            module: TestingModule;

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
            observerPool = new Pool({ connectionString: databaseUrl, max: 1 });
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

        beforeEach(async () => {
            await observerPool.query('TRUNCATE TABLE public.database_transaction_probe');
            module = await createDatabaseTestModule();
        });

        afterEach(async () => {
            await module?.close();
        });

        it('makes owner and joined writes visible together only after start commits', async () => {
            const transactionPort = module.get<ITransactionPort>(TOKEN_TRANSACTION_PORT),
                database = module.get<NodePgDatabase>(TOKEN_DATABASE_CLIENT),
                result = await transactionPort.start(async () => {
                    await database.execute(sql`INSERT INTO public.database_transaction_probe VALUES ('owner')`);

                    const { rows } = await transactionPort.join(async () => {
                        await database.execute(sql`INSERT INTO public.database_transaction_probe VALUES ('joined')`);

                        return database.execute(sql`SELECT id FROM public.database_transaction_probe ORDER BY id`);
                    });

                    expect(rows).toStrictEqual([{ id: 'joined' }, { id: 'owner' }]);
                    expect(await readCommittedIds()).toStrictEqual([]);
                    await expect(
                        transactionPort.start(() =>
                            database.execute(sql`INSERT INTO public.database_transaction_probe VALUES ('nested')`),
                        ),
                    ).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });

                    return 'committed-result';
                });

            expect(result).toBe('committed-result');
            expect(await readCommittedIds()).toStrictEqual(['joined', 'owner']);
        });

        it('rolls back owner and joined writes when the owner fails after join returns', async () => {
            const transactionPort = module.get<ITransactionPort>(TOKEN_TRANSACTION_PORT),
                database = module.get<NodePgDatabase>(TOKEN_DATABASE_CLIENT),
                error = new Error('Failure after join returned');

            await expect(
                transactionPort.start(async () => {
                    await database.execute(sql`INSERT INTO public.database_transaction_probe VALUES ('owner')`);
                    await transactionPort.join(() =>
                        database.execute(sql`INSERT INTO public.database_transaction_probe VALUES ('joined')`),
                    );

                    throw error;
                }),
            ).rejects.toBe(error);

            expect(await readCommittedIds()).toStrictEqual([]);
        });

        it('rejects start when PostgreSQL fails the commit after the callback completes', async () => {
            let callbackCompleted = false;

            await expect(
                module.get<ITransactionPort>(TOKEN_TRANSACTION_PORT).start(async () => {
                    await module
                        .get<NodePgDatabase>(TOKEN_DATABASE_CLIENT)
                        .execute(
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
