/**
 * @file response-pagination.dto.spec.ts
 * @description Verifies the total-page count returned for paginated results.
 */

import { ResponsePaginationDto } from 'src/core/http/pagination/dto/response-pagination.dto';
import { describe, expect, it } from 'vitest';

describe('ResponsePaginationDto', () => {
    it.each([
        [0, 0],
        [40, 2],
        [41, 3],
    ])('reports %i total items as %i pages at a limit of 20', (total, expectedPages) => {
        expect(new ResponsePaginationDto([], total, 1, 20).totalPages).toBe(expectedPages);
    });

    it('calculates the total page count independently of the current page and its item count', () => {
        const items = [{ id: 41 }] as const;

        expect(new ResponsePaginationDto(items, 41, 5, 10)).toMatchObject({
            items,
            total: 41,
            page: 5,
            limit: 10,
            totalPages: 5,
        });
    });
});
