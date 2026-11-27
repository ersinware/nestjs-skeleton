/**
 * @file handler.spec.ts
 * @description Verifies permission deltas, audit evidence, and session floor updates.
 */

import type { IAuditPort } from 'src/core/observability/audit';
import type { IErrorReporterPort } from 'src/core/observability/error-reporter';
import type { ISessionPort } from 'src/core/security/session';
import type { IAdminWriterPort } from 'src/module/admin/application/command/port/admin-writer.port';
import { ReplaceAdminPermissionsCommand } from 'src/module/admin/application/command/replace-admin-permissions/command';
import { ReplaceAdminPermissionsCommandHandler } from 'src/module/admin/application/command/replace-admin-permissions/handler';
import { Admin } from 'src/module/admin/domain/aggregate/admin.aggregate';
import { AdminAuditAction } from 'src/module/admin/shared/admin-audit';
import { Permission, PrincipalType, type Principal } from 'src/shared/domain/principal';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('ReplaceAdminPermissionsCommandHandler', () => {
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
         * Completes or rejects the transaction after its work finishes.
         */
        finishCommit: Mock<() => Promise<void>>,
        /**
         * Captures the access-session floor sent to the session store.
         */
        setVersion: Mock<ISessionPort['setVersion']>,
        /**
         * Captures unexpected failures of background reconciliation.
         */
        report: Mock<IErrorReporterPort['report']>,
        /**
         * Handler with isolated port boundaries.
         */
        handler: ReplaceAdminPermissionsCommandHandler;

    beforeEach(() => {
        const timestamp = new Date('2026-01-01T00:00:00.000Z');

        admin = Admin.reconstitute({
            id: 'target-admin',
            version: 3,
            deletedAt: null,
            permissions: [Permission.ADMIN_ACCOUNT_READ],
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
        finishCommit = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
        setVersion = vi.fn<ISessionPort['setVersion']>().mockResolvedValue(undefined);
        report = vi.fn<IErrorReporterPort['report']>();

        handler = new ReplaceAdminPermissionsCommandHandler(
            {
                start: async (work) => {
                    const value = await work();

                    await finishCommit();

                    return value;
                },
                join: () => {
                    throw new Error('Unexpected ambient transaction.');
                },
            },
            { load, save },
            {
                openSession: vi.fn<ISessionPort['openSession']>(),
                findSessionRequestReplay: vi.fn<ISessionPort['findSessionRequestReplay']>(),
                rotateSession: vi.fn<ISessionPort['rotateSession']>(),
                closeSession: vi.fn<ISessionPort['closeSession']>(),
                isSessionActive: vi.fn<ISessionPort['isSessionActive']>(),
                setVersion,
                getVersion: vi.fn<ISessionPort['getVersion']>(),
            },
            { record },
            { report },
        );
    });

    it('persists the changed set and audits exactly what was granted and revoked', async () => {
        await handler.execute(new ReplaceAdminPermissionsCommand(admin.id, [Permission.ADMIN_ACCOUNT_BAN], actor));

        expect(admin.toSnapshot()).toMatchObject({ permissions: [Permission.ADMIN_ACCOUNT_BAN], revocationVersion: 5 });
        expect(save).toHaveBeenCalledExactlyOnceWith(admin);
        expect(record).toHaveBeenCalledExactlyOnceWith({
            action: AdminAuditAction.ADMIN_PERMISSIONS_CHANGED,
            targetId: admin.id,
            detail: { granted: [Permission.ADMIN_ACCOUNT_BAN], revoked: [Permission.ADMIN_ACCOUNT_READ] },
        });
        expect(save).toHaveBeenCalledBefore(record);
        expect(setVersion).toHaveBeenCalledExactlyOnceWith(admin.id, PrincipalType.ADMIN, 8);
        expect(record).toHaveBeenCalledBefore(setVersion);
    });

    it('does not update the session floor when commit fails after the database work', async () => {
        const error = new DependencyUnavailableException();

        finishCommit.mockRejectedValueOnce(error);

        await expect(
            handler.execute(new ReplaceAdminPermissionsCommand(admin.id, [Permission.ADMIN_ACCOUNT_BAN], actor)),
        ).rejects.toBe(error);

        expect(setVersion).not.toHaveBeenCalled();
    });

    it('skips writes and audit when the full permission set is unchanged', async () => {
        await handler.execute(new ReplaceAdminPermissionsCommand(admin.id, [Permission.ADMIN_ACCOUNT_READ], actor));

        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
        expect(setVersion).not.toHaveBeenCalled();
    });

    it('propagates an audit-write failure without pushing a session version', async () => {
        const error = new DependencyUnavailableException();

        record.mockRejectedValueOnce(error);

        await expect(
            handler.execute(new ReplaceAdminPermissionsCommand(admin.id, [Permission.ADMIN_ACCOUNT_BAN], actor)),
        ).rejects.toBe(error);

        expect(setVersion).not.toHaveBeenCalled();
    });

    it('rejects a missing target without saving or auditing', async () => {
        load.mockResolvedValueOnce(null);

        await expect(
            handler.execute(new ReplaceAdminPermissionsCommand(admin.id, [Permission.ADMIN_ACCOUNT_BAN], actor)),
        ).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_NOT_FOUND,
        });

        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
        expect(setVersion).not.toHaveBeenCalled();
    });

    it('records refusal evidence with the original exception', async () => {
        const error = await handler
            .execute(new ReplaceAdminPermissionsCommand(admin.id, [], { ...actor, id: admin.id }))
            .catch((failure: unknown) => failure);

        expect(error).toMatchObject({ kind: ExceptionKind.ACCESS_DENIED });
        expect(record).toHaveBeenCalledExactlyOnceWith(
            { action: AdminAuditAction.ADMIN_ADMINISTRATION_DENIED, reason: 'SELF_TARGET', targetId: admin.id },
            { markExceptionAsAudited: error },
        );
        expect(record.mock.calls[0]?.[1]?.markExceptionAsAudited).toBe(error);
        expect(save).not.toHaveBeenCalled();
        expect(setVersion).not.toHaveBeenCalled();
    });

    it('leaves recognized session-store outages to durable reconciliation', async () => {
        setVersion.mockRejectedValueOnce(new DependencyUnavailableException());

        await expect(
            handler.execute(new ReplaceAdminPermissionsCommand(admin.id, [Permission.ADMIN_ACCOUNT_BAN], actor)),
        ).resolves.toBeUndefined();

        expect(setVersion).toHaveBeenCalledOnce();
        expect(report).not.toHaveBeenCalled();
    });

    it('reports an unexpected session-store failure without rejecting the mutation', async () => {
        const error = new Error('Unexpected session-store failure.');

        setVersion.mockRejectedValueOnce(error);

        await expect(
            handler.execute(new ReplaceAdminPermissionsCommand(admin.id, [Permission.ADMIN_ACCOUNT_BAN], actor)),
        ).resolves.toBeUndefined();
        expect(report).toHaveBeenCalledExactlyOnceWith(error, {
            class: ReplaceAdminPermissionsCommandHandler.name,
            method: 'execute',
            message: 'Best-effort session version update failed.',
        });
    });
});
