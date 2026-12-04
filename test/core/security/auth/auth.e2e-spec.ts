/**
 * @file auth.e2e-spec.ts
 * @description Verifies access-token admission, route authorization, and verified identity injection over HTTP.
 */

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type Redis from 'ioredis';
import { once } from 'node:events';
import { TOKEN_DATABASE_CLIENT } from 'src/core/database';
import { ACCESS_TOKEN_TYPE, TOKEN_AUTH_ACCESS_TOKEN_PORT, type AccessTokenPayload } from 'src/core/security/auth';
import { TOKEN_SESSION_PORT, type ISessionPort } from 'src/core/security/session';
import { TOKEN_SESSION_CONNECTION } from 'src/core/security/session/session-connection.token';
import type { ITokenPort } from 'src/core/security/token';
import { user } from 'src/module/user/infrastructure/user.schema';
import { ResponseUserDto } from 'src/module/user/presentation/dto/response-user.dto';
import { Permission, PrincipalAuditAction, PrincipalType } from 'src/shared/domain/principal';
import { nowEpochSeconds } from 'src/shared/time';
import request from 'supertest';
import { readAuditRecordsByAction } from 'test/shared/audit-query.util';
import { expectDataDto } from 'test/shared/dto-assertion.util';
import { expectHttpErrorResponse } from 'test/shared/http-assertion.util';
import { openAdminSession, openSession, openUserSession } from 'test/shared/session-token.fixture';
import { TestApp } from 'test/shared/test-app';
import { uuidv7 } from 'uuidv7';
import { beforeEach, describe, expect, it } from 'vitest';

describe('Production auth request pipeline', () => {
    const /**
         * Starts a fresh production application after the shared cleanup.
         */
        testApp = TestApp.registerForSuite(),
        /**
         * Self-service route that consumes the verified principal.
         */
        profilePath = '/api/v1/user/me',
        /**
         * Permission-protected route that audits access to a user profile.
         */
        usersPath = '/api/v1/user';

    /**
     * HTTP client for the application running in the current scenario.
     */
    let http: ReturnType<typeof request>;

    /**
     * Seeds the profile read by the production user controller.
     *
     * @returns The profile expected in a successful response.
     */
    async function createUser(): Promise<ResponseUserDto> {
        const id = uuidv7(),
            profile = {
                id,
                email: `${id}@example.test`,
                name: 'Auth Fixture',
                avatarKey: `avatar/user/${id}/${id}`,
                permissions: [],
                isBanned: false,
            } satisfies ResponseUserDto;

        await testApp
            .get<NodePgDatabase>(TOKEN_DATABASE_CLIENT)
            .insert(user)
            .values({
                ...profile,
                password: 'unused-by-profile-reads',
            });

        return profile;
    }

    beforeEach(async () => {
        http = request(await testApp.getUrl());
    });

    it('skips access-token verification on a public route', async () => {
        await http
            .get('/api/health/live')
            .auth('invalid-token', { type: 'bearer' })
            .expect(204, '')
            .expect('Cache-Control', 'no-store');
    });

    it('requires authentication before running the endpoint authorization policy', async () => {
        await expectHttpErrorResponse(http.get(profilePath), 401);
    });

    it('injects the authenticated user as the subject of the self-service request', async () => {
        const profile = await createUser(),
            response = await http
                .get(profilePath)
                .auth(await openUserSession(testApp, profile.id, []), { type: 'bearer' })
                .expect(200)
                .expect('Content-Type', /application\/json/u)
                .expect('Cache-Control', 'private, no-cache');

        expect(expectDataDto(response.body, ResponseUserDto)).toStrictEqual(profile);
    });

    it('rejects an authenticated admin on the user-only route even when the subject matches a user', async () => {
        const { id } = await createUser();

        await expectHttpErrorResponse(
            http.get(profilePath).auth(await openAdminSession(testApp, id, []), { type: 'bearer' }),
            403,
        );
    });

    describe('Access-token admission', () => {
        it('rejects an expired access token for a live session', async () => {
            const accessTokenPort = testApp.get<ITokenPort<typeof ACCESS_TOKEN_TYPE>>(TOKEN_AUTH_ACCESS_TOKEN_PORT),
                expiredToken = await accessTokenPort.sign<AccessTokenPayload>(ACCESS_TOKEN_TYPE, {
                    ...(await accessTokenPort.verify<AccessTokenPayload>(
                        await openUserSession(testApp, uuidv7(), []),
                        ACCESS_TOKEN_TYPE,
                    )),
                    exp: nowEpochSeconds() - 1,
                });

            await expectHttpErrorResponse(http.get(profilePath).auth(expiredToken, { type: 'bearer' }), 401);
        });

        it('rejects a signed access token after its Redis session is closed', async () => {
            const id = uuidv7(),
                { sid, token } = await openSession(testApp, id, PrincipalType.USER, []);

            await testApp.get<ISessionPort>(TOKEN_SESSION_PORT).closeSession(id, PrincipalType.USER, sid);

            await expectHttpErrorResponse(http.get(profilePath).auth(token, { type: 'bearer' }), 401);
        });

        it('rejects a signed access token below the current Redis access version', async () => {
            const id = uuidv7(),
                token = await openUserSession(testApp, id, []);

            await testApp.get<ISessionPort>(TOKEN_SESSION_PORT).setVersion(id, PrincipalType.USER, 1);

            await expectHttpErrorResponse(http.get(profilePath).auth(token, { type: 'bearer' }), 401);
        });

        it('fails closed when the production session Redis connection is unavailable', async () => {
            const token = await openUserSession(testApp, uuidv7(), []),
                sessionRedis = testApp.get<Redis>(TOKEN_SESSION_CONNECTION),
                connectionEnded = once(sessionRedis, 'end');

            sessionRedis.disconnect();

            try {
                await connectionEnded;
                await expectHttpErrorResponse(http.get(profilePath).auth(token, { type: 'bearer' }), 503);
            } finally {
                await sessionRedis.connect();
            }
        });
    });

    describe('Permission-protected profile access', () => {
        it('accepts the required permission and persists the verified actor and target', async () => {
            const profile = await createUser(),
                adminId = uuidv7(),
                response = await http
                    .get(`${usersPath}/${profile.id}`)
                    .auth(await openAdminSession(testApp, adminId, [Permission.USER_ACCOUNT_READ]), { type: 'bearer' })
                    .expect(200)
                    .expect('Content-Type', /application\/json/u)
                    .expect('Cache-Control', 'private, no-cache');

            expect(expectDataDto(response.body, ResponseUserDto)).toStrictEqual(profile);
            expect(
                await readAuditRecordsByAction(
                    testApp.get<NodePgDatabase>(TOKEN_DATABASE_CLIENT),
                    PrincipalAuditAction.PERSONAL_DATA_ACCESSED,
                ),
            ).toMatchObject([{ actorId: adminId, actorType: PrincipalType.ADMIN, targetId: profile.id }]);
        });

        it('refuses a live admin session without the required permission and records no disclosure', async () => {
            const { id } = await createUser();

            await expectHttpErrorResponse(
                http
                    .get(`${usersPath}/${id}`)
                    .auth(await openAdminSession(testApp, uuidv7(), [Permission.HEALTH_DETAIL_READ]), {
                        type: 'bearer',
                    }),
                403,
            );

            expect(
                await readAuditRecordsByAction(
                    testApp.get<NodePgDatabase>(TOKEN_DATABASE_CLIENT),
                    PrincipalAuditAction.PERSONAL_DATA_ACCESSED,
                ),
            ).toStrictEqual([]);
        });
    });
});
