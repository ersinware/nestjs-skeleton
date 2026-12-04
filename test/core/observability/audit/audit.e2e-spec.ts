/**
 * @file audit.e2e-spec.ts
 * @description Verifies request attribution and durable disclosure evidence in the production HTTP pipeline.
 */

import { ConfigService } from '@nestjs/config';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { ENV, validateConfig } from 'src/core/config';
import { createDatabasePool } from 'src/core/database';
import { audit, AuditAction } from 'src/core/observability/audit';
import { AuditTrailAuditAction } from 'src/module/audit-trail/shared/audit-trail-audit';
import { AuthAuditAction } from 'src/module/auth/shared/auth-audit';
import { Permission, PrincipalType } from 'src/shared/domain/principal';
import request from 'supertest';
import { readAuditRecordsByAction } from 'test/shared/audit-query.util';
import { expectHttpErrorResponse } from 'test/shared/http-assertion.util';
import { openAdminSession } from 'test/shared/session-token.fixture';
import { TestApp } from 'test/shared/test-app';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

describe('Core audit in the production HTTP pipeline', () => {
    const /**
         * Provides the production hook, guards, and interceptor with a fresh app for each scenario.
         */
        testApp = TestApp.registerForSuite(),
        /**
         * Production read route used to trigger disclosure auditing.
         */
        path = '/api/v1/audit-trail';

    let /**
         * Independent PostgreSQL connection pool for setting up and observing evidence.
         */
        pool: Pool,
        /**
         * Drizzle client for independent database observations.
         */
        database: NodePgDatabase,
        /**
         * Supertest client for the current production application instance.
         */
        http: ReturnType<typeof request>;

    beforeAll(() => {
        vi.stubEnv(ENV.TRUST_PROXY, '127.0.0.1');

        const config = new ConfigService(validateConfig(process.env));

        pool = createDatabasePool(config, config.getOrThrow<string>(ENV.DATABASE_URL), 1);
        database = drizzle(pool);
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await pool?.end();
    });

    beforeEach(async () => {
        http = request(await testApp.getUrl());
    });

    it('persists the verified actor, matched route, and proxy-resolved address before a disclosure succeeds', async () => {
        const id = uuidv7();
        await database.insert(audit).values({ id, action: AuthAuditAction.LOGIN_FAILED, occurredAt: new Date() });

        const actorId = uuidv7(),
            clientAddress = '203.0.113.20',
            userAgent = 'a'.repeat(256);

        await http
            .get(`${path}/${id}`)
            .auth(await openAdminSession(testApp, actorId, [Permission.AUDIT_TRAIL_RECORD_READ]), { type: 'bearer' })
            .query({ ignored: 'query-value' })
            .set('X-Forwarded-For', `192.0.2.10, ${clientAddress}`)
            .set('User-Agent', `${userAgent}discarded`)
            .expect(200);

        expect(await readAuditRecordsByAction(database, AuditTrailAuditAction.AUDIT_TRAIL_ACCESSED)).toMatchObject([
            {
                actorId,
                actorType: PrincipalType.ADMIN,
                method: 'GET',
                remoteAddress: clientAddress,
                route: `${path}/:id`,
                targetId: id,
                userAgent,
            },
        ]);
    });

    it('preserves the resolved address and verified actor when a guard denies access', async () => {
        const actorId = uuidv7(),
            clientAddress = '203.0.113.20',
            { error } = await expectHttpErrorResponse(
                http
                    .get(path)
                    .auth(await openAdminSession(testApp, actorId, []), { type: 'bearer' })
                    .set('X-Forwarded-For', clientAddress)
                    .set('User-Agent', 'audit-http-test'),
                403,
            );

        expect(error).toMatchObject({ statusCode: 403, statusText: 'Forbidden' });
        expect(await readAuditRecordsByAction(database, AuditTrailAuditAction.AUDIT_TRAIL_ACCESSED)).toStrictEqual([]);
        expect(await readAuditRecordsByAction(database, AuditAction.ACCESS_DENIED)).toMatchObject([
            {
                actorId,
                actorType: PrincipalType.ADMIN,
                method: 'GET',
                remoteAddress: clientAddress,
                route: path,
                targetId: null,
                userAgent: 'audit-http-test',
            },
        ]);
    });

    it('does not disclose data when PostgreSQL rejects its audit insert', async () => {
        const id = uuidv7();
        await database.insert(audit).values({ id, action: AuthAuditAction.LOGIN_FAILED, occurredAt: new Date() });

        // Reject new audit writes at the database boundary while leaving existing rows readable.
        await pool.query('ALTER TABLE audit.audit ADD CONSTRAINT audit_test_reject_write CHECK (false) NOT VALID');

        try {
            const { error } = await expectHttpErrorResponse(
                http
                    .get(`${path}/${id}`)
                    .auth(await openAdminSession(testApp, uuidv7(), [Permission.AUDIT_TRAIL_RECORD_READ]), {
                        type: 'bearer',
                    }),
                500,
            );

            expect(error).toMatchObject({
                statusCode: 500,
                statusText: 'Internal Server Error',
            });
            expect(await readAuditRecordsByAction(database, AuditTrailAuditAction.AUDIT_TRAIL_ACCESSED)).toStrictEqual(
                [],
            );
        } finally {
            await pool.query('ALTER TABLE audit.audit DROP CONSTRAINT audit_test_reject_write');
        }
    });
});
