/**
 * @file access-token-lifetime-policy.spec.ts
 * @description Verifies that access credentials expire within both configured and session limits.
 */

import { ConfigService } from '@nestjs/config';
import { ENV } from 'src/core/config';
import { AccessTokenLifetimePolicy } from 'src/core/security/auth/access-token-lifetime-policy';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('AccessTokenLifetimePolicy', () => {
    /**
     * Whole Unix seconds at the test clock's fixed instant.
     */
    const now = 1_789_257_600;

    /**
     * Policy configured with a 15-minute access lifetime.
     */
    let policy: AccessTokenLifetimePolicy;

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(now * 1000 + 500);
        policy = new AccessTokenLifetimePolicy(new ConfigService({ [ENV.JWT_ACCESS_TTL]: '15m' }));
    });

    afterEach(() => vi.useRealTimers());

    it('caps access expiry at the configured lifetime when refresh expires later', () => {
        expect(policy.getAccessExpiresAt(now + 3600)).toBe(now + 900);
    });

    it.each([300, -1])('preserves the earlier refresh deadline at %i seconds from now', (offset) => {
        const refreshExpiresAt = now + offset;

        expect(policy.getAccessExpiresAt(refreshExpiresAt)).toBe(refreshExpiresAt);
    });
});
