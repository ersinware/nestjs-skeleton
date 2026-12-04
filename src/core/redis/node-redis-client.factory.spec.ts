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
            password: 'password',
            tls: 'tls',
            connectTimeout: 'connectTimeout',
        } as const,
        /**
         * Plain connection settings with a fractional timeout in seconds.
         */
        settings = { host: 'redis.test', port: 6381, password: '', tls: false, connectTimeout: 0.5 } as const;

    it('creates an unconnected client with the offline queue disabled and a millisecond timeout', () => {
        const client = createNodeRedisClient(new ConfigService(settings), env);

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
            createNodeRedisClient(new ConfigService({ ...settings, password, tls: true }), env).options,
        ).toMatchObject({
            password,
            socket: { tls: true },
            disableOfflineQueue: true,
        });
    });

    it('accepts a connection error before a consumer has attached a listener', () => {
        expect(
            createNodeRedisClient(new ConfigService(settings), env).emit('error', new Error('Connection failed.')),
        ).toBe(true);
    });
});
