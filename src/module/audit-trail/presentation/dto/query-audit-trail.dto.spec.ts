/**
 * @file query-audit-trail.dto.spec.ts
 * @description Verifies the audit trail query's cross-field date range validation.
 */

import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { QueryAuditTrailDto } from 'src/module/audit-trail/presentation/dto/query-audit-trail.dto';
import { describe, expect, it } from 'vitest';

describe('QueryAuditTrailDto', () => {
    const /**
         * Earlier instant used to compare the range bounds.
         */
        earlier = '2026-01-01T00:00:00.000Z',
        /**
         * Later instant used to compare the range bounds.
         */
        later = '2026-01-02T00:00:00.000Z';

    it.each([
        { scenario: 'the lower bound is earlier', input: { from: earlier, to: later } },
        {
            scenario: 'both bounds identify the same instant',
            input: { from: earlier, to: '2026-01-01T03:00:00+03:00' },
        },
        { scenario: 'only the lower bound is supplied', input: { from: earlier } },
        { scenario: 'only the upper bound is supplied', input: { to: later } },
        { scenario: 'neither bound is supplied', input: {} },
    ])('accepts the range when $scenario', ({ input }) => {
        expect(validateSync(plainToInstance(QueryAuditTrailDto, input))).toEqual([]);
    });

    it('rejects a lower bound that is later than the upper bound', () => {
        expect(
            validateSync(plainToInstance(QueryAuditTrailDto, { from: later, to: earlier })).map(
                ({ property, constraints }) => ({ property, constraints }),
            ),
        ).toEqual([
            {
                property: 'from',
                constraints: { auditTrailTimeRange: "The 'from' date cannot be later than the 'to' date." },
            },
        ]);
    });

    it.each([
        { invalidField: 'from', input: { from: 'invalid-date', to: later } },
        { invalidField: 'to', input: { from: earlier, to: 'invalid-date' } },
    ])('reports only the field error when $invalidField is invalid', ({ invalidField, input }) => {
        expect(
            validateSync(plainToInstance(QueryAuditTrailDto, input)).map(({ property, constraints }) => ({
                property,
                rules: Object.keys(constraints ?? {}),
            })),
        ).toEqual([{ property: invalidField, rules: ['isDate'] }]);
    });
});
