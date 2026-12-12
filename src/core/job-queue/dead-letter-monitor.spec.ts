/**
 * @file dead-letter-monitor.spec.ts
 * @description Verifies opt-in DLQ monitoring, cached observations, and sampler lifecycle.
 */

import { ConfigService } from '@nestjs/config';
import { metrics } from '@opentelemetry/api';
import { AggregationTemporality, MeterProvider, MetricReader } from '@opentelemetry/sdk-metrics';
import { ENV } from 'src/core/config';
import { DeadLetterMonitor } from 'src/core/job-queue/dead-letter-monitor';
import type { IJobQueueDeadLetterMetricsPort } from 'src/core/job-queue/port/job-queue-dead-letter-metrics.port';
import type { IErrorReporterPort } from 'src/core/observability/error-reporter';
import type { ILoggerPort } from 'src/core/observability/logger';
import { DependencyUnavailableException } from 'src/shared/exception';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

/**
 * Collects actual SDK observations without a periodic exporter or network access.
 */
class SnapshotReader extends MetricReader {
    /**
     * Nothing is buffered outside the SDK.
     */
    protected async onForceFlush(): Promise<void> {}

    /**
     * No external resources are owned by this reader.
     */
    protected async onShutdown(): Promise<void> {}
}

describe('DeadLetterMonitor', () => {
    let /**
         * Reader that collects the current observable gauges.
         */
        reader: SnapshotReader,
        /**
         * Provider owning the in-memory reader.
         */
        provider: MeterProvider,
        /**
         * Captures whether the monitor asks for a telemetry meter.
         */
        getMeter: Mock<typeof metrics.getMeter>,
        /**
         * Queue counters returned by the metrics adapter.
         */
        port: Readonly<
            Record<
                keyof IJobQueueDeadLetterMetricsPort,
                Mock<IJobQueueDeadLetterMetricsPort['getDeadLetterReadyCount']>
            >
        >,
        /**
         * Reporter for unexpected sampling failures.
         */
        report: Mock<IErrorReporterPort['report']>,
        /**
         * Logger for outage and recovery transitions.
         */
        logger: Readonly<Record<keyof ILoggerPort, Mock<ILoggerPort['warn']>>>,
        /**
         * Monitor to stop after each scenario.
         */
        monitor: DeadLetterMonitor | undefined;

    /**
     * Creates a monitor with explicitly assigned instance responsibility.
     *
     * @param enabled Whether this instance should monitor the shared DLQ
     * @returns The configured monitor
     */
    function createMonitor(enabled: boolean): DeadLetterMonitor {
        return new DeadLetterMonitor(
            new ConfigService({
                [ENV.JOB_QUEUE_DLQ_MONITOR_ENABLED]: enabled,
            }),
            port,
            { report },
            logger,
        );
    }

    /**
     * Reads the same observable instruments used by the periodic exporter.
     *
     * @returns Gauge names and their recorded values
     */
    async function observe(): Promise<Readonly<Record<string, unknown>>> {
        const { resourceMetrics, errors } = await reader.collect();

        expect(errors).toEqual([]);

        return Object.fromEntries(
            resourceMetrics.scopeMetrics.flatMap((scope) =>
                scope.metrics.flatMap((metric) =>
                    metric.dataPoints.map((point) => [metric.descriptor.name, 'value' in point ? point.value : null]),
                ),
            ),
        );
    }

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-09-21T00:00:00Z'));
        // Match the production exporter's temporality for observable gauges.
        reader = new SnapshotReader({ aggregationTemporalitySelector: () => AggregationTemporality.DELTA });
        provider = new MeterProvider({ readers: [reader] });
        getMeter = vi.spyOn(metrics, 'getMeter').mockReturnValue(provider.getMeter('monitor-test'));
        port = {
            getDeadLetterReadyCount: vi
                .fn<IJobQueueDeadLetterMetricsPort['getDeadLetterReadyCount']>()
                .mockResolvedValue(2),
            getDeadLetterRedriveFailedCount: vi
                .fn<IJobQueueDeadLetterMetricsPort['getDeadLetterRedriveFailedCount']>()
                .mockResolvedValue(1),
        };
        report = vi.fn<IErrorReporterPort['report']>();
        logger = {
            info: vi.fn<ILoggerPort['info']>(),
            warn: vi.fn<ILoggerPort['warn']>(),
            error: vi.fn<ILoggerPort['error']>(),
        };
        monitor = undefined;
    });

    afterEach(async () => {
        try {
            await monitor?.onModuleDestroy();
            await provider.shutdown();
        } finally {
            vi.useRealTimers();
        }
    });

    it('allocates no telemetry resources and performs no reads on a disabled instance', async () => {
        monitor = createMonitor(false);
        await monitor.onApplicationBootstrap();
        await vi.advanceTimersByTimeAsync(180_000);

        expect(getMeter).not.toHaveBeenCalled();
        expect(await observe()).toEqual({});
        expect(port.getDeadLetterReadyCount).not.toHaveBeenCalled();
        expect(port.getDeadLetterRedriveFailedCount).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('samples immediately and serves cached gauges without reading during collection', async () => {
        monitor = createMonitor(true);
        await monitor.onApplicationBootstrap();

        const snapshot = {
            job_queue_dlq_ready_count: 2,
            job_queue_redrive_failed_count: 1,
        } as const;

        expect(await observe()).toEqual(snapshot);

        await vi.advanceTimersByTimeAsync(59_999);

        expect(await observe()).toEqual(snapshot);
        expect(port.getDeadLetterReadyCount).toHaveBeenCalledTimes(1);
        expect(port.getDeadLetterRedriveFailedCount).toHaveBeenCalledTimes(1);

        port.getDeadLetterReadyCount.mockResolvedValueOnce(5);
        await vi.advanceTimersByTimeAsync(1);

        expect(await observe()).toEqual({
            job_queue_dlq_ready_count: 5,
            job_queue_redrive_failed_count: 1,
        });
        expect(port.getDeadLetterReadyCount).toHaveBeenCalledTimes(2);

        await monitor.onModuleDestroy();
        monitor = undefined;
        await vi.advanceTimersByTimeAsync(120_000);

        expect(port.getDeadLetterReadyCount).toHaveBeenCalledTimes(2);
    });

    it('unregisters its gauges and waits for an active sample without scheduling another', async () => {
        let finishRead!: (count: number) => void;

        monitor = createMonitor(true);
        await monitor.onApplicationBootstrap();
        port.getDeadLetterReadyCount.mockReturnValueOnce(
            new Promise<number>((resolve) => {
                finishRead = resolve;
            }),
        );
        await vi.advanceTimersByTimeAsync(60_000);

        const onShutdown = vi.fn<() => void>(),
            shutdown = monitor.onModuleDestroy().then(onShutdown);

        try {
            await vi.advanceTimersByTimeAsync(0);

            expect(port.getDeadLetterReadyCount).toHaveBeenCalledTimes(2);
            expect(onShutdown).not.toHaveBeenCalled();
            expect(await observe()).toStrictEqual({});
        } finally {
            finishRead(5);
            await shutdown;
            monitor = undefined;
        }

        expect(vi.getTimerCount()).toBe(0);

        await vi.advanceTimersByTimeAsync(60_000);
        expect(port.getDeadLetterReadyCount).toHaveBeenCalledTimes(2);
    });

    it('waits a full minute after a slow sample completes before starting another', async () => {
        let finishRead!: (count: number) => void;

        monitor = createMonitor(true);
        await monitor.onApplicationBootstrap();

        port.getDeadLetterReadyCount.mockReturnValueOnce(
            new Promise<number>((resolve) => {
                finishRead = resolve;
            }),
        );

        try {
            await vi.advanceTimersByTimeAsync(60_000);

            expect(port.getDeadLetterReadyCount).toHaveBeenCalledTimes(2);

            await vi.advanceTimersByTimeAsync(60_000);

            expect(port.getDeadLetterReadyCount).toHaveBeenCalledTimes(2);
        } finally {
            finishRead(5);
        }

        await vi.advanceTimersByTimeAsync(0);

        expect(await observe()).toStrictEqual({
            job_queue_dlq_ready_count: 5,
            job_queue_redrive_failed_count: 1,
        });

        await vi.advanceTimersByTimeAsync(59_999);

        expect(port.getDeadLetterReadyCount).toHaveBeenCalledTimes(2);

        await vi.advanceTimersByTimeAsync(1);

        expect(port.getDeadLetterReadyCount).toHaveBeenCalledTimes(3);
        expect(port.getDeadLetterRedriveFailedCount).toHaveBeenCalledTimes(3);
    });

    it('omits both gauges during failures and publishes the next complete sample', async () => {
        monitor = createMonitor(true);
        await monitor.onApplicationBootstrap();

        expect(await observe()).toEqual({
            job_queue_dlq_ready_count: 2,
            job_queue_redrive_failed_count: 1,
        });

        port.getDeadLetterReadyCount.mockRejectedValue(new DependencyUnavailableException());
        port.getDeadLetterRedriveFailedCount.mockResolvedValue(9);

        await vi.advanceTimersByTimeAsync(120_000);

        expect(await observe()).toEqual({});
        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(report).not.toHaveBeenCalled();

        port.getDeadLetterReadyCount.mockResolvedValue(0);
        await vi.advanceTimersByTimeAsync(60_000);

        expect(await observe()).toEqual({
            job_queue_dlq_ready_count: 0,
            job_queue_redrive_failed_count: 9,
        });
        expect(logger.info).toHaveBeenCalledTimes(1);
    });

    it('omits gauges before the first successful sample and reports an unexpected outage once', async () => {
        const error = new Error('Intentional sample failure.');
        port.getDeadLetterReadyCount.mockRejectedValue(error);

        monitor = createMonitor(true);
        await monitor.onApplicationBootstrap();

        expect(await observe()).toEqual({});
        expect(report).toHaveBeenCalledWith(error, {
            class: DeadLetterMonitor.name,
            method: 'refresh',
        });

        await vi.advanceTimersByTimeAsync(60_000);

        expect(report).toHaveBeenCalledTimes(1);

        port.getDeadLetterReadyCount.mockResolvedValue(2);
        await vi.advanceTimersByTimeAsync(60_000);

        expect(await observe()).toEqual({
            job_queue_dlq_ready_count: 2,
            job_queue_redrive_failed_count: 1,
        });
        expect(logger.info).toHaveBeenCalledTimes(1);
    });

    it('continues sampling when the outage reporter throws', async () => {
        const error = new Error('Sample failed.');
        port.getDeadLetterReadyCount.mockRejectedValueOnce(error);
        report.mockImplementationOnce(() => {
            throw new Error('Reporter failed.');
        });
        monitor = createMonitor(true);

        await monitor.onApplicationBootstrap();

        expect(await observe()).toEqual({});

        await vi.advanceTimersByTimeAsync(60_000);

        expect(await observe()).toEqual({
            job_queue_dlq_ready_count: 2,
            job_queue_redrive_failed_count: 1,
        });
    });
});
