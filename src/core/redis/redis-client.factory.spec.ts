/**
 * @file redis-client.factory.spec.ts
 * @description Verifies ioredis connection configuration.
 */

import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { createRedisClient } from 'src/core/redis/redis-client.factory';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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

    beforeEach(() => {
        vi.spyOn(Redis.prototype, 'connect').mockResolvedValue(undefined);
    });

    it('applies the plain connection settings and converts timeouts to milliseconds', () => {
        const client = createRedisClient(new ConfigService(settings), env);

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
            createRedisClient(new ConfigService({ ...settings, password, tls: true }), env, {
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

    it('accepts a connection error before a consumer has attached a listener', () => {
        expect(createRedisClient(new ConfigService(settings), env).emit('error', new Error('Connection failed.'))).toBe(
            true,
        );
    });
});
