/**
 * @file duration.util.spec.ts
 * @description Verifies the conversion of validated TTLs to seconds.
 */

import { parseTtlToSeconds } from 'src/core/config/duration.util';
import { describe, expect, it } from 'vitest';

describe('parseTtlToSeconds', () => {
    it.each([
        ['45s', 45],
        ['15m', 900],
        ['8h', 28_800],
        ['7d', 604_800],
    ])('converts %s to %i seconds', (value, seconds) => {
        expect(parseTtlToSeconds(value)).toBe(seconds);
    });
});
