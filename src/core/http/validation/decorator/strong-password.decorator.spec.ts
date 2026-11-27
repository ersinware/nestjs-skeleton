/**
 * @file strong-password.decorator.spec.ts
 * @description Verifies the password policy enforced by the HTTP property decorator.
 */

import { validateSync } from 'class-validator';
import { IsStrongPassword } from 'src/core/http/validation/decorator/strong-password.decorator';
import { describe, expect, it } from 'vitest';

describe('IsStrongPassword', () => {
    /**
     * Supplies raw password inputs to the production decorator.
     */
    class TestPasswordDto {
        /**
         * Password value before validation.
         */
        @IsStrongPassword()
        readonly password?: unknown;
    }

    it.each([
        ['the minimum length without a symbol', 'Abcdefg1'],
        ['the maximum length with a symbol', `Ab1!${'a'.repeat(124)}`],
    ] as const)('accepts a password at %s', (_, password) => {
        expect(validateSync(Object.assign(new TestPasswordDto(), { password }))).toEqual([]);
    });

    it.each([
        ['below the minimum length', 'Abcdef1', 'minLength'],
        ['above the maximum length', `Ab1!${'a'.repeat(125)}`, 'maxLength'],
        ['missing an uppercase letter', 'password123', 'matches'],
        ['missing a lowercase letter', 'PASSWORD123', 'matches'],
        ['missing a digit', 'Password!!!', 'matches'],
        ['empty', '', 'isNotEmpty'],
        ['null', null, 'isNotEmpty'],
        ['not a string', 12345678, 'isString'],
    ] as const)('rejects a password that is %s', (_, password, constraint) => {
        const [error] = validateSync(Object.assign(new TestPasswordDto(), { password }));

        expect(error?.property).toBe('password');
        expect(error?.constraints).toHaveProperty(constraint);
    });

    it('rejects an omitted password', () => {
        const [error] = validateSync(new TestPasswordDto());

        expect(error?.property).toBe('password');
        expect(error?.constraints).toHaveProperty('isNotEmpty');
    });
});
