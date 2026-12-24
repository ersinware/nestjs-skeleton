/**
 * @file http-cache.interceptor.ts
 * @description Global interceptor writing `Cache-Control` from the route's `@HttpCache` policy.
 */

import { Inject, Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Observable } from 'rxjs';
import { KEY_DECORATOR_HTTP_CACHE } from 'src/core/http/caching/decorator/http-cache.decorator';
import {
    CACHE_CONTROL_NO_STORE,
    HEADER_CACHE_CONTROL,
    HttpCachePolicy,
    isPublicCachePolicy,
    type HttpCacheMetadata,
} from 'src/core/http/caching/http-cache-policy';
import {
    TOKEN_HTTP_CACHE_ROUTE_INSPECTOR,
    type IHttpCacheRouteInspector,
} from 'src/core/http/caching/http-cache-route-inspector.port';
import { isSafeMethod } from 'src/core/http/caching/safe-method.util';
import { SystemException } from 'src/shared/exception';

/**
 * The policy half of HTTP caching: writes `Cache-Control` from route metadata, which only the
 * `Reflector` can read. The validator half (`ETag` / `304`) is built by `createHttpCacheHook` and needs the
 * serialized body. The header is set before the handler runs; the hook downgrades error replies
 * to `no-store`.
 */
@Injectable()
export class HttpCacheInterceptor implements NestInterceptor {
    /**
     * Reads explicit route cache policies through the shared reflector.
     *
     * @param reflector Reads the `@HttpCache` metadata off the matched route.
     * @param routeInspector Inspects cross-concern `@Public` and `@Audited` route metadata.
     */
    constructor(
        private readonly reflector: Reflector,
        @Inject(TOKEN_HTTP_CACHE_ROUTE_INSPECTOR)
        private readonly routeInspector: IHttpCacheRouteInspector,
    ) {}

    /**
     * Writes the declared policy on GET/HEAD and `no-store` on every other method.
     *
     * @param context The current execution context.
     * @param next The remainder of the request pipeline.
     * @returns The handler's stream, unchanged.
     * @throws {SystemException} A policy on a controller class or non-GET/HEAD route, a missing GET/HEAD policy, a `public` policy on a non-`@Public` route, or `PUBLIC_FRESH` on an `@Audited` route.
     */
    intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
        const http = context.switchToHttp(),
            response = http.getResponse<FastifyReply>(),
            controller = context.getClass(),
            handler = context.getHandler(),
            diagnostic = {
                class: this.constructor.name,
                method: this.intercept.name,
                handler: `${controller.name}.${handler.name}`,
            } as const;

        if (this.reflector.get<HttpCacheMetadata | undefined>(KEY_DECORATOR_HTTP_CACHE, controller) !== undefined) {
            throw new SystemException('@HttpCache on a controller class', { context: diagnostic });
        }

        const metadata = this.reflector.get<HttpCacheMetadata | undefined>(KEY_DECORATOR_HTTP_CACHE, handler);

        if (isSafeMethod(http.getRequest<FastifyRequest>().method)) {
            if (!metadata) {
                throw new SystemException('GET/HEAD route lacks @HttpCache', {
                    context: diagnostic,
                });
            }

            if (
                isPublicCachePolicy(metadata.policy) &&
                !this.routeInspector.isPublic(this.reflector, controller, handler)
            ) {
                throw new SystemException('Public @HttpCache requires a @Public route', {
                    context: diagnostic,
                });
            }

            if (
                metadata.policy === HttpCachePolicy.PUBLIC_FRESH &&
                this.routeInspector.isAudited(this.reflector, controller, handler)
            ) {
                throw new SystemException('PUBLIC_FRESH @HttpCache cannot be used on an @Audited route', {
                    context: diagnostic,
                });
            }

            response.header(HEADER_CACHE_CONTROL, metadata.header);
        } else {
            if (metadata) {
                throw new SystemException('@HttpCache on a non-GET/HEAD route', {
                    context: diagnostic,
                });
            }

            response.header(HEADER_CACHE_CONTROL, CACHE_CONTROL_NO_STORE);
        }

        return next.handle();
    }
}
