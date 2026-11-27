/**
 * @file job-queue-transaction.spec.ts
 * @description Verifies settlement, connection disposal, and bounded rollback.
 */

import { EventEmitter } from 'node:events';
import type { Pool, PoolClient, QueryResult } from 'pg';
import { JobQueueTransaction } from 'src/core/job-queue/job-queue-transaction';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('JobQueueTransaction', () => {
    let /**
         * Captures SQL issued to the pinned transaction connection.
         */
        query: Mock<(text: string, values?: unknown[]) => Promise<QueryResult>>,
        /**
         * Records whether the connection was returned or discarded.
         */
        release: Mock<PoolClient['release']>,
        /**
         * Controls driver errors outside an individual query.
         */
        client: EventEmitter,
        /**
         * Provides the dedicated connection for the transaction.
         */
        pool: Pool;

    beforeEach(() => {
        vi.useFakeTimers();
        query = vi.fn().mockResolvedValue({ rows: [], command: '', rowCount: 0, oid: 0, fields: [] });
        release = vi.fn<PoolClient['release']>();
        client = Object.assign(new EventEmitter(), { query, release });
        pool = { connect: vi.fn<() => Promise<PoolClient>>().mockResolvedValue(client as PoolClient) } as Pick<
            Pool,
            'connect'
        > as Pool;
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('runs SQL on the pinned connection, commits, and closes it to further work', async () => {
        const transaction = await JobQueueTransaction.begin(pool);

        await transaction.executeSql('SELECT $1', [42]);
        await transaction.commit();
        await transaction.rollback();

        expect(query.mock.calls).toEqual([['BEGIN'], ['SELECT $1', [42]], ['COMMIT']]);
        expect(release).toHaveBeenCalledExactlyOnceWith(undefined);
        expect(client.listenerCount('error')).toBe(0);
        await expect(transaction.executeSql('SELECT 1')).rejects.toThrow('already settled');
        await expect(transaction.commit()).rejects.toThrow('already settled');
        expect(query).toHaveBeenCalledTimes(3);
    });

    it.each(['BEGIN', 'COMMIT'] as const)('discards the connection and propagates a %s failure', async (statement) => {
        const error = new Error('Statement failed.');
        query.mockImplementation((text) => {
            if (text === statement) {
                return Promise.reject(error);
            }

            return Promise.resolve({ rows: [], command: '', rowCount: 0, oid: 0, fields: [] });
        });

        await expect(JobQueueTransaction.begin(pool).then((transaction) => transaction.commit())).rejects.toBe(error);
        expect(release).toHaveBeenCalledExactlyOnceWith(error);
        expect(client.listenerCount('error')).toBe(0);
    });

    it('preserves an emitted connection failure for later operations', async () => {
        const transaction = await JobQueueTransaction.begin(pool),
            error = new Error('Connection lost.');

        client.emit('error', error);
        await transaction.rollback();

        await expect(transaction.executeSql('SELECT 1')).rejects.toBe(error);
        await expect(transaction.commit()).rejects.toBe(error);
        expect(query).toHaveBeenCalledExactlyOnceWith('BEGIN');
        expect(release).toHaveBeenCalledExactlyOnceWith(error);
    });

    it('returns a rolled-back connection to the pool only once', async () => {
        const transaction = await JobQueueTransaction.begin(pool);

        await transaction.rollback();
        await transaction.rollback();

        expect(query.mock.calls).toEqual([['BEGIN'], ['ROLLBACK']]);
        expect(release).toHaveBeenCalledExactlyOnceWith(undefined);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('discards the connection when rollback rejects and clears its timeout', async () => {
        const transaction = await JobQueueTransaction.begin(pool),
            error = new Error('Rollback failed.');

        query.mockRejectedValueOnce(error);

        await transaction.rollback();

        expect(release).toHaveBeenCalledExactlyOnceWith(error);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('discards the connection after the rollback deadline', async () => {
        const transaction = await JobQueueTransaction.begin(pool);
        query.mockReturnValueOnce(new Promise(() => {}));

        const rollback = transaction.rollback();
        await vi.advanceTimersByTimeAsync(4_999);
        expect(release).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        await rollback;

        expect(release).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ message: 'The job queue transaction rollback timed out.' }),
        );
        expect(client.listenerCount('error')).toBe(0);
    });
});
