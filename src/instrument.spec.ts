/**
 * @file instrument.spec.ts
 * @description Verifies Sentry initialization before application bootstrap and graceful shutdown flushing.
 */

import { Logger as NestLogger } from '@nestjs/common';
import type { close as closeSentry, init as initSentry } from '@sentry/nestjs';
import 'reflect-metadata';
import { ENV } from 'src/core/config';
import { ExceptionTrackerEnvironment } from 'src/core/observability/exception-tracker';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from 'vitest';

describe('Sentry instrumentation', () => {
    /**
     * Process signal listener signature returned by `process.rawListeners`.
     */
    type SignalListener = ReturnType<typeof process.rawListeners>[number];

    const /**
         * Test-only DSN used to observe initialization without a Sentry project.
         */
        dsn = 'https://test-key@sentry.example.test/1',
        /**
         * Termination signals shared by Sentry and the application's shutdown hooks.
         */
        terminationSignals = ['SIGTERM', 'SIGINT'] as const;

    let /**
         * Existing listeners to leave alone when invoking and removing Sentry listeners.
         */
        originalListeners: ReadonlySet<SignalListener>,
        /**
         * Captures the initialization options without starting the SDK.
         */
        init: Mock<typeof initSentry>,
        /**
         * Captures the flush request and timeout passed on shutdown.
         */
        close: Mock<typeof closeSentry>;

    /**
     * Selects the listeners added by the instrument import, retaining Node's one-shot wrappers.
     *
     * @param signal The signal whose listeners are inspected.
     * @returns The listeners added during this test for the signal.
     */
    function getInstrumentListeners(signal: (typeof terminationSignals)[number]): readonly SignalListener[] {
        return process.rawListeners(signal).filter((listener) => !originalListeners.has(listener));
    }

    beforeEach(() => {
        vi.resetModules();
        originalListeners = new Set(terminationSignals.flatMap((signal) => process.rawListeners(signal)));
        init = vi.fn<typeof initSentry>();
        close = vi.fn<typeof closeSentry>().mockResolvedValue(true);
        vi.doMock('@sentry/nestjs', () => ({ init, close }));
        vi.stubEnv(ENV.SENTRY_DSN, dsn);
        vi.stubEnv(ENV.SENTRY_ENVIRONMENT, ExceptionTrackerEnvironment.PRODUCTION);
    });

    afterEach(() => {
        for (const signal of terminationSignals) {
            for (const listener of getInstrumentListeners(signal)) {
                process.removeListener(signal, listener);
            }
        }

        vi.unstubAllEnvs();
        vi.doUnmock('@sentry/nestjs');
    });

    it('initializes exception tracking without registering the Sentry tracing provider', async () => {
        await import('src/instrument.js');

        expect(init).toHaveBeenCalledExactlyOnceWith({
            dsn,
            environment: ExceptionTrackerEnvironment.PRODUCTION,
            skipOpenTelemetrySetup: true,
        });
    });

    it.each([undefined, ''])('skips initialization and shutdown hooks when the DSN is %j', async (value) => {
        vi.stubEnv(ENV.SENTRY_DSN, value);

        await import('src/instrument.js');

        expect(init).not.toHaveBeenCalled();
        expect(terminationSignals.flatMap(getInstrumentListeners)).toHaveLength(0);
    });

    it.each([undefined, '', 'unrecognized'])(
        'skips initialization and shutdown hooks when the environment is %j',
        async (value) => {
            vi.stubEnv(ENV.SENTRY_ENVIRONMENT, value);

            await import('src/instrument.js');

            expect(init).not.toHaveBeenCalled();
            expect(terminationSignals.flatMap(getInstrumentListeners)).toHaveLength(0);
        },
    );

    describe('shutdown', () => {
        /**
         * Detects attempts to terminate the process from the Sentry shutdown handler.
         */
        let exit: MockInstance<typeof process.exit>;

        beforeEach(() => {
            exit = vi.spyOn(process, 'exit').mockImplementation(() => {
                throw new Error('Sentry shutdown must leave process termination to the application.');
            });
        });

        it.each(terminationSignals)(
            'flushes the SDK with a 2s timeout on %s and removes the listener',
            async (signal) => {
                await import('src/instrument.js');

                for (const listener of getInstrumentListeners(signal)) {
                    listener(signal);
                }

                expect(close).toHaveBeenCalledExactlyOnceWith(2000);
                expect(getInstrumentListeners(signal)).toHaveLength(0);
                expect(exit).not.toHaveBeenCalled();
            },
        );

        it('reports a Sentry shutdown failure without terminating the process', async () => {
            await import('src/instrument.js');

            const signal = 'SIGTERM',
                error = new Error('Sentry close failed.'),
                logError = vi.spyOn(NestLogger.prototype, 'error').mockImplementation(() => undefined),
                failedShutdown = Promise.reject(error);

            close.mockReturnValueOnce(failedShutdown);

            for (const listener of getInstrumentListeners(signal)) {
                listener(signal);
            }

            await failedShutdown.catch(() => undefined);

            await vi.waitFor(() => {
                expect(logError).toHaveBeenCalledExactlyOnceWith({
                    message: 'Error shutting down Sentry SDK',
                    error,
                    class: 'instrument.ts',
                    method: 'handleShutdown',
                });
            });
            expect(exit).not.toHaveBeenCalled();
        });
    });
});
