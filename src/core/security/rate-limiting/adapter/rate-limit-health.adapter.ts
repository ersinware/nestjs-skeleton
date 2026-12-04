/**
 * @file rate-limit-health.adapter.ts
 * @description Probes rate-limit Redis through its existing connection with a bounded PING.
 */

import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TimeoutError, type RedisClientType } from 'redis';
import { ENV } from 'src/core/config';
import { ConnectionLogMessage, TOKEN_LOGGER_PORT, type ILoggerPort } from 'src/core/observability/logger';
import { isRedisUnavailable } from 'src/core/redis';
import type { IRateLimitHealthPort } from 'src/core/security/rate-limiting/port/rate-limit-health.port';
import { TOKEN_RATE_LIMIT_CONNECTION } from 'src/core/security/rate-limiting/rate-limit-connection.token';

/**
 * Checks connectivity without invoking the counter algorithm or changing admission state.
 */
@Injectable()
export class RateLimitHealthAdapter implements IRateLimitHealthPort {
    /**
     * Whether the probe has logged an outage that is still open.
     */
    private isDown = false;

    /**
     * Maximum time to wait for the probe response, in milliseconds.
     */
    private readonly timeoutMs: number;

    /**
     * Connects health checks to the concern-owned Redis client.
     *
     * @param redis Existing rate-limit Redis connection.
     * @param configService Validated command timeout configuration.
     * @param logger Records probe outage transitions.
     */
    constructor(
        @Inject(TOKEN_RATE_LIMIT_CONNECTION) private readonly redis: RedisClientType,
        configService: ConfigService,
        @Inject(TOKEN_LOGGER_PORT) private readonly logger: ILoggerPort,
    ) {
        this.timeoutMs = configService.getOrThrow<number>(ENV.REDIS_RATE_LIMIT_COMMAND_TIMEOUT) * 1000;
    }

    /**
     * Waits for a PING response without delaying health checks indefinitely.
     */
    async ping() {
        let timer: ReturnType<typeof setTimeout> | undefined;

        try {
            await Promise.race([
                this.redis.ping(),
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => reject(new TimeoutError()), this.timeoutMs);
                }),
            ]);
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
        } finally {
            clearTimeout(timer);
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
