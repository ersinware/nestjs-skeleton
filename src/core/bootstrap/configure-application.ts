/**
 * @file configure-application.ts
 * @description Shared HTTP bootstrap configuration for production and test applications.
 */

import { VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { apiReference } from '@scalar/nestjs-api-reference';
import { IncomingMessage, ServerResponse } from 'http';
import { Logger } from 'nestjs-pino';
import {
    ACTIVE_VERSIONS,
    DEFAULT_API_VERSION,
    ENV,
    GLOBAL_PREFIX,
    resolveTrustProxy,
    ROUTE_DOCS,
    VERSION_PREFIX,
} from 'src/core/config';
import { createSwaggerDocument } from 'src/core/doc';
import { createHttpCacheHook } from 'src/core/http';
import { auditContextHook } from 'src/core/observability/audit';
import { TOKEN_HASHING_PORT, type IHashingPort } from 'src/core/security/hashing';

/**
 * Creates the application adapter with the same proxy trust policy for every HTTP entry point.
 *
 * @returns A new Fastify adapter.
 */
export function createApplicationAdapter(): FastifyAdapter {
    return new FastifyAdapter({ trustProxy: resolveTrustProxy() });
}

/**
 * Applies HTTP hooks, routing, logging, shutdown hooks and API documentation before initialization.
 *
 * @param app Application whose providers have been created but whose HTTP server is not initialized.
 */
export function configureApplication(app: NestFastifyApplication) {
    // A raw Fastify hook, not a provider: it must run ahead of the entire Nest pipeline so a
    // request refused by a guard still carries the address it came from.
    app.getHttpAdapter().getInstance().addHook('onRequest', auditContextHook);

    // Raw for the same reason: the `no-store` fallback must reach replies no interceptor sees, and
    // the ETag needs the serialized body.
    app.getHttpAdapter()
        .getInstance()
        .addHook('onSend', createHttpCacheHook(app.get<IHashingPort>(TOKEN_HASHING_PORT)));

    app.enableShutdownHooks()
        .enableVersioning({ type: VersioningType.URI, defaultVersion: DEFAULT_API_VERSION, prefix: VERSION_PREFIX })
        .setGlobalPrefix(GLOBAL_PREFIX)
        .useLogger(app.get(Logger));

    setupDocumentation(app);
}

/**
 * Registers a Scalar documentation endpoint for each active API version.
 *
 * @param app The application whose Swagger document is generated and served
 */
function setupDocumentation(app: NestFastifyApplication) {
    const servers = [
        { url: app.get(ConfigService).getOrThrow<string>(ENV.API_PUBLIC_URL), description: 'API server.' },
    ] as const;

    ACTIVE_VERSIONS.forEach((version) => {
        const path = `/${GLOBAL_PREFIX}/${VERSION_PREFIX}${version}/${ROUTE_DOCS}`;

        // Scalar calls Express-style response methods on Fastify's raw middleware response.
        app.use(
            path,
            (
                _req: IncomingMessage,
                res: ServerResponse & {
                    send?: (body: unknown) => ServerResponse;
                    type?: (contentType: string) => ServerResponse;
                },
                next: () => void,
            ) => {
                if (typeof res.type !== 'function') {
                    res.type = (contentType: string) => {
                        res.setHeader('Content-Type', contentType);

                        return res;
                    };
                }

                if (typeof res.send !== 'function') {
                    res.send = (body: unknown) => {
                        res.setHeader('Content-Type', 'text/html; charset=utf-8');
                        res.end(body as string);

                        return res;
                    };
                }
                next();
            },
        );

        app.use(
            path,
            apiReference({
                content: createSwaggerDocument(app, version, servers),
                showOperationId: true,
                operationsSorter: 'method',
            }),
        );
    });
}
