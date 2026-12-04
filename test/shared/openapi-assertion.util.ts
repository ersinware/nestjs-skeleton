/**
 * @file openapi-assertion.util.ts
 * @description Loads generated OpenAPI documents and validates HTTP payloads against their schemas.
 */

import createCompiler from '@fastify/ajv-compiler';
import type { OpenAPIObject } from '@nestjs/swagger';
import { isJWT } from 'class-validator';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { type APIVersion, DEFAULT_API_VERSION } from 'src/core/config';
import { getSwaggerJsonFilename } from 'src/core/doc';
import { expect } from 'vitest';

const /**
     * Reuses parsed OpenAPI documents for each API version validated by the suite.
     */
    documents = new Map<APIVersion, OpenAPIObject>(),
    /**
     * Reuses the schema compiler for each API version validated by the suite.
     */
    compilers = new Map<APIVersion, ReturnType<ReturnType<typeof createCompiler>>>();

/**
 * Verifies a JSON value against a component schema pointer in the generated OpenAPI document.
 *
 * @param value Parsed JSON value.
 * @param pointer JSON pointer to a schema in the document.
 * @param version API version when different from the default.
 */
export function expectOpenApiSchema(value: unknown, pointer: string, version: APIVersion = DEFAULT_API_VERSION) {
    const compile = getOpenApiCompiler(version),
        validate = compile({
            schema: {
                $id: `https://openapi.invalid/assertions/${encodeURIComponent(pointer)}`,
                $ref: `https://openapi.invalid/${getSwaggerJsonFilename(version)}${pointer}`,
            },
        });

    expect(validate(value)).toBe(true);
}

/**
 * Verifies an HTTP response against its status entry in the generated OpenAPI operation schema.
 *
 * @param method Documented HTTP method.
 * @param path Documented route path.
 * @param response HTTP response received by Supertest.
 * @param version API version when different from the default.
 */
export function expectOperationResponseSchema(
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    path: string,
    response: {
        readonly status: number;
        readonly body: unknown;
        readonly text?: string;
    },
    version: APIVersion = DEFAULT_API_VERSION,
) {
    const document = readOpenApiDocument(version),
        documentedResponse = document.paths[path]?.[method]?.responses[response.status];

    assert.ok(documentedResponse && 'description' in documentedResponse);

    if (!('content' in documentedResponse) || !documentedResponse.content) {
        expect(response.text ?? '').toBe('');

        return;
    }

    const schema = documentedResponse.content['application/json']?.schema;
    assert.ok(schema);

    const compile = getOpenApiCompiler(version),
        validate = compile({ schema: { ...schema, components: document.components } });

    expect(validate(response.body), JSON.stringify(validate.errors)).toBe(true);
}

/**
 * Returns a cached AJV compiler configured for the selected OpenAPI document.
 *
 * @param version API version when different from the default.
 * @returns AJV schema compiler bound to the version's components.
 */
function getOpenApiCompiler(version: APIVersion) {
    let compile = compilers.get(version);

    if (!compile) {
        compile = createCompiler()(
            {
                openapi: {
                    $id: `https://openapi.invalid/${getSwaggerJsonFilename(version)}`,
                    components: readOpenApiDocument(version).components,
                },
            },
            {
                customOptions: {
                    addUsedSchema: true,
                    coerceTypes: false,
                    removeAdditional: false,
                    useDefaults: false,
                    keywords: ['components', 'example'],
                },
                onCreate(ajv) {
                    ajv.addFormat('jwt', isJWT);
                },
            },
        );

        compilers.set(version, compile);
    }

    return compile;
}

/**
 * Reads and caches the generated OpenAPI document for an API version.
 *
 * @param version API version when different from the default.
 * @returns Parsed OpenAPI specification object.
 */
function readOpenApiDocument(version: APIVersion = DEFAULT_API_VERSION): OpenAPIObject {
    let document = documents.get(version);

    if (!document) {
        document = JSON.parse(readFileSync(`dist/docs/${getSwaggerJsonFilename(version)}`, 'utf8')) as OpenAPIObject;
        documents.set(version, document);
    }

    return document;
}
