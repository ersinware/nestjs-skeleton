/**
 * @file handler.spec.ts
 * @description Activation preserves business refusal kinds and evidence while preventing rejected writes.
 */

import type { IAuditPort } from 'src/core/observability/audit';
import type { IHashingPort } from 'src/core/security/hashing';
import type { ITokenPort } from 'src/core/security/token';
import type { IStoragePort, UploadTokenPayload } from 'src/core/storage';
import { ADMIN_INVITE_TOKEN_TYPE, type InviteTokenPayload } from 'src/module/admin/application/admin-invite-token';
import { AdminUploadTokenType } from 'src/module/admin/application/admin-upload-token';
import { ActivateAdminCommand } from 'src/module/admin/application/command/activate-admin/command';
import { ActivateAdminCommandHandler } from 'src/module/admin/application/command/activate-admin/handler';
import type { IAdminWriterPort } from 'src/module/admin/application/command/port/admin-writer.port';
import { canonicalizeAdminActivationForm } from 'src/module/admin/domain/admin-activation';
import { buildAdminPendingAvatarKey } from 'src/module/admin/domain/admin-avatar-key.util';
import { Admin } from 'src/module/admin/domain/aggregate/admin.aggregate';
import { AdminAuditAction } from 'src/module/admin/shared/admin-audit';
import {
    AccessDeniedException,
    DependencyUnavailableException,
    ExceptionKind,
    ResourceNotFoundException,
    SystemException,
    UnauthenticatedException,
} from 'src/shared/exception';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('ActivateAdminCommandHandler', () => {
    /**
     * Activation inputs paired with the default valid invitation and upload fixtures.
     */
    const command = new ActivateAdminCommand(
        {
            key: 'aae4241d-d290-4ab9-b237-b03a35df1ad5',
            canonicalValue: 'activation-request',
        },
        'invitation',
        'new-password',
        { sizeBytes: 1024, contentType: 'image/png' },
        'upload-proof',
    );

    let /**
         * Loads the authoritative account for the verified invitation.
         */
        load: Mock<IAdminWriterPort['load']>,
        /**
         * Captures the activation mutation passed to the writer.
         */
        save: Mock<IAdminWriterPort['save']>,
        /**
         * Captures refusals and completed activations.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Verifies the invitation and supplies its claims.
         */
        verifyInviteToken: Mock<ITokenPort<typeof ADMIN_INVITE_TOKEN_TYPE>['verify']>,
        /**
         * Verifies the upload proof and supplies its claims.
         */
        verifyUploadToken: Mock<ITokenPort<AdminUploadTokenType.ACTIVATION>['verify']>,
        /**
         * Produces the hash persisted as the activation password.
         */
        hash: Mock<IHashingPort['hashPassword']>,
        /**
         * Checks the proof is bound to the submitted form.
         */
        verifyHmacSha256: Mock<IHashingPort['verifyHmacSha256']>,
        /**
         * Confirms the uploaded object and its metadata.
         */
        headObject: Mock<IStoragePort['headObject']>,
        /**
         * Account pending activation.
         */
        admin: Admin,
        /**
         * Default claims used to exercise an upload verification.
         */
        uploadClaims: UploadTokenPayload<AdminUploadTokenType.ACTIVATION>,
        /**
         * Executes activation with the fresh ports.
         */
        handler: ActivateAdminCommandHandler;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-10-07T08:00:00Z'));

        admin = Admin.create({ id: 'admin-1', email: 'admin@example.test', name: 'Admin' });
        load = vi.fn<IAdminWriterPort['load']>().mockResolvedValue(admin);
        save = vi.fn<IAdminWriterPort['save']>().mockResolvedValue(undefined);
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);
        hash = vi.fn<IHashingPort['hashPassword']>().mockResolvedValue('hashed-password');
        verifyHmacSha256 = vi.fn<IHashingPort['verifyHmacSha256']>().mockReturnValue(true);

        const inviteClaims: InviteTokenPayload = {
            sub: admin.id,
            jti: admin.inviteId!,
            exp: admin.inviteExpiresAt!.getTime() / 1000,
            inviteRevocationVersion: admin.inviteRevocationVersion!,
            type: ADMIN_INVITE_TOKEN_TYPE,
        };
        verifyInviteToken = vi
            .fn<ITokenPort<typeof ADMIN_INVITE_TOKEN_TYPE>['verify']>()
            .mockResolvedValue(inviteClaims);

        uploadClaims = {
            sub: admin.id,
            jti: 'upload-id',
            fileKey: buildAdminPendingAvatarKey(admin.id, admin.inviteId!),
            exp: admin.inviteExpiresAt!.getTime() / 1000,
            formHash: 'form-digest',
            type: AdminUploadTokenType.ACTIVATION,
        };
        verifyUploadToken = vi
            .fn<ITokenPort<AdminUploadTokenType.ACTIVATION>['verify']>()
            .mockResolvedValue(uploadClaims);
        headObject = vi.fn<IStoragePort['headObject']>().mockResolvedValue({
            ...command.avatar,
            etag: 'source-etag',
        });

        handler = new ActivateAdminCommandHandler(
            {
                execute: vi.fn(),
                executePrepared: async (_request, prepare, work) => work(await prepare()),
            },
            { load, save },
            {
                verify: verifyInviteToken as ITokenPort<typeof ADMIN_INVITE_TOKEN_TYPE>['verify'],
                sign: vi.fn(),
            },
            {
                verify: verifyUploadToken as ITokenPort<AdminUploadTokenType.ACTIVATION>['verify'],
                sign: vi.fn(),
            },
            {
                hashPassword: hash,
                verifyPassword: vi.fn(),
                simulatePasswordVerify: vi.fn(),
                hmacSha256: vi.fn(),
                verifyHmacSha256,
            },
            { record },
            {
                headObject,
                initiateUpload: vi.fn(),
                completeMultipart: vi.fn(),
                abortMultipart: vi.fn(),
                copyObject: vi.fn(),
                deleteObject: vi.fn(),
            },
        );
    });

    afterEach(() => vi.useRealTimers());

    it('returns not found without hashing, saving, or auditing a missing account', async () => {
        load.mockResolvedValueOnce(null);

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.RESOURCE_NOT_FOUND });
        expect(record).not.toHaveBeenCalled();
        expect(hash).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });

    it('preserves a banned account refusal and records its evidence', async () => {
        load.mockResolvedValueOnce(Admin.reconstitute({ ...admin.toSnapshot(), isBanned: true }));

        const rejection = handler.execute(command);

        await expect(rejection).rejects.toMatchObject({ kind: ExceptionKind.ACCESS_DENIED });
        expect(record).toHaveBeenCalledExactlyOnceWith(
            { action: AdminAuditAction.ADMIN_ACTIVATION_FAILED, reason: 'ACCOUNT_BANNED', targetId: admin.id },
            { markExceptionAsAudited: await rejection.catch((error: unknown) => error) },
        );
        expect(save).not.toHaveBeenCalled();
    });

    it('preserves an already-active refusal without rewriting the account', async () => {
        load.mockResolvedValueOnce(Admin.reconstitute({ ...admin.toSnapshot(), password: 'existing-hash' }));

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.RESOURCE_CONFLICT });

        expect(record).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });

    it('rethrows the exact aggregate error after audit acceptance', async () => {
        const error = new AccessDeniedException('Banned', {
            audit: { action: AdminAuditAction.ADMIN_ACTIVATION_FAILED, reason: 'ACCOUNT_BANNED' },
        });

        vi.spyOn(admin, 'activate').mockImplementationOnce(() => {
            throw error;
        });

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(record).toHaveBeenCalledExactlyOnceWith(
            { ...error.audit, targetId: admin.id },
            { markExceptionAsAudited: error },
        );
        expect(save).not.toHaveBeenCalled();
    });

    it('propagates audit failure and never saves the rejected mutation', async () => {
        const error = new Error('Audit unavailable');

        load.mockResolvedValueOnce(Admin.reconstitute({ ...admin.toSnapshot(), isBanned: true }));
        record.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(save).not.toHaveBeenCalled();
    });

    it('preserves unmarked system faults without refusal audit', async () => {
        const error = new SystemException('Broken aggregate contract', {
            context: { class: 'Admin', method: 'activate' },
        });

        vi.spyOn(admin, 'activate').mockImplementationOnce(() => {
            throw error;
        });

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(record).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });
    it('rechecks the invitation deadline after password hashing without saving expired activation', async () => {
        hash.mockImplementationOnce(() => {
            // Hashing can outlast the loaded invitation even though JWT verification already passed.
            vi.setSystemTime(new Date(uploadClaims.exp * 1000));

            return Promise.resolve('hashed-password');
        });

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT });
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('rejects a mismatched form before password hashing or persistence', async () => {
        verifyHmacSha256.mockReturnValueOnce(false);

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT });
        expect(verifyHmacSha256).toHaveBeenCalledExactlyOnceWith(
            AdminUploadTokenType.ACTIVATION,
            canonicalizeAdminActivationForm({
                id: admin.id,
                inviteId: admin.inviteId!,
                password: command.password,
                avatar: command.avatar,
            }),
            'form-digest',
        );
        expect(hash).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it.each(['subject', 'key', 'deadline'] as const)(
        'rejects upload proof with a mismatched %s before hashing',
        async (field) => {
            verifyUploadToken.mockResolvedValueOnce({
                ...uploadClaims,
                ...(field === 'subject'
                    ? { sub: 'another-admin' }
                    : field === 'key'
                      ? { fileKey: 'another-key' }
                      : { exp: uploadClaims.exp + 1 }),
            });

            await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT });
            expect(headObject).not.toHaveBeenCalled();
            expect(hash).not.toHaveBeenCalled();
            expect(save).not.toHaveBeenCalled();
            expect(record).not.toHaveBeenCalled();
        },
    );

    it('activates the account after verifying both proofs and the stored upload', async () => {
        await handler.execute(command);

        expect(verifyInviteToken).toHaveBeenCalledExactlyOnceWith(command.token, ADMIN_INVITE_TOKEN_TYPE);
        expect(verifyUploadToken).toHaveBeenCalledExactlyOnceWith(command.uploadToken, AdminUploadTokenType.ACTIVATION);
        expect(headObject).toHaveBeenCalledExactlyOnceWith(uploadClaims.fileKey);
        expect(headObject).toHaveBeenCalledBefore(hash);
        expect(hash).toHaveBeenCalledExactlyOnceWith(command.password);
        expect(admin.password).toBe('hashed-password');
        expect(admin.avatarKey).toBe(uploadClaims.fileKey);
        expect(save).toHaveBeenCalledExactlyOnceWith(admin);
        expect(save).toHaveBeenCalledBefore(record);
        expect(record).toHaveBeenCalledExactlyOnceWith({
            action: AdminAuditAction.ADMIN_ACTIVATED,
            targetId: admin.id,
        });
    });

    it('maps an invitation verification refusal before loading the account', async () => {
        const cause = new UnauthenticatedException();
        verifyInviteToken.mockRejectedValueOnce(cause);

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT, cause });

        expect(load).not.toHaveBeenCalled();
        expect(verifyUploadToken).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });

    it('maps an upload verification refusal before reading or hashing the object', async () => {
        const cause = new UnauthenticatedException();
        verifyUploadToken.mockRejectedValueOnce(cause);

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT, cause });

        expect(headObject).not.toHaveBeenCalled();
        expect(hash).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });

    it('maps a missing uploaded object to an input refusal without hashing or saving', async () => {
        const cause = new ResourceNotFoundException();
        headObject.mockRejectedValueOnce(cause);

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT, cause });

        expect(hash).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });

    it('rejects incorrect upload metadata without hashing or saving', async () => {
        headObject.mockResolvedValueOnce({ ...command.avatar, sizeBytes: 1, etag: 'source-etag' });

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT });

        expect(hash).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });

    it('propagates storage availability failures without applying activation', async () => {
        const error = new DependencyUnavailableException();
        headObject.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);

        expect(hash).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });
});
