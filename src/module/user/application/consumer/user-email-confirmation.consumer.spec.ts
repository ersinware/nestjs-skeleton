/**
 * @file user-email-confirmation.consumer.spec.ts
 * @description Verifies the user email confirmation delivery contract at dispatch.
 */

import type { CommandPipeline } from 'src/core/cqrs';
import { SendUserEmailConfirmationCommand } from 'src/module/user/application/command/send-user-email-confirmation/command';
import { UserEmailConfirmationConsumer } from 'src/module/user/application/consumer/user-email-confirmation.consumer';
import { UserJobQueue } from 'src/module/user/domain/job/user-job-queue.enum';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

describe('UserEmailConfirmationConsumer', () => {
    let /**
         * Captures dispatches to the command pipeline.
         */
        execute: MockInstance<CommandPipeline['execute']>,
        /**
         * Consumer under test for the current delivery.
         */
        consumer: UserEmailConfirmationConsumer;

    beforeEach(() => {
        const pipeline: Pick<CommandPipeline, 'execute'> = {
            execute: () => {
                throw new Error('Unexpected command dispatch.');
            },
        };
        execute = vi.spyOn(pipeline, 'execute').mockResolvedValue(undefined);
        consumer = new UserEmailConfirmationConsumer(pipeline as CommandPipeline);
    });

    it('preserves the durable recipient name and logical delivery identity', async () => {
        const job = {
            aggregateId: 'user-id',
            deliveryId: 'delivery-id',
            payload: { recipientName: 'Original Name' },
        } as const;
        await consumer.consume(job);

        expect(execute).toHaveBeenCalledExactlyOnceWith(
            new SendUserEmailConfirmationCommand(
                job.aggregateId,
                job.deliveryId,
                UserJobQueue.EMAIL_CONFIRMATION,
                job.payload.recipientName,
            ),
        );
    });

    it.each([undefined, { recipientName: 42 }])(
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
                deliveryId: 'delivery-id',
                payload: { recipientName: 'Original Name' },
            }),
        ).rejects.toBe(error);
    });
});
