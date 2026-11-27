/**
 * @file handler.spec.ts
 * @description Verifies the password and address checks before persisting an email change request.
 */

import type { IIdempotencyPort } from 'src/core/idempotency';
import type { IAuditPort } from 'src/core/observability/audit';
import type { IHashingPort } from 'src/core/security/hashing';
import { InitiateAdminEmailChangeCommand } from 'src/module/admin/application/command/initiate-admin-email-change/command';
import { InitiateAdminEmailChangeCommandHandler } from 'src/module/admin/application/command/initiate-admin-email-change/handler';
import type { IAdminWriterPort } from 'src/module/admin/application/command/port/admin-writer.port';
import type { IIsAdminEmailInUsePort } from 'src/module/admin/application/query/is-admin-email-in-use/port';
import { buildAdminPermanentAvatarKey } from 'src/module/admin/domain/admin-avatar-key.util';
import { Admin } from 'src/module/admin/domain/aggregate/admin.aggregate';
import { DomainFailureAuditAction } from 'src/shared/domain/audit';
import { PrincipalAuditAction } from 'src/shared/domain/principal';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('InitiateAdminEmailChangeCommandHandler', () => {
    /**
     * Self-service request tested through the handler.
     */
    const command = new InitiateAdminEmailChangeCommand(
        { key: 'aae4241d-d290-4ab9-b237-b03a35df1ad5', canonicalValue: 'semantic-request' },
        '019a3b7c-8d42-7e19-9a65-c3f821b6d047',
        'replacement@example.test',
        'current-password',
    );

    let /**
         * Loads the authoritative account aggregate.
         */
        load: Mock<IAdminWriterPort['load']>,
        /**
         * Captures attempted aggregate writes.
         */
        save: Mock<IAdminWriterPort['save']>,
        /**
         * Reports whether another account already holds the address.
         */
        isEmailInUse: Mock<IIsAdminEmailInUsePort['isEmailInUse']>,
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
         * Represents the active account targeted by the request.
         */
        admin: Admin,
        /**
         * Executes the use case with a fresh set of ports.
         */
        handler: InitiateAdminEmailChangeCommandHandler;

    beforeEach(() => {
        admin = Admin.reconstitute({
            ...Admin.create({ id: command.id, email: 'admin@example.test', name: 'Admin' }).toSnapshot(),
            password: 'stored-hash',
            avatarKey: buildAdminPermanentAvatarKey(command.id, 'c116ffde-c006-4b3f-902c-e658d6ad4142'),
            inviteId: null,
            inviteExpiresAt: null,
            inviteRevocationVersion: null,
        });
        load = vi.fn<IAdminWriterPort['load']>().mockResolvedValue(admin);
        save = vi.fn<IAdminWriterPort['save']>().mockResolvedValue(undefined);
        isEmailInUse = vi.fn<IIsAdminEmailInUsePort['isEmailInUse']>().mockResolvedValue({ isInUse: false });
        verifyPassword = vi.fn<IHashingPort['verifyPassword']>().mockResolvedValue(true);
        execute = vi.fn<IIdempotencyPort['execute']>().mockImplementation((_request, work) => work());
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);

        handler = new InitiateAdminEmailChangeCommandHandler(
            {
                execute,
                async executePrepared(request, prepare, work) {
                    const prepared = await prepare();
                    return execute(request, () => work(prepared));
                },
            },
            { load, save },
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
        expect(save).toHaveBeenCalledExactlyOnceWith(admin);
        expect(admin.email).toBe('admin@example.test');
        expect(admin.pendingEmail).toBe(command.newEmail);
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
        expect(admin.pendingEmail).toBeNull();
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
