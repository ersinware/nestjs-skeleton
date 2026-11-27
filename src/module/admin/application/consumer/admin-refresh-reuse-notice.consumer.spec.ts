/**
 * @file admin-refresh-reuse-notice.consumer.spec.ts
 * @description Verifies the admin refresh reuse notice delivery contract at dispatch.
 */

import type { CommandPipeline } from 'src/core/cqrs';
import { SendAdminRefreshReuseNoticeCommand } from 'src/module/admin/application/command/send-admin-refresh-reuse-notice/command';
import { AdminRefreshReuseNoticeConsumer } from 'src/module/admin/application/consumer/admin-refresh-reuse-notice.consumer';
import { AdminJobQueue } from 'src/module/admin/domain/job/admin-job-queue.enum';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

describe('AdminRefreshReuseNoticeConsumer', () => {
    let /**
         * Captures dispatches to the command pipeline.
         */
        execute: MockInstance<CommandPipeline['execute']>,
        /**
         * Consumer under test for the current delivery.
         */
        consumer: AdminRefreshReuseNoticeConsumer;

    beforeEach(() => {
        const pipeline: Pick<CommandPipeline, 'execute'> = {
            execute: () => {
                throw new Error('Unexpected command dispatch.');
            },
        };
        execute = vi.spyOn(pipeline, 'execute').mockResolvedValue(undefined);
        consumer = new AdminRefreshReuseNoticeConsumer(pipeline as CommandPipeline);
    });

    it('preserves the durable recipient and logical delivery identity', async () => {
        const job = {
            aggregateId: 'admin-id',
            deliveryId: 'delivery-id',
            payload: { recipientEmail: 'original@example.test', recipientName: 'Original Name' },
        } as const;
        await consumer.consume(job);

        expect(execute).toHaveBeenCalledExactlyOnceWith(
            new SendAdminRefreshReuseNoticeCommand(
                job.deliveryId,
                AdminJobQueue.REFRESH_REUSE_NOTICE,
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
                aggregateId: 'admin-id',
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
                aggregateId: 'admin-id',
                deliveryId: 'delivery-id',
                payload: { recipientEmail: 'original@example.test', recipientName: 'Original Name' },
            }),
        ).rejects.toBe(error);
    });
});
