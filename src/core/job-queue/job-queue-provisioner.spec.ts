/**
 * @file job-queue-provisioner.spec.ts
 * @description Verifies application queue topology validation and reconciliation.
 */

import type { PgBoss, QueueResult } from 'pg-boss';
import { JOB_QUEUE_DEAD_LETTER } from 'src/core/job-queue/dead-letter-queue.constant';
import { provisionJobQueue } from 'src/core/job-queue/job-queue-provisioner';
import { SystemException } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('provisionJobQueue', () => {
    /**
     * Supplies persisted queue metadata with application defaults.
     *
     * @param overrides Differences observed in the persisted queue
     * @returns Metadata returned by pg-boss
     */
    function createQueue(overrides: Readonly<Partial<QueueResult>> = {}): QueueResult {
        return {
            name: 'email',
            partition: false,
            policy: 'standard',
            retryLimit: 10,
            retryDelay: 15,
            retryBackoff: true,
            notify: true,
            deadLetter: JOB_QUEUE_DEAD_LETTER,
            deferredCount: 0,
            queuedCount: 0,
            readyCount: 0,
            activeCount: 0,
            failedCount: 0,
            totalCount: 0,
            table: 'job',
            createdOn: new Date('2026-01-01T00:00:00Z'),
            updatedOn: new Date('2026-01-01T00:00:00Z'),
            singletonsActive: null,
            ...overrides,
        };
    }

    /**
     * Target settings for an application queue that uses the shared DLQ.
     */
    const options = { policy: 'standard', disableDeadLetter: false, notify: true } as const;

    let /**
         * Captures requested initial topology.
         */
        create: Mock<PgBoss['createQueue']>,
        /**
         * Supplies persisted queue settings.
         */
        getQueue: Mock<PgBoss['getQueue']>,
        /**
         * Captures requested reconciliation.
         */
        updateQueue: Mock<PgBoss['updateQueue']>,
        /**
         * pg-boss boundary used by the provisioner.
         */
        boss: PgBoss;

    beforeEach(() => {
        create = vi.fn<PgBoss['createQueue']>().mockResolvedValue(undefined);
        getQueue = vi.fn<PgBoss['getQueue']>().mockResolvedValue(createQueue());
        updateQueue = vi.fn<PgBoss['updateQueue']>().mockResolvedValue(undefined);
        boss = { createQueue: create, getQueue, updateQueue } as Pick<
            PgBoss,
            'createQueue' | 'getQueue' | 'updateQueue'
        > as PgBoss;
    });

    it('requests the application topology and leaves aligned settings untouched', async () => {
        await provisionJobQueue(boss, 'email', options);

        expect(create).toHaveBeenCalledExactlyOnceWith('email', {
            policy: 'standard',
            partition: false,
            retryLimit: 10,
            retryDelay: 15,
            retryBackoff: true,
            notify: true,
            deadLetter: JOB_QUEUE_DEAD_LETTER,
        });
        expect(updateQueue).not.toHaveBeenCalled();
    });

    it.each([{ policy: 'exclusive' }, { partition: true }, null] as const)(
        'rejects missing or incompatible immutable topology (%j)',
        async (override) => {
            getQueue.mockResolvedValueOnce(override === null ? null : createQueue(override));

            await expect(provisionJobQueue(boss, 'email', options)).rejects.toThrow(SystemException);
            expect(updateQueue).not.toHaveBeenCalled();
        },
    );

    it.each([
        { retryLimit: 3 },
        { retryDelay: 2 },
        { retryBackoff: false },
        { notify: false },
        { deadLetter: 'old-dlq' },
    ])('reconciles mutable drift (%j)', async (overrides) => {
        getQueue.mockResolvedValueOnce(createQueue(overrides));

        await provisionJobQueue(boss, 'email', options);

        expect(updateQueue).toHaveBeenCalledExactlyOnceWith('email', {
            retryLimit: 10,
            retryDelay: 15,
            retryBackoff: true,
            notify: true,
            deadLetter: JOB_QUEUE_DEAD_LETTER,
        });
    });

    it('omits DLQ routing on creation and clears stale routing during reconciliation', async () => {
        getQueue.mockResolvedValueOnce(createQueue({ policy: 'exclusive' }));

        await provisionJobQueue(boss, 'redrive', { policy: 'exclusive', disableDeadLetter: true, notify: true });

        expect(create).toHaveBeenCalledExactlyOnceWith('redrive', {
            policy: 'exclusive',
            partition: false,
            retryLimit: 10,
            retryDelay: 15,
            retryBackoff: true,
            notify: true,
        });
        expect(updateQueue).toHaveBeenCalledExactlyOnceWith('redrive', {
            retryLimit: 10,
            retryDelay: 15,
            retryBackoff: true,
            notify: true,
            deadLetter: null,
        });
    });
});
