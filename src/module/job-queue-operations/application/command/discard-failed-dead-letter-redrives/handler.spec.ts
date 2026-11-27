/**
 * @file handler.spec.ts
 * @description Verifies failed redrive discard outcomes, audit recording, and failure handling.
 */

import type { IIdempotencyPort } from 'src/core/idempotency';
import { RedriveDiscardOutcome, type IJobQueueDeadLetterOperatorPort } from 'src/core/job-queue';
import type { IAuditPort } from 'src/core/observability/audit';
import { DiscardFailedDeadLetterRedrivesCommand } from 'src/module/job-queue-operations/application/command/discard-failed-dead-letter-redrives/command';
import { DiscardFailedDeadLetterRedrivesCommandHandler } from 'src/module/job-queue-operations/application/command/discard-failed-dead-letter-redrives/handler';
import { JobQueueOperationsAuditAction } from 'src/module/job-queue-operations/shared/job-queue-operations-audit';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('DiscardFailedDeadLetterRedrivesCommandHandler', () => {
    const /**
         * Validated identity of the discard request supplied to the idempotency boundary.
         */
        idempotencyRequest = {
            key: '00000000-0000-4000-8000-000000000001',
            canonicalValue: '["POST","/api/v1/job-operation/dead-letter/redrive/discard"]',
        } as const,
        /**
         * Exact retained operations requested by the operator.
         */
        ids = ['00000000-0000-4000-8000-000000000010', '00000000-0000-4000-8000-000000000011'] as const;

    let /**
         * Runs the discard work or returns a retained result.
         */
        execute: Mock<IIdempotencyPort['execute']>,
        /**
         * Supplies the result of discarding the requested failed redrives.
         */
        discardFailedDeadLetterRedrives: Mock<IJobQueueDeadLetterOperatorPort['discardFailedDeadLetterRedrives']>,
        /**
         * Captures audit evidence for successful discard.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Handler under test with fresh dependencies.
         */
        handler: DiscardFailedDeadLetterRedrivesCommandHandler;

    beforeEach(() => {
        execute = vi.fn<IIdempotencyPort['execute']>().mockImplementation((_, work) => work());
        discardFailedDeadLetterRedrives = vi.fn<IJobQueueDeadLetterOperatorPort['discardFailedDeadLetterRedrives']>();
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);
        handler = new DiscardFailedDeadLetterRedrivesCommandHandler(
            { execute, executePrepared: vi.fn() },
            {
                discardFailedDeadLetterRedrives,
            } satisfies Pick<
                IJobQueueDeadLetterOperatorPort,
                'discardFailedDeadLetterRedrives'
            > as unknown as IJobQueueDeadLetterOperatorPort,
            { record },
        );
    });

    it('records an audit entry when every requested failed redrive is discarded', async () => {
        discardFailedDeadLetterRedrives.mockResolvedValue(RedriveDiscardOutcome.DISCARDED);

        await handler.execute(new DiscardFailedDeadLetterRedrivesCommand(idempotencyRequest, ids));

        expect(execute).toHaveBeenCalledExactlyOnceWith(idempotencyRequest, expect.any(Function));
        expect(discardFailedDeadLetterRedrives).toHaveBeenCalledExactlyOnceWith(ids);
        expect(record).toHaveBeenCalledExactlyOnceWith({
            action: JobQueueOperationsAuditAction.JOB_DEAD_LETTER_REDRIVE_DISCARDED,
            detail: { ids },
        });
    });

    it.each([
        { outcome: RedriveDiscardOutcome.NOT_FOUND, kind: ExceptionKind.RESOURCE_NOT_FOUND },
        { outcome: RedriveDiscardOutcome.NOT_FAILED, kind: ExceptionKind.RESOURCE_CONFLICT },
        { outcome: 'UNEXPECTED' as RedriveDiscardOutcome, kind: ExceptionKind.SYSTEM },
    ])('rejects $outcome with $kind without recording success', async ({ outcome, kind }) => {
        discardFailedDeadLetterRedrives.mockResolvedValue(outcome);

        await expect(
            handler.execute(new DiscardFailedDeadLetterRedrivesCommand(idempotencyRequest, ids)),
        ).rejects.toMatchObject({ kind });
        expect(record).not.toHaveBeenCalled();
    });

    it('skips the discard and audit when a committed result is replayed', async () => {
        execute.mockResolvedValue({ replayResultId: null });

        await handler.execute(new DiscardFailedDeadLetterRedrivesCommand(idempotencyRequest, ids));

        expect(discardFailedDeadLetterRedrives).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates a discard failure without recording success', async () => {
        const error = new DependencyUnavailableException();
        discardFailedDeadLetterRedrives.mockRejectedValue(error);

        await expect(handler.execute(new DiscardFailedDeadLetterRedrivesCommand(idempotencyRequest, ids))).rejects.toBe(
            error,
        );
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates an audit failure after a complete discard', async () => {
        discardFailedDeadLetterRedrives.mockResolvedValue(RedriveDiscardOutcome.DISCARDED);

        const error = new DependencyUnavailableException();
        record.mockRejectedValue(error);

        await expect(handler.execute(new DiscardFailedDeadLetterRedrivesCommand(idempotencyRequest, ids))).rejects.toBe(
            error,
        );
    });
});
