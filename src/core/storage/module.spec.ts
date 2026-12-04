/**
 * @file module.spec.ts
 * @description Verifies upload token signing and shutdown of the storage client.
 */

import type { S3Client } from '@aws-sdk/client-s3';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { TestingModule } from '@nestjs/testing';
import { ENV } from 'src/core/config';
import type { ITokenPort } from 'src/core/security/token';
import { StorageModule } from 'src/core/storage/module';
import { StorageClientModule } from 'src/core/storage/storage-client.module';
import { TOKEN_S3_CLIENT } from 'src/core/storage/storage-client.token';
import { TOKEN_UPLOAD_TOKEN_PORT } from 'src/core/storage/upload-token';
import { createTestConfigModule, createTestModule } from 'test/shared/test-module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('StorageModule', () => {
    const /**
         * JWT discriminator expected by the upload workflow.
         */
        tokenType = 'upload-proof',
        /**
         * Resolves the exported port through an importing consumer.
         */
        consumerToken = Symbol();

    /**
     * Owns the module used to resolve the exported port.
     */
    let module: TestingModule;

    beforeEach(async () => {
        module = await createTestModule({
            imports: [createTestConfigModule(), StorageModule],
            providers: [{ provide: consumerToken, useExisting: TOKEN_UPLOAD_TOKEN_PORT }],
            providerOverrides: [
                { provide: TOKEN_S3_CLIENT, useValue: { destroy: () => {} } satisfies Pick<S3Client, 'destroy'> },
            ],
            init: false,
        });
    });

    afterEach(async () => {
        await module?.close();
    });

    it('exports an upload token port that signs with the configured upload secret', async () => {
        await expect(
            new JwtService().verifyAsync(
                await module.get<ITokenPort<typeof tokenType>>(consumerToken).sign(tokenType, {}),
                {
                    secret: module.get(ConfigService).getOrThrow<string>(ENV.JWT_UPLOAD_SECRET),
                    algorithms: ['HS256'],
                },
            ),
        ).resolves.toMatchObject({ type: tokenType });
    });
});

describe('StorageClientModule', () => {
    it('destroys the S3 client when Nest closes the module', async () => {
        const destroy = vi.fn<S3Client['destroy']>(),
            module = await createTestModule({
                imports: [createTestConfigModule(), StorageClientModule],
                providerOverrides: [
                    { provide: TOKEN_S3_CLIENT, useValue: { destroy } satisfies Pick<S3Client, 'destroy'> },
                ],
                init: false,
            });

        await module.close();

        expect(destroy).toHaveBeenCalledExactlyOnceWith();
    });
});
