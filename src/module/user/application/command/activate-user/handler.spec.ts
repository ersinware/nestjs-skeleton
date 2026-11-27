/**
 * @file handler.spec.ts
 * @description Verifies activation proof preparation, password checks, and audit effects.
 */

import type { IIdempotencyPort } from 'src/core/idempotency';
import type { IAuditPort } from 'src/core/observability/audit';
import type { IHashingPort } from 'src/core/security/hashing';
import type { ITokenPort } from 'src/core/security/token';
import { ActivateUserCommand } from 'src/module/user/application/command/activate-user/command';
import { ActivateUserCommandHandler } from 'src/module/user/application/command/activate-user/handler';
import type { IUserWriterPort } from 'src/module/user/application/command/port/user-writer.port';
import {
    USER_ACTIVATION_TOKEN_TYPE,
    type ActivationTokenPayload,
} from 'src/module/user/application/user-activation-token';
import { User } from 'src/module/user/domain/aggregate/user.aggregate';
import { UserAuditAction } from 'src/module/user/shared/user-audit';
import { DependencyUnavailableException, ExceptionKind, UnauthenticatedException } from 'src/shared/exception';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('ActivateUserCommandHandler', () => {
    /**
     * Refusal details expected from the aggregate for audited activation failures.
     */
    type ActivationRefusal = {
        /**
         * Category returned to the caller.
         */
        readonly kind: ExceptionKind;
        /**
         * Reason attached to durable refusal evidence.
         */
        readonly reason: string;
        /**
         * Whether the account is already banned.
         */
        readonly isBanned: boolean;
    };

    /**
     * Verification arguments and concrete activation payload supplied by the token port.
     */
    type VerifyActivationProof = (
        ...args: Parameters<ITokenPort<typeof USER_ACTIVATION_TOKEN_TYPE>['verify']>
    ) => Promise<ActivationTokenPayload>;

    const /**
         * Activation request with an opaque proof and the account's existing password.
         */
        command = new ActivateUserCommand(
            {
                key: 'aae4241d-d290-4ab9-b237-b03a35df1ad5',
                canonicalValue: 'activation-request',
            },
            'activation-proof',
            'registration-password',
        ),
        /**
         * Verified claims corresponding to the pending activation.
         */
        claims: ActivationTokenPayload = {
            type: USER_ACTIVATION_TOKEN_TYPE,
            sub: 'user-1',
            jti: 'pending-activation',
            exp: Date.parse('2026-10-07T09:00:00Z') / 1000,
            activationRevocationVersion: 5,
        };

    let /**
         * Authoritative pending account loaded from the writer.
         */
        user: User,
        /**
         * Verifies the emailed activation proof.
         */
        verify: Mock<VerifyActivationProof>,
        /**
         * Loads the account identified by the proof.
         */
        load: Mock<IUserWriterPort['load']>,
        /**
         * Compares the supplied password with the stored hash.
         */
        verifyPassword: Mock<IHashingPort['verifyPassword']>,
        /**
         * Runs the mutation after the proof has been prepared.
         */
        execute: Mock<IIdempotencyPort['execute']>,
        /**
         * Captures attempted account writes.
         */
        save: Mock<IUserWriterPort['save']>,
        /**
         * Captures acceptance and refusal evidence.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Use case with fresh boundary mocks.
         */
        handler: ActivateUserCommandHandler;

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-10-07T08:00:00Z'));

        const timestamp = new Date('2026-10-07T07:00:00Z');

        user = User.reconstitute({
            id: claims.sub,
            version: 3,
            deletedAt: null,
            permissions: [],
            sessionVersion: 7,
            revocationVersion: claims.activationRevocationVersion,
            email: 'user@example.test',
            name: 'Pending User',
            password: 'stored-hash',
            avatarKey: 'avatar/user/user-1/avatar-1',
            activationId: claims.jti,
            activationExpiresAt: new Date(claims.exp * 1000),
            activationRevocationVersion: claims.activationRevocationVersion,
            pendingEmailRequestId: null,
            pendingEmail: null,
            pendingEmailExpiresAt: null,
            pendingEmailRevocationVersion: null,
            isBanned: false,
            createdAt: timestamp,
            updatedAt: timestamp,
        });
        verify = vi.fn<VerifyActivationProof>().mockResolvedValue(claims);
        load = vi.fn<IUserWriterPort['load']>().mockResolvedValue(user);
        verifyPassword = vi.fn<IHashingPort['verifyPassword']>().mockResolvedValue(true);
        execute = vi.fn<IIdempotencyPort['execute']>().mockImplementation((_, work) => work());
        save = vi.fn<IUserWriterPort['save']>().mockResolvedValue(undefined);
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);

        handler = new ActivateUserCommandHandler(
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
                verify: verify as ITokenPort<typeof USER_ACTIVATION_TOKEN_TYPE>['verify'],
                sign: vi.fn(),
            },
            {
                hashPassword: vi.fn(),
                verifyPassword,
                simulatePasswordVerify: vi.fn(),
                hmacSha256: vi.fn(),
                verifyHmacSha256: vi.fn(),
            },
            { record },
        );
    });

    afterEach(() => vi.useRealTimers());

    it('checks the activation proof and stored password before saving and auditing the activated account', async () => {
        await handler.execute(command);

        expect(verify).toHaveBeenCalledExactlyOnceWith(command.token, USER_ACTIVATION_TOKEN_TYPE);
        expect(load).toHaveBeenCalledExactlyOnceWith(claims.sub);
        expect(verifyPassword).toHaveBeenCalledExactlyOnceWith('stored-hash', command.password);
        expect(verifyPassword).toHaveBeenCalledBefore(execute);
        expect(execute).toHaveBeenCalledExactlyOnceWith(command.idempotencyRequest, expect.any(Function));
        expect(save).toHaveBeenCalledExactlyOnceWith(user);
        expect(user.toSnapshot()).toMatchObject({
            password: 'stored-hash',
            activationId: null,
            activationExpiresAt: null,
            activationRevocationVersion: null,
        });
        expect(record).toHaveBeenCalledExactlyOnceWith({ action: UserAuditAction.USER_ACTIVATED, targetId: user.id });
        expect(save).toHaveBeenCalledBefore(record);
    });

    it('translates an authentication refusal while preserving its cause', async () => {
        const error = new UnauthenticatedException();
        verify.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toMatchObject({
            kind: ExceptionKind.INVALID_INPUT,
            cause: error,
        });
        expect(load).not.toHaveBeenCalled();
        expect(verifyPassword).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates a token dependency failure unchanged', async () => {
        const error = new DependencyUnavailableException();
        verify.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(load).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('stops before password verification when the proof refers to a missing account', async () => {
        load.mockResolvedValueOnce(null);

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.RESOURCE_NOT_FOUND });
        expect(verifyPassword).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it.each<ActivationRefusal>([
        {
            kind: ExceptionKind.INVALID_INPUT,
            reason: 'CURRENT_PASSWORD_MISMATCH',
            isBanned: false,
        },
        { kind: ExceptionKind.ACCESS_DENIED, reason: 'ACCOUNT_BANNED', isBanned: true },
    ])('records activation refusal $reason with the same error and never saves', async ({ kind, reason, isBanned }) => {
        load.mockResolvedValueOnce(
            User.reconstitute({
                ...user.toSnapshot(),
                isBanned,
            }),
        );
        verifyPassword.mockResolvedValueOnce(isBanned);

        const rejection = handler.execute(command);

        await expect(rejection).rejects.toMatchObject({ kind });

        const error = await rejection.catch((failure: unknown) => failure);

        expect(record).toHaveBeenCalledExactlyOnceWith(
            { action: UserAuditAction.USER_ACTIVATION_FAILED, reason, targetId: user.id },
            { markExceptionAsAudited: error },
        );
        expect(record.mock.calls[0]?.[1]?.markExceptionAsAudited).toBe(error);
        expect(save).not.toHaveBeenCalled();
    });

    it('lets a refusal audit failure propagate without saving', async () => {
        verifyPassword.mockResolvedValueOnce(false);

        const error = new DependencyUnavailableException();
        record.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(save).not.toHaveBeenCalled();
    });

    it('rejects an already active account without another write or success audit', async () => {
        load.mockResolvedValueOnce(
            User.reconstitute({
                ...user.toSnapshot(),
                activationId: null,
                activationExpiresAt: null,
                activationRevocationVersion: null,
            }),
        );

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.RESOURCE_CONFLICT });
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('rejects an activation proof that expires during password verification', async () => {
        verifyPassword.mockImplementationOnce(() => {
            vi.setSystemTime(new Date(claims.exp * 1000));
            return Promise.resolve(true);
        });

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT });
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('does not record success evidence when account persistence fails', async () => {
        const error = new DependencyUnavailableException();
        save.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(record).not.toHaveBeenCalled();
    });
});
