/**
 * @file handler.spec.ts
 * @description Verifies registration upload authorization, form binding, and failure boundaries.
 */

import { ok } from 'node:assert/strict';
import type { IHashingPort } from 'src/core/security/hashing';
import type { ITokenPort } from 'src/core/security/token';
import type { IStoragePort, StorageSignedRequest } from 'src/core/storage';
import { InitiateUserRegistrationCommand } from 'src/module/user/application/command/initiate-user-registration/command';
import { InitiateUserRegistrationCommandHandler } from 'src/module/user/application/command/initiate-user-registration/handler';
import type { IIsUserEmailInUsePort } from 'src/module/user/application/query/is-user-email-in-use/port';
import { UserUploadTokenType } from 'src/module/user/application/user-upload-token';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('InitiateUserRegistrationCommandHandler', () => {
    const /**
         * Registration form submitted to authorize one upload.
         */
        command = new InitiateUserRegistrationCommand('avatar@example.test', 'Avatar', 'Password!123', {
            sizeBytes: 4,
            contentType: 'image/png',
        }),
        /**
         * Signed request that the client must replay with its required headers.
         */
        request: StorageSignedRequest = {
            url: 'https://storage.example.test/upload',
            headers: { 'content-type': 'image/png' },
            expiresAt: new Date('2026-10-07T08:05:00Z'),
        };

    let /**
         * Authoritative check for an existing account with the address.
         */
        isEmailInUse: Mock<IIsUserEmailInUsePort['isEmailInUse']>,
        /**
         * Captures the storage authorization requirements.
         */
        initiateUpload: Mock<IStoragePort['initiateUpload']>,
        /**
         * Captures the registration form bound to the proof.
         */
        hmacSha256: Mock<IHashingPort['hmacSha256']>,
        /**
         * Captures the claims signed for registration.
         */
        sign: Mock<ITokenPort<UserUploadTokenType.REGISTRATION>['sign']>,
        /**
         * Handler with fresh outbound ports.
         */
        handler: InitiateUserRegistrationCommandHandler;

    beforeEach(() => {
        vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-07T08:00:00Z'));

        isEmailInUse = vi.fn<IIsUserEmailInUsePort['isEmailInUse']>().mockResolvedValue({ isInUse: false });
        initiateUpload = vi.fn<IStoragePort['initiateUpload']>().mockResolvedValue({
            mode: 'single',
            request,
        });
        hmacSha256 = vi.fn<IHashingPort['hmacSha256']>().mockReturnValue('form-digest');
        sign = vi.fn<ITokenPort<UserUploadTokenType.REGISTRATION>['sign']>().mockResolvedValue('upload-proof');
        handler = new InitiateUserRegistrationCommandHandler(
            { isEmailInUse },
            {
                initiateUpload,
                headObject: vi.fn(),
                completeMultipart: vi.fn(),
                abortMultipart: vi.fn(),
                copyObject: vi.fn(),
                deleteObject: vi.fn(),
            },
            { sign, verify: vi.fn() },
            {
                hmacSha256,
                hashPassword: vi.fn(),
                verifyPassword: vi.fn(),
                simulatePasswordVerify: vi.fn(),
                verifyHmacSha256: vi.fn(),
            },
        );
    });

    it('authorizes a five-minute PUT and issues a ten-minute proof bound to the same account and form', async () => {
        const result = await handler.execute(command),
            [, claims] = sign.mock.calls[0] ?? [];

        ok(
            claims &&
                'sub' in claims &&
                typeof claims.sub === 'string' &&
                'jti' in claims &&
                typeof claims.jti === 'string',
        );
        expect(claims.sub).toMatch(/^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u);
        expect(claims.jti).not.toBe(claims.sub);

        const key = `pending/avatar/user/${claims.sub}/${claims.sub}`;

        expect(result).toEqual({ mode: 'single', request, uploadToken: 'upload-proof' });
        expect(isEmailInUse).toHaveBeenCalledExactlyOnceWith(command.email);
        expect(isEmailInUse).toHaveBeenCalledBefore(initiateUpload);
        expect(initiateUpload).toHaveBeenCalledExactlyOnceWith({
            key,
            ...command.avatar,
            cache: { visibility: 'no-store' },
            deadline: new Date('2026-10-07T08:05:00Z'),
        });
        expect(hmacSha256).toHaveBeenCalledExactlyOnceWith(
            UserUploadTokenType.REGISTRATION,
            JSON.stringify(['avatar@example.test', 'Avatar', 'Password!123', 4, 'image/png']),
        );
        expect(sign).toHaveBeenCalledExactlyOnceWith(UserUploadTokenType.REGISTRATION, {
            sub: claims.sub,
            jti: claims.jti,
            fileKey: key,
            formHash: 'form-digest',
            exp: Date.parse('2026-10-07T08:10:00Z') / 1000,
        });
    });

    it('rejects an address already in use without authorizing an upload or signing a proof', async () => {
        isEmailInUse.mockResolvedValueOnce({ isInUse: true });

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.RESOURCE_CONFLICT });
        expect(initiateUpload).not.toHaveBeenCalled();
        expect(sign).not.toHaveBeenCalled();
    });

    it('propagates a failed address check without authorizing an upload', async () => {
        const error = new DependencyUnavailableException();
        isEmailInUse.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(initiateUpload).not.toHaveBeenCalled();
        expect(sign).not.toHaveBeenCalled();
    });

    it('rejects a multipart storage plan without signing a proof', async () => {
        initiateUpload.mockResolvedValueOnce({
            mode: 'multipart',
            uploadId: 'upload',
            partCount: 1,
            partSizeBytes: 4,
            parts: [{ partNumber: 1, request }],
        });

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });
        expect(hmacSha256).not.toHaveBeenCalled();
        expect(sign).not.toHaveBeenCalled();
    });

    it('propagates a storage outage without signing a proof', async () => {
        const error = new DependencyUnavailableException();
        initiateUpload.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(sign).not.toHaveBeenCalled();
    });
});
