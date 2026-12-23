/**
 * @file session-redis-client.factory.ts
 * @description Configures the Redis client for the session store.
 */

import type { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { ENV } from 'src/core/config';
import { createRedisClient } from 'src/core/redis';

/**
 * Creates a fresh Redis client with the connection policy of the session store.
 *
 * @param configService Validated application configuration.
 * @returns The configured Redis client owned by the caller.
 */
export function createSessionRedisClient(configService: ConfigService): Redis {
    return createRedisClient(
        configService,
        {
            host: ENV.REDIS_SESSION_HOST,
            port: ENV.REDIS_SESSION_PORT,
            connectTimeout: ENV.REDIS_SESSION_CONNECT_TIMEOUT,
            maxRetriesPerRequest: ENV.REDIS_SESSION_MAX_RETRIES_PER_REQUEST,
            commandTimeout: ENV.REDIS_SESSION_COMMAND_TIMEOUT,
            keepAlive: ENV.REDIS_SESSION_KEEP_ALIVE,
        },
        {
            // A lost reply is ambiguous; only a new same-key HTTP request may retry it.
            enableOfflineQueue: false,
            autoResendUnfulfilledCommands: false,
        },
    );
}
