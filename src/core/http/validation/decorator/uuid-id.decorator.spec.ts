/**
 * @file uuid-id.decorator.spec.ts
 * @description Verifies UUID versions, omission, and nullability for identifier fields.
 */

import { DECORATORS } from '@nestjs/swagger';
import { validateSync } from 'class-validator';
import { isUUID } from 'src/core/http/validation/decorator/uuid-id.decorator';
import { describe, expect, it } from 'vitest';

describe('isUUID', () => {
    const /**
         * A supported entity identifier.
         */
        v7 = '018f43c3-6bb3-7d72-911e-848821a837c3',
        /**
         * An identifier accepted when the version is unrestricted.
         */
        v4 = 'b33c6898-66cd-4e12-a8c8-bd20ec7c7f8f';

    /**
     * Creates a DTO instance with the selected UUID policy.
     *
     * @param options UUID version, optionality, or nullability overrides.
     * @returns A fresh DTO instance containing the decorated identifier.
     */
    function createDto(options?: Parameters<typeof isUUID>[1]): object {
        /**
         * Supplies an identifier for isolated validation.
         */
        class IdentifierDto {
            /**
             * Raw identifier value before validation.
             */
            @isUUID('The identifier', options)
            readonly id?: unknown;
        }

        return new IdentifierDto();
    }

    it.each([
        [v7, true],
        [v4, false],
        ['not-a-uuid', false],
        ['', false],
        [null, false],
    ] as const)('validates %j using UUID v7 by default', (id, accepted) => {
        expect(validateSync(Object.assign(createDto(), { id })).length === 0).toBe(accepted);
    });

    it.each([
        [v7, true],
        [v4, true],
        ['not-a-uuid', false],
    ] as const)('validates %j with all UUID versions enabled', (id, accepted) => {
        expect(validateSync(Object.assign(createDto({ version: 'all' }), { id })).length === 0).toBe(accepted);
    });

    it.each([
        [{}, false, false],
        [{ optional: true }, true, false],
        [{ nullable: true }, false, true],
        [{ optional: true, nullable: true }, true, true],
    ] as const)('applies omission and nullability independently for %j', (options, optional, nullable) => {
        expect(validateSync(createDto(options)).length === 0).toBe(optional);
        expect(validateSync(Object.assign(createDto(options), { id: null })).length === 0).toBe(nullable);
        expect(validateSync(Object.assign(createDto(options), { id: v7 }))).toEqual([]);
        expect(validateSync(Object.assign(createDto(options), { id: '' }))[0]?.constraints).toHaveProperty(
            'isNotEmpty',
        );
    });

    it.each([
        [{}, { example: v7 }],
        [{ version: 'all' }, { example: v4 }],
        [{ optional: true }, { required: false }],
        [{ nullable: true }, { nullable: true }],
    ] as const)('publishes UUID property metadata for %j', (options, expected) => {
        expect(
            Reflect.getMetadata(
                DECORATORS.API_MODEL_PROPERTIES,
                Object.getPrototypeOf(createDto(options)) as object,
                'id',
            ),
        ).toMatchObject({ type: 'string', format: 'uuid', description: 'The identifier.', example: v7, ...expected });
    });
});
