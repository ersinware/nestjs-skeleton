/**
 * @file admin-activation.spec.ts
 * @description Verifies the canonical form bound to an admin activation upload proof.
 */

import { canonicalizeAdminActivationForm } from 'src/module/admin/domain/admin-activation';
import { describe, expect, it } from 'vitest';

describe('canonicalizeAdminActivationForm', () => {
    /**
     * Activation form with a password whose exact characters must be retained.
     */
    const form = {
        id: 'admin-1',
        inviteId: 'invite-1',
        password: ' Pass"🔑 ',
        avatar: { sizeBytes: 1024, contentType: 'image/png' },
    } as const;

    it('keeps the canonical field order and preserves every password character', () => {
        expect(canonicalizeAdminActivationForm(form)).toBe(
            String.raw`["admin-1","invite-1"," Pass\"🔑 ",1024,"image/png"]`,
        );
    });

    it.each([
        ['the account', { ...form, id: 'admin-2' }],
        ['the invitation', { ...form, inviteId: 'invite-2' }],
        ['the password', { ...form, password: 'Pass"🔑' }],
        ['the file size', { ...form, avatar: { ...form.avatar, sizeBytes: 2048 } }],
        ['the media type', { ...form, avatar: { ...form.avatar, contentType: 'image/jpeg' } }],
    ] as const)('changes the proof input when %s changes', (_, changed) => {
        expect(canonicalizeAdminActivationForm(changed)).not.toBe(canonicalizeAdminActivationForm(form));
    });
});
