/**
 * @file handler.spec.ts
 * @description Verifies unban transitions, refusal evidence, and persistence failures.
 */

import type { ITransactionPort } from 'src/core/database';
import type { IAuditPort } from 'src/core/observability/audit';
import type { IUserWriterPort } from 'src/module/user/application/command/port/user-writer.port';
import { UnbanUserCommand } from 'src/module/user/application/command/unban-user/command';
import { UnbanUserCommandHandler } from 'src/module/user/application/command/unban-user/handler';
import { User } from 'src/module/user/domain/aggregate/user.aggregate';
import { UserAuditAction } from 'src/module/user/shared/user-audit';
import { PrincipalType, type Principal } from 'src/shared/domain/principal';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('UnbanUserCommandHandler', () => {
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
         * Transaction boundary chosen by the handler.
         */
        transactionPort: ITransactionPort,
        /**
         * Handler with isolated port boundaries.
         */
        handler: UnbanUserCommandHandler;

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
            isBanned: true,
            createdAt: timestamp,
            updatedAt: timestamp,
        });
        load = vi.fn<IUserWriterPort['load']>().mockResolvedValue(user);
        save = vi.fn<IUserWriterPort['save']>().mockResolvedValue(undefined);
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);

        transactionPort = {
            start: (work) => work(),
            join: () => {
                throw new Error('Unexpected ambient transaction.');
            },
        };
        handler = new UnbanUserCommandHandler(
            transactionPort,
            {
                load,
                loadByEmail: vi.fn<IUserWriterPort['loadByEmail']>(),
                save,
                insert: vi.fn<IUserWriterPort['insert']>(),
            },
            { record },
        );
    });

    it('persists and audits a real unban transition', async () => {
        const start = vi.spyOn(transactionPort, 'start');

        await handler.execute(new UnbanUserCommand(user.id, actor));

        expect(start).toHaveBeenCalledOnce();
        expect(user.toSnapshot().isBanned).toBe(false);
        expect(save).toHaveBeenCalledExactlyOnceWith(user);
        expect(record).toHaveBeenCalledExactlyOnceWith({ action: UserAuditAction.USER_UNBANNED, targetId: user.id });
        expect(save).toHaveBeenCalledBefore(record);
        expect(user.sessionVersion).toBe(7);
    });

    it('skips success effects when the target already has the requested status', async () => {
        load.mockResolvedValueOnce(
            User.reconstitute({
                ...user.toSnapshot(),
                isBanned: false,
            }),
        );

        await handler.execute(new UnbanUserCommand(user.id, actor));

        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('rejects a missing target without saving or auditing', async () => {
        load.mockResolvedValueOnce(null);

        await expect(handler.execute(new UnbanUserCommand(user.id, actor))).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_NOT_FOUND,
        });
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates a non-admin actor invariant failure without changing the account', async () => {
        await expect(
            handler.execute(
                new UnbanUserCommand(user.id, {
                    id: user.id,
                    type: PrincipalType.USER,
                    permissions: [],
                }),
            ),
        ).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });
        expect(user.isBanned).toBe(true);
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates a persistence failure without recording success', async () => {
        const error = new Error('Persistence failed.');
        save.mockRejectedValueOnce(error);

        await expect(handler.execute(new UnbanUserCommand(user.id, actor))).rejects.toBe(error);
        expect(record).not.toHaveBeenCalled();
    });
});
