/**
 * @file module.ts
 * @description Binds the storage and upload token ports.
 */

import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ENV } from 'src/core/config';
import { JwtTokenAdapter, TokenModule, type ITokenPort } from 'src/core/security/token';
import { S3StorageAdapter } from 'src/core/storage/adapter/s3-storage.adapter';
import { TOKEN_STORAGE_PORT } from 'src/core/storage/port/storage.port';
import { StorageClientModule } from 'src/core/storage/storage-client.module';
import { TOKEN_UPLOAD_TOKEN_PORT } from 'src/core/storage/upload-token';

/**
 * Binds the storage and upload token ports.
 */
@Module({
    imports: [StorageClientModule, TokenModule],
    providers: [
        { provide: TOKEN_STORAGE_PORT, useClass: S3StorageAdapter },
        {
            provide: TOKEN_UPLOAD_TOKEN_PORT,
            inject: [JwtService, ConfigService],
            useFactory: (jwtService: JwtService, configService: ConfigService): ITokenPort =>
                new JwtTokenAdapter(jwtService, configService.getOrThrow<string>(ENV.JWT_UPLOAD_SECRET)),
        },
    ],
    exports: [TOKEN_STORAGE_PORT, TOKEN_UPLOAD_TOKEN_PORT],
})
export class StorageModule {}
