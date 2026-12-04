/**
 * @file session-health.adapter.ts
 * @description Session store implementation of the health probe contract.
 */

import { Inject, Injectable } from '@nestjs/common';
import type Redis from 'ioredis';
import { ConnectionLogMessage, TOKEN_LOGGER_PORT, type ILoggerPort } from 'src/core/observability/logger';
import { isRedisUnavailable } from 'src/core/redis';
import type { ISessionHealthPort } from 'src/core/security/session/port/session-health.port';
import { TOKEN_SESSION_CONNECTION } from 'src/core/security/session/session-connection.token';

/**
 * Verifies session store connectivity with a PING over the configured client.
 */
@Injectable()
export class SessionHealthAdapter implements ISessionHealthPort {
    /**
     * Whether the probe has logged an outage that is still open.
     */
    private isDown = false;

    /**
     * Connects health checks to the session Redis connection.
     *
     * @param sessionRedis The session store Redis client.
     * @param logger Records probe outage transitions.
     */
    constructor(
        @Inject(TOKEN_SESSION_CONNECTION) private readonly sessionRedis: Redis,
        @Inject(TOKEN_LOGGER_PORT) private readonly logger: ILoggerPort,
    ) {}

    /**
     * Pings the session store.
     */
    async ping() {
        try {
            await this.sessionRedis.ping();
        } catch (error) {
            if (this.isDown || !isRedisUnavailable(error)) {
                throw error;
            }

            this.isDown = true;
            this.logger.warn({
                class: this.constructor.name,
                method: this.ping.name,
                message: ConnectionLogMessage.LOST,
                error,
            });

            throw error;
        }

        if (!this.isDown) {
            return;
        }

        this.isDown = false;
        this.logger.info({
            class: this.constructor.name,
            method: this.ping.name,
            message: ConnectionLogMessage.RESTORED,
        });
    }
}
