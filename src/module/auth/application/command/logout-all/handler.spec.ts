/**
 * @file handler.spec.ts
 * @description Verifies logout-all job routing and audit correlation within the idempotent operation.
 */

import type { IIdempotencyPort } from 'src/core/idempotency';
import type { IJobQueueWriterPort } from 'src/core/job-queue';
import type { IAuditPort } from 'src/core/observability/audit';
import { LogoutAllCommand } from 'src/module/auth/application/command/logout-all/command';
import { LogoutAllCommandHandler } from 'src/module/auth/application/command/logout-all/handler';
import { AuthAuditAction } from 'src/module/auth/shared/auth-audit';
import { AdminSessionRevocationJobQueue } from 'src/shared/domain/admin';
import { PrincipalType } from 'src/shared/domain/principal';
import { UserSessionRevocationJobQueue } from 'src/shared/domain/user';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('LogoutAllCommandHandler', () => {
    let /**
         * Accepts the logout-all job for the principal's owning module.
         */
        enqueue: Mock<IJobQueueWriterPort['enqueue']>,
        /**
         * Runs new work or returns its retained result.
         */
        execute: Mock<IIdempotencyPort['execute']>,
        /**
         * Persists the event that requested account-wide revocation.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Coordinates revocation requests with fresh port mocks.
         */
        handler: LogoutAllCommandHandler;

    /**
     * Builds a logout-all request for the selected principal type.
     *
     * @param principalType The owner of the principal's sessions.
     * @returns A command carrying the fixture request and principal.
     */
    function createCommand(principalType: PrincipalType = PrincipalType.USER): LogoutAllCommand {
        return new LogoutAllCommand(
            {
                key: 'a133bed5-8924-4bce-9d90-4b0251852298',
                canonicalValue: JSON.stringify(['POST', '/auth/logout-all', principalType, 'principal-1']),
            },
            'principal-1',
            principalType,
        );
    }

    beforeEach(() => {
        enqueue = vi.fn<IJobQueueWriterPort['enqueue']>().mockResolvedValue(undefined);
        execute = vi.fn<IIdempotencyPort['execute']>().mockImplementation((_, work) => work());
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);
        handler = new LogoutAllCommandHandler({ enqueue }, { execute, executePrepared: vi.fn() }, { record });
    });

    it.each([
        { principalType: PrincipalType.USER, queueName: UserSessionRevocationJobQueue.LOGOUT_ALL },
        { principalType: PrincipalType.ADMIN, queueName: AdminSessionRevocationJobQueue.LOGOUT_ALL },
    ])('routes $principalType revocation and records the same delivery ID', async ({ principalType, queueName }) => {
        const command = createCommand(principalType);

        await handler.execute(command);

        const deliveryId = enqueue.mock.calls[0]?.[0][0]?.deliveryId;

        expect(execute.mock.calls[0]?.[0]).toEqual(command.idempotencyRequest);
        expect(await execute.mock.results[0]?.value).toEqual({ replayResultId: null });
        expect(deliveryId).toEqual(expect.any(String));
        expect(enqueue).toHaveBeenCalledExactlyOnceWith([{ aggregateId: command.id, queueName, deliveryId }]);
        expect(record).toHaveBeenCalledExactlyOnceWith({
            action: AuthAuditAction.LOGOUT_ALL,
            detail: { deliveryId },
        });
    });

    it('returns retained success without requesting revocation or recording it again', async () => {
        execute.mockResolvedValueOnce({ replayResultId: null });

        await handler.execute(createCommand());

        expect(enqueue).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('passes through a failed enqueue without recording successful revocation submission', async () => {
        const error = new Error('Job enqueue failed.');
        enqueue.mockRejectedValueOnce(error);

        await expect(handler.execute(createCommand())).rejects.toBe(error);
        expect(record).not.toHaveBeenCalled();
    });

    it('passes through failure to record the revocation request', async () => {
        const error = new Error('Audit write failed.');
        record.mockRejectedValueOnce(error);

        await expect(handler.execute(createCommand())).rejects.toBe(error);
    });
});
