/**
 * @file http-cache.decorator.ts
 * @description Decorator declaring the HTTP cache policy of a GET/HEAD endpoint.
 */

import { applyDecorators, HttpStatus, SetMetadata } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import {
    HttpCachePolicy,
    resolveCacheControlHeader,
    type HttpCacheMetadata,
    type HttpCacheStaticPolicy,
} from 'src/core/http/caching/http-cache-policy';

/**
 * Metadata key under which the route's resolved cache metadata is stored.
 */
export const KEY_DECORATOR_HTTP_CACHE = 'KEY_DECORATOR_HTTP_CACHE';

/**
 * Declares the `Cache-Control` policy of the decorated endpoint's successful response.
 *
 * Required on every GET/HEAD endpoint, forbidden on every other method (their responses get
 * `no-store` automatically). `HttpCacheInterceptor` enforces both with a `SystemException`, and
 * rejects any `public` policy on a route that is not `@Public`.
 *
 * A storing policy also documents the `304` that the hook from `createHttpCacheHook` answers on a matching
 * `If-None-Match`: the policy is what makes the 304 possible, so its decorator is the one place
 * that knows to document it.
 *
 * @param policy The cache policy applied to the response.
 * @returns A decorator storing the resolved `Cache-Control` value as route metadata and documenting its `304`.
 */
export function HttpCache(policy: HttpCacheStaticPolicy): ReturnType<typeof applyDecorators>;

/**
 * Declares bounded public freshness (`public, max-age=<N>, s-maxage=<N>`) for both browsers and
 * shared caches (CloudFront). Only for identity-free, non-audited `@Public` GET/HEAD endpoints.
 *
 * @param policy Must be `HttpCachePolicy.PUBLIC_FRESH`.
 * @param maxAgeSeconds Positive integer freshness duration in seconds shared by browser and CDN caches.
 * @returns A decorator storing the resolved `Cache-Control` value as route metadata and documenting its `304`.
 * @throws {SystemException} When `maxAgeSeconds` is not a positive integer.
 */
export function HttpCache(
    policy: HttpCachePolicy.PUBLIC_FRESH,
    maxAgeSeconds: number,
): ReturnType<typeof applyDecorators>;

/**
 * Implementation for the `@HttpCache` overloads.
 *
 * @param policy The declared cache policy.
 * @param maxAgeSeconds Freshness duration in seconds when `policy` is `PUBLIC_FRESH`.
 * @returns A decorator storing the resolved `Cache-Control` value and optional `304` OpenAPI response.
 */
export function HttpCache(policy: HttpCachePolicy, maxAgeSeconds?: number): ReturnType<typeof applyDecorators> {
    return applyDecorators(
        SetMetadata(KEY_DECORATOR_HTTP_CACHE, {
            policy,
            header: resolveCacheControlHeader(policy, maxAgeSeconds),
        } satisfies HttpCacheMetadata),
        ...(policy === HttpCachePolicy.NO_STORE
            ? []
            : [
                  ApiResponse({
                      status: HttpStatus.NOT_MODIFIED,
                      description: 'The representation matches the `If-None-Match` validator; no body is sent.',
                  }),
              ]),
    );
}
