/**
 * @file spectral-unicode.spec.ts
 * @description Verifies Unicode pattern handling in Spectral's OpenAPI example rules.
 */

import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import ruleset from './spectral-unicode.mjs';

describe('Spectral Unicode example rules', () => {
    const /**
         * Production rule action for examples and defaults on a schema.
         */
        schemaRule = ruleset.rules['oas3-valid-schema-example'].then,
        /**
         * Production rule action for media examples with a separate schema.
         */
        mediaRule = ruleset.rules['oas3-valid-media-example'].then;

    /**
     * Invocation context consumed by the built-in example validator.
     */
    type RuleContext = Parameters<typeof schemaRule.function>[2];

    /**
     * Invocation context with a fresh document inventory for each test.
     */
    let context: RuleContext;

    beforeEach(() => {
        context = {
            path: [],
            document: {
                source: null,
                diagnostics: [],
                data: {},
                getRangeForJsonPath: () => undefined,
                trapAccess: (value) => value,
            },
            documentInventory: {
                graph: null,
                referencedDocuments: {},
                findAssociatedItemForPath: () => null,
            },
            // The example validator only reads the rule's reference-resolution setting.
            rule: { resolved: true } as RuleContext['rule'],
        };
    });

    describe('schema examples and defaults', () => {
        it.each(['İ', '𐐀'])('accepts the Unicode letter %s as a single character', async (example) => {
            expect(
                await schemaRule.function(
                    { type: 'string', pattern: '^\\p{L}$', example },
                    schemaRule.functionOptions,
                    context,
                ),
            ).toStrictEqual([]);
        });

        it.each(['example', 'default'])('reports a nonletter at the %s field', async (field) => {
            const diagnostics = await schemaRule.function(
                { type: 'string', pattern: '^\\p{L}$', [field]: '5' },
                schemaRule.functionOptions,
                context,
            );

            expect(diagnostics?.map(({ path }) => path)).toStrictEqual([[field]]);
            expect(diagnostics?.[0]?.message).toContain('pattern');
        });

        it('validates an ordinary pattern alongside Unicode patterns', async () => {
            const diagnostics = await schemaRule.function(
                {
                    type: 'object',
                    properties: {
                        name: { type: 'string', pattern: '^\\p{L}+$' },
                        code: { type: 'string', pattern: '^[0-9]+$' },
                    },
                    example: { name: 'İpek', code: 'abc' },
                },
                schemaRule.functionOptions,
                context,
            );

            expect(diagnostics?.map(({ path }) => path)).toStrictEqual([['example', 'code']]);
            expect(diagnostics?.[0]?.message).toContain('pattern');
        });
    });

    describe('media examples', () => {
        it('preserves a pattern field in the payload while adapting a nested schema pattern', async () => {
            const pattern = '^\\p{L}+$';

            expect(
                await mediaRule.function(
                    {
                        schema: {
                            type: 'array',
                            items: {
                                type: 'object',
                                properties: {
                                    name: { type: 'string', pattern },
                                    pattern: { type: 'string', enum: [pattern] },
                                },
                            },
                        },
                        example: [{ name: 'Çağrı', pattern }],
                    },
                    mediaRule.functionOptions,
                    context,
                ),
            ).toStrictEqual([]);
        });

        it('reports the path of the invalid nested value in a named example', async () => {
            const diagnostics = await mediaRule.function(
                {
                    schema: {
                        type: 'object',
                        properties: { name: { type: 'string', pattern: '^\\p{L}+$' } },
                    },
                    examples: {
                        valid: { value: { name: 'Çağrı' } },
                        invalid: { value: { name: 'Çağrı5' } },
                    },
                },
                mediaRule.functionOptions,
                context,
            );

            expect(diagnostics?.map(({ path }) => path)).toStrictEqual([['examples', 'invalid', 'value', 'name']]);
            expect(diagnostics?.[0]?.message).toContain('pattern');
        });

        it('keeps the original schema pattern available to other rules', async () => {
            const pattern = '^\\p{L}+$',
                schema = { type: 'string', pattern } as const;

            await mediaRule.function({ schema, example: 'İpek' }, mediaRule.functionOptions, context);

            expect(schema.pattern).toBe(pattern);
        });
    });
});

describe('project Spectral ruleset', () => {
    it('reports only the nonletter example when the schema uses a Unicode property', async ({ onTestFinished }) => {
        const directory = mkdtempSync(join(tmpdir(), 'spectral-unicode-')),
            document = join(directory, 'openapi.json'),
            output = join(directory, 'diagnostics.json'),
            pattern = '^\\p{L}$';

        onTestFinished(() => rmSync(directory, { recursive: true, force: true }));

        writeFileSync(
            document,
            JSON.stringify({
                openapi: '3.0.3',
                info: {
                    title: 'Example API',
                    description: 'An API for Unicode example validation.',
                    version: '1.0.0',
                    contact: { name: 'Example', email: 'api@example.test' },
                    license: { name: 'MIT' },
                },
                servers: [{ url: 'https://api.example.test' }],
                paths: {},
                components: {
                    schemas: {
                        LetterExample: { type: 'string', pattern, example: 'İ' },
                        NonletterExample: { type: 'string', pattern, example: '5' },
                    },
                },
            }),
        );

        const { status, stderr } = await new Promise<{
            readonly status: string | number | undefined;
            readonly stderr: string;
        }>((resolveResult) => {
            execFile(
                process.execPath,
                [
                    createRequire(resolve('package.json')).resolve('@stoplight/spectral-cli'),
                    'lint',
                    document,
                    '--ruleset',
                    '.spectral.yml',
                    '--format',
                    'json',
                    '--output',
                    output,
                    '--quiet',
                    '--display-only-failures',
                ],
                { encoding: 'utf8', timeout: 20_000 },
                (error, _, stderr) => resolveResult({ status: error === null ? 0 : error.code, stderr }),
            );
        });

        expect(status, stderr).toBe(1);
        expect(JSON.parse(readFileSync(output, 'utf8'))).toEqual([
            expect.objectContaining({
                code: 'oas3-valid-schema-example',
                path: ['components', 'schemas', 'NonletterExample', 'example'],
            }),
        ]);
    }, 25_000);
});
