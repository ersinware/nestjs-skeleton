/**
 * @file error-serializer.spec.ts
 * @description Verifies diagnostic error fields and nested causes in structured logs.
 */

import { serializeError } from 'src/core/observability/logger/error-serializer';
import { ExceptionKind, InvalidInputException, SystemException } from 'src/shared/exception';
import { describe, expect, it } from 'vitest';

describe('serializeError', () => {
    it.each([undefined, null])('omits a cause of %s and arbitrary properties from native errors', (cause) => {
        const error = Object.assign(new TypeError('Unexpected result.', { cause }), {
            context: { class: 'Driver', method: 'write' },
            details: { operation: 'write' },
        });

        expect(serializeError(error)).toStrictEqual({
            type: 'TypeError',
            message: error.message,
            stack: error.stack,
        });
    });

    it('keeps each application exception context at its own level in a nested cause chain', () => {
        const driverError = new Error('Connection closed.'),
            writeContext = { class: 'JobWriter', method: 'write' } as const,
            writeError = Object.assign(new Error('Write failed.', { cause: driverError }), {
                kind: ExceptionKind.SYSTEM,
                context: writeContext,
            }),
            handlerContext = { class: 'JobConsumer', method: 'handle' } as const,
            systemError = new SystemException('Job processing failed.', { cause: writeError, context: handlerContext });

        expect(serializeError(systemError)).toStrictEqual({
            type: 'SystemException',
            message: systemError.message,
            stack: systemError.stack,
            context: handlerContext,
            cause: {
                type: 'Error',
                message: writeError.message,
                stack: writeError.stack,
                context: writeContext,
                cause: {
                    type: 'Error',
                    message: driverError.message,
                    stack: driverError.stack,
                },
            },
        });
    });

    it('omits missing application context and retains a falsy non-Error cause', () => {
        const cause = false,
            error = new InvalidInputException('Unexpected result.', { cause });

        expect(serializeError(error)).toStrictEqual({
            type: 'InvalidInputException',
            message: error.message,
            stack: error.stack,
            cause,
        });
    });

    it.each([
        'Write failed.',
        { kind: ExceptionKind.SYSTEM, message: 'Write failed.', context: { class: 'JobWriter', method: 'write' } },
    ])('returns a non-Error value unchanged (%j)', (value) => {
        expect(serializeError(value)).toBe(value);
    });
});
