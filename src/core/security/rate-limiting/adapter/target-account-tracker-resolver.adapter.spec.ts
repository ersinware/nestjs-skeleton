/**
 * @file target-account-tracker-resolver.adapter.spec.ts
 * @description Verifies target email and UUID tracker validation and canonicalization.
 */

import type { FastifyRequest } from 'fastify';
import { EMAIL_MAX_LENGTH } from 'src/core/http';
import type { IHashingPort } from 'src/core/security/hashing';
import { TargetAccountTrackerResolverAdapter } from 'src/core/security/rate-limiting/adapter/target-account-tracker-resolver.adapter';
import { RateLimitTrackerField } from 'src/core/security/rate-limiting/rate-limit-policy';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('TargetAccountTrackerResolverAdapter', () => {
    let /**
         * Captures the purpose and canonical value sent to the hashing port.
         */
        hmacSha256: Mock<IHashingPort['hmacSha256']>,
        /**
         * Resolver created for each scenario.
         */
        resolver: TargetAccountTrackerResolverAdapter;

    beforeEach(() => {
        hmacSha256 = vi.fn<IHashingPort['hmacSha256']>();
        resolver = new TargetAccountTrackerResolverAdapter({
            hmacSha256,
            hashPassword: vi.fn<IHashingPort['hashPassword']>(),
            verifyPassword: vi.fn<IHashingPort['verifyPassword']>(),
            simulatePasswordVerify: vi.fn<IHashingPort['simulatePasswordVerify']>(),
            verifyHmacSha256: vi.fn<IHashingPort['verifyHmacSha256']>(),
        });
    });

    describe('email tracker', () => {
        it('hashes the trimmed email in its own digest context while preserving case and aliases', () => {
            const rawEmail = ' \tUser+alias@example.test\n',
                digest = 'a'.repeat(64),
                body = { email: rawEmail, password: 'irrelevant' } as const;

            hmacSha256.mockReturnValue(digest);

            expect(resolver.resolve({ body } as FastifyRequest, RateLimitTrackerField.TARGET_EMAIL)).toBe(digest);
            expect(hmacSha256).toHaveBeenCalledExactlyOnceWith('rate-limit-target-email', 'User+alias@example.test');
            expect(body.email).toBe(rawEmail);
        });

        it.each([
            null,
            [{ email: 'user@example.test' }],
            {},
            { email: 42 },
            { email: '   ' },
            { email: 'invalid' },
            { email: `user@${'a'.repeat(EMAIL_MAX_LENGTH)}.test` },
        ])('rejects invalid email input without hashing (%j)', (body) => {
            expect(() => resolver.resolve({ body } as FastifyRequest, RateLimitTrackerField.TARGET_EMAIL)).toThrow(
                expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT }),
            );
            expect(hmacSha256).not.toHaveBeenCalled();
        });
    });

    describe('route ID tracker', () => {
        it('canonicalizes UUID v7 to lowercase and leaves the route parameter intact', () => {
            const id = '019A1234-ABCD-7DEF-8ABC-123456789ABC',
                params = { id } as const;

            expect(resolver.resolve({ params } as FastifyRequest, RateLimitTrackerField.TARGET_ID)).toBe(
                '019a1234-abcd-7def-8abc-123456789abc',
            );
            expect(params.id).toBe(id);
            expect(hmacSha256).not.toHaveBeenCalled();
        });

        it.each([
            null,
            [{ id: '019a1234-abcd-7def-8abc-123456789abc' }],
            {},
            { id: 42 },
            { id: '550e8400-e29b-41d4-a716-446655440000' },
            { id: '019a1234-abcd-7def-8abc-123456789abc ' },
        ])('rejects invalid route ID input (%j)', (params) => {
            expect(() => resolver.resolve({ params } as FastifyRequest, RateLimitTrackerField.TARGET_ID)).toThrow(
                expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT }),
            );
        });
    });

    it('reports an unsupported tracker field as a system failure', () => {
        expect(() => resolver.resolve({} as FastifyRequest, 'unsupported' as RateLimitTrackerField)).toThrow(
            expect.objectContaining({
                kind: ExceptionKind.SYSTEM,
                context: { class: TargetAccountTrackerResolverAdapter.name, method: 'resolve', field: 'unsupported' },
            }),
        );
        expect(hmacSha256).not.toHaveBeenCalled();
    });
});
