/**
 * @file handler.spec.ts
 * @description Verifies deletion audit, idempotency, and commit-dependent session reconciliation.
 */

import type { IIdempotencyPort, IdempotencyRequest } from 'src/core/idempotency';
import type { IAuditPort } from 'src/core/observability/audit';
import type { IErrorReporterPort } from 'src/core/observability/error-reporter';
import type { ISessionPort } from 'src/core/security/session';
import { DeleteUserCommand } from 'src/module/user/application/command/delete-user/command';
import { DeleteUserCommandHandler } from 'src/module/user/application/command/delete-user/handler';
import type { IUserWriterPort } from 'src/module/user/application/command/port/user-writer.port';
import { User } from 'src/module/user/domain/aggregate/user.aggregate';
import { UserAuditAction } from 'src/module/user/shared/user-audit';
import { PrincipalType } from 'src/shared/domain/principal';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('DeleteUserCommandHandler', () => {
    /**
     * Stable identity for the logical mutation supplied by the HTTP caller.
     */
    const request: IdempotencyRequest = {
        key: '0b3579ae-3824-459e-abe6-e6d7cffa093e',
        canonicalValue: '["delete-user","target-user"]',
    };

    let /**
         * Fresh target aggregate loaded for the request.
         */
        user: User,
        /**
         * Controls when the idempotency boundary invokes and commits the mutation.
         */
        execute: Mock<IIdempotencyPort['execute']>,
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
        handler: DeleteUserCommandHandler;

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
        execute = vi.fn<IIdempotencyPort['execute']>().mockImplementation((_, work) => work());
        load = vi.fn<IUserWriterPort['load']>().mockResolvedValue(user);
        save = vi.fn<IUserWriterPort['save']>().mockResolvedValue(undefined);
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);
        setVersion = vi.fn<ISessionPort['setVersion']>().mockResolvedValue(undefined);
        report = vi.fn<IErrorReporterPort['report']>();

        handler = new DeleteUserCommandHandler(
            {
                execute,
                executePrepared: () => {
                    throw new Error('Unexpected prepared mutation.');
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

    it('pushes the new session floor after the idempotency boundary commits a deletion', async () => {
        execute.mockImplementationOnce(async (_, work) => {
            const result = await work();

            expect(result).toEqual({ replayResultId: null });
            expect(setVersion).not.toHaveBeenCalled();

            return result;
        });

        await handler.execute(new DeleteUserCommand(request, user.id));

        expect(execute).toHaveBeenCalledExactlyOnceWith(request, expect.any(Function));
        expect(user.toSnapshot().deletedAt).toBeInstanceOf(Date);
        expect(save).toHaveBeenCalledExactlyOnceWith(user);
        expect(record).toHaveBeenCalledExactlyOnceWith({ action: UserAuditAction.USER_DELETED });
        expect(save).toHaveBeenCalledBefore(record);
        expect(setVersion).toHaveBeenCalledExactlyOnceWith(user.id, PrincipalType.USER, 8);
    });

    it('never pushes the session floor if commit fails after the mutation callback', async () => {
        const error = new DependencyUnavailableException();

        execute.mockImplementationOnce(async (_, work) => {
            await work();

            throw error;
        });

        await expect(handler.execute(new DeleteUserCommand(request, user.id))).rejects.toBe(error);
        expect(setVersion).not.toHaveBeenCalled();
    });

    it('performs no mutation when idempotency returns a retained success', async () => {
        execute.mockResolvedValueOnce({
            replayResultId: null,
        });

        await handler.execute(new DeleteUserCommand(request, user.id));

        expect(execute).toHaveBeenCalledExactlyOnceWith(request, expect.any(Function));
        expect(load).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
        expect(setVersion).not.toHaveBeenCalled();
    });

    it('rejects a missing target without saving or auditing', async () => {
        load.mockResolvedValueOnce(null);

        await expect(handler.execute(new DeleteUserCommand(request, user.id))).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_NOT_FOUND,
        });
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
        expect(setVersion).not.toHaveBeenCalled();
    });

    it('rejects a pending account that reaches authenticated deletion without creating success effects', async () => {
        load.mockResolvedValueOnce(
            User.reconstitute({
                ...user.toSnapshot(),
                activationId: 'pending-activation',
                activationExpiresAt: new Date('2026-01-01T01:00:00.000Z'),
                activationRevocationVersion: 5,
            }),
        );

        await expect(handler.execute(new DeleteUserCommand(request, user.id))).rejects.toMatchObject({
            kind: ExceptionKind.SYSTEM,
        });
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
        expect(setVersion).not.toHaveBeenCalled();
    });

    it('leaves recognized session-store outages to durable reconciliation', async () => {
        setVersion.mockRejectedValueOnce(new DependencyUnavailableException());

        await expect(handler.execute(new DeleteUserCommand(request, user.id))).resolves.toBeUndefined();
        expect(setVersion).toHaveBeenCalledOnce();
        expect(report).not.toHaveBeenCalled();
    });

    it('reports an unexpected session-store failure without rejecting the mutation', async () => {
        const error = new Error('Unexpected session-store failure.');
        setVersion.mockRejectedValueOnce(error);

        await expect(handler.execute(new DeleteUserCommand(request, user.id))).resolves.toBeUndefined();
        expect(report).toHaveBeenCalledExactlyOnceWith(error, {
            class: DeleteUserCommandHandler.name,
            method: 'execute',
            message: 'Best-effort session version update failed.',
        });
    });
});
