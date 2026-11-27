/**
 * @file transaction.adapter.spec.ts
 * @description Verifies transaction ownership, async context, and failure propagation.
 */

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { TransactionAdapter } from 'src/core/database/adapter/transaction.adapter';
import { transactionStorage } from 'src/core/database/database-transaction-context';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('TransactionAdapter', () => {
    let /**
         * Simulates the Drizzle transaction boundary.
         */
        transaction: Mock<NodePgDatabase['transaction']>,
        /**
         * Identifies the executor visible to work within the ambient transaction.
         */
        executor: Parameters<Parameters<NodePgDatabase['transaction']>[0]>[0],
        /**
         * Runs transaction work against a fresh mocked boundary.
         */
        adapter: TransactionAdapter;

    beforeEach(() => {
        transaction = vi.fn<NodePgDatabase['transaction']>();
        // The adapter only puts the executor in async-local storage.
        executor = {} as typeof executor;
        adapter = new TransactionAdapter({ transaction } as unknown as NodePgDatabase);
    });

    describe('start', () => {
        it('rejects an existing transaction without opening another transaction or running work', async () => {
            const work = vi.fn<() => Promise<void>>();

            await transactionStorage.run(executor, async () => {
                await expect(adapter.start(work)).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });
                expect(transactionStorage.getStore()).toBe(executor);
            });

            expect(transaction).not.toHaveBeenCalled();
            expect(work).not.toHaveBeenCalled();
        });

        it('returns the work result with the executor available across async steps', async () => {
            transaction.mockImplementationOnce((run) => run(executor));

            await expect(
                adapter.start(async () => {
                    await Promise.resolve();
                    expect(transactionStorage.getStore()).toBe(executor);
                    return 'updated profile';
                }),
            ).resolves.toBe('updated profile');

            expect(transactionStorage.getStore()).toBeUndefined();
        });

        it('preserves a work failure and clears the ambient context', async () => {
            const error = new Error('Write failed');
            transaction.mockImplementationOnce((run) => run(executor));

            await expect(adapter.start(() => Promise.reject(error))).rejects.toBe(error);

            expect(transactionStorage.getStore()).toBeUndefined();
            expect(transaction).toHaveBeenCalledTimes(1);
        });

        it('translates a settlement connection failure without retrying completed work', async () => {
            const error = Object.assign(new Error('Connection lost'), { code: 'ECONNRESET' }),
                work = vi.fn<() => Promise<string>>().mockResolvedValue('updated profile');

            transaction.mockImplementationOnce(async (run) => {
                await run(executor);
                throw error;
            });

            await expect(adapter.start(work)).rejects.toMatchObject({
                kind: ExceptionKind.DEPENDENCY_UNAVAILABLE,
                cause: error,
            });

            expect(work).toHaveBeenCalledTimes(1);
            expect(transaction).toHaveBeenCalledTimes(1);
        });
    });

    describe('join', () => {
        it('rejects missing ambient context before running work', async () => {
            const work = vi.fn<() => Promise<void>>();

            await expect(adapter.join(work)).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });

            expect(transaction).not.toHaveBeenCalled();
            expect(work).not.toHaveBeenCalled();
        });

        it('returns work in the existing context without opening a transaction', async () => {
            await transactionStorage.run(executor, async () => {
                await expect(
                    adapter.join(async () => {
                        await Promise.resolve();
                        expect(transactionStorage.getStore()).toBe(executor);
                        return 'updated profile';
                    }),
                ).resolves.toBe('updated profile');
                expect(transactionStorage.getStore()).toBe(executor);
            });

            expect(transaction).not.toHaveBeenCalled();
        });

        it('preserves an unexpected work failure', async () => {
            const error = new Error('Write failed');

            await expect(
                transactionStorage.run(executor, () => adapter.join(() => Promise.reject(error))),
            ).rejects.toBe(error);
        });

        it('translates a connection failure from joined work', async () => {
            const error = Object.assign(new Error('Connection lost'), { code: 'ECONNRESET' });

            await expect(
                transactionStorage.run(executor, () => adapter.join(() => Promise.reject(error))),
            ).rejects.toMatchObject({ kind: ExceptionKind.DEPENDENCY_UNAVAILABLE, cause: error });
        });
    });
});
