/**
 * @file tracing.behavior.spec.ts
 * @description Verifies CQRS span attribution, completion, and exception recording.
 */

import { Command, Query } from '@nestjs/cqrs';
import {
    INVALID_SPAN_CONTEXT,
    SpanStatusCode,
    trace,
    type Span,
    type SpanOptions,
    type Tracer,
} from '@opentelemetry/api';
import { TracingBehavior } from 'src/core/cqrs/tracing.behavior';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('TracingBehavior', () => {
    /**
     * The active-span overload used by the CQRS behavior.
     */
    type StartActiveSpan = (
        name: string,
        options: SpanOptions,
        callback: (span: Span) => Promise<unknown>,
    ) => Promise<unknown>;

    let /**
         * Span receiving the telemetry for one dispatch.
         */
        span: Span,
        /**
         * Captures span name and attributes and supplies the span to the callback.
         */
        startActiveSpan: Mock<StartActiveSpan>,
        /**
         * Fresh behavior under test.
         */
        behavior: TracingBehavior;

    beforeEach(() => {
        span = trace.wrapSpanContext(INVALID_SPAN_CONTEXT);
        startActiveSpan = vi.fn<StartActiveSpan>((...[, , callback]) => callback(span));
        vi.spyOn(trace, 'getTracer').mockReturnValue({
            startSpan: () => span,
            // This double implements the three-argument overload used by the behavior.
            startActiveSpan: startActiveSpan as unknown as Tracer['startActiveSpan'],
        });
        behavior = new TracingBehavior();
    });

    it.each([
        { message: new Command<string>(), name: 'Command', kind: 'command' },
        { message: new Query<string>(), name: 'Query', kind: 'query' },
    ])('names and closes a successful $kind span', async ({ message, name, kind }) => {
        const end = vi.spyOn(span, 'end'),
            recordException = vi.spyOn(span, 'recordException'),
            result = behavior.execute(message, () => Promise.resolve('handler result'));

        expect(end).not.toHaveBeenCalled();
        await expect(result).resolves.toBe('handler result');

        expect(startActiveSpan).toHaveBeenCalledExactlyOnceWith(
            `${kind} ${name}`,
            { attributes: { 'cqrs.kind': kind, 'cqrs.name': name } },
            expect.any(Function),
        );
        expect(end).toHaveBeenCalledTimes(1);
        expect(recordException).not.toHaveBeenCalled();
    });

    it('records a handler rejection, marks the span as failed, and rethrows the original error', async () => {
        const error = new Error('Handler rejected.'),
            recordException = vi.spyOn(span, 'recordException'),
            setStatus = vi.spyOn(span, 'setStatus'),
            end = vi.spyOn(span, 'end');

        await expect(behavior.execute(new Command<string>(), () => Promise.reject(error))).rejects.toBe(error);

        expect(recordException).toHaveBeenCalledExactlyOnceWith(error);
        expect(setStatus).toHaveBeenCalledExactlyOnceWith({ code: SpanStatusCode.ERROR });
        expect(end).toHaveBeenCalledTimes(1);
    });

    it('records a non-Error rejection as an exception and rethrows the original value', async () => {
        const thrown = 'Handler threw a string.',
            recordException = vi.spyOn(span, 'recordException');

        await expect(
            behavior.execute(new Query<string>(), vi.fn<() => Promise<string>>().mockRejectedValue(thrown)),
        ).rejects.toBe(thrown);

        expect(recordException).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ message: thrown, cause: thrown }),
        );
        expect(recordException.mock.calls[0]?.[0]).toBeInstanceOf(Error);
    });
});
