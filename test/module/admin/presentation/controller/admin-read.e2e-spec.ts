/**
 * @file admin-read.e2e-spec.ts
 * @description Verifies the Admin read endpoints, access policies, cache headers, and disclosure audit.
 */

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import assert from 'node:assert/strict';
import { TOKEN_DATABASE_CLIENT } from 'src/core/database';
import { ResponsePaginationDto, ResponsePermissionCatalogDto } from 'src/core/http';
import { ResponseAdminDto } from 'src/module/admin/presentation/dto/response-admin.dto';
import { Permission, PrincipalAuditAction, PrincipalType } from 'src/shared/domain/principal';
import request from 'supertest';
import { seedAdmin } from 'test/module/admin/presentation/controller/admin-controller.fixture';
import { readAudit } from 'test/shared/audit-query.util';
import { expectDataArrayDto, expectDataDto } from 'test/shared/dto-assertion.util';
import { expectHttpErrorResponse } from 'test/shared/http-assertion.util';
import { openAdminSession, openUserSession } from 'test/shared/session-token.fixture';
import { TestApp } from 'test/shared/test-app';
import { uuidv7 } from 'uuidv7';
import { beforeEach, describe, expect, it } from 'vitest';

describe('Admin HTTP reads', () => {
    const /**
         * Owns the production HTTP app and state cleanup for each scenario.
         */
        testApp = TestApp.registerForSuite(),
        /**
         * Production base path for the Admin API.
         */
        path = '/api/v1/admin';

    let /**
         * Sends requests to the scenario's listening Fastify server.
         */
        http: ReturnType<typeof request>,
        /**
         * Seeds and observes committed PostgreSQL state outside the request.
         */
        database: NodePgDatabase;

    beforeEach(async () => {
        http = request(await testApp.getUrl());
        database = testApp.get(TOKEN_DATABASE_CLIENT);
    });

    describe('Access policies', () => {
        it.each(['', '/:id', '/permission'])('GET %s requires its declared permission', async (suffix) => {
            const url = path + suffix.replace(':id', uuidv7());

            await expectHttpErrorResponse(http.get(url), 401);
            await expectHttpErrorResponse(
                http.get(url).auth(await openAdminSession(testApp, uuidv7(), []), { type: 'bearer' }),
                403,
            );
        });

        it('GET /me requires an admin session', async () => {
            const url = `${path}/me`;

            await expectHttpErrorResponse(http.get(url), 401);
            await expectHttpErrorResponse(
                http.get(url).auth(await openUserSession(testApp, uuidv7(), []), { type: 'bearer' }),
                403,
            );
        });
    });

    describe('Account reads', () => {
        it('paginates matching live admins in descending ID order and records disclosure', async () => {
            await seedAdmin(database, { name: 'Operations Alpha' });
            const operationsBeta = await seedAdmin(database, { name: 'Operations Beta', isBanned: true });
            await seedAdmin(database, { name: 'Operations Deleted', deletedAt: new Date() });
            await seedAdmin(database, { name: 'Unrelated Admin' });

            const actorId = uuidv7(),
                response = await http
                    .get(path)
                    .auth(await openAdminSession(testApp, actorId, [Permission.ADMIN_ACCOUNT_READ]), { type: 'bearer' })
                    .query({ search: 'operations', limit: 1, page: 1 })
                    .expect(200)
                    .expect('Cache-Control', 'private, no-cache')
                    .expect('Content-Type', /application\/json/u),
                page = expectDataDto(response.body, ResponsePaginationDto);

            expect(page).toMatchObject({ total: 2, totalPages: 2, limit: 1, page: 1 });
            expect(expectDataArrayDto({ data: page.items }, ResponseAdminDto)).toStrictEqual([
                {
                    id: operationsBeta.id,
                    email: operationsBeta.email,
                    name: operationsBeta.name,
                    avatarKey: null,
                    permissions: [],
                    isBanned: true,
                    isActivated: false,
                },
            ]);
            expect(await readAudit(database, actorId, PrincipalAuditAction.PERSONAL_DATA_ACCESSED)).toMatchObject([
                { method: 'GET', route: path, actorType: PrincipalType.ADMIN },
            ]);
        });

        it('returns an empty page with default pagination when nothing matches', async () => {
            const response = await http
                .get(path)
                .auth(await openAdminSession(testApp, uuidv7(), [Permission.ADMIN_ACCOUNT_READ]), { type: 'bearer' })
                .query({ search: 'unmatched' })
                .expect(200);

            expect(expectDataDto(response.body, ResponsePaginationDto)).toStrictEqual({
                items: [],
                total: 0,
                page: 1,
                limit: 20,
                totalPages: 0,
            });
        });

        it.each([{ page: 0 }, { limit: 0 }, { limit: 101 }, { unknown: 'field' }])(
            'rejects invalid list query %j without recording disclosure',
            async (query) => {
                const actorId = uuidv7();

                await expectHttpErrorResponse(
                    http
                        .get(path)
                        .auth(await openAdminSession(testApp, actorId, [Permission.ADMIN_ACCOUNT_READ]), {
                            type: 'bearer',
                        })
                        .query(query),
                    400,
                );
                expect(await readAudit(database, actorId, PrincipalAuditAction.PERSONAL_DATA_ACCESSED)).toStrictEqual(
                    [],
                );
            },
        );

        it('returns the public account projection by ID and attributes the disclosure', async () => {
            const account = await seedAdmin(database, {
                    password: 'fixture-hash',
                    permissions: [Permission.ADMIN_ACCOUNT_BAN],
                }),
                actorId = uuidv7(),
                response = await http
                    .get(`${path}/${account.id}`)
                    .auth(await openAdminSession(testApp, actorId, [Permission.ADMIN_ACCOUNT_READ]), { type: 'bearer' })
                    .expect(200)
                    .expect('Cache-Control', 'private, no-cache');

            expect(expectDataDto(response.body, ResponseAdminDto)).toStrictEqual({
                id: account.id,
                email: account.email,
                name: account.name,
                avatarKey: null,
                permissions: account.permissions,
                isBanned: false,
                isActivated: true,
            });
            expect(await readAudit(database, actorId, PrincipalAuditAction.PERSONAL_DATA_ACCESSED)).toMatchObject([
                { targetId: account.id, method: 'GET' },
            ]);
        });

        it('rejects an invalid ID and hides a deleted account without recording disclosure', async () => {
            const account = await seedAdmin(database, { deletedAt: new Date() }),
                actorId = uuidv7(),
                token = await openAdminSession(testApp, actorId, [Permission.ADMIN_ACCOUNT_READ]);

            await expectHttpErrorResponse(http.get(`${path}/invalid`).auth(token, { type: 'bearer' }), 400);
            await expectHttpErrorResponse(http.get(`${path}/${account.id}`).auth(token, { type: 'bearer' }), 404);

            expect(await readAudit(database, actorId, PrincipalAuditAction.PERSONAL_DATA_ACCESSED)).toStrictEqual([]);
        });

        it('returns the authenticated admin and revalidates an unchanged profile', async () => {
            const account = await seedAdmin(database),
                token = await openAdminSession(testApp, account.id, []),
                response = await http
                    .get(`${path}/me`)
                    .auth(token, { type: 'bearer' })
                    .expect(200)
                    .expect('Cache-Control', 'private, no-cache')
                    .expect('ETag', /^W\/"[^"]+"$/u);

            expect(expectDataDto(response.body, ResponseAdminDto)).toMatchObject({
                id: account.id,
                email: account.email,
                isActivated: false,
            });

            const etag = response.get('ETag');
            assert(etag);

            await http
                .get(`${path}/me`)
                .auth(token, { type: 'bearer' })
                .set('If-None-Match', etag)
                .expect(304, '')
                .expect('Cache-Control', 'private, no-cache')
                .expect('ETag', etag);
        });

        it('returns not found when the session names an absent admin', async () => {
            await expectHttpErrorResponse(
                http.get(`${path}/me`).auth(await openAdminSession(testApp, uuidv7(), []), { type: 'bearer' }),
                404,
            );
        });

        it('exposes assignable permissions and omits root authority', async () => {
            const response = await http
                    .get(`${path}/permission`)
                    .auth(await openAdminSession(testApp, uuidv7(), [Permission.ADMIN_PERMISSION_MANAGE]), {
                        type: 'bearer',
                    })
                    .expect(200)
                    .expect('Cache-Control', 'private, no-cache'),
                { permissions } = expectDataDto(response.body, ResponsePermissionCatalogDto);

            expect(permissions).toContain(Permission.ADMIN_ACCOUNT_INVITE);
            expect(permissions).toContain(Permission.USER_ACCOUNT_READ);
            expect(permissions).not.toContain(Permission.ADMIN_ROOT);
        });

        it.each(['', '/:id', '/me', '/permission'])('enforces auth and cache policy for HEAD %s', async (suffix) => {
            const account = await seedAdmin(database),
                url = path + suffix.replace(':id', account.id),
                token = await openAdminSession(testApp, account.id, [
                    Permission.ADMIN_ACCOUNT_READ,
                    Permission.ADMIN_PERMISSION_MANAGE,
                ]);

            await http
                .head(url)
                .auth(token, { type: 'bearer' })
                .expect(200)
                .expect('Cache-Control', 'private, no-cache');
            await http.head(url).expect(401).expect('Cache-Control', 'no-store');
        });
    });
});
