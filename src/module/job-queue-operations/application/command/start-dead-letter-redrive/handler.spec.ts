/**
 * @file handler.spec.ts
 * @description Verifies exclusive redrive enqueueing, audit correlation, and conflict handling.
 */

import type { IIdempotencyPort } from 'src/core/idempotency';
import type { IJobQueueDeadLetterOperatorPort } from 'src/core/job-queue';
import type { IAuditPort } from 'src/core/observability/audit';
import { StartDeadLetterRedriveCommand } from 'src/module/job-queue-operations/application/command/start-dead-letter-redrive/command';
import { StartDeadLetterRedriveCommandHandler } from 'src/module/job-queue-operations/application/command/start-dead-letter-redrive/handler';
import { JobQueueOperationsAuditAction } from 'src/module/job-queue-operations/shared/job-queue-operations-audit';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('StartDeadLetterRedriveCommandHandler', () => {
    /**
     * Validated identity of the request to start a redrive.
     */
    const idempotencyRequest = {
        key: '00000000-0000-4000-8000-000000000001',
        canonicalValue: '["POST","/api/v1/job-operation/dead-letter/redrive"]',
    } as const;

    let /**
         * Runs the enqueue work or returns a retained result.
         */
        execute: Mock<IIdempotencyPort['execute']>,
        /**
         * Indicates whether the exclusive redrive request was accepted.
         */
        enqueueDeadLetterRedrive: Mock<IJobQueueDeadLetterOperatorPort['enqueueDeadLetterRedrive']>,
        /**
         * Captures evidence that the redrive was requested successfully.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Handler under test with fresh dependencies.
         */
        handler: StartDeadLetterRedriveCommandHandler;

    beforeEach(() => {
        execute = vi.fn<IIdempotencyPort['execute']>().mockImplementation((_, work) => work());
        enqueueDeadLetterRedrive = vi.fn<IJobQueueDeadLetterOperatorPort['enqueueDeadLetterRedrive']>();
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);
        handler = new StartDeadLetterRedriveCommandHandler(
            { execute, executePrepared: vi.fn() },
            {
                enqueueDeadLetterRedrive,
            } satisfies Pick<
                IJobQueueDeadLetterOperatorPort,
                'enqueueDeadLetterRedrive'
            > as unknown as IJobQueueDeadLetterOperatorPort,
            { record },
        );
    });

    it('records the same redrive identifier that the queue accepted', async () => {
        enqueueDeadLetterRedrive.mockResolvedValue(true);

        await handler.execute(new StartDeadLetterRedriveCommand(idempotencyRequest));

        const redriveId = enqueueDeadLetterRedrive.mock.calls[0]?.[0];

        expect(execute).toHaveBeenCalledExactlyOnceWith(idempotencyRequest, expect.any(Function));
        expect(enqueueDeadLetterRedrive).toHaveBeenCalledTimes(1);
        expect(redriveId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
        expect(record).toHaveBeenCalledExactlyOnceWith({
            action: JobQueueOperationsAuditAction.JOB_DEAD_LETTER_REDRIVE_REQUESTED,
            detail: { redriveId },
        });
    });

    it('rejects a redrive already in progress without recording success', async () => {
        enqueueDeadLetterRedrive.mockResolvedValue(false);

        await expect(handler.execute(new StartDeadLetterRedriveCommand(idempotencyRequest))).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_CONFLICT,
        });
        expect(record).not.toHaveBeenCalled();
    });

    it('skips enqueueing and audit when a committed result is replayed', async () => {
        execute.mockResolvedValue({ replayResultId: null });

        await handler.execute(new StartDeadLetterRedriveCommand(idempotencyRequest));

        expect(enqueueDeadLetterRedrive).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates an enqueue failure without recording success', async () => {
        const error = new DependencyUnavailableException();
        enqueueDeadLetterRedrive.mockRejectedValue(error);

        await expect(handler.execute(new StartDeadLetterRedriveCommand(idempotencyRequest))).rejects.toBe(error);
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates an audit failure after the redrive is accepted', async () => {
        enqueueDeadLetterRedrive.mockResolvedValue(true);

        const error = new DependencyUnavailableException();
        record.mockRejectedValue(error);

        await expect(handler.execute(new StartDeadLetterRedriveCommand(idempotencyRequest))).rejects.toBe(error);
    });
});
