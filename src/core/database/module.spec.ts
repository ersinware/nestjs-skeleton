/**
 * @file module.spec.ts
 * @description Verifies primary and replica routing, pool ownership, and health-probe wiring.
 */

import { ConfigService } from '@nestjs/config';
import type { TestingModule } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool, QueryConfig, QueryResult } from 'pg';
import { ENV } from 'src/core/config';
import { TOKEN_DATABASE_CLIENT, TOKEN_DATABASE_REPLICA_CLIENT } from 'src/core/database/database-client.token';
import { runInDatabaseTransactionContext } from 'src/core/database/database-transaction-context';
import { DatabaseModule } from 'src/core/database/module';
import {
    TOKEN_DATABASE_HEALTH_PORT,
    TOKEN_DATABASE_REPLICA_HEALTH_PORT,
    type IDatabaseHealthPort,
} from 'src/core/database/port/database-health.port';
import { createTestConfigModule, createTestModule } from 'test/shared/test-module';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

describe('DatabaseModule', () => {
    /**
     * Compiles the production module with idle pools and scenario-owned replica settings.
     *
     * @param overrides.DATABASE_REPLICA_URL Replica endpoint or an empty string.
     * @param overrides.DATABASE_REPLICA_POOL_SIZE Explicit connection limit for the replica.
     * @returns Nest context exposing the database providers.
     */
    async function createModule(
        overrides: {
            readonly [ENV.DATABASE_REPLICA_URL]?: string;
            readonly [ENV.DATABASE_REPLICA_POOL_SIZE]?: number;
        } = {},
    ): Promise<TestingModule> {
        // Keep the original getter so other keys still use the module's validated configuration.
        const get = Object.getOwnPropertyDescriptors(ConfigService.prototype).get.value!,
            replicaConfig = vi.spyOn(ConfigService.prototype, 'get').mockImplementation(function (
                this: ConfigService,
                key,
                defaultValue,
                options,
            ): unknown {
                if (key === ENV.DATABASE_REPLICA_URL || key === ENV.DATABASE_REPLICA_POOL_SIZE) {
                    return overrides[key];
                }

                return get.call(this, key, defaultValue, options);
            });

        try {
            return await createTestModule({
                imports: [createTestConfigModule(), DatabaseModule],
                init: false,
            });
        } finally {
            replicaConfig.mockRestore();
        }
    }

    it.each([
        ['unset', {}],
        ['blank', { [ENV.DATABASE_REPLICA_URL]: '' }],
    ] as const)('shares the primary client, probe, and pool when the replica URL is %s', async (_, overrides) => {
        const module = await createModule(overrides);

        let endPrimary: MockInstance<Pool['end']>;

        try {
            const primary = module.get<ReturnType<typeof drizzle>>(TOKEN_DATABASE_CLIENT);
            endPrimary = vi.spyOn(primary.$client, 'end');

            expect(module.get(TOKEN_DATABASE_REPLICA_CLIENT)).toBe(primary);
            expect(module.get(TOKEN_DATABASE_REPLICA_HEALTH_PORT)).toBe(module.get(TOKEN_DATABASE_HEALTH_PORT));
        } finally {
            await module.close();
        }

        expect(endPrimary).toHaveBeenCalledExactlyOnceWith();
    });

    it.each([
        { limit: 'replica limit', overrides: { [ENV.DATABASE_REPLICA_POOL_SIZE]: 2 } },
        { limit: 'primary limit', overrides: {} },
    ])('configures a separate replica pool with the $limit and closes both pools', async ({ overrides }) => {
        const replicaUrl = 'postgres://replica.invalid/test',
            module = await createModule({ [ENV.DATABASE_REPLICA_URL]: replicaUrl, ...overrides });

        let endPrimary: MockInstance<Pool['end']>, endReplica: MockInstance<Pool['end']>;

        try {
            const config = module.get(ConfigService),
                primaryMax = config.getOrThrow<number>(ENV.DATABASE_POOL_SIZE),
                primary = module.get<ReturnType<typeof drizzle>>(TOKEN_DATABASE_CLIENT),
                replica = module.get<ReturnType<typeof drizzle>>(TOKEN_DATABASE_REPLICA_CLIENT);

            endPrimary = vi.spyOn(primary.$client, 'end');
            endReplica = vi.spyOn(replica.$client, 'end');

            expect(replica).not.toBe(primary);
            expect(replica.$client).not.toBe(primary.$client);
            expect(replica.$client.options).toMatchObject({
                connectionString: replicaUrl,
                max: overrides[ENV.DATABASE_REPLICA_POOL_SIZE] ?? primaryMax,
            });
            expect(primary.$client.options).toMatchObject({
                connectionString: config.getOrThrow<string>(ENV.DATABASE_URL),
                max: primaryMax,
            });
            expect(module.get(TOKEN_DATABASE_REPLICA_HEALTH_PORT)).not.toBe(module.get(TOKEN_DATABASE_HEALTH_PORT));
        } finally {
            await module.close();
        }

        expect(endPrimary).toHaveBeenCalledExactlyOnceWith();
        expect(endReplica).toHaveBeenCalledExactlyOnceWith();
    });

    describe('replica in a transaction', () => {
        /**
         * Owns the primary and replica pools for the scenario.
         */
        let module: TestingModule;

        beforeEach(async () => {
            module = await createModule({ [ENV.DATABASE_REPLICA_URL]: 'postgres://replica.invalid/test' });
        });

        afterEach(async () => {
            await module?.close();
        });

        it('keeps configured replica reads and health checks on the replica pool inside an ambient transaction', async () => {
            const replica = module.get<ReturnType<typeof drizzle>>(TOKEN_DATABASE_REPLICA_CLIENT),
                primaryQuery = vi
                    .spyOn(module.get<ReturnType<typeof drizzle>>(TOKEN_DATABASE_CLIENT).$client, 'query')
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
                    module.get<IDatabaseHealthPort>(TOKEN_DATABASE_REPLICA_HEALTH_PORT).ping(),
                ).resolves.toBeUndefined();
            });

            expect(replicaQuery.mock.calls).toStrictEqual([
                [expect.objectContaining({ text: 'SELECT 42 AS value' }), []],
                [expect.objectContaining({ text: 'SELECT 1' }), []],
            ]);
            expect(primaryQuery).not.toHaveBeenCalled();
        });
    });
});
