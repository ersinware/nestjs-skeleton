/**
 * @file hashing.adapter.spec.ts
 * @description Verifies password hashing profiles, simulated verification, and HMAC binding.
 */

import { ConfigService } from '@nestjs/config';
import * as argon2 from 'argon2';
import { ENV, Environment } from 'src/core/config';
import { HashingAdapter } from 'src/core/security/hashing/adapter/hashing.adapter';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Observe the startup hash and its reuse through immutable ESM exports while running real Argon2 operations.
vi.mock('argon2', { spy: true });

describe('HashingAdapter', () => {
    /**
     * Adapter with the test cost profile and a fixed test-only key.
     */
    let adapter: HashingAdapter;

    /**
     * Builds an adapter with the selected Argon2 profile and the key used by the HMAC test vectors.
     *
     * @param environment Environment selecting the password hashing profile.
     * @returns A fresh hashing adapter.
     */
    function createAdapter(environment: Environment): HashingAdapter {
        return new HashingAdapter(
            new ConfigService({
                [ENV.NODE_ENV]: environment,
                [ENV.HASHING_KEY]: 'test-only-hashing-key-not-for-production',
            }),
        );
    }

    beforeEach(() => {
        adapter = createAdapter(Environment.TEST);
    });

    describe('hashPassword', () => {
        it.each([
            [Environment.TEST, /^\$argon2id\$v=\d+\$m=8,t=1,p=1\$/],
            [Environment.PRODUCTION, /^\$argon2id\$v=\d+\$m=19456,t=2,p=1\$/],
        ])('encodes the Argon2id cost profile for %s', async (environment, expectedProfile) => {
            expect(await createAdapter(environment).hashPassword('test-password')).toMatch(expectedProfile);
        });
    });

    describe('verifyPassword', () => {
        it('accepts the original password and rejects a different one', async () => {
            const password = 'test-password',
                hash = await adapter.hashPassword(password);

            await expect(adapter.verifyPassword(hash, password)).resolves.toBe(true);
            await expect(adapter.verifyPassword(hash, 'wrong-password')).resolves.toBe(false);
        });
    });

    describe('simulatePasswordVerify', () => {
        it('reuses the password hash prepared at startup for each simulated verification', async () => {
            const hash = vi.mocked(argon2.hash),
                verify = vi.mocked(argon2.verify);

            await adapter.onModuleInit();
            expect(hash).toHaveBeenCalledTimes(1);

            await adapter.simulatePasswordVerify('first-attempt');
            await adapter.simulatePasswordVerify('second-attempt');

            const placeholderHash = verify.mock.calls[0]?.[0];

            expect(placeholderHash).toMatch(/^\$argon2id\$v=\d+\$m=8,t=1,p=1\$/);
            expect(verify).toHaveBeenCalledTimes(2);
            expect(verify).toHaveBeenNthCalledWith(1, placeholderHash, 'first-attempt');
            expect(verify).toHaveBeenNthCalledWith(2, placeholderHash, 'second-attempt');
            expect(hash).toHaveBeenCalledTimes(1);
        });
    });

    describe('hmacSha256', () => {
        it.each([
            ['UTF-8 text', '🔑', '4b797944dcbefef2367c90d95709efddbec62ffc0275c23a8a52ab430d37941b'],
            [
                'raw bytes',
                new Uint8Array([0x00, 0xff]),
                '57f11967d4b1c0e117c289dfcbac39b1e124f3336bc2192e8c50dfb9215431b4',
            ],
        ] as const)('length-prefixes the UTF-8 context and preserves %s', (_, value, expectedDigest) => {
            expect(adapter.hmacSha256('şifre', value)).toBe(expectedDigest);
        });

        it('separates context and value pairs with the same concatenation', () => {
            expect(adapter.hmacSha256('ab', 'c')).not.toBe(adapter.hmacSha256('a', 'bc'));
        });
    });

    describe('verifyHmacSha256', () => {
        it('accepts the digest for the original binding', () => {
            const context = 'purpose',
                value = 'value';

            expect(adapter.verifyHmacSha256(context, value, adapter.hmacSha256(context, value))).toBe(true);
        });

        it.each([
            ['context', 'other-purpose', 'value'],
            ['value', 'purpose', 'changed-value'],
        ])('rejects the digest when the %s changes', (_, context, value) => {
            expect(adapter.verifyHmacSha256(context, value, adapter.hmacSha256('purpose', 'value'))).toBe(false);
        });

        it('returns false for a digest of a different length', () => {
            expect(adapter.verifyHmacSha256('purpose', 'value', 'short')).toBe(false);
        });
    });
});
