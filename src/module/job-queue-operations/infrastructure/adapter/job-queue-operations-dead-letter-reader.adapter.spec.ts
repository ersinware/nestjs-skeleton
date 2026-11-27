/**
 * @file job-queue-operations-dead-letter-reader.adapter.spec.ts
 * @description Verifies public redrive state mapping and page handling.
 */

import type { DeadLetterRedrive, IJobQueueDeadLetterReaderPort } from 'src/core/job-queue';
import type { DeadLetterRedriveStatus } from 'src/module/job-queue-operations/application/query/list-dead-letter-redrives/query';
import { JobQueueOperationsDeadLetterReaderAdapter } from 'src/module/job-queue-operations/infrastructure/adapter/job-queue-operations-dead-letter-reader.adapter';
import { DependencyUnavailableException } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('JobQueueOperationsDeadLetterReaderAdapter', () => {
    let /**
         * Supplies redrive operations from the core reader.
         */
        listDeadLetterRedrives: Mock<IJobQueueDeadLetterReaderPort['listDeadLetterRedrives']>,
        /**
         * Maps the current test's operations to the public read model.
         */
        adapter: JobQueueOperationsDeadLetterReaderAdapter;

    beforeEach(() => {
        listDeadLetterRedrives = vi.fn<IJobQueueDeadLetterReaderPort['listDeadLetterRedrives']>();
        adapter = new JobQueueOperationsDeadLetterReaderAdapter({
            listDeadLetterJobs: vi.fn<IJobQueueDeadLetterReaderPort['listDeadLetterJobs']>(),
            listDeadLetterRedrives,
        });
    });

    it.each<readonly [DeadLetterRedrive['state'], DeadLetterRedriveStatus, Date | null]>([
        ['created', 'ACCEPTED', null],
        ['retry', 'ACCEPTED', null],
        ['active', 'RUNNING', null],
        ['completed', 'COMPLETED', new Date('2026-11-15T10:05:00Z')],
        ['failed', 'FAILED', new Date('2026-11-15T10:05:00Z')],
        ['cancelled', 'CANCELLED', new Date('2026-11-15T10:05:00Z')],
    ])('maps pg-boss state %s to %s', async (state, expectedStatus, completedOn) => {
        const createdOn = new Date('2026-11-15T10:00:00Z'),
            id = '00000000-0000-4000-8000-000000000010';

        listDeadLetterRedrives.mockResolvedValue({
            data: [{ id, state, createdOn, completedOn }],
            total: 1,
        });

        expect(await adapter.listDeadLetterRedrives({ page: 1, limit: 20 })).toStrictEqual({
            data: [{ id, status: expectedStatus, createdOn, completedOn }],
            total: 1,
        });
    });

    it('forwards pagination and retains the overall count for an empty page', async () => {
        listDeadLetterRedrives.mockResolvedValue({ data: [], total: 13 });

        const params = { page: 3, limit: 10 } as const,
            page = await adapter.listDeadLetterRedrives(params);

        expect(listDeadLetterRedrives).toHaveBeenCalledWith(params);
        expect(page).toStrictEqual({ data: [], total: 13 });
    });

    it('propagates errors from the core dead-letter reader port', async () => {
        const error = new DependencyUnavailableException();
        listDeadLetterRedrives.mockRejectedValue(error);

        await expect(adapter.listDeadLetterRedrives({ page: 1, limit: 20 })).rejects.toBe(error);
    });
});
