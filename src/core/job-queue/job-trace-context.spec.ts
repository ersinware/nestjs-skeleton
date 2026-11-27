/**
 * @file job-trace-context.spec.ts
 * @description Verifies the trace metadata carried through durable queue deliveries.
 */

import { context, propagation, ROOT_CONTEXT, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { core, node, tracing } from '@opentelemetry/sdk-node';
import {
    captureJobTraceparent,
    runInJobConsumerSpan,
    runInJobProducerSpan,
} from 'src/core/job-queue/job-trace-context';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

describe('job trace context', () => {
    const /**
         * Collects finished spans in memory without a network exporter.
         */
        exporter = new tracing.InMemorySpanExporter(),
        /**
         * Retains a single delegate for the tracer captured by the production module.
         */
        provider = new node.NodeTracerProvider({ spanProcessors: [new tracing.SimpleSpanProcessor(exporter)] });

    beforeAll(() => {
        provider.register({
            propagator: new core.CompositePropagator({
                propagators: [new core.W3CTraceContextPropagator(), new core.W3CBaggagePropagator()],
            }),
        });
    });

    beforeEach(() => {
        exporter.reset();
    });

    afterAll(async () => {
        trace.disable();
        propagation.disable();
        context.disable();
        await provider.shutdown();
    });

    it('captures producer traceparent without persisting baggage or vendor state', async () => {
        const traceparent = await context.with(
                propagation.extract(ROOT_CONTEXT, {
                    traceparent: '00-12345678901234567890123456789012-1234567890123456-01',
                    tracestate: 'vendor=opaque',
                    baggage: 'account=private',
                }),
                () => runInJobProducerSpan('email', () => Promise.resolve(captureJobTraceparent())),
            ),
            [producer] = exporter.getFinishedSpans();

        expect(producer).toMatchObject({ kind: SpanKind.PRODUCER });
        expect(traceparent).toBe(`00-${producer?.spanContext().traceId}-${producer?.spanContext().spanId}-01`);
        expect(captureJobTraceparent()).toBeUndefined();
    });

    it('starts a new consumer trace and links to a valid producer span', async () => {
        const traceparent = '00-12345678901234567890123456789012-1234567890123456-01';

        await expect(
            context.with(propagation.extract(ROOT_CONTEXT, { traceparent }), () =>
                runInJobConsumerSpan('email', 'physical-job', 'logical-job', traceparent, () =>
                    Promise.resolve('delivered'),
                ),
            ),
        ).resolves.toBe('delivered');

        const [consumer] = exporter.getFinishedSpans();
        expect(consumer).toMatchObject({
            kind: SpanKind.CONSUMER,
            attributes: { 'messaging.message.id': 'physical-job', 'job_queue.delivery_id': 'logical-job' },
            links: [
                {
                    context: {
                        traceId: '12345678901234567890123456789012',
                        spanId: '1234567890123456',
                        traceFlags: 1,
                        isRemote: true,
                    },
                },
            ],
        });
        expect(consumer?.parentSpanContext).toBeUndefined();
        expect(consumer?.spanContext().traceId).not.toBe('12345678901234567890123456789012');
    });

    it.each([{ traceparent: undefined }, { traceparent: 'invalid' }])(
        'still delivers when trace metadata is $traceparent',
        async ({ traceparent }) => {
            const consume = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

            await runInJobConsumerSpan('email', 'physical-job', 'logical-job', traceparent, consume);

            expect(consume).toHaveBeenCalledTimes(1);
            expect(exporter.getFinishedSpans()).toMatchObject([{ links: [] }]);
        },
    );

    it.each([
        {
            kind: SpanKind.PRODUCER,
            run: (work: () => Promise<void>) => runInJobProducerSpan('email', work),
        },
        {
            kind: SpanKind.CONSUMER,
            run: (work: () => Promise<void>) =>
                runInJobConsumerSpan('email', 'physical-job', 'logical-job', undefined, work),
        },
    ])('records errors and finishes the span without replacing the original failure ($kind)', async ({ kind, run }) => {
        const error = new Error('Delivery failed.');

        await expect(run(() => Promise.reject(error))).rejects.toBe(error);

        expect(exporter.getFinishedSpans()).toMatchObject([
            {
                kind,
                status: { code: SpanStatusCode.ERROR },
                events: [{ name: 'exception', attributes: { 'exception.message': error.message } }],
            },
        ]);
    });
});
