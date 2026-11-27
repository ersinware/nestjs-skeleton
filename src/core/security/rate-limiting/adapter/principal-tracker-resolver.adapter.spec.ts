/**
 * @file principal-tracker-resolver.adapter.spec.ts
 * @description Verifies that a principal tracker uses the verified subject.
 */

import type { AccessTokenPayload, AuthenticatedRequest } from 'src/core/security/auth';
import { PrincipalTrackerResolverAdapter } from 'src/core/security/rate-limiting/adapter/principal-tracker-resolver.adapter';
import { PrincipalType } from 'src/shared/domain/principal';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it } from 'vitest';

describe('PrincipalTrackerResolverAdapter', () => {
    /**
     * Resolver created for each scenario.
     */
    let resolver: PrincipalTrackerResolverAdapter;

    beforeEach(() => {
        resolver = new PrincipalTrackerResolverAdapter();
    });

    it.each([
        [PrincipalType.USER, 'session-a', '192.0.2.1'],
        [PrincipalType.ADMIN, 'session-b', '198.51.100.2'],
    ])('tracks the verified %s by subject without mixing in session or IP', (principalType, sid, ip) => {
        const sub = '019a1234-abcd-7def-8abc-123456789abc';

        expect(
            resolver.resolve({
                accessTokenPayload: { sub, principalType, sid } satisfies Pick<
                    AccessTokenPayload,
                    'sub' | 'principalType' | 'sid'
                >,
                ip,
            } as AuthenticatedRequest),
        ).toBe(sub);
    });

    it.each([{}, { accessTokenPayload: { sub: '' } }])(
        'rejects a missing subject without using request inputs (%j)',
        (identity) => {
            expect(() =>
                resolver.resolve({
                    ...identity,
                    ip: '192.0.2.1',
                    params: { id: '019a1234-abcd-7def-8abc-123456789abc' },
                    headers: { authorization: 'Bearer unverified' },
                } as unknown as AuthenticatedRequest),
            ).toThrow(expect.objectContaining({ kind: ExceptionKind.SYSTEM }));
        },
    );
});
