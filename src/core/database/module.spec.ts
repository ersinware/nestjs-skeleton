/**
 * @file module.spec.ts
 * @description Verifies primary and replica routing, pool ownership, and health-probe wiring.
 */

import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { QueryConfig, QueryResult } from 'pg';
import { ENV, Environment } from 'src/core/config';
import { TOKEN_DATABASE_CLIENT, TOKEN_DATABASE_REPLICA_CLIENT } from 'src/core/database/database-client.token';
import { runInDatabaseTransactionContext } from 'src/core/database/database-transaction-context';
import { DatabaseModule } from 'src/core/database/module';
import {
    TOKEN_DATABASE_HEALTH_PORT,
    TOKEN_DATABASE_REPLICA_HEALTH_PORT,
    type IDatabaseHealthPort,
} from 'src/core/database/port/database-health.port';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('DatabaseModule', () => {
    /**
     * Owns the production database providers until module shutdown.
     */
    let module: TestingModule | undefined;

    /**
     * Compiles the production module with a test-owned configuration and idle pools.
     *
     * @param overrides.DATABASE_REPLICA_URL Replica endpoint or a blank value supplied by the environment.
     * @param overrides.DATABASE_REPLICA_POOL_SIZE Explicit connection limit for the replica.
     * @returns Nest context exposing the database providers.
     */
    async function createModule(
        overrides: {
            readonly [ENV.DATABASE_REPLICA_URL]?: string;
            readonly [ENV.DATABASE_REPLICA_POOL_SIZE]?: number;
        } = {},
    ): Promise<TestingModule> {
        module = await Test.createTestingModule({
            imports: [
                ConfigModule.forRoot({
                    isGlobal: true,
                    ignoreEnvFile: true,
                    ignoreEnvVars: true,
                    skipProcessEnv: true,
                    load: [
                        () => ({
                            [ENV.NODE_ENV]: Environment.TEST,
                            [ENV.DATABASE_URL]: 'postgres://primary.invalid/test',
                            [ENV.DATABASE_POOL_SIZE]: 5,
                            [ENV.DATABASE_CONNECT_TIMEOUT]: 1,
                            [ENV.DATABASE_STATEMENT_TIMEOUT]: 2,
                            [ENV.DATABASE_QUERY_TIMEOUT]: 3,
                            [ENV.DATABASE_IDLE_TIMEOUT]: 10,
                            [ENV.DATABASE_MAX_LIFETIME]: 60,
                            ...overrides,
                        }),
                    ],
                }),
                DatabaseModule,
            ],
        }).compile();

        return module;
    }

    /**
     * Runs Nest shutdown once and releases ownership of the context.
     */
    async function closeModule() {
        const ownedModule = module;
        module = undefined;

        await ownedModule?.close();
    }

    afterEach(closeModule);

    it.each([
        ['unset', {}],
        ['blank', { [ENV.DATABASE_REPLICA_URL]: '' }],
    ] as const)('shares the primary client, probe, and pool when the replica URL is %s', async (_, overrides) => {
        const fixture = await createModule(overrides),
            primary = fixture.get<ReturnType<typeof drizzle>>(TOKEN_DATABASE_CLIENT),
            endPrimary = vi.spyOn(primary.$client, 'end');

        expect(fixture.get(TOKEN_DATABASE_REPLICA_CLIENT)).toBe(primary);
        expect(fixture.get(TOKEN_DATABASE_REPLICA_HEALTH_PORT)).toBe(fixture.get(TOKEN_DATABASE_HEALTH_PORT));

        await closeModule();

        expect(endPrimary).toHaveBeenCalledExactlyOnceWith();
    });

    it.each([
        ['replica limit', { [ENV.DATABASE_REPLICA_POOL_SIZE]: 2 }, 2],
        ['primary limit', {}, 5],
    ] as const)('configures a separate replica pool with the %s and closes both pools', async (_, overrides, max) => {
        const replicaUrl = 'postgres://replica.invalid/test',
            fixture = await createModule({ [ENV.DATABASE_REPLICA_URL]: replicaUrl, ...overrides }),
            primary = fixture.get<ReturnType<typeof drizzle>>(TOKEN_DATABASE_CLIENT),
            replica = fixture.get<ReturnType<typeof drizzle>>(TOKEN_DATABASE_REPLICA_CLIENT),
            endPrimary = vi.spyOn(primary.$client, 'end'),
            endReplica = vi.spyOn(replica.$client, 'end');

        expect(replica).not.toBe(primary);
        expect(replica.$client).not.toBe(primary.$client);
        expect(replica.$client.options).toMatchObject({ connectionString: replicaUrl, max });
        expect(primary.$client.options).toMatchObject({ connectionString: 'postgres://primary.invalid/test', max: 5 });
        expect(fixture.get(TOKEN_DATABASE_REPLICA_HEALTH_PORT)).not.toBe(fixture.get(TOKEN_DATABASE_HEALTH_PORT));

        await closeModule();

        expect(endPrimary).toHaveBeenCalledExactlyOnceWith();
        expect(endReplica).toHaveBeenCalledExactlyOnceWith();
    });

    it('keeps configured replica reads and health checks on the replica pool inside an ambient transaction', async () => {
        const fixture = await createModule({
                [ENV.DATABASE_REPLICA_URL]: 'postgres://replica.invalid/test',
            }),
            replica = fixture.get<ReturnType<typeof drizzle>>(TOKEN_DATABASE_REPLICA_CLIENT),
            primaryQuery = vi
                .spyOn(fixture.get<ReturnType<typeof drizzle>>(TOKEN_DATABASE_CLIENT).$client, 'query')
                .mockRejectedValue(new Error('Unexpected query on the primary pool')),
            replicaQuery = vi
                .spyOn<
                    {
                        query: (
                            query: QueryConfig,
                            values: unknown[],
                        ) => Promise<QueryResult<{ readonly value: number }>>;
                    },
                    'query'
                >(replica.$client, 'query')
                .mockResolvedValue({
                    command: 'SELECT',
                    rowCount: 1,
                    oid: 0,
                    fields: [],
                    rows: [{ value: 42 }],
                });

        await runInDatabaseTransactionContext(drizzle.mock(), async () => {
            await expect(replica.execute(sql`SELECT 42 AS value`)).resolves.toHaveProperty('rows', [{ value: 42 }]);
            await expect(
                fixture.get<IDatabaseHealthPort>(TOKEN_DATABASE_REPLICA_HEALTH_PORT).ping(),
            ).resolves.toBeUndefined();
        });

        expect(replicaQuery.mock.calls).toStrictEqual([
            [expect.objectContaining({ text: 'SELECT 42 AS value' }), []],
            [expect.objectContaining({ text: 'SELECT 1' }), []],
        ]);
        expect(primaryQuery).not.toHaveBeenCalled();
    });
});
