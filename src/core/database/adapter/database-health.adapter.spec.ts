/**
 * @file database-health.adapter.spec.ts
 * @description Verifies health probe outcomes and outage log transitions.
 */

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DatabaseHealthAdapter } from 'src/core/database/adapter/database-health.adapter';
import { DatabaseRole } from 'src/core/database/database-role.enum';
import { ConnectionLogMessage, type ILoggerPort } from 'src/core/observability/logger';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('DatabaseHealthAdapter', () => {
    let /**
         * Supplies successful and failed probe queries.
         */
        execute: Mock<NodePgDatabase['execute']>,
        /**
         * Captures the first failure of each outage.
         */
        warn: Mock<ILoggerPort['warn']>,
        /**
         * Captures the first successful probe after an outage.
         */
        info: Mock<ILoggerPort['info']>,
        /**
         * Tracks health transitions for the probed connection.
         */
        adapter: DatabaseHealthAdapter;

    beforeEach(() => {
        execute = vi.fn<NodePgDatabase['execute']>().mockResolvedValue({
            command: 'SELECT',
            rowCount: 1,
            oid: 0,
            fields: [],
            rows: [{ '?column?': 1 }],
        });
        warn = vi.fn<ILoggerPort['warn']>();
        info = vi.fn<ILoggerPort['info']>();
        adapter = new DatabaseHealthAdapter(
            { execute } as unknown as NodePgDatabase,
            { warn, info, error: vi.fn<ILoggerPort['error']>() },
            DatabaseRole.PRIMARY,
        );
    });

    it('resolves a healthy probe without logging a transition', async () => {
        await expect(adapter.ping()).resolves.toBeUndefined();

        expect(warn).not.toHaveBeenCalled();
        expect(info).not.toHaveBeenCalled();
    });

    it('logs the first failure once and propagates each original probe error', async () => {
        const failure = new Error('Connection lost'),
            repeatedFailure = new Error('Connection still unavailable');

        execute.mockRejectedValueOnce(failure).mockRejectedValueOnce(repeatedFailure);

        await expect(adapter.ping()).rejects.toBe(failure);
        await expect(adapter.ping()).rejects.toBe(repeatedFailure);

        expect(warn).toHaveBeenCalledExactlyOnceWith({
            class: DatabaseHealthAdapter.name,
            method: 'ping',
            message: ConnectionLogMessage.LOST,
            error: failure,
            data: { role: DatabaseRole.PRIMARY },
        });
        expect(info).not.toHaveBeenCalled();
    });

    it('logs recovery once and reports a later outage as a new episode', async () => {
        const error = new Error('Connection lost');
        execute.mockRejectedValueOnce(error);
        await expect(adapter.ping()).rejects.toBe(error);
        await expect(adapter.ping()).resolves.toBeUndefined();
        await expect(adapter.ping()).resolves.toBeUndefined();

        const secondError = new Error('Connection lost again');
        execute.mockRejectedValueOnce(secondError);
        await expect(adapter.ping()).rejects.toBe(secondError);

        expect(info).toHaveBeenCalledExactlyOnceWith({
            class: DatabaseHealthAdapter.name,
            method: 'ping',
            message: ConnectionLogMessage.RESTORED,
            data: { role: DatabaseRole.PRIMARY },
        });
        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenLastCalledWith(
            expect.objectContaining({ message: ConnectionLogMessage.LOST, error: secondError }),
        );
    });

    it('tracks primary and replica outages independently', async () => {
        const replica = new DatabaseHealthAdapter(
            {
                execute: vi.fn<NodePgDatabase['execute']>().mockRejectedValue(new Error('Replica unavailable')),
            } as unknown as NodePgDatabase,
            { warn, info, error: vi.fn<ILoggerPort['error']>() },
            DatabaseRole.REPLICA,
        );

        await expect(replica.ping()).rejects.toThrow();
        await expect(adapter.ping()).resolves.toBeUndefined();

        expect(warn).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ message: ConnectionLogMessage.LOST, data: { role: DatabaseRole.REPLICA } }),
        );
        expect(info).not.toHaveBeenCalled();
    });
});
