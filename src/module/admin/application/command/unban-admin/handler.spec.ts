/**
 * @file handler.spec.ts
 * @description Verifies unban transitions, refusal evidence, and persistence failures.
 */

import type { ITransactionPort } from 'src/core/database';
import type { IAuditPort } from 'src/core/observability/audit';
import type { IAdminWriterPort } from 'src/module/admin/application/command/port/admin-writer.port';
import { UnbanAdminCommand } from 'src/module/admin/application/command/unban-admin/command';
import { UnbanAdminCommandHandler } from 'src/module/admin/application/command/unban-admin/handler';
import { Admin } from 'src/module/admin/domain/aggregate/admin.aggregate';
import { AdminAuditAction } from 'src/module/admin/shared/admin-audit';
import { PrincipalType, type Principal } from 'src/shared/domain/principal';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('UnbanAdminCommandHandler', () => {
    /**
     * Authorized administrator distinct from the fixture account.
     */
    const actor: Principal = { id: 'acting-admin', type: PrincipalType.ADMIN, permissions: [] };

    let /**
         * Fresh target aggregate loaded for the request.
         */
        admin: Admin,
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
         * Transaction boundary chosen by the handler.
         */
        transactionPort: ITransactionPort,
        /**
         * Handler with isolated port boundaries.
         */
        handler: UnbanAdminCommandHandler;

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
            password: 'existing-hash',
            avatarKey: 'avatars/target',
            inviteId: null,
            inviteExpiresAt: null,
            inviteRevocationVersion: null,
            pendingEmailRequestId: null,
            pendingEmail: null,
            pendingEmailExpiresAt: null,
            pendingEmailRevocationVersion: null,
            isBanned: true,
            createdAt: timestamp,
            updatedAt: timestamp,
        });
        load = vi.fn<IAdminWriterPort['load']>().mockResolvedValue(admin);
        save = vi.fn<IAdminWriterPort['save']>().mockResolvedValue(undefined);
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);

        transactionPort = {
            start: (work) => work(),
            join: () => {
                throw new Error('Unexpected ambient transaction.');
            },
        };
        handler = new UnbanAdminCommandHandler(transactionPort, { load, save }, { record });
    });

    it('persists and audits a real unban transition', async () => {
        const start = vi.spyOn(transactionPort, 'start');

        await handler.execute(new UnbanAdminCommand(admin.id, actor));

        expect(start).toHaveBeenCalledOnce();
        expect(admin.toSnapshot().isBanned).toBe(false);
        expect(save).toHaveBeenCalledExactlyOnceWith(admin);
        expect(record).toHaveBeenCalledExactlyOnceWith({ action: AdminAuditAction.ADMIN_UNBANNED, targetId: admin.id });
        expect(save).toHaveBeenCalledBefore(record);
        expect(admin.sessionVersion).toBe(7);
    });

    it('skips success effects when the target already has the requested status', async () => {
        load.mockResolvedValueOnce(Admin.reconstitute({ ...admin.toSnapshot(), isBanned: false }));

        await handler.execute(new UnbanAdminCommand(admin.id, actor));

        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('rejects a missing target without saving or auditing', async () => {
        load.mockResolvedValueOnce(null);

        await expect(handler.execute(new UnbanAdminCommand(admin.id, actor))).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_NOT_FOUND,
        });
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('records refusal evidence with the original exception', async () => {
        const error = await handler
            .execute(new UnbanAdminCommand(admin.id, { ...actor, id: admin.id }))
            .catch((failure: unknown) => failure);

        expect(error).toMatchObject({ kind: ExceptionKind.ACCESS_DENIED });
        expect(record).toHaveBeenCalledExactlyOnceWith(
            { action: AdminAuditAction.ADMIN_ADMINISTRATION_DENIED, reason: 'SELF_TARGET', targetId: admin.id },
            { markExceptionAsAudited: error },
        );
        expect(record.mock.calls[0]?.[1]?.markExceptionAsAudited).toBe(error);
        expect(save).not.toHaveBeenCalled();
    });

    it('propagates a persistence failure without recording success', async () => {
        const error = new Error('Persistence failed.');

        save.mockRejectedValueOnce(error);

        await expect(handler.execute(new UnbanAdminCommand(admin.id, actor))).rejects.toBe(error);
        expect(record).not.toHaveBeenCalled();
    });
});
