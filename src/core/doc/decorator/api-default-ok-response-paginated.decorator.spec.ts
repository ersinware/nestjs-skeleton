/**
 * @file api-default-ok-response-paginated.decorator.spec.ts
 * @description Verifies the model references and examples documented for paginated responses.
 */

import { HttpStatus, type Type } from '@nestjs/common';
import { ApiProperty, ApiSchema, DECORATORS } from '@nestjs/swagger';
import { ApiDefaultOkResponsePaginated } from 'src/core/doc/decorator/api-default-ok-response-paginated.decorator';
import { describe, expect, it } from 'vitest';

/**
 * Item model whose published Swagger name differs from its constructor name.
 */
@ApiSchema({ name: 'ProfileSummary', description: 'A profile summary.' })
class ProfileDto {
    /**
     * Example display name returned for a profile.
     */
    @ApiProperty({ example: 'Ada' })
    readonly name!: string;
}

describe('ApiDefaultOkResponsePaginated', () => {
    /**
     * Applies the pagination decorator to a fresh method and reads its emitted response metadata.
     *
     * @param model DTO documented as an item on the page.
     * @returns The documented response, generated item property, and registered extra models.
     */
    function readPaginationMetadata(model: Type<unknown>): {
        readonly response: unknown;
        readonly schemaName: string | undefined;
        readonly items: unknown;
        readonly extraModels: unknown;
        readonly properties: unknown;
    } {
        const list = (): void => {};
        ApiDefaultOkResponsePaginated({ message: 'Profiles retrieved.', model })({ list }, 'list', { value: list });

        const responses = Reflect.getMetadata(DECORATORS.API_RESPONSE, list) as
                | Readonly<Record<number, { readonly type?: Type<unknown> }>>
                | undefined,
            response = responses?.[HttpStatus.OK],
            schema = response?.type;

        return {
            response,
            schemaName: schema?.name,
            items: schema && Reflect.getMetadata(DECORATORS.API_MODEL_PROPERTIES, schema.prototype as object, 'items'),
            extraModels: Reflect.getMetadata(DECORATORS.API_EXTRA_MODELS, list),
            properties:
                schema && Reflect.getMetadata(DECORATORS.API_MODEL_PROPERTIES_ARRAY, schema.prototype as object),
        };
    }

    it('documents a named 200 schema with pagination fields and items referencing the model schema', () => {
        const result = readPaginationMetadata(ProfileDto);

        expect(result.response).toMatchObject({ description: 'Profiles retrieved.' });
        expect(result.schemaName).toBe('PaginatedProfile');
        expect(result.extraModels).toStrictEqual([ProfileDto, expect.objectContaining({ name: 'PaginatedProfile' })]);
        expect(result.properties).toEqual(
            expect.arrayContaining([':page', ':limit', ':total', ':totalPages', ':items']),
        );
        expect(result.items).toMatchObject({
            type: 'array',
            items: { $ref: '#/components/schemas/ProfileSummary' },
            example: [{ name: 'Ada' }],
        });
    });

    it('derives examples for nested DTOs and arrays and preserves explicit falsy examples', () => {
        /**
         * Item model containing lazy and direct nested DTO references.
         */
        class ProfileGroupDto {
            /**
             * Owner resolved through a lazy reference.
             */
            @ApiProperty({ type: () => ProfileDto })
            readonly owner!: ProfileDto;

            /**
             * Members resolved through a direct DTO array reference.
             */
            @ApiProperty({ type: [ProfileDto] })
            readonly members!: readonly ProfileDto[];

            /**
             * An explicit falsy example.
             */
            @ApiProperty({ example: false })
            readonly active!: boolean;

            /**
             * Primitive whose metadata supplies no example.
             */
            @ApiProperty({ type: String })
            readonly note!: string;
        }

        expect(readPaginationMetadata(ProfileGroupDto).items).toMatchObject({
            example: [{ owner: { name: 'Ada' }, members: [{ name: 'Ada' }], active: false, note: null }],
        });
    });

    it('documents an empty example list for a model without Swagger property metadata', () => {
        /**
         * Item model with no documented properties from which to derive an example.
         */
        class EmptyDto {}

        expect(readPaginationMetadata(EmptyDto).items).toMatchObject({ example: [] });
    });
});
