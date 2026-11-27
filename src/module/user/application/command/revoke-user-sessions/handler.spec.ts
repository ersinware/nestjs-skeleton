/**
 * @file handler.spec.ts
 * @description Verifies durable revocation and correlated audit evidence.
 */

import type { ITransactionPort } from 'src/core/database';
import type { IAuditPort } from 'src/core/observability/audit';
import type { IUserWriterPort } from 'src/module/user/application/command/port/user-writer.port';
import { RevokeUserSessionsCommand } from 'src/module/user/application/command/revoke-user-sessions/command';
import { RevokeUserSessionsCommandHandler } from 'src/module/user/application/command/revoke-user-sessions/handler';
import { User } from 'src/module/user/domain/aggregate/user.aggregate';
import { UserJobQueue } from 'src/module/user/domain/job/user-job-queue.enum';
import { UserAuditAction } from 'src/module/user/shared/user-audit';
import { SessionRevocationReason } from 'src/shared/domain/principal';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('RevokeUserSessionsCommandHandler', () => {
    /**
     * Logical job identifier carried into the audit record.
     */
    const deliveryId = 'revocation-delivery';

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
        handler: RevokeUserSessionsCommandHandler;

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

        transactionPort = {
            start: () => {
                throw new Error('Unexpected independent transaction.');
            },
            join: (work) => work(),
        };
        handler = new RevokeUserSessionsCommandHandler(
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

    it.each([
        { reason: SessionRevocationReason.LOGOUT_ALL, queues: [UserJobQueue.SESSION_RECONCILE] },
        {
            reason: SessionRevocationReason.REFRESH_REUSE,
            queues: [UserJobQueue.SESSION_RECONCILE, UserJobQueue.REFRESH_REUSE_NOTICE],
        },
    ])('persists revocation and schedules the follow-up work for $reason', async ({ reason, queues }) => {
        const join = vi.spyOn(transactionPort, 'join');

        await handler.execute(new RevokeUserSessionsCommand(user.id, reason, deliveryId));

        expect(join).toHaveBeenCalledOnce();
        expect(user.toSnapshot()).toMatchObject({ sessionVersion: 8, revocationVersion: 8 });
        expect(save).toHaveBeenCalledExactlyOnceWith(user);
        expect(record).toHaveBeenCalledExactlyOnceWith({
            action: UserAuditAction.USER_SESSIONS_REVOKED,
            targetId: user.id,
            detail: { deliveryId, reason, sessionVersion: '8' },
        });
        expect(save).toHaveBeenCalledBefore(record);
        expect(
            user
                .pullJobs()
                .map(({ queueName }) => queueName)
                .sort(),
        ).toEqual([...queues].sort());
    });

    it('does not write or audit when the target is no longer available', async () => {
        load.mockResolvedValueOnce(null);

        await handler.execute(new RevokeUserSessionsCommand(user.id, SessionRevocationReason.LOGOUT_ALL, deliveryId));

        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates an aggregate state failure without saving or auditing success', async () => {
        load.mockResolvedValueOnce(
            User.reconstitute({
                ...user.toSnapshot(),
                deletedAt: new Date('2026-01-02T00:00:00.000Z'),
            }),
        );

        await expect(
            handler.execute(new RevokeUserSessionsCommand(user.id, SessionRevocationReason.LOGOUT_ALL, deliveryId)),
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
            handler.execute(new RevokeUserSessionsCommand(user.id, SessionRevocationReason.LOGOUT_ALL, deliveryId)),
        ).rejects.toBe(error);
        expect(record).not.toHaveBeenCalled();
    });
});
