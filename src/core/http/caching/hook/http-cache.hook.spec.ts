/**
 * @file http-cache.hook.spec.ts
 * @description Verifies cache fallback, representation validators, and conditional responses.
 */

import { HttpStatus } from '@nestjs/common';
import type { onSendHookHandler } from 'fastify';
import { createHttpCacheHook } from 'src/core/http/caching/hook/http-cache.hook';
import { HttpCachePolicy } from 'src/core/http/caching/http-cache-policy.enum';
import type { IHashingPort } from 'src/core/security/hashing';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('createHttpCacheHook', () => {
    const /**
         * Deterministic digest returned by the hashing boundary.
         */
        digest = 'a'.repeat(64),
        /**
         * Weak validator for the test digest.
         */
        etag = `W/"${digest}"`;

    let /**
         * Captures the bytes and purpose passed to the hashing port.
         */
        hmacSha256: Mock<IHashingPort['hmacSha256']>,
        /**
         * Captures the hook completion and any payload replacement.
         */
        done: Mock<(error?: Error | null, payload?: unknown) => void>,
        /**
         * Hook built with fresh dependencies for each test.
         */
        hook: onSendHookHandler;

    /**
     * Runs the production hook against the inputs and reply operations it uses.
     *
     * @param options.method Request method.
     * @param options.statusCode Initial HTTP status.
     * @param options.policy Initial cache policy, if one was set.
     * @param options.payload Serialized payload supplied to the hook.
     * @param options.ifNoneMatch Conditional request header, if present.
     * @returns Final status and headers from the reply.
     */
    function runHook({
        method = 'GET',
        statusCode = HttpStatus.OK,
        policy,
        payload = '{"data":1}',
        ifNoneMatch,
    }: {
        readonly method?: string;
        readonly statusCode?: number;
        readonly policy?: HttpCachePolicy;
        readonly payload?: unknown;
        readonly ifNoneMatch?: string;
    }): { readonly statusCode: number; readonly headers: ReadonlyMap<string, string> } {
        const headers = new Map([
                ['content-type', 'application/json'],
                ['content-length', '10'],
            ]),
            reply = {
                statusCode,
                hasHeader: (name: string): boolean => headers.has(name),
                getHeader: (name: string): string | undefined => headers.get(name),
                header: (name: string, value: string): void => {
                    headers.set(name, value);
                },
                code: (status: number) => {
                    reply.statusCode = status;
                    return reply;
                },
                removeHeader: (name: string) => {
                    headers.delete(name);
                    return reply;
                },
            };

        if (policy !== undefined) {
            headers.set('cache-control', policy);
        }

        hook.call(
            {} as ThisParameterType<onSendHookHandler>,
            { method, headers: { 'if-none-match': ifNoneMatch } } as Parameters<onSendHookHandler>[0],
            reply as Parameters<onSendHookHandler>[1],
            payload,
            done,
        );

        return { statusCode: reply.statusCode, headers };
    }

    beforeEach(() => {
        hmacSha256 = vi.fn<IHashingPort['hmacSha256']>().mockReturnValue(digest);
        done = vi.fn<(error?: Error | null, payload?: unknown) => void>();
        hook = createHttpCacheHook({
            hmacSha256,
            hashPassword: vi.fn<IHashingPort['hashPassword']>(),
            verifyPassword: vi.fn<IHashingPort['verifyPassword']>(),
            simulatePasswordVerify: vi.fn<IHashingPort['simulatePasswordVerify']>(),
            verifyHmacSha256: vi.fn<IHashingPort['verifyHmacSha256']>(),
        });
    });

    it.each([
        { statusCode: HttpStatus.OK },
        { statusCode: HttpStatus.FORBIDDEN, policy: HttpCachePolicy.PRIVATE_REVALIDATE },
        { statusCode: HttpStatus.INTERNAL_SERVER_ERROR, policy: HttpCachePolicy.PUBLIC_REVALIDATE },
    ])('uses no-store when no policy applies to the response (%j)', (options) => {
        const { headers, statusCode } = runHook({ ...options, ifNoneMatch: '*' });

        expect(statusCode).toBe(options.statusCode);
        expect(headers.get('cache-control')).toBe('no-store');
        expect(headers.has('etag')).toBe(false);
        expect(hmacSha256).not.toHaveBeenCalled();
        expect(done).toHaveBeenCalledExactlyOnceWith();
    });

    it.each([
        { method: 'POST', policy: HttpCachePolicy.PRIVATE_REVALIDATE },
        { statusCode: HttpStatus.NO_CONTENT, policy: HttpCachePolicy.PRIVATE_REVALIDATE },
        { policy: HttpCachePolicy.NO_STORE },
        { payload: null, policy: HttpCachePolicy.PRIVATE_REVALIDATE },
        { payload: { data: 1 }, policy: HttpCachePolicy.PRIVATE_REVALIDATE },
    ])('skips validation for an ineligible response (%j)', (options) => {
        const { headers } = runHook({ ...options, ifNoneMatch: '*' });

        expect(headers.get('cache-control')).toBe(options.policy);
        expect(headers.has('etag')).toBe(false);
        expect(hmacSha256).not.toHaveBeenCalled();
        expect(done).toHaveBeenCalledExactlyOnceWith();
    });

    it.each([
        ['GET', '{"data":1}', HttpCachePolicy.PRIVATE_REVALIDATE],
        ['HEAD', Buffer.from('{"data":1}'), HttpCachePolicy.PUBLIC_REVALIDATE],
    ] as const)('validates the serialized %s response', (method, payload, policy) => {
        const { headers, statusCode } = runHook({ method, payload, policy, ifNoneMatch: 'W/"different"' });

        expect(statusCode).toBe(HttpStatus.OK);
        expect(headers.get('cache-control')).toBe(policy);
        expect(headers.get('etag')).toBe(etag);
        expect(hmacSha256).toHaveBeenCalledExactlyOnceWith('http-etag', payload);
        expect(done).toHaveBeenCalledExactlyOnceWith();
    });

    it.each([' * ', etag, `"${digest}"`, `W/"different", "${digest}" `])(
        'switches to a bodyless 304 when the client validator matches (%s)',
        (ifNoneMatch) => {
            const { headers, statusCode } = runHook({ policy: HttpCachePolicy.PRIVATE_REVALIDATE, ifNoneMatch });

            expect(statusCode).toBe(HttpStatus.NOT_MODIFIED);
            expect(headers.get('cache-control')).toBe('private, no-cache');
            expect(headers.get('etag')).toBe(etag);
            expect(headers.has('content-type')).toBe(false);
            expect(headers.has('content-length')).toBe(false);
            expect(done).toHaveBeenCalledExactlyOnceWith(null, null);
        },
    );

    it('leaves the payload with Fastify when a HEAD validator matches', () => {
        const { headers, statusCode } = runHook({
            method: 'HEAD',
            policy: HttpCachePolicy.PRIVATE_REVALIDATE,
            ifNoneMatch: etag,
        });

        expect(statusCode).toBe(HttpStatus.NOT_MODIFIED);
        expect(headers.get('etag')).toBe(etag);
        expect(done).toHaveBeenCalledExactlyOnceWith();
    });

    it('sends the representation when the client has no validator', () => {
        const { headers, statusCode } = runHook({ policy: HttpCachePolicy.PRIVATE_REVALIDATE });

        expect(statusCode).toBe(HttpStatus.OK);
        expect(headers.get('etag')).toBe(etag);
        expect(headers.get('content-type')).toBe('application/json');
        expect(headers.get('content-length')).toBe('10');
        expect(done).toHaveBeenCalledExactlyOnceWith();
    });
});
