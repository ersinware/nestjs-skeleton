/**
 * @file html-escape.util.spec.ts
 * @description Verifies HTML escaping for dynamic email text and quoted attributes.
 */

import { escapeHtml } from 'src/core/email/html-escape.util';
import { describe, expect, it } from 'vitest';

describe('escapeHtml', () => {
    it('escapes every occurrence of the special characters in raw text', () => {
        expect(escapeHtml(`<a title="A & B">'Hello & goodbye'</a>`)).toBe(
            '&lt;a title=&quot;A &amp; B&quot;&gt;&#39;Hello &amp; goodbye&#39;&lt;/a&gt;',
        );
    });

    it('treats an existing entity spelling as literal text', () => {
        expect(escapeHtml('Show &lt; as typed')).toBe('Show &amp;lt; as typed');
    });

    it('escapes URL query separators and preserves encoded components in a quoted attribute', () => {
        expect(escapeHtml('https://example.com/confirm?name=A%26B&token=abc')).toBe(
            'https://example.com/confirm?name=A%26B&amp;token=abc',
        );
    });

    it.each(['', 'Çağrı 東京'])('preserves text that needs no escaping (%j)', (value) => {
        expect(escapeHtml(value)).toBe(value);
    });
});
