/**
 * @file swagger-document.factory.e2e-spec.ts
 * @description Verifies that the Scalar HTTP page publishes the running application's OpenAPI contract.
 */

import createCompiler from '@fastify/ajv-compiler';
import type { OpenAPIObject } from '@nestjs/swagger';
import assert from 'node:assert/strict';
import request from 'supertest';
import { TestApp } from 'test/shared/test-app';
import { describe, expect, it } from 'vitest';

describe('GET /api/v1/docs', () => {
    /**
     * Runs the production HTTP bootstrap with shared cleanup for each scenario.
     */
    const testApp = TestApp.registerForSuite();

    it('publishes the versioned OpenAPI contract and describes real HTTP responses', async () => {
        const http = request(await testApp.getUrl()),
            { text: html } = await http
                .get('/api/v1/docs')
                .expect(200)
                .expect('Content-Type', 'text/html; charset=utf-8'),
            scalarConfiguration = html.match(
                /(?:Scalar\.)?\bcreateApiReference\('#app',\s*(\{[\s\S]+?\})\s*\)\s*<\/script>/u,
            )?.[1];

        expect(html).toContain('<!doctype html>');
        assert.ok(scalarConfiguration, 'The HTML must initialize Scalar with the published contract.');

        const { content: document } = JSON.parse(scalarConfiguration) as { readonly content: OpenAPIObject };
        expect(document.openapi).toMatch(/^3\./u);
        expect(document.info.version).toBe('1.0.0');
        expect(document.servers).toEqual([{ url: 'http://localhost:3000', description: 'API server.' }]);
        expect(document.paths['/api/v1/auth/admin/login']?.post).toBeDefined();

        const livePath = '/api/health/live',
            liveResponse = await http.get(livePath).expect(204),
            documentedLiveResponse = document.paths[livePath]?.get?.responses[liveResponse.status];

        expect(liveResponse.text).toBe('');
        expect(documentedLiveResponse).toBeDefined();
        expect(documentedLiveResponse).not.toHaveProperty('content');

        const statusPath = '/api/health/status',
            statusResponse = await http
                .get(statusPath)
                .expect(401)
                .expect('Content-Type', /application\/json/u),
            statusOperation = document.paths[statusPath]?.get,
            documentedStatusResponse = statusOperation?.responses[statusResponse.status];

        expect(statusOperation?.security).toContainEqual({ bearer: [] });
        assert.ok(documentedStatusResponse && 'content' in documentedStatusResponse);

        const schema = documentedStatusResponse.content?.['application/json']?.schema;
        assert.ok(schema, 'The published 401 response must declare a JSON schema.');

        const compile = createCompiler()(
                {},
                {
                    customOptions: {
                        coerceTypes: false,
                        removeAdditional: false,
                        useDefaults: false,
                        keywords: ['components', 'example'],
                    },
                },
            ),
            validate = compile({ schema: { ...schema, components: document.components } });

        expect(validate(statusResponse.body), JSON.stringify(validate.errors)).toBe(true);
        expect(statusResponse.body).toHaveProperty('error.statusCode', statusResponse.status);
        expect(validate({})).toBe(false);
    });

    it.each(['/api/docs', '/api/v999/docs'])('does not publish documentation at %s', async (path) => {
        await request(await testApp.getUrl())
            .get(path)
            .expect(404)
            .expect('Content-Type', /application\/json/u);
    });
});
