/**
 * @file storage-upload-policy.spec.ts
 * @description Verifies the upload mode boundary and multipart sizing limits.
 */

import { planStorageUpload } from 'src/core/storage/storage-upload-policy';
import { ExceptionKind } from 'src/shared/exception';
import { describe, expect, it } from 'vitest';

describe('planStorageUpload', () => {
    const /**
         * Largest upload eligible for a single PUT under the storage contract.
         */
        singlePutLimit = 7 * 1024 * 1024,
        /**
         * Size of a standard multipart part in bytes.
         */
        standardPartSize = 5 * 1024 * 1024,
        /**
         * Largest upload representable within the part size and count limits.
         */
        maxUploadSize = 5 * 1024 * 1024 * 1024 * 10_000;

    it.each([0, singlePutLimit])('uses one PUT for %i bytes', (sizeBytes) => {
        expect(planStorageUpload(sizeBytes)).toStrictEqual({ mode: 'single' });
    });

    it.each([
        { sizeBytes: singlePutLimit + 1, partCount: 2 },
        { sizeBytes: standardPartSize * 3, partCount: 3 },
        { sizeBytes: standardPartSize * 3 + 1, partCount: 4 },
        { sizeBytes: standardPartSize * 10_000, partCount: 10_000 },
    ])('plans $partCount standard-sized parts for $sizeBytes bytes', ({ sizeBytes, partCount }) => {
        expect(planStorageUpload(sizeBytes)).toStrictEqual({
            mode: 'multipart',
            partSizeBytes: standardPartSize,
            partCount,
        });
    });

    it.each([
        { sizeBytes: standardPartSize * 10_000 + 1, partSizeBytes: standardPartSize + 1 },
        { sizeBytes: maxUploadSize, partSizeBytes: 5 * 1024 * 1024 * 1024 },
    ])(
        'increases the part size to $partSizeBytes bytes to stay within 10,000 parts',
        ({ sizeBytes, partSizeBytes }) => {
            expect(planStorageUpload(sizeBytes)).toStrictEqual({ mode: 'multipart', partSizeBytes, partCount: 10_000 });
        },
    );

    it.each([-1, 0.5, Number.NaN, maxUploadSize + 1])('rejects unsupported upload size %s', (sizeBytes) => {
        expect(() => planStorageUpload(sizeBytes)).toThrow(
            expect.objectContaining({
                kind: ExceptionKind.INVALID_INPUT,
            }),
        );
    });
});
