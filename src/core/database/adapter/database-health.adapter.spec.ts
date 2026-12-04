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

    it('propagates a non-outage failure without logging a transition', async () => {
        const error = Object.assign(new Error('Password authentication failed'), { code: '28P01' });
        execute.mockRejectedValueOnce(error);

        await expect(adapter.ping()).rejects.toBe(error);
        await expect(adapter.ping()).resolves.toBeUndefined();

        expect(warn).not.toHaveBeenCalled();
        expect(info).not.toHaveBeenCalled();
    });

    it('logs the first failure once and propagates each original probe error', async () => {
        const error = Object.assign(new Error('Connection lost'), { code: 'ECONNRESET' }),
            secondError = Object.assign(new Error('Connection still unavailable'), { code: 'ECONNREFUSED' });

        execute.mockRejectedValueOnce(error).mockRejectedValueOnce(secondError);

        await expect(adapter.ping()).rejects.toBe(error);
        await expect(adapter.ping()).rejects.toBe(secondError);

        expect(warn).toHaveBeenCalledExactlyOnceWith({
            class: DatabaseHealthAdapter.name,
            method: 'ping',
            message: ConnectionLogMessage.LOST,
            error,
            data: { role: DatabaseRole.PRIMARY },
        });
        expect(info).not.toHaveBeenCalled();
    });

    it('logs recovery once and reports a later outage as a new episode', async () => {
        const error = Object.assign(new Error('Connection lost'), { code: 'ECONNRESET' }),
            secondError = Object.assign(new Error('Connection lost again'), { code: 'ECONNREFUSED' });

        execute.mockRejectedValueOnce(error);

        await expect(adapter.ping()).rejects.toBe(error);
        await expect(adapter.ping()).resolves.toBeUndefined();
        await expect(adapter.ping()).resolves.toBeUndefined();

        execute.mockRejectedValueOnce(secondError);

        await expect(adapter.ping()).rejects.toBe(secondError);

        expect(info).toHaveBeenCalledExactlyOnceWith({
            class: DatabaseHealthAdapter.name,
            method: 'ping',
            message: ConnectionLogMessage.RESTORED,
            data: { role: DatabaseRole.PRIMARY },
        });
        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenLastCalledWith({
            class: DatabaseHealthAdapter.name,
            method: 'ping',
            message: ConnectionLogMessage.LOST,
            error: secondError,
            data: { role: DatabaseRole.PRIMARY },
        });
    });

    it('keeps the replica outage open when the primary recovers', async () => {
        const primaryFailure = Object.assign(new Error('Primary unavailable'), { code: 'ECONNRESET' }),
            replicaFailure = Object.assign(new Error('Replica unavailable'), { code: 'ECONNREFUSED' }),
            replica = new DatabaseHealthAdapter(
                {
                    execute: vi.fn<NodePgDatabase['execute']>().mockRejectedValue(replicaFailure),
                } as unknown as NodePgDatabase,
                { warn, info, error: vi.fn<ILoggerPort['error']>() },
                DatabaseRole.REPLICA,
            );
        execute.mockRejectedValueOnce(primaryFailure);

        await expect(adapter.ping()).rejects.toBe(primaryFailure);
        await expect(replica.ping()).rejects.toBe(replicaFailure);
        await expect(adapter.ping()).resolves.toBeUndefined();
        await expect(replica.ping()).rejects.toBe(replicaFailure);
        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenCalledWith(
            expect.objectContaining({ error: primaryFailure, data: { role: DatabaseRole.PRIMARY } }),
        );
        expect(warn).toHaveBeenCalledWith(
            expect.objectContaining({ error: replicaFailure, data: { role: DatabaseRole.REPLICA } }),
        );
        expect(info).toHaveBeenCalledExactlyOnceWith({
            class: DatabaseHealthAdapter.name,
            method: 'ping',
            message: ConnectionLogMessage.RESTORED,
            data: { role: DatabaseRole.PRIMARY },
        });
    });
});
