/**
 * @file cache-eviction.adapter.spec.ts
 * @description Verifies key validation and failure propagation for durable cache eviction.
 */

import type Redis from 'ioredis';
import { CacheEvictionAdapter } from 'src/core/cache/adapter/cache-eviction.adapter';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('CacheEvictionAdapter', () => {
    let /**
         * Captures eviction requests and simulates Redis deletion outcomes.
         */
        del: Mock<Redis['del']>,
        /**
         * Durable cache eviction adapter instance created for each test.
         */
        adapter: CacheEvictionAdapter;

    beforeEach(() => {
        del = vi.fn<Redis['del']>();
        // The adapter receives only the Redis deletion command it uses.
        adapter = new CacheEvictionAdapter({ del } satisfies { readonly del: Mock<Redis['del']> } as unknown as Redis);
    });

    it.each([
        { state: 'absent', deleted: 0 },
        { state: 'present', deleted: 1 },
    ])('completes eviction when the key is $state', async ({ deleted }) => {
        del.mockResolvedValue(deleted);

        await expect(adapter.delete('profile:42')).resolves.toBeUndefined();
        expect(del).toHaveBeenCalledExactlyOnceWith('profile:42');
    });

    it('rejects a Redis outage with the original cause so eviction can be retried', async () => {
        const exception = new Error('Connection is closed.');
        del.mockRejectedValue(exception);

        await expect(adapter.delete('profile:42')).rejects.toMatchObject({
            kind: ExceptionKind.DEPENDENCY_UNAVAILABLE,
            cause: exception,
        });
    });

    it('propagates a synchronous driver failure unchanged', async () => {
        const exception = new Error('Invalid client state');
        del.mockImplementation(() => {
            throw exception;
        });

        await expect(adapter.delete('profile:42')).rejects.toBe(exception);
    });

    it('rejects an empty key before attempting eviction', async () => {
        await expect(adapter.delete('')).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });
        expect(del).not.toHaveBeenCalled();
    });
});
