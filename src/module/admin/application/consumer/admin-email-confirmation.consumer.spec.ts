/**
 * @file admin-email-confirmation.consumer.spec.ts
 * @description Verifies the admin email confirmation delivery contract at dispatch.
 */

import type { CommandPipeline } from 'src/core/cqrs';
import { SendAdminEmailConfirmationCommand } from 'src/module/admin/application/command/send-admin-email-confirmation/command';
import { AdminEmailConfirmationConsumer } from 'src/module/admin/application/consumer/admin-email-confirmation.consumer';
import { AdminJobQueue } from 'src/module/admin/domain/job/admin-job-queue.enum';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

describe('AdminEmailConfirmationConsumer', () => {
    let /**
         * Captures dispatches to the command pipeline.
         */
        execute: MockInstance<CommandPipeline['execute']>,
        /**
         * Consumer under test for the current delivery.
         */
        consumer: AdminEmailConfirmationConsumer;

    beforeEach(() => {
        const pipeline: Pick<CommandPipeline, 'execute'> = {
            execute: () => {
                throw new Error('Unexpected command dispatch.');
            },
        };
        execute = vi.spyOn(pipeline, 'execute').mockResolvedValue(undefined);
        consumer = new AdminEmailConfirmationConsumer(pipeline as CommandPipeline);
    });

    it('preserves the durable recipient name and logical delivery identity', async () => {
        const job = {
            aggregateId: 'admin-id',
            deliveryId: 'delivery-id',
            payload: { recipientName: 'Original Name' },
        } as const;
        await consumer.consume(job);

        expect(execute).toHaveBeenCalledExactlyOnceWith(
            new SendAdminEmailConfirmationCommand(
                job.aggregateId,
                job.deliveryId,
                AdminJobQueue.EMAIL_CONFIRMATION,
                job.payload.recipientName,
            ),
        );
    });

    it.each([undefined, { recipientName: 42 }])(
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
                deliveryId: 'delivery-id',
                payload: { recipientName: 'Original Name' },
            }),
        ).rejects.toBe(error);
    });
});
