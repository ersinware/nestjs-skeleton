/**
 * @file doc.config.spec.ts
 * @description Verifies the Swagger artifact filename consumed by build and contract scripts.
 */

import { getSwaggerJsonFilename } from 'src/core/doc/doc.config';
import { describe, expect, it } from 'vitest';

describe('getSwaggerJsonFilename', () => {
    it('returns the filename expected by the build and contract scripts for the default API version', () => {
        expect(getSwaggerJsonFilename()).toBe('swagger-v1.json');
    });
});
