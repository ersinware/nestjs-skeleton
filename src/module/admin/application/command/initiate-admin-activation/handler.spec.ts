/**
 * @file handler.spec.ts
 * @description Verifies invitation-bounded upload authorization and refusals before issuance.
 */

import type { IAuditPort } from 'src/core/observability/audit';
import type { IHashingPort } from 'src/core/security/hashing';
import type { ITokenPort } from 'src/core/security/token';
import type { IStoragePort, StorageSignedRequest } from 'src/core/storage';
import { ADMIN_INVITE_TOKEN_TYPE, type InviteTokenPayload } from 'src/module/admin/application/admin-invite-token';
import { AdminUploadTokenType } from 'src/module/admin/application/admin-upload-token';
import { InitiateAdminActivationCommand } from 'src/module/admin/application/command/initiate-admin-activation/command';
import { InitiateAdminActivationCommandHandler } from 'src/module/admin/application/command/initiate-admin-activation/handler';
import type { IAdminWriterPort } from 'src/module/admin/application/command/port/admin-writer.port';
import { canonicalizeAdminActivationForm } from 'src/module/admin/domain/admin-activation';
import { buildAdminPendingAvatarKey } from 'src/module/admin/domain/admin-avatar-key.util';
import { Admin } from 'src/module/admin/domain/aggregate/admin.aggregate';
import { AdminAuditAction } from 'src/module/admin/shared/admin-audit';
import { DependencyUnavailableException, ExceptionKind, UnauthenticatedException } from 'src/shared/exception';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('InitiateAdminActivationCommandHandler', () => {
    const /**
         * Avatar upload input used to establish a single PUT and proof.
         */
        command = new InitiateAdminActivationCommand('invitation', 'password', {
            sizeBytes: 4,
            contentType: 'image/png',
        }),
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
         * Claims associated with the pending invitation.
         */
        invite: InviteTokenPayload,
        /**
         * Verifies the submitted invitation.
         */
        verifyInvite: Mock<ITokenPort<typeof ADMIN_INVITE_TOKEN_TYPE>['verify']>,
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
        signUpload: Mock<ITokenPort<AdminUploadTokenType.ACTIVATION>['sign']>,
        /**
         * Captures refusal audit records.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Executes the use case with fresh ports.
         */
        handler: InitiateAdminActivationCommandHandler;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-10-07T08:00:00Z'));

        admin = Admin.create({ id: 'admin', email: 'admin@example.test', name: 'Admin' });
        admin.pullJobs();
        invite = {
            sub: admin.id,
            jti: admin.inviteId!,
            exp: admin.inviteExpiresAt!.getTime() / 1000,
            inviteRevocationVersion: admin.inviteRevocationVersion!,
            type: ADMIN_INVITE_TOKEN_TYPE,
        };
        verifyInvite = vi.fn<ITokenPort<typeof ADMIN_INVITE_TOKEN_TYPE>['verify']>().mockResolvedValue(invite);
        load = vi.fn<IAdminWriterPort['load']>().mockResolvedValue(admin);
        save = vi.fn<IAdminWriterPort['save']>();
        initiateUpload = vi.fn<IStoragePort['initiateUpload']>().mockResolvedValue({ mode: 'single', request });
        hmacSha256 = vi.fn<IHashingPort['hmacSha256']>().mockReturnValue('form-digest');
        signUpload = vi.fn<ITokenPort<AdminUploadTokenType.ACTIVATION>['sign']>().mockResolvedValue('upload-proof');
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);

        handler = new InitiateAdminActivationCommandHandler(
            { load, save },
            { verify: verifyInvite as ITokenPort<typeof ADMIN_INVITE_TOKEN_TYPE>['verify'], sign: vi.fn() },
            { sign: signUpload, verify: vi.fn() },
            {
                initiateUpload,
                headObject: vi.fn(),
                completeMultipart: vi.fn(),
                abortMultipart: vi.fn(),
                copyObject: vi.fn(),
                deleteObject: vi.fn(),
            },
            { record },
            {
                hmacSha256,
                hashPassword: vi.fn(),
                verifyPassword: vi.fn(),
                simulatePasswordVerify: vi.fn(),
                verifyHmacSha256: vi.fn(),
            },
        );
    });

    afterEach(() => vi.useRealTimers());

    it.each([
        { remaining: 60, urlLifetime: 60, proofLifetime: 60 },
        { remaining: 3600, urlLifetime: 300, proofLifetime: 600 },
    ])(
        'issues an upload and proof bounded by a $remaining-second invitation',
        async ({ remaining, urlLifetime, proofLifetime }) => {
            const now = Date.now() / 1000,
                pendingKey = buildAdminPendingAvatarKey(admin.id, invite.jti);

            invite = { ...invite, exp: now + remaining };
            admin = Admin.reconstitute({ ...admin.toSnapshot(), inviteExpiresAt: new Date(invite.exp * 1000) });

            load.mockResolvedValueOnce(admin);
            verifyInvite.mockResolvedValueOnce(invite);

            const before = admin.toSnapshot(),
                result = await handler.execute(command);

            expect(result).toEqual({ mode: 'single', request, uploadToken: 'upload-proof' });
            expect(verifyInvite).toHaveBeenCalledExactlyOnceWith(command.token, ADMIN_INVITE_TOKEN_TYPE);
            expect(initiateUpload).toHaveBeenCalledExactlyOnceWith({
                key: pendingKey,
                ...command.avatar,
                cache: { visibility: 'no-store' },
                deadline: new Date((now + urlLifetime) * 1000),
            });
            expect(hmacSha256).toHaveBeenCalledExactlyOnceWith(
                AdminUploadTokenType.ACTIVATION,
                canonicalizeAdminActivationForm({
                    id: admin.id,
                    inviteId: invite.jti,
                    password: command.password,
                    avatar: command.avatar,
                }),
            );
            expect(signUpload).toHaveBeenCalledExactlyOnceWith(AdminUploadTokenType.ACTIVATION, {
                jti: expect.any(String) as unknown,
                sub: admin.id,
                fileKey: pendingKey,
                formHash: 'form-digest',
                exp: now + proofLifetime,
            });
            expect(admin.toSnapshot()).toEqual(before);
            expect(admin.pullJobs()).toEqual([]);
            expect(save).not.toHaveBeenCalled();
            expect(record).not.toHaveBeenCalled();
        },
    );

    it('does not issue a request for an invitation that no longer matches the account', async () => {
        const previousInvitation: InviteTokenPayload = { ...invite, jti: 'older-invitation' };
        verifyInvite.mockResolvedValueOnce(previousInvitation);

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT });
        expect(initiateUpload).not.toHaveBeenCalled();
        expect(signUpload).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });

    it('maps an invitation verification refusal without loading the account', async () => {
        const cause = new UnauthenticatedException();
        verifyInvite.mockRejectedValueOnce(cause);

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT, cause });
        expect(load).not.toHaveBeenCalled();
        expect(initiateUpload).not.toHaveBeenCalled();
        expect(signUpload).not.toHaveBeenCalled();
    });

    it('records a banned account refusal without issuing a request', async () => {
        load.mockResolvedValueOnce(Admin.reconstitute({ ...admin.toSnapshot(), isBanned: true }));

        const rejection = handler.execute(command);

        await expect(rejection).rejects.toMatchObject({ kind: ExceptionKind.ACCESS_DENIED });
        expect(record).toHaveBeenCalledExactlyOnceWith(
            { action: AdminAuditAction.ADMIN_ACTIVATION_FAILED, reason: 'ACCOUNT_BANNED', targetId: admin.id },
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
