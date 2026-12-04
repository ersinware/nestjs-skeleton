/**
 * @file audit-trail.controller.e2e-spec.ts
 * @description Verifies Audit Trail HTTP reads, access policies, response contracts, and disclosure evidence.
 */

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { TOKEN_DATABASE_CLIENT, TOKEN_DATABASE_REPLICA_CLIENT } from 'src/core/database';
import { ResponsePaginationDto } from 'src/core/http';
import { audit, AuditAction } from 'src/core/observability/audit';
import {
    TOKEN_RATE_LIMIT_COUNTER_PORT,
    type IRateLimitCounterPort,
} from 'src/core/security/rate-limiting/port/rate-limit-counter.port';
import { RATE_LIMIT_POLICIES, RateLimitPolicy } from 'src/core/security/rate-limiting/rate-limit-policy';
import { ResponseAuditTrailRecordSummaryDto } from 'src/module/audit-trail/presentation/dto/response-audit-trail-record-summary.dto';
import { ResponseAuditTrailRecordDto } from 'src/module/audit-trail/presentation/dto/response-audit-trail-record.dto';
import { AuditTrailAuditAction } from 'src/module/audit-trail/shared/audit-trail-audit';
import { Permission, PrincipalType } from 'src/shared/domain/principal';
import request from 'supertest';
import { readAudit } from 'test/shared/audit-query.util';
import { expectDataArrayDto, expectDataDto } from 'test/shared/dto-assertion.util';
import { expectHttpErrorResponse, expectRateLimitedResponse } from 'test/shared/http-assertion.util';
import { openAdminSession, openUserSession } from 'test/shared/session-token.fixture';
import { TestApp } from 'test/shared/test-app';
import { uuidv7 } from 'uuidv7';
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('Audit Trail HTTP reads', () => {
    const /**
         * Runs the production HTTP application with fresh test state for each scenario.
         */
        testApp = TestApp.registerForSuite(),
        /**
         * Versioned base path of the Audit Trail controller.
         */
        path = '/api/v1/audit-trail',
        /**
         * Permission set granted to an authorized audit trail reader.
         */
        readPermissions = [Permission.AUDIT_TRAIL_RECORD_READ] as const;

    let /**
         * HTTP client bound to the current scenario's listening application.
         */
        http: ReturnType<typeof request>,
        /**
         * Seeds audit history and reads committed disclosure evidence outside the HTTP request.
         */
        database: NodePgDatabase;

    beforeEach(async () => {
        http = request(await testApp.getUrl());
        database = testApp.get(TOKEN_DATABASE_CLIENT);
    });

    describe('Access policies', () => {
        it.each(['list', 'detail'] as const)('protects the %s route for GET and HEAD', async (route) => {
            const url = route === 'list' ? path : `${path}/${uuidv7()}`;

            await expectHttpErrorResponse(http.get(url), 401);
            await expectHttpErrorResponse(http.get(url).auth('invalid-token', { type: 'bearer' }), 401);

            await http.head(url).expect(401).expect('Cache-Control', 'no-store');

            const adminId = uuidv7(),
                adminToken = await openAdminSession(testApp, adminId, [Permission.ADMIN_ACCOUNT_READ]);

            await expectHttpErrorResponse(http.get(url).auth(adminToken, { type: 'bearer' }), 403);

            await http.head(url).auth(adminToken, { type: 'bearer' }).expect(403).expect('Cache-Control', 'no-store');

            const userId = uuidv7();

            await expectHttpErrorResponse(
                http.get(url).auth(await openUserSession(testApp, userId, []), { type: 'bearer' }),
                403,
            );

            expect(await readAudit(database, adminId, AuditTrailAuditAction.AUDIT_TRAIL_ACCESSED)).toStrictEqual([]);
            expect(await readAudit(database, userId, AuditTrailAuditAction.AUDIT_TRAIL_ACCESSED)).toStrictEqual([]);
        });

        it('enforces the shared default IP budget on both routes before disclosing data', async () => {
            const [budget] = RATE_LIMIT_POLICIES[RateLimitPolicy.DEFAULT],
                counter = testApp.get<IRateLimitCounterPort>(TOKEN_RATE_LIMIT_COUNTER_PORT),
                attempt = { ...budget, key: `${budget.budget}:127.0.0.1` } as const;

            // Carry-over can allow extra attempts when preparation crosses a Redis window.
            for (let index = 0; index <= budget.limit * 2; index++) {
                if (!(await counter.consume(attempt)).allowed) {
                    break;
                }
            }

            const actorId = uuidv7(),
                token = await openAdminSession(testApp, actorId, readPermissions);

            await expectRateLimitedResponse(
                http.get(path).auth(token, { type: 'bearer' }),
                budget.blockDurationSeconds,
            );
            await expectRateLimitedResponse(
                http.get(`${path}/${uuidv7()}`).auth(token, { type: 'bearer' }),
                budget.blockDurationSeconds,
            );

            expect(await readAudit(database, actorId, AuditTrailAuditAction.AUDIT_TRAIL_ACCESSED)).toStrictEqual([]);
        });
    });

    describe('Record listing', () => {
        it('filters before counting and paginating in descending ID order, with inclusive time bounds', async () => {
            const action = AuditAction.ACCESS_DENIED,
                actorId = uuidv7(),
                targetId = uuidv7(),
                from = new Date('2026-01-01T00:00:00.000Z'),
                to = new Date('2026-01-02T00:00:00.000Z'),
                olderId = uuidv7(),
                newerId = uuidv7(),
                matches = { action, actorId, targetId, route: '/audit-e2e-fixture' } as const;

            // Put the timestamps in reverse ID order to verify that pagination sorts by ID.
            await database.insert(audit).values([
                { ...matches, id: newerId, occurredAt: from, reason: 'private-reason' },
                { ...matches, id: olderId, occurredAt: to },
                { ...matches, id: uuidv7(), occurredAt: from, action: AuditTrailAuditAction.AUDIT_TRAIL_ACCESSED },
                { ...matches, id: uuidv7(), occurredAt: from, actorId: uuidv7() },
                { ...matches, id: uuidv7(), occurredAt: from, targetId: uuidv7() },
                { ...matches, id: uuidv7(), occurredAt: new Date(from.getTime() - 1) },
                { ...matches, id: uuidv7(), occurredAt: new Date(to.getTime() + 1) },
            ]);

            const readerId = uuidv7(),
                token = await openAdminSession(testApp, readerId, readPermissions),
                filters = { action, actorId, targetId, from: from.toISOString(), to: to.toISOString(), limit: 1 },
                firstResponse = await http
                    .get(path)
                    .auth(token, { type: 'bearer' })
                    .query(filters)
                    .expect(200)
                    .expect('Cache-Control', 'private, no-cache')
                    .expect('Content-Type', /application\/json/u),
                firstPage = expectDataDto(firstResponse.body, ResponsePaginationDto);

            expect(firstPage).toMatchObject({ total: 2, totalPages: 2, limit: 1, page: 1 });
            expect(expectDataArrayDto({ data: firstPage.items }, ResponseAuditTrailRecordSummaryDto)).toStrictEqual([
                { ...matches, id: newerId, occurredAt: from.toISOString() },
            ]);
            expect(await readAudit(database, readerId, AuditTrailAuditAction.AUDIT_TRAIL_ACCESSED)).toMatchObject([
                { actorType: PrincipalType.ADMIN, method: 'GET', route: path, targetId: null },
            ]);

            const secondResponse = await http
                    .get(path)
                    .auth(token, { type: 'bearer' })
                    .query({ ...filters, page: 2 })
                    .expect(200),
                secondPage = expectDataDto(secondResponse.body, ResponsePaginationDto);

            expect(secondPage).toMatchObject({ total: 2, totalPages: 2, limit: 1, page: 2 });
            expect(expectDataArrayDto({ data: secondPage.items }, ResponseAuditTrailRecordSummaryDto)).toStrictEqual([
                { ...matches, id: olderId, occurredAt: to.toISOString() },
            ]);
        });

        it('returns an empty page with default pagination when the trail is empty', async () => {
            const response = await http
                    .get(path)
                    .auth(await openAdminSession(testApp, uuidv7(), readPermissions), { type: 'bearer' })
                    .expect(200),
                page = expectDataDto(response.body, ResponsePaginationDto);

            expect(page).toStrictEqual({ items: [], total: 0, totalPages: 0, limit: 20, page: 1 });
            expect(expectDataArrayDto({ data: page.items }, ResponseAuditTrailRecordSummaryDto)).toStrictEqual([]);
        });

        it.each([
            { query: { from: '2026-01-02T03:00:00+03:00' }, expectedOccurredAt: '2026-01-02T00:00:00.000Z' },
            { query: { to: '2026-01-01T03:00:00+03:00' }, expectedOccurredAt: '2026-01-01T00:00:00.000Z' },
        ])('applies the inclusive time bound in $query on its own', async ({ query, expectedOccurredAt }) => {
            const action = AuditAction.ACCESS_DENIED;

            await database.insert(audit).values([
                { id: uuidv7(), action, occurredAt: new Date('2026-01-01T00:00:00.000Z') },
                { id: uuidv7(), action, occurredAt: new Date('2026-01-02T00:00:00.000Z') },
            ]);

            const response = await http
                    .get(path)
                    .auth(await openAdminSession(testApp, uuidv7(), readPermissions), { type: 'bearer' })
                    .query(query)
                    .expect(200),
                page = expectDataDto(response.body, ResponsePaginationDto);

            expect(page.total).toBe(1);
            expect(expectDataArrayDto({ data: page.items }, ResponseAuditTrailRecordSummaryDto)).toMatchObject([
                { action, occurredAt: expectedOccurredAt, actorId: null, targetId: null, route: null },
            ]);
        });

        it('accepts the maximum page size and offset and preserves the total beyond the last page', async () => {
            await database
                .insert(audit)
                .values({ id: uuidv7(), action: AuditAction.ACCESS_DENIED, occurredAt: new Date() });

            const response = await http
                    .get(path)
                    .auth(await openAdminSession(testApp, uuidv7(), readPermissions), { type: 'bearer' })
                    .query({ page: 101, limit: 100 })
                    .expect(200),
                page = expectDataDto(response.body, ResponsePaginationDto);

            expect(page).toStrictEqual({ items: [], total: 1, totalPages: 1, limit: 100, page: 101 });
            expect(expectDataArrayDto({ data: page.items }, ResponseAuditTrailRecordSummaryDto)).toStrictEqual([]);
        });

        it.each([
            { action: '' },
            { action: ['first', 'second'] },
            { actorId: 'invalid' },
            { targetId: 'invalid' },
            { from: 'invalid' },
            { to: 'invalid' },
            { from: '2026-01-02T00:00:00.000Z', to: '2026-01-01T00:00:00.000Z' },
            { page: 0 },
            { page: 1.5 },
            { limit: 0 },
            { limit: 101 },
            { page: 102, limit: 100 },
            { unexpected: 'field' },
        ])('rejects invalid list query %j without recording disclosure', async (query) => {
            const actorId = uuidv7();

            await expectHttpErrorResponse(
                http
                    .get(path)
                    .auth(await openAdminSession(testApp, actorId, readPermissions), { type: 'bearer' })
                    .query(query),
                400,
            );

            expect(await readAudit(database, actorId, AuditTrailAuditAction.AUDIT_TRAIL_ACCESSED)).toStrictEqual([]);
        });

        it('rejects an invalid HEAD list query without recording disclosure', async () => {
            const actorId = uuidv7();

            await http
                .head(path)
                .auth(await openAdminSession(testApp, actorId, readPermissions), { type: 'bearer' })
                .query({ limit: 101 })
                .expect(400)
                .expect('Cache-Control', 'no-store');

            expect(await readAudit(database, actorId, AuditTrailAuditAction.AUDIT_TRAIL_ACCESSED)).toStrictEqual([]);
        });
    });

    describe('Record detail', () => {
        it('returns the full record and binds the durable disclosure evidence to the requested ID', async () => {
            const record = {
                id: uuidv7(),
                action: AuditAction.ACCESS_DENIED,
                reason: 'permission-denied',
                detail: { required: [Permission.ADMIN_ACCOUNT_READ], source: 'fixture' },
                actorId: uuidv7(),
                actorType: PrincipalType.ADMIN,
                targetId: uuidv7(),
                remoteAddress: '192.0.2.10',
                route: '/api/v1/admin/:id',
                method: 'GET',
                userAgent: 'audit-trail-e2e',
                traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
                occurredAt: new Date('2026-01-01T00:00:00.000Z'),
            } as const satisfies typeof audit.$inferInsert;
            await database.insert(audit).values(record);

            const readerId = uuidv7(),
                response = await http
                    .get(`${path}/${record.id}`)
                    .auth(await openAdminSession(testApp, readerId, readPermissions), { type: 'bearer' })
                    .expect(200)
                    .expect('Cache-Control', 'private, no-cache')
                    .expect('Content-Type', /application\/json/u);

            expect(expectDataDto(response.body, ResponseAuditTrailRecordDto)).toStrictEqual({
                ...record,
                occurredAt: record.occurredAt.toISOString(),
            });
            expect(await readAudit(database, readerId, AuditTrailAuditAction.AUDIT_TRAIL_ACCESSED)).toMatchObject([
                { actorType: PrincipalType.ADMIN, method: 'GET', route: `${path}/:id`, targetId: record.id },
            ]);
        });

        it('retains explicit nulls for evidence recorded without a request or verified actor', async () => {
            const id = uuidv7(),
                action = AuditAction.ACCESS_DENIED,
                occurredAt = new Date('2026-01-01T00:00:00.000Z');

            await database.insert(audit).values({ id, action, occurredAt });

            const response = await http
                .get(`${path}/${id}`)
                .auth(await openAdminSession(testApp, uuidv7(), readPermissions), { type: 'bearer' })
                .expect(200);

            expect(response.body).toStrictEqual({
                data: {
                    id,
                    action,
                    reason: null,
                    detail: null,
                    targetId: null,
                    actorId: null,
                    actorType: null,
                    remoteAddress: null,
                    route: null,
                    method: null,
                    userAgent: null,
                    traceId: null,
                    occurredAt: occurredAt.toISOString(),
                },
            });
            expectDataDto(response.body, ResponseAuditTrailRecordDto);
        });

        it.each([
            { id: 'invalid', status: 400 },
            { id: '09c03829-4ede-4da1-89fa-b9aa83374a15', status: 400 },
            { id: '018f43c3-6bb3-7d72-911e-848821a837c3', status: 404 },
        ])('returns $status for an invalid or missing record without recording disclosure', async ({ id, status }) => {
            const url = `${path}/${id}`,
                actorId = uuidv7(),
                token = await openAdminSession(testApp, actorId, readPermissions);

            await expectHttpErrorResponse(http.get(url).auth(token, { type: 'bearer' }), status);

            await http.head(url).auth(token, { type: 'bearer' }).expect(status).expect('Cache-Control', 'no-store');

            expect(await readAudit(database, actorId, AuditTrailAuditAction.AUDIT_TRAIL_ACCESSED)).toStrictEqual([]);
        });
    });

    describe('Conditional reads', () => {
        it.each(['list', 'detail'] as const)(
            'revalidates %s and records each GET and HEAD disclosure',
            async (route) => {
                const id = uuidv7(),
                    action = AuditAction.ACCESS_DENIED;

                await database.insert(audit).values({ id, action, occurredAt: new Date() });

                // Filter the list to the original action so disclosure records do not change its representation.
                const url = route === 'list' ? `${path}?action=${action}` : `${path}/${id}`,
                    actorId = uuidv7(),
                    token = await openAdminSession(testApp, actorId, readPermissions),
                    response = await http
                        .get(url)
                        .auth(token, { type: 'bearer' })
                        .set('If-None-Match', 'W/"stale"')
                        .expect(200)
                        .expect('ETag', /^W\//u),
                    etag = String(response.headers['etag']);

                await http
                    .head(url)
                    .auth(token, { type: 'bearer' })
                    .expect(200)
                    .expect(({ text }) => expect(text).toBeUndefined())
                    .expect('Cache-Control', 'private, no-cache')
                    .expect('ETag', etag);

                await http
                    .get(url)
                    .auth(token, { type: 'bearer' })
                    .set('If-None-Match', etag)
                    .expect(304, '')
                    .expect('Cache-Control', 'private, no-cache')
                    .expect('ETag', etag);

                await http
                    .head(url)
                    .auth(token, { type: 'bearer' })
                    .set('If-None-Match', etag)
                    .expect(304)
                    .expect(({ text }) => expect(text).toBeUndefined())
                    .expect('Cache-Control', 'private, no-cache')
                    .expect('ETag', etag);

                const entries = await readAudit(database, actorId, AuditTrailAuditAction.AUDIT_TRAIL_ACCESSED),
                    targetId = route === 'list' ? null : id;

                expect(
                    entries
                        .toSorted((left, right) => left.id.localeCompare(right.id))
                        .map(({ method, targetId }) => ({ method, targetId })),
                ).toStrictEqual([
                    { method: 'GET', targetId },
                    { method: 'HEAD', targetId },
                    { method: 'GET', targetId },
                    { method: 'HEAD', targetId },
                ]);
            },
        );
    });

    it.each(['list', 'detail'] as const)(
        'maps a database connection failure on %s to 503 without disclosure',
        async (route) => {
            const actorId = uuidv7(),
                token = await openAdminSession(testApp, actorId, readPermissions);

            vi.spyOn(testApp.get<NodePgDatabase>(TOKEN_DATABASE_REPLICA_CLIENT), 'select').mockImplementationOnce(
                () => {
                    throw Object.assign(new Error('Connection refused'), { code: 'ECONNREFUSED' });
                },
            );

            await expectHttpErrorResponse(
                http.get(route === 'list' ? path : `${path}/${uuidv7()}`).auth(token, { type: 'bearer' }),
                503,
            );

            expect(await readAudit(database, actorId, AuditTrailAuditAction.AUDIT_TRAIL_ACCESSED)).toStrictEqual([]);
        },
    );
});
