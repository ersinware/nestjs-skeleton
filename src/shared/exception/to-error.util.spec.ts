/**
 * @file to-error.util.spec.ts
 * @description Verifies normalization of thrown values into Error instances without losing original causes.
 */

import { toError } from 'src/shared/exception/to-error.util';
import { describe, expect, it } from 'vitest';

describe('toError', () => {
    it.each<readonly [string, Error]>([
        ['a standard Error', new Error('Original failure.')],
        ['an Error subclass', new TypeError('Invalid type.')],
    ])('returns %s unchanged', (_, error) => {
        expect(toError(error)).toBe(error);
    });

    it.each<readonly [string, unknown, string]>([
        ['a string', 'Something failed.', 'Something failed.'],
        ['a number', 503, '503'],
        ['a boolean', false, 'false'],
        ['null', null, 'null'],
        ['undefined', undefined, 'undefined'],
        ['a plain object', { detail: 'failure' }, '[object Object]'],
        [
            'an error-like plain object with a message',
            { message: 'Upstream failure.', detail: 'ignored' },
            'Upstream failure.',
        ],
        ['a plain object with an empty message', { message: '' }, '[object Object]'],
        ['a plain object with a whitespace message', { message: '   ' }, '[object Object]'],
        ['a plain object with a non-string message', { message: 500 }, '[object Object]'],
        ['a symbol', Symbol('failure'), 'Symbol(failure)'],
    ])('wraps %s into an Error while retaining the original value as cause', (_, value, expectedMessage) => {
        const wrapped = toError(value);

        expect(wrapped).toBeInstanceOf(Error);
        expect(wrapped.message).toBe(expectedMessage);
        expect(wrapped.cause).toBe(value);
    });

    it.each<readonly [string, () => unknown]>([
        ['a null-prototype object', () => Object.create(null) as unknown],
        [
            'an object whose message getter throws',
            () => ({
                get message(): string {
                    throw new Error('Cannot read message.');
                },
            }),
        ],
        [
            'an object whose toString throws',
            () => ({
                toString(): string {
                    throw new Error('Cannot stringify.');
                },
            }),
        ],
        [
            'an object whose Symbol.toPrimitive throws',
            () => ({
                [Symbol.toPrimitive](): string {
                    throw new Error('Cannot convert.');
                },
            }),
        ],
    ])('falls back to a generic message and retains cause when string conversion throws for %s', (_, createValue) => {
        const value = createValue(),
            wrapped = toError(value);

        expect(wrapped).toBeInstanceOf(Error);
        expect(wrapped.message).toBe('Non-Error value thrown');
        expect(wrapped.cause).toBe(value);
    });
});
