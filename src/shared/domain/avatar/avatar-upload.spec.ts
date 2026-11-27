/**
 * @file avatar-upload.spec.ts
 * @description Verifies that stored avatar metadata matches the descriptor accepted by the workflow.
 */

import {
    assertAvatarUploadMatchesDescriptor,
    type AvatarUploadDescriptor,
} from 'src/shared/domain/avatar/avatar-upload';
import { ExceptionKind } from 'src/shared/exception';
import { describe, expect, it } from 'vitest';

describe('assertAvatarUploadMatchesDescriptor', () => {
    /**
     * Accepted descriptor bound to the upload request.
     */
    const descriptor: AvatarUploadDescriptor = { sizeBytes: 512, contentType: 'image/png' };

    it('accepts matching stored size and media type', () => {
        expect(() => assertAvatarUploadMatchesDescriptor({ ...descriptor }, descriptor)).not.toThrow();
    });

    it.each([
        { reason: 'a different size', actual: { ...descriptor, sizeBytes: 513 } },
        { reason: 'a different media type', actual: { ...descriptor, contentType: 'image/jpeg' } },
        { reason: 'no media type', actual: { sizeBytes: descriptor.sizeBytes } },
    ])('rejects stored metadata with $reason', ({ actual }) => {
        expect(() => assertAvatarUploadMatchesDescriptor(actual, descriptor)).toThrow(
            expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT }),
        );
    });
});
