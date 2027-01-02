/**
 * @file build-doc.ts
 * @description Build-time CLI that writes static OpenAPI JSON and Scalar HTML artifacts per active
 * API version, for client SDK generation and documentation hosting.
 */

import { Logger as NestLogger, VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import * as fs from 'fs';
import * as path from 'path';
import { AppModule } from 'src/app.module';
import { ACTIVE_VERSIONS, DEFAULT_API_VERSION, GLOBAL_PREFIX } from 'src/core/config';
import { createSwaggerDocument, generateStaticScalarHtml, getSwaggerJsonFilename, VERSION_CONFIG } from 'src/core/doc';
import type { LogPayload } from 'src/core/observability/logger';

/**
 * Boots the app (versioning and prefix mirroring main.ts, since they shape the generated paths),
 * generates the OpenAPI document per active version, and writes the artifacts to dist/docs.
 */
async function bootstrap() {
    const logger = new NestLogger('BuildSwagger');

    let app: NestFastifyApplication | undefined;

    try {
        app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), {
            logger: ['error'],
            abortOnError: false,
            preview: true,
        });

        app.enableVersioning({ type: VersioningType.URI, defaultVersion: DEFAULT_API_VERSION }).setGlobalPrefix(
            GLOBAL_PREFIX,
        );

        const docsDir = path.join(process.cwd(), 'dist', 'docs');
        fs.rmSync(docsDir, { recursive: true, force: true });
        fs.mkdirSync(docsDir, { recursive: true });

        ACTIVE_VERSIONS.forEach((version) => {
            const jsonFilename = getSwaggerJsonFilename(version),
                htmlFilename = `docs-v${version}.html`,
                specJson = JSON.stringify(
                    createSwaggerDocument(app!, version, [
                        { url: 'http://localhost:3000', description: 'API server.' },
                    ]),
                    null,
                    2,
                );

            fs.writeFileSync(path.join(docsDir, jsonFilename), specJson);
            fs.writeFileSync(
                path.join(docsDir, htmlFilename),
                generateStaticScalarHtml(specJson, VERSION_CONFIG[version].title),
            );

            logger.log(
                createLogPayload({
                    message: 'Swagger artifacts written.',
                    data: { jsonFilename, htmlFilename },
                }),
            );
        });

        await app.close();
        process.exit(0);
    } catch (error) {
        const _error = error instanceof Error ? error : new Error(String(error), { cause: error });
        logger.error(
            createLogPayload({
                message: _error.message,
                error: _error,
            }),
        );

        process.exit(1);
    }

    /**
     * Identifies logs from OpenAPI and Scalar artifact generation.
     *
     * @param logPayload Message and diagnostic fields
     * @returns The documentation build log payload
     */
    function createLogPayload(logPayload: Pick<LogPayload, 'message' | 'error' | 'data'>): LogPayload {
        return { ...logPayload, class: 'build-doc.ts', method: bootstrap.name };
    }
}

void bootstrap();
