/**
 * @file rate-limit-counter.adapter.spec.ts
 * @description Verifies admission result mapping, bounded waits and storage failure handling.
 */

import { RedisThrottlerStorage } from '@nestjs-redis/throttler-storage';
import { ConfigService } from '@nestjs/config';
import { EventEmitter } from 'node:events';
import { ClientOfflineError, ErrorReply, TimeoutError, type RedisClientType } from 'redis';
import { ENV } from 'src/core/config';
import { RateLimitCounterAdapter } from 'src/core/security/rate-limiting/adapter/rate-limit-counter.adapter';
import type { RateLimitCounterAttempt } from 'src/core/security/rate-limiting/port/rate-limit-counter.port';
import { ExceptionKind } from 'src/shared/exception';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('RateLimitCounterAdapter', () => {
    /**
     * Counter contract fixture shared by admission scenarios.
     */
    const attempt: RateLimitCounterAttempt = {
        key: 'default-ip-short:192.0.2.1',
        limit: 2,
        windowSeconds: 60,
        blockDurationSeconds: 10,
    };

    let /**
         * Storage call controlled at the package boundary.
         */
        increment: Mock<RedisThrottlerStorage['increment']>,
        /**
         * Redis readiness and connection events visible to the adapter.
         */
        redis: EventEmitter & { isReady: RedisClientType['isReady'] },
        /**
         * Adapter created for each scenario.
         */
        adapter: RateLimitCounterAdapter;

    beforeEach(() => {
        vi.useFakeTimers();
        increment = vi.spyOn(RedisThrottlerStorage.prototype, 'increment').mockResolvedValue({
            isBlocked: false,
            totalHits: 1,
            timeToExpire: 60,
            timeToBlockExpire: -1,
        });
        redis = Object.assign(new EventEmitter(), { isReady: true });
        adapter = new RateLimitCounterAdapter(
            redis as unknown as RedisClientType,
            new ConfigService({ [ENV.REDIS_RATE_LIMIT_COMMAND_TIMEOUT]: 0.1 }),
        );
    });

    afterEach(() => vi.useRealTimers());

    it('admits a successful increment with durations converted to milliseconds', async () => {
        await expect(adapter.consume(attempt)).resolves.toStrictEqual({ allowed: true });

        expect(increment).toHaveBeenCalledExactlyOnceWith(attempt.key, 60_000, attempt.limit, 10_000, 'r');
        expect(vi.getTimerCount()).toBe(0);
    });

    it.each([
        [-1, 1],
        [7, 7],
    ])('maps a storage block duration of %s to a retry delay of %s seconds', async (remaining, retryAfterSeconds) => {
        increment.mockResolvedValue({ isBlocked: true, totalHits: 3, timeToExpire: -1, timeToBlockExpire: remaining });

        await expect(adapter.consume(attempt)).resolves.toStrictEqual({ allowed: false, retryAfterSeconds });
    });

    it('fails closed at the command timeout without reattempting the increment', async () => {
        increment.mockReturnValue(new Promise(() => {}));

        const result = expect(adapter.consume(attempt)).rejects.toMatchObject({
            kind: ExceptionKind.DEPENDENCY_UNAVAILABLE,
            cause: expect.any(TimeoutError) as unknown,
        });

        await vi.advanceTimersByTimeAsync(99);

        expect(vi.getTimerCount()).toBe(1);

        await vi.advanceTimersByTimeAsync(1);
        await result;

        expect(increment).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('refuses admission while Redis is offline without touching storage', async () => {
        redis.isReady = false;

        await expect(adapter.consume(attempt)).rejects.toMatchObject({ kind: ExceptionKind.DEPENDENCY_UNAVAILABLE });
        expect(increment).not.toHaveBeenCalled();
    });

    it('translates recognized storage failures and preserves the cause', async () => {
        const cause = new ClientOfflineError();
        increment.mockRejectedValue(cause);

        await expect(adapter.consume(attempt)).rejects.toMatchObject({
            kind: ExceptionKind.DEPENDENCY_UNAVAILABLE,
            cause,
        });
        expect(increment).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
    });

    it.each(['NOPERM storage command denied', 'Command timed out'])(
        'propagates the Redis server reply "%s" unchanged',
        async (message) => {
            const error = new ErrorReply(message);
            increment.mockRejectedValue(error);

            await expect(adapter.consume(attempt)).rejects.toBe(error);
        },
    );

    it.each([
        ['ready', undefined],
        ['error', new ClientOfflineError()],
    ])('clears a previous setup fault on a Redis %s event', async (event, cause) => {
        redis.isReady = false;

        const fault = new ErrorReply('WRONGPASS invalid credentials');
        redis.emit('error', fault);

        await expect(adapter.consume(attempt)).rejects.toBe(fault);

        redis.emit(event, cause);

        await expect(adapter.consume(attempt)).rejects.toMatchObject({ kind: ExceptionKind.DEPENDENCY_UNAVAILABLE });
        expect(increment).not.toHaveBeenCalled();
    });
});
