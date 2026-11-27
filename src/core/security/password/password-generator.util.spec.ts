/**
 * @file password-generator.util.spec.ts
 * @description Verifies the length and character requirements of generated passwords.
 */

import { randomInt } from 'node:crypto';
import { generateSecurePassword } from 'src/core/security/password/password-generator.util';
import { describe, expect, it, vi } from 'vitest';

vi.mock('node:crypto', { spy: true });

describe('generateSecurePassword', () => {
    it.each([
        { scenario: 'default', length: undefined, expectedLength: 16, pickLastIndex: false },
        { scenario: 'minimum policy', length: 8, expectedLength: 8, pickLastIndex: true },
        { scenario: 'maximum policy', length: 128, expectedLength: 128, pickLastIndex: false },
    ])(
        'generates a password of the $scenario length with every required character class',
        ({ length, expectedLength, pickLastIndex }) => {
            const selectIndex = vi.mocked<(max: number) => number>(randomInt);
            // Use both ends of the pool so filler characters cannot hide a missing required class.
            selectIndex.mockImplementation((max) => (pickLastIndex ? max - 1 : 0));

            try {
                const password = generateSecurePassword(length);

                expect(password).toHaveLength(expectedLength);
                expect(password).toMatch(/[A-Z]/);
                expect(password).toMatch(/[a-z]/);
                expect(password).toMatch(/[0-9]/);
                expect(password).toMatch(/[^A-Za-z0-9\s]/);
            } finally {
                selectIndex.mockRestore();
            }
        },
    );
});
