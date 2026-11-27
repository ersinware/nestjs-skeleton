/**
 * @file handler.spec.ts
 * @description Verifies proof and upload validation before persisting a pending account and recording its registration.
 */

import { ok } from 'node:assert/strict';
import type { IIdempotencyPort } from 'src/core/idempotency';
import type { IAuditPort } from 'src/core/observability/audit';
import type { IHashingPort } from 'src/core/security/hashing';
import type { ITokenPort } from 'src/core/security/token';
import type { IStoragePort, StorageObject, UploadTokenPayload } from 'src/core/storage';
import type { IUserWriterPort } from 'src/module/user/application/command/port/user-writer.port';
import { RegisterUserCommand } from 'src/module/user/application/command/register-user/command';
import { RegisterUserCommandHandler } from 'src/module/user/application/command/register-user/handler';
import { UserUploadTokenType } from 'src/module/user/application/user-upload-token';
import { UserJobQueue } from 'src/module/user/domain/job/user-job-queue.enum';
import { buildUserPendingAvatarKey } from 'src/module/user/domain/user-avatar-key.util';
import { UserAuditAction } from 'src/module/user/shared/user-audit';
import {
    DependencyUnavailableException,
    ExceptionKind,
    ResourceConflictException,
    ResourceNotFoundException,
    UnauthenticatedException,
} from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('RegisterUserCommandHandler', () => {
    /**
     * Concrete verification result for this workflow's generic token port.
     */
    type VerifyUploadProof = (
        ...args: Parameters<ITokenPort<UserUploadTokenType.REGISTRATION>['verify']>
    ) => Promise<UploadTokenPayload<UserUploadTokenType.REGISTRATION>>;

    const /**
         * Signed account identity for the pending registration.
         */
        id = '019a3b7c-8d42-7e19-9a65-c3f821b6d047',
        /**
         * Form and idempotency request submitted during completion.
         */
        command = new RegisterUserCommand(
            {
                key: 'aa50b032-e646-46c4-b25c-eaa5fdeca494',
                canonicalValue: '["POST","/test/RegisterUser"]',
            },
            'avatar@example.test',
            'Avatar',
            'Password!123',
            { sizeBytes: 4, contentType: 'image/png' },
            'upload-proof',
        ),
        /**
         * Verified claims binding the uploaded object to the registration.
         */
        claims: UploadTokenPayload<UserUploadTokenType.REGISTRATION> = {
            type: UserUploadTokenType.REGISTRATION,
            sub: id,
            jti: 'd759a39b-ffc3-42ac-89d4-4d75e9b3cb11',
            fileKey: buildUserPendingAvatarKey(id, id),
            formHash: 'form-digest',
            exp: 1_800_000_000,
        },
        /**
         * Stored metadata matching the registered form.
         */
        metadata: StorageObject = { ...command.avatar, etag: 'source-etag' };

    let /**
         * Invokes the persistence callback only after proof preparation succeeds.
         */
        execute: Mock<IIdempotencyPort['execute']>,
        /**
         * Captures the pending aggregate inserted for the signed identity.
         */
        insert: Mock<IUserWriterPort['insert']>,
        /**
         * Captures any attempt to update an existing identity.
         */
        save: Mock<IUserWriterPort['save']>,
        /**
         * Produces the stored password hash after the upload is accepted.
         */
        hashPassword: Mock<IHashingPort['hashPassword']>,
        /**
         * Confirms that the submitted form matches the signed digest.
         */
        verifyHmacSha256: Mock<IHashingPort['verifyHmacSha256']>,
        /**
         * Captures durable registration evidence.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Verifies the supplied proof with the registration discriminator.
         */
        verify: Mock<VerifyUploadProof>,
        /**
         * Reads the selected object's authoritative metadata.
         */
        headObject: Mock<IStoragePort['headObject']>,
        /**
         * Handler with isolated outbound ports.
         */
        handler: RegisterUserCommandHandler;

    beforeEach(() => {
        execute = vi.fn<IIdempotencyPort['execute']>().mockImplementation((_, work) => work());
        insert = vi.fn<IUserWriterPort['insert']>().mockResolvedValue(undefined);
        save = vi.fn<IUserWriterPort['save']>();
        hashPassword = vi.fn<IHashingPort['hashPassword']>().mockResolvedValue('stored-hash');
        verifyHmacSha256 = vi.fn<IHashingPort['verifyHmacSha256']>().mockReturnValue(true);
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);
        verify = vi.fn<VerifyUploadProof>().mockResolvedValue(claims);
        headObject = vi.fn<IStoragePort['headObject']>().mockResolvedValue(metadata);
        handler = new RegisterUserCommandHandler(
            {
                execute,
                async executePrepared(request, prepare, work) {
                    const prepared = await prepare();

                    return execute(request, () => work(prepared));
                },
            },
            { insert, save, load: vi.fn(), loadByEmail: vi.fn() },
            {
                hashPassword,
                verifyHmacSha256,
                hmacSha256: vi.fn(),
                verifyPassword: vi.fn(),
                simulatePasswordVerify: vi.fn(),
            },
            { record },
            {
                verify: verify as ITokenPort<UserUploadTokenType.REGISTRATION>['verify'],
                sign: vi.fn(),
            },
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

    it('inserts the verified pending account and its activation and avatar work before recording success', async () => {
        await handler.execute(command);

        expect(verify).toHaveBeenCalledExactlyOnceWith(command.uploadToken, UserUploadTokenType.REGISTRATION);
        expect(verifyHmacSha256).toHaveBeenCalledExactlyOnceWith(
            UserUploadTokenType.REGISTRATION,
            JSON.stringify(['avatar@example.test', 'Avatar', 'Password!123', 4, 'image/png']),
            claims.formHash,
        );
        expect(headObject).toHaveBeenCalledExactlyOnceWith(claims.fileKey);
        expect(headObject).toHaveBeenCalledBefore(hashPassword);
        expect(hashPassword).toHaveBeenCalledExactlyOnceWith(command.password);
        expect(hashPassword).toHaveBeenCalledBefore(execute);
        expect(execute).toHaveBeenCalledExactlyOnceWith(command.idempotencyRequest, expect.any(Function));
        expect(execute).toHaveBeenCalledBefore(insert);
        expect(insert).toHaveBeenCalledOnce();
        expect(save).not.toHaveBeenCalled();

        const [user] = insert.mock.calls[0] ?? [];
        ok(user);

        expect(user.toSnapshot()).toMatchObject({
            id,
            email: command.email,
            name: command.name,
            password: 'stored-hash',
            avatarKey: claims.fileKey,
        });

        ok(user.activationId);

        expect(user.pullJobs()).toEqual([
            { deliveryId: user.activationId, aggregateId: id, queueName: UserJobQueue.ACTIVATION },
            { deliveryId: id, aggregateId: id, queueName: UserJobQueue.AVATAR_FINALIZE },
        ]);
        expect(insert).toHaveBeenCalledBefore(record);
        expect(record).toHaveBeenCalledExactlyOnceWith({ action: UserAuditAction.USER_REGISTERED, targetId: id });
    });

    it('maps an unauthenticated proof to invalid input before consulting storage', async () => {
        const error = new UnauthenticatedException();
        verify.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toMatchObject({
            kind: ExceptionKind.INVALID_INPUT,
            cause: error,
        });
        expect(verifyHmacSha256).not.toHaveBeenCalled();
        expect(headObject).not.toHaveBeenCalled();
        expect(hashPassword).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(insert).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates proof-verifier failure without consulting storage or writing', async () => {
        const error = new DependencyUnavailableException();
        verify.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(headObject).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(insert).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it.each<{ readonly changed: string; readonly override: Partial<Pick<typeof claims, 'sub' | 'fileKey'>> }>([
        { changed: 'subject', override: { sub: 'another-account' } },
        { changed: 'object key', override: { fileKey: 'unrelated-key' } },
    ])('rejects a verified proof with a mismatched $changed before consulting storage', async ({ override }) => {
        verify.mockResolvedValueOnce({
            ...claims,
            ...override,
        });

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });
        expect(verifyHmacSha256).not.toHaveBeenCalled();
        expect(headObject).not.toHaveBeenCalled();
        expect(hashPassword).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(insert).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('refuses a proof whose digest does not match the submitted form before consulting storage', async () => {
        verifyHmacSha256.mockReturnValueOnce(false);

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT });
        expect(headObject).not.toHaveBeenCalled();
        expect(hashPassword).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(insert).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('reports a missing uploaded object as invalid input without hashing or writing', async () => {
        const error = new ResourceNotFoundException();
        headObject.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toMatchObject({
            kind: ExceptionKind.INVALID_INPUT,
            cause: error,
        });

        expect(hashPassword).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(insert).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it.each<{
        readonly changed: string;
        readonly override: Partial<Pick<StorageObject, 'sizeBytes' | 'contentType'>>;
    }>([
        { changed: 'size', override: { sizeBytes: 5 } },
        { changed: 'content type', override: { contentType: 'image/jpeg' } },
    ])('rejects an uploaded object with a mismatched $changed without hashing or writing', async ({ override }) => {
        headObject.mockResolvedValueOnce({ ...metadata, ...override });

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT });
        expect(hashPassword).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(insert).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('preserves a storage outage without hashing or writing', async () => {
        const error = new DependencyUnavailableException();
        headObject.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(hashPassword).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(insert).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates a hashing failure before attempting a write', async () => {
        const error = new Error('Hashing failed.');
        hashPassword.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(execute).not.toHaveBeenCalled();
        expect(insert).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('preserves an insert conflict without recording a successful registration', async () => {
        const error = new ResourceConflictException();
        insert.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates a required audit failure through the prepared operation', async () => {
        const error = new DependencyUnavailableException();
        record.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(insert).toHaveBeenCalledOnce();
        expect(save).not.toHaveBeenCalled();
    });
});
