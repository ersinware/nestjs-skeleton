/**
 * @file http-cache.interceptor.spec.ts
 * @description Verifies cache policy enforcement before route execution.
 */

import type { CallHandler } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import type { FastifyReply } from 'fastify';
import { of } from 'rxjs';
import { HttpCache } from 'src/core/http/caching/decorator/http-cache.decorator';
import { HttpCachePolicy } from 'src/core/http/caching/http-cache-policy';
import { HttpCacheInterceptor } from 'src/core/http/caching/interceptor/http-cache.interceptor';
import { AuditAction, Audited, isAuditedRoute } from 'src/core/observability/audit';
import { Public, isPublicAuthPolicy } from 'src/core/security/auth';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('HttpCacheInterceptor', () => {
    /**
     * Public fresh cache policy reused across scenarios with a 60-second lifetime.
     */
    const publicFresh = { policy: HttpCachePolicy.PUBLIC_FRESH, maxAgeSeconds: 60 } as const;

    let /**
         * Captures the HTTP cache policy written by the interceptor.
         */
        header: Mock<FastifyReply['header']>,
        /**
         * Continues the request after policy validation.
         */
        handle: Mock<CallHandler<unknown>['handle']>,
        /**
         * Interceptor with an independent setup for each test.
         */
        interceptor: HttpCacheInterceptor;

    /**
     * Creates a route context with optional `@HttpCache`, `@Public`, and `@Audited` metadata on the handler.
     *
     * @param method The HTTP request method.
     * @param cache The route's `@HttpCache` declaration, if any.
     * @param isPublic Whether the route is marked `@Public`.
     * @param isAudited Whether the route is marked `@Audited`.
     * @returns Route execution context for the interceptor.
     */
    function createContext(
        method: string,
        cache?:
            | Exclude<HttpCachePolicy, HttpCachePolicy.PUBLIC_FRESH>
            | { readonly policy: HttpCachePolicy.PUBLIC_FRESH; readonly maxAgeSeconds: number },
        isPublic = false,
        isAudited = false,
    ): ExecutionContextHost {
        /**
         * Supplies a fresh controller identity so each route can own its metadata.
         */
        class TestController {}

        const handler = function list(): void {},
            descriptor = { value: handler };

        if (cache !== undefined) {
            (typeof cache === 'string' ? HttpCache(cache) : HttpCache(cache.policy, cache.maxAgeSeconds))(
                TestController,
                'list',
                descriptor,
            );
        }

        if (isPublic) {
            Public()(TestController, 'list', descriptor);
        }

        if (isAudited) {
            Audited(AuditAction.ACCESS_DENIED)(TestController, 'list', descriptor);
        }

        return new ExecutionContextHost([{ method }, { header }], TestController, handler);
    }

    beforeEach(() => {
        header = vi.fn<FastifyReply['header']>();
        handle = vi.fn<CallHandler<unknown>['handle']>().mockReturnValue(of({ id: 1 }));
        interceptor = new HttpCacheInterceptor(new Reflector(), {
            isPublic: isPublicAuthPolicy,
            isAudited: isAuditedRoute,
        });
    });

    it.each([
        ['GET', HttpCachePolicy.PRIVATE_REVALIDATE, false, 'private, no-cache'],
        ['HEAD', HttpCachePolicy.PUBLIC_REVALIDATE, true, 'public, no-cache'],
        ['GET', publicFresh, true, 'public, max-age=60, s-maxage=60'],
        ['HEAD', { policy: HttpCachePolicy.PUBLIC_FRESH, maxAgeSeconds: 1 }, true, 'public, max-age=1, s-maxage=1'],
        ['GET', HttpCachePolicy.NO_STORE, false, 'no-store'],
        ['POST', undefined, false, 'no-store'],
    ] as const)(
        'sets the cache header for %s with policy %o and continues',
        (method, cache, isPublic, expectedHeader) => {
            const result = interceptor.intercept(createContext(method, cache, isPublic), { handle });

            expect(header).toHaveBeenCalledExactlyOnceWith('cache-control', expectedHeader);
            expect(header).toHaveBeenCalledBefore(handle);
            expect(handle).toHaveBeenCalledExactlyOnceWith();
            expect(result).toBe(handle.mock.results[0]?.value);
        },
    );

    it('allows PUBLIC_REVALIDATE on a @Public @Audited route', () => {
        const result = interceptor.intercept(createContext('GET', HttpCachePolicy.PUBLIC_REVALIDATE, true, true), {
            handle,
        });

        expect(header).toHaveBeenCalledExactlyOnceWith('cache-control', 'public, no-cache');
        expect(header).toHaveBeenCalledBefore(handle);
        expect(handle).toHaveBeenCalledExactlyOnceWith();
        expect(result).toBe(handle.mock.results[0]?.value);
    });

    it('allows PUBLIC_FRESH on a route inheriting @Public from its controller class', () => {
        const context = createContext('GET', publicFresh, false, false);
        Public()(context.getClass());

        const result = interceptor.intercept(context, { handle });

        expect(header).toHaveBeenCalledExactlyOnceWith('cache-control', 'public, max-age=60, s-maxage=60');
        expect(header).toHaveBeenCalledBefore(handle);
        expect(handle).toHaveBeenCalledExactlyOnceWith();
        expect(result).toBe(handle.mock.results[0]?.value);
    });

    it('rejects PUBLIC_FRESH on a @Public route whose controller class is @Audited', () => {
        const context = createContext('GET', publicFresh, true, false);
        Audited(AuditAction.ACCESS_DENIED)(context.getClass());

        expect(() => interceptor.intercept(context, { handle })).toThrow(
            expect.objectContaining({
                kind: ExceptionKind.SYSTEM,
                message: 'PUBLIC_FRESH @HttpCache cannot be used on an @Audited route',
                context: { class: 'HttpCacheInterceptor', method: 'intercept', handler: 'TestController.list' },
            }),
        );
        expect(header).not.toHaveBeenCalled();
        expect(handle).not.toHaveBeenCalled();
    });

    it.each([
        ['GET', undefined],
        ['HEAD', undefined],
        ['POST', HttpCachePolicy.NO_STORE],
    ] as const)('rejects %s with invalid policy configuration (%s) before calling the handler', (method, policy) => {
        expect(() => interceptor.intercept(createContext(method, policy), { handle })).toThrow(
            expect.objectContaining({
                kind: ExceptionKind.SYSTEM,
                context: { class: 'HttpCacheInterceptor', method: 'intercept', handler: 'TestController.list' },
            }),
        );
        expect(header).not.toHaveBeenCalled();
        expect(handle).not.toHaveBeenCalled();
    });

    it.each([HttpCachePolicy.PUBLIC_REVALIDATE, publicFresh] as const)(
        'rejects public cache policy (%o) on a non-@Public route before calling the handler',
        (cache) => {
            expect(() => interceptor.intercept(createContext('GET', cache, false), { handle })).toThrow(
                expect.objectContaining({
                    kind: ExceptionKind.SYSTEM,
                    message: 'Public @HttpCache requires a @Public route',
                    context: { class: 'HttpCacheInterceptor', method: 'intercept', handler: 'TestController.list' },
                }),
            );
            expect(header).not.toHaveBeenCalled();
            expect(handle).not.toHaveBeenCalled();
        },
    );

    it('rejects PUBLIC_FRESH on a @Public @Audited route before calling the handler', () => {
        expect(() => interceptor.intercept(createContext('GET', publicFresh, true, true), { handle })).toThrow(
            expect.objectContaining({
                kind: ExceptionKind.SYSTEM,
                message: 'PUBLIC_FRESH @HttpCache cannot be used on an @Audited route',
                context: { class: 'HttpCacheInterceptor', method: 'intercept', handler: 'TestController.list' },
            }),
        );
        expect(header).not.toHaveBeenCalled();
        expect(handle).not.toHaveBeenCalled();
    });

    it.each([undefined, 0, -10, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
        'rejects @HttpCache(PUBLIC_FRESH) with invalid maxAgeSeconds (%s)',
        (maxAgeSeconds) => {
            expect(() => HttpCache(HttpCachePolicy.PUBLIC_FRESH, maxAgeSeconds as unknown as number)).toThrow(
                expect.objectContaining({
                    kind: ExceptionKind.SYSTEM,
                    message: '@HttpCache(PUBLIC_FRESH) requires a positive integer maxAgeSeconds',
                }),
            );
        },
    );

    it.each([
        ['GET', undefined],
        ['HEAD', HttpCachePolicy.PRIVATE_REVALIDATE],
        ['POST', undefined],
    ] as const)('rejects controller-level cache policy for %s before calling the handler', (method, policy) => {
        const context = createContext(method, policy);
        HttpCache(HttpCachePolicy.NO_STORE)(context.getClass());

        expect(() => interceptor.intercept(context, { handle })).toThrow(
            expect.objectContaining({
                kind: ExceptionKind.SYSTEM,
                message: expect.stringContaining('controller class') as unknown,
                context: { class: 'HttpCacheInterceptor', method: 'intercept', handler: 'TestController.list' },
            }),
        );
        expect(header).not.toHaveBeenCalled();
        expect(handle).not.toHaveBeenCalled();
    });
});
