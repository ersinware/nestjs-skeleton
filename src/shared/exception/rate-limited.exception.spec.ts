/**
 * @file rate-limited.exception.spec.ts
 * @description Verifies RateLimitedException construction and structural retry-delay narrowing.
 */

import { ExceptionKind } from 'src/shared/exception/exception-kind.enum';
import {
    RateLimitedException,
    RateLimitedMessage,
    isRateLimitedException,
} from 'src/shared/exception/rate-limited.exception';
import { describe, expect, it } from 'vitest';

describe('RateLimitedException', () => {
    it('stores the retry delay, default message, and rate-limited kind', () => {
        const exception = new RateLimitedException(30);

        expect(exception.name).toBe(RateLimitedException.name);
        expect(exception.kind).toBe(ExceptionKind.RATE_LIMITED);
        expect(exception.retryAfterSeconds).toBe(30);
        expect(exception.message).toBe(RateLimitedMessage.DEFAULT);
    });

    it('preserves a custom message and exception options', () => {
        const cause = new Error('Counter exhausted.'),
            context = { class: 'RateLimitGuard', method: 'canActivate' } as const,
            exception = new RateLimitedException(15, 'Request budget exhausted.', {
                cause,
                context,
            });

        expect(exception.retryAfterSeconds).toBe(15);
        expect(exception.message).toBe('Request budget exhausted.');
        expect(exception.cause).toBe(cause);
        expect(exception.context).toStrictEqual(context);
    });

    describe('isRateLimitedException', () => {
        it.each([1, 60, Number.MAX_SAFE_INTEGER])(
            'accepts a RateLimitedException with positive safe integer retry delay %i',
            (retryAfterSeconds) => {
                expect(isRateLimitedException(new RateLimitedException(retryAfterSeconds))).toBe(true);
            },
        );

        it('accepts a structurally equivalent object with a positive safe integer retry delay', () => {
            expect(isRateLimitedException({ kind: ExceptionKind.RATE_LIMITED, retryAfterSeconds: 12 })).toBe(true);
        });

        it.each<readonly [string, unknown]>([
            ['null', null],
            ['undefined', undefined],
            ['a primitive', 60],
            ['a native Error', new Error('Too many requests.')],
            ['a different taxonomy kind', { kind: ExceptionKind.INVALID_INPUT, retryAfterSeconds: 60 }],
            ['a missing retry delay', { kind: ExceptionKind.RATE_LIMITED }],
            ['a string retry delay', { kind: ExceptionKind.RATE_LIMITED, retryAfterSeconds: '60' }],
            ['a zero retry delay', new RateLimitedException(0)],
            ['a negative retry delay', new RateLimitedException(-5)],
            ['a fractional retry delay', new RateLimitedException(1.5)],
            ['NaN', new RateLimitedException(Number.NaN)],
            ['Infinity', new RateLimitedException(Number.POSITIVE_INFINITY)],
            ['a value outside the safe integer range', new RateLimitedException(Number.MAX_SAFE_INTEGER + 1)],
        ])('rejects %s', (_, candidate) => {
            expect(isRateLimitedException(candidate)).toBe(false);
        });
    });
});
