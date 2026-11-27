/**
 * @file uuid-v7.util.spec.ts
 * @description Verifies UUID v7 syntax, version, and variant validation.
 */

import { isUUIDV7 } from 'src/shared/domain/uuid/uuid-v7.util';
import { describe, expect, it } from 'vitest';

describe('isUUIDV7', () => {
    it.each([
        '0196ab12-3456-7abc-8abc-0123456789ab',
        '0196ab12-3456-7abc-9abc-0123456789ab',
        '0196ab12-3456-7abc-aabc-0123456789ab',
        '0196AB12-3456-7ABC-BABC-0123456789AB',
    ])('accepts a canonical v7 identifier with a valid variant (%s)', (id) => {
        expect(isUUIDV7(id)).toBe(true);
    });

    it.each([
        { reason: 'version 4', id: '0196ab12-3456-4abc-8abc-0123456789ab' },
        { reason: 'an unsupported variant', id: '0196ab12-3456-7abc-7abc-0123456789ab' },
        { reason: 'a non-hexadecimal digit', id: '0196ab12-3456-7abc-8abc-0123456789ag' },
        { reason: 'missing separators', id: '0196ab1234567abc8abc0123456789ab' },
        { reason: 'trailing characters', id: '0196ab12-3456-7abc-8abc-0123456789ab-extra' },
    ])('rejects an identifier with $reason', ({ id }) => {
        expect(isUUIDV7(id)).toBe(false);
    });
});
