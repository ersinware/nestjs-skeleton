/**
 * @file module.spec.ts
 * @description Verifies upload token signing and shutdown of the storage client.
 */

import type { S3Client } from '@aws-sdk/client-s3';
import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { ENV } from 'src/core/config';
import type { ITokenPort } from 'src/core/security/token';
import { StorageModule } from 'src/core/storage/module';
import { StorageClientModule } from 'src/core/storage/storage-client.module';
import { TOKEN_S3_CLIENT } from 'src/core/storage/storage-client.token';
import { TOKEN_UPLOAD_TOKEN_PORT } from 'src/core/storage/upload-token';
import { describe, expect, it, vi } from 'vitest';

describe('StorageModule', () => {
    it('exports an upload token port that signs with the configured upload secret', async () => {
        const uploadSecret = 'upload-proof-test-key-'.repeat(2),
            tokenType = 'upload-proof',
            consumerToken = Symbol(),
            module = await Test.createTestingModule({
                imports: [
                    ConfigModule.forRoot({
                        isGlobal: true,
                        ignoreEnvFile: true,
                        skipProcessEnv: true,
                        validatePredefined: false,
                        load: [
                            () => ({
                                [ENV.JWT_UPLOAD_SECRET]: uploadSecret,
                                [ENV.JWT_ACCESS_SECRET]: 'access-token-test-key-'.repeat(2),
                                [ENV.STORAGE_BUCKET]: 'test-uploads',
                            }),
                        ],
                    }),
                    StorageModule,
                ],
                providers: [{ provide: consumerToken, useExisting: TOKEN_UPLOAD_TOKEN_PORT }],
            })
                .overrideProvider(TOKEN_S3_CLIENT)
                .useValue({ destroy: () => {} })
                .compile();

        try {
            await expect(
                new JwtService().verifyAsync(
                    await module.get<ITokenPort<typeof tokenType>>(consumerToken).sign(tokenType, {}),
                    { secret: uploadSecret, algorithms: ['HS256'] },
                ),
            ).resolves.toMatchObject({ type: tokenType });
        } finally {
            await module.close();
        }
    });
});

describe('StorageClientModule', () => {
    it('destroys the S3 client when Nest closes the module', async () => {
        const destroy = vi.fn<S3Client['destroy']>(),
            module = await Test.createTestingModule({ imports: [StorageClientModule] })
                .overrideProvider(TOKEN_S3_CLIENT)
                .useValue({ destroy } satisfies Pick<S3Client, 'destroy'>)
                .compile();

        await module.close();

        expect(destroy).toHaveBeenCalledExactlyOnceWith();
    });
});
