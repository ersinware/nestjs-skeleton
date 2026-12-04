/**
 * @file cache-health.adapter.ts
 * @description Implementation of Redis health verification using the configured client.
 */

import { Inject, Injectable } from '@nestjs/common';
import type Redis from 'ioredis';
import { TOKEN_CACHE_CONNECTION } from 'src/core/cache/cache-connection.token';
import type { ICacheHealthPort } from 'src/core/cache/port/cache-health.port';
import { ConnectionLogMessage, TOKEN_LOGGER_PORT, type ILoggerPort } from 'src/core/observability/logger';
import { isRedisUnavailable } from 'src/core/redis';

/**
 * Redis health indicator implementation that queries the client via ping to verify connection.
 */
@Injectable()
export class CacheHealthAdapter implements ICacheHealthPort {
    /**
     * Whether the probe has logged an outage that is still open.
     */
    private isDown = false;

    /**
     * Creates an instance of CacheHealthAdapter.
     *
     * @param cacheRedis Configured cache Redis client instance.
     * @param logger Records probe outage transitions.
     */
    constructor(
        @Inject(TOKEN_CACHE_CONNECTION) private readonly cacheRedis: Redis,
        @Inject(TOKEN_LOGGER_PORT) private readonly logger: ILoggerPort,
    ) {}

    /**
     * Sends a ping query to verify connection to the cache Redis instance.
     */
    async ping() {
        try {
            await this.cacheRedis.ping();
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
