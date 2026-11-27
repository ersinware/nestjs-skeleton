/**
 * @file redis-client.factory.spec.ts
 * @description Verifies ioredis configuration and per-client outage transition logs.
 */

import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { ConnectionLogMessage, type ILoggerPort } from 'src/core/observability/logger';
import { createRedisClient } from 'src/core/redis/redis-client.factory';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('createRedisClient', () => {
    const /**
         * Configuration keys read by the factory.
         */
        env = {
            host: 'host',
            port: 'port',
            password: 'password',
            tls: 'tls',
            connectTimeout: 'connectTimeout',
            maxRetriesPerRequest: 'maxRetriesPerRequest',
            commandTimeout: 'commandTimeout',
        } as const,
        /**
         * Plain connection settings with fractional durations in seconds.
         */
        settings = {
            host: 'redis.test',
            port: 6381,
            password: '',
            tls: false,
            connectTimeout: 0.5,
            maxRetriesPerRequest: 3,
            commandTimeout: 1.25,
        } as const;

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
        vi.spyOn(Redis.prototype, 'connect').mockResolvedValue(undefined);
        warn = vi.fn<ILoggerPort['warn']>();
        info = vi.fn<ILoggerPort['info']>();
        logger = { warn, info, error: vi.fn<ILoggerPort['error']>() };
    });

    it('applies the plain connection settings and converts timeouts to milliseconds', () => {
        const client = createRedisClient(new ConfigService(settings), logger, env, Symbol('CACHE'));

        expect(client.options).toMatchObject({
            host: 'redis.test',
            port: 6381,
            password: null,
            connectTimeout: 500,
            maxRetriesPerRequest: 3,
            commandTimeout: 1250,
        });
        expect(client.options.tls).toBeUndefined();
    });

    it('applies TLS, a password and explicit queue and replay options', () => {
        const password = 'test-password';

        expect(
            createRedisClient(new ConfigService({ ...settings, password, tls: true }), logger, env, Symbol(), {
                enableOfflineQueue: false,
                autoResendUnfulfilledCommands: false,
            }).options,
        ).toMatchObject({
            password,
            tls: {},
            enableOfflineQueue: false,
            autoResendUnfulfilledCommands: false,
        });
    });

    it('logs only the first error and first recovery in each outage episode', () => {
        const client = createRedisClient(new ConfigService(settings), logger, env, Symbol('CACHE')),
            firstError = new Error('Connection lost.'),
            nextError = new Error('Connection lost again.'),
            lossContext = {
                class: createRedisClient.name,
                method: 'CACHE.on(error)',
                message: ConnectionLogMessage.LOST,
            } as const,
            recovery = {
                class: createRedisClient.name,
                method: 'CACHE.on(ready)',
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
            session = createRedisClient(config, logger, env, Symbol());

        createRedisClient(config, logger, env, Symbol('CACHE')).emit('error', new Error('Cache connection lost.'));
        session.emit('ready');
        expect(info).not.toHaveBeenCalled();

        const error = new Error('Session connection lost.');
        session.emit('error', error);
        session.emit('ready');

        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenLastCalledWith({
            class: createRedisClient.name,
            method: 'Symbol().on(error)',
            message: ConnectionLogMessage.LOST,
            error,
        });
        expect(info).toHaveBeenCalledExactlyOnceWith({
            class: createRedisClient.name,
            method: 'Symbol().on(ready)',
            message: ConnectionLogMessage.RESTORED,
        });
    });
});
