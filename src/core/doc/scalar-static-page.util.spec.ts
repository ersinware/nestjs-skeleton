/**
 * @file scalar-static-page.util.spec.ts
 * @description Verifies that the static Scalar reference receives its OpenAPI document inline.
 */

import { generateStaticScalarHtml } from 'src/core/doc/scalar-static-page.util';
import { describe, expect, it } from 'vitest';

describe('generateStaticScalarHtml', () => {
    it('embeds the OpenAPI document as JSON for the Scalar reference', () => {
        const document = {
                openapi: '3.0.0',
                info: { title: 'Profiles API', version: '1.0.0', description: 'Çağrı’s "profile" reference.' },
                paths: { '/profiles': {} },
            } as const,
            html = generateStaticScalarHtml(JSON.stringify(document, null, 2), 'Profiles API documentation'),
            inlineJson =
                /<script\b(?=[^>]*\sid="api-reference")(?=[^>]*\stype="application\/json")[^>]*>([\s\S]*?)<\/script>/.exec(
                    html,
                )?.[1];

        expect(inlineJson).toBeDefined();
        expect(JSON.parse(inlineJson ?? '')).toStrictEqual(document);
        expect(html).toMatch(/<script\b[^>]*\ssrc="[^"]*\/@scalar\/api-reference\b[^"]*"[^>]*>/);
    });
});
