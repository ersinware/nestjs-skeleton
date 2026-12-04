/**
 * @file rate-limit-redis-client.factory.ts
 * @description Configures the Redis client for the rate-limit store.
 */

import type { ConfigService } from '@nestjs/config';
import type { RedisClientType } from 'redis';
import { ENV } from 'src/core/config';
import { createNodeRedisClient } from 'src/core/redis';

/**
 * Creates a fresh Redis client with the connection policy of the rate-limit store.
 *
 * @param configService Validated application configuration.
 * @returns The configured Redis client owned by the caller.
 */
export function createRateLimitRedisClient(configService: ConfigService): RedisClientType {
    return createNodeRedisClient(configService, {
        host: ENV.REDIS_RATE_LIMIT_HOST,
        port: ENV.REDIS_RATE_LIMIT_PORT,
        password: ENV.REDIS_RATE_LIMIT_PASSWORD,
        tls: ENV.REDIS_RATE_LIMIT_TLS,
        connectTimeout: ENV.REDIS_RATE_LIMIT_CONNECT_TIMEOUT,
    });
}
