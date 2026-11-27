/**
 * @file admin-avatar-change.spec.ts
 * @description Verifies canonical profile forms retain every upload-authorized field.
 */

import { canonicalizeAdminAvatarChangeForm } from 'src/module/admin/domain/admin-avatar-change';
import { describe, expect, it } from 'vitest';

describe('canonicalizeAdminAvatarChangeForm', () => {
    /**
     * Avatar-only form used as the baseline for individual field changes.
     */
    const form = {
        id: 'admin-1',
        avatarId: 'avatar-1',
        avatar: { sizeBytes: 1024, contentType: 'image/png' },
    } as const;

    it('retains the name slot when the upload only changes the avatar', () => {
        expect(canonicalizeAdminAvatarChangeForm(form)).toBe('["admin-1","avatar-1",null,1024,"image/png"]');
    });

    it('puts the supplied name in the fixed slot regardless of input property order', () => {
        expect(
            canonicalizeAdminAvatarChangeForm({
                name: 'Ada Öztürk',
                avatar: form.avatar,
                avatarId: form.avatarId,
                id: form.id,
            }),
        ).toBe('["admin-1","avatar-1","Ada Öztürk",1024,"image/png"]');
    });

    it.each([
        ['the account', { ...form, id: 'admin-2' }],
        ['the avatar version', { ...form, avatarId: 'avatar-2' }],
        ['the name', { ...form, name: 'Ada Öztürk' }],
        ['the file size', { ...form, avatar: { ...form.avatar, sizeBytes: 2048 } }],
        ['the media type', { ...form, avatar: { ...form.avatar, contentType: 'image/jpeg' } }],
    ] as const)('changes the proof input when %s changes', (_, changed) => {
        expect(canonicalizeAdminAvatarChangeForm(changed)).not.toBe(canonicalizeAdminAvatarChangeForm(form));
    });
});
