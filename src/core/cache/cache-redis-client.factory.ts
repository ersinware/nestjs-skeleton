/**
 * @file cache-redis-client.factory.ts
 * @description Configures the Redis client for the cache.
 */

import type { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { TOKEN_CACHE_CONNECTION } from 'src/core/cache/cache-connection.token';
import { ENV } from 'src/core/config';
import type { ILoggerPort } from 'src/core/observability/logger';
import { createRedisClient } from 'src/core/redis';

/**
 * Creates a fresh Redis client with the connection policy of the cache.
 *
 * @param configService Validated application configuration.
 * @param logger Connection transition logger.
 * @returns The configured Redis client owned by the caller.
 */
export function createCacheRedisClient(configService: ConfigService, logger: ILoggerPort): Redis {
    return createRedisClient(
        configService,
        logger,
        {
            host: ENV.REDIS_CACHE_HOST,
            port: ENV.REDIS_CACHE_PORT,
            password: ENV.REDIS_CACHE_PASSWORD,
            tls: ENV.REDIS_CACHE_TLS,
            connectTimeout: ENV.REDIS_CACHE_CONNECT_TIMEOUT,
            maxRetriesPerRequest: ENV.REDIS_CACHE_MAX_RETRIES_PER_REQUEST,
            commandTimeout: ENV.REDIS_CACHE_COMMAND_TIMEOUT,
        },
        TOKEN_CACHE_CONNECTION,
    );
}
