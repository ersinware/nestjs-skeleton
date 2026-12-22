/**
 * @file http-cache-route-inspector.port.ts
 * @description Route metadata predicates injected into HTTP cache policy validation without creating core cycles.
 */

import type { Reflector } from '@nestjs/core';

/**
 * DI token for {@link IHttpCacheRouteInspector}.
 */
export const TOKEN_HTTP_CACHE_ROUTE_INSPECTOR = Symbol();

/**
 * Metadata target accepted by Nest's reflector, covering controller classes and handlers.
 */
type RoutePolicyTarget = Parameters<Reflector['get']>[1];

/**
 * Predicate inspecting route metadata owned by another core concern.
 */
type HttpCacheRoutePredicate = (
    reflector: Reflector,
    controller: RoutePolicyTarget,
    handler: RoutePolicyTarget,
) => boolean;

/**
 * Cross-concern route policy checks needed to enforce safe public HTTP caching.
 */
export type IHttpCacheRouteInspector = {
    readonly isPublic: HttpCacheRoutePredicate;
    readonly isAudited: HttpCacheRoutePredicate;
};
