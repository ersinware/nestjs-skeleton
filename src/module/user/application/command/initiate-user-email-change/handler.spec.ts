/**
 * @file handler.spec.ts
 * @description Verifies the password and address checks before persisting an email change request.
 */

import type { IIdempotencyPort } from 'src/core/idempotency';
import type { IAuditPort } from 'src/core/observability/audit';
import type { IHashingPort } from 'src/core/security/hashing';
import { InitiateUserEmailChangeCommand } from 'src/module/user/application/command/initiate-user-email-change/command';
import { InitiateUserEmailChangeCommandHandler } from 'src/module/user/application/command/initiate-user-email-change/handler';
import type { IUserWriterPort } from 'src/module/user/application/command/port/user-writer.port';
import type { IIsUserEmailInUsePort } from 'src/module/user/application/query/is-user-email-in-use/port';
import { User } from 'src/module/user/domain/aggregate/user.aggregate';
import { UserJobQueue } from 'src/module/user/domain/job/user-job-queue.enum';
import { buildUserPermanentAvatarKey } from 'src/module/user/domain/user-avatar-key.util';
import { DomainFailureAuditAction } from 'src/shared/domain/audit';
import { PrincipalAuditAction } from 'src/shared/domain/principal';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('InitiateUserEmailChangeCommandHandler', () => {
    /**
     * Self-service request tested through the handler.
     */
    const command = new InitiateUserEmailChangeCommand(
        {
            key: 'aae4241d-d290-4ab9-b237-b03a35df1ad5',
            canonicalValue: 'semantic-request',
        },
        '019a3b7c-8d42-7e19-9a65-c3f821b6d047',
        'replacement@example.test',
        'current-password',
    );

    let /**
         * Represents the active account targeted by the request.
         */
        user: User,
        /**
         * Loads the authoritative account aggregate.
         */
        load: Mock<IUserWriterPort['load']>,
        /**
         * Captures attempted aggregate writes.
         */
        save: Mock<IUserWriterPort['save']>,
        /**
         * Reports whether another account already holds the address.
         */
        isEmailInUse: Mock<IIsUserEmailInUsePort['isEmailInUse']>,
        /**
         * Reports whether an input matches the stored hash.
         */
        verifyPassword: Mock<IHashingPort['verifyPassword']>,
        /**
         * Runs and observes the write phase after preparation.
         */
        execute: Mock<IIdempotencyPort['execute']>,
        /**
         * Captures refusal and success audit evidence.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Executes the use case with a fresh set of ports.
         */
        handler: InitiateUserEmailChangeCommandHandler;

    beforeEach(() => {
        const timestamp = new Date('2026-01-01T00:00:00.000Z');

        user = User.reconstitute({
            id: command.id,
            version: 3,
            deletedAt: null,
            permissions: [],
            sessionVersion: 7,
            revocationVersion: 5,
            email: 'user@example.test',
            name: 'User',
            pendingEmailRequestId: null,
            pendingEmail: null,
            pendingEmailExpiresAt: null,
            pendingEmailRevocationVersion: null,
            isBanned: false,
            createdAt: timestamp,
            updatedAt: timestamp,
            password: 'stored-hash',
            avatarKey: buildUserPermanentAvatarKey(command.id, 'c116ffde-c006-4b3f-902c-e658d6ad4142'),
            activationId: null,
            activationExpiresAt: null,
            activationRevocationVersion: null,
        });
        load = vi.fn<IUserWriterPort['load']>().mockResolvedValue(user);
        save = vi.fn<IUserWriterPort['save']>().mockResolvedValue(undefined);
        isEmailInUse = vi.fn<IIsUserEmailInUsePort['isEmailInUse']>().mockResolvedValue({
            isInUse: false,
        });
        verifyPassword = vi.fn<IHashingPort['verifyPassword']>().mockResolvedValue(true);
        execute = vi.fn<IIdempotencyPort['execute']>().mockImplementation((_, work) => work());
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);

        handler = new InitiateUserEmailChangeCommandHandler(
            {
                execute,
                async executePrepared(request, prepare, work) {
                    const prepared = await prepare();
                    return execute(request, () => work(prepared));
                },
            },
            {
                load,
                loadByEmail: vi.fn<IUserWriterPort['loadByEmail']>(),
                save,
                insert: vi.fn<IUserWriterPort['insert']>(),
            },
            {
                hashPassword: vi.fn(),
                verifyPassword,
                simulatePasswordVerify: vi.fn(),
                hmacSha256: vi.fn(),
                verifyHmacSha256: vi.fn(),
            },
            { isEmailInUse },
            { record },
        );
    });

    it('prepares both proofs before saving and auditing the pending address', async () => {
        await handler.execute(command);

        expect(load).toHaveBeenCalledExactlyOnceWith(command.id);
        expect(verifyPassword).toHaveBeenCalledExactlyOnceWith('stored-hash', command.password);
        expect(isEmailInUse).toHaveBeenCalledExactlyOnceWith(command.newEmail);
        expect(verifyPassword).toHaveBeenCalledBefore(execute);
        expect(isEmailInUse).toHaveBeenCalledBefore(execute);
        expect(save).toHaveBeenCalledExactlyOnceWith(user);
        expect(user.email).toBe('user@example.test');
        expect(user.pendingEmail).toBe(command.newEmail);
        expect(user.pullJobs()).toEqual([
            {
                aggregateId: user.id,
                deliveryId: user.pendingEmailRequestId,
                queueName: UserJobQueue.EMAIL_CONFIRMATION,
                payload: { recipientName: user.name },
            },
        ]);
        expect(save).toHaveBeenCalledBefore(record);
        expect(record).toHaveBeenCalledExactlyOnceWith({ action: PrincipalAuditAction.EMAIL_CHANGE_REQUESTED });
    });

    it('audits an incorrect current password without saving the request', async () => {
        verifyPassword.mockResolvedValueOnce(false);

        const rejection = handler.execute(command);

        await expect(rejection).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT });
        expect(record).toHaveBeenCalledExactlyOnceWith(
            { action: DomainFailureAuditAction.EMAIL_CHANGE_REQUEST_FAILED, reason: 'CURRENT_PASSWORD_MISMATCH' },
            { markExceptionAsAudited: await rejection.catch((error: unknown) => error) },
        );
        expect(save).not.toHaveBeenCalled();
    });

    it('leaves the account unchanged when the address is already in use', async () => {
        isEmailInUse.mockResolvedValueOnce({ isInUse: true });

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.RESOURCE_CONFLICT });
        expect(user.pendingEmail).toBeNull();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('stops before checking either proof for a missing account', async () => {
        load.mockResolvedValueOnce(null);

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.RESOURCE_NOT_FOUND });
        expect(verifyPassword).not.toHaveBeenCalled();
        expect(isEmailInUse).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates an address lookup failure without saving or auditing', async () => {
        const error = new DependencyUnavailableException();
        isEmailInUse.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(execute).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });
});
