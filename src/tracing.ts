/**
 * @file tracing.ts
 * @description Initializes the OpenTelemetry SDK (traces, metrics, host metrics). Imported at the top of `main.ts`, before the modules its auto-instrumentation patches at require-time.
 */

import { FastifyOtelInstrumentation } from '@fastify/otel';
import { metrics } from '@opentelemetry/api';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { HostMetrics } from '@opentelemetry/host-metrics';
import { AggregationTemporality, InstrumentType, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { SentryContextManager } from '@sentry/nestjs';
import {
    ACTIVE_VERSIONS,
    ENV,
    Environment,
    GLOBAL_PREFIX,
    ROUTE_DOCS,
    ROUTE_HEALTH,
    RUNTIME_FLAG,
    VERSION_PREFIX,
} from 'src/core/config';
import type { LogPayload } from 'src/core/observability/logger';

/**
 * Exports observable gauges only when they record a measurement during collection.
 */
class ApplicationMetricExporter extends OTLPMetricExporter {
    /**
     * Prevents the SDK from carrying forward skipped gauge observations.
     *
     * @param instrumentType Instrument being collected
     * @returns Temporality used by the metric reader
     */
    override selectAggregationTemporality(instrumentType: InstrumentType): AggregationTemporality {
        if (instrumentType === InstrumentType.OBSERVABLE_GAUGE) {
            return AggregationTemporality.DELTA;
        }

        return super.selectAggregationTemporality(instrumentType);
    }
}

/**
 * Route prefixes whose per-request traces add high-frequency noise without diagnostic value
 * (liveness/readiness probes and API docs), mirroring the HTTP logger exclusions.
 */
const EXCLUDED_TELEMETRY_PREFIXES: readonly string[] = [
    `/${GLOBAL_PREFIX}/${ROUTE_HEALTH}`,
    ...ACTIVE_VERSIONS.map((version) => `/${GLOBAL_PREFIX}/${VERSION_PREFIX}${version}/${ROUTE_DOCS}`),
];

/**
 * Checks whether a request URL or Fastify route path should be excluded from tracing.
 *
 * @param url Request URL or Fastify route path
 * @returns Whether tracing should be suppressed for this path
 */
function isTelemetryExcludedPath(url: string | undefined): boolean {
    if (!url) {
        return false;
    }

    const [pathname] = url.split('?', 1);
    if (!pathname) {
        return false;
    }

    return EXCLUDED_TELEMETRY_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

if (
    process.env[ENV.OTEL_SDK_DISABLED] !== 'true' &&
    process.env[ENV.NODE_ENV] !== Environment.TEST &&
    !process.env[RUNTIME_FLAG.VITEST] &&
    process.env[RUNTIME_FLAG.CI] !== 'true'
) {
    // OTEL_NODE_RESOURCE_DETECTORS includes serviceinstance last: a fresh UUID distinguishes
    // each process lifetime without losing environment, host, or process attributes.
    // Without sampler env overrides, the SDK defaults to parentbased_always_on:
    // retain all root traces for forwarding to Grafana Cloud and honor parent decisions.
    const otelSDK = new NodeSDK({
        // Sentry's AsyncLocalStorage manager, so each request's Sentry scope (request data on a
        // captured exception) follows the OTel context that this SDK owns (`instrument.ts`).
        contextManager: new SentryContextManager(),
        traceExporter: new OTLPTraceExporter(),
        metricReader: new PeriodicExportingMetricReader({
            exporter: new ApplicationMetricExporter(),
            exportIntervalMillis: 60000,
        }),
        instrumentations: [
            // Fastify's own instrumentation: names the request span after the matched route and sets
            // `http.route`, which the generic HTTP instrumentation cannot know. Hook spans stay off —
            // one per lifecycle hook would bury the trace; the route-handler span it always emits is
            // the price of the route name.
            new FastifyOtelInstrumentation({
                registerOnInitialization: true,
                instrumentHooks: false,
                ignorePaths: ({ url }) => isTelemetryExcludedPath(url),
            }),
            getNodeAutoInstrumentations({
                // fs, net and dns produce a span per syscall/lookup: noise with no decision behind it.
                '@opentelemetry/instrumentation-fs': { enabled: false },
                '@opentelemetry/instrumentation-net': { enabled: false },
                '@opentelemetry/instrumentation-dns': { enabled: false },
                // Health probes (ALB every 10s, ECS every 20s) and API docs add high-volume noise without
                // diagnostic value; suppressTracing also prevents downstream Fastify/NestJS/DB spans.
                '@opentelemetry/instrumentation-http': {
                    ignoreIncomingRequestHook: (req) => isTelemetryExcludedPath(req.url),
                },
                // Idle pg-boss polling has no parent span; keep PostgreSQL spans inside request and
                // use-case traces without creating standalone traces for every pool checkout.
                '@opentelemetry/instrumentation-pg': { requireParentSpan: true },
                '@opentelemetry/instrumentation-pino': {
                    logKeys: {
                        traceId: 'traceId',
                        spanId: 'spanId',
                        traceFlags: 'traceFlags',
                    },
                },
            }),
        ],
    });

    /**
     * Flushes unsent telemetry on a termination signal. Flush-only by design: process termination
     * belongs to Nest's shutdown hooks, and exiting here would cut that cleanup mid-flight.
     */
    function handleShutdown() {
        void otelSDK.shutdown().catch(async (error: unknown) => {
            // Defer loading Nest to the shutdown path so the SDK can instrument application imports.
            const { Logger } = await import('@nestjs/common');
            new Logger('OpenTelemetry').error(
                createLogPayload({
                    message: 'Error shutting down OpenTelemetry SDK',
                    error,
                }),
            );
        });
    }

    /**
     * Identifies diagnostics from the OpenTelemetry shutdown hook.
     *
     * @param logPayload Message and diagnostic fields
     * @returns The telemetry log payload
     */
    function createLogPayload(logPayload: Required<Pick<LogPayload, 'message' | 'error'>>): LogPayload {
        return { ...logPayload, class: 'tracing.ts', method: handleShutdown.name };
    }

    // `once`, not `on`: Nest's shutdown hooks re-raise the signal after cleanup so the process
    // terminates with the default behavior — a persistent listener here would swallow that second
    // signal and keep the process alive forever.
    process.once('SIGTERM', handleShutdown);
    process.once('SIGINT', handleShutdown);

    otelSDK.start();

    new HostMetrics({
        meterProvider: metrics.getMeterProvider(),
        name: 'nestjs-host-metrics',
    }).start();
}
