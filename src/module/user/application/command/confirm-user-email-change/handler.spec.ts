/**
 * @file handler.spec.ts
 * @description Verifies confirmation proof scope, refused writes, and old-address notification evidence.
 */

import type { IIdempotencyPort } from 'src/core/idempotency';
import type { IAuditPort } from 'src/core/observability/audit';
import { EMAIL_CONFIRMATION_TOKEN_TYPE, type EmailConfirmationTokenPayload } from 'src/core/security/email-change';
import type { ITokenPort } from 'src/core/security/token';
import { ConfirmUserEmailChangeCommand } from 'src/module/user/application/command/confirm-user-email-change/command';
import { ConfirmUserEmailChangeCommandHandler } from 'src/module/user/application/command/confirm-user-email-change/handler';
import type { IUserEmailChangeNotificationWriterPort } from 'src/module/user/application/command/port/user-email-change-notification-writer.port';
import type { IUserWriterPort } from 'src/module/user/application/command/port/user-writer.port';
import { User } from 'src/module/user/domain/aggregate/user.aggregate';
import { UserJobQueue } from 'src/module/user/domain/job/user-job-queue.enum';
import { buildUserPermanentAvatarKey } from 'src/module/user/domain/user-avatar-key.util';
import { AuditReason, DomainFailureAuditAction } from 'src/shared/domain/audit';
import { PrincipalAuditAction, PrincipalType } from 'src/shared/domain/principal';
import { DependencyUnavailableException, ExceptionKind, UnauthenticatedException } from 'src/shared/exception';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('ConfirmUserEmailChangeCommandHandler', () => {
    /**
     * Verifier mock signature for the confirmation payload read by this handler.
     */
    type VerifyConfirmationProof = (
        ...args: Parameters<ITokenPort<typeof EMAIL_CONFIRMATION_TOKEN_TYPE>['verify']>
    ) => Promise<EmailConfirmationTokenPayload>;

    /**
     * Confirmation request scoped to the authenticated caller.
     */
    const command = new ConfirmUserEmailChangeCommand(
        {
            key: 'aae4241d-d290-4ab9-b237-b03a35df1ad5',
            canonicalValue: 'semantic-request',
        },
        '019a3b7c-8d42-7e19-9a65-c3f821b6d047',
        'confirmation-proof',
    );

    let /**
         * Active account with a pending address.
         */
        user: User,
        /**
         * Verified claims matching the persisted request.
         */
        payload: EmailConfirmationTokenPayload,
        /**
         * Loads authoritative account state.
         */
        load: Mock<IUserWriterPort['load']>,
        /**
         * Captures aggregate writes.
         */
        save: Mock<IUserWriterPort['save']>,
        /**
         * Captures the immutable old-address recipient record.
         */
        saveNotification: Mock<IUserEmailChangeNotificationWriterPort['save']>,
        /**
         * Verifies the proof at the handler boundary.
         */
        verify: Mock<VerifyConfirmationProof>,
        /**
         * Runs and observes the write phase after preparation.
         */
        execute: Mock<IIdempotencyPort['execute']>,
        /**
         * Captures success evidence or security refusals.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Use-case handler with fresh ports for each test.
         */
        handler: ConfirmUserEmailChangeCommandHandler;

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-10-07T08:00:00Z'));

        const timestamp = new Date('2026-01-01T00:00:00.000Z');

        user = User.reconstitute({
            id: command.id,
            version: 3,
            deletedAt: null,
            permissions: [],
            sessionVersion: 7,
            revocationVersion: 5,
            email: 'user@example.test',
            name: 'User',
            pendingEmailRequestId: 'pending-email-request',
            pendingEmail: 'replacement@example.test',
            pendingEmailExpiresAt: new Date('2026-10-07T09:00:00Z'),
            pendingEmailRevocationVersion: 5,
            isBanned: false,
            createdAt: timestamp,
            updatedAt: timestamp,
            password: 'stored-hash',
            avatarKey: buildUserPermanentAvatarKey(command.id, 'c116ffde-c006-4b3f-902c-e658d6ad4142'),
            activationId: null,
            activationExpiresAt: null,
            activationRevocationVersion: null,
        });
        payload = {
            type: EMAIL_CONFIRMATION_TOKEN_TYPE,
            sub: command.id,
            principalType: PrincipalType.USER,
            jti: user.pendingEmailRequestId!,
            exp: user.pendingEmailExpiresAt!.getTime() / 1000,
            emailRevocationVersion: user.revocationVersion,
        };

        load = vi.fn<IUserWriterPort['load']>().mockResolvedValue(user);
        save = vi.fn<IUserWriterPort['save']>().mockResolvedValue(undefined);
        saveNotification = vi.fn<IUserEmailChangeNotificationWriterPort['save']>().mockResolvedValue(undefined);
        verify = vi.fn<VerifyConfirmationProof>().mockResolvedValue(payload);
        execute = vi.fn<IIdempotencyPort['execute']>().mockImplementation((_, work) => work());
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);

        handler = new ConfirmUserEmailChangeCommandHandler(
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
            { save: saveNotification },
            {
                verify: verify as ITokenPort<typeof EMAIL_CONFIRMATION_TOKEN_TYPE>['verify'],
                sign: vi.fn(),
            },
            { record },
        );
    });

    afterEach(() => vi.useRealTimers());

    it('persists the original address under the notification job identity before auditing success', async () => {
        const previousEmail = user.email,
            nextEmail = user.pendingEmail;

        await handler.execute(command);

        const job = user
            .pullJobs()
            .find(({ queueName }) => queueName === String(UserJobQueue.EMAIL_CHANGE_NOTIFICATION));

        expect(job).toBeDefined();
        expect(verify).toHaveBeenCalledExactlyOnceWith(command.token, EMAIL_CONFIRMATION_TOKEN_TYPE);
        expect(load).toHaveBeenCalledExactlyOnceWith(command.id);
        expect(verify).toHaveBeenCalledBefore(execute);
        expect(load).toHaveBeenCalledBefore(execute);
        expect(execute).toHaveBeenCalledBefore(save);
        expect(save).toHaveBeenCalledExactlyOnceWith(user);
        expect(user.toSnapshot()).toMatchObject({
            email: nextEmail,
            pendingEmail: null,
            sessionVersion: 8,
            revocationVersion: 8,
        });
        expect(saveNotification).toHaveBeenCalledExactlyOnceWith({
            id: job?.deliveryId,
            aggregateId: command.id,
            previousEmail,
        });
        expect(save).toHaveBeenCalledBefore(saveNotification);
        expect(saveNotification).toHaveBeenCalledBefore(record);
        expect(record).toHaveBeenCalledExactlyOnceWith({ action: PrincipalAuditAction.EMAIL_CHANGED });
    });

    it.each([
        { label: 'subject', claims: { sub: 'another-user' } },
        { label: 'principal type', claims: { principalType: PrincipalType.ADMIN } },
    ])('audits a proof with mismatched $label before loading the account', async ({ claims }) => {
        const proof = { ...payload, ...claims } as const;
        verify.mockResolvedValueOnce(proof);

        const rejection = handler.execute(command);

        await expect(rejection).rejects.toMatchObject({ kind: ExceptionKind.ACCESS_DENIED });
        expect(record).toHaveBeenCalledExactlyOnceWith(
            {
                action: DomainFailureAuditAction.EMAIL_CHANGE_CONFIRMATION_FAILED,
                reason: AuditReason.PRINCIPAL_MISMATCH,
                targetId: proof.sub,
                detail: { targetPrincipalType: proof.principalType },
            },
            { markExceptionAsAudited: await rejection.catch((error: unknown) => error) },
        );
        expect(load).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(saveNotification).not.toHaveBeenCalled();
    });

    it('translates an invalid proof and keeps the original cause', async () => {
        const error = new UnauthenticatedException();
        verify.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toMatchObject({
            kind: ExceptionKind.INVALID_INPUT,
            cause: error,
        });
        expect(load).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(saveNotification).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates an unexpected verification failure unchanged', async () => {
        const error = new DependencyUnavailableException();
        verify.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(load).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(saveNotification).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('does not persist notification evidence for a missing account', async () => {
        load.mockResolvedValueOnce(null);

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.RESOURCE_NOT_FOUND });
        expect(execute).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(saveNotification).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('records aggregate refusal evidence without saving a banned account or its notification', async () => {
        load.mockResolvedValueOnce(
            User.reconstitute({
                ...user.toSnapshot(),
                isBanned: true,
            }),
        );

        const rejection = handler.execute(command);

        await expect(rejection).rejects.toMatchObject({ kind: ExceptionKind.ACCESS_DENIED });
        expect(record).toHaveBeenCalledExactlyOnceWith(
            { action: DomainFailureAuditAction.EMAIL_CHANGE_CONFIRMATION_FAILED, reason: 'ACCOUNT_BANNED' },
            { markExceptionAsAudited: await rejection.catch((error: unknown) => error) },
        );
        expect(save).not.toHaveBeenCalled();
        expect(saveNotification).not.toHaveBeenCalled();
    });

    it('does not persist an expired confirmation or notify the previous address', async () => {
        vi.setSystemTime(new Date(payload.exp * 1000));

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT });
        expect(save).not.toHaveBeenCalled();
        expect(saveNotification).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates notification persistence failure before emitting success evidence', async () => {
        const error = new DependencyUnavailableException();
        saveNotification.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(record).not.toHaveBeenCalled();
    });
});
