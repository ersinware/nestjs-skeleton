/**
 * @file session-redis-client.factory.ts
 * @description Configures the Redis client for the session store.
 */

import type { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { ENV } from 'src/core/config';
import type { ILoggerPort } from 'src/core/observability/logger';
import { createRedisClient } from 'src/core/redis';
import { TOKEN_SESSION_CONNECTION } from 'src/core/security/session/session-connection.token';

/**
 * Creates a fresh Redis client with the connection policy of the session store.
 *
 * @param configService Validated application configuration.
 * @param logger Connection transition logger.
 * @returns The configured Redis client owned by the caller.
 */
export function createSessionRedisClient(configService: ConfigService, logger: ILoggerPort): Redis {
    return createRedisClient(
        configService,
        logger,
        {
            host: ENV.REDIS_SESSION_HOST,
            port: ENV.REDIS_SESSION_PORT,
            password: ENV.REDIS_SESSION_PASSWORD,
            tls: ENV.REDIS_SESSION_TLS,
            connectTimeout: ENV.REDIS_SESSION_CONNECT_TIMEOUT,
            maxRetriesPerRequest: ENV.REDIS_SESSION_MAX_RETRIES_PER_REQUEST,
            commandTimeout: ENV.REDIS_SESSION_COMMAND_TIMEOUT,
        },
        TOKEN_SESSION_CONNECTION,
        {
            // A lost reply is ambiguous; only a new same-key HTTP request may retry it.
            enableOfflineQueue: false,
            autoResendUnfulfilledCommands: false,
        },
    );
}
