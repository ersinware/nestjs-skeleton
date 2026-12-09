/**
 * @file job-queue-dead-letter-reader.adapter.spec.ts
 * @description Verifies dead-letter metadata validation and operational counters.
 */

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PgBoss } from 'pg-boss';
import { JobQueueDeadLetterReaderAdapter } from 'src/core/job-queue/adapter/job-queue-dead-letter-reader.adapter';
import { JOB_QUEUE_DEAD_LETTER, JOB_QUEUE_DEAD_LETTER_REDRIVE } from 'src/core/job-queue/dead-letter-queue.constant';
import { ExceptionKind, SystemException } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('JobQueueDeadLetterReaderAdapter', () => {
    let /**
         * Supplies rows from the database boundary.
         */
        execute: Mock<() => Promise<{ readonly rows: readonly unknown[] }>>,
        /**
         * Supplies bounded statistics from the queue client.
         */
        getQueueStats: Mock<PgBoss['getQueueStats']>,
        /**
         * Reader created for the test.
         */
        reader: JobQueueDeadLetterReaderAdapter;

    beforeEach(() => {
        execute = vi.fn();
        getQueueStats = vi.fn<PgBoss['getQueueStats']>();
        reader = new JobQueueDeadLetterReaderAdapter(
            { execute } as unknown as NodePgDatabase,
            { getQueueStats } as Pick<PgBoss, 'getQueueStats'> as PgBoss,
        );
    });

    describe('listDeadLetterJobs', () => {
        /**
         * Builds a persisted job with valid provenance and logical identifiers.
         *
         * @returns A database row suitable for one listing.
         */
        function createRow() {
            return {
                id: 'physical-job',
                created_on: '2026-01-03T09:00:00Z',
                source_name: 'email',
                source_id: 'original-job',
                source_created_on: '2026-01-01T09:00:00Z',
                source_retry_count: 0,
                delivery_id: 'a2617c4e-d198-47ad-8130-34f06c72d129',
                aggregate_id: 'fc93a319-5579-4f2e-8535-e26d733f7bd8',
            } as const;
        }

        it('returns provenance, logical identities, and a numeric total', async () => {
            const row = createRow();
            execute.mockResolvedValueOnce({ rows: [row] }).mockResolvedValueOnce({ rows: [{ total: '3' }] });

            await expect(reader.listDeadLetterJobs({ page: 1, limit: 2 })).resolves.toEqual({
                data: [
                    {
                        id: row.id,
                        createdOn: new Date(row.created_on),
                        sourceName: row.source_name,
                        sourceId: row.source_id,
                        sourceCreatedOn: new Date(row.source_created_on),
                        sourceRetryCount: 0,
                        deliveryId: row.delivery_id,
                        aggregateId: row.aggregate_id,
                    },
                ],
                total: 3,
            });
        });

        it.each([
            { source_name: '' },
            { source_id: null },
            { source_created_on: null },
            { source_retry_count: null },
            { delivery_id: 'invalid-uuid' },
            { aggregate_id: null },
        ])('rejects invalid stored provenance (%j)', async (overrides) => {
            execute
                .mockResolvedValueOnce({ rows: [{ ...createRow(), ...overrides }] })
                .mockResolvedValueOnce({ rows: [{ total: '1' }] });

            await expect(reader.listDeadLetterJobs({ page: 1, limit: 2 })).rejects.toThrow(SystemException);
        });
    });

    it('normalizes redrive dates and preserves an unsettled record’s null completion', async () => {
        execute
            .mockResolvedValueOnce({
                rows: [
                    { id: 'pending', state: 'created', created_on: '2026-01-02T09:00:00Z', completed_on: null },
                    {
                        id: 'settled',
                        state: 'failed',
                        created_on: new Date('2026-01-01T09:00:00Z'),
                        completed_on: '2026-01-01T10:00:00Z',
                    },
                ],
            })
            .mockResolvedValueOnce({ rows: [{ total: '2' }] });

        await expect(reader.listDeadLetterRedrives({ page: 1, limit: 2 })).resolves.toEqual({
            data: [
                { id: 'pending', state: 'created', createdOn: new Date('2026-01-02T09:00:00Z'), completedOn: null },
                {
                    id: 'settled',
                    state: 'failed',
                    createdOn: new Date('2026-01-01T09:00:00Z'),
                    completedOn: new Date('2026-01-01T10:00:00Z'),
                },
            ],
            total: 2,
        });
    });

    it.each([
        { method: 'getDeadLetterReadyCount', queue: JOB_QUEUE_DEAD_LETTER, expected: 2 },
        { method: 'getDeadLetterRedriveFailedCount', queue: JOB_QUEUE_DEAD_LETTER_REDRIVE, expected: 3 },
    ] as const)('reads the fresh counter for $queue', async ({ method, queue, expected }) => {
        getQueueStats.mockResolvedValueOnce([
            {
                name: queue,
                deferredCount: 0,
                activeCount: 0,
                queuedCount: 2,
                readyCount: 2,
                failedCount: 3,
                totalCount: 5,
                completedDelta: null,
                failedDelta: null,
                createdDelta: null,
                deltaSeconds: null,
                deltaOn: null,
                waitBins: null,
                runBins: null,
                readyOldestSeconds: null,
                capturedOn: new Date('2026-01-01T09:00:00Z'),
            },
        ]);

        await expect(reader[method]()).resolves.toBe(expected);
        expect(getQueueStats).toHaveBeenCalledExactlyOnceWith(queue, { force: true });
    });

    it.each(['getDeadLetterReadyCount', 'getDeadLetterRedriveFailedCount'] as const)(
        'rejects missing statistics for %s',
        async (method) => {
            getQueueStats.mockResolvedValueOnce([]);

            await expect(reader[method]()).rejects.toThrow(SystemException);
        },
    );

    it('propagates known outages with their original cause', async () => {
        const error = Object.assign(new Error('Connection lost.'), { code: 'ECONNRESET' });
        getQueueStats.mockRejectedValueOnce(error);

        await expect(reader.getDeadLetterReadyCount()).rejects.toMatchObject({
            kind: ExceptionKind.DEPENDENCY_UNAVAILABLE,
            cause: error,
        });
    });
});
