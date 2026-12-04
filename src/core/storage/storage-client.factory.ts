/**
 * @file storage-client.factory.ts
 * @description Configures a server-side S3 client.
 */

import { S3Client } from '@aws-sdk/client-s3';
import type { ConfigService } from '@nestjs/config';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { ENV } from 'src/core/config';

/**
 * Creates a fresh S3 operations and signing client.
 *
 * @param configService Validated application configuration.
 * @returns The configured S3 client owned by the caller.
 */
export function createS3Client(configService: ConfigService): S3Client {
    const endpoint = configService.get<string>(ENV.STORAGE_ENDPOINT);

    return new S3Client({
        region: configService.getOrThrow<string>(ENV.STORAGE_REGION),
        forcePathStyle: Boolean(endpoint),
        // The browser owns PUT bytes; the server cannot precompute their checksum while presigning.
        requestChecksumCalculation: 'WHEN_REQUIRED',
        requestHandler: new NodeHttpHandler({
            connectionTimeout: configService.getOrThrow<number>(ENV.STORAGE_CONNECT_TIMEOUT) * 1000,
            requestTimeout: configService.getOrThrow<number>(ENV.STORAGE_REQUEST_TIMEOUT) * 1000,
            throwOnRequestTimeout: true,
        }),
        ...(endpoint && { endpoint }),
    });
}
