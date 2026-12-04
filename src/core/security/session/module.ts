/**
 * @file module.ts
 * @description NestJS module owning the session store Redis connection and the session ports.
 */

import { Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { LoggerModule, TOKEN_LOGGER_PORT } from 'src/core/observability/logger';
import { SessionHealthAdapter } from 'src/core/security/session/adapter/session-health.adapter';
import { SessionAdapter } from 'src/core/security/session/adapter/session.adapter';
import { TOKEN_SESSION_HEALTH_PORT } from 'src/core/security/session/port/session-health.port';
import { TOKEN_SESSION_PORT } from 'src/core/security/session/port/session.port';
import { TOKEN_SESSION_CONNECTION } from 'src/core/security/session/session-connection.token';
import { createSessionRedisClient } from 'src/core/security/session/session-redis-client.factory';

/**
 * Provides the session store Redis connection and binds the session and health ports to
 * their adapters. Closes the connection gracefully on shutdown.
 */
@Module({
    imports: [LoggerModule],
    providers: [
        {
            inject: [ConfigService, TOKEN_LOGGER_PORT],
            provide: TOKEN_SESSION_CONNECTION,
            useFactory: createSessionRedisClient,
        },
        {
            provide: TOKEN_SESSION_PORT,
            useClass: SessionAdapter,
        },
        {
            provide: TOKEN_SESSION_HEALTH_PORT,
            useClass: SessionHealthAdapter,
        },
    ],
    exports: [TOKEN_SESSION_PORT, TOKEN_SESSION_HEALTH_PORT],
})
export class SessionModule implements OnApplicationShutdown {
    /**
     * Retains the session Redis connection for orderly shutdown.
     *
     * @param sessionRedis The session store Redis client.
     */
    constructor(@Inject(TOKEN_SESSION_CONNECTION) private readonly sessionRedis: Redis) {}

    /**
     * Closes the Redis connection on application shutdown.
     */
    async onApplicationShutdown() {
        await this.sessionRedis.quit();
    }
}
