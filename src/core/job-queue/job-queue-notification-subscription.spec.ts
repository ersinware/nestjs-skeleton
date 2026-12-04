/**
 * @file job-queue-notification-subscription.spec.ts
 * @description Verifies listener recovery and shutdown without live connections.
 */

import { EventEmitter } from 'node:events';
import type { Pool, PoolClient, QueryResult } from 'pg';
import { JobQueueNotificationSubscription } from 'src/core/job-queue/job-queue-notification-subscription';
import type { ILoggerPort } from 'src/core/observability/logger';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('JobQueueNotificationSubscription', () => {
    let /**
         * Logger for listener outage transitions.
         */
        logger: Readonly<Record<keyof ILoggerPort, Mock<ILoggerPort['warn']>>>,
        /**
         * Receives valid notification payloads from the current session.
         */
        onNotification: Mock<(payload: string) => void>,
        /**
         * Signals subscription readiness to pg-boss.
         */
        onReconnect: Mock<() => void>,
        /**
         * Listener to close after each test.
         */
        subscription: JobQueueNotificationSubscription | undefined;

    /**
     * Creates a controllable session at the pg driver boundary.
     *
     * @returns Session events and captured SQL and release calls
     */
    function createClient() {
        return Object.assign(new EventEmitter(), {
            query: vi.fn<(text: string) => Promise<Pick<QueryResult, 'rows'>>>().mockResolvedValue({ rows: [] }),
            release: vi.fn<PoolClient['release']>(),
        });
    }

    /**
     * Opens the production subscription with a fake pool and observable callbacks.
     *
     * @param connect Controllable session acquisition
     * @returns Subscription under test
     */
    async function open(
        connect: () => Promise<ReturnType<typeof createClient>>,
    ): Promise<JobQueueNotificationSubscription> {
        subscription = await JobQueueNotificationSubscription.open({
            pool: { connect } as unknown as Pool,
            loggerPort: logger,
            channel: 'pgboss_test',
            onNotification,
            onReconnect,
        });

        return subscription;
    }

    beforeEach(() => {
        vi.useFakeTimers();
        logger = {
            warn: vi.fn<ILoggerPort['warn']>(),
            info: vi.fn<ILoggerPort['info']>(),
            error: vi.fn<ILoggerPort['error']>(),
        };
        onNotification = vi.fn<(payload: string) => void>();
        onReconnect = vi.fn<() => void>();
        subscription = undefined;
    });

    afterEach(async () => {
        try {
            await subscription?.close();
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it('pins one session, forwards payloads, and leaves healthy polling to pg-boss', async () => {
        const client = createClient(),
            connect = vi.fn<() => Promise<ReturnType<typeof createClient>>>().mockResolvedValue(client),
            listener = await open(connect);

        client.emit('notification', { payload: 'critical' });
        client.emit('notification', {});
        await vi.advanceTimersByTimeAsync(10_000);

        expect(client.query).toHaveBeenCalledExactlyOnceWith('LISTEN pgboss_test');
        expect(connect).toHaveBeenCalledTimes(1);
        expect(onReconnect).toHaveBeenCalledTimes(1);
        expect(onNotification).toHaveBeenCalledExactlyOnceWith('critical');

        await listener.close();

        expect(client.release).toHaveBeenCalledTimes(1);
        expect(client.listenerCount('notification')).toBe(0);
    });

    it('reconnects after connection loss without generating queue wake-ups', async () => {
        const first = createClient();
        await open(
            vi
                .fn<() => Promise<ReturnType<typeof createClient>>>()
                .mockResolvedValueOnce(first)
                .mockRejectedValueOnce(new Error('still down'))
                .mockResolvedValue(createClient()),
        );
        first.emit('error', new Error('connection lost'));

        await vi.advanceTimersByTimeAsync(5_000);

        expect(onNotification).not.toHaveBeenCalled();
        expect(first.release).toHaveBeenCalledTimes(1);
        expect(logger.warn).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(1_000);

        expect(onReconnect).toHaveBeenCalledTimes(2);
        expect(logger.info).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(60_000);

        expect(onNotification).not.toHaveBeenCalled();
    });

    it('returns an outage handle and recovers even when initial acquisition fails', async () => {
        const client = createClient();
        await open(
            vi
                .fn<() => Promise<ReturnType<typeof createClient>>>()
                .mockRejectedValueOnce(new Error('unavailable'))
                .mockResolvedValue(client),
        );
        await vi.advanceTimersByTimeAsync(1_000);

        expect(onNotification).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1_000);

        expect(client.query).toHaveBeenCalledExactlyOnceWith('LISTEN pgboss_test');
        expect(onReconnect).toHaveBeenCalledTimes(1);
        expect(logger.info).toHaveBeenCalledTimes(1);
    });

    it('discards a failed LISTEN session and retries with bounded backoff', async () => {
        const client = createClient();
        client.query.mockRejectedValue(new Error('LISTEN unavailable'));

        const connect = vi
            .fn<() => Promise<ReturnType<typeof createClient>>>()
            .mockResolvedValueOnce(client)
            .mockRejectedValue(new Error('unavailable'));
        await open(connect);

        expect(client.release).toHaveBeenCalledTimes(1);
        expect(client.listenerCount('error')).toBe(0);

        await vi.advanceTimersByTimeAsync(2_000 + 4_000 + 8_000 + 16_000 + 30_000 + 30_000);

        expect(connect).toHaveBeenCalledTimes(7);
        expect(logger.warn).toHaveBeenCalledTimes(1);
    });

    it('cancels the pending reconnect when closed twice after the session ends', async () => {
        const client = createClient(),
            connect = vi.fn<() => Promise<ReturnType<typeof createClient>>>().mockResolvedValue(client),
            listener = await open(connect);

        client.emit('end');
        await listener.close();
        await listener.close();
        await vi.advanceTimersByTimeAsync(60_000);

        expect(connect).toHaveBeenCalledTimes(1);
        expect(client.release).toHaveBeenCalledTimes(1);
        expect(onNotification).not.toHaveBeenCalled();
    });

    it('releases an in-flight reconnect acquisition after shutdown without subscribing', async () => {
        let resolve!: (client: ReturnType<typeof createClient>) => void;

        const first = createClient(),
            late = createClient(),
            listener = await open(
                vi
                    .fn<() => Promise<ReturnType<typeof createClient>>>()
                    .mockResolvedValueOnce(first)
                    .mockReturnValueOnce(
                        new Promise<ReturnType<typeof createClient>>((done) => {
                            resolve = done;
                        }),
                    ),
            );

        first.emit('end');
        await vi.advanceTimersByTimeAsync(2_000);
        await listener.close();
        resolve(late);
        await vi.advanceTimersByTimeAsync(0);

        expect(late.query).not.toHaveBeenCalled();
        expect(late.release).toHaveBeenCalledTimes(1);
        expect(onReconnect).toHaveBeenCalledTimes(1);
    });
});
