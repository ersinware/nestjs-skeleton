/**
 * @file handler.spec.ts
 * @description Verifies password proof preparation and the persistence and audit boundary.
 */

import type { IIdempotencyPort } from 'src/core/idempotency';
import type { IAuditPort } from 'src/core/observability/audit';
import type { IHashingPort } from 'src/core/security/hashing';
import { ChangeAdminPasswordCommand } from 'src/module/admin/application/command/change-admin-password/command';
import { ChangeAdminPasswordCommandHandler } from 'src/module/admin/application/command/change-admin-password/handler';
import type { IAdminWriterPort } from 'src/module/admin/application/command/port/admin-writer.port';
import { buildAdminPermanentAvatarKey } from 'src/module/admin/domain/admin-avatar-key.util';
import { Admin } from 'src/module/admin/domain/aggregate/admin.aggregate';
import { DomainFailureAuditAction } from 'src/shared/domain/audit';
import { PrincipalAuditAction } from 'src/shared/domain/principal';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('ChangeAdminPasswordCommandHandler', () => {
    /**
     * Self-service request tested through the handler.
     */
    const command = new ChangeAdminPasswordCommand(
        { key: 'aae4241d-d290-4ab9-b237-b03a35df1ad5', canonicalValue: 'semantic-request' },
        '019a3b7c-8d42-7e19-9a65-c3f821b6d047',
        'current-password',
        'replacement-password',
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
         * Produces the replacement password hash.
         */
        hashPassword: Mock<IHashingPort['hashPassword']>,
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
        handler: ChangeAdminPasswordCommandHandler;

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
        hashPassword = vi.fn<IHashingPort['hashPassword']>().mockResolvedValue('replacement-hash');
        verifyPassword = vi
            .fn<IHashingPort['verifyPassword']>()
            .mockImplementation((_hash, input) => Promise.resolve(input === command.currentPassword));
        execute = vi.fn<IIdempotencyPort['execute']>().mockImplementation((_request, work) => work());
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);

        handler = new ChangeAdminPasswordCommandHandler(
            {
                execute,
                async executePrepared(request, prepare, work) {
                    const prepared = await prepare();
                    return execute(request, () => work(prepared));
                },
            },
            { load, save },
            {
                hashPassword,
                verifyPassword,
                simulatePasswordVerify: vi.fn(),
                hmacSha256: vi.fn(),
                verifyHmacSha256: vi.fn(),
            },
            { record },
        );
    });

    it('verifies both inputs against the loaded hash before saving and auditing the changed password', async () => {
        await handler.execute(command);

        expect(load).toHaveBeenCalledExactlyOnceWith(command.id);
        expect(hashPassword).toHaveBeenCalledExactlyOnceWith(command.newPassword);
        expect(verifyPassword).toHaveBeenNthCalledWith(1, 'stored-hash', command.currentPassword);
        expect(verifyPassword).toHaveBeenNthCalledWith(2, 'stored-hash', command.newPassword);
        expect(execute).toHaveBeenCalledBefore(save);
        expect(save).toHaveBeenCalledExactlyOnceWith(admin);
        expect(admin.password).toBe('replacement-hash');
        expect(save).toHaveBeenCalledBefore(record);
        expect(record).toHaveBeenCalledExactlyOnceWith({ action: PrincipalAuditAction.PASSWORD_CHANGED });
    });

    it('audits an incorrect current password without saving', async () => {
        verifyPassword.mockResolvedValue(false);

        const rejection = handler.execute(command);

        await expect(rejection).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT });
        expect(record).toHaveBeenCalledExactlyOnceWith(
            { action: DomainFailureAuditAction.PASSWORD_CHANGE_FAILED, reason: 'CURRENT_PASSWORD_MISMATCH' },
            { markExceptionAsAudited: await rejection.catch((error: unknown) => error) },
        );
        expect(save).not.toHaveBeenCalled();
    });

    it('refuses the existing password as a replacement without persistence or success evidence', async () => {
        verifyPassword.mockResolvedValue(true);

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT });

        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('stops before hashing or mutation when the account is missing', async () => {
        load.mockResolvedValueOnce(null);

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.RESOURCE_NOT_FOUND });

        expect(hashPassword).not.toHaveBeenCalled();
        expect(verifyPassword).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('does not emit success evidence when persistence fails', async () => {
        const error = new DependencyUnavailableException();
        save.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);

        expect(record).not.toHaveBeenCalled();
    });
});
