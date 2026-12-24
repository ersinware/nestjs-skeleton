/**
 * @file http-cache-policy.ts
 * @description HTTP cache policies a route may declare, their `Cache-Control` headers, and policy helpers.
 */

import { SystemException } from 'src/shared/exception';

/**
 * Closed set of cache policies a route may declare via `@HttpCache`.
 *
 * Revalidating members never grant freshness (`max-age`), so guards, `@Audited`, and revocation
 * still run on every request. `PUBLIC_FRESH` grants bounded browser and shared-cache freshness
 * (`max-age` and `s-maxage` with the same duration) and is admissible only for identity-free,
 * non-audited `@Public` reads where staleness is acceptable.
 */
export enum HttpCachePolicy {
    /**
     * Never stored. For probes, tokens, and anything a stale copy of would be wrong.
     */
    NO_STORE = 'NO_STORE',

    /**
     * Stored by the end client only, revalidated on every use. The default for identity-scoped reads.
     */
    PRIVATE_REVALIDATE = 'PRIVATE_REVALIDATE',

    /**
     * Storable by shared caches, revalidated on every use. For identity-free `@Public` reads only.
     */
    PUBLIC_REVALIDATE = 'PUBLIC_REVALIDATE',

    /**
     * Storable and reusable by browsers and shared caches for a bounded TTL (`max-age` and `s-maxage`).
     * Requires a positive integer TTL in `@HttpCache(HttpCachePolicy.PUBLIC_FRESH, maxAgeSeconds)`.
     */
    PUBLIC_FRESH = 'PUBLIC_FRESH',
}

/**
 * Cache policies whose `Cache-Control` header is fixed and requires no TTL parameter.
 */
export type HttpCacheStaticPolicy = Exclude<HttpCachePolicy, HttpCachePolicy.PUBLIC_FRESH>;

/**
 * Structured route metadata stored by `@HttpCache`.
 */
export type HttpCacheMetadata = {
    /**
     * Declared cache policy for the route.
     */
    readonly policy: HttpCachePolicy;

    /**
     * Resolved `Cache-Control` header written on successful responses.
     */
    readonly header: string;
};

/**
 * Response header carrying the route's cache policy.
 */
export const HEADER_CACHE_CONTROL = 'cache-control';

/**
 * Fallback `Cache-Control` header written for non-GET/HEAD routes, error responses, and unannotated replies.
 */
export const CACHE_CONTROL_NO_STORE = 'no-store';

/**
 * Fixed `Cache-Control` header values for parameterless cache policies.
 */
export const STATIC_CACHE_CONTROL_HEADERS: Readonly<Record<HttpCacheStaticPolicy, string>> = {
    [HttpCachePolicy.NO_STORE]: CACHE_CONTROL_NO_STORE,
    [HttpCachePolicy.PRIVATE_REVALIDATE]: 'private, no-cache',
    [HttpCachePolicy.PUBLIC_REVALIDATE]: 'public, no-cache',
};

/**
 * Resolves a declared policy and optional TTL into a concrete `Cache-Control` header value.
 *
 * @param policy The declared cache policy.
 * @param maxAgeSeconds Freshness duration in seconds for `PUBLIC_FRESH`.
 * @returns The `Cache-Control` header value written on successful responses.
 * @throws {SystemException} When `PUBLIC_FRESH` is declared without a positive integer `maxAgeSeconds`.
 */
export function resolveCacheControlHeader(policy: HttpCachePolicy, maxAgeSeconds?: number): string {
    if (policy !== HttpCachePolicy.PUBLIC_FRESH) {
        return STATIC_CACHE_CONTROL_HEADERS[policy];
    }

    if (maxAgeSeconds === undefined || !Number.isInteger(maxAgeSeconds) || maxAgeSeconds < 1) {
        throw new SystemException('@HttpCache(PUBLIC_FRESH) requires a positive integer maxAgeSeconds', {
            context: { class: 'http-cache-policy.ts', method: resolveCacheControlHeader.name, policy, maxAgeSeconds },
        });
    }

    return `public, max-age=${maxAgeSeconds}, s-maxage=${maxAgeSeconds}`;
}

/**
 * Whether the declared cache policy allows shared caches (such as CloudFront) to store responses.
 *
 * @param policy The declared HTTP cache policy.
 * @returns `true` for `PUBLIC_REVALIDATE` and `PUBLIC_FRESH`.
 */
export function isPublicCachePolicy(policy: HttpCachePolicy): boolean {
    return policy === HttpCachePolicy.PUBLIC_REVALIDATE || policy === HttpCachePolicy.PUBLIC_FRESH;
}
