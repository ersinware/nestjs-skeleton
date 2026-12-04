/**
 * @file cache-eviction.adapter.ts
 * @description Redis implementation of the cache eviction port.
 */

import { Inject, Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { TOKEN_CACHE_CONNECTION } from 'src/core/cache/cache-connection.token';
import type { ICacheEvictionPort } from 'src/core/cache/port/cache-eviction.port';
import { translateRedisFailure } from 'src/core/redis';
import { SystemException } from 'src/shared/exception';

/**
 * Deletes Redis keys and lets the caller handle failures.
 */
@Injectable()
export class CacheEvictionAdapter implements ICacheEvictionPort {
    /**
     * Shares the cache concern's Redis connection.
     *
     * @param redis The cache Redis client.
     */
    constructor(@Inject(TOKEN_CACHE_CONNECTION) private readonly redis: Redis) {}

    /**
     * Awaits deletion so a failed attempt cannot appear completed.
     *
     * @param key Cache key.
     */
    async delete(key: string) {
        if (!key) {
            throw new SystemException('Cache key must be a non-empty string.', {
                context: { class: this.constructor.name, method: this.delete.name },
            });
        }

        try {
            await this.redis.del(key);
        } catch (error) {
            throw translateRedisFailure(error);
        }
    }
}
