/**
 * @file query-caching.behavior.spec.ts
 * @description Verifies query-owned cache lookup, population, and failure handling.
 */

import { Query } from '@nestjs/cqrs';
import { setImmediate } from 'node:timers/promises';
import type { ICachePort } from 'src/core/cache';
import { QueryCachingBehavior, type ICacheableQuery } from 'src/core/cqrs/query-caching.behavior';
import type { IErrorReporterPort } from 'src/core/observability/error-reporter';
import { beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from 'vitest';

describe('QueryCachingBehavior', () => {
    let /**
         * Captures cache population requests.
         */
        set: Mock<ICachePort['set']>,
        /**
         * Captures failures from background cache writes.
         */
        report: Mock<IErrorReporterPort['report']>,
        /**
         * Controls cache hits, misses, and read failures.
         */
        get: MockInstance<ICachePort['get']>,
        /**
         * Query that opts into cache-aside with a key and TTL.
         */
        query: ICacheableQuery,
        /**
         * Fresh behavior under test.
         */
        behavior: QueryCachingBehavior;

    beforeEach(() => {
        set = vi.fn<ICachePort['set']>().mockResolvedValue(undefined);
        report = vi.fn<IErrorReporterPort['report']>();

        const cachePort: ICachePort = {
            get: () => Promise.resolve(null),
            set,
            delete: () => Promise.resolve(),
        };

        get = vi.spyOn(cachePort, 'get');
        query = { cacheKey: () => 'profile:42', cacheTtlSeconds: 60 };
        behavior = new QueryCachingBehavior(cachePort, { report });
    });

    it('runs a query that does not opt in without accessing the cache', async () => {
        await expect(behavior.execute(new Query<string>(), () => Promise.resolve('fresh profile'))).resolves.toBe(
            'fresh profile',
        );

        expect(get).not.toHaveBeenCalled();
        expect(set).not.toHaveBeenCalled();
    });

    it('returns a cached falsy value without invoking the handler or rewriting the entry', async () => {
        const next = vi.fn<() => Promise<boolean>>();
        get.mockResolvedValue(false);

        await expect(behavior.execute(query, next)).resolves.toBe(false);

        expect(get).toHaveBeenCalledExactlyOnceWith('profile:42');
        expect(next).not.toHaveBeenCalled();
        expect(set).not.toHaveBeenCalled();
    });

    it('populates a miss using the query key and TTL with jitter enabled', async () => {
        await expect(behavior.execute(query, () => Promise.resolve({ id: 42 }))).resolves.toStrictEqual({ id: 42 });

        expect(set).toHaveBeenCalledExactlyOnceWith('profile:42', { id: 42 }, 60, { useJitter: true });
    });

    it('propagates an unexpected cache read failure without dispatching the query', async () => {
        const error = new Error('Invalid cache payload.'),
            next = vi.fn<() => Promise<string>>();

        get.mockRejectedValue(error);

        await expect(behavior.execute(query, next)).rejects.toBe(error);

        expect(next).not.toHaveBeenCalled();
        expect(set).not.toHaveBeenCalled();
    });

    it('propagates a handler failure on a miss without populating the cache', async () => {
        const error = new Error('Profile lookup failed.');

        await expect(behavior.execute(query, () => Promise.reject(error))).rejects.toBe(error);

        expect(set).not.toHaveBeenCalled();
    });

    it('returns the handler result while population is pending and reports a later write failure', async () => {
        let rejectWrite!: (error: Error) => void;

        const error = new Error('Cache write failed.'),
            write = new Promise<void>((_, reject) => {
                rejectWrite = reject;
            });

        set.mockReturnValue(write);

        const result = behavior.execute(query, () => Promise.resolve('fresh profile'));

        try {
            await expect(Promise.race([result, setImmediate('still waiting for the cache')])).resolves.toBe(
                'fresh profile',
            );
            expect(report).not.toHaveBeenCalled();
        } finally {
            rejectWrite(error);
            await write.catch(() => undefined);
        }

        expect(report).toHaveBeenCalledExactlyOnceWith(error, {
            class: QueryCachingBehavior.name,
            method: 'execute',
            message: 'Best-effort cache write failed.',
        });
    });
});
