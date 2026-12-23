/**
 * @file http-cache.e2e-spec.ts
 * @description Verifies route cache policies and representation validation through the production HTTP pipeline.
 */

import type { OpenAPIObject } from '@nestjs/swagger';
import { hash } from 'argon2';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { TOKEN_DATABASE_CLIENT } from 'src/core/database';
import { ResponsePaginationDto } from 'src/core/http';
import { audit } from 'src/core/observability/audit';
import { admin } from 'src/module/admin/infrastructure/admin.schema';
import { ResponseAuditTrailRecordSummaryDto } from 'src/module/audit-trail/presentation/dto/response-audit-trail-record-summary.dto';
import { AuditTrailAuditAction } from 'src/module/audit-trail/shared/audit-trail-audit';
import { ResponseTokensDto } from 'src/module/auth/presentation/dto/response-tokens.dto';
import { AuthAuditAction } from 'src/module/auth/shared/auth-audit';
import { ResponseHealthyDto } from 'src/module/health/presentation/dto/response-healthy.dto';
import { Permission, PrincipalType } from 'src/shared/domain/principal';
import request from 'supertest';
import { HttpCacheFixtureController } from 'test/core/http/caching/http-cache.fixture';
import { readAudit, readAuditRecordsByAction } from 'test/shared/audit-query.util';
import { expectDataArrayDto, expectDataDto } from 'test/shared/dto-assertion.util';
import { expectHttpErrorResponse } from 'test/shared/http-assertion.util';
import { openAdminSession } from 'test/shared/session-token.fixture';
import { TestApp } from 'test/shared/test-app';
import { uuidv7 } from 'uuidv7';
import { beforeEach, describe, expect, it } from 'vitest';

describe('HTTP cache policy and revalidation', () => {
    const /**
         * Owns each scenario's production application and cleanup.
         */
        testApp = TestApp.registerForSuite({ extraControllers: [HttpCacheFixtureController] }),
        /**
         * Audited collection with a private revalidation policy.
         */
        auditPath = '/api/v1/audit-trail',
        /**
         * Fixture route with a `PUBLIC_FRESH` cache policy.
         */
        publicFreshPath = '/api/v1/http-cache-fixture/public-fresh',
        /**
         * Fixture route with a `PUBLIC_REVALIDATE` cache policy.
         */
        publicRevalidatePath = '/api/v1/http-cache-fixture/public-revalidate';

    let /**
         * Supertest client for the application started for this scenario.
         */
        http: ReturnType<typeof request>,
        /**
         * Primary database for fixture setup and independent audit observation.
         */
        database: NodePgDatabase;

    beforeEach(async () => {
        http = request(await testApp.getUrl());
        database = testApp.get(TOKEN_DATABASE_CLIENT);
    });

    it('returns a bodyless 304 for an unchanged representation and audits the conditional GET', async () => {
        const actorId = uuidv7(),
            token = await openAdminSession(testApp, actorId, [Permission.AUDIT_TRAIL_RECORD_READ]),
            query = { action: AuthAuditAction.LOGIN_FAILED },
            original = await http
                .get(auditPath)
                .auth(token, { type: 'bearer' })
                .query(query)
                .expect(200)
                .expect('Content-Type', /application\/json/u)
                .expect('Cache-Control', 'private, no-cache')
                .expect('ETag', /^W\/"[^"]+"$/u),
            etag = original.get('ETag');

        assert(etag);
        expect(expectDataDto(original.body, ResponsePaginationDto)).toStrictEqual({
            items: [],
            total: 0,
            page: 1,
            limit: 20,
            totalPages: 0,
        });

        const conditional = await http
            .get(auditPath)
            .auth(token, { type: 'bearer' })
            .query(query)
            .set('If-None-Match', etag)
            .expect(304)
            .expect('Cache-Control', 'private, no-cache')
            .expect('ETag', etag);

        expect(conditional.text ?? '').toBe('');
        expect(conditional.get('Content-Type')).toBeUndefined();
        expect(conditional.get('Content-Length')).toBeUndefined();

        const disclosures = await readAudit(database, actorId, AuditTrailAuditAction.AUDIT_TRAIL_ACCESSED);

        expect(disclosures).toMatchObject([
            { method: 'GET', route: auditPath, actorType: PrincipalType.ADMIN },
            { method: 'GET', route: auditPath, actorType: PrincipalType.ADMIN },
        ]);
    });

    it('returns a bodyless 304 for a matching implicit HEAD request', async () => {
        const token = await openAdminSession(testApp, uuidv7(), [Permission.AUDIT_TRAIL_RECORD_READ]),
            query = { action: AuthAuditAction.LOGIN_FAILED },
            original = await http.get(auditPath).auth(token, { type: 'bearer' }).query(query).expect(200),
            etag = original.get('ETag'),
            contentLength = original.get('Content-Length');

        assert(etag && contentLength);

        const response = await http
            .head(auditPath)
            .auth(token, { type: 'bearer' })
            .query(query)
            .set('If-None-Match', etag)
            .expect(304)
            .expect('Cache-Control', 'private, no-cache')
            .expect('ETag', etag)
            .expect('Content-Length', contentLength);

        expect(response.text ?? '').toBe('');
        expect(response.get('Content-Type')).toBeUndefined();
    });

    it('sends the changed representation and a new ETag when the stored validator is stale', async () => {
        const token = await openAdminSession(testApp, uuidv7(), [Permission.AUDIT_TRAIL_RECORD_READ]),
            action = AuthAuditAction.LOGIN_FAILED,
            original = await http
                .get(auditPath)
                .auth(token, { type: 'bearer' })
                .query({ action })
                .expect(200)
                .expect('ETag', /^W\/"[^"]+"$/u),
            etag = original.get('ETag');

        assert(etag);
        expect(expectDataDto(original.body, ResponsePaginationDto).items).toStrictEqual([]);

        const id = uuidv7(),
            occurredAt = new Date('2026-01-01T00:00:00.000Z');

        await database.insert(audit).values({ id, action, occurredAt });

        const response = await http
                .get(auditPath)
                .auth(token, { type: 'bearer' })
                .query({ action })
                .set('If-None-Match', etag)
                .expect(200)
                .expect('Content-Type', /application\/json/u)
                .expect('Cache-Control', 'private, no-cache')
                .expect('ETag', /^W\/"[^"]+"$/u),
            { items } = expectDataDto(response.body, ResponsePaginationDto);

        expect(response.get('ETag')).not.toBe(etag);
        expect(expectDataArrayDto({ data: items }, ResponseAuditTrailRecordSummaryDto)).toStrictEqual([
            { id, action, actorId: null, targetId: null, route: null, occurredAt: occurredAt.toISOString() },
        ]);
    });

    it.each([
        { status: 401, authenticated: false },
        { status: 403, authenticated: true },
    ])('preserves a $status guard refusal on a conditional request', async ({ status, authenticated }) => {
        const conditionalRequest = http.get(auditPath).set('If-None-Match', '*');

        if (authenticated) {
            conditionalRequest.auth(await openAdminSession(testApp, uuidv7(), []), { type: 'bearer' });
        }

        const { response } = await expectHttpErrorResponse(conditionalRequest, status);

        expect(response.get('ETag')).toBeUndefined();
        expect(await readAuditRecordsByAction(database, AuditTrailAuditAction.AUDIT_TRAIL_ACCESSED)).toStrictEqual([]);
    });

    it('overrides the cache policy already set on a route when validation rejects the request', async () => {
        const token = await openAdminSession(testApp, uuidv7(), [Permission.AUDIT_TRAIL_RECORD_READ]),
            { response } = await expectHttpErrorResponse(
                http.get(auditPath).auth(token, { type: 'bearer' }).query({ page: 0 }).set('If-None-Match', '*'),
                400,
            );

        expect(response.get('ETag')).toBeUndefined();
    });

    it('adds no-store to a conditional request that never reaches a matched controller', async () => {
        const { response } = await expectHttpErrorResponse(
            http.get('/api/v1/no-such-cache-route').set('If-None-Match', '*'),
            404,
        );

        expect(response.get('ETag')).toBeUndefined();
    });

    it('returns the full representation on a GET explicitly marked no-store', async () => {
        const token = await openAdminSession(testApp, uuidv7(), [Permission.HEALTH_DETAIL_READ]),
            response = await http
                .get('/api/health/status')
                .auth(token, { type: 'bearer' })
                .set('If-None-Match', '*')
                .expect(200)
                .expect('Content-Type', /application\/json/u)
                .expect('Cache-Control', 'no-store');

        expect(response.get('ETag')).toBeUndefined();
        expect(expectDataDto(response.body, ResponseHealthyDto).status).toBe('ok');
    });

    it('does not issue a validator for a successful POST that returns JSON', async () => {
        const id = uuidv7(),
            email = `${id}@example.test`,
            password = 'Http-cache-fixture!123';

        await database.insert(admin).values({
            id,
            email,
            name: 'Cache test admin',
            password: await hash(password),
            avatarKey: `avatar/${id}`,
            permissions: [],
        });

        const response = await http
            .post('/api/v1/auth/admin/login')
            .set('Idempotency-Key', randomUUID())
            .set('If-None-Match', '*')
            .send({ email, password })
            .expect(200)
            .expect('Content-Type', /application\/json/u)
            .expect('Cache-Control', 'no-store');

        expect(response.get('ETag')).toBeUndefined();
        expectDataDto(response.body, ResponseTokensDto);
    });

    it.each([
        {
            path: publicFreshPath,
            expectedHeader: 'public, max-age=60, s-maxage=60',
            expectedBody: { data: { status: 'fresh' } },
        },
        {
            path: publicRevalidatePath,
            expectedHeader: 'public, no-cache',
            expectedBody: { data: { status: 'revalidate' } },
        },
    ])('serves $path with $expectedHeader and revalidates with a bodyless 304', async (scenario) => {
        const original = await http
                .get(scenario.path)
                .expect(200)
                .expect('Content-Type', /application\/json/u)
                .expect('Cache-Control', scenario.expectedHeader)
                .expect('ETag', /^W\/"[^"]+"$/u),
            etag = original.get('ETag');

        assert(etag);

        expect(original.body).toStrictEqual(scenario.expectedBody);

        const conditional = await http
            .get(scenario.path)
            .set('If-None-Match', etag)
            .expect(304)
            .expect('Cache-Control', scenario.expectedHeader)
            .expect('ETag', etag);

        expect(conditional.text ?? '').toBe('');
        expect(conditional.get('Content-Type')).toBeUndefined();
        expect(conditional.get('Content-Length')).toBeUndefined();
    });

    it('documents bodyless 304 responses for PUBLIC_FRESH and PUBLIC_REVALIDATE routes in OpenAPI', async () => {
        const { text: html } = await http
                .get('/api/v1/docs')
                .expect(200)
                .expect('Content-Type', 'text/html; charset=utf-8'),
            scalarConfiguration = html.match(
                /(?:Scalar\.)?\bcreateApiReference\('#app',\s*(\{[\s\S]+?\})\s*\)\s*<\/script>/u,
            )?.[1];

        assert.ok(scalarConfiguration, 'The HTML must initialize Scalar with the published contract.');

        const { content: document } = JSON.parse(scalarConfiguration) as { readonly content: OpenAPIObject };

        for (const path of [publicFreshPath, publicRevalidatePath]) {
            const notModified = document.paths[path]?.get?.responses[304];

            expect(notModified).toBeDefined();
            expect(notModified).not.toHaveProperty('content');
        }
    });
});
