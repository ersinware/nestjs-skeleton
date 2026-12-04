/**
 * @file s3-storage-health.adapter.spec.ts
 * @description Verifies health probe outcomes and outage log transitions.
 */

import { S3Client } from '@aws-sdk/client-s3';
import { ConfigService } from '@nestjs/config';
import { ENV } from 'src/core/config';
import { ConnectionLogMessage, type ILoggerPort } from 'src/core/observability/logger';
import { S3StorageHealthAdapter } from 'src/core/storage/adapter/s3-storage-health.adapter';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('S3StorageHealthAdapter', () => {
    /**
     * Bucket configured for the probe.
     */
    const bucket = 'test-health-storage';

    let /**
         * Isolated SDK client that serializes the bucket probe.
         */
        client: S3Client,
        /**
         * Controls the SDK's HTTP exchange without opening a connection.
         */
        handle: Mock<S3Client['config']['requestHandler']['handle']>,
        /**
         * Captures the first failure of each outage.
         */
        warn: Mock<ILoggerPort['warn']>,
        /**
         * Captures the first successful probe after an outage.
         */
        info: Mock<ILoggerPort['info']>,
        /**
         * Tracks health transitions for the probed dependency.
         */
        adapter: S3StorageHealthAdapter;

    beforeEach(() => {
        handle = vi.fn<S3Client['config']['requestHandler']['handle']>().mockResolvedValue({
            response: { statusCode: 200, headers: {} },
        });
        client = new S3Client({
            region: 'us-east-1',
            endpoint: 'http://storage.test:8333',
            forcePathStyle: true,
            credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
            maxAttempts: 1,
            requestHandler: { handle },
        });
        warn = vi.fn<ILoggerPort['warn']>();
        info = vi.fn<ILoggerPort['info']>();
        adapter = new S3StorageHealthAdapter(client, new ConfigService({ [ENV.STORAGE_BUCKET]: bucket }), {
            warn,
            info,
            error: vi.fn<ILoggerPort['error']>(),
        });
    });

    afterEach(() => {
        client?.destroy();
    });

    it.each([403, 404])('propagates a HeadBucket HTTP %s without logging an outage', async (statusCode) => {
        handle.mockResolvedValueOnce({ response: { statusCode, headers: {} } });

        await expect(adapter.ping()).rejects.toMatchObject({ $metadata: { httpStatusCode: statusCode } });
        await expect(adapter.ping()).resolves.toBeUndefined();
        expect(warn).not.toHaveBeenCalled();
        expect(info).not.toHaveBeenCalled();
    });

    it('logs one outage across consecutive S3 throttling and service-unavailable responses', async () => {
        handle
            .mockResolvedValueOnce({ response: { statusCode: 429, headers: {} } })
            .mockResolvedValueOnce({ response: { statusCode: 503, headers: {} } });

        const throttled: unknown = await adapter.ping().catch((error: unknown) => error);

        expect(throttled).toMatchObject({ $metadata: { httpStatusCode: 429 } });
        await expect(adapter.ping()).rejects.toMatchObject({ $metadata: { httpStatusCode: 503 } });
        expect(warn).toHaveBeenCalledExactlyOnceWith({
            class: S3StorageHealthAdapter.name,
            method: 'ping',
            message: ConnectionLogMessage.LOST,
            error: throttled,
        });
        expect(info).not.toHaveBeenCalled();
    });

    it('logs recovery once and reports a later outage as a new episode', async () => {
        const error = Object.assign(new Error('Connection lost'), { code: 'ECONNRESET' });

        handle.mockRejectedValueOnce(error);

        await expect(adapter.ping()).rejects.toBe(error);
        await expect(adapter.ping()).resolves.toBeUndefined();
        await expect(adapter.ping()).resolves.toBeUndefined();

        const secondError = Object.assign(new Error('Connection still unavailable'), { code: 'ECONNREFUSED' });

        handle.mockRejectedValueOnce(secondError);

        await expect(adapter.ping()).rejects.toBe(secondError);
        expect(info).toHaveBeenCalledExactlyOnceWith({
            class: S3StorageHealthAdapter.name,
            method: 'ping',
            message: ConnectionLogMessage.RESTORED,
        });
        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenLastCalledWith({
            class: S3StorageHealthAdapter.name,
            method: 'ping',
            message: ConnectionLogMessage.LOST,
            error: secondError,
        });
    });

    it('probes the configured bucket with a HEAD request', async () => {
        await expect(adapter.ping()).resolves.toBeUndefined();
        expect(handle.mock.calls[0]?.[0]).toMatchObject({
            method: 'HEAD',
            hostname: 'storage.test',
            path: `/${bucket}/`,
        });
    });
});
