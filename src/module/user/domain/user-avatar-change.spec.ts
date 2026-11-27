/**
 * @file user-avatar-change.spec.ts
 * @description Verifies canonical profile forms retain every upload-authorized field.
 */

import { canonicalizeUserAvatarChangeForm } from 'src/module/user/domain/user-avatar-change';
import { describe, expect, it } from 'vitest';

describe('canonicalizeUserAvatarChangeForm', () => {
    /**
     * Avatar-only form used as the baseline for changes to the upload proof.
     */
    const form = {
        id: 'user-1',
        avatarId: 'avatar-1',
        avatar: { sizeBytes: 1024, contentType: 'image/png' },
    } as const;

    it('retains the empty name slot for an avatar-only upload', () => {
        expect(canonicalizeUserAvatarChangeForm(form)).toBe('["user-1","avatar-1",null,1024,"image/png"]');
    });

    it('puts the supplied name in the fixed slot regardless of input property order', () => {
        expect(
            canonicalizeUserAvatarChangeForm({
                name: 'Ada Öztürk',
                avatar: form.avatar,
                avatarId: form.avatarId,
                id: form.id,
            }),
        ).toBe('["user-1","avatar-1","Ada Öztürk",1024,"image/png"]');
    });

    it.each([
        ['the account', { ...form, id: 'user-2' }],
        ['the avatar version', { ...form, avatarId: 'avatar-2' }],
        ['the file size', { ...form, avatar: { ...form.avatar, sizeBytes: 2048 } }],
        ['the media type', { ...form, avatar: { ...form.avatar, contentType: 'image/jpeg' } }],
    ] as const)('changes the proof input when %s changes', (_, changed) => {
        expect(canonicalizeUserAvatarChangeForm(changed)).not.toBe(canonicalizeUserAvatarChangeForm(form));
    });
});
