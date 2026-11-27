/**
 * @file admin-avatar-replace.consumer.spec.ts
 * @description Verifies the admin avatar replace delivery contract at dispatch.
 */

import type { CommandPipeline } from 'src/core/cqrs';
import { ReplaceAdminAvatarCommand } from 'src/module/admin/application/command/replace-admin-avatar/command';
import { AdminAvatarReplaceConsumer } from 'src/module/admin/application/consumer/admin-avatar-replace.consumer';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

describe('AdminAvatarReplaceConsumer', () => {
    let /**
         * Captures dispatches to the command pipeline.
         */
        execute: MockInstance<CommandPipeline['execute']>,
        /**
         * Consumer under test for the current delivery.
         */
        consumer: AdminAvatarReplaceConsumer;

    beforeEach(() => {
        const pipeline: Pick<CommandPipeline, 'execute'> = {
            execute: () => {
                throw new Error('Unexpected command dispatch.');
            },
        };
        execute = vi.spyOn(pipeline, 'execute').mockResolvedValue(undefined);
        consumer = new AdminAvatarReplaceConsumer(pipeline as CommandPipeline);
    });

    it('preserves the previous avatar identity for cleanup', async () => {
        const job = {
            aggregateId: 'admin-id',
            deliveryId: 'new-avatar-id',
            payload: { previousAvatarId: 'previous-avatar-id' },
        } as const;
        await consumer.consume(job);

        expect(execute).toHaveBeenCalledExactlyOnceWith(
            new ReplaceAdminAvatarCommand(job.aggregateId, job.deliveryId, job.payload.previousAvatarId),
        );
    });

    it.each([undefined, { previousAvatarId: 42 }, { previousAvatarId: '' }])(
        'rejects an invalid durable payload %j before dispatch',
        async (payload) => {
            await expect(
                consumer.consume({
                    aggregateId: 'admin-id',
                    deliveryId: 'delivery-id',
                    ...(payload !== undefined && { payload }),
                }),
            ).rejects.toMatchObject({ kind: ExceptionKind.TERMINAL_JOB });
            expect(execute).not.toHaveBeenCalled();
        },
    );

    it('propagates command failure to the queue worker', async () => {
        const error = new Error('Dispatch failed');
        execute.mockRejectedValue(error);

        await expect(
            consumer.consume({
                aggregateId: 'admin-id',
                deliveryId: 'new-avatar-id',
                payload: { previousAvatarId: 'previous-avatar-id' },
            }),
        ).rejects.toBe(error);
    });
});
