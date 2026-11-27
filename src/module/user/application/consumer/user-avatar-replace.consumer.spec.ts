/**
 * @file user-avatar-replace.consumer.spec.ts
 * @description Verifies the user avatar replace delivery contract at dispatch.
 */

import type { CommandPipeline } from 'src/core/cqrs';
import { ReplaceUserAvatarCommand } from 'src/module/user/application/command/replace-user-avatar/command';
import { UserAvatarReplaceConsumer } from 'src/module/user/application/consumer/user-avatar-replace.consumer';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

describe('UserAvatarReplaceConsumer', () => {
    let /**
         * Captures dispatches to the command pipeline.
         */
        execute: MockInstance<CommandPipeline['execute']>,
        /**
         * Consumer under test for the current delivery.
         */
        consumer: UserAvatarReplaceConsumer;

    beforeEach(() => {
        const pipeline: Pick<CommandPipeline, 'execute'> = {
            execute: () => {
                throw new Error('Unexpected command dispatch.');
            },
        };
        execute = vi.spyOn(pipeline, 'execute').mockResolvedValue(undefined);
        consumer = new UserAvatarReplaceConsumer(pipeline as CommandPipeline);
    });

    it('preserves the previous avatar identity for cleanup', async () => {
        const job = {
            aggregateId: 'user-id',
            deliveryId: 'new-avatar-id',
            payload: { previousAvatarId: 'previous-avatar-id' },
        } as const;
        await consumer.consume(job);

        expect(execute).toHaveBeenCalledExactlyOnceWith(
            new ReplaceUserAvatarCommand(job.aggregateId, job.deliveryId, job.payload.previousAvatarId),
        );
    });

    it.each([undefined, { previousAvatarId: 42 }, { previousAvatarId: '' }])(
        'rejects an invalid durable payload %j before dispatch',
        async (payload) => {
            await expect(
                consumer.consume({
                    aggregateId: 'user-id',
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
                aggregateId: 'user-id',
                deliveryId: 'new-avatar-id',
                payload: { previousAvatarId: 'previous-avatar-id' },
            }),
        ).rejects.toBe(error);
    });
});
