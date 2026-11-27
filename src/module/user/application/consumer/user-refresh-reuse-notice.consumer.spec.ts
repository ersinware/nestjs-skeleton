/**
 * @file user-refresh-reuse-notice.consumer.spec.ts
 * @description Verifies the user refresh reuse notice delivery contract at dispatch.
 */

import type { CommandPipeline } from 'src/core/cqrs';
import { SendUserRefreshReuseNoticeCommand } from 'src/module/user/application/command/send-user-refresh-reuse-notice/command';
import { UserRefreshReuseNoticeConsumer } from 'src/module/user/application/consumer/user-refresh-reuse-notice.consumer';
import { UserJobQueue } from 'src/module/user/domain/job/user-job-queue.enum';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

describe('UserRefreshReuseNoticeConsumer', () => {
    let /**
         * Captures dispatches to the command pipeline.
         */
        execute: MockInstance<CommandPipeline['execute']>,
        /**
         * Consumer under test for the current delivery.
         */
        consumer: UserRefreshReuseNoticeConsumer;

    beforeEach(() => {
        const pipeline: Pick<CommandPipeline, 'execute'> = {
            execute: () => {
                throw new Error('Unexpected command dispatch.');
            },
        };
        execute = vi.spyOn(pipeline, 'execute').mockResolvedValue(undefined);
        consumer = new UserRefreshReuseNoticeConsumer(pipeline as CommandPipeline);
    });

    it('preserves the durable recipient and logical delivery identity', async () => {
        const job = {
            aggregateId: 'user-id',
            deliveryId: 'delivery-id',
            payload: { recipientEmail: 'original@example.test', recipientName: 'Original Name' },
        } as const;
        await consumer.consume(job);

        expect(execute).toHaveBeenCalledExactlyOnceWith(
            new SendUserRefreshReuseNoticeCommand(
                job.deliveryId,
                UserJobQueue.REFRESH_REUSE_NOTICE,
                job.payload.recipientEmail,
                job.payload.recipientName,
            ),
        );
    });

    it.each([
        undefined,
        { recipientEmail: 42, recipientName: 'Original Name' },
        { recipientEmail: 'original@example.test' },
        { recipientEmail: 'original@example.test', recipientName: 42 },
    ])('rejects an invalid durable payload %j before dispatch', async (payload) => {
        await expect(
            consumer.consume({
                aggregateId: 'user-id',
                deliveryId: 'delivery-id',
                ...(payload !== undefined && { payload }),
            }),
        ).rejects.toMatchObject({ kind: ExceptionKind.TERMINAL_JOB });
        expect(execute).not.toHaveBeenCalled();
    });

    it('propagates command failure to the queue worker', async () => {
        const error = new Error('Dispatch failed');
        execute.mockRejectedValue(error);

        await expect(
            consumer.consume({
                aggregateId: 'user-id',
                deliveryId: 'delivery-id',
                payload: { recipientEmail: 'original@example.test', recipientName: 'Original Name' },
            }),
        ).rejects.toBe(error);
    });
});
