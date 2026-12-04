/**
 * @file s3-storage-health.adapter.ts
 * @description Checks bucket access through the configured server-side S3 client.
 */

import { HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ENV } from 'src/core/config';
import { ConnectionLogMessage, TOKEN_LOGGER_PORT, type ILoggerPort } from 'src/core/observability/logger';
import type { IStorageHealthPort } from 'src/core/storage/port/storage-health.port';
import { TOKEN_S3_CLIENT } from 'src/core/storage/storage-client.token';
import { isStorageUnavailable } from 'src/core/storage/storage-error.util';

/**
 * Checks the same bucket and client used by server-side storage operations.
 */
@Injectable()
export class S3StorageHealthAdapter implements IStorageHealthPort {
    /**
     * Whether the probe has logged an outage that is still open.
     */
    private isDown = false;

    /**
     * Bucket verified by the diagnostic probe.
     */
    private readonly bucket: string;

    /**
     * Retains the configured client and bucket probe settings.
     *
     * @param client Server-side S3 client.
     * @param configService Source of the bucket setting.
     * @param logger Records probe outage transitions.
     */
    constructor(
        @Inject(TOKEN_S3_CLIENT) private readonly client: S3Client,
        configService: ConfigService,
        @Inject(TOKEN_LOGGER_PORT) private readonly logger: ILoggerPort,
    ) {
        this.bucket = configService.getOrThrow<string>(ENV.STORAGE_BUCKET);
    }

    /**
     * Verifies access to the configured bucket.
     */
    async ping() {
        try {
            await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
        } catch (error) {
            if (this.isDown || !isStorageUnavailable(error)) {
                throw error;
            }

            this.isDown = true;
            this.logger.warn({
                class: this.constructor.name,
                method: this.ping.name,
                message: ConnectionLogMessage.LOST,
                error,
            });

            throw error;
        }

        if (!this.isDown) {
            return;
        }

        this.isDown = false;
        this.logger.info({
            class: this.constructor.name,
            method: this.ping.name,
            message: ConnectionLogMessage.RESTORED,
        });
    }
}
