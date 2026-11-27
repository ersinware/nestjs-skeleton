/**
 * @file handler.spec.ts
 * @description Verifies state-bound avatar upload authorization and refusals before issuance.
 */

import assert from 'node:assert/strict';
import type { IAuditPort } from 'src/core/observability/audit';
import type { IHashingPort } from 'src/core/security/hashing';
import type { ITokenPort } from 'src/core/security/token';
import type { IStoragePort, StorageSignedRequest } from 'src/core/storage';
import { InitiateUserAvatarChangeCommand } from 'src/module/user/application/command/initiate-user-avatar-change/command';
import { InitiateUserAvatarChangeCommandHandler } from 'src/module/user/application/command/initiate-user-avatar-change/handler';
import type { IUserWriterPort } from 'src/module/user/application/command/port/user-writer.port';
import { UserUploadTokenType } from 'src/module/user/application/user-upload-token';
import { User } from 'src/module/user/domain/aggregate/user.aggregate';
import { canonicalizeUserAvatarChangeForm } from 'src/module/user/domain/user-avatar-change';
import { buildUserPendingAvatarKey, buildUserPermanentAvatarKey } from 'src/module/user/domain/user-avatar-key.util';
import { UserAuditAction } from 'src/module/user/shared/user-audit';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('InitiateUserAvatarChangeCommandHandler', () => {
    const /**
         * Profile avatar request scoped to the authenticated caller.
         */
        command = new InitiateUserAvatarChangeCommand(
            '019a3b7c-8d42-7e19-9a65-c3f821b6d047',
            { sizeBytes: 4, contentType: 'image/png' },
            'New User',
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
        user: User,
        /**
         * Loads authoritative account state.
         */
        load: Mock<IUserWriterPort['load']>,
        /**
         * Detects forbidden writes during issuance.
         */
        save: Mock<IUserWriterPort['save']>,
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
        signUpload: Mock<ITokenPort<UserUploadTokenType.PROFILE_AVATAR>['sign']>,
        /**
         * Captures refusal audit records.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Executes the use case with fresh ports.
         */
        handler: InitiateUserAvatarChangeCommandHandler;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-10-07T08:00:00Z'));

        user = User.reconstitute({
            ...User.create({
                id: command.id,
                email: 'user@example.test',
                name: 'User',
                password: 'stored-hash',
                avatarKey: buildUserPendingAvatarKey(command.id, command.id),
            }).toSnapshot(),
            avatarKey: buildUserPermanentAvatarKey(command.id, 'c116ffde-c006-4b3f-902c-e658d6ad4142'),
            revocationVersion: 5,
            sessionVersion: 5,
            activationId: null,
            activationExpiresAt: null,
            activationRevocationVersion: null,
        });
        load = vi.fn<IUserWriterPort['load']>().mockResolvedValue(user);
        save = vi.fn<IUserWriterPort['save']>();
        initiateUpload = vi.fn<IStoragePort['initiateUpload']>().mockResolvedValue({ mode: 'single', request });
        hmacSha256 = vi.fn<IHashingPort['hmacSha256']>().mockReturnValue('form-digest');
        signUpload = vi.fn<ITokenPort<UserUploadTokenType.PROFILE_AVATAR>['sign']>().mockResolvedValue('upload-proof');
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);

        handler = new InitiateUserAvatarChangeCommandHandler(
            { load, save, loadByEmail: vi.fn(), insert: vi.fn() },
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

    it.each([{ name: undefined }, { name: 'New User' }])(
        'signs the profile form with name $name without changing the account',
        async ({ name }) => {
            const before = user.toSnapshot(),
                result = await handler.execute(new InitiateUserAvatarChangeCommand(command.id, command.avatar, name)),
                [, claims] = signUpload.mock.calls[0] ?? [],
                avatarId = claims && 'jti' in claims ? claims.jti : undefined;

            assert.ok(typeof avatarId === 'string');

            const pendingKey = buildUserPendingAvatarKey(user.id, avatarId);

            expect(result).toEqual({ mode: 'single', request, uploadToken: 'upload-proof' });
            expect(initiateUpload).toHaveBeenCalledExactlyOnceWith({
                key: pendingKey,
                ...command.avatar,
                cache: { visibility: 'no-store' },
                deadline: new Date(Date.now() + 300_000),
            });
            expect(hmacSha256).toHaveBeenCalledExactlyOnceWith(
                UserUploadTokenType.PROFILE_AVATAR,
                canonicalizeUserAvatarChangeForm({
                    id: user.id,
                    avatarId,
                    ...(name !== undefined && { name }),
                    avatar: command.avatar,
                }),
            );
            expect(signUpload).toHaveBeenCalledExactlyOnceWith(UserUploadTokenType.PROFILE_AVATAR, {
                sub: user.id,
                jti: avatarId,
                fileKey: pendingKey,
                formHash: 'form-digest',
                revocationVersion: 5,
                exp: Date.now() / 1000 + 600,
            });
            expect(user.toSnapshot()).toEqual(before);
            expect(user.pullJobs()).toEqual([]);
            expect(save).not.toHaveBeenCalled();
            expect(record).not.toHaveBeenCalled();
        },
    );

    it('rejects pending accounts before asking storage for a request', async () => {
        load.mockResolvedValueOnce(
            User.reconstitute({
                ...user.toSnapshot(),
                activationId: 'pending-activation',
            }),
        );

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });
        expect(initiateUpload).not.toHaveBeenCalled();
        expect(signUpload).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('records a banned account refusal without issuing a request', async () => {
        load.mockResolvedValueOnce(
            User.reconstitute({
                ...user.toSnapshot(),
                isBanned: true,
            }),
        );

        const rejection = handler.execute(command);

        await expect(rejection).rejects.toMatchObject({ kind: ExceptionKind.ACCESS_DENIED });
        expect(record).toHaveBeenCalledExactlyOnceWith(
            { action: UserAuditAction.USER_AVATAR_CHANGE_FAILED, reason: 'ACCOUNT_BANNED' },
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

    it('propagates refusal audit failure without issuing an upload request', async () => {
        load.mockResolvedValueOnce(
            User.reconstitute({
                ...user.toSnapshot(),
                isBanned: true,
            }),
        );

        const error = new DependencyUnavailableException();
        record.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(initiateUpload).not.toHaveBeenCalled();
        expect(signUpload).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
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
