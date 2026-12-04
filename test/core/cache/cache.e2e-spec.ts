/**
 * @file cache.e2e-spec.ts
 * @description Verifies the production cache port and cache connection lifecycle against Redis.
 */

import { ConfigService } from '@nestjs/config';
import type { TestingModule } from '@nestjs/testing';
import Redis from 'ioredis';
import { once } from 'node:events';
import { CacheModule, TOKEN_CACHE_PORT, type ICachePort } from 'src/core/cache';
import { TOKEN_CACHE_CONNECTION } from 'src/core/cache/cache-connection.token';
import { ENV, validateConfig } from 'src/core/config';
import { TestCleaner } from 'test/shared/cleanup/test.cleaner';
import { createTestConfigModule, createTestModule } from 'test/shared/test-module';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

describe('Redis cache module', () => {
    TestCleaner.registerForSuite();

    /**
     * Redis client used by the suite to read and seed server state directly.
     */
    let observerRedis: Redis;

    /**
     * Waits for a scenario connection to accept cache commands.
     *
     * @param client Redis connection owned by the current Nest module.
     */
    async function waitForCacheRedis(client: Redis) {
        if (client.status !== 'ready') {
            await once(client, 'ready', { signal: AbortSignal.timeout(5000) });
        }
    }

    beforeAll(() => {
        const configService = new ConfigService(validateConfig(process.env)),
            password = configService.getOrThrow<string>(ENV.REDIS_CACHE_PASSWORD);

        observerRedis = new Redis({
            host: configService.getOrThrow<string>(ENV.REDIS_CACHE_HOST),
            port: configService.getOrThrow<number>(ENV.REDIS_CACHE_PORT),
            ...(password && { password }),
            ...(configService.getOrThrow<boolean>(ENV.REDIS_CACHE_TLS) && { tls: {} }),
            lazyConnect: true,
            retryStrategy: () => null,
        });
    });

    afterAll(() => {
        observerRedis?.disconnect();
    });

    describe('cache operations', () => {
        let /**
             * Production module owned by the current scenario.
             */
            module: TestingModule,
            /**
             * Cache operations exposed to application callers.
             */
            cachePort: ICachePort,
            /**
             * Production connection used to inject availability failures.
             */
            cacheRedisClient: Redis;

        beforeEach(async () => {
            module = await createTestModule({ imports: [createTestConfigModule(), CacheModule] });

            cachePort = module.get(TOKEN_CACHE_PORT);
            cacheRedisClient = module.get(TOKEN_CACHE_CONNECTION);

            await waitForCacheRedis(cacheRedisClient);
        });

        afterEach(async () => {
            await module?.close();
        });

        it('reads, replaces, and removes a value in the configured cache store', async () => {
            const key = 'cache-module:projection';

            expect(await cachePort.get(key)).toBeNull();

            const value = { name: 'Cached projection', version: 1 };
            await cachePort.set(key, value);

            expect(await observerRedis.get(key)).toBe(JSON.stringify(value));
            expect(await observerRedis.pttl(key)).toBe(-1);
            expect(await cachePort.get(key)).toEqual(value);

            await cachePort.set(key, 'updated');

            expect(await cachePort.get(key)).toBe('updated');

            await cachePort.delete(key);

            expect(await observerRedis.get(key)).toBeNull();
        });

        it('returns a cache miss after Redis expires the entry', async () => {
            const key = 'cache-module:expiring-projection';
            await cachePort.set(key, 'cached', 1);

            const remainingTtlMs = await observerRedis.pttl(key);

            expect(remainingTtlMs).toBeGreaterThan(0);
            expect(remainingTtlMs).toBeLessThanOrEqual(1000);
            await expect.poll(() => cachePort.get(key), { timeout: 3000 }).toBeNull();
        });

        it('treats a lost connection as a miss on reads and a no-op on writes and deletes', async () => {
            const key = 'cache-module:retained-projection';
            await cachePort.set(key, 'retained');

            const connectionEnded = once(cacheRedisClient, 'end', { signal: AbortSignal.timeout(5000) });
            cacheRedisClient.disconnect();
            await connectionEnded;

            try {
                expect(await cachePort.get(key)).toBeNull();
                await expect(cachePort.set(key, 'replacement')).resolves.toBeUndefined();
                await expect(cachePort.delete(key)).resolves.toBeUndefined();
                expect(await observerRedis.get(key)).toBe('retained');
            } finally {
                await cacheRedisClient.connect();
            }

            expect(await cachePort.get(key)).toBe('retained');
        });

        it('propagates a Redis command error when the stored key is of the wrong type', async () => {
            const key = 'cache-module:incompatible-key';
            await observerRedis.hset(key, 'name', 'Stored as a hash');

            await expect(cachePort.get(key)).rejects.toThrow(/WRONGTYPE/u);
        });
    });

    it('closes the cache connection when Nest shuts down the module', async () => {
        const module = await createTestModule({ imports: [createTestConfigModule(), CacheModule] }),
            cacheRedisClient = module.get<Redis>(TOKEN_CACHE_CONNECTION);

        try {
            let clientId: number;

            try {
                await waitForCacheRedis(cacheRedisClient);

                clientId = await cacheRedisClient.client('ID');

                expect(await observerRedis.client('LIST', 'ID', clientId)).toContain(`id=${clientId} `);
            } finally {
                await module.close();
            }

            await expect.poll(() => observerRedis.client('LIST', 'ID', clientId)).toBe('');
        } finally {
            cacheRedisClient.disconnect();
        }
    });
});
