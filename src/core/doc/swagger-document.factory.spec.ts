/**
 * @file swagger-document.factory.spec.ts
 * @description Verifies application-owned transformations of the generated Swagger document.
 */

import type { INestApplication } from '@nestjs/common';
import { SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import { VERSION_1 } from 'src/core/config';
import { createSwaggerDocument } from 'src/core/doc/swagger-document.factory';
import { ResponsePaginationDto } from 'src/core/http';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

describe('createSwaggerDocument', () => {
    /**
     * Swagger's generated response map for a scanned operation.
     */
    type Responses = NonNullable<OpenAPIObject['paths'][string]['get']>['responses'];

    /**
     * Swagger components available to the document transformations.
     */
    type Components = Pick<OpenAPIObject, 'components'>;

    /**
     * JSON response schema or reference produced by Swagger's route scan.
     */
    type JsonSchema = NonNullable<NonNullable<OpenAPIObject['components']>['schemas']>[string];

    /**
     * Public API server passed to the document factory.
     */
    const server = { url: 'https://api.example.test', description: 'Public API.' } as const;

    /**
     * Replaces the route scan while letting the factory build and transform the document.
     */
    let scan: MockInstance<typeof SwaggerModule.createDocument>;

    /**
     * Runs the production factory on a fresh document returned by the scanner.
     *
     * @param paths Routes and responses returned by the scanner.
     * @param extras Optional components returned with the scanned paths.
     * @returns The transformed document.
     */
    function generateDocument(paths: OpenAPIObject['paths'], extras: Components = {}): OpenAPIObject {
        scan.mockImplementationOnce((_, config) => ({ ...config, paths, ...extras }));

        // Only Swagger's scanner uses the Nest application.
        return createSwaggerDocument({} as INestApplication, VERSION_1, [server]);
    }

    /**
     * Passes one operation's responses through production document generation.
     *
     * @param responses Responses produced by the scanner.
     * @param extras Optional components referenced by the responses.
     * @returns The operation's transformed response map.
     */
    function transformResponses(responses: Responses, extras?: Components): Responses | undefined {
        return generateDocument({ '/api/v1/profiles': { get: { responses } } }, extras).paths['/api/v1/profiles']?.get
            ?.responses;
    }

    /**
     * Represents a response containing a JSON payload schema.
     *
     * @param schema Payload schema emitted by Swagger.
     * @returns A scanned response with JSON content.
     */
    function createJsonResponse(schema: JsonSchema): {
        description: string;
        content: Record<string, { schema: JsonSchema }>;
    } {
        return { description: 'Documented response.', content: { 'application/json': { schema } } };
    }

    beforeEach(() => {
        scan = vi.spyOn(SwaggerModule, 'createDocument');
    });

    describe('document generation', () => {
        it('documents the API version and server and preserves routes with their global prefix', () => {
            const document = generateDocument({ '/api/v1/profiles': {}, '/api/health/live': {} });

            expect(document.info).toMatchObject({ version: '1.0.0' });
            expect(document.servers).toEqual([server]);
            expect(document.components?.securitySchemes?.['bearer']).toMatchObject({ type: 'http', scheme: 'bearer' });
            expect(Object.keys(document.paths)).toStrictEqual(['/api/v1/profiles', '/api/health/live']);
            expect(scan.mock.lastCall?.[2]?.ignoreGlobalPrefix).toBe(false);
        });

        it('publishes multiple supplied servers in order', () => {
            scan.mockImplementationOnce((_, config) => ({ ...config, paths: {} }));

            const servers = [
                { url: 'https://api.example.test', description: 'Primary API.' },
                { url: 'https://staging-api.example.test', description: 'Staging API.' },
            ] as const;

            // Only Swagger's scanner uses the Nest application.
            expect(createSwaggerDocument({} as INestApplication, VERSION_1, servers).servers).toEqual([...servers]);
        });

        it('builds a stable operation ID from the controller and handler names', () => {
            generateDocument({});

            expect(scan.mock.lastCall?.[2]?.operationIdFactory?.('ProfileController', 'findAll')).toBe(
                'profileFindAll',
            );
        });

        it('registers the base pagination schema with the Swagger scanner', () => {
            generateDocument({});

            expect(scan.mock.lastCall?.[2]?.extraModels).toContain(ResponsePaginationDto);
        });
    });

    describe('response envelopes', () => {
        it('wraps a successful JSON response and preserves explicit examples and payload constraints', () => {
            const responses = transformResponses({
                201: createJsonResponse({ type: 'integer', minimum: 0, example: 0 }),
            });

            expect(responses?.[201]).toMatchObject({
                content: {
                    'application/json': {
                        schema: {
                            type: 'object',
                            required: ['data'],
                            properties: { data: { type: 'integer', minimum: 0, example: 0 } },
                        },
                    },
                },
            });
        });

        it('wraps a referenced error payload with allOf and derives its example', () => {
            const responses = transformResponses(
                { 400: createJsonResponse({ $ref: '#/components/schemas/InvalidRequest' }) },
                {
                    components: {
                        schemas: {
                            InvalidRequest: {
                                type: 'object',
                                properties: {
                                    statusCode: { type: 'integer', example: 400 },
                                    message: { type: 'array', items: { type: 'string', example: 'Invalid name' } },
                                },
                            },
                        },
                    },
                },
            );

            expect(responses?.[400]).toMatchObject({
                content: {
                    'application/json': {
                        schema: {
                            type: 'object',
                            required: ['error'],
                            properties: {
                                error: {
                                    type: 'object',
                                    allOf: [{ $ref: '#/components/schemas/InvalidRequest' }],
                                    example: { statusCode: 400, message: ['Invalid name'] },
                                },
                            },
                        },
                    },
                },
            });
        });

        it('documents a nullable data payload for a successful operation without a declared schema', () => {
            const responses = transformResponses({ 200: { description: 'Request completed.' } });

            expect(responses?.[200]).toMatchObject({
                content: {
                    'application/json': {
                        schema: {
                            type: 'object',
                            required: ['data'],
                            properties: { data: { type: 'object', nullable: true, default: null } },
                        },
                    },
                },
            });
        });

        it.each([202, 204, 304, 503])('keeps an explicitly bodyless %i response free of content', (status) => {
            expect(transformResponses({ [status]: { description: 'Bodyless response.' } })?.[status]).toStrictEqual({
                description: 'Bodyless response.',
            });
        });

        it('envelopes a 202 response when a schema is declared', () => {
            const responses = transformResponses({
                202: createJsonResponse({ type: 'object', properties: { id: { type: 'string' } } }),
            });

            expect(responses?.[202]).toMatchObject({
                content: {
                    'application/json': {
                        schema: {
                            type: 'object',
                            required: ['data'],
                            properties: { data: { type: 'object', properties: { id: { type: 'string' } } } },
                        },
                    },
                },
            });
        });

        it.each([
            { status: 200, key: 'data' },
            { status: 400, key: 'error' },
        ])('preserves an existing $key envelope', ({ status, key }) => {
            const response = createJsonResponse({
                type: 'object',
                required: [key],
                properties: { [key]: { type: 'string' } },
            });

            expect(transformResponses({ [status]: response })?.[status]).toStrictEqual(
                createJsonResponse({ type: 'object', required: [key], properties: { [key]: { type: 'string' } } }),
            );
        });
    });

    describe('example derivation', () => {
        it('uses the first oneOf alternative without mixing fields from other alternatives', () => {
            const responses = transformResponses(
                    {
                        200: createJsonResponse({
                            type: 'object',
                            oneOf: [
                                { $ref: '#/components/schemas/Accepted' },
                                { $ref: '#/components/schemas/Pending' },
                            ],
                        }),
                    },
                    {
                        components: {
                            schemas: {
                                Accepted: { type: 'object', example: { status: 'accepted', profileId: 'profile-42' } },
                                Pending: { type: 'object', example: { status: 'pending', retryAfter: 10 } },
                            },
                        },
                    },
                ),
                response = responses?.[200];

            expect(response).toHaveProperty(
                ['content', 'application/json', 'schema', 'properties', 'data', 'example'],
                { status: 'accepted', profileId: 'profile-42' },
            );
            expect(response).toHaveProperty(
                ['content', 'application/json', 'schema', 'properties', 'data', 'oneOf'],
                [{ $ref: '#/components/schemas/Accepted' }, { $ref: '#/components/schemas/Pending' }],
            );
        });

        it('uses an empty array example when the item schema has no example', () => {
            expect(
                transformResponses({ 200: createJsonResponse({ type: 'array', items: { type: 'string' } }) })?.[200],
            ).toHaveProperty(['content', 'application/json', 'schema', 'properties', 'data', 'example'], []);
        });
    });

    describe('component schemas', () => {
        it('infers single-reference property types and preserves an explicit type', () => {
            const document = generateDocument(
                {},
                {
                    components: {
                        schemas: {
                            ProfileName: { type: 'string' },
                            Profile: {
                                type: 'object',
                                properties: {
                                    inferred: { allOf: [{ $ref: '#/components/schemas/ProfileName' }] },
                                    explicit: { type: 'string', allOf: [{ maxLength: 40 }] },
                                },
                            },
                        },
                    },
                },
            );

            expect(document.components?.schemas?.['Profile']).toMatchObject({
                properties: {
                    inferred: { type: 'string', allOf: [{ $ref: '#/components/schemas/ProfileName' }] },
                    explicit: { type: 'string', allOf: [{ maxLength: 40 }] },
                },
            });
        });

        it('publishes forced required fields and applies object and patch validation constraints', () => {
            const patch: JsonSchema & { 'x-force-required': string[] } = {
                    type: 'object',
                    required: ['name'],
                    properties: { name: { type: 'string' }, status: { type: 'string' } },
                    'x-force-required': ['status'],
                },
                document = generateDocument(
                    {},
                    {
                        components: {
                            schemas: {
                                PatchProfile: patch,
                                CreateProfile: { type: 'object' },
                                ProfileName: { type: 'string' },
                            },
                        },
                    },
                );

            expect(document.components?.schemas).toStrictEqual({
                PatchProfile: {
                    type: 'object',
                    required: ['status'],
                    properties: { name: { type: 'string' }, status: { type: 'string' } },
                    additionalProperties: false,
                    minProperties: 1,
                },
                CreateProfile: { type: 'object', additionalProperties: false },
                ProfileName: { type: 'string' },
            });
        });
    });
});
