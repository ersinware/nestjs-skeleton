/**
 * @file handler.spec.ts
 * @description Verifies deletion audit, idempotency, and commit-dependent session reconciliation.
 */

import type { IIdempotencyPort, IdempotencyRequest } from 'src/core/idempotency';
import type { IAuditPort } from 'src/core/observability/audit';
import type { IErrorReporterPort } from 'src/core/observability/error-reporter';
import type { ISessionPort } from 'src/core/security/session';
import { DeleteAdminCommand } from 'src/module/admin/application/command/delete-admin/command';
import { DeleteAdminCommandHandler } from 'src/module/admin/application/command/delete-admin/handler';
import type { IAdminWriterPort } from 'src/module/admin/application/command/port/admin-writer.port';
import { Admin } from 'src/module/admin/domain/aggregate/admin.aggregate';
import { AdminAuditAction } from 'src/module/admin/shared/admin-audit';
import { PrincipalType, type Principal } from 'src/shared/domain/principal';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('DeleteAdminCommandHandler', () => {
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
        handler: DeleteAdminCommandHandler;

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
        execute = vi.fn<IIdempotencyPort['execute']>().mockImplementation((_, work) => work());
        load = vi.fn<IAdminWriterPort['load']>().mockResolvedValue(admin);
        save = vi.fn<IAdminWriterPort['save']>().mockResolvedValue(undefined);
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);
        setVersion = vi.fn<ISessionPort['setVersion']>().mockResolvedValue(undefined);
        report = vi.fn<IErrorReporterPort['report']>();

        handler = new DeleteAdminCommandHandler(
            {
                execute,
                executePrepared: () => {
                    throw new Error('Unexpected prepared mutation.');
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

    it('pushes the new session floor after the idempotency boundary commits a deletion', async () => {
        execute.mockImplementationOnce(async (_, work) => {
            const result = await work();

            expect(result).toEqual({ replayResultId: null });
            expect(setVersion).not.toHaveBeenCalled();

            return result;
        });

        await handler.execute(new DeleteAdminCommand(request, admin.id, actor));

        expect(execute).toHaveBeenCalledExactlyOnceWith(request, expect.any(Function));
        expect(admin.toSnapshot().deletedAt).toBeInstanceOf(Date);
        expect(save).toHaveBeenCalledExactlyOnceWith(admin);
        expect(record).toHaveBeenCalledExactlyOnceWith({ action: AdminAuditAction.ADMIN_DELETED, targetId: admin.id });
        expect(save).toHaveBeenCalledBefore(record);
        expect(setVersion).toHaveBeenCalledExactlyOnceWith(admin.id, PrincipalType.ADMIN, 8);
    });

    it('never pushes the session floor if commit fails after the mutation callback', async () => {
        const error = new DependencyUnavailableException();

        execute.mockImplementationOnce(async (_, work) => {
            await work();

            throw error;
        });

        await expect(handler.execute(new DeleteAdminCommand(request, admin.id, actor))).rejects.toBe(error);
        expect(setVersion).not.toHaveBeenCalled();
    });

    it('performs no mutation when idempotency returns a retained success', async () => {
        execute.mockResolvedValueOnce({ replayResultId: null });

        await handler.execute(new DeleteAdminCommand(request, admin.id, actor));

        expect(execute).toHaveBeenCalledExactlyOnceWith(request, expect.any(Function));
        expect(load).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
        expect(setVersion).not.toHaveBeenCalled();
    });

    it('rejects a missing target without saving or auditing', async () => {
        load.mockResolvedValueOnce(null);

        await expect(handler.execute(new DeleteAdminCommand(request, admin.id, actor))).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_NOT_FOUND,
        });

        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
        expect(setVersion).not.toHaveBeenCalled();
    });

    it('records refusal evidence with the original exception', async () => {
        const error = await handler
            .execute(new DeleteAdminCommand(request, admin.id, { ...actor, id: admin.id }))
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

        await expect(handler.execute(new DeleteAdminCommand(request, admin.id, actor))).resolves.toBeUndefined();
        expect(setVersion).toHaveBeenCalledOnce();
        expect(report).not.toHaveBeenCalled();
    });

    it('reports an unexpected session-store failure without rejecting the mutation', async () => {
        const error = new Error('Unexpected session-store failure.');

        setVersion.mockRejectedValueOnce(error);

        await expect(handler.execute(new DeleteAdminCommand(request, admin.id, actor))).resolves.toBeUndefined();
        expect(report).toHaveBeenCalledExactlyOnceWith(error, {
            class: DeleteAdminCommandHandler.name,
            method: 'execute',
            message: 'Best-effort session version update failed.',
        });
    });
});
