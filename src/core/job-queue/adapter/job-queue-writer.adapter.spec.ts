/**
 * @file job-queue-writer.adapter.spec.ts
 * @description Verifies job grouping, durable delivery data, and enqueue failures.
 */

import { context, propagation, SpanKind, trace } from '@opentelemetry/api';
import { core, node, tracing } from '@opentelemetry/sdk-node';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PgBoss } from 'pg-boss';
import { JobQueueWriterAdapter } from 'src/core/job-queue/adapter/job-queue-writer.adapter';
import { ExceptionKind, SystemException } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('JobQueueWriterAdapter', () => {
    let /**
         * Captures each batch submitted for insertion.
         */
        insert: Mock<PgBoss['insert']>,
        /**
         * Writer created for the test.
         */
        writer: JobQueueWriterAdapter;

    beforeEach(() => {
        insert = vi.fn<PgBoss['insert']>();
        writer = new JobQueueWriterAdapter(drizzle.mock(), { insert } as Pick<PgBoss, 'insert'> as PgBoss);
    });

    it('does not insert an empty batch', async () => {
        await writer.enqueue([]);

        expect(insert).not.toHaveBeenCalled();
    });

    it('groups jobs by destination and keeps their logical delivery identities in the payload', async () => {
        insert.mockResolvedValueOnce(['physical-1', 'physical-2']).mockResolvedValueOnce(['physical-3']);

        await writer.enqueue([
            {
                queueName: 'email',
                deliveryId: 'delivery-1',
                aggregateId: 'account-1',
                payload: { template: 'welcome' },
            },
            { queueName: 'cleanup', deliveryId: 'delivery-2', aggregateId: 'object-1' },
            { queueName: 'email', deliveryId: 'delivery-3', aggregateId: 'account-2' },
        ]);

        const physicalId: unknown = expect.stringMatching(
            /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i,
        );
        expect(insert.mock.calls).toEqual([
            [
                'email',
                [
                    {
                        id: physicalId,
                        data: { deliveryId: 'delivery-1', aggregateId: 'account-1', payload: { template: 'welcome' } },
                    },
                    { id: physicalId, data: { deliveryId: 'delivery-3', aggregateId: 'account-2' } },
                ],
                {
                    db: expect.objectContaining({ executeSql: expect.any(Function) as unknown }) as unknown,
                    returnId: true,
                },
            ],
            [
                'cleanup',
                [{ id: physicalId, data: { deliveryId: 'delivery-2', aggregateId: 'object-1' } }],
                {
                    db: expect.objectContaining({ executeSql: expect.any(Function) as unknown }) as unknown,
                    returnId: true,
                },
            ],
        ]);
    });

    it('persists the producer traceparent alongside each logical job in the batch', async () => {
        const exporter = new tracing.InMemorySpanExporter(),
            provider = new node.NodeTracerProvider({
                sampler: new tracing.AlwaysOnSampler(),
                spanProcessors: [new tracing.SimpleSpanProcessor(exporter)],
            });

        provider.register({ propagator: new core.W3CTraceContextPropagator() });
        insert.mockResolvedValueOnce(['physical-1', 'physical-2']);

        try {
            await writer.enqueue([
                {
                    queueName: 'email',
                    deliveryId: 'delivery-1',
                    aggregateId: 'account-1',
                    payload: { template: 'welcome' },
                },
                { queueName: 'email', deliveryId: 'delivery-2', aggregateId: 'account-2' },
            ]);

            const [producer] = exporter.getFinishedSpans();

            expect(producer).toMatchObject({ kind: SpanKind.PRODUCER });

            const { traceId, spanId } = producer!.spanContext(),
                traceparent = `00-${traceId}-${spanId}-01`;

            expect(insert).toHaveBeenCalledTimes(1);
            expect(insert.mock.calls[0]?.[1].map(({ data }) => data)).toStrictEqual([
                {
                    deliveryId: 'delivery-1',
                    aggregateId: 'account-1',
                    payload: { template: 'welcome' },
                    traceparent,
                },
                { deliveryId: 'delivery-2', aggregateId: 'account-2', traceparent },
            ]);
        } finally {
            trace.disable();
            propagation.disable();
            context.disable();
            await provider.shutdown();
        }
    });

    it.each([{ ids: null }, { ids: ['partial'] }])(
        'rejects incomplete insertion ($ids) and skips later queues',
        async ({ ids }) => {
            insert.mockResolvedValueOnce(ids);

            await expect(
                writer.enqueue([
                    { queueName: 'email', deliveryId: 'delivery-1', aggregateId: 'account-1' },
                    { queueName: 'email', deliveryId: 'delivery-2', aggregateId: 'account-2' },
                    { queueName: 'cleanup', deliveryId: 'delivery-3', aggregateId: 'object-1' },
                ]),
            ).rejects.toThrow(SystemException);
            expect(insert).toHaveBeenCalledTimes(1);
        },
    );

    it('translates a connection outage and preserves its cause', async () => {
        const error = Object.assign(new Error('Connection lost.'), { code: 'ECONNRESET' });
        insert.mockRejectedValueOnce(error);

        await expect(
            writer.enqueue([{ queueName: 'email', deliveryId: 'delivery-1', aggregateId: 'account-1' }]),
        ).rejects.toMatchObject({ kind: ExceptionKind.DEPENDENCY_UNAVAILABLE, cause: error });
    });
});
