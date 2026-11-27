/**
 * @file handler.spec.ts
 * @description Verifies state-bound avatar upload authorization and refusals before issuance.
 */

import assert from 'node:assert/strict';
import type { IAuditPort } from 'src/core/observability/audit';
import type { IHashingPort } from 'src/core/security/hashing';
import type { ITokenPort } from 'src/core/security/token';
import type { IStoragePort, StorageSignedRequest } from 'src/core/storage';
import { AdminUploadTokenType } from 'src/module/admin/application/admin-upload-token';
import { InitiateAdminAvatarChangeCommand } from 'src/module/admin/application/command/initiate-admin-avatar-change/command';
import { InitiateAdminAvatarChangeCommandHandler } from 'src/module/admin/application/command/initiate-admin-avatar-change/handler';
import type { IAdminWriterPort } from 'src/module/admin/application/command/port/admin-writer.port';
import { canonicalizeAdminAvatarChangeForm } from 'src/module/admin/domain/admin-avatar-change';
import {
    buildAdminPendingAvatarKey,
    buildAdminPermanentAvatarKey,
} from 'src/module/admin/domain/admin-avatar-key.util';
import { Admin } from 'src/module/admin/domain/aggregate/admin.aggregate';
import { AdminAuditAction } from 'src/module/admin/shared/admin-audit';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('InitiateAdminAvatarChangeCommandHandler', () => {
    const /**
         * Profile avatar request scoped to the authenticated caller.
         */
        command = new InitiateAdminAvatarChangeCommand(
            '019a3b7c-8d42-7e19-9a65-c3f821b6d047',
            { sizeBytes: 4, contentType: 'image/png' },
            'New Admin',
        ),
        /**
         * Signed request returned by the storage port.
         */
        request: StorageSignedRequest = {
            url: 'https://storage.example.test/upload',
            headers: { 'content-type': 'image/png' },
            expiresAt: new Date('2026-10-07T08:05:00Z'),
        };

    let /**
         * Account loaded to decide whether issuance can proceed.
         */
        admin: Admin,
        /**
         * Loads authoritative account state.
         */
        load: Mock<IAdminWriterPort['load']>,
        /**
         * Detects forbidden writes during issuance.
         */
        save: Mock<IAdminWriterPort['save']>,
        /**
         * Captures the request made to storage.
         */
        initiateUpload: Mock<IStoragePort['initiateUpload']>,
        /**
         * Produces an opaque digest for the form binding.
         */
        hmacSha256: Mock<IHashingPort['hmacSha256']>,
        /**
         * Captures uploaded form proof claims.
         */
        signUpload: Mock<ITokenPort<AdminUploadTokenType.PROFILE_AVATAR>['sign']>,
        /**
         * Captures refusal audit records.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Executes the use case with fresh ports.
         */
        handler: InitiateAdminAvatarChangeCommandHandler;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-10-07T08:00:00Z'));

        admin = Admin.reconstitute({
            ...Admin.create({ id: command.id, email: 'admin@example.test', name: 'Admin' }).toSnapshot(),
            password: 'stored-hash',
            avatarKey: buildAdminPermanentAvatarKey(command.id, 'c116ffde-c006-4b3f-902c-e658d6ad4142'),
            revocationVersion: 5,
            sessionVersion: 5,
            inviteId: null,
            inviteExpiresAt: null,
            inviteRevocationVersion: null,
        });
        load = vi.fn<IAdminWriterPort['load']>().mockResolvedValue(admin);
        save = vi.fn<IAdminWriterPort['save']>();
        initiateUpload = vi.fn<IStoragePort['initiateUpload']>().mockResolvedValue({ mode: 'single', request });
        hmacSha256 = vi.fn<IHashingPort['hmacSha256']>().mockReturnValue('form-digest');
        signUpload = vi.fn<ITokenPort<AdminUploadTokenType.PROFILE_AVATAR>['sign']>().mockResolvedValue('upload-proof');
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);

        handler = new InitiateAdminAvatarChangeCommandHandler(
            { load, save },
            { sign: signUpload, verify: vi.fn() },
            {
                initiateUpload,
                headObject: vi.fn(),
                completeMultipart: vi.fn(),
                abortMultipart: vi.fn(),
                copyObject: vi.fn(),
                deleteObject: vi.fn(),
            },
            {
                hmacSha256,
                hashPassword: vi.fn(),
                verifyPassword: vi.fn(),
                simulatePasswordVerify: vi.fn(),
                verifyHmacSha256: vi.fn(),
            },
            { record },
        );
    });

    afterEach(() => vi.useRealTimers());

    it.each([{ name: undefined }, { name: 'New Admin' }])(
        'signs the profile form with name $name without changing the account',
        async ({ name }) => {
            const before = admin.toSnapshot(),
                result = await handler.execute(new InitiateAdminAvatarChangeCommand(command.id, command.avatar, name)),
                [, claims] = signUpload.mock.calls[0] ?? [],
                avatarId = claims && 'jti' in claims ? claims.jti : undefined;

            assert.ok(typeof avatarId === 'string');

            const pendingKey = buildAdminPendingAvatarKey(admin.id, avatarId);

            expect(result).toEqual({ mode: 'single', request, uploadToken: 'upload-proof' });
            expect(initiateUpload).toHaveBeenCalledExactlyOnceWith({
                key: pendingKey,
                ...command.avatar,
                cache: { visibility: 'no-store' },
                deadline: new Date(Date.now() + 300_000),
            });
            expect(hmacSha256).toHaveBeenCalledExactlyOnceWith(
                AdminUploadTokenType.PROFILE_AVATAR,
                canonicalizeAdminAvatarChangeForm({
                    id: admin.id,
                    avatarId,
                    ...(name !== undefined && { name }),
                    avatar: command.avatar,
                }),
            );
            expect(signUpload).toHaveBeenCalledExactlyOnceWith(AdminUploadTokenType.PROFILE_AVATAR, {
                sub: admin.id,
                jti: avatarId,
                fileKey: pendingKey,
                formHash: 'form-digest',
                revocationVersion: 5,
                exp: Date.now() / 1000 + 600,
            });
            expect(admin.toSnapshot()).toEqual(before);
            expect(admin.pullJobs()).toEqual([]);
            expect(save).not.toHaveBeenCalled();
            expect(record).not.toHaveBeenCalled();
        },
    );

    it('rejects inactive accounts before asking storage for a request', async () => {
        load.mockResolvedValueOnce(Admin.reconstitute({ ...admin.toSnapshot(), password: null }));

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });

        expect(initiateUpload).not.toHaveBeenCalled();
        expect(signUpload).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('records a banned account refusal without issuing a request', async () => {
        load.mockResolvedValueOnce(Admin.reconstitute({ ...admin.toSnapshot(), isBanned: true }));

        const rejection = handler.execute(command);

        await expect(rejection).rejects.toMatchObject({ kind: ExceptionKind.ACCESS_DENIED });
        expect(record).toHaveBeenCalledExactlyOnceWith(
            { action: AdminAuditAction.ADMIN_AVATAR_CHANGE_FAILED, reason: 'ACCOUNT_BANNED' },
            { markExceptionAsAudited: await rejection.catch((error: unknown) => error) },
        );
        expect(initiateUpload).not.toHaveBeenCalled();
        expect(signUpload).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });

    it('stops before issuing a request for a missing account', async () => {
        load.mockResolvedValueOnce(null);

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.RESOURCE_NOT_FOUND });
        expect(initiateUpload).not.toHaveBeenCalled();
        expect(signUpload).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('refuses a multipart storage plan without signing a proof', async () => {
        initiateUpload.mockResolvedValueOnce({
            mode: 'multipart',
            uploadId: 'upload',
            partCount: 1,
            partSizeBytes: 4,
            parts: [{ partNumber: 1, request }],
        });

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });
        expect(hmacSha256).not.toHaveBeenCalled();
        expect(signUpload).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });

    it('propagates a storage outage without signing a proof', async () => {
        const error = new DependencyUnavailableException();
        initiateUpload.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(signUpload).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });
});
