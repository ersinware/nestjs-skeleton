/**
 * @file job-queue-database.adapter.spec.ts
 * @description Verifies the transaction boundary for queue consumer work.
 */

import { Pool } from 'pg';
import type { Db } from 'pg-boss';
import { JobQueueDatabaseAdapter } from 'src/core/job-queue/adapter/job-queue-database.adapter';
import type { ILoggerPort } from 'src/core/observability/logger';
import { ExceptionKind } from 'src/shared/exception';
import { describe, expect, it, vi } from 'vitest';

describe('JobQueueDatabaseAdapter', () => {
    it('rejects a foreign database transaction before running consumer work', async () => {
        const pool = new Pool(),
            adapter = new JobQueueDatabaseAdapter(pool, {
                info: vi.fn<ILoggerPort['info']>(),
                warn: vi.fn<ILoggerPort['warn']>(),
                error: vi.fn<ILoggerPort['error']>(),
            }),
            work = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

        try {
            expect(() => adapter.runInTransactionContext({ executeSql: vi.fn<Db['executeSql']>() }, work)).toThrow(
                expect.objectContaining({
                    kind: ExceptionKind.SYSTEM,
                    context: { class: JobQueueDatabaseAdapter.name, method: 'runInTransactionContext' },
                }),
            );
            expect(work).not.toHaveBeenCalled();
        } finally {
            await pool.end();
        }
    });
});
