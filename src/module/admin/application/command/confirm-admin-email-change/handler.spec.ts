/**
 * @file handler.spec.ts
 * @description Verifies confirmation proof scope, refused writes, and old-address notification evidence.
 */

import type { IIdempotencyPort } from 'src/core/idempotency';
import type { IAuditPort } from 'src/core/observability/audit';
import { EMAIL_CONFIRMATION_TOKEN_TYPE, type EmailConfirmationTokenPayload } from 'src/core/security/email-change';
import type { ITokenPort } from 'src/core/security/token';
import { ConfirmAdminEmailChangeCommand } from 'src/module/admin/application/command/confirm-admin-email-change/command';
import { ConfirmAdminEmailChangeCommandHandler } from 'src/module/admin/application/command/confirm-admin-email-change/handler';
import type { IAdminEmailChangeNotificationWriterPort } from 'src/module/admin/application/command/port/admin-email-change-notification-writer.port';
import type { IAdminWriterPort } from 'src/module/admin/application/command/port/admin-writer.port';
import { buildAdminPermanentAvatarKey } from 'src/module/admin/domain/admin-avatar-key.util';
import { Admin } from 'src/module/admin/domain/aggregate/admin.aggregate';
import { AdminJobQueue } from 'src/module/admin/domain/job/admin-job-queue.enum';
import { AuditReason, DomainFailureAuditAction } from 'src/shared/domain/audit';
import { PrincipalAuditAction, PrincipalType } from 'src/shared/domain/principal';
import { DependencyUnavailableException, ExceptionKind, UnauthenticatedException } from 'src/shared/exception';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('ConfirmAdminEmailChangeCommandHandler', () => {
    /**
     * Confirmation request scoped to the authenticated caller.
     */
    const command = new ConfirmAdminEmailChangeCommand(
        { key: 'aae4241d-d290-4ab9-b237-b03a35df1ad5', canonicalValue: 'semantic-request' },
        '019a3b7c-8d42-7e19-9a65-c3f821b6d047',
        'confirmation-proof',
    );

    let /**
         * Loads authoritative account state.
         */
        load: Mock<IAdminWriterPort['load']>,
        /**
         * Captures aggregate writes.
         */
        save: Mock<IAdminWriterPort['save']>,
        /**
         * Captures the immutable old-address recipient record.
         */
        saveNotification: Mock<IAdminEmailChangeNotificationWriterPort['save']>,
        /**
         * Verifies the proof at the handler boundary.
         */
        verify: Mock<ITokenPort<typeof EMAIL_CONFIRMATION_TOKEN_TYPE>['verify']>,
        /**
         * Runs and observes the write phase after preparation.
         */
        execute: Mock<IIdempotencyPort['execute']>,
        /**
         * Captures success evidence or security refusals.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Active account with a pending address.
         */
        admin: Admin,
        /**
         * Verified claims matching the persisted request.
         */
        payload: EmailConfirmationTokenPayload,
        /**
         * Use-case handler with fresh ports for each test.
         */
        handler: ConfirmAdminEmailChangeCommandHandler;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-10-07T08:00:00Z'));

        admin = Admin.reconstitute({
            ...Admin.create({ id: command.id, email: 'admin@example.test', name: 'Admin' }).toSnapshot(),
            password: 'stored-hash',
            avatarKey: buildAdminPermanentAvatarKey(command.id, 'c116ffde-c006-4b3f-902c-e658d6ad4142'),
            inviteId: null,
            inviteExpiresAt: null,
            inviteRevocationVersion: null,
        });
        admin.requestEmailChange('replacement@example.test', true, false);
        admin.pullJobs();
        payload = {
            type: EMAIL_CONFIRMATION_TOKEN_TYPE,
            sub: command.id,
            principalType: PrincipalType.ADMIN,
            jti: admin.pendingEmailRequestId!,
            exp: admin.pendingEmailExpiresAt!.getTime() / 1000,
            emailRevocationVersion: admin.revocationVersion,
        };

        load = vi.fn<IAdminWriterPort['load']>().mockResolvedValue(admin);
        save = vi.fn<IAdminWriterPort['save']>().mockResolvedValue(undefined);
        saveNotification = vi.fn<IAdminEmailChangeNotificationWriterPort['save']>().mockResolvedValue(undefined);
        verify = vi.fn<ITokenPort<typeof EMAIL_CONFIRMATION_TOKEN_TYPE>['verify']>().mockResolvedValue(payload);
        execute = vi.fn<IIdempotencyPort['execute']>().mockImplementation((_request, work) => work());
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);

        handler = new ConfirmAdminEmailChangeCommandHandler(
            {
                execute,
                async executePrepared(request, prepare, work) {
                    const prepared = await prepare();
                    return execute(request, () => work(prepared));
                },
            },
            { load, save },
            { save: saveNotification },
            { verify: verify as ITokenPort<typeof EMAIL_CONFIRMATION_TOKEN_TYPE>['verify'], sign: vi.fn() },
            { record },
        );
    });

    afterEach(() => vi.useRealTimers());

    it('persists the original address under the notification job identity before auditing success', async () => {
        const previousEmail = admin.email,
            nextEmail = admin.pendingEmail;

        await handler.execute(command);

        const job = admin
            .pullJobs()
            .find(({ queueName }) => queueName === String(AdminJobQueue.EMAIL_CHANGE_NOTIFICATION));

        expect(job).toBeDefined();
        expect(verify).toHaveBeenCalledExactlyOnceWith(command.token, EMAIL_CONFIRMATION_TOKEN_TYPE);
        expect(load).toHaveBeenCalledExactlyOnceWith(command.id);
        expect(verify).toHaveBeenCalledBefore(execute);
        expect(load).toHaveBeenCalledBefore(execute);
        expect(execute).toHaveBeenCalledBefore(save);
        expect(save).toHaveBeenCalledExactlyOnceWith(admin);
        expect(admin.email).toBe(nextEmail);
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
        { label: 'subject', claims: { sub: 'another-admin' } },
        { label: 'principal type', claims: { principalType: PrincipalType.USER } },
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
        const cause = new UnauthenticatedException();
        verify.mockRejectedValueOnce(cause);

        await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.INVALID_INPUT, cause });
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
        load.mockResolvedValueOnce(Admin.reconstitute({ ...admin.toSnapshot(), isBanned: true }));

        const rejection = handler.execute(command);

        await expect(rejection).rejects.toMatchObject({ kind: ExceptionKind.ACCESS_DENIED });
        expect(record).toHaveBeenCalledExactlyOnceWith(
            { action: DomainFailureAuditAction.EMAIL_CHANGE_CONFIRMATION_FAILED, reason: 'ACCOUNT_BANNED' },
            { markExceptionAsAudited: await rejection.catch((error: unknown) => error) },
        );
        expect(save).not.toHaveBeenCalled();
        expect(saveNotification).not.toHaveBeenCalled();
    });

    it('propagates notification persistence failure before emitting success evidence', async () => {
        const error = new DependencyUnavailableException();
        saveNotification.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(record).not.toHaveBeenCalled();
    });
});
