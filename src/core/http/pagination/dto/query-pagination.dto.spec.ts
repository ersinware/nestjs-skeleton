/**
 * @file query-pagination.dto.spec.ts
 * @description Verifies pagination defaults, query conversion, and offset limits.
 */

import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { QueryPaginationDto } from 'src/core/http/pagination/dto/query-pagination.dto';
import { describe, expect, it } from 'vitest';

describe('QueryPaginationDto', () => {
    it.each([{}, { page: null, limit: null }])('uses valid defaults for %j', (input) => {
        const dto = plainToInstance(QueryPaginationDto, input);

        expect(dto).toMatchObject({ page: 1, limit: 20 });
        expect(validateSync(dto)).toEqual([]);
    });

    it.each([
        [
            { page: '101', limit: '100' },
            { page: 101, limit: 100 },
        ],
        [{ page: '501' }, { page: 501, limit: 20 }],
        [
            { page: '10001', limit: '1' },
            { page: 10001, limit: 1 },
        ],
    ])('accepts the maximum offset for %j', (input, expected) => {
        const dto = plainToInstance(QueryPaginationDto, input);

        expect(dto).toMatchObject(expected);
        expect(validateSync(dto)).toEqual([]);
    });

    it.each([{ page: '102', limit: '100' }, { page: '502' }, { page: '10002', limit: '1' }])(
        'rejects an offset above the maximum for %j',
        (input) => {
            const [error] = validateSync(plainToInstance(QueryPaginationDto, input));

            expect(error?.property).toBe('page');
            expect(error?.constraints).toHaveProperty('paginationWindow');
        },
    );

    it.each([
        ['page', { page: '101.5', limit: '100' }],
        ['page', { page: 'abc', limit: '100' }],
        ['limit', { page: '10001', limit: '1.5' }],
        ['limit', { page: '10001', limit: 'abc' }],
    ] as const)('reports the invalid %s field without a second offset error for %j', (property, input) => {
        const errors = validateSync(plainToInstance(QueryPaginationDto, input));

        expect(errors.map((error) => error.property)).toEqual([property]);
        expect(errors[0]?.constraints).toHaveProperty('isInt');
        expect(errors[0]?.constraints).not.toHaveProperty('paginationWindow');
    });

    it.each([
        ['page', { page: '0' }, 'min'],
        ['limit', { limit: '' }, 'min'],
        ['limit', { limit: '101' }, 'max'],
    ] as const)('enforces the bounds of %s for %j', (property, input, constraint) => {
        const [error] = validateSync(plainToInstance(QueryPaginationDto, input));

        expect(error?.property).toBe(property);
        expect(error?.constraints).toHaveProperty(constraint);
    });
});
