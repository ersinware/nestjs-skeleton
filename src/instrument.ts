/**
 * @file instrument.ts
 * @description Initializes the Sentry SDK. Imported at the top of `main.ts`, before any other module loads, so its error hooks exist ahead of all application code.
 */

import * as Sentry from '@sentry/nestjs';
import { ENV } from 'src/core/config';
import { ExceptionTrackerEnvironment } from 'src/core/observability/exception-tracker';
import type { LogPayload } from 'src/core/observability/logger';

const SENTRY_DSN = process.env[ENV.SENTRY_DSN],
    SENTRY_ENVIRONMENT = process.env[ENV.SENTRY_ENVIRONMENT];

/**
 * Maximum time in milliseconds to wait for Sentry to flush queued events on shutdown.
 */
const SENTRY_CLOSE_TIMEOUT_MS = 2000;

// Interpret-only, fail safe: this runs before the DI container exists, so it validates nothing —
// a missing or unrecognized value skips the init, and boot validation rejects the process moments
// later with the operator-facing report.
if (
    SENTRY_DSN &&
    SENTRY_ENVIRONMENT &&
    Object.values(ExceptionTrackerEnvironment).includes(SENTRY_ENVIRONMENT as ExceptionTrackerEnvironment)
) {
    Sentry.init({
        dsn: SENTRY_DSN,
        environment: SENTRY_ENVIRONMENT,
        // Sentry is the exception tracker only: tracing belongs to the OTel SDK in `tracing.ts`.
        // Left on, Sentry registers its own tracer provider first — sampling nothing, since no
        // `tracesSampleRate` is set — and the OTLP exporter never sees a span. `tracing.ts` keeps
        // Sentry's request isolation by installing its context manager.
        skipOpenTelemetrySetup: true,
    });

    /**
     * Flushes unsent exceptions on a termination signal. Flush-only by design: process termination
     * belongs to Nest's shutdown hooks, and exiting here would cut that cleanup mid-flight.
     */
    function handleShutdown() {
        void Sentry.close(SENTRY_CLOSE_TIMEOUT_MS).catch(async (error: unknown) => {
            // Defer loading Nest to the shutdown path so OTel can instrument application imports.
            const { Logger } = await import('@nestjs/common');
            new Logger('Sentry').error(
                createLogPayload({
                    message: 'Error shutting down Sentry SDK',
                    error,
                }),
            );
        });
    }

    /**
     * Identifies diagnostics from the Sentry shutdown hook.
     *
     * @param logPayload Message and diagnostic fields
     * @returns The telemetry log payload
     */
    function createLogPayload(logPayload: Required<Pick<LogPayload, 'message' | 'error'>>): LogPayload {
        return { ...logPayload, class: 'instrument.ts', method: handleShutdown.name };
    }

    // `once`, not `on`: Nest's shutdown hooks re-raise the signal after cleanup so the process
    // terminates with the default behavior — a persistent listener here would swallow that second
    // signal and keep the process alive forever.
    process.once('SIGTERM', handleShutdown);
    process.once('SIGINT', handleShutdown);
}
