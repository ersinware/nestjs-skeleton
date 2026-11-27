/**
 * @file person-name.decorator.spec.ts
 * @description Verifies person-name character rules and optional input normalization.
 */

import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { IsPersonName } from 'src/core/http/validation/decorator/person-name.decorator';
import { describe, expect, it } from 'vitest';

describe('IsPersonName', () => {
    /**
     * Represents an input field that normalizes person names.
     */
    class InputNameDto {
        /**
         * Value being transformed and validated.
         */
        @IsPersonName()
        readonly name?: unknown;
    }

    /**
     * Represents a field that preserves the stored spelling.
     */
    class StoredNameDto {
        /**
         * Value that bypasses normalization.
         */
        @IsPersonName({ normalize: false })
        readonly name?: unknown;
    }

    it.each([
        'Jean-Luc Picard',
        "Mary O'Donnell",
        'Dr. Smith',
        'Ahmet Yılmaz',
        '王伟',
        'Niamh O’Connor',
        'A'.repeat(100),
    ])('accepts the allowed name %j', (name) => {
        expect(validateSync(plainToInstance(InputNameDto, { name }))).toEqual([]);
    });

    it('trims and NFC-normalizes input while preserving internal spaces', () => {
        const dto = plainToInstance(InputNameDto, { name: '  Jose\u0301  Silva  ' });

        expect(dto.name).toBe('José  Silva');
        expect(validateSync(dto)).toEqual([]);
    });

    it('preserves combining marks and trailing spaces when normalization is disabled', () => {
        const name = 'Jose\u0301 Silva ',
            dto = plainToInstance(StoredNameDto, { name });

        expect(dto.name).toBe(name);
        expect(validateSync(dto)).toEqual([]);
    });

    it.each([
        ['John1', 'matches'],
        ['-John', 'matches'],
        ['John\x00Doe', 'matches'],
        ['John\nDoe', 'matches'],
        ['  ', 'isNotEmpty'],
        ['A', 'minLength'],
        ['A'.repeat(101), 'maxLength'],
    ])('reports the expected validation failure for %j', (name, constraint) => {
        const [error] = validateSync(plainToInstance(InputNameDto, { name }));

        expect(error?.property).toBe('name');
        expect(error?.constraints).toHaveProperty(constraint);
    });

    it('preserves a non-string input for validation', () => {
        const dto = plainToInstance(InputNameDto, { name: 123 });

        expect(dto.name).toBe(123);
        expect(validateSync(dto)[0]?.constraints).toHaveProperty('isString');
    });

    it('rejects a trailing line break when the stored value is preserved', () => {
        expect(validateSync(plainToInstance(StoredNameDto, { name: 'John\n' }))[0]?.constraints).toHaveProperty(
            'matches',
        );
    });
});
