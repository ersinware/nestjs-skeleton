/**
 * @file user-avatar-key.util.spec.ts
 * @description Verifies stable object keys for user avatar uploads, delivery, and cleanup.
 */

import { buildUserPendingAvatarKey, buildUserPermanentAvatarKey } from 'src/module/user/domain/user-avatar-key.util';
import { describe, expect, it } from 'vitest';

describe('user avatar object keys', () => {
    it('uses the account identity as the initial avatar version in both namespaces', () => {
        const id = 'user-1';

        expect(buildUserPendingAvatarKey(id, id)).toBe('pending/avatar/user/user-1/user-1');
        expect(buildUserPermanentAvatarKey(id, id)).toBe('avatar/user/user-1/user-1');
    });

    it.each([
        ['user-1', 'avatar-1', 'pending/avatar/user/user-1/avatar-1', 'avatar/user/user-1/avatar-1'],
        ['user-2', 'avatar-1', 'pending/avatar/user/user-2/avatar-1', 'avatar/user/user-2/avatar-1'],
        ['user-1', 'avatar-2', 'pending/avatar/user/user-1/avatar-2', 'avatar/user/user-1/avatar-2'],
    ])('keeps pending and permanent keys distinct for %s and %s', (id, avatarId, pending, permanent) => {
        expect(buildUserPendingAvatarKey(id, avatarId)).toBe(pending);
        expect(buildUserPermanentAvatarKey(id, avatarId)).toBe(permanent);
    });
});
