/**
 * @file rate-limit-health.adapter.spec.ts
 * @description Verifies the bounded Redis health probe.
 */

import { ConfigService } from '@nestjs/config';
import { TimeoutError, type RedisClientType } from 'redis';
import { ENV } from 'src/core/config';
import { RateLimitHealthAdapter } from 'src/core/security/rate-limiting/adapter/rate-limit-health.adapter';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('RateLimitHealthAdapter', () => {
    let /**
         * Redis probe command controlled by each scenario.
         */
        ping: Mock<RedisClientType['ping']>,
        /**
         * Adapter created for each scenario.
         */
        adapter: RateLimitHealthAdapter;

    beforeEach(() => {
        vi.useFakeTimers();
        ping = vi.fn<RedisClientType['ping']>();
        adapter = new RateLimitHealthAdapter(
            { ping } satisfies Pick<RedisClientType, 'ping'> as unknown as RedisClientType,
            new ConfigService({ [ENV.REDIS_RATE_LIMIT_COMMAND_TIMEOUT]: 0.1 }),
        );
    });

    afterEach(() => vi.useRealTimers());

    it('completes after Redis responds and clears the timeout', async () => {
        ping.mockResolvedValue('PONG');

        await expect(adapter.ping()).resolves.toBeUndefined();
        expect(ping).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('propagates the Redis error and clears the timeout', async () => {
        const error = new Error('Redis did not accept the probe');
        ping.mockRejectedValue(error);

        await expect(adapter.ping()).rejects.toBe(error);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('fails a pending probe when the configured command timeout expires', async () => {
        ping.mockReturnValue(new Promise(() => {}));
        const result = expect(adapter.ping()).rejects.toThrow(TimeoutError);

        await vi.advanceTimersByTimeAsync(99);

        expect(vi.getTimerCount()).toBe(1);

        await vi.advanceTimersByTimeAsync(1);
        await result;

        expect(ping).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
    });
});
