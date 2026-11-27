/**
 * @file handler.spec.ts
 * @description Verifies ban transitions, audit evidence, and the post-commit session update.
 */

import type { IAuditPort } from 'src/core/observability/audit';
import type { IErrorReporterPort } from 'src/core/observability/error-reporter';
import type { ISessionPort } from 'src/core/security/session';
import { BanUserCommand } from 'src/module/user/application/command/ban-user/command';
import { BanUserCommandHandler } from 'src/module/user/application/command/ban-user/handler';
import type { IUserWriterPort } from 'src/module/user/application/command/port/user-writer.port';
import { User } from 'src/module/user/domain/aggregate/user.aggregate';
import { UserJobQueue } from 'src/module/user/domain/job/user-job-queue.enum';
import { UserAuditAction } from 'src/module/user/shared/user-audit';
import { PrincipalType, type Principal } from 'src/shared/domain/principal';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('BanUserCommandHandler', () => {
    /**
     * Authorized administrator distinct from the fixture account.
     */
    const actor: Principal = { id: 'acting-admin', type: PrincipalType.ADMIN, permissions: [] };

    let /**
         * Fresh target aggregate loaded for the request.
         */
        user: User,
        /**
         * Loads the target aggregate snapshot.
         */
        load: Mock<IUserWriterPort['load']>,
        /**
         * Captures the aggregate submitted for persistence.
         */
        save: Mock<IUserWriterPort['save']>,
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
        handler: BanUserCommandHandler;

    beforeEach(() => {
        const timestamp = new Date('2026-01-01T00:00:00.000Z');

        user = User.reconstitute({
            id: 'target-user',
            version: 3,
            deletedAt: null,
            permissions: [],
            sessionVersion: 7,
            revocationVersion: 5,
            email: 'target@example.com',
            name: 'Target User',
            password: 'existing-hash',
            avatarKey: 'avatar/user/target-user/avatar-1',
            activationId: null,
            activationExpiresAt: null,
            activationRevocationVersion: null,
            pendingEmailRequestId: null,
            pendingEmail: null,
            pendingEmailExpiresAt: null,
            pendingEmailRevocationVersion: null,
            isBanned: false,
            createdAt: timestamp,
            updatedAt: timestamp,
        });
        load = vi.fn<IUserWriterPort['load']>().mockResolvedValue(user);
        save = vi.fn<IUserWriterPort['save']>().mockResolvedValue(undefined);
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);
        finishCommit = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
        setVersion = vi.fn<ISessionPort['setVersion']>().mockResolvedValue(undefined);
        report = vi.fn<IErrorReporterPort['report']>();

        handler = new BanUserCommandHandler(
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
            {
                load,
                loadByEmail: vi.fn<IUserWriterPort['loadByEmail']>(),
                save,
                insert: vi.fn<IUserWriterPort['insert']>(),
            },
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

    it('persists and audits a real ban transition', async () => {
        await handler.execute(new BanUserCommand(user.id, actor));

        expect(user.toSnapshot()).toMatchObject({ isBanned: true, sessionVersion: 8, revocationVersion: 8 });
        expect(save).toHaveBeenCalledExactlyOnceWith(user);
        expect(record).toHaveBeenCalledExactlyOnceWith({ action: UserAuditAction.USER_BANNED, targetId: user.id });
        expect(save).toHaveBeenCalledBefore(record);
        expect(setVersion).toHaveBeenCalledExactlyOnceWith(user.id, PrincipalType.USER, 8);
        expect(record).toHaveBeenCalledBefore(setVersion);
    });

    it('does not update the session floor when commit fails after the database work', async () => {
        const error = new DependencyUnavailableException();
        finishCommit.mockRejectedValueOnce(error);

        await expect(handler.execute(new BanUserCommand(user.id, actor))).rejects.toBe(error);
        expect(setVersion).not.toHaveBeenCalled();
    });

    it('skips success effects when the target already has the requested status', async () => {
        load.mockResolvedValueOnce(
            User.reconstitute({
                ...user.toSnapshot(),
                isBanned: true,
            }),
        );

        await handler.execute(new BanUserCommand(user.id, actor));

        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
        expect(setVersion).not.toHaveBeenCalled();
    });

    it('rejects a missing target without saving or auditing', async () => {
        load.mockResolvedValueOnce(null);

        await expect(handler.execute(new BanUserCommand(user.id, actor))).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_NOT_FOUND,
        });
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
        expect(setVersion).not.toHaveBeenCalled();
    });

    it('propagates a non-admin actor invariant failure without changing the account', async () => {
        await expect(
            handler.execute(
                new BanUserCommand(user.id, {
                    id: user.id,
                    type: PrincipalType.USER,
                    permissions: [],
                }),
            ),
        ).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });

        expect(user.isBanned).toBe(false);
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
        expect(setVersion).not.toHaveBeenCalled();
    });

    it('propagates success-audit failure without pushing the session floor', async () => {
        const error = new DependencyUnavailableException();
        record.mockRejectedValueOnce(error);

        await expect(handler.execute(new BanUserCommand(user.id, actor))).rejects.toBe(error);
        expect(save).toHaveBeenCalledExactlyOnceWith(user);
        expect(setVersion).not.toHaveBeenCalled();
    });

    it('propagates a persistence failure without recording success or pushing a session version', async () => {
        const error = new Error('Persistence failed.');
        save.mockRejectedValueOnce(error);

        await expect(handler.execute(new BanUserCommand(user.id, actor))).rejects.toBe(error);
        expect(record).not.toHaveBeenCalled();
        expect(setVersion).not.toHaveBeenCalled();
    });

    it('leaves recognized session-store outages to durable reconciliation', async () => {
        setVersion.mockRejectedValueOnce(new DependencyUnavailableException());

        await expect(handler.execute(new BanUserCommand(user.id, actor))).resolves.toBeUndefined();
        expect(setVersion).toHaveBeenCalledOnce();
        expect(user.pullJobs().map(({ aggregateId, queueName }) => ({ aggregateId, queueName }))).toContainEqual({
            aggregateId: user.id,
            queueName: UserJobQueue.SESSION_RECONCILE,
        });
        expect(report).not.toHaveBeenCalled();
    });

    it('reports an unexpected session-store failure without rejecting the mutation', async () => {
        const error = new Error('Unexpected session-store failure.');
        setVersion.mockRejectedValueOnce(error);

        await expect(handler.execute(new BanUserCommand(user.id, actor))).resolves.toBeUndefined();
        expect(report).toHaveBeenCalledExactlyOnceWith(error, {
            class: BanUserCommandHandler.name,
            method: 'execute',
            message: 'Best-effort session version update failed.',
        });
    });
});
