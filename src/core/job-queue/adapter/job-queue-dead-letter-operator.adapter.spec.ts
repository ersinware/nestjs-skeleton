/**
 * @file job-queue-dead-letter-operator.adapter.spec.ts
 * @description Verifies dead-letter discard outcomes, redrive acceptance, and trace propagation.
 */

import { context, propagation, SpanKind, trace } from '@opentelemetry/api';
import { core, node, tracing } from '@opentelemetry/sdk-node';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PgBoss } from 'pg-boss';
import { JobQueueDeadLetterOperatorAdapter } from 'src/core/job-queue/adapter/job-queue-dead-letter-operator.adapter';
import { JOB_QUEUE_DEAD_LETTER, JOB_QUEUE_DEAD_LETTER_REDRIVE } from 'src/core/job-queue/dead-letter-queue.constant';
import { RedriveDiscardOutcome } from 'src/core/job-queue/port/job-queue-dead-letter-operator.port';
import { ExceptionKind, SystemException } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('JobQueueDeadLetterOperatorAdapter', () => {
    let /**
         * Supplies the stored state of requested redrives.
         */
        execute: Mock<() => Promise<{ readonly rows: readonly { readonly id: string; readonly state: string }[] }>>,
        /**
         * Supplies mutation results from pg-boss, including malformed external data.
         */
        deleteJob: Mock<(...args: Parameters<PgBoss['deleteJob']>) => Promise<unknown>>,
        /**
         * Supplies pg-boss acceptance for a redrive request.
         */
        send: Mock<PgBoss['send']>,
        /**
         * Supplies the number of jobs restored from the DLQ.
         */
        redrive: Mock<PgBoss['redrive']>,
        /**
         * Operator created for the test.
         */
        operator: JobQueueDeadLetterOperatorAdapter;

    beforeEach(() => {
        execute = vi.fn();
        deleteJob = vi.fn();
        send = vi.fn<PgBoss['send']>();
        redrive = vi.fn<PgBoss['redrive']>();
        operator = new JobQueueDeadLetterOperatorAdapter(
            { execute } as unknown as NodePgDatabase,
            { deleteJob, send, redrive } as unknown as PgBoss,
        );
    });

    it('returns the number of DLQ records discarded by pg-boss', async () => {
        deleteJob.mockResolvedValueOnce({ affected: 1 });

        await expect(operator.discardDeadLetterJobs(['first', 'missing'])).resolves.toBe(1);
        expect(deleteJob).toHaveBeenCalledExactlyOnceWith(JOB_QUEUE_DEAD_LETTER, ['first', 'missing'], {
            db: expect.objectContaining({ executeSql: expect.any(Function) as unknown }) as unknown,
        });
    });

    it.each([null, {}, { affected: -1 }, { affected: 0.5 }, { affected: '1' }])(
        'rejects a malformed discard result (%j)',
        async (result) => {
            deleteJob.mockResolvedValueOnce(result);

            await expect(operator.discardDeadLetterJobs(['job'])).rejects.toThrow(SystemException);
        },
    );

    it.each([
        { rows: [{ id: 'first', state: 'failed' }], expected: RedriveDiscardOutcome.NOT_FOUND },
        {
            rows: [
                { id: 'first', state: 'failed' },
                { id: 'second', state: 'active' },
            ],
            expected: RedriveDiscardOutcome.NOT_FAILED,
        },
    ])('skips deletion when the requested set is $expected', async ({ rows, expected }) => {
        execute.mockResolvedValueOnce({ rows });

        await expect(operator.discardFailedDeadLetterRedrives(['first', 'second'])).resolves.toBe(expected);
        expect(deleteJob).not.toHaveBeenCalled();
    });

    it.each([
        { affected: 2, expected: RedriveDiscardOutcome.DISCARDED },
        { affected: 1, expected: RedriveDiscardOutcome.NOT_FOUND },
    ])('returns $expected when deletion affects $affected failed redrives', async ({ affected, expected }) => {
        execute.mockResolvedValueOnce({
            rows: [
                { id: 'first', state: 'failed' },
                { id: 'second', state: 'failed' },
            ],
        });
        deleteJob.mockResolvedValueOnce({ affected });

        await expect(operator.discardFailedDeadLetterRedrives(['first', 'second'])).resolves.toBe(expected);
        expect(deleteJob).toHaveBeenCalledExactlyOnceWith(JOB_QUEUE_DEAD_LETTER_REDRIVE, ['first', 'second'], {
            db: expect.objectContaining({ executeSql: expect.any(Function) as unknown }) as unknown,
        });
    });

    it.each([{ affected: 2 }, { affected: '1' }])(
        'rejects inconsistent failed-redrive deletion results (%j)',
        async (result) => {
            execute.mockResolvedValueOnce({ rows: [{ id: 'job', state: 'failed' }] });
            deleteJob.mockResolvedValueOnce(result);

            await expect(operator.discardFailedDeadLetterRedrives(['job'])).rejects.toThrow(SystemException);
        },
    );

    it.each([
        { id: 'operator-request', accepted: true },
        { id: null, accepted: false },
    ])('returns acceptance $accepted for the requested redrive', async ({ id, accepted }) => {
        send.mockResolvedValueOnce(id);

        await expect(operator.enqueueDeadLetterRedrive('operator-request')).resolves.toBe(accepted);
        expect(send).toHaveBeenCalledExactlyOnceWith(
            JOB_QUEUE_DEAD_LETTER_REDRIVE,
            {},
            {
                id: 'operator-request',
                db: expect.objectContaining({ executeSql: expect.any(Function) as unknown }) as unknown,
            },
        );
    });

    it('persists the redrive producer span in the submitted queue payload', async () => {
        const id = 'operator-request',
            exporter = new tracing.InMemorySpanExporter(),
            provider = new node.NodeTracerProvider({
                sampler: new tracing.AlwaysOnSampler(),
                spanProcessors: [new tracing.SimpleSpanProcessor(exporter)],
            });

        send.mockResolvedValueOnce(id);
        provider.register({ propagator: new core.W3CTraceContextPropagator() });

        try {
            await operator.enqueueDeadLetterRedrive(id);

            const [producer] = exporter.getFinishedSpans();

            expect(producer).toMatchObject({ kind: SpanKind.PRODUCER });
            expect(send.mock.calls.map(([queue, payload]) => [queue, payload])).toStrictEqual([
                [
                    JOB_QUEUE_DEAD_LETTER_REDRIVE,
                    { traceparent: `00-${producer?.spanContext().traceId}-${producer?.spanContext().spanId}-01` },
                ],
            ]);
        } finally {
            trace.disable();
            propagation.disable();
            context.disable();
            await provider.shutdown();
        }
    });

    it('translates a queue connection outage without losing its cause', async () => {
        const error = Object.assign(new Error('Connection lost.'), { code: 'ECONNRESET' });
        redrive.mockRejectedValueOnce(error);

        await expect(operator.redriveDeadLetterJobs(4)).rejects.toMatchObject({
            kind: ExceptionKind.DEPENDENCY_UNAVAILABLE,
            cause: error,
        });
    });
});
