/**
 * @file redis.cleaner.ts
 * @description Resets the run-owned Redis cache, session, and rate-limit stores.
 */

import type { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { ENV } from 'src/core/config';

/**
 * Owns the Redis clients used to clear the dedicated test databases.
 */
export class RedisCleaner {
    /**
     * Reuses one client per store across scenario resets.
     */
    private readonly clients: readonly Redis[];

    /**
     * Configures the suite-owned clients.
     *
     * @param config Validated configuration for the test stack.
     */
    constructor(config: ConfigService) {
        this.clients = (['CACHE', 'SESSION', 'RATE_LIMIT'] as const).map((store) => {
            const password = config.getOrThrow<string>(ENV[`REDIS_${store}_PASSWORD`]);

            return new Redis({
                host: config.getOrThrow<string>(ENV[`REDIS_${store}_HOST`]),
                port: config.getOrThrow<number>(ENV[`REDIS_${store}_PORT`]),
                ...(password && { password }),
                lazyConnect: true,
                retryStrategy: () => null,
            });
        });
    }

    /**
     * Clears the test stores before the next scenario starts.
     *
     * @throws {AggregateError} If one or more Redis stores cannot be flushed.
     */
    async clean() {
        const results = await Promise.allSettled(this.clients.map((redis) => redis.flushdb())),
            errors = results.filter((result) => result.status === 'rejected').map((result) => result.reason as unknown);

        if (errors.length > 0) {
            throw new AggregateError(errors, 'Test Redis cleanup failed.');
        }
    }

    /**
     * Disconnects every client at suite teardown.
     */
    async close() {
        this.clients.forEach((redis) => redis.disconnect());
        await Promise.resolve();
    }
}
