/**
 * @file storage-error.util.spec.ts
 * @description Verifies storage failure classification and preservation of the original cause.
 */

import { translateStorageError } from 'src/core/storage/storage-error.util';
import { ExceptionKind } from 'src/shared/exception';
import { describe, expect, it } from 'vitest';

describe('translateStorageError', () => {
    /**
     * Operation attribution retained on diagnostic failures.
     */
    const context = { class: 'S3StorageAdapter', method: 'completeMultipart' } as const;

    it.each([
        { name: 'NoSuchBucket', $metadata: { httpStatusCode: 404 } },
        { name: 'CredentialsProviderError' },
        { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } },
    ])('reports $name as a system failure with its diagnostic context', (error) => {
        const translated = translateStorageError(error, context);

        expect(translated).toMatchObject({ kind: ExceptionKind.SYSTEM, context });
        expect(translated.cause).toBe(error);
    });

    it.each([
        { error: { $metadata: { httpStatusCode: 404 } }, kind: ExceptionKind.RESOURCE_NOT_FOUND },
        { error: { name: 'NotFound' }, kind: ExceptionKind.RESOURCE_NOT_FOUND },
        { error: { name: 'NoSuchKey' }, kind: ExceptionKind.RESOURCE_NOT_FOUND },
        { error: { name: 'NoSuchUpload' }, kind: ExceptionKind.RESOURCE_NOT_FOUND },
        { error: { name: 'InvalidPart', $metadata: { httpStatusCode: 400 } }, kind: ExceptionKind.INVALID_INPUT },
        { error: { name: 'InvalidPartOrder' }, kind: ExceptionKind.INVALID_INPUT },
        { error: { name: 'EntityTooSmall' }, kind: ExceptionKind.INVALID_INPUT },
        { error: { $metadata: { httpStatusCode: 409 } }, kind: ExceptionKind.RESOURCE_CONFLICT },
        { error: { $metadata: { httpStatusCode: 412 } }, kind: ExceptionKind.RESOURCE_CONFLICT },
        { error: { name: 'ConditionalRequestConflict' }, kind: ExceptionKind.RESOURCE_CONFLICT },
        { error: { name: 'PreconditionFailed' }, kind: ExceptionKind.RESOURCE_CONFLICT },
    ])('classifies $error as $kind', ({ error, kind }) => {
        const translated = translateStorageError(error, context);

        expect(translated).toHaveProperty('kind', kind);
        expect(translated.cause).toBe(error);
    });

    it.each([
        { $metadata: { httpStatusCode: 429 } },
        { $metadata: { httpStatusCode: 500 } },
        { code: 'ECONNRESET' },
        { name: 'TimeoutError' },
        { name: 'RequestTimeout' },
        { name: 'SlowDown' },
        { name: 'Throttling' },
    ])('classifies %j as dependency unavailability', (error) => {
        const translated = translateStorageError(error, context);

        expect(translated).toHaveProperty('kind', ExceptionKind.DEPENDENCY_UNAVAILABLE);
        expect(translated.cause).toBe(error);
    });

    it('returns an unrecognized error unchanged', () => {
        const error = new TypeError('Unexpected SDK failure');

        expect(translateStorageError(error, context)).toBe(error);
    });

    it('maps a wrapped transport failure and retains the original rejection', () => {
        const error = new Error('SDK operation failed', {
            cause: Object.assign(new Error('Connection reset'), { code: 'ECONNRESET' }),
        });

        expect(translateStorageError(error, context)).toMatchObject({
            kind: ExceptionKind.DEPENDENCY_UNAVAILABLE,
            cause: error,
        });
    });

    it('propagates caller cancellation unchanged', () => {
        const error = Object.assign(
            new Error('Request aborted', {
                cause: Object.assign(new Error('Connection reset'), { code: 'ECONNRESET' }),
            }),
            { name: 'AbortError' },
        );

        expect(translateStorageError(error, context)).toBe(error);
    });

    it.each([null, 'unexpected rejection', { reason: 'unexpected rejection' }])(
        'normalizes a non-Error rejection while retaining the thrown value (%j)',
        (error) => {
            const translated = translateStorageError(error, context);

            expect(translated).toBeInstanceOf(Error);
            expect(translated.cause).toBe(error);
        },
    );
});
