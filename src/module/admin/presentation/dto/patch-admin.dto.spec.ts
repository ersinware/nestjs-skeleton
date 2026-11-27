/**
 * @file patch-admin.dto.spec.ts
 * @description Verifies the admin profile DTO's avatar and upload token pairing rule.
 */

import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { PatchAdminDto } from 'src/module/admin/presentation/dto/patch-admin.dto';
import { describe, expect, it } from 'vitest';

describe('PatchAdminDto', () => {
    const /**
         * Valid avatar details for isolating the pairing rule from file validation.
         */
        avatar = { sizeBytes: 1024, contentType: 'image/png' } as const,
        /**
         * Syntactically valid token for DTO validation.
         */
        uploadToken = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmaXh0dXJlIn0.c2ln';

    it('accepts a name change without either avatar field', () => {
        expect(validateSync(plainToInstance(PatchAdminDto, { name: 'Robin Example' }))).toEqual([]);
    });

    it('accepts an avatar change with its upload token', () => {
        expect(validateSync(plainToInstance(PatchAdminDto, { avatar, uploadToken }))).toEqual([]);
    });

    it.each([
        { scenario: 'only the avatar is provided', input: { avatar }, invalidFields: ['uploadToken'] },
        { scenario: 'only the upload token is provided', input: { uploadToken }, invalidFields: ['avatar'] },
        {
            scenario: 'only a null avatar is provided',
            input: { avatar: null },
            invalidFields: ['avatar', 'uploadToken'],
        },
        {
            scenario: 'only a null upload token is provided',
            input: { uploadToken: null },
            invalidFields: ['avatar', 'uploadToken'],
        },
    ])('rejects an incomplete avatar change when $scenario', ({ input, invalidFields }) => {
        expect(
            validateSync(plainToInstance(PatchAdminDto, input))
                .map(({ property }) => property)
                .sort(),
        ).toEqual(invalidFields);
    });
});
