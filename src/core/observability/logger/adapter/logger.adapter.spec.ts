/**
 * @file logger.adapter.spec.ts
 * @description Verifies the Pino log level and structured fields emitted by the logger adapter.
 */

import type { PinoLogger } from 'nestjs-pino';
import { LoggerAdapter } from 'src/core/observability/logger/adapter/logger.adapter';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('LoggerAdapter', () => {
    /**
     * Pino methods used by the logger port.
     */
    type LogSink = {
        readonly [Level in 'info' | 'warn' | 'error']: Mock<PinoLogger[Level]>;
    };

    let /**
         * Captures log writes at each Pino level.
         */
        pino: LogSink,
        /**
         * Logger adapter created for each test.
         */
        adapter: LoggerAdapter;

    beforeEach(() => {
        pino = {
            info: vi.fn<PinoLogger['info']>(),
            warn: vi.fn<PinoLogger['warn']>(),
            error: vi.fn<PinoLogger['error']>(),
        };
        adapter = new LoggerAdapter(pino as unknown as PinoLogger);
    });

    it.each(['info', 'warn', 'error'] as const)('writes only at the requested %s level', (level) => {
        const location = { class: 'JobConsumer', method: 'handle' } as const,
            message = 'Processing job.';

        adapter[level]({ ...location, message });

        expect({ info: pino.info.mock.calls, warn: pino.warn.mock.calls, error: pino.error.mock.calls }).toStrictEqual({
            info: [],
            warn: [],
            error: [],
            [level]: [[location, message]],
        });
    });

    it('flattens log data and gives the envelope fields precedence over colliding keys', () => {
        const location = { class: 'JobConsumer', method: 'handle' } as const,
            message = 'Job processing failed.',
            error = new Error('Write failed.'),
            queue = 'email';

        adapter.error({
            ...location,
            message,
            error,
            data: { class: 'Worker', method: 'run', error: 'Overridden error', queue },
        });

        expect(pino.error.mock.calls).toStrictEqual([[{ ...location, error, queue }, message]]);
    });

    it('retains a supplied falsy error value', () => {
        const location = { class: 'JobConsumer', method: 'handle' } as const,
            message = 'Unexpected result.',
            error = false;

        adapter.warn({ ...location, message, error });

        expect(pino.warn.mock.calls).toStrictEqual([[{ ...location, error }, message]]);
    });
});
