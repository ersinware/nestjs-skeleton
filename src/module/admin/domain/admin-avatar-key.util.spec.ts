/**
 * @file admin-avatar-key.util.spec.ts
 * @description Verifies the stable object namespaces shared by admin avatar uploads, delivery, and cleanup.
 */

import {
    buildAdminPendingAvatarKey,
    buildAdminPermanentAvatarKey,
} from 'src/module/admin/domain/admin-avatar-key.util';
import { describe, expect, it } from 'vitest';

describe('admin avatar object keys', () => {
    it.each([
        ['admin-1', 'avatar-1', 'pending/avatar/admin/admin-1/avatar-1', 'avatar/admin/admin-1/avatar-1'],
        ['admin-2', 'avatar-1', 'pending/avatar/admin/admin-2/avatar-1', 'avatar/admin/admin-2/avatar-1'],
        ['admin-1', 'avatar-2', 'pending/avatar/admin/admin-1/avatar-2', 'avatar/admin/admin-1/avatar-2'],
    ])('keeps pending and permanent keys distinct for %s and %s', (id, avatarId, pending, permanent) => {
        expect(buildAdminPendingAvatarKey(id, avatarId)).toBe(pending);
        expect(buildAdminPermanentAvatarKey(id, avatarId)).toBe(permanent);
    });
});
