/**
 * @file handler.spec.ts
 * @description Verifies durable revocation and correlated audit evidence.
 */

import type { ITransactionPort } from 'src/core/database';
import type { IAuditPort } from 'src/core/observability/audit';
import type { IAdminWriterPort } from 'src/module/admin/application/command/port/admin-writer.port';
import { RevokeAdminSessionsCommand } from 'src/module/admin/application/command/revoke-admin-sessions/command';
import { RevokeAdminSessionsCommandHandler } from 'src/module/admin/application/command/revoke-admin-sessions/handler';
import { Admin } from 'src/module/admin/domain/aggregate/admin.aggregate';
import { AdminAuditAction } from 'src/module/admin/shared/admin-audit';
import { SessionRevocationReason } from 'src/shared/domain/principal';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('RevokeAdminSessionsCommandHandler', () => {
    /**
     * Logical job identifier carried into the audit record.
     */
    const deliveryId = 'revocation-delivery';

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
        handler: RevokeAdminSessionsCommandHandler;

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
            isBanned: false,
            createdAt: timestamp,
            updatedAt: timestamp,
        });
        load = vi.fn<IAdminWriterPort['load']>().mockResolvedValue(admin);
        save = vi.fn<IAdminWriterPort['save']>().mockResolvedValue(undefined);
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);

        transactionPort = {
            start: () => {
                throw new Error('Unexpected independent transaction.');
            },
            join: (work) => work(),
        };
        handler = new RevokeAdminSessionsCommandHandler(transactionPort, { load, save }, { record });
    });

    it.each([SessionRevocationReason.LOGOUT_ALL, SessionRevocationReason.REFRESH_REUSE])(
        'persists revocation and evidence correlated to the job for %s',
        async (reason) => {
            const join = vi.spyOn(transactionPort, 'join');

            await handler.execute(new RevokeAdminSessionsCommand(admin.id, reason, deliveryId));

            expect(join).toHaveBeenCalledOnce();
            expect(admin.toSnapshot()).toMatchObject({ sessionVersion: 8, revocationVersion: 8 });
            expect(save).toHaveBeenCalledExactlyOnceWith(admin);
            expect(record).toHaveBeenCalledExactlyOnceWith({
                action: AdminAuditAction.ADMIN_SESSIONS_REVOKED,
                targetId: admin.id,
                detail: { deliveryId, reason, sessionVersion: '8' },
            });
            expect(save).toHaveBeenCalledBefore(record);
        },
    );

    it('does not write or audit when the target is no longer available', async () => {
        load.mockResolvedValueOnce(null);

        await handler.execute(new RevokeAdminSessionsCommand(admin.id, SessionRevocationReason.LOGOUT_ALL, deliveryId));

        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates an aggregate state failure without saving or auditing success', async () => {
        load.mockResolvedValueOnce(
            Admin.reconstitute({
                ...admin.toSnapshot(),
                deletedAt: new Date('2026-01-02T00:00:00.000Z'),
            }),
        );

        await expect(
            handler.execute(new RevokeAdminSessionsCommand(admin.id, SessionRevocationReason.LOGOUT_ALL, deliveryId)),
        ).rejects.toMatchObject({
            kind: ExceptionKind.SYSTEM,
        });

        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates a persistence failure without recording success', async () => {
        const error = new Error('Persistence failed.');

        save.mockRejectedValueOnce(error);

        await expect(
            handler.execute(new RevokeAdminSessionsCommand(admin.id, SessionRevocationReason.LOGOUT_ALL, deliveryId)),
        ).rejects.toBe(error);

        expect(record).not.toHaveBeenCalled();
    });
});
