/**
 * @file http-cache-policy.validator.ts
 * @description Rejects missing, misplaced, or unsafe HTTP cache policies before serving requests.
 */

import { Inject, Injectable, OnApplicationBootstrap, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { KEY_DECORATOR_HTTP_CACHE } from 'src/core/http/caching/decorator/http-cache.decorator';
import {
    HttpCachePolicy,
    isPublicCachePolicy,
    STATIC_CACHE_CONTROL_HEADERS,
    type HttpCacheMetadata,
} from 'src/core/http/caching/http-cache-policy';
import {
    TOKEN_HTTP_CACHE_ROUTE_INSPECTOR,
    type IHttpCacheRouteInspector,
} from 'src/core/http/caching/http-cache-route-inspector.port';
import { SystemException } from 'src/shared/exception';

/**
 * Matches a valid `PUBLIC_FRESH` header where browser and shared-cache TTLs are equal positive integers.
 */
const PUBLIC_FRESH_HEADER_PATTERN = /^public, max-age=([1-9]\d*), s-maxage=\1$/;

/**
 * Validates registered HTTP handlers at startup using the same discovery pattern as auth and rate-limit validators.
 */
@Injectable()
export class HttpCachePolicyValidator implements OnApplicationBootstrap {
    /**
     * Connects endpoint discovery and metadata scanning to HTTP cache policy enforcement.
     *
     * @param discovery Enumerates registered controllers.
     * @param scanner Enumerates inherited controller methods.
     * @param reflector Reads route and HTTP cache metadata.
     * @param routeInspector Inspects cross-concern `@Public` and `@Audited` route metadata.
     */
    constructor(
        private readonly discovery: DiscoveryService,
        private readonly scanner: MetadataScanner,
        private readonly reflector: Reflector,
        @Inject(TOKEN_HTTP_CACHE_ROUTE_INSPECTOR)
        private readonly routeInspector: IHttpCacheRouteInspector,
    ) {}

    /**
     * Checks every registered HTTP endpoint before the application starts listening.
     *
     * @throws {SystemException} When `@HttpCache` is missing, misplaced, invalid, or unsafe for the route's auth/audit policy.
     */
    onApplicationBootstrap() {
        this.validateControllers();
    }

    /**
     * Checks controller placement and discovers endpoint declarations without constructing controllers.
     *
     * @throws {SystemException} When `@HttpCache` is missing, misplaced, invalid, or unsafe for the route's auth/audit policy.
     */
    private validateControllers() {
        for (const wrapper of this.discovery.getControllers()) {
            const controller = wrapper.metatype;
            if (!controller) {
                continue;
            }

            if (this.reflector.get<unknown>(KEY_DECORATOR_HTTP_CACHE, controller) !== undefined) {
                throw new SystemException(`@HttpCache on a controller class: ${controller.name}`, {
                    context: {
                        class: this.constructor.name,
                        method: this.validateControllers.name,
                        controller: controller.name,
                    },
                });
            }

            const prototype = controller.prototype as Readonly<Record<string, (...args: never[]) => unknown>>;
            for (const method of this.scanner.getAllMethodNames(prototype)) {
                const handler = prototype[method];
                if (!handler) {
                    continue;
                }

                const requestMethod = this.reflector.get<RequestMethod | undefined>(METHOD_METADATA, handler);
                if (requestMethod !== undefined) {
                    this.validateEndpoint(controller, handler, requestMethod);
                }
            }
        }
    }

    /**
     * Validates an endpoint's `@HttpCache` declaration against its HTTP method, access policy, and audit policy.
     *
     * @param controller Controller owning the endpoint.
     * @param handler Endpoint method.
     * @param requestMethod Nest HTTP method metadata for the route.
     * @throws {SystemException} When the endpoint's cache policy violates the HTTP caching contract.
     */
    private validateEndpoint(
        controller: Parameters<Reflector['get']>[1],
        handler: Parameters<Reflector['get']>[1],
        requestMethod: RequestMethod,
    ) {
        const metadata = this.reflector.get<unknown>(KEY_DECORATOR_HTTP_CACHE, handler),
            diagnostic = {
                class: this.constructor.name,
                method: this.validateEndpoint.name,
                handler: `${controller.name}.${handler.name}`,
            } as const;

        if (requestMethod === RequestMethod.GET || requestMethod === RequestMethod.HEAD) {
            if (metadata === undefined) {
                throw new SystemException(`GET/HEAD route lacks @HttpCache: ${controller.name}.${handler.name}`, {
                    context: diagnostic,
                });
            }

            if (!this.isValidCacheMetadata(metadata)) {
                throw new SystemException(`Invalid @HttpCache metadata: ${controller.name}.${handler.name}`, {
                    context: { ...diagnostic, metadata },
                });
            }

            if (
                isPublicCachePolicy(metadata.policy) &&
                !this.routeInspector.isPublic(this.reflector, controller, handler)
            ) {
                throw new SystemException(
                    `Public @HttpCache requires a @Public route: ${controller.name}.${handler.name}`,
                    { context: diagnostic },
                );
            }

            if (
                metadata.policy === HttpCachePolicy.PUBLIC_FRESH &&
                this.routeInspector.isAudited(this.reflector, controller, handler)
            ) {
                throw new SystemException(
                    `PUBLIC_FRESH @HttpCache cannot be used on an @Audited route: ${controller.name}.${handler.name}`,
                    { context: diagnostic },
                );
            }

            return;
        }

        if (metadata !== undefined) {
            throw new SystemException(`@HttpCache on a non-GET/HEAD route: ${controller.name}.${handler.name}`, {
                context: diagnostic,
            });
        }
    }

    /**
     * Whether a stored metadata value is a valid {@link HttpCacheMetadata} declaration.
     *
     * @param metadata The raw metadata value read from `KEY_DECORATOR_HTTP_CACHE`.
     * @returns `true` when `policy` and `header` form an allowed static or `PUBLIC_FRESH` entry.
     */
    private isValidCacheMetadata(metadata: unknown): metadata is HttpCacheMetadata {
        if (typeof metadata !== 'object' || metadata === null) {
            return false;
        }

        const { policy, header } = metadata as Partial<HttpCacheMetadata>;
        if (typeof header !== 'string' || policy === undefined) {
            return false;
        }

        if (policy === HttpCachePolicy.PUBLIC_FRESH) {
            return PUBLIC_FRESH_HEADER_PATTERN.test(header);
        }

        return Object.hasOwn(STATIC_CACHE_CONTROL_HEADERS, policy) && STATIC_CACHE_CONTROL_HEADERS[policy] === header;
    }
}
