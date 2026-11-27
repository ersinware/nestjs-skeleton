/**
 * @file handler.spec.ts
 * @description Verifies replacement of an invitation, refusal audit, and replay handling.
 */

import type { IIdempotencyPort, IdempotencyRequest } from 'src/core/idempotency';
import type { IAuditPort } from 'src/core/observability/audit';
import type { IAdminWriterPort } from 'src/module/admin/application/command/port/admin-writer.port';
import { ReInviteAdminCommand } from 'src/module/admin/application/command/re-invite-admin/command';
import { ReInviteAdminCommandHandler } from 'src/module/admin/application/command/re-invite-admin/handler';
import { Admin } from 'src/module/admin/domain/aggregate/admin.aggregate';
import { AdminJobQueue } from 'src/module/admin/domain/job/admin-job-queue.enum';
import { AdminAuditAction } from 'src/module/admin/shared/admin-audit';
import { PrincipalType, type Principal } from 'src/shared/domain/principal';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('ReInviteAdminCommandHandler', () => {
    const /**
         * Stable identity for the logical mutation supplied by the HTTP caller.
         */
        request: IdempotencyRequest = {
            key: '0b3579ae-3824-459e-abe6-e6d7cffa093e',
            canonicalValue: '["admin-mutation","target-admin"]',
        },
        /**
         * Authorized administrator distinct from the fixture account.
         */
        actor: Principal = { id: 'acting-admin', type: PrincipalType.ADMIN, permissions: [] };

    let /**
         * Fresh target aggregate loaded for the request.
         */
        admin: Admin,
        /**
         * Controls when the idempotency boundary invokes and commits the mutation.
         */
        execute: Mock<IIdempotencyPort['execute']>,
        /**
         * Loads the target aggregate snapshot.
         */
        load: Mock<IAdminWriterPort['load']>,
        /**
         * Captures the aggregate submitted for persistence.
         */
        save: Mock<IAdminWriterPort['save']>,
        /**
         * Captures durable audit evidence submitted by the handler.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Handler with isolated port boundaries.
         */
        handler: ReInviteAdminCommandHandler;

    beforeEach(() => {
        const timestamp = new Date('2026-01-01T00:00:00.000Z');

        admin = Admin.reconstitute({
            id: 'target-admin',
            version: 3,
            deletedAt: null,
            permissions: [],
            sessionVersion: 7,
            revocationVersion: 5,
            email: 'target@example.com',
            name: 'Target Admin',
            password: null,
            avatarKey: null,
            inviteId: 'previous-invite',
            inviteExpiresAt: new Date('2026-01-04T00:00:00.000Z'),
            inviteRevocationVersion: 5,
            pendingEmailRequestId: null,
            pendingEmail: null,
            pendingEmailExpiresAt: null,
            pendingEmailRevocationVersion: null,
            isBanned: false,
            createdAt: timestamp,
            updatedAt: timestamp,
        });
        execute = vi.fn<IIdempotencyPort['execute']>().mockImplementation((_, work) => work());
        load = vi.fn<IAdminWriterPort['load']>().mockResolvedValue(admin);
        save = vi.fn<IAdminWriterPort['save']>().mockResolvedValue(undefined);
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);

        handler = new ReInviteAdminCommandHandler(
            {
                execute,
                executePrepared: () => {
                    throw new Error('Unexpected prepared mutation.');
                },
            },
            { load, save },
            { record },
        );
    });

    it('persists a replacement invitation and attributes its audit to the target', async () => {
        const previous = admin.toSnapshot();

        await handler.execute(new ReInviteAdminCommand(request, admin.id, actor));

        const current = admin.toSnapshot();

        expect(current.inviteId).not.toBe(previous.inviteId);
        expect(current.inviteRevocationVersion).toBe(8);
        expect(save).toHaveBeenCalledExactlyOnceWith(admin);
        expect(admin.pullJobs()).toEqual([
            { aggregateId: admin.id, deliveryId: current.inviteId, queueName: AdminJobQueue.INVITE },
        ]);
        expect(record).toHaveBeenCalledExactlyOnceWith({ action: AdminAuditAction.ADMIN_INVITED, targetId: admin.id });
        expect(save).toHaveBeenCalledBefore(record);
    });

    it('rejects an activated target without replacing the invite or writing an audit success', async () => {
        load.mockResolvedValueOnce(Admin.reconstitute({ ...admin.toSnapshot(), password: 'existing-hash' }));

        await expect(handler.execute(new ReInviteAdminCommand(request, admin.id, actor))).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_CONFLICT,
        });
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('audits rejection of a banned target and propagates the same error', async () => {
        load.mockResolvedValueOnce(Admin.reconstitute({ ...admin.toSnapshot(), isBanned: true }));

        const error = await handler
            .execute(new ReInviteAdminCommand(request, admin.id, actor))
            .catch((failure: unknown) => failure);

        expect(error).toMatchObject({ kind: ExceptionKind.RESOURCE_CONFLICT });
        expect(record).toHaveBeenCalledExactlyOnceWith(
            { action: AdminAuditAction.ADMIN_INVITATION_FAILED, reason: 'ACCOUNT_BANNED', targetId: admin.id },
            { markExceptionAsAudited: error },
        );
        expect(record.mock.calls[0]?.[1]?.markExceptionAsAudited).toBe(error);
        expect(save).not.toHaveBeenCalled();
    });

    it('performs no mutation when idempotency returns a retained success', async () => {
        execute.mockResolvedValueOnce({ replayResultId: null });

        await handler.execute(new ReInviteAdminCommand(request, admin.id, actor));

        expect(execute).toHaveBeenCalledExactlyOnceWith(request, expect.any(Function));
        expect(load).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('rejects a missing target without saving or auditing', async () => {
        load.mockResolvedValueOnce(null);

        await expect(handler.execute(new ReInviteAdminCommand(request, admin.id, actor))).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_NOT_FOUND,
        });
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });
});
