/**
 * @file http-cache.interceptor.spec.ts
 * @description Verifies cache policy enforcement before route execution.
 */

import type { CallHandler } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import type { FastifyReply } from 'fastify';
import { of } from 'rxjs';
import { HttpCache, KEY_DECORATOR_HTTP_CACHE } from 'src/core/http/caching/decorator/http-cache.decorator';
import { HttpCachePolicy } from 'src/core/http/caching/http-cache-policy.enum';
import { HttpCacheInterceptor } from 'src/core/http/caching/interceptor/http-cache.interceptor';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('HttpCacheInterceptor', () => {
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
     * Creates a route context with optional cache metadata on the handler.
     *
     * @param method The HTTP request method.
     * @param policy The route's declared policy, if any.
     * @returns Route execution context for the interceptor.
     */
    function createContext(method: string, policy?: HttpCachePolicy): ExecutionContextHost {
        /**
         * Supplies a fresh controller identity so each route can own its metadata.
         */
        class TestController {}

        const handler = function list(): void {};

        if (policy !== undefined) {
            Reflect.defineMetadata(KEY_DECORATOR_HTTP_CACHE, policy, handler);
        }

        return new ExecutionContextHost([{ method }, { header }], TestController, handler);
    }

    beforeEach(() => {
        header = vi.fn<FastifyReply['header']>();
        handle = vi.fn<CallHandler<unknown>['handle']>().mockReturnValue(of({ id: 1 }));
        interceptor = new HttpCacheInterceptor(new Reflector());
    });

    it.each([
        ['GET', HttpCachePolicy.PRIVATE_REVALIDATE, 'private, no-cache'],
        ['HEAD', HttpCachePolicy.PUBLIC_REVALIDATE, 'public, no-cache'],
        ['GET', HttpCachePolicy.NO_STORE, 'no-store'],
        ['POST', undefined, 'no-store'],
    ] as const)('sets the cache header for %s with policy %s and continues', (method, policy, expectedHeader) => {
        const result = interceptor.intercept(createContext(method, policy), { handle });

        expect(header).toHaveBeenCalledExactlyOnceWith('cache-control', expectedHeader);
        expect(header).toHaveBeenCalledBefore(handle);
        expect(handle).toHaveBeenCalledExactlyOnceWith();
        expect(result).toBe(handle.mock.results[0]?.value);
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
