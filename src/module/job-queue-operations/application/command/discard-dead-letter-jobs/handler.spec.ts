/**
 * @file handler.spec.ts
 * @description Verifies exact-ID dead-letter job discard, audit recording, and partial/missing rejection.
 */

import type { IIdempotencyPort } from 'src/core/idempotency';
import type { IJobQueueDeadLetterOperatorPort } from 'src/core/job-queue';
import type { IAuditPort } from 'src/core/observability/audit';
import { DiscardDeadLetterJobsCommand } from 'src/module/job-queue-operations/application/command/discard-dead-letter-jobs/command';
import { DiscardDeadLetterJobsCommandHandler } from 'src/module/job-queue-operations/application/command/discard-dead-letter-jobs/handler';
import { JobQueueOperationsAuditAction } from 'src/module/job-queue-operations/shared/job-queue-operations-audit';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('DiscardDeadLetterJobsCommandHandler', () => {
    const /**
         * Validated identity of the discard request supplied to the idempotency boundary.
         */
        idempotencyRequest = {
            key: '00000000-0000-4000-8000-000000000001',
            canonicalValue: '["POST","/api/v1/job-operation/dead-letter/job/discard"]',
        } as const,
        /**
         * Exact pair of dead-letter jobs requested by the operator.
         */
        ids = ['00000000-0000-4000-8000-000000000010', '00000000-0000-4000-8000-000000000011'] as const;

    let /**
         * Runs the discard work or returns a retained result.
         */
        execute: Mock<IIdempotencyPort['execute']>,
        /**
         * Supplies the number of dead-letter jobs deleted by the operator port.
         */
        discardDeadLetterJobs: Mock<IJobQueueDeadLetterOperatorPort['discardDeadLetterJobs']>,
        /**
         * Captures audit evidence for successful discard.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Handler under test with fresh dependencies.
         */
        handler: DiscardDeadLetterJobsCommandHandler;

    beforeEach(() => {
        execute = vi.fn<IIdempotencyPort['execute']>().mockImplementation((_, work) => work());
        discardDeadLetterJobs = vi.fn<IJobQueueDeadLetterOperatorPort['discardDeadLetterJobs']>();
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);
        handler = new DiscardDeadLetterJobsCommandHandler(
            { execute, executePrepared: vi.fn() },
            {
                discardDeadLetterJobs,
            } satisfies Pick<
                IJobQueueDeadLetterOperatorPort,
                'discardDeadLetterJobs'
            > as unknown as IJobQueueDeadLetterOperatorPort,
            { record },
        );
    });

    it('records an audit entry when every requested dead-letter job is discarded', async () => {
        discardDeadLetterJobs.mockResolvedValue(ids.length);

        await handler.execute(new DiscardDeadLetterJobsCommand(idempotencyRequest, ids));

        expect(execute).toHaveBeenCalledExactlyOnceWith(idempotencyRequest, expect.any(Function));
        expect(discardDeadLetterJobs).toHaveBeenCalledExactlyOnceWith(ids);
        expect(record).toHaveBeenCalledExactlyOnceWith({
            action: JobQueueOperationsAuditAction.JOB_DEAD_LETTER_DISCARDED,
            detail: { ids, count: '2' },
        });
    });

    it('rejects a partial discard without recording success', async () => {
        discardDeadLetterJobs.mockResolvedValue(1);

        await expect(handler.execute(new DiscardDeadLetterJobsCommand(idempotencyRequest, ids))).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_NOT_FOUND,
        });
        expect(record).not.toHaveBeenCalled();
    });

    it('skips the discard and audit when a committed result is replayed', async () => {
        execute.mockResolvedValue({ replayResultId: null });

        await handler.execute(new DiscardDeadLetterJobsCommand(idempotencyRequest, ids));

        expect(discardDeadLetterJobs).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates a discard failure without recording success', async () => {
        const error = new DependencyUnavailableException();
        discardDeadLetterJobs.mockRejectedValue(error);

        await expect(handler.execute(new DiscardDeadLetterJobsCommand(idempotencyRequest, ids))).rejects.toBe(error);
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates an audit failure after a complete discard', async () => {
        discardDeadLetterJobs.mockResolvedValue(ids.length);

        const error = new DependencyUnavailableException();
        record.mockRejectedValue(error);

        await expect(handler.execute(new DiscardDeadLetterJobsCommand(idempotencyRequest, ids))).rejects.toBe(error);
    });
});
