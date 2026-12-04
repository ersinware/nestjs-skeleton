/**
 * @file handler.spec.ts
 * @description Verifies profile changes and upload refusals at the persistence and audit boundaries.
 */

import type { ITransactionPort } from 'src/core/database';
import type { IAuditPort } from 'src/core/observability/audit';
import type { IHashingPort } from 'src/core/security/hashing';
import type { ITokenPort } from 'src/core/security/token';
import type { IStoragePort } from 'src/core/storage';
import {
    AdminUploadTokenType,
    type AdminProfileAvatarTokenPayload,
} from 'src/module/admin/application/admin-upload-token';
import type { IAdminWriterPort } from 'src/module/admin/application/command/port/admin-writer.port';
import { UpdateAdminCommand } from 'src/module/admin/application/command/update-admin/command';
import { UpdateAdminCommandHandler } from 'src/module/admin/application/command/update-admin/handler';
import { canonicalizeAdminAvatarChangeForm } from 'src/module/admin/domain/admin-avatar-change';
import {
    buildAdminPendingAvatarKey,
    buildAdminPermanentAvatarKey,
} from 'src/module/admin/domain/admin-avatar-key.util';
import { Admin } from 'src/module/admin/domain/aggregate/admin.aggregate';
import { AdminJobQueue } from 'src/module/admin/domain/job/admin-job-queue.enum';
import { AdminAuditAction } from 'src/module/admin/shared/admin-audit';
import { AuditReason } from 'src/shared/domain/audit';
import {
    DependencyUnavailableException,
    ExceptionKind,
    ResourceNotFoundException,
    UnauthenticatedException,
} from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('UpdateAdminCommandHandler', () => {
    /**
     * Narrows the generic verifier to the profile upload claims accepted by this workflow.
     */
    type VerifyUploadProof = (
        ...args: Parameters<ITokenPort<AdminUploadTokenType.PROFILE_AVATAR>['verify']>
    ) => Promise<AdminProfileAvatarTokenPayload>;

    const /**
         * Authenticated account and signed avatar descriptor under test.
         */
        uploadCommand = new UpdateAdminCommand(
            '019a3b7c-8d42-7e19-9a65-c3f821b6d047',
            undefined,
            { sizeBytes: 4, contentType: 'image/png' },
            'upload-proof',
        ),
        /**
         * Version of the previously attached avatar, retained for scheduled cleanup.
         */
        previousAvatarId = 'c116ffde-c006-4b3f-902c-e658d6ad4142',
        /**
         * Expected claims returned by the upload proof verifier.
         */
        proof: AdminProfileAvatarTokenPayload = {
            sub: uploadCommand.id,
            jti: 'b603fdc2-5c63-4912-b40e-f0bf3b96f156',
            fileKey: buildAdminPendingAvatarKey(uploadCommand.id, 'b603fdc2-5c63-4912-b40e-f0bf3b96f156'),
            revocationVersion: 0,
            formHash: 'form-digest',
            type: AdminUploadTokenType.PROFILE_AVATAR,
            exp: 1_800_000_000,
        };

    let /**
         * Target profile already holding an avatar.
         */
        admin: Admin,
        /**
         * Loads authoritative account state.
         */
        load: Mock<IAdminWriterPort['load']>,
        /**
         * Captures persisted profile changes.
         */
        save: Mock<IAdminWriterPort['save']>,
        /**
         * Captures successes and refusals for the audit trail.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Runs the write callback after validation.
         */
        start: Mock<ITransactionPort['start']>,
        /**
         * Checks the upload proof and returns its verified claims.
         */
        verify: Mock<VerifyUploadProof>,
        /**
         * Checks the verified upload proof is bound to the submitted form.
         */
        verifyHmacSha256: Mock<IHashingPort['verifyHmacSha256']>,
        /**
         * Reads actual metadata for the submitted upload.
         */
        headObject: Mock<IStoragePort['headObject']>,
        /**
         * Executes the use case with a fresh account and ports.
         */
        handler: UpdateAdminCommandHandler;

    beforeEach(() => {
        admin = Admin.reconstitute({
            ...Admin.create({ id: uploadCommand.id, email: 'admin@example.test', name: 'Admin' }).toSnapshot(),
            password: 'stored-hash',
            avatarKey: buildAdminPermanentAvatarKey(uploadCommand.id, previousAvatarId),
            inviteId: null,
            inviteExpiresAt: null,
            inviteRevocationVersion: null,
        });
        load = vi.fn<IAdminWriterPort['load']>().mockResolvedValue(admin);
        save = vi.fn<IAdminWriterPort['save']>().mockResolvedValue(undefined);
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);
        start = vi.fn<ITransactionPort['start']>().mockImplementation((work) => work());
        verify = vi.fn<VerifyUploadProof>().mockResolvedValue(proof);
        verifyHmacSha256 = vi.fn<IHashingPort['verifyHmacSha256']>().mockReturnValue(true);
        headObject = vi.fn<IStoragePort['headObject']>().mockResolvedValue({
            sizeBytes: 4,
            contentType: 'image/png',
            etag: 'source-etag',
        });

        handler = new UpdateAdminCommandHandler(
            { start: start as ITransactionPort['start'], join: vi.fn() },
            { load, save },
            { record },
            { verify: verify as ITokenPort<AdminUploadTokenType.PROFILE_AVATAR>['verify'], sign: vi.fn() },
            {
                headObject,
                initiateUpload: vi.fn(),
                completeMultipart: vi.fn(),
                abortMultipart: vi.fn(),
                copyObject: vi.fn(),
                deleteObject: vi.fn(),
            },
            {
                verifyHmacSha256,
                hmacSha256: vi.fn(),
                hashPassword: vi.fn(),
                verifyPassword: vi.fn(),
                simulatePasswordVerify: vi.fn(),
            },
        );
    });

    it.each([
        { label: 'empty input', command: new UpdateAdminCommand(uploadCommand.id) },
        {
            label: 'avatar without a proof',
            command: new UpdateAdminCommand(uploadCommand.id, undefined, uploadCommand.avatar),
        },
        {
            label: 'proof without an avatar',
            command: new UpdateAdminCommand(uploadCommand.id, undefined, undefined, uploadCommand.uploadToken),
        },
    ])('rejects $label before loading the profile', async ({ command }) => {
        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT });

        expect(load).not.toHaveBeenCalled();
        expect(verify).not.toHaveBeenCalled();
        expect(start).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('reports a missing profile before verifying the proof or reading storage', async () => {
        load.mockResolvedValueOnce(null);

        await expect(handler.execute(uploadCommand)).rejects.toMatchObject({ kind: ExceptionKind.RESOURCE_NOT_FOUND });
        expect(verify).not.toHaveBeenCalled();
        expect(headObject).not.toHaveBeenCalled();
        expect(start).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates account load failure before verifying the proof', async () => {
        const error = new DependencyUnavailableException();
        load.mockRejectedValueOnce(error);

        await expect(handler.execute(uploadCommand)).rejects.toBe(error);
        expect(verify).not.toHaveBeenCalled();
        expect(start).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('saves and audits a changed name without checking an upload or scheduling avatar delivery', async () => {
        const previousKey = admin.avatarKey;

        await handler.execute(new UpdateAdminCommand(admin.id, 'Changed'));

        expect(verify).not.toHaveBeenCalled();
        expect(headObject).not.toHaveBeenCalled();
        expect(admin.name).toBe('Changed');
        expect(admin.avatarKey).toBe(previousKey);
        expect(admin.pullJobs()).toEqual([]);
        expect(start).toHaveBeenCalledBefore(save);
        expect(save).toHaveBeenCalledExactlyOnceWith(admin);
        expect(save).toHaveBeenCalledBefore(record);
        expect(record).toHaveBeenCalledExactlyOnceWith({ action: AdminAuditAction.ADMIN_UPDATED });
    });

    it('skips persistence and audit for an unchanged name', async () => {
        await handler.execute(new UpdateAdminCommand(admin.id, admin.name));

        expect(start).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it.each([
        { name: undefined, expectedName: 'Admin' },
        { name: 'Changed', expectedName: 'Changed' },
    ])('attaches the verified avatar and preserves the intended name $expectedName', async ({ name, expectedName }) => {
        const command = new UpdateAdminCommand(admin.id, name, uploadCommand.avatar, uploadCommand.uploadToken),
            before = admin.toSnapshot();

        await handler.execute(command);

        expect(verify).toHaveBeenCalledExactlyOnceWith(command.uploadToken, AdminUploadTokenType.PROFILE_AVATAR);
        expect(verifyHmacSha256).toHaveBeenCalledExactlyOnceWith(
            AdminUploadTokenType.PROFILE_AVATAR,
            canonicalizeAdminAvatarChangeForm({
                id: admin.id,
                avatarId: proof.jti,
                ...(name !== undefined && { name }),
                avatar: command.avatar!,
            }),
            proof.formHash,
        );
        expect(headObject).toHaveBeenCalledExactlyOnceWith(proof.fileKey);
        expect(headObject).toHaveBeenCalledBefore(start);
        expect(admin.name).toBe(expectedName);
        expect(admin.avatarKey).toBe(proof.fileKey);
        expect(admin.sessionVersion).toBe(before.sessionVersion);
        expect(admin.revocationVersion).toBe(before.revocationVersion);
        expect(admin.pullJobs()).toEqual([
            {
                deliveryId: proof.jti,
                aggregateId: admin.id,
                queueName: AdminJobQueue.AVATAR_REPLACE,
                payload: { previousAvatarId },
            },
        ]);
        expect(save).toHaveBeenCalledExactlyOnceWith(admin);
        expect(record).toHaveBeenCalledExactlyOnceWith({ action: AdminAuditAction.ADMIN_UPDATED });
    });

    it('maps an invalid upload proof before reading storage or entering the write transaction', async () => {
        const error = new UnauthenticatedException();
        verify.mockRejectedValueOnce(error);

        await expect(handler.execute(uploadCommand)).rejects.toMatchObject({
            kind: ExceptionKind.INVALID_INPUT,
            cause: error,
        });
        expect(headObject).not.toHaveBeenCalled();
        expect(start).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('preserves verifier failure before reading storage or entering the write transaction', async () => {
        const error = new Error('Verification failed.');
        verify.mockRejectedValueOnce(error);

        await expect(handler.execute(uploadCommand)).rejects.toBe(error);
        expect(headObject).not.toHaveBeenCalled();
        expect(start).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('records refusal evidence for an upload proof belonging to another profile', async () => {
        verify.mockResolvedValueOnce({ ...proof, sub: 'another-profile' });

        const rejection = handler.execute(uploadCommand);

        await expect(rejection).rejects.toMatchObject({ kind: ExceptionKind.ACCESS_DENIED });
        expect(record).toHaveBeenCalledExactlyOnceWith(
            {
                action: AdminAuditAction.ADMIN_UPDATE_FAILED,
                reason: AuditReason.PRINCIPAL_MISMATCH,
                targetId: 'another-profile',
            },
            { markExceptionAsAudited: await rejection.catch((error: unknown) => error) },
        );
        expect(verifyHmacSha256).not.toHaveBeenCalled();
        expect(headObject).not.toHaveBeenCalled();
        expect(start).not.toHaveBeenCalled();
    });

    it('refuses a proof that does not bind to the submitted form', async () => {
        verifyHmacSha256.mockReturnValueOnce(false);

        await expect(handler.execute(uploadCommand)).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT });
        expect(headObject).not.toHaveBeenCalled();
        expect(start).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it.each([
        { label: 'revoked', claims: { revocationVersion: 1 }, kind: ExceptionKind.INVALID_INPUT },
        { label: 'unexpected key', claims: { fileKey: 'unrelated-key' }, kind: ExceptionKind.SYSTEM },
    ])('rejects a $label upload before reading storage', async ({ claims, kind }) => {
        verify.mockResolvedValueOnce({ ...proof, ...claims });

        await expect(handler.execute(uploadCommand)).rejects.toMatchObject({ kind });
        expect(verifyHmacSha256).not.toHaveBeenCalled();
        expect(headObject).not.toHaveBeenCalled();
        expect(start).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('rejects a proof for the currently attached avatar without reading storage or saving', async () => {
        load.mockResolvedValueOnce(Admin.reconstitute({ ...admin.toSnapshot(), avatarKey: proof.fileKey }));

        await expect(handler.execute(uploadCommand)).rejects.toMatchObject({ kind: ExceptionKind.RESOURCE_CONFLICT });
        expect(headObject).not.toHaveBeenCalled();
        expect(start).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('reports a missing uploaded object as invalid input without saving', async () => {
        const error = new ResourceNotFoundException();
        headObject.mockRejectedValueOnce(error);

        await expect(handler.execute(uploadCommand)).rejects.toMatchObject({
            kind: ExceptionKind.INVALID_INPUT,
            cause: error,
        });
        expect(start).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('preserves storage unavailability without changing the profile', async () => {
        const error = new DependencyUnavailableException();
        headObject.mockRejectedValueOnce(error);

        await expect(handler.execute(uploadCommand)).rejects.toBe(error);
        expect(start).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates persistence failure without recording a successful change', async () => {
        const error = new DependencyUnavailableException();
        save.mockRejectedValueOnce(error);

        await expect(handler.execute(new UpdateAdminCommand(admin.id, 'Changed'))).rejects.toBe(error);
        expect(record).not.toHaveBeenCalled();
    });

    it('rejects metadata that differs from the signed descriptor before saving', async () => {
        headObject.mockResolvedValueOnce({ sizeBytes: 5, contentType: 'image/png', etag: 'source-etag' });

        await expect(handler.execute(uploadCommand)).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT });
        expect(start).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('records a banned profile refusal without inspecting storage or saving', async () => {
        load.mockResolvedValueOnce(Admin.reconstitute({ ...admin.toSnapshot(), isBanned: true }));

        const rejection = handler.execute(uploadCommand);

        await expect(rejection).rejects.toMatchObject({ kind: ExceptionKind.ACCESS_DENIED });
        expect(record).toHaveBeenCalledExactlyOnceWith(
            { action: AdminAuditAction.ADMIN_UPDATE_FAILED, reason: 'ACCOUNT_BANNED' },
            { markExceptionAsAudited: await rejection.catch((error: unknown) => error) },
        );
        expect(headObject).not.toHaveBeenCalled();
        expect(start).not.toHaveBeenCalled();
    });

    it('propagates refusal audit failure without reading storage or writing the profile', async () => {
        load.mockResolvedValueOnce(Admin.reconstitute({ ...admin.toSnapshot(), isBanned: true }));

        const error = new DependencyUnavailableException();
        record.mockRejectedValueOnce(error);

        await expect(handler.execute(uploadCommand)).rejects.toBe(error);
        expect(headObject).not.toHaveBeenCalled();
        expect(start).not.toHaveBeenCalled();
    });

    it.each([
        { label: 'missing password', state: { password: null } },
        { label: 'missing avatar', state: { avatarKey: null } },
    ])('blocks an invalid account state with $label before inspecting storage', async ({ state }) => {
        load.mockResolvedValueOnce(Admin.reconstitute({ ...admin.toSnapshot(), ...state }));

        await expect(handler.execute(uploadCommand)).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });
        expect(headObject).not.toHaveBeenCalled();
        expect(start).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });
});
