/**
 * @file user-registration.spec.ts
 * @description Verifies the canonical form bound to a user registration upload proof.
 */

import { canonicalizeUserRegistrationForm } from 'src/module/user/domain/user-registration';
import { describe, expect, it } from 'vitest';

describe('canonicalizeUserRegistrationForm', () => {
    /**
     * Registration input with unrelated command metadata and a password that must be preserved verbatim.
     */
    const form = {
        avatar: { sizeBytes: 1024, contentType: 'image/png' },
        password: ' Pass"🔑 ',
        name: 'Deniz',
        email: 'avatar@example.test',
        idempotencyRequest: { key: 'request', canonicalValue: 'metadata' },
    } as const;

    it('serializes only authorized fields in canonical order and preserves the password verbatim', () => {
        expect(canonicalizeUserRegistrationForm(form)).toBe(
            String.raw`["avatar@example.test","Deniz"," Pass\"🔑 ",1024,"image/png"]`,
        );
    });

    it.each([
        ['the email', { ...form, email: 'other@example.test' }],
        ['the name', { ...form, name: 'Ekin' }],
        ['the password', { ...form, password: 'Pass"🔑' }],
        ['the file size', { ...form, avatar: { ...form.avatar, sizeBytes: 2048 } }],
        ['the media type', { ...form, avatar: { ...form.avatar, contentType: 'image/jpeg' } }],
    ] as const)('changes the proof input when %s changes', (_, changed) => {
        expect(canonicalizeUserRegistrationForm(changed)).not.toBe(canonicalizeUserRegistrationForm(form));
    });
});
