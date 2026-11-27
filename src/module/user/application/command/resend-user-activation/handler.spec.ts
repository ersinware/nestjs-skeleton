/**
 * @file handler.spec.ts
 * @description Verifies activation resend, account-state privacy, and persistence outcomes.
 */

import type { IIdempotencyPort } from 'src/core/idempotency';
import type { IAuditPort } from 'src/core/observability/audit';
import type { IUserWriterPort } from 'src/module/user/application/command/port/user-writer.port';
import { ResendUserActivationCommand } from 'src/module/user/application/command/resend-user-activation/command';
import { ResendUserActivationCommandHandler } from 'src/module/user/application/command/resend-user-activation/handler';
import { User } from 'src/module/user/domain/aggregate/user.aggregate';
import { UserJobQueue } from 'src/module/user/domain/job/user-job-queue.enum';
import { buildUserPermanentAvatarKey } from 'src/module/user/domain/user-avatar-key.util';
import { UserAuditAction } from 'src/module/user/shared/user-audit';
import { DependencyUnavailableException, ExceptionKind, ResourceConflictException } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('ResendUserActivationCommandHandler', () => {
    /**
     * Logical public request for another activation delivery.
     */
    const command = new ResendUserActivationCommand(
        {
            key: '0b3579ae-3824-459e-abe6-e6d7cffa093e',
            canonicalValue: '["resend-user-activation","target@example.test"]',
        },
        'target@example.test',
    );

    let /**
         * Fresh pending account loaded for the request.
         */
        user: User,
        /**
         * Controls whether the idempotency boundary executes the mutation.
         */
        execute: Mock<IIdempotencyPort['execute']>,
        /**
         * Looks up the exact address supplied by the caller.
         */
        loadByEmail: Mock<IUserWriterPort['loadByEmail']>,
        /**
         * Captures the account and its newly queued activation delivery.
         */
        save: Mock<IUserWriterPort['save']>,
        /**
         * Captures accepted requests and audited refusals.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Handler with fresh dependencies for each scenario.
         */
        handler: ResendUserActivationCommandHandler;

    beforeEach(() => {
        const timestamp = new Date('2026-01-01T00:00:00.000Z'),
            id = 'target-user';

        user = User.reconstitute({
            id,
            version: 3,
            deletedAt: null,
            permissions: [],
            sessionVersion: 7,
            revocationVersion: 5,
            email: command.email,
            name: 'Target User',
            password: 'stored-hash',
            avatarKey: buildUserPermanentAvatarKey(id, id),
            activationId: 'previous-activation',
            activationExpiresAt: new Date('2026-01-04T00:00:00.000Z'),
            activationRevocationVersion: 5,
            pendingEmailRequestId: null,
            pendingEmail: null,
            pendingEmailExpiresAt: null,
            pendingEmailRevocationVersion: null,
            isBanned: false,
            createdAt: timestamp,
            updatedAt: timestamp,
        });
        execute = vi.fn<IIdempotencyPort['execute']>().mockImplementation((_, work) => work());
        loadByEmail = vi.fn<IUserWriterPort['loadByEmail']>().mockResolvedValue(user);
        save = vi.fn<IUserWriterPort['save']>().mockResolvedValue(undefined);
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);

        handler = new ResendUserActivationCommandHandler(
            {
                execute,
                executePrepared: () => {
                    throw new Error('Unexpected prepared mutation.');
                },
            },
            { load: vi.fn(), loadByEmail, save, insert: vi.fn() },
            { record },
        );
    });

    it('persists the replacement activation delivery and audits its new identity', async () => {
        const previousActivation = user.activationId;

        await expect(handler.execute(command)).resolves.toBeUndefined();
        expect(execute).toHaveBeenCalledExactlyOnceWith(command.idempotencyRequest, expect.any(Function));
        expect(loadByEmail).toHaveBeenCalledExactlyOnceWith(command.email);
        expect(save).toHaveBeenCalledExactlyOnceWith(user);
        expect(user.activationId).not.toBe(previousActivation);
        expect(user.pullJobs()).toEqual([
            { aggregateId: user.id, deliveryId: user.activationId, queueName: UserJobQueue.ACTIVATION },
        ]);
        expect(record).toHaveBeenCalledExactlyOnceWith({
            action: UserAuditAction.USER_ACTIVATION_REQUESTED,
            targetId: user.id,
            detail: { deliveryId: user.activationId },
        });
        expect(save).toHaveBeenCalledBefore(record);
    });

    it('returns normally for an unknown address without saving or auditing', async () => {
        loadByEmail.mockResolvedValueOnce(null);

        await expect(handler.execute(command)).resolves.toBeUndefined();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('returns normally for an already active account without saving or auditing', async () => {
        loadByEmail.mockResolvedValueOnce(
            User.reconstitute({
                ...user.toSnapshot(),
                activationId: null,
                activationExpiresAt: null,
                activationRevocationVersion: null,
            }),
        );

        await expect(handler.execute(command)).resolves.toBeUndefined();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('audits a banned-account refusal and returns the same public result', async () => {
        loadByEmail.mockResolvedValueOnce(
            User.reconstitute({
                ...user.toSnapshot(),
                isBanned: true,
            }),
        );

        await expect(handler.execute(command)).resolves.toBeUndefined();
        expect(record.mock.calls).toMatchObject([
            [
                { action: UserAuditAction.USER_ACTIVATION_RESEND_FAILED, reason: 'ACCOUNT_BANNED', targetId: user.id },
                { markExceptionAsAudited: { kind: ExceptionKind.ACCESS_DENIED } },
            ],
        ]);
        expect(save).not.toHaveBeenCalled();
    });

    it('propagates a failure to persist refusal evidence', async () => {
        loadByEmail.mockResolvedValueOnce(
            User.reconstitute({
                ...user.toSnapshot(),
                isBanned: true,
            }),
        );

        const error = new DependencyUnavailableException();
        record.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(save).not.toHaveBeenCalled();
    });

    it('propagates broken activation state without recording success', async () => {
        loadByEmail.mockResolvedValueOnce(
            User.reconstitute({
                ...user.toSnapshot(),
                activationExpiresAt: null,
            }),
        );

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('does not look up the account when idempotency returns a retained success', async () => {
        execute.mockResolvedValueOnce({
            replayResultId: null,
        });

        await expect(handler.execute(command)).resolves.toBeUndefined();
        expect(loadByEmail).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates lookup failure without saving or auditing', async () => {
        const error = new DependencyUnavailableException();
        loadByEmail.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates a concurrent write conflict without recording success', async () => {
        const error = new ResourceConflictException();
        save.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates failure to record an accepted resend', async () => {
        const error = new DependencyUnavailableException();
        record.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
    });
});
