/**
 * @file handler.spec.ts
 * @description Verifies pending account creation, audit attribution, and idempotency.
 */

import type { IIdempotencyPort, IdempotencyRequest } from 'src/core/idempotency';
import type { IAuditPort } from 'src/core/observability/audit';
import { InviteAdminCommand } from 'src/module/admin/application/command/invite-admin/command';
import { InviteAdminCommandHandler } from 'src/module/admin/application/command/invite-admin/handler';
import type { IAdminWriterPort } from 'src/module/admin/application/command/port/admin-writer.port';
import { AdminJobQueue } from 'src/module/admin/domain/job/admin-job-queue.enum';
import { AdminAuditAction } from 'src/module/admin/shared/admin-audit';
import { isUUIDV7 } from 'src/shared/domain/uuid';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('InviteAdminCommandHandler', () => {
    /**
     * Stable identity for the logical mutation supplied by the HTTP caller.
     */
    const request: IdempotencyRequest = {
        key: '0b3579ae-3824-459e-abe6-e6d7cffa093e',
        canonicalValue: '["admin-mutation","target-admin"]',
    };

    let /**
         * Controls when the idempotency boundary invokes and commits the mutation.
         */
        execute: Mock<IIdempotencyPort['execute']>,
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
        handler: InviteAdminCommandHandler;

    beforeEach(() => {
        execute = vi.fn<IIdempotencyPort['execute']>().mockImplementation((_, work) => work());
        save = vi.fn<IAdminWriterPort['save']>().mockResolvedValue(undefined);
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);

        handler = new InviteAdminCommandHandler(
            {
                execute,
                executePrepared: () => {
                    throw new Error('Unexpected prepared mutation.');
                },
            },
            { load: vi.fn<IAdminWriterPort['load']>(), save },
            { record },
        );
    });

    it('creates and persists a pending account before writing its creation audit', async () => {
        await handler.execute(new InviteAdminCommand(request, 'invited@example.com', 'Invited Admin'));

        const saved = save.mock.calls[0]?.[0],
            snapshot = saved?.toSnapshot();

        expect(execute).toHaveBeenCalledExactlyOnceWith(request, expect.any(Function));
        expect(save).toHaveBeenCalledOnce();
        expect(snapshot).toMatchObject({
            email: 'invited@example.com',
            name: 'Invited Admin',
            password: null,
            permissions: [],
        });
        expect(isUUIDV7(snapshot?.id ?? '')).toBe(true);
        expect(saved?.pullJobs()).toEqual([
            { aggregateId: snapshot?.id, deliveryId: snapshot?.inviteId, queueName: AdminJobQueue.INVITE },
        ]);
        expect(record).toHaveBeenCalledExactlyOnceWith({
            action: AdminAuditAction.ADMIN_CREATED,
            targetId: snapshot?.id,
        });
        expect(save).toHaveBeenCalledBefore(record);
    });

    it('propagates a failed save without recording a successful invitation', async () => {
        const error = new Error('Save failed.');

        save.mockRejectedValueOnce(error);

        await expect(
            handler.execute(new InviteAdminCommand(request, 'invited@example.com', 'Invited Admin')),
        ).rejects.toBe(error);
        expect(record).not.toHaveBeenCalled();
    });

    it('performs no mutation when idempotency returns a retained success', async () => {
        execute.mockResolvedValueOnce({ replayResultId: null });

        await handler.execute(new InviteAdminCommand(request, 'invited@example.com', 'Invited Admin'));

        expect(execute).toHaveBeenCalledExactlyOnceWith(request, expect.any(Function));
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });
});
