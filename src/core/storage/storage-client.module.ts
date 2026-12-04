/**
 * @file storage-client.module.ts
 * @description Configures and owns the server-side S3 client.
 */

import { S3Client } from '@aws-sdk/client-s3';
import { Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createS3Client } from 'src/core/storage/storage-client.factory';
import { TOKEN_S3_CLIENT } from 'src/core/storage/storage-client.token';

/**
 * Owns the configured S3 client's lifetime.
 */
@Module({
    providers: [
        {
            provide: TOKEN_S3_CLIENT,
            inject: [ConfigService],
            useFactory: createS3Client,
        },
    ],
    exports: [TOKEN_S3_CLIENT],
})
export class StorageClientModule implements OnApplicationShutdown {
    /**
     * Retains the client for shutdown.
     *
     * @param client S3 operations and signing client.
     */
    constructor(@Inject(TOKEN_S3_CLIENT) private readonly client: S3Client) {}

    /**
     * Releases the S3 client.
     */
    onApplicationShutdown() {
        this.client.destroy();
    }
}
