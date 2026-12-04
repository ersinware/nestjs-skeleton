/**
 * @file rate-limit-counter.adapter.e2e-spec.ts
 * @description Verifies shared atomic admission, expiry and failure recovery against real Redis.
 */

import { ConfigService } from '@nestjs/config';
import type { TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { RedisClientType } from 'redis';
import { ENV } from 'src/core/config';
import { RateLimitingModule } from 'src/core/security/rate-limiting';
import { RateLimitCounterAdapter } from 'src/core/security/rate-limiting/adapter/rate-limit-counter.adapter';
import {
    TOKEN_RATE_LIMIT_COUNTER_PORT,
    type IRateLimitCounterPort,
} from 'src/core/security/rate-limiting/port/rate-limit-counter.port';
import { TOKEN_RATE_LIMIT_CONNECTION } from 'src/core/security/rate-limiting/rate-limit-connection.token';
import { ExceptionKind } from 'src/shared/exception';
import { TestCleaner } from 'test/shared/cleanup/test.cleaner';
import { createTestModule } from 'test/shared/test-module';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

describe('Redis rate-limit counter', () => {
    TestCleaner.registerForSuite();

    let /**
         * Owns the production connection and counter for the current test.
         */
        module: TestingModule,
        /**
         * Production connection used for Redis observation and fault injection.
         */
        rateLimitingRedisClient: RedisClientType,
        /**
         * Counter resolved through the production module.
         */
        counterPort: IRateLimitCounterPort;

    /**
     * Starts the production rate-limiting module and waits for its Redis connection.
     *
     * @returns Initialized module whose caller owns shutdown.
     * @throws {Error} If module initialization or Redis connection readiness fails.
     */
    async function startRateLimitingModule(): Promise<TestingModule> {
        const module = await createTestModule({ imports: [RateLimitingModule] });

        try {
            const connection = module.get<RedisClientType>(TOKEN_RATE_LIMIT_CONNECTION);
            if (!connection.isReady) {
                await once(connection, 'ready');
            }

            return module;
        } catch (error) {
            await module.close();

            throw error;
        }
    }

    beforeEach(async () => {
        module = await startRateLimitingModule();
        rateLimitingRedisClient = module.get(TOKEN_RATE_LIMIT_CONNECTION);
        counterPort = module.get(TOKEN_RATE_LIMIT_COUNTER_PORT);
    });

    afterEach(async () => {
        await module?.close();
    });

    it('enforces one atomic budget across independent Redis connections', async () => {
        const secondModule = await startRateLimitingModule();

        try {
            const [seconds] = await rateLimitingRedisClient.time(),
                // Leave room before the next fixed-window boundary so carry-over cannot alter the assertion.
                windowSeconds = [60, 127, 241].find((window) => Number(seconds) % window < window - 5) ?? 86_400,
                attempt = {
                    key: `admission:${randomUUID()}`,
                    limit: 1,
                    windowSeconds,
                    blockDurationSeconds: 10,
                } as const,
                secondCounter = secondModule.get<IRateLimitCounterPort>(TOKEN_RATE_LIMIT_COUNTER_PORT),
                results = await Promise.allSettled(
                    Array.from({ length: 12 }, (_, index) =>
                        (index % 2 === 0 ? counterPort : secondCounter).consume(attempt),
                    ),
                );

            expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(12);
            expect(results.filter((result) => result.status === 'fulfilled' && result.value.allowed)).toHaveLength(1);
            expect(results).toContainEqual({ status: 'fulfilled', value: { allowed: true } });
            expect(await secondCounter.consume(attempt)).toMatchObject({ allowed: false });
        } finally {
            await secondModule.close();
        }
    });

    it('retains counts across limit changes and expires the block and window state', async () => {
        const key = `expiration:${randomUUID()}`,
            attempt = { key, limit: 2, windowSeconds: 0.5, blockDurationSeconds: 0.5 } as const;

        expect(await counterPort.consume(attempt)).toStrictEqual({ allowed: true });

        // The second hit ensures the lower limit is reached even if Redis crosses a window boundary.
        await counterPort.consume(attempt);

        await expect.poll(() => counterPort.consume({ ...attempt, limit: 1 })).toMatchObject({ allowed: false });

        const [blockKey] = await rateLimitingRedisClient.keys(`*{${key}}:r:block`);

        expect(blockKey).toBeDefined();

        const remaining = await rateLimitingRedisClient.pTTL(blockKey!);

        expect(remaining).toBeGreaterThan(0);
        expect(remaining).toBeLessThanOrEqual(attempt.blockDurationSeconds * 1000);
        expect(await counterPort.consume({ ...attempt, limit: 100, blockDurationSeconds: 30 })).toMatchObject({
            allowed: false,
        });
        expect(await rateLimitingRedisClient.pTTL(blockKey!)).toBeLessThanOrEqual(remaining);
        await expect.poll(() => rateLimitingRedisClient.keys(`*{${key}}:r:*`), { timeout: 3000 }).toStrictEqual([]);
        expect(await counterPort.consume(attempt)).toStrictEqual({ allowed: true });
    });

    it('preserves existing usage when Redis loses its loaded script', async () => {
        const attempt = {
            key: `script:${randomUUID()}`,
            limit: 10,
            windowSeconds: 60,
            blockDurationSeconds: 10,
        } as const;

        expect(await counterPort.consume(attempt)).toStrictEqual({ allowed: true });

        await rateLimitingRedisClient.scriptFlush();

        expect(await counterPort.consume(attempt)).toStrictEqual({ allowed: true });

        let hits = 0;
        for (const key of await rateLimitingRedisClient.keys(`*{${attempt.key}}:r:*`)) {
            hits += Number(await rateLimitingRedisClient.get(key));
        }

        expect(hits).toBe(2);
    });

    it('times out a sent mutation without replaying it', async () => {
        const adapter = new RateLimitCounterAdapter(
                rateLimitingRedisClient,
                new ConfigService({ [ENV.REDIS_RATE_LIMIT_COMMAND_TIMEOUT]: 0.05 }),
            ),
            key = `timeout:${randomUUID()}`,
            attempt = { key, limit: 10, windowSeconds: 60, blockDurationSeconds: 10 } as const;

        await adapter.consume({ ...attempt, key: `${key}:warmup` });
        await rateLimitingRedisClient.sendCommand(['CLIENT', 'PAUSE', '500', 'ALL']);

        await expect(adapter.consume(attempt)).rejects.toMatchObject({ kind: ExceptionKind.DEPENDENCY_UNAVAILABLE });

        // The PING completes after the pending write on this connection.
        await rateLimitingRedisClient.ping();

        const keys = await rateLimitingRedisClient.keys(`*{${key}}:r:*`);

        expect(keys).toHaveLength(1);
        expect(await rateLimitingRedisClient.get(keys[0]!)).toBe('1');
    });
});
