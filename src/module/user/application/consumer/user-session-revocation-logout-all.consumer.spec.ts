/**
 * @file user-session-revocation-logout-all.consumer.spec.ts
 * @description Verifies the user session revocation logout all delivery contract at dispatch.
 */

import type { CommandPipeline } from 'src/core/cqrs';
import { RevokeUserSessionsCommand } from 'src/module/user/application/command/revoke-user-sessions/command';
import { UserSessionRevocationLogoutAllConsumer } from 'src/module/user/application/consumer/user-session-revocation-logout-all.consumer';
import { SessionRevocationReason } from 'src/shared/domain/principal';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

describe('UserSessionRevocationLogoutAllConsumer', () => {
    let /**
         * Captures dispatches to the command pipeline.
         */
        execute: MockInstance<CommandPipeline['execute']>,
        /**
         * Consumer under test for the current delivery.
         */
        consumer: UserSessionRevocationLogoutAllConsumer;

    beforeEach(() => {
        const pipeline: Pick<CommandPipeline, 'execute'> = {
            execute: () => {
                throw new Error('Unexpected command dispatch.');
            },
        };
        execute = vi.spyOn(pipeline, 'execute').mockResolvedValue(undefined);
        consumer = new UserSessionRevocationLogoutAllConsumer(pipeline as CommandPipeline);
    });

    it('dispatches the logout-all reason with the original delivery identity', async () => {
        const job = { aggregateId: 'user-id', deliveryId: 'delivery-id' } as const;
        await consumer.consume(job);

        expect(execute).toHaveBeenCalledExactlyOnceWith(
            new RevokeUserSessionsCommand(job.aggregateId, SessionRevocationReason.LOGOUT_ALL, job.deliveryId),
        );
    });

    it('propagates command failure to the queue worker', async () => {
        const error = new Error('Dispatch failed');
        execute.mockRejectedValue(error);

        await expect(
            consumer.consume({
                aggregateId: 'user-id',
                deliveryId: 'delivery-id',
            }),
        ).rejects.toBe(error);
    });
});
