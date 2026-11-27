/**
 * @file node-redis-client.factory.spec.ts
 * @description Verifies node-redis configuration and per-client outage transition logs.
 */

import { ConfigService } from '@nestjs/config';
import { ConnectionLogMessage, type ILoggerPort } from 'src/core/observability/logger';
import { createNodeRedisClient } from 'src/core/redis/node-redis-client.factory';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('createNodeRedisClient', () => {
    const /**
         * Configuration keys read by the factory.
         */
        env = {
            host: 'host',
            port: 'port',
            password: 'password',
            tls: 'tls',
            connectTimeout: 'connectTimeout',
        } as const,
        /**
         * Plain connection settings with a fractional timeout in seconds.
         */
        settings = { host: 'redis.test', port: 6381, password: '', tls: false, connectTimeout: 0.5 } as const;

    let /**
         * Captures the first error in each outage episode.
         */
        warn: Mock<ILoggerPort['warn']>,
        /**
         * Captures recovery after an observed outage.
         */
        info: Mock<ILoggerPort['info']>,
        /**
         * Receives connection transition logs.
         */
        logger: ILoggerPort;

    beforeEach(() => {
        warn = vi.fn<ILoggerPort['warn']>();
        info = vi.fn<ILoggerPort['info']>();
        logger = { warn, info, error: vi.fn<ILoggerPort['error']>() };
    });

    it('creates an unconnected client with the offline queue disabled and a millisecond timeout', () => {
        const client = createNodeRedisClient(new ConfigService(settings), logger, env, Symbol('RATE_LIMIT'));

        expect(client.isOpen).toBe(false);
        expect(client.options).toMatchObject({
            disableOfflineQueue: true,
            socket: { host: 'redis.test', port: 6381, connectTimeout: 500 },
        });
        expect(client.options?.password).toBeUndefined();
        expect(client.options?.socket?.tls).toBeUndefined();
    });

    it('applies TLS and a password when configured', () => {
        const password = 'test-password';

        expect(
            createNodeRedisClient(new ConfigService({ ...settings, password, tls: true }), logger, env, Symbol())
                .options,
        ).toMatchObject({
            password,
            socket: { tls: true },
            disableOfflineQueue: true,
        });
    });

    it('logs only the first error and first recovery in each outage episode', () => {
        const client = createNodeRedisClient(new ConfigService(settings), logger, env, Symbol('RATE_LIMIT')),
            firstError = new Error('Connection lost.'),
            nextError = new Error('Connection lost again.'),
            lossContext = {
                class: createNodeRedisClient.name,
                method: 'RATE_LIMIT.on(error)',
                message: ConnectionLogMessage.LOST,
            } as const,
            recovery = {
                class: createNodeRedisClient.name,
                method: 'RATE_LIMIT.on(ready)',
                message: ConnectionLogMessage.RESTORED,
            } as const;

        client.emit('ready');
        expect(info).not.toHaveBeenCalled();

        client.emit('error', firstError);
        client.emit('error', new Error('Reconnect failed.'));
        expect(warn).toHaveBeenCalledExactlyOnceWith({ ...lossContext, error: firstError });
        expect(info).not.toHaveBeenCalled();

        client.emit('ready');
        client.emit('ready');
        expect(info).toHaveBeenCalledExactlyOnceWith(recovery);

        client.emit('error', nextError);
        client.emit('ready');

        expect(warn.mock.calls).toStrictEqual([
            [{ ...lossContext, error: firstError }],
            [{ ...lossContext, error: nextError }],
        ]);
        expect(info.mock.calls).toStrictEqual([[recovery], [recovery]]);
    });

    it('tracks the connection state separately for each client', () => {
        const config = new ConfigService(settings),
            second = createNodeRedisClient(config, logger, env, Symbol());

        createNodeRedisClient(config, logger, env, Symbol('RATE_LIMIT')).emit(
            'error',
            new Error('First connection lost.'),
        );
        second.emit('ready');
        expect(info).not.toHaveBeenCalled();

        const error = new Error('Second connection lost.');
        second.emit('error', error);
        second.emit('ready');

        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenLastCalledWith({
            class: createNodeRedisClient.name,
            method: 'Symbol().on(error)',
            message: ConnectionLogMessage.LOST,
            error,
        });
        expect(info).toHaveBeenCalledExactlyOnceWith({
            class: createNodeRedisClient.name,
            method: 'Symbol().on(ready)',
            message: ConnectionLogMessage.RESTORED,
        });
    });
});
