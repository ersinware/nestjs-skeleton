/**
 * @file ip-tracker-resolver.adapter.spec.ts
 * @description Verifies canonical tracker identity from the trusted request IP.
 */

import type { FastifyRequest } from 'fastify';
import { IpTrackerResolverAdapter } from 'src/core/security/rate-limiting/adapter/ip-tracker-resolver.adapter';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it } from 'vitest';

describe('IpTrackerResolverAdapter', () => {
    /**
     * Resolver created for each scenario.
     */
    let resolver: IpTrackerResolverAdapter;

    beforeEach(() => {
        resolver = new IpTrackerResolverAdapter();
    });

    it.each([
        ['192.0.2.1', '192.0.2.1'],
        ['::ffff:192.0.2.1', '192.0.2.1'],
        ['2001:0db8:0000:0000:0000:0000:0000:0001', '2001:db8::1'],
        ['2001:db8::2', '2001:db8::2'],
    ])('uses the full canonical address for %s', (ip, expected) => {
        expect(
            resolver.resolve({
                ip,
                headers: { 'x-forwarded-for': '198.51.100.1' },
            } satisfies Pick<FastifyRequest, 'ip' | 'headers'> as unknown as FastifyRequest),
        ).toBe(expected);
    });

    it('rejects an invalid adapter IP even when a forwarded header supplies an address', () => {
        expect(() =>
            resolver.resolve({
                ip: '192.0.2.1, 198.51.100.1',
                headers: { 'x-forwarded-for': '198.51.100.1' },
            } satisfies Pick<FastifyRequest, 'ip' | 'headers'> as unknown as FastifyRequest),
        ).toThrow(expect.objectContaining({ kind: ExceptionKind.SYSTEM }));
    });
});
