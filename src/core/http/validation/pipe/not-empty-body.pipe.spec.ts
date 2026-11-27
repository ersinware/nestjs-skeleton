/**
 * @file not-empty-body.pipe.spec.ts
 * @description Verifies that body validation only accepts non-empty objects.
 */

import { NotEmptyBodyPipe } from 'src/core/http/validation/pipe/not-empty-body.pipe';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it } from 'vitest';

describe('NotEmptyBodyPipe', () => {
    /**
     * Pipe created independently for each input.
     */
    let pipe: NotEmptyBodyPipe;

    beforeEach(() => {
        pipe = new NotEmptyBodyPipe();
    });

    it.each([[undefined], [null], [''], ['hello'], [123], [true], [[]], [[1]], [{}]])(
        'rejects %j as a body',
        (value) => {
            expect(() => pipe.transform(value, { type: 'body' })).toThrow(
                expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT }),
            );
        },
    );

    it('returns a non-empty object unchanged even when its field value is falsy', () => {
        const body = { active: false } as const;

        expect(pipe.transform(body, { type: 'body' })).toBe(body);
    });

    it.each([
        ['query', {}],
        ['param', undefined],
        ['custom', null],
    ] as const)('passes %s arguments through unchanged', (type, value) => {
        expect(pipe.transform(value, { type })).toBe(value);
    });
});
