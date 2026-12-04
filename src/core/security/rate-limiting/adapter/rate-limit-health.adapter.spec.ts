/**
 * @file rate-limit-health.adapter.spec.ts
 * @description Verifies health probe outcomes and outage log transitions.
 */

import { ConfigService } from '@nestjs/config';
import {
    ClientOfflineError,
    ErrorReply,
    SocketClosedUnexpectedlyError,
    TimeoutError,
    type RedisClientType,
} from 'redis';
import { ENV } from 'src/core/config';
import { ConnectionLogMessage, type ILoggerPort } from 'src/core/observability/logger';
import { RateLimitHealthAdapter } from 'src/core/security/rate-limiting/adapter/rate-limit-health.adapter';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('RateLimitHealthAdapter', () => {
    let /**
         * Controls Redis probe responses.
         */
        ping: Mock<RedisClientType['ping']>,
        /**
         * Captures the first failure of each outage.
         */
        warn: Mock<ILoggerPort['warn']>,
        /**
         * Captures the first successful probe after an outage.
         */
        info: Mock<ILoggerPort['info']>,
        /**
         * Tracks health transitions for the probed dependency.
         */
        adapter: RateLimitHealthAdapter;

    beforeEach(() => {
        vi.useFakeTimers();
        ping = vi.fn<RedisClientType['ping']>().mockResolvedValue('PONG');
        warn = vi.fn<ILoggerPort['warn']>();
        info = vi.fn<ILoggerPort['info']>();
        adapter = new RateLimitHealthAdapter(
            { ping } satisfies Pick<RedisClientType, 'ping'> as unknown as RedisClientType,
            new ConfigService({ [ENV.REDIS_RATE_LIMIT_COMMAND_TIMEOUT]: 0.1 }),
            { warn, info, error: vi.fn<ILoggerPort['error']>() },
        );
    });

    afterEach(() => vi.useRealTimers());

    it('propagates a non-outage failure without logging a transition', async () => {
        const error = new ErrorReply('NOPERM ping is not allowed');
        ping.mockRejectedValueOnce(error);

        await expect(adapter.ping()).rejects.toBe(error);
        await expect(adapter.ping()).resolves.toBeUndefined();
        expect(warn).not.toHaveBeenCalled();
        expect(info).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('logs the first failure once and propagates each original probe error', async () => {
        const error = new ClientOfflineError(),
            secondError = new SocketClosedUnexpectedlyError();

        ping.mockRejectedValueOnce(error).mockRejectedValueOnce(secondError);

        await expect(adapter.ping()).rejects.toBe(error);
        await expect(adapter.ping()).rejects.toBe(secondError);
        expect(warn).toHaveBeenCalledExactlyOnceWith({
            class: RateLimitHealthAdapter.name,
            method: 'ping',
            message: ConnectionLogMessage.LOST,
            error: error,
        });
        expect(info).not.toHaveBeenCalled();
    });

    it('logs recovery once and reports a later outage as a new episode', async () => {
        const error = new ClientOfflineError();

        ping.mockRejectedValueOnce(error);

        await expect(adapter.ping()).rejects.toBe(error);
        await expect(adapter.ping()).resolves.toBeUndefined();
        await expect(adapter.ping()).resolves.toBeUndefined();

        const secondError = new SocketClosedUnexpectedlyError();

        ping.mockRejectedValueOnce(secondError);

        await expect(adapter.ping()).rejects.toBe(secondError);
        expect(info).toHaveBeenCalledExactlyOnceWith({
            class: RateLimitHealthAdapter.name,
            method: 'ping',
            message: ConnectionLogMessage.RESTORED,
        });
        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenLastCalledWith({
            class: RateLimitHealthAdapter.name,
            method: 'ping',
            message: ConnectionLogMessage.LOST,
            error: secondError,
        });
    });

    it('accepts a Redis response before the deadline and cancels the pending timeout', async () => {
        ping.mockImplementation(
            () =>
                new Promise((resolve) => {
                    setTimeout(() => resolve('PONG'), 99);
                }),
        );

        const result = expect(adapter.ping()).resolves.toBeUndefined();
        await vi.advanceTimersByTimeAsync(99);
        await result;

        expect(warn).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('fails a pending probe when the configured command timeout expires', async () => {
        ping.mockReturnValue(new Promise(() => {}));
        const result = expect(adapter.ping()).rejects.toThrow(TimeoutError);

        await vi.advanceTimersByTimeAsync(99);

        expect(vi.getTimerCount()).toBe(1);
        expect(warn).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        await result;

        expect(vi.getTimerCount()).toBe(0);
        expect(warn).toHaveBeenCalledExactlyOnceWith({
            class: RateLimitHealthAdapter.name,
            method: 'ping',
            message: ConnectionLogMessage.LOST,
            error: expect.any(TimeoutError) as unknown,
        });
    });
});
