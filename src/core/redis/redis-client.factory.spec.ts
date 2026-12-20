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
            connectTimeout: 'connectTimeout',
            keepAlive: 'keepAlive',
            maxRetriesPerRequest: 'maxRetriesPerRequest',
            commandTimeout: 'commandTimeout',
        } as const,
        /**
         * Plain connection settings with fractional durations in seconds.
         */
        settings = {
            host: 'redis.test',
            port: 6381,
            connectTimeout: 0.5,
            keepAlive: 12.5,
            maxRetriesPerRequest: 3,
            commandTimeout: 1.25,
        } as const;

    beforeEach(() => {
        vi.spyOn(Redis.prototype, 'connect').mockResolvedValue(undefined);
    });

    it('applies the plain connection settings and converts timeouts and keep-alive delays to milliseconds', () => {
        const client = createRedisClient(new ConfigService(settings), env);

        expect(client.options).toMatchObject({
            host: 'redis.test',
            port: 6381,
            password: null,
            connectTimeout: 500,
            keepAlive: 12500,
            maxRetriesPerRequest: 3,
            commandTimeout: 1250,
        });
        expect(client.options.tls).toBeUndefined();
    });

    it('applies explicit queue and replay options', () => {
        expect(
            createRedisClient(new ConfigService(settings), env, {
                enableOfflineQueue: false,
                autoResendUnfulfilledCommands: false,
            }).options,
        ).toMatchObject({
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
