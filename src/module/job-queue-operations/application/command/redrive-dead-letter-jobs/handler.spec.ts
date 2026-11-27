/**
 * @file handler.spec.ts
 * @description Verifies bounded redrive draining and failure propagation.
 */

import type { IJobQueueDeadLetterOperatorPort } from 'src/core/job-queue';
import { RedriveDeadLetterJobsCommandHandler } from 'src/module/job-queue-operations/application/command/redrive-dead-letter-jobs/handler';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('RedriveDeadLetterJobsCommandHandler', () => {
    /**
     * Maximum number of jobs requested from the operator per batch.
     */
    const batchSize = 100;

    let /**
         * Reports how many jobs moved in each bounded batch.
         */
        redriveDeadLetterJobs: Mock<IJobQueueDeadLetterOperatorPort['redriveDeadLetterJobs']>,
        /**
         * Drains the eligible jobs through the current test's operator.
         */
        handler: RedriveDeadLetterJobsCommandHandler;

    beforeEach(() => {
        redriveDeadLetterJobs = vi.fn<IJobQueueDeadLetterOperatorPort['redriveDeadLetterJobs']>().mockResolvedValue(0);
        handler = new RedriveDeadLetterJobsCommandHandler({
            discardDeadLetterJobs: vi.fn(),
            enqueueDeadLetterRedrive: vi.fn(),
            redriveDeadLetterJobs,
            discardFailedDeadLetterRedrives: vi.fn(),
        });
    });

    it('runs bounded batches in sequence and continues after a short positive result', async () => {
        let completeBatch!: (moved: number) => void;

        redriveDeadLetterJobs
            .mockReturnValueOnce(
                new Promise<number>((resolve) => {
                    completeBatch = resolve;
                }),
            )
            .mockResolvedValueOnce(3);

        const draining = handler.execute();

        expect(redriveDeadLetterJobs).toHaveBeenCalledExactlyOnceWith(batchSize);

        completeBatch(batchSize);
        await draining;

        expect(redriveDeadLetterJobs.mock.calls).toStrictEqual([[batchSize], [batchSize], [batchSize]]);
    });

    it('stops after one attempt when no jobs are eligible', async () => {
        await handler.execute();

        expect(redriveDeadLetterJobs).toHaveBeenCalledExactlyOnceWith(batchSize);
    });

    it('propagates a failed batch and stops draining', async () => {
        const error = new Error('Redrive batch failed.');
        redriveDeadLetterJobs.mockResolvedValueOnce(batchSize).mockRejectedValueOnce(error);

        await expect(handler.execute()).rejects.toBe(error);
        expect(redriveDeadLetterJobs.mock.calls).toStrictEqual([[batchSize], [batchSize]]);
    });
});
