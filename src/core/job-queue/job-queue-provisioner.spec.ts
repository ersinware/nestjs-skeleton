/**
 * @file job-queue-provisioner.spec.ts
 * @description Verifies application queue provisioning, reconciliation, and read-only verification.
 */

import type { PgBoss, QueueResult } from 'pg-boss';
import { JOB_QUEUE_DEAD_LETTER } from 'src/core/job-queue/dead-letter-queue.constant';
import { provisionJobQueue, verifyJobQueue } from 'src/core/job-queue/job-queue-provisioner';
import { SystemException } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('job-queue-provisioner', () => {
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

    /**
     * Supplies persisted queue metadata with application defaults.
     *
     * @param overrides Differences observed in the persisted queue
     * @returns Metadata returned by pg-boss
     */
    function createQueueResult(overrides: Readonly<Partial<QueueResult>> = {}): QueueResult {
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
            blockedCount: 0,
            queuedCount: 0,
            readyCount: 0,
            activeCount: 0,
            failedCount: 0,
            totalCount: 0,
            completedDelta: 0,
            failedDelta: 0,
            createdDelta: 0,
            deltaSeconds: null,
            deltaOn: null,
            waitBins: null,
            runBins: null,
            readyOldestSeconds: null,
            table: 'job',
            paused: false,
            pausedOn: null,
            createdOn: new Date('2026-01-01T00:00:00Z'),
            updatedOn: new Date('2026-01-01T00:00:00Z'),
            singletonsActive: null,
            ...overrides,
        };
    }

    beforeEach(() => {
        create = vi.fn<PgBoss['createQueue']>().mockResolvedValue(undefined);
        getQueue = vi.fn<PgBoss['getQueue']>().mockResolvedValue(createQueueResult());
        updateQueue = vi.fn<PgBoss['updateQueue']>().mockResolvedValue(undefined);
        boss = { createQueue: create, getQueue, updateQueue } as Pick<
            PgBoss,
            'createQueue' | 'getQueue' | 'updateQueue'
        > as PgBoss;
    });

    describe('provisionJobQueue', () => {
        it('creates a missing queue with the application topology', async () => {
            getQueue.mockResolvedValueOnce(null);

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

        it('omits dead-letter routing when creating a queue with dead-letter disabled', async () => {
            const created = createQueueResult({ name: 'redrive', policy: 'exclusive' });
            delete created.deadLetter;
            getQueue.mockResolvedValueOnce(null).mockResolvedValueOnce(created);

            await provisionJobQueue(boss, 'redrive', { policy: 'exclusive', disableDeadLetter: true, notify: true });

            expect(create).toHaveBeenCalledExactlyOnceWith('redrive', {
                policy: 'exclusive',
                partition: false,
                retryLimit: 10,
                retryDelay: 15,
                retryBackoff: true,
                notify: true,
            });
            expect(updateQueue).not.toHaveBeenCalled();
        });

        it('rejects when a created queue still cannot be read back', async () => {
            getQueue.mockResolvedValueOnce(null).mockResolvedValueOnce(null);

            await expect(provisionJobQueue(boss, 'email', options)).rejects.toMatchObject({
                name: SystemException.name,
                context: { class: 'job-queue-provisioner.ts', method: 'getQueue' },
            });
            expect(create).toHaveBeenCalledTimes(1);
            expect(updateQueue).not.toHaveBeenCalled();
        });

        it('leaves an aligned queue untouched', async () => {
            await provisionJobQueue(boss, 'email', options);

            expect(create).not.toHaveBeenCalled();
            expect(updateQueue).not.toHaveBeenCalled();
        });

        it.each([{ policy: 'exclusive' }, { partition: true }] as const)(
            'rejects incompatible immutable topology (%j)',
            async (override) => {
                getQueue.mockResolvedValueOnce(createQueueResult(override));

                await expect(provisionJobQueue(boss, 'email', options)).rejects.toMatchObject({
                    name: SystemException.name,
                    context: { class: 'job-queue-provisioner.ts', method: 'assertQueueTopology' },
                });
                expect(create).not.toHaveBeenCalled();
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
            getQueue.mockResolvedValueOnce(createQueueResult(overrides));

            await provisionJobQueue(boss, 'email', options);

            expect(updateQueue).toHaveBeenCalledExactlyOnceWith('email', {
                retryLimit: 10,
                retryDelay: 15,
                retryBackoff: true,
                notify: true,
                deadLetter: JOB_QUEUE_DEAD_LETTER,
            });
        });

        it('clears stale DLQ routing without recreating the queue', async () => {
            getQueue.mockResolvedValueOnce(createQueueResult({ policy: 'exclusive' }));

            await provisionJobQueue(boss, 'redrive', { policy: 'exclusive', disableDeadLetter: true, notify: true });

            expect(create).not.toHaveBeenCalled();
            expect(updateQueue).toHaveBeenCalledExactlyOnceWith('redrive', {
                retryLimit: 10,
                retryDelay: 15,
                retryBackoff: true,
                notify: true,
                deadLetter: null,
            });
        });
    });

    describe('verifyJobQueue', () => {
        it('accepts an aligned queue with dead-letter routing enabled without mutating it', async () => {
            await verifyJobQueue(boss, 'email', options);

            expect(getQueue).toHaveBeenCalledExactlyOnceWith('email');
            expect(create).not.toHaveBeenCalled();
            expect(updateQueue).not.toHaveBeenCalled();
        });

        it('accepts an aligned queue with dead-letter routing disabled', async () => {
            const queue = createQueueResult({ name: 'redrive', policy: 'exclusive', notify: false });
            delete queue.deadLetter;
            getQueue.mockResolvedValueOnce(queue);

            await verifyJobQueue(boss, 'redrive', { policy: 'exclusive', disableDeadLetter: true, notify: false });

            expect(create).not.toHaveBeenCalled();
            expect(updateQueue).not.toHaveBeenCalled();
        });

        it('rejects a missing queue without creating or updating it', async () => {
            getQueue.mockResolvedValueOnce(null);

            await expect(verifyJobQueue(boss, 'email', options)).rejects.toMatchObject({
                name: SystemException.name,
                context: { class: 'job-queue-provisioner.ts', method: 'getQueue' },
            });
            expect(create).not.toHaveBeenCalled();
            expect(updateQueue).not.toHaveBeenCalled();
        });

        it.each([
            { policy: 'exclusive' },
            { partition: true },
            { retryLimit: 3 },
            { retryDelay: 2 },
            { retryBackoff: false },
            { notify: false },
            { deadLetter: 'old-dlq' },
        ] as const)('rejects immutable or mutable drift (%j) without mutating the queue', async (overrides) => {
            getQueue.mockResolvedValueOnce(createQueueResult(overrides));

            await expect(verifyJobQueue(boss, 'email', options)).rejects.toMatchObject({
                name: SystemException.name,
                context: {
                    class: 'job-queue-provisioner.ts',
                    method:
                        'policy' in overrides || 'partition' in overrides ? 'assertQueueTopology' : 'verifyJobQueue',
                },
            });
            expect(create).not.toHaveBeenCalled();
            expect(updateQueue).not.toHaveBeenCalled();
        });

        it('rejects stale dead-letter routing when dead-letter routing is disabled', async () => {
            getQueue.mockResolvedValueOnce(createQueueResult({ policy: 'exclusive' }));

            await expect(
                verifyJobQueue(boss, 'redrive', { policy: 'exclusive', disableDeadLetter: true, notify: true }),
            ).rejects.toMatchObject({
                name: SystemException.name,
                context: { class: 'job-queue-provisioner.ts', method: 'verifyJobQueue' },
            });
            expect(create).not.toHaveBeenCalled();
            expect(updateQueue).not.toHaveBeenCalled();
        });
    });
});
