/**
 * @file audit-context.hook.spec.ts
 * @description Verifies which transport facts the audit hook publishes to the request continuation.
 */

import { getAuditContext, type AuditContext } from 'src/core/observability/audit/audit-context';
import { auditContextHook } from 'src/core/observability/audit/hook/audit-context.hook';
import { describe, expect, it } from 'vitest';

describe('auditContextHook', () => {
    /**
     * Runs the production hook and captures the context visible to its continuation.
     *
     * @param options.url Raw request URL.
     * @param options.route Matched route template, if Fastify matched a route.
     * @param options.userAgent Client-supplied header, if present.
     * @returns The contexts observed by each invocation of the request continuation.
     */
    function captureAuditContext({
        url,
        route,
        userAgent,
    }: {
        readonly url: string;
        readonly route?: string;
        readonly userAgent?: string;
    }): readonly (Readonly<AuditContext> | undefined)[] {
        const observed: (Readonly<AuditContext> | undefined)[] = [];

        auditContextHook(
            {
                ip: '192.0.2.10',
                method: 'GET',
                url,
                routeOptions: { url: route },
                headers: userAgent === undefined ? {} : { 'user-agent': userAgent },
            } as Parameters<typeof auditContextHook>[0],
            {} as Parameters<typeof auditContextHook>[1],
            () => {
                observed.push(getAuditContext());
            },
        );

        return observed;
    }

    it('uses the matched route and copies bounded transport facts', () => {
        expect(
            captureAuditContext({ url: '/users/42?secret=example', route: '/users/:id', userAgent: 'test-client' }),
        ).toStrictEqual([
            {
                remoteAddress: '192.0.2.10',
                route: '/users/:id',
                method: 'GET',
                userAgent: 'test-client',
            },
        ]);
    });

    it.each(['/missing?secret=example', '/missing'])(
        'uses only the path for an unmatched URL %s and omits an absent user agent',
        (url) => {
            expect(captureAuditContext({ url })).toStrictEqual([
                {
                    remoteAddress: '192.0.2.10',
                    route: '/missing',
                    method: 'GET',
                },
            ]);
        },
    );

    it('keeps only the first 256 characters of a long user agent', () => {
        const prefix = 'a'.repeat(256);

        expect(captureAuditContext({ url: '/users', userAgent: `${prefix}discarded` })).toMatchObject([
            { userAgent: prefix },
        ]);
    });
});
