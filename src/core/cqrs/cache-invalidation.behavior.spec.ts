/**
 * @file cache-invalidation.behavior.spec.ts
 * @description Verifies post-command cache eviction and best-effort failure handling.
 */

import { Command } from '@nestjs/cqrs';
import { setImmediate } from 'node:timers/promises';
import type { ICachePort } from 'src/core/cache';
import { CacheInvalidationBehavior, type ICacheInvalidatingCommand } from 'src/core/cqrs/cache-invalidation.behavior';
import type { IErrorReporterPort } from 'src/core/observability/error-reporter';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('CacheInvalidationBehavior', () => {
    let /**
         * Captures and controls requests to remove cache entries.
         */
        _delete: Mock<ICachePort['delete']>,
        /**
         * Captures unexpected eviction failures.
         */
        report: Mock<IErrorReporterPort['report']>,
        /**
         * Command that opts into eviction of its affected keys.
         */
        command: ICacheInvalidatingCommand,
        /**
         * Fresh behavior under test.
         */
        behavior: CacheInvalidationBehavior;

    beforeEach(() => {
        _delete = vi.fn<ICachePort['delete']>().mockResolvedValue(undefined);
        report = vi.fn<IErrorReporterPort['report']>();
        command = { invalidatedKeys: () => ['profile:42', 'profile-summary:42'] };
        behavior = new CacheInvalidationBehavior(
            {
                get: () => Promise.resolve(null),
                set: () => Promise.resolve(),
                delete: _delete,
            },
            { report },
        );
    });

    it('returns the result of a command that does not opt in without evicting anything', async () => {
        await expect(behavior.execute(new Command<string>(), () => Promise.resolve('updated profile'))).resolves.toBe(
            'updated profile',
        );

        expect(_delete).not.toHaveBeenCalled();
    });

    it('waits for command success before evicting and for eviction before returning', async () => {
        let completeCommand!: (result: string) => void, completeEviction!: () => void;

        const pendingCommand = new Promise<string>((resolve) => {
                completeCommand = resolve;
            }),
            pendingEviction = new Promise<void>((resolve) => {
                completeEviction = resolve;
            }),
            onResult = vi.fn<(result: string) => void>();

        _delete.mockReturnValueOnce(pendingEviction);

        const result = behavior.execute(command, () => pendingCommand),
            observedResult = result.then(onResult);

        try {
            await setImmediate();
            expect(_delete).not.toHaveBeenCalled();

            completeCommand('updated profile');
            await setImmediate();

            expect(_delete).toHaveBeenCalledTimes(2);
            expect(_delete).toHaveBeenCalledWith('profile:42');
            expect(_delete).toHaveBeenCalledWith('profile-summary:42');
            expect(onResult).not.toHaveBeenCalled();
        } finally {
            completeCommand('updated profile');
            completeEviction();
            await observedResult;
        }

        await expect(result).resolves.toBe('updated profile');
    });

    it('propagates a failed command without evicting cache entries', async () => {
        const error = new Error('Profile update failed.');

        await expect(behavior.execute(command, () => Promise.reject(error))).rejects.toBe(error);

        expect(_delete).not.toHaveBeenCalled();
        expect(report).not.toHaveBeenCalled();
    });

    it('reports an eviction failure and preserves the successful command result', async () => {
        const error = new Error('Cache eviction failed.');
        _delete.mockRejectedValueOnce(error);

        await expect(behavior.execute(command, () => Promise.resolve('updated profile'))).resolves.toBe(
            'updated profile',
        );

        expect(_delete).toHaveBeenCalledWith('profile-summary:42');
        expect(report).toHaveBeenCalledExactlyOnceWith(error, {
            class: CacheInvalidationBehavior.name,
            method: 'execute',
            message: 'Best-effort cache invalidation failed.',
        });
    });
});
