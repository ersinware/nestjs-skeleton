/**
 * @file http-cache-policy.validator.spec.ts
 * @description Verifies startup HTTP cache policy validation and Nest bootstrap discovery.
 */

import { Controller, Get, Head, Post, Scope, SetMetadata, type Type } from '@nestjs/common';
import { DiscoveryService, MetadataScanner, ModulesContainer, Reflector } from '@nestjs/core';
import 'reflect-metadata';
import { HttpCache, KEY_DECORATOR_HTTP_CACHE } from 'src/core/http/caching/decorator/http-cache.decorator';
import { HttpCachePolicy } from 'src/core/http/caching/http-cache-policy';
import { HttpCachePolicyValidator } from 'src/core/http/caching/http-cache-policy.validator';
import type { IHttpCacheRouteInspector } from 'src/core/http/caching/http-cache-route-inspector.port';
import { HttpCachePolicyModule } from 'src/core/http/caching/module';
import { AuditAction, Audited, isAuditedRoute } from 'src/core/observability/audit';
import { Public, isPublicAuthPolicy } from 'src/core/security/auth';
import { ExceptionKind } from 'src/shared/exception';
import { createTestModule } from 'test/shared/test-module';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Production auth and audit predicates injected into HTTP cache policy validation.
 */
const routeInspector = {
    isPublic: isPublicAuthPolicy,
    isAudited: isAuditedRoute,
} as const satisfies IHttpCacheRouteInspector;

/**
 * Initializes the production HTTP cache policy module in a component-only Nest context.
 *
 * @param controllers Registered controllers to discover.
 */
function bootstrap(controllers: readonly Type<unknown>[]): Promise<void> {
    return createTestModule({
        imports: [HttpCachePolicyModule.forRoot(routeInspector)],
        controllers,
    }).then((module) => module.close());
}

describe('HttpCachePolicyModule bootstrap', () => {
    it('accepts valid GET, HEAD, and POST endpoints and ignores non-route helper methods', async () => {
        @Controller('valid')
        class ValidController {
            /**
             * Identity-scoped read with private revalidation.
             */
            @Get('private')
            @HttpCache(HttpCachePolicy.PRIVATE_REVALIDATE)
            getPrivate() {}

            /**
             * Public read with shared revalidation.
             */
            @Head('public-revalidate')
            @Public()
            @HttpCache(HttpCachePolicy.PUBLIC_REVALIDATE)
            headPublicRevalidate() {}

            /**
             * Public read with bounded browser and shared-cache freshness.
             */
            @Get('public-fresh')
            @Public()
            @HttpCache(HttpCachePolicy.PUBLIC_FRESH, 60)
            getPublicFresh() {}

            /**
             * Mutation without `@HttpCache`.
             */
            @Post()
            create() {}

            /**
             * Internal helper excluded from route validation.
             */
            helper() {}
        }

        await expect(bootstrap([ValidController])).resolves.toBeUndefined();
    });

    it('rejects an inherited GET route missing @HttpCache', async () => {
        class BaseController {
            /**
             * Inherited GET route deliberately missing `@HttpCache`.
             */
            @Get()
            inherited() {}
        }

        @Controller('child')
        class ChildController extends BaseController {}

        await expect(bootstrap([ChildController])).rejects.toThrow('ChildController.inherited');
    });

    it('detects missing @HttpCache in request-scoped controllers without constructing them', async () => {
        let constructions = 0;

        @Controller({ path: 'scoped', scope: Scope.REQUEST })
        class ScopedController {
            /**
             * Construction must not be necessary for metadata validation.
             */
            constructor() {
                constructions++;
            }

            /**
             * Deliberately undecorated scoped GET route.
             */
            @Get()
            endpoint() {}
        }

        await expect(bootstrap([ScopedController])).rejects.toThrow('ScopedController.endpoint');
        expect(constructions).toBe(0);
    });
});

describe('HttpCachePolicyValidator', () => {
    let /**
         * Discovery service mocked with a single test controller per case.
         */
        discovery: DiscoveryService,
        /**
         * Validator under test.
         */
        validator: HttpCachePolicyValidator;

    /**
     * Registers a controller class with the mocked discovery service and runs validation.
     *
     * @param controller Controller class to validate.
     */
    function validate(controller: Type<unknown>) {
        vi.spyOn(discovery, 'getControllers').mockReturnValue([{ metatype: controller }] as ReturnType<
            DiscoveryService['getControllers']
        >);
        validator.onApplicationBootstrap();
    }

    beforeEach(() => {
        discovery = new DiscoveryService(new ModulesContainer());
        validator = new HttpCachePolicyValidator(discovery, new MetadataScanner(), new Reflector(), routeInspector);
    });

    it('rejects a HEAD route missing @HttpCache', () => {
        @Controller('invalid')
        class HeadMissingCache {
            /**
             * HEAD route deliberately missing `@HttpCache`.
             */
            @Head()
            check() {}
        }

        expect(() => validate(HeadMissingCache)).toThrow(
            expect.objectContaining({
                kind: ExceptionKind.SYSTEM,
                message: 'GET/HEAD route lacks @HttpCache: HeadMissingCache.check',
                context: {
                    class: 'HttpCachePolicyValidator',
                    method: 'validateEndpoint',
                    handler: 'HeadMissingCache.check',
                },
            }),
        );
    });

    it('rejects @HttpCache on a controller class', () => {
        @Controller('invalid')
        @HttpCache(HttpCachePolicy.NO_STORE)
        class ControllerLevelCache {
            /**
             * Route under a controller-level cache decorator.
             */
            @Get()
            endpoint() {}
        }

        expect(() => validate(ControllerLevelCache)).toThrow(
            expect.objectContaining({
                kind: ExceptionKind.SYSTEM,
                message: '@HttpCache on a controller class: ControllerLevelCache',
                context: {
                    class: 'HttpCachePolicyValidator',
                    method: 'validateControllers',
                    controller: 'ControllerLevelCache',
                },
            }),
        );
    });

    it('rejects @HttpCache on a non-GET/HEAD route', () => {
        @Controller('invalid')
        class PostWithCache {
            /**
             * Mutation illegally decorated with `@HttpCache`.
             */
            @Post()
            @HttpCache(HttpCachePolicy.NO_STORE)
            create() {}
        }

        expect(() => validate(PostWithCache)).toThrow(
            expect.objectContaining({
                kind: ExceptionKind.SYSTEM,
                message: '@HttpCache on a non-GET/HEAD route: PostWithCache.create',
                context: {
                    class: 'HttpCachePolicyValidator',
                    method: 'validateEndpoint',
                    handler: 'PostWithCache.create',
                },
            }),
        );
    });

    it('rejects PUBLIC_REVALIDATE on a non-@Public route', () => {
        @Controller('invalid')
        class NonPublicRevalidate {
            /**
             * Authenticated route illegally using `PUBLIC_REVALIDATE`.
             */
            @Get()
            @HttpCache(HttpCachePolicy.PUBLIC_REVALIDATE)
            list() {}
        }

        expect(() => validate(NonPublicRevalidate)).toThrow(
            expect.objectContaining({
                kind: ExceptionKind.SYSTEM,
                message: 'Public @HttpCache requires a @Public route: NonPublicRevalidate.list',
                context: {
                    class: 'HttpCachePolicyValidator',
                    method: 'validateEndpoint',
                    handler: 'NonPublicRevalidate.list',
                },
            }),
        );
    });

    it('rejects PUBLIC_FRESH on a non-@Public route', () => {
        @Controller('invalid')
        class NonPublicFresh {
            /**
             * Authenticated route illegally using `PUBLIC_FRESH`.
             */
            @Get()
            @HttpCache(HttpCachePolicy.PUBLIC_FRESH, 60)
            list() {}
        }

        expect(() => validate(NonPublicFresh)).toThrow(
            expect.objectContaining({
                kind: ExceptionKind.SYSTEM,
                message: 'Public @HttpCache requires a @Public route: NonPublicFresh.list',
                context: {
                    class: 'HttpCachePolicyValidator',
                    method: 'validateEndpoint',
                    handler: 'NonPublicFresh.list',
                },
            }),
        );
    });

    it('accepts class-level @Public with PUBLIC_FRESH on a GET route', () => {
        @Controller('valid')
        @Public()
        class ClassPublicFresh {
            /**
             * Public route inheriting `@Public` from its controller.
             */
            @Get()
            @HttpCache(HttpCachePolicy.PUBLIC_FRESH, 120)
            list() {}
        }

        expect(() => validate(ClassPublicFresh)).not.toThrow();
    });

    it('accepts PUBLIC_REVALIDATE on a @Public @Audited route', () => {
        @Controller('valid')
        class PublicAuditedRevalidate {
            /**
             * Audited public route using revalidation so every access still reaches the server.
             */
            @Get()
            @Public()
            @HttpCache(HttpCachePolicy.PUBLIC_REVALIDATE)
            @Audited(AuditAction.ACCESS_DENIED)
            list() {}
        }

        expect(() => validate(PublicAuditedRevalidate)).not.toThrow();
    });

    it('rejects PUBLIC_FRESH on a @Public @Audited route', () => {
        @Controller('invalid')
        class PublicAuditedFresh {
            /**
             * Audited public route illegally using `PUBLIC_FRESH`.
             */
            @Get()
            @Public()
            @HttpCache(HttpCachePolicy.PUBLIC_FRESH, 60)
            @Audited(AuditAction.ACCESS_DENIED)
            list() {}
        }

        expect(() => validate(PublicAuditedFresh)).toThrow(
            expect.objectContaining({
                kind: ExceptionKind.SYSTEM,
                message: 'PUBLIC_FRESH @HttpCache cannot be used on an @Audited route: PublicAuditedFresh.list',
                context: {
                    class: 'HttpCachePolicyValidator',
                    method: 'validateEndpoint',
                    handler: 'PublicAuditedFresh.list',
                },
            }),
        );
    });

    it('rejects PUBLIC_FRESH on a @Public route whose controller class is @Audited', () => {
        @Controller('invalid')
        @Audited(AuditAction.ACCESS_DENIED)
        class ClassAuditedPublicFresh {
            /**
             * Public route inheriting `@Audited` from its controller class.
             */
            @Get()
            @Public()
            @HttpCache(HttpCachePolicy.PUBLIC_FRESH, 60)
            list() {}
        }

        expect(() => validate(ClassAuditedPublicFresh)).toThrow(
            expect.objectContaining({
                kind: ExceptionKind.SYSTEM,
                message: 'PUBLIC_FRESH @HttpCache cannot be used on an @Audited route: ClassAuditedPublicFresh.list',
                context: {
                    class: 'HttpCachePolicyValidator',
                    method: 'validateEndpoint',
                    handler: 'ClassAuditedPublicFresh.list',
                },
            }),
        );
    });

    it.each([
        null,
        'public',
        {},
        { policy: 'unknown', header: 'no-store' },
        { policy: HttpCachePolicy.NO_STORE, header: 'public, no-cache' },
        { policy: HttpCachePolicy.PRIVATE_REVALIDATE, header: 123 },
        { policy: HttpCachePolicy.PUBLIC_FRESH, header: 'public, max-age=0, s-maxage=0' },
        { policy: HttpCachePolicy.PUBLIC_FRESH, header: 'public, max-age=01, s-maxage=01' },
        { policy: HttpCachePolicy.PUBLIC_FRESH, header: 'public, max-age=60, s-maxage=30' },
        { policy: HttpCachePolicy.PUBLIC_FRESH, header: 'public, max-age=60, s-maxage=60, immutable' },
    ])('rejects malformed cache metadata (%o)', (invalidMetadata) => {
        @Controller('invalid')
        @Public()
        class InvalidMetadataController {
            /**
             * Route with manually corrupted cache metadata.
             */
            @Get()
            @SetMetadata(KEY_DECORATOR_HTTP_CACHE, invalidMetadata)
            list() {}
        }

        expect(() => validate(InvalidMetadataController)).toThrow(
            expect.objectContaining({
                kind: ExceptionKind.SYSTEM,
                message: 'Invalid @HttpCache metadata: InvalidMetadataController.list',
                context: {
                    class: 'HttpCachePolicyValidator',
                    method: 'validateEndpoint',
                    handler: 'InvalidMetadataController.list',
                    metadata: invalidMetadata,
                },
            }),
        );
    });
});
