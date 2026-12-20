/**
 * @file node-redis-client.factory.spec.ts
 * @description Verifies node-redis connection configuration.
 */

import { ConfigService } from '@nestjs/config';
import { createNodeRedisClient } from 'src/core/redis/node-redis-client.factory';
import { describe, expect, it } from 'vitest';

describe('createNodeRedisClient', () => {
    const /**
         * Configuration keys read by the factory.
         */
        env = {
            host: 'host',
            port: 'port',
            connectTimeout: 'connectTimeout',
            keepAlive: 'keepAlive',
        } as const,
        /**
         * Plain connection settings with a fractional timeout in seconds.
         */
        settings = { host: 'redis.test', port: 6381, connectTimeout: 0.5, keepAlive: 12.5 } as const;

    it('creates an unconnected client with the offline queue disabled and millisecond timeout and keep-alive settings', () => {
        const client = createNodeRedisClient(new ConfigService(settings), env);

        expect(client.isOpen).toBe(false);
        expect(client.options).toMatchObject({
            disableOfflineQueue: true,
            socket: {
                host: 'redis.test',
                port: 6381,
                connectTimeout: 500,
                keepAlive: true,
                keepAliveInitialDelay: 12500,
            },
        });
        expect(client.options?.password).toBeUndefined();
        expect(client.options?.socket?.tls).toBeUndefined();
    });

    it('accepts a connection error before a consumer has attached a listener', () => {
        expect(
            createNodeRedisClient(new ConfigService(settings), env).emit('error', new Error('Connection failed.')),
        ).toBe(true);
    });
});
