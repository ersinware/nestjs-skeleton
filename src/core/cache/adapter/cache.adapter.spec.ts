/**
 * @file cache.adapter.spec.ts
 * @description Verifies cache value conversion, expiration, and failure handling at the Redis boundary.
 */

import type Redis from 'ioredis';
import { CacheAdapter } from 'src/core/cache/adapter/cache.adapter';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('CacheAdapter', () => {
    let /**
         * Supplies cache hits, misses, and read failures.
         */
        get: Mock<Redis['get']>,
        /**
         * Captures the value and expiration sent to Redis and simulates write failures.
         */
        set: Mock<Redis['set']>,
        /**
         * Captures the key sent for deletion and simulates deletion failures.
         */
        del: Mock<Redis['del']>,
        /**
         * Cache adapter instance created for each test.
         */
        adapter: CacheAdapter;

    beforeEach(() => {
        get = vi.fn<Redis['get']>();
        set = vi.fn<Redis['set']>().mockResolvedValue('OK');
        del = vi.fn<Redis['del']>().mockResolvedValue(1);
        // The adapter receives only the three Redis commands it uses.
        adapter = new CacheAdapter({
            get,
            set,
            del,
        } satisfies { readonly [Method in 'get' | 'set' | 'del']: Mock<Redis[Method]> } as unknown as Redis);
    });

    describe('get', () => {
        it.each([
            { stored: 'cached profile', expected: 'cached profile' },
            { stored: '{"name":"Ada"}', expected: { name: 'Ada' } },
            { stored: 'false', expected: false },
            { stored: '', expected: '' },
        ])('returns the decoded value of $stored', async ({ stored, expected }) => {
            get.mockResolvedValue(stored);

            expect(await adapter.get('profile:42')).toStrictEqual(expected);
            expect(get).toHaveBeenCalledExactlyOnceWith('profile:42');
        });

        it('returns null when the key is absent', async () => {
            get.mockResolvedValue(null);

            expect(await adapter.get('profile:42')).toBeNull();
        });

        it('treats a Redis availability failure as a cache miss', async () => {
            get.mockRejectedValue(new Error('Connection is closed.'));

            expect(await adapter.get('profile:42')).toBeNull();
        });

        it('propagates an unexpected Redis failure unchanged', async () => {
            const exception = new Error('Unexpected Redis reply');
            get.mockRejectedValue(exception);

            await expect(adapter.get('profile:42')).rejects.toBe(exception);
        });

        it('rejects an empty key before reading Redis', async () => {
            await expect(adapter.get('')).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });
            expect(get).not.toHaveBeenCalled();
        });
    });

    describe('set', () => {
        it('preserves a string verbatim and omits expiration when no TTL is provided', async () => {
            await adapter.set('profile:42', '{ "name": "Ada" }');

            expect(set).toHaveBeenCalledExactlyOnceWith('profile:42', '{ "name": "Ada" }');
        });

        it('serializes a non-string value and applies the given TTL in seconds', async () => {
            await adapter.set('profile:42', { name: 'Ada', active: false }, 60);

            expect(set).toHaveBeenCalledExactlyOnceWith('profile:42', '{"name":"Ada","active":false}', 'EX', 60);
        });

        it.each([
            { label: 'the default percentage', options: { useJitter: true }, ttl: 60, random: 0.5, expectedTtl: 63 },
            {
                label: 'a custom percentage',
                options: { useJitter: true, jitterMaxPercent: 25 },
                ttl: 62,
                random: 0.99,
                expectedTtl: 76,
            },
            {
                label: 'a zero jitter sample',
                options: { useJitter: true, jitterMaxPercent: 25 },
                ttl: 60,
                random: 0,
                expectedTtl: 60,
            },
        ])('uses the expected TTL with $label', async ({ options, ttl, random, expectedTtl }) => {
            vi.spyOn(Math, 'random').mockReturnValueOnce(random);

            await adapter.set('profile:42', 'Ada', ttl, options);

            expect(set).toHaveBeenCalledExactlyOnceWith('profile:42', 'Ada', 'EX', expectedTtl);
        });

        it('ignores a custom jitter percentage when jitter is disabled', async () => {
            await adapter.set('profile:42', 'Ada', 60, { useJitter: false, jitterMaxPercent: 25 });

            expect(set).toHaveBeenCalledExactlyOnceWith('profile:42', 'Ada', 'EX', 60);
        });

        it('completes without caching when Redis rejects the write at capacity', async () => {
            set.mockRejectedValue(Object.assign(new Error('OOM command not allowed'), { name: 'ReplyError' }));

            await expect(adapter.set('profile:42', 'Ada', 60)).resolves.toBeUndefined();
            expect(set).toHaveBeenCalledExactlyOnceWith('profile:42', 'Ada', 'EX', 60);
        });

        it('propagates an unexpected Redis failure unchanged', async () => {
            const exception = new Error('Unexpected Redis reply');
            set.mockRejectedValue(exception);

            await expect(adapter.set('profile:42', 'Ada')).rejects.toBe(exception);
        });

        it('propagates a serialization failure before writing to Redis', async () => {
            await expect(adapter.set('profile:42', 1n)).rejects.toThrow(TypeError);
            expect(set).not.toHaveBeenCalled();
        });

        it('rejects an empty key before writing to Redis', async () => {
            await expect(adapter.set('', 'Ada')).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });
            expect(set).not.toHaveBeenCalled();
        });
    });

    describe('delete', () => {
        it('deletes the requested cache key', async () => {
            await adapter.delete('profile:42');

            expect(del).toHaveBeenCalledExactlyOnceWith('profile:42');
        });

        it('completes on a Redis availability failure', async () => {
            del.mockRejectedValue(new Error('Connection is closed.'));

            await expect(adapter.delete('profile:42')).resolves.toBeUndefined();
            expect(del).toHaveBeenCalledExactlyOnceWith('profile:42');
        });

        it('propagates an unexpected Redis failure unchanged', async () => {
            const exception = new Error('Unexpected Redis reply');
            del.mockRejectedValue(exception);

            await expect(adapter.delete('profile:42')).rejects.toBe(exception);
        });

        it('rejects an empty key before deleting from Redis', async () => {
            await expect(adapter.delete('')).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });
            expect(del).not.toHaveBeenCalled();
        });
    });
});
