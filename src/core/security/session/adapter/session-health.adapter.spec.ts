/**
 * @file session-health.adapter.spec.ts
 * @description Verifies health probe outcomes and outage log transitions.
 */

import type Redis from 'ioredis';
import { ConnectionLogMessage, type ILoggerPort } from 'src/core/observability/logger';
import { SessionHealthAdapter } from 'src/core/security/session/adapter/session-health.adapter';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('SessionHealthAdapter', () => {
    let /**
         * Controls Redis probe responses.
         */
        ping: Mock<() => Promise<'PONG'>>,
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
        adapter: SessionHealthAdapter;

    beforeEach(() => {
        ping = vi.fn<() => Promise<'PONG'>>().mockResolvedValue('PONG');
        warn = vi.fn<ILoggerPort['warn']>();
        info = vi.fn<ILoggerPort['info']>();
        adapter = new SessionHealthAdapter({ ping } satisfies Pick<Redis, 'ping'> as unknown as Redis, {
            warn,
            info,
            error: vi.fn<ILoggerPort['error']>(),
        });
    });

    it('propagates a non-outage failure without logging a transition', async () => {
        const error = Object.assign(new Error('NOAUTH Authentication required'), { name: 'ReplyError' });
        ping.mockRejectedValueOnce(error);

        await expect(adapter.ping()).rejects.toBe(error);
        await expect(adapter.ping()).resolves.toBeUndefined();
        expect(warn).not.toHaveBeenCalled();
        expect(info).not.toHaveBeenCalled();
    });

    it('logs the first failure once and propagates each original probe error', async () => {
        const error = new Error('Connection is closed.'),
            secondError = new Error('Command timed out');

        ping.mockRejectedValueOnce(error).mockRejectedValueOnce(secondError);

        await expect(adapter.ping()).rejects.toBe(error);
        await expect(adapter.ping()).rejects.toBe(secondError);
        expect(warn).toHaveBeenCalledExactlyOnceWith({
            class: SessionHealthAdapter.name,
            method: 'ping',
            message: ConnectionLogMessage.LOST,
            error: error,
        });
        expect(info).not.toHaveBeenCalled();
    });

    it('logs recovery once and reports a later outage as a new episode', async () => {
        const error = new Error('Connection is closed.');

        ping.mockRejectedValueOnce(error);

        await expect(adapter.ping()).rejects.toBe(error);
        await expect(adapter.ping()).resolves.toBeUndefined();
        await expect(adapter.ping()).resolves.toBeUndefined();

        const secondError = new Error('Command timed out');

        ping.mockRejectedValueOnce(secondError);

        await expect(adapter.ping()).rejects.toBe(secondError);
        expect(info).toHaveBeenCalledExactlyOnceWith({
            class: SessionHealthAdapter.name,
            method: 'ping',
            message: ConnectionLogMessage.RESTORED,
        });
        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenLastCalledWith({
            class: SessionHealthAdapter.name,
            method: 'ping',
            message: ConnectionLogMessage.LOST,
            error: secondError,
        });
    });
});
