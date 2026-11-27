/**
 * @file admin-session-revocation-refresh-reuse.consumer.spec.ts
 * @description Verifies the admin session revocation refresh reuse delivery contract at dispatch.
 */

import type { CommandPipeline } from 'src/core/cqrs';
import { RevokeAdminSessionsCommand } from 'src/module/admin/application/command/revoke-admin-sessions/command';
import { AdminSessionRevocationRefreshReuseConsumer } from 'src/module/admin/application/consumer/admin-session-revocation-refresh-reuse.consumer';
import { SessionRevocationReason } from 'src/shared/domain/principal';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

describe('AdminSessionRevocationRefreshReuseConsumer', () => {
    let /**
         * Captures dispatches to the command pipeline.
         */
        execute: MockInstance<CommandPipeline['execute']>,
        /**
         * Consumer under test for the current delivery.
         */
        consumer: AdminSessionRevocationRefreshReuseConsumer;

    beforeEach(() => {
        const pipeline: Pick<CommandPipeline, 'execute'> = {
            execute: () => {
                throw new Error('Unexpected command dispatch.');
            },
        };
        execute = vi.spyOn(pipeline, 'execute').mockResolvedValue(undefined);
        consumer = new AdminSessionRevocationRefreshReuseConsumer(pipeline as CommandPipeline);
    });

    it('dispatches the refresh-reuse reason with the original delivery identity', async () => {
        const job = { aggregateId: 'admin-id', deliveryId: 'delivery-id' } as const;
        await consumer.consume(job);

        expect(execute).toHaveBeenCalledExactlyOnceWith(
            new RevokeAdminSessionsCommand(job.aggregateId, SessionRevocationReason.REFRESH_REUSE, job.deliveryId),
        );
    });

    it('propagates command failure to the queue worker', async () => {
        const error = new Error('Dispatch failed');
        execute.mockRejectedValue(error);

        await expect(consumer.consume({ aggregateId: 'admin-id', deliveryId: 'delivery-id' })).rejects.toBe(error);
    });
});
