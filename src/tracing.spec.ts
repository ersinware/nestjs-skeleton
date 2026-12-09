/**
 * @file tracing.spec.ts
 * @description Verifies when OpenTelemetry starts and how it responds to shutdown signals.
 */

import { Logger as NestLogger } from '@nestjs/common';
import type { HostMetrics } from '@opentelemetry/host-metrics';
import type { NodeSDK } from '@opentelemetry/sdk-node';
import 'reflect-metadata';
import { ENV, Environment, RUNTIME_FLAG } from 'src/core/config';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from 'vitest';

describe('OpenTelemetry instrumentation', () => {
    /**
     * Termination signals shared by OpenTelemetry and the application's shutdown hooks.
     */
    const terminationSignals = ['SIGTERM', 'SIGINT'] as const;

    let /**
         * Existing listeners to leave alone when invoking and removing tracing listeners.
         */
        originalListeners: ReadonlySet<ReturnType<typeof process.rawListeners>[number]>,
        /**
         * Records SDK startup without installing global instrumentation or exporters.
         */
        startSdk: Mock<NodeSDK['start']>,
        /**
         * Records the request to flush and stop the SDK.
         */
        shutdownSdk: Mock<NodeSDK['shutdown']>,
        /**
         * Records the start of host metrics collection without collecting metrics.
         */
        startHostMetrics: Mock<HostMetrics['start']>;

    /**
     * Selects the listeners added by the tracing import, retaining Node's one-shot wrappers.
     *
     * @param signal The signal whose listeners are inspected.
     * @returns The listeners added during this test for the signal.
     */
    function getTracingListeners(
        signal: (typeof terminationSignals)[number],
    ): readonly ReturnType<typeof process.rawListeners>[number][] {
        return process.rawListeners(signal).filter((listener) => !originalListeners.has(listener));
    }

    beforeEach(() => {
        vi.resetModules();
        originalListeners = new Set(terminationSignals.flatMap((signal) => process.rawListeners(signal)));
        startSdk = vi.fn<NodeSDK['start']>();
        shutdownSdk = vi.fn<NodeSDK['shutdown']>().mockResolvedValue(undefined);
        startHostMetrics = vi.fn<HostMetrics['start']>();

        vi.doMock('@opentelemetry/sdk-node', () => ({
            NodeSDK: class {
                readonly start = startSdk;
                readonly shutdown = shutdownSdk;
            },
        }));
        vi.doMock('@opentelemetry/host-metrics', () => ({
            HostMetrics: class {
                readonly start = startHostMetrics;
            },
        }));

        vi.stubEnv(ENV.OTEL_SDK_DISABLED, 'false');
        vi.stubEnv(ENV.NODE_ENV, Environment.PRODUCTION);
        vi.stubEnv(RUNTIME_FLAG.VITEST, undefined);
        vi.stubEnv(RUNTIME_FLAG.CI, 'false');
    });

    afterEach(() => {
        for (const signal of terminationSignals) {
            for (const listener of getTracingListeners(signal)) {
                process.removeListener(signal, listener);
            }
        }

        vi.unstubAllEnvs();
        vi.doUnmock('@opentelemetry/sdk-node');
        vi.doUnmock('@opentelemetry/host-metrics');
    });

    it.each([
        [ENV.OTEL_SDK_DISABLED, 'true'],
        [ENV.NODE_ENV, Environment.TEST],
        [RUNTIME_FLAG.VITEST, 'true'],
        [RUNTIME_FLAG.CI, 'true'],
    ])('skips telemetry startup when %s is %s', async (key, value) => {
        vi.stubEnv(key, value);

        await import('src/tracing.js');

        expect(startSdk).not.toHaveBeenCalled();
        expect(startHostMetrics).not.toHaveBeenCalled();
        expect(terminationSignals.flatMap(getTracingListeners)).toHaveLength(0);
    });

    it('starts the SDK before collecting host metrics when telemetry is enabled', async () => {
        await import('src/tracing.js');

        expect(startSdk).toHaveBeenCalledOnce();
        expect(startHostMetrics).toHaveBeenCalledOnce();
        expect(startSdk).toHaveBeenCalledBefore(startHostMetrics);
    });

    describe('shutdown', () => {
        /**
         * Detects attempts to terminate the process from a telemetry shutdown handler.
         */
        let exit: MockInstance<typeof process.exit>;

        beforeEach(() => {
            exit = vi.spyOn(process, 'exit').mockImplementation(() => {
                throw new Error('OpenTelemetry shutdown must leave process termination to the application.');
            });
        });

        it.each(terminationSignals)('shuts down the SDK on %s and removes the listener', async (signal) => {
            await import('src/tracing.js');

            for (const listener of getTracingListeners(signal)) {
                listener(signal);
            }

            expect(shutdownSdk).toHaveBeenCalledOnce();
            expect(getTracingListeners(signal)).toHaveLength(0);
            expect(exit).not.toHaveBeenCalled();
        });

        it('reports an SDK shutdown failure without terminating the process', async () => {
            const error = new Error('SDK shutdown failed.'),
                logError = vi.spyOn(NestLogger.prototype, 'error').mockImplementation(() => undefined);

            await import('src/tracing.js');

            const failedShutdown = Promise.reject(error);
            shutdownSdk.mockReturnValueOnce(failedShutdown);

            for (const listener of getTracingListeners('SIGTERM')) {
                listener('SIGTERM');
            }
            await failedShutdown.catch(() => undefined);

            await vi.waitFor(() => {
                expect(logError).toHaveBeenCalledExactlyOnceWith({
                    message: 'Error shutting down OpenTelemetry SDK',
                    error,
                    class: 'tracing.ts',
                    method: 'handleShutdown',
                });
            });
            expect(exit).not.toHaveBeenCalled();
        });
    });
});
