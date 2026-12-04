/**
 * @file storage.cleaner.ts
 * @description Removes objects and incomplete uploads from the dedicated test bucket.
 */

import {
    AbortMultipartUploadCommand,
    DeleteObjectCommand,
    ListMultipartUploadsCommand,
    ListObjectsV2Command,
    type S3Client,
} from '@aws-sdk/client-s3';
import type { ConfigService } from '@nestjs/config';
import { ENV } from 'src/core/config';
import { createS3Client } from 'src/core/storage/storage-client.factory';

/**
 * Owns the S3 client used to clear the dedicated test bucket.
 */
export class StorageCleaner {
    /**
     * Bucket dedicated to the E2E suite.
     */
    private readonly bucket: string;

    /**
     * S3 client dedicated to bucket cleanup.
     */
    private readonly client: S3Client;

    /**
     * Configures the S3 client for the dedicated test endpoint.
     *
     * @param config Validated configuration for the test stack.
     * @throws {Error} If the storage endpoint is missing.
     */
    constructor(config: ConfigService) {
        if (!config.get<string>(ENV.STORAGE_ENDPOINT)) {
            throw new Error('Test storage cleanup requires an explicit storage endpoint.');
        }

        this.bucket = config.getOrThrow<string>(ENV.STORAGE_BUCKET);
        this.client = createS3Client(config);
    }

    /**
     * Removes test objects and incomplete uploads, including uploads whose create response was lost.
     *
     * @throws {Error} If a storage listing request fails.
     * @throws {AggregateError} If a listed item has an invalid identity or cannot be removed.
     */
    async clean() {
        // Refetch the first page after removals so a listing cursor never crosses deleted entries.
        while (true) {
            const { Uploads = [], IsTruncated } = await this.client.send(
                    new ListMultipartUploadsCommand({ Bucket: this.bucket }),
                ),
                results = await Promise.allSettled(
                    Uploads.map(async ({ Key, UploadId }) => {
                        if (!Key || !UploadId) {
                            throw new Error('S3 returned an invalid multipart upload identity.');
                        }

                        await this.client.send(new AbortMultipartUploadCommand({ Bucket: this.bucket, Key, UploadId }));
                    }),
                ),
                errors = results
                    .filter((result) => result.status === 'rejected')
                    .map((result) => result.reason as unknown);

            if (errors.length > 0) {
                throw new AggregateError(errors, 'Test multipart upload cleanup failed.');
            }

            if (!IsTruncated) {
                break;
            }
        }

        while (true) {
            const { Contents = [], IsTruncated } = await this.client.send(
                    new ListObjectsV2Command({ Bucket: this.bucket }),
                ),
                results = await Promise.allSettled(
                    Contents.map(async ({ Key }) => {
                        if (!Key) {
                            throw new Error('S3 returned an invalid object identity.');
                        }

                        await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key }));
                    }),
                ),
                errors = results
                    .filter((result) => result.status === 'rejected')
                    .map((result) => result.reason as unknown);

            if (errors.length > 0) {
                throw new AggregateError(errors, 'Test storage object cleanup failed.');
            }

            if (!IsTruncated) {
                break;
            }
        }
    }

    /**
     * Releases the S3 client at suite teardown.
     */
    async close() {
        this.client.destroy();
        await Promise.resolve();
    }
}
