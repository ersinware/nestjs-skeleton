/**
 * @file module.spec.ts
 * @description Verifies the rate-limit Redis connection lifecycle.
 */

import type { RedisClientType } from 'redis';
import { RateLimitingModule } from 'src/core/security/rate-limiting/module';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('RateLimitingModule', () => {
    let /**
         * Controls Redis connection attempts during application startup.
         */
        connect: Mock<RedisClientType['connect']>,
        /**
         * Observes forced termination of the Redis connection.
         */
        destroy: Mock<RedisClientType['destroy']>;

    /**
     * Creates the production module with a controlled Redis connection.
     *
     * @param isOpen Whether Redis is connected or attempting to connect.
     * @param isReady Whether Redis can accept commands.
     * @returns Module whose lifecycle hooks manage the connection.
     */
    function createModule(isOpen: boolean, isReady = false): RateLimitingModule {
        return new RateLimitingModule({ connect, destroy, isOpen, isReady } satisfies Pick<
            RedisClientType,
            'connect' | 'destroy' | 'isOpen' | 'isReady'
        > as unknown as RedisClientType);
    }

    beforeEach(() => {
        connect = vi.fn<RedisClientType['connect']>();
        destroy = vi.fn<RedisClientType['destroy']>();
    });

    it('starts connecting without waiting for Redis to become ready', () => {
        connect.mockReturnValue(new Promise(() => {}));

        expect(createModule(false).onApplicationBootstrap()).toBeUndefined();
        expect(connect).toHaveBeenCalledExactlyOnceWith();
    });

    it('handles a rejected background connection without failing bootstrap', async () => {
        connect.mockRejectedValue(new Error('Redis is unavailable.'));

        await expect(Promise.resolve(createModule(false).onApplicationBootstrap())).resolves.toBeUndefined();
        expect(connect).toHaveBeenCalledExactlyOnceWith();
    });

    it.each([
        { state: 'connecting', isReady: false },
        { state: 'ready', isReady: true },
    ])('immediately destroys a $state Redis client at shutdown', ({ isReady }) => {
        createModule(true, isReady).onApplicationShutdown();

        expect(destroy).toHaveBeenCalledExactlyOnceWith();
    });

    it('leaves an already closed Redis client alone at shutdown', () => {
        createModule(false).onApplicationShutdown();

        expect(destroy).not.toHaveBeenCalled();
    });
});
