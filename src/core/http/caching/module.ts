/**
 * @file module.ts
 * @description Registers startup validation for HTTP cache policies.
 */

import { Module, type DynamicModule } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { HttpCachePolicyValidator } from 'src/core/http/caching/http-cache-policy.validator';
import {
    TOKEN_HTTP_CACHE_ROUTE_INSPECTOR,
    type IHttpCacheRouteInspector,
} from 'src/core/http/caching/http-cache-route-inspector.port';

/**
 * Owns startup validation of `@HttpCache` declarations across all registered controllers.
 */
@Module({})
export class HttpCachePolicyModule {
    /**
     * Binds cross-concern route predicates (`@Public`, `@Audited`) supplied by the composition root.
     *
     * @param routeInspector Predicates resolving auth and audit metadata without introducing core cycles.
     * @returns Dynamic module providing startup validation and the route inspector token.
     */
    static forRoot(routeInspector: IHttpCacheRouteInspector): DynamicModule {
        return {
            module: HttpCachePolicyModule,
            imports: [DiscoveryModule],
            providers: [
                {
                    provide: TOKEN_HTTP_CACHE_ROUTE_INSPECTOR,
                    useValue: routeInspector,
                },
                HttpCachePolicyValidator,
            ],
            exports: [TOKEN_HTTP_CACHE_ROUTE_INSPECTOR],
        };
    }
}
