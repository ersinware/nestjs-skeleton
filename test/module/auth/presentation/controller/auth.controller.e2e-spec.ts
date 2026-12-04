/**
 * @file auth.controller.e2e-spec.ts
 * @description Verifies the production Auth HTTP contract and its durable session and audit effects.
 */

import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type Redis from 'ioredis';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { JobWithMetadata, PgBoss } from 'pg-boss';
import { TOKEN_DATABASE_CLIENT } from 'src/core/database';
import { TOKEN_EMAILER_PORT, type IEmailerPort } from 'src/core/email';
import { TOKEN_MAX_LENGTH } from 'src/core/http';
import type { Job } from 'src/core/job-queue';
import { TOKEN_JOB_QUEUE_CLIENT } from 'src/core/job-queue/job-queue-client.token';
import { TOKEN_AUDIT_PORT, type IAuditPort } from 'src/core/observability/audit';
import { REFRESH_TOKEN_TYPE, TOKEN_AUTH_REFRESH_TOKEN_PORT, type RefreshTokenPayload } from 'src/core/security/auth';
import { TOKEN_HASHING_PORT, type IHashingPort } from 'src/core/security/hashing';
import { PASSWORD_MAX_LENGTH } from 'src/core/security/password';
import {
    TOKEN_RATE_LIMIT_COUNTER_PORT,
    type IRateLimitCounterPort,
} from 'src/core/security/rate-limiting/port/rate-limit-counter.port';
import { RATE_LIMIT_POLICIES, RateLimitPolicy } from 'src/core/security/rate-limiting/rate-limit-policy';
import { SessionOutcome, TOKEN_SESSION_PORT, type ISessionPort } from 'src/core/security/session';
import { TOKEN_SESSION_CONNECTION } from 'src/core/security/session/session-connection.token';
import type { ITokenPort } from 'src/core/security/token';
import { AdminJobQueue } from 'src/module/admin/domain/job/admin-job-queue.enum';
import { admin } from 'src/module/admin/infrastructure/admin.schema';
import { AdminAuditAction } from 'src/module/admin/shared/admin-audit';
import { ResponseTokensDto } from 'src/module/auth/presentation/dto/response-tokens.dto';
import {
    ResponseUserLoginActivationRequiredDto,
    ResponseUserLoginSessionDto,
} from 'src/module/auth/presentation/dto/response-user-login.dto';
import { AuthAuditAction } from 'src/module/auth/shared/auth-audit';
import { UserJobQueue } from 'src/module/user/domain/job/user-job-queue.enum';
import { buildUserPermanentAvatarKey } from 'src/module/user/domain/user-avatar-key.util';
import { user } from 'src/module/user/infrastructure/user.schema';
import { UserAuditAction } from 'src/module/user/shared/user-audit';
import { AdminSessionRevocationJobQueue } from 'src/shared/domain/admin';
import { Permission, PrincipalType, SessionRevocationReason } from 'src/shared/domain/principal';
import { UserSessionRevocationJobQueue } from 'src/shared/domain/user';
import { DependencyUnavailableException } from 'src/shared/exception';
import request, { type Test } from 'supertest';
import { readAudit, readAuditRecordsByAction } from 'test/shared/audit-query.util';
import { expectDataDto, type Serialized } from 'test/shared/dto-assertion.util';
import { expectHttpErrorResponse, expectRateLimitedResponse } from 'test/shared/http-assertion.util';
import { expectOperationResponseSchema } from 'test/shared/openapi-assertion.util';
import { TestApp } from 'test/shared/test-app';
import { uuidv7 } from 'uuidv7';
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('Auth HTTP', () => {
    const /**
         * Runs the production HTTP app with fresh test state per scenario.
         */
        testApp = TestApp.registerForSuite(),
        /**
         * Versioned base path of the Auth controller.
         */
        path = '/api/v1/auth',
        /**
         * Plain-text credential shared by the account fixtures.
         */
        password = 'Auth-fixture!123',
        /**
         * Syntactically valid JWT with no valid application signature.
         */
        invalidJwt = 'eyJhbGciOiJIUzI1NiJ9.e30.invalid',
        /**
         * Maximum wait in milliseconds for normal queue settlement.
         */
        jobTimeout = 5000;

    let /**
         * Sends requests to the scenario's real HTTP server.
         */
        http: ReturnType<typeof request>,
        /**
         * Seeds accounts and independently reads committed application state.
         */
        database: NodePgDatabase;

    beforeEach(async () => {
        http = request(await testApp.getUrl());
        database = testApp.get(TOKEN_DATABASE_CLIENT);
    });

    /**
     * Inserts a principal with a production password hash.
     *
     * @param type Account-owning context.
     * @param suppliedPassword Credential to hash.
     * @returns The committed account's identity and sign-in address.
     */
    async function seedAccount(
        type: PrincipalType,
        suppliedPassword = password,
    ): Promise<{ readonly id: string; readonly email: string }> {
        const id = uuidv7(),
            email = `${id}@example.test`,
            account = {
                id,
                email,
                name: 'Auth Fixture',
                password: await testApp.get<IHashingPort>(TOKEN_HASHING_PORT).hashPassword(suppliedPassword),
            } as const;

        if (type === PrincipalType.ADMIN) {
            await database.insert(admin).values(account);
        } else {
            await database.insert(user).values({ ...account, avatarKey: buildUserPermanentAvatarKey(id, uuidv7()) });
        }

        return { id, email };
    }

    /**
     * Starts a login request with its client retry identity.
     *
     * @param type Account-owning context.
     * @param email Address to authenticate.
     * @param idempotencyKey Logical request identity.
     * @param suppliedPassword Submitted credential.
     * @returns The pending Supertest request.
     */
    function postLogin(
        type: PrincipalType,
        email: string,
        idempotencyKey = randomUUID(),
        suppliedPassword = password,
    ): Test {
        return http
            .post(`${path}/${type}/login`)
            .set('Idempotency-Key', idempotencyKey)
            .send({ email, password: suppliedPassword });
    }

    /**
     * Starts a refresh request with its client retry identity.
     *
     * @param refreshToken Submitted refresh credential.
     * @param idempotencyKey Logical request identity.
     * @returns The pending Supertest request.
     */
    function postRefresh(refreshToken: string, idempotencyKey = randomUUID()): Test {
        return http.post(`${path}/refresh`).set('Idempotency-Key', idempotencyKey).send({ refreshToken });
    }

    /**
     * Verifies successful token issuance against the corresponding OpenAPI DTO.
     *
     * @param operation Pending login or refresh request.
     * @param userLogin Whether this response includes the user login discriminator.
     * @returns The issued pair.
     */
    async function expectIssuedTokens(operation: Test, userLogin = false): Promise<Serialized<ResponseTokensDto>> {
        const response = await operation
            .expect(200)
            .expect('Cache-Control', 'no-store')
            .expect('Content-Type', /application\/json/u);

        if (userLogin) {
            const result = expectDataDto(response.body, ResponseUserLoginSessionDto);

            expect(result.session).toBe(SessionOutcome.CREATED);

            return result;
        }

        return expectDataDto(response.body, ResponseTokensDto);
    }

    /**
     * Verifies and decodes a refresh credential using the production token provider.
     *
     * @param refreshToken Issued credential.
     * @returns Signed session and credential identities.
     */
    function readRefreshClaims(refreshToken: string): Promise<RefreshTokenPayload> {
        return testApp
            .get<ITokenPort<typeof REFRESH_TOKEN_TYPE>>(TOKEN_AUTH_REFRESH_TOKEN_PORT)
            .verify<RefreshTokenPayload>(refreshToken, REFRESH_TOKEN_TYPE);
    }

    /**
     * Signs a refresh credential with a scenario-controlled expiration.
     *
     * @param claims Claims from the credential being reissued.
     * @param expiresAt Expiration in Unix seconds.
     * @returns The signed refresh credential.
     */
    function signRefreshTokenWithExpiry(claims: RefreshTokenPayload, expiresAt: number): Promise<string> {
        return testApp
            .get<ITokenPort<typeof REFRESH_TOKEN_TYPE>>(TOKEN_AUTH_REFRESH_TOKEN_PORT)
            .sign<RefreshTokenPayload>(REFRESH_TOKEN_TYPE, { ...claims, exp: expiresAt });
    }

    /**
     * Lists real pg-boss jobs for an account, including their settlement state.
     *
     * @param queueName Queue handling the effect.
     * @param id Target account.
     * @returns Matching jobs.
     */
    function readJobs(queueName: string, id: string): Promise<readonly JobWithMetadata<Job>[]> {
        return testApp.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT).findJobs<Job>(queueName, { data: { aggregateId: id } });
    }

    describe('Credential login', () => {
        it.each(Object.values(PrincipalType))(
            'logs in an active %s with the maximum password length and trimmed email',
            async (type) => {
                const maxPassword = 'Auth7!'.padEnd(PASSWORD_MAX_LENGTH, 'x'),
                    account = await seedAccount(type, maxPassword),
                    { accessToken, refreshToken } = await expectIssuedTokens(
                        postLogin(type, ` ${account.email} `, randomUUID(), maxPassword),
                        type === PrincipalType.USER,
                    );

                await http.get(`/api/v1/${type}/me`).auth(accessToken, { type: 'bearer' }).expect(200);

                expect(await readRefreshClaims(refreshToken)).toMatchObject({
                    sub: account.id,
                    principalType: type,
                    sessionVersion: 0,
                });
                expect(await readAuditRecordsByAction(database, AuthAuditAction.LOGIN_SUCCESS)).toMatchObject([
                    { targetId: account.id, actorId: null, route: `${path}/${type}/login`, method: 'POST' },
                ]);
            },
        );

        it('returns activation required only after password proof and opens no user session', async () => {
            const account = await seedAccount(PrincipalType.USER);

            await database
                .update(user)
                .set({
                    activationId: uuidv7(),
                    activationExpiresAt: new Date(Date.now() + 60_000),
                    activationRevocationVersion: 0,
                })
                .where(eq(user.id, account.id));

            await expectHttpErrorResponse(
                postLogin(PrincipalType.USER, account.email, randomUUID(), 'Wrong-password!123'),
                401,
            );

            const response = await postLogin(PrincipalType.USER, account.email)
                .expect(200)
                .expect('Cache-Control', 'no-store')
                .expect('Content-Type', /application\/json/u);

            expect(expectDataDto(response.body, ResponseUserLoginActivationRequiredDto)).toStrictEqual({
                session: SessionOutcome.ACTIVATION_REQUIRED,
            });
            expect(await readAuditRecordsByAction(database, AuthAuditAction.LOGIN_FAILED)).toMatchObject([
                { targetId: account.id, reason: 'INVALID_PASSWORD' },
                { targetId: account.id, reason: 'PENDING_ACCOUNT' },
            ]);
            expect(await readAuditRecordsByAction(database, AuthAuditAction.LOGIN_SUCCESS)).toStrictEqual([]);
            expect(
                await testApp.get<ISessionPort>(TOKEN_SESSION_PORT).getVersion(account.id, PrincipalType.USER),
            ).toBeNull();
        });

        it.each(Object.values(PrincipalType))(
            'keeps %s credential refusals uniform and persists their reasons',
            async (type) => {
                const account = await seedAccount(type),
                    { error: wrongPassword } = await expectHttpErrorResponse(
                        postLogin(type, account.email, randomUUID(), 'Wrong-password!123'),
                        401,
                    ),
                    table = type === PrincipalType.ADMIN ? admin : user;

                await database.update(table).set({ isBanned: true }).where(eq(table.id, account.id));

                expect((await expectHttpErrorResponse(postLogin(type, account.email), 401)).error).toEqual(
                    wrongPassword,
                );

                await database.update(table).set({ deletedAt: new Date() }).where(eq(table.id, account.id));

                expect((await expectHttpErrorResponse(postLogin(type, account.email), 401)).error).toEqual(
                    wrongPassword,
                );
                expect(await readAuditRecordsByAction(database, AuthAuditAction.LOGIN_FAILED)).toMatchObject([
                    { reason: 'INVALID_PASSWORD', targetId: account.id },
                    { reason: 'INACTIVE_ACCOUNT', targetId: account.id },
                    { reason: 'ACCOUNT_NOT_FOUND', targetId: null },
                ]);
                expect(await testApp.get<ISessionPort>(TOKEN_SESSION_PORT).getVersion(account.id, type)).toBeNull();
            },
        );

        it('isolates user and admin credential lookup and refuses invited passwordless admins', async () => {
            const account = await seedAccount(PrincipalType.USER);

            await expectHttpErrorResponse(postLogin(PrincipalType.ADMIN, account.email), 401);

            const invitedId = uuidv7();

            await database.insert(admin).values({
                id: invitedId,
                name: 'Invited Admin',
                email: account.email,
                inviteId: uuidv7(),
                inviteExpiresAt: new Date(Date.now() + 60_000),
                inviteRevocationVersion: 0,
            });

            await expectHttpErrorResponse(postLogin(PrincipalType.ADMIN, account.email), 401);

            expect(await readAuditRecordsByAction(database, AuthAuditAction.LOGIN_FAILED)).toMatchObject([
                { reason: 'ACCOUNT_NOT_FOUND', targetId: null },
                { reason: 'PENDING_ACCOUNT', targetId: invitedId },
            ]);
            expect(
                await testApp.get<ISessionPort>(TOKEN_SESSION_PORT).getVersion(invitedId, PrincipalType.ADMIN),
            ).toBeNull();
        });

        it.each(Object.values(PrincipalType))(
            'replays one %s session across concurrent equivalent requests and rejects a changed key claim',
            async (type) => {
                const account = await seedAccount(type),
                    idempotencyKey = randomUUID(),
                    isUserLogin = type === PrincipalType.USER,
                    [first, replay] = await Promise.all([
                        expectIssuedTokens(postLogin(type, account.email, idempotencyKey), isUserLogin),
                        expectIssuedTokens(postLogin(type, ` ${account.email} `, idempotencyKey), isUserLogin),
                    ]);

                expect(replay.refreshToken).toBe(first.refreshToken);

                await expectHttpErrorResponse(
                    postLogin(type, account.email, idempotencyKey, 'Different-password!123'),
                    409,
                );

                expect(await readAuditRecordsByAction(database, AuthAuditAction.LOGIN_SUCCESS)).toMatchObject([
                    { targetId: account.id },
                ]);
            },
        );

        /*
         * Issue #16 tracks durable login audit recovery when Redis has already opened the session.
         * Verify the audit record after a same-key retry once that recovery is implemented.
         */
        it('returns 503 on an audit outage and allows login to retry with the same key', async () => {
            const account = await seedAccount(PrincipalType.USER),
                key = randomUUID();

            vi.spyOn(testApp.get<IAuditPort>(TOKEN_AUDIT_PORT), 'record').mockRejectedValueOnce(
                new DependencyUnavailableException(),
            );

            await expectHttpErrorResponse(postLogin(PrincipalType.USER, account.email, key), 503);

            expect(await readAuditRecordsByAction(database, AuthAuditAction.LOGIN_SUCCESS)).toStrictEqual([]);

            await expectIssuedTokens(postLogin(PrincipalType.USER, account.email, key), true);
        });
    });

    describe('Request validation and rate limits', () => {
        it.each([
            ['missing', undefined],
            ['malformed', 'invalid'],
            ['UUID v7', '018f43c3-6bb3-7d72-911e-848821a837c3'],
        ] as const)('rejects a %s idempotency key on each protected mutation', async (_, key) => {
            const account = await seedAccount(PrincipalType.USER),
                pair = await expectIssuedTokens(postLogin(PrincipalType.USER, account.email), true);

            for (const operation of [
                http.post(`${path}/user/login`).send({ email: account.email, password }),
                http.post(`${path}/admin/login`).send({ email: account.email, password }),
                http.post(`${path}/refresh`).send({ refreshToken: pair.refreshToken }),
                http.post(`${path}/logout-all`).auth(pair.accessToken, { type: 'bearer' }),
            ]) {
                await expectHttpErrorResponse(
                    key === undefined ? operation : operation.set('Idempotency-Key', key),
                    400,
                );
            }

            expect(await readAuditRecordsByAction(database, AuthAuditAction.LOGIN_SUCCESS)).toHaveLength(1);
            expect(await readAuditRecordsByAction(database, AuthAuditAction.LOGOUT_ALL)).toStrictEqual([]);
            expect(await readJobs(UserSessionRevocationJobQueue.LOGOUT_ALL, account.id)).toStrictEqual([]);

            await expectIssuedTokens(postRefresh(pair.refreshToken));
        });

        it.each(Object.values(PrincipalType))(
            'rejects invalid %s login request bodies before authenticating',
            async (type) => {
                for (const body of [
                    {},
                    { email: 'invalid', password },
                    { email: 'missing-password@example.test' },
                    { email: 'null-password@example.test', password: null },
                    { email: 'short-password@example.test', password: 'Aa1'.padEnd(7, 'x') },
                    { email: 'weak-password@example.test', password: 'a1'.padEnd(8, 'x') },
                    { email: 'long-password@example.test', password: 'Aa1'.padEnd(PASSWORD_MAX_LENGTH + 1, 'x') },
                    { email: 'unknown-field@example.test', password, unexpected: true },
                ]) {
                    await expectHttpErrorResponse(
                        http.post(`${path}/${type}/login`).set('Idempotency-Key', randomUUID()).send(body),
                        400,
                    );
                }

                expect(await readAuditRecordsByAction(database, AuthAuditAction.LOGIN_FAILED)).toStrictEqual([]);
            },
        );

        it.each(['/refresh', '/logout'])('rejects malformed or oversized credential payloads on %s', async (suffix) => {
            const credentialPath = path + suffix;

            for (const body of [
                {},
                { refreshToken: null },
                { refreshToken: 123 },
                { refreshToken: '' },
                { refreshToken: 'not-a-jwt' },
                { refreshToken: invalidJwt.padEnd(TOKEN_MAX_LENGTH + 1, 'x') },
                { refreshToken: invalidJwt, unexpected: true },
            ]) {
                await expectHttpErrorResponse(
                    http.post(credentialPath).set('Idempotency-Key', randomUUID()).send(body),
                    400,
                );
            }
        });

        it.each([
            [PrincipalType.ADMIN, RateLimitPolicy.ADMIN_LOGIN],
            [PrincipalType.USER, RateLimitPolicy.USER_LOGIN],
        ] as const)('shares the login budget for whitespace variants of one %s address', async (type, policy) => {
            const account = await seedAccount(type),
                targetBudget = RATE_LIMIT_POLICIES[policy][2];

            assert(targetBudget);

            for (let index = 0; index < targetBudget.limit; index++) {
                await expectHttpErrorResponse(postLogin(type, account.email, randomUUID(), 'Wrong-password!123'), 401);
            }

            await expectRateLimitedResponse(postLogin(type, ` ${account.email} `), targetBudget.blockDurationSeconds);

            expect(await readAuditRecordsByAction(database, AuthAuditAction.LOGIN_SUCCESS)).toStrictEqual([]);
            expect(await readAuditRecordsByAction(database, AuthAuditAction.LOGIN_FAILED)).toHaveLength(
                targetBudget.limit,
            );
        });

        it.each([
            ['/user/login', RateLimitPolicy.USER_LOGIN],
            ['/admin/login', RateLimitPolicy.ADMIN_LOGIN],
            ['/refresh', RateLimitPolicy.REFRESH_TOKEN],
            ['/logout', RateLimitPolicy.DEFAULT],
            ['/logout-all', RateLimitPolicy.DEFAULT],
        ] as const)('enforces the real Redis IP budget on %s', async (suffix, policy) => {
            const [budget] = RATE_LIMIT_POLICIES[policy],
                counter = testApp.get<IRateLimitCounterPort>(TOKEN_RATE_LIMIT_COUNTER_PORT),
                attempt = { ...budget, key: `${budget.budget}:127.0.0.1` } as const;

            for (let index = 0; index <= budget.limit * 2; index++) {
                if (!(await counter.consume(attempt)).allowed) {
                    break;
                }
            }

            await expectRateLimitedResponse(http.post(path + suffix), budget.blockDurationSeconds);

            expect(await readAuditRecordsByAction(database, AuthAuditAction.LOGIN_FAILED)).toStrictEqual([]);
        });
    });

    describe('Refresh', () => {
        it.each(Object.values(PrincipalType))(
            'rotates one %s credential and replays the winner without treating grace as theft',
            async (type) => {
                const account = await seedAccount(type),
                    original = await expectIssuedTokens(postLogin(type, account.email), type === PrincipalType.USER),
                    idempotencyKey = randomUUID(),
                    [winner, replay] = await Promise.all([
                        expectIssuedTokens(postRefresh(original.refreshToken, idempotencyKey)),
                        expectIssuedTokens(postRefresh(original.refreshToken, idempotencyKey)),
                    ]);

                expect(replay.refreshToken).toBe(winner.refreshToken);

                const originalClaims = await readRefreshClaims(original.refreshToken),
                    winningClaims = await readRefreshClaims(winner.refreshToken);

                expect(winningClaims.sid).toBe(originalClaims.sid);
                expect(winningClaims.jti).not.toBe(originalClaims.jti);

                await expectHttpErrorResponse(postRefresh(winner.refreshToken, idempotencyKey), 409);
                await expectHttpErrorResponse(postRefresh(original.refreshToken), 409);

                await http.get(`/api/v1/${type}/me`).auth(winner.accessToken, { type: 'bearer' }).expect(200);

                expect(
                    await readAuditRecordsByAction(database, AuthAuditAction.REFRESH_CONCURRENT_REPLAY),
                ).toMatchObject([{ targetId: account.id }]);
                expect(await readAuditRecordsByAction(database, AuthAuditAction.REFRESH_REUSE_DETECTED)).toStrictEqual(
                    [],
                );
            },
        );

        it.each(Object.values(PrincipalType))(
            'uses the persisted %s revocation floor even while Redis still admits the access token',
            async (type) => {
                const account = await seedAccount(type),
                    pair = await expectIssuedTokens(postLogin(type, account.email), type === PrincipalType.USER),
                    table = type === PrincipalType.ADMIN ? admin : user;

                await database
                    .update(table)
                    .set({ sessionVersion: 1, revocationVersion: 1 })
                    .where(eq(table.id, account.id));

                await http.get(`/api/v1/${type}/me`).auth(pair.accessToken, { type: 'bearer' }).expect(200);

                await expectHttpErrorResponse(postRefresh(pair.refreshToken), 401);

                expect(await readAuditRecordsByAction(database, AuthAuditAction.REFRESH_REUSE_DETECTED)).toStrictEqual(
                    [],
                );
            },
        );

        it.each([
            [PrincipalType.ADMIN, 'banned'],
            [PrincipalType.ADMIN, 'deleted'],
            [PrincipalType.USER, 'banned'],
            [PrincipalType.USER, 'deleted'],
            [PrincipalType.USER, 'pending activation'],
        ] as const)('rejects refresh for a %s account now marked %s', async (type, state) => {
            const account = await seedAccount(type),
                pair = await expectIssuedTokens(postLogin(type, account.email), type === PrincipalType.USER);

            if (state === 'pending activation') {
                await database
                    .update(user)
                    .set({
                        activationId: uuidv7(),
                        activationExpiresAt: new Date(Date.now() + 60_000),
                        activationRevocationVersion: 0,
                    })
                    .where(eq(user.id, account.id));
            } else {
                const table = type === PrincipalType.ADMIN ? admin : user;
                await database
                    .update(table)
                    .set(state === 'banned' ? { isBanned: true } : { deletedAt: new Date() })
                    .where(eq(table.id, account.id));
            }

            await expectHttpErrorResponse(postRefresh(pair.refreshToken), 401);

            expect(await readAuditRecordsByAction(database, AuthAuditAction.REFRESH_REUSE_DETECTED)).toStrictEqual([]);
        });

        it('replays a committed rotation after its input JWT expires but refuses a new operation', async () => {
            const account = await seedAccount(PrincipalType.USER),
                { refreshToken } = await expectIssuedTokens(postLogin(PrincipalType.USER, account.email), true),
                claims = await readRefreshClaims(refreshToken),
                expiresAt = Math.floor(Date.now() / 1000) + 2,
                shortLivedToken = await signRefreshTokenWithExpiry(claims, expiresAt),
                idempotencyKey = randomUUID(),
                { refreshToken: rotatedToken } = await expectIssuedTokens(postRefresh(shortLivedToken, idempotencyKey));

            await expect.poll(() => Math.floor(Date.now() / 1000), { timeout: 3000 }).toBeGreaterThanOrEqual(expiresAt);

            expect((await expectIssuedTokens(postRefresh(shortLivedToken, idempotencyKey))).refreshToken).toBe(
                rotatedToken,
            );

            await expectHttpErrorResponse(postRefresh(shortLivedToken), 401);

            expect(await readAuditRecordsByAction(database, AuthAuditAction.REFRESH_REUSE_DETECTED)).toStrictEqual([]);
        });

        it('refreshes an old access version with the current permissions after a permission-only change', async () => {
            const account = await seedAccount(PrincipalType.ADMIN),
                original = await expectIssuedTokens(postLogin(PrincipalType.ADMIN, account.email)),
                protectedPath = '/api/v1/audit-trail';

            await expectHttpErrorResponse(http.get(protectedPath).auth(original.accessToken, { type: 'bearer' }), 403);

            await database
                .update(admin)
                .set({ sessionVersion: 1, permissions: [Permission.AUDIT_TRAIL_RECORD_READ] })
                .where(eq(admin.id, account.id));
            await testApp.get<ISessionPort>(TOKEN_SESSION_PORT).setVersion(account.id, PrincipalType.ADMIN, 1);

            await expectHttpErrorResponse(http.get(protectedPath).auth(original.accessToken, { type: 'bearer' }), 401);

            const renewed = await expectIssuedTokens(postRefresh(original.refreshToken));

            await http.get(protectedPath).auth(renewed.accessToken, { type: 'bearer' }).expect(200);

            expect((await readRefreshClaims(renewed.refreshToken)).sessionVersion).toBe(1);
        });

        it('rejects JWTs with an untrusted signature, wrong credential family, or expired refresh proof', async () => {
            const account = await seedAccount(PrincipalType.USER),
                { accessToken, refreshToken } = await expectIssuedTokens(
                    postLogin(PrincipalType.USER, account.email),
                    true,
                );

            await expectHttpErrorResponse(postRefresh(invalidJwt), 401);
            await expectHttpErrorResponse(postRefresh(accessToken), 401);
            await expectHttpErrorResponse(
                postRefresh(
                    await signRefreshTokenWithExpiry(
                        await readRefreshClaims(refreshToken),
                        Math.floor(Date.now() / 1000) - 1,
                    ),
                ),
                401,
            );

            await expectIssuedTokens(postRefresh(refreshToken));

            expect(await readAuditRecordsByAction(database, AuthAuditAction.REFRESH_REUSE_DETECTED)).toStrictEqual([]);
        });

        it.each([
            {
                type: PrincipalType.ADMIN,
                sourceQueue: AdminSessionRevocationJobQueue.REFRESH_REUSE,
                reconcileQueue: AdminJobQueue.SESSION_RECONCILE,
                noticeQueue: AdminJobQueue.REFRESH_REUSE_NOTICE,
                action: AdminAuditAction.ADMIN_SESSIONS_REVOKED,
                redisPrefix: 'a',
            },
            {
                type: PrincipalType.USER,
                sourceQueue: UserSessionRevocationJobQueue.REFRESH_REUSE,
                reconcileQueue: UserJobQueue.SESSION_RECONCILE,
                noticeQueue: UserJobQueue.REFRESH_REUSE_NOTICE,
                action: UserAuditAction.USER_SESSIONS_REVOKED,
                redisPrefix: 'u',
            },
        ] as const)(
            'durably revokes every $type session and requests a security email on reuse outside grace',
            async ({ type, sourceQueue, reconcileQueue, noticeQueue, action, redisPrefix }) => {
                const sendEmail = vi
                        .spyOn(testApp.get<IEmailerPort>(TOKEN_EMAILER_PORT), 'sendEmail')
                        .mockResolvedValue(undefined),
                    account = await seedAccount(type),
                    isUserLogin = type === PrincipalType.USER,
                    original = await expectIssuedTokens(postLogin(type, account.email), isUserLogin),
                    otherSession = await expectIssuedTokens(postLogin(type, account.email), isUserLogin),
                    rotationKey = randomUUID(),
                    rotated = await expectIssuedTokens(postRefresh(original.refreshToken, rotationKey)),
                    { sid, jti } = await readRefreshClaims(original.refreshToken),
                    redis = testApp.get<Redis>(TOKEN_SESSION_CONNECTION),
                    graceKey = `${redisPrefix}:${account.id}:r:${sid}:${jti}`;

                expect(await redis.pttl(graceKey)).toBeGreaterThan(0);
                expect(await redis.pexpire(graceKey, 100)).toBe(1);
                await expect.poll(() => redis.exists(graceKey)).toBe(0);
                expect((await expectIssuedTokens(postRefresh(original.refreshToken, rotationKey))).refreshToken).toBe(
                    rotated.refreshToken,
                );
                expect(await readAuditRecordsByAction(database, AuthAuditAction.REFRESH_REUSE_DETECTED)).toStrictEqual(
                    [],
                );

                await expectHttpErrorResponse(postRefresh(original.refreshToken), 401);

                const [requestAudit] = await readAuditRecordsByAction(database, AuthAuditAction.REFRESH_REUSE_DETECTED);
                assert(requestAudit);

                expect(requestAudit).toMatchObject({ targetId: account.id, route: `${path}/refresh` });

                await expect
                    .poll(() => readJobs(sourceQueue, account.id), { timeout: jobTimeout })
                    .toMatchObject([{ state: 'completed', data: { deliveryId: requestAudit.detail?.['deliveryId'] } }]);
                await expect
                    .poll(() => readJobs(reconcileQueue, account.id), { timeout: jobTimeout })
                    .toMatchObject([{ state: 'completed' }]);
                await expect
                    .poll(() => readJobs(noticeQueue, account.id), { timeout: jobTimeout })
                    .toMatchObject([{ state: 'completed' }]);
                expect(await readAuditRecordsByAction(database, action)).toMatchObject([
                    {
                        targetId: account.id,
                        detail: {
                            ...requestAudit.detail,
                            reason: SessionRevocationReason.REFRESH_REUSE,
                            sessionVersion: '1',
                        },
                    },
                ]);
                expect(sendEmail).toHaveBeenCalledTimes(1);
                expect(sendEmail).toHaveBeenCalledWith(
                    expect.objectContaining({ to: account.email }),
                    expect.objectContaining({ queueName: noticeQueue }),
                );

                await expectHttpErrorResponse(
                    http.get(`/api/v1/${type}/me`).auth(otherSession.accessToken, { type: 'bearer' }),
                    401,
                );
                await expectHttpErrorResponse(postRefresh(otherSession.refreshToken), 401);
            },
            30_000,
        );
    });

    describe('Single-session logout', () => {
        /**
         * Path for closing the session named by a refresh credential.
         */
        const logoutPath = `${path}/logout`;

        it.each(Object.values(PrincipalType))(
            'closes only the named %s session with the old credential after rotation and remains retry-safe',
            async (type) => {
                const account = await seedAccount(type),
                    isUserLogin = type === PrincipalType.USER,
                    { refreshToken: originalRefreshToken } = await expectIssuedTokens(
                        postLogin(type, account.email),
                        isUserLogin,
                    ),
                    otherSession = await expectIssuedTokens(postLogin(type, account.email), isUserLogin),
                    rotated = await expectIssuedTokens(postRefresh(originalRefreshToken)),
                    body = { refreshToken: originalRefreshToken } as const,
                    response = await http
                        .post(logoutPath)
                        .send(body)
                        .expect(204, '')
                        .expect('Cache-Control', 'no-store');

                expectOperationResponseSchema('post', logoutPath, response);

                await http.post(logoutPath).send(body).expect(204, '').expect('Cache-Control', 'no-store');

                await expectHttpErrorResponse(
                    http.get(`/api/v1/${type}/me`).auth(rotated.accessToken, { type: 'bearer' }),
                    401,
                );
                await expectHttpErrorResponse(postRefresh(rotated.refreshToken), 401);

                await http.get(`/api/v1/${type}/me`).auth(otherSession.accessToken, { type: 'bearer' }).expect(200);

                await expectIssuedTokens(postRefresh(otherSession.refreshToken));

                expect(await readAuditRecordsByAction(database, AuthAuditAction.LOGOUT_ALL)).toStrictEqual([]);
            },
        );

        it('does not recreate a closed session when a retained login or refresh is replayed', async () => {
            const { email } = await seedAccount(PrincipalType.USER),
                loginKey = randomUUID(),
                { refreshToken: originalRefreshToken } = await expectIssuedTokens(
                    postLogin(PrincipalType.USER, email, loginKey),
                    true,
                ),
                refreshKey = randomUUID(),
                { refreshToken: rotatedRefreshToken } = await expectIssuedTokens(
                    postRefresh(originalRefreshToken, refreshKey),
                );

            await http.post(logoutPath).send({ refreshToken: rotatedRefreshToken }).expect(204, '');

            await expectHttpErrorResponse(postLogin(PrincipalType.USER, email, loginKey), 401);
            await expectHttpErrorResponse(postRefresh(originalRefreshToken, refreshKey), 401);

            expect(await readAuditRecordsByAction(database, AuthAuditAction.LOGIN_SUCCESS)).toHaveLength(1);
            expect(await readAuditRecordsByAction(database, AuthAuditAction.REFRESH_REUSE_DETECTED)).toStrictEqual([]);
        });

        it('treats unverifiable credentials as a no-op and accepts a signed expired credential for a live session', async () => {
            const account = await seedAccount(PrincipalType.USER),
                { accessToken, refreshToken } = await expectIssuedTokens(
                    postLogin(PrincipalType.USER, account.email),
                    true,
                );

            for (const token of [invalidJwt, accessToken]) {
                await http
                    .post(logoutPath)
                    .send({ refreshToken: token })
                    .expect(204, '')
                    .expect('Cache-Control', 'no-store');
            }

            const profilePath = '/api/v1/user/me';

            await http.get(profilePath).auth(accessToken, { type: 'bearer' }).expect(200);
            await http
                .post(logoutPath)
                .send({
                    refreshToken: await signRefreshTokenWithExpiry(
                        await readRefreshClaims(refreshToken),
                        Math.floor(Date.now() / 1000) - 1,
                    ),
                })
                .expect(204, '')
                .expect('Cache-Control', 'no-store');

            await expectHttpErrorResponse(http.get(profilePath).auth(accessToken, { type: 'bearer' }), 401);
        });
    });

    describe('Account-wide logout', () => {
        /**
         * Path for revoking all sessions of the authenticated principal.
         */
        const logoutAllPath = `${path}/logout-all`;

        it('requires an authenticated principal and refuses refresh credentials as bearer tokens', async () => {
            await expectHttpErrorResponse(http.post(logoutAllPath).set('Idempotency-Key', randomUUID()), 401);

            const account = await seedAccount(PrincipalType.USER),
                { refreshToken } = await expectIssuedTokens(postLogin(PrincipalType.USER, account.email), true);

            await expectHttpErrorResponse(
                http.post(logoutAllPath).set('Idempotency-Key', randomUUID()).auth(refreshToken, { type: 'bearer' }),
                401,
            );

            expect(await readJobs(UserSessionRevocationJobQueue.LOGOUT_ALL, account.id)).toStrictEqual([]);
            expect(await readAuditRecordsByAction(database, AuthAuditAction.LOGOUT_ALL)).toStrictEqual([]);
        });

        it('rejects a retained logout-all key when another principal submits it', async () => {
            const account = await seedAccount(PrincipalType.USER),
                { accessToken } = await expectIssuedTokens(postLogin(PrincipalType.USER, account.email), true),
                idempotencyKey = randomUUID();

            await http
                .post(logoutAllPath)
                .set('Idempotency-Key', idempotencyKey)
                .auth(accessToken, { type: 'bearer' })
                .expect(204, '');

            const otherAccount = await seedAccount(PrincipalType.USER),
                { accessToken: otherAccessToken } = await expectIssuedTokens(
                    postLogin(PrincipalType.USER, otherAccount.email),
                    true,
                );

            await expectHttpErrorResponse(
                http
                    .post(logoutAllPath)
                    .set('Idempotency-Key', idempotencyKey)
                    .auth(otherAccessToken, { type: 'bearer' }),
                409,
            );

            expect(await readJobs(UserSessionRevocationJobQueue.LOGOUT_ALL, otherAccount.id)).toStrictEqual([]);
            expect(await readAudit(database, otherAccount.id, AuthAuditAction.LOGOUT_ALL)).toStrictEqual([]);

            await http.get('/api/v1/user/me').auth(otherAccessToken, { type: 'bearer' }).expect(200);
        });

        it.each([
            {
                type: PrincipalType.ADMIN,
                table: admin,
                sourceQueue: AdminSessionRevocationJobQueue.LOGOUT_ALL,
                reconcileQueue: AdminJobQueue.SESSION_RECONCILE,
                action: AdminAuditAction.ADMIN_SESSIONS_REVOKED,
            },
            {
                type: PrincipalType.USER,
                table: user,
                sourceQueue: UserSessionRevocationJobQueue.LOGOUT_ALL,
                reconcileQueue: UserJobQueue.SESSION_RECONCILE,
                action: UserAuditAction.USER_SESSIONS_REVOKED,
            },
        ] as const)(
            'rolls back a failed audit then accepts one $type revocation and retires both tokens',
            async ({ type, table, sourceQueue, reconcileQueue, action }) => {
                const account = await seedAccount(type),
                    isUserLogin = type === PrincipalType.USER,
                    firstSession = await expectIssuedTokens(postLogin(type, account.email), isUserLogin),
                    otherSession = await expectIssuedTokens(postLogin(type, account.email), isUserLogin);

                vi.spyOn(testApp.get<IAuditPort>(TOKEN_AUDIT_PORT), 'record').mockRejectedValueOnce(
                    new DependencyUnavailableException(),
                );

                const idempotencyKey = randomUUID();

                await expectHttpErrorResponse(
                    http
                        .post(logoutAllPath)
                        .set('Idempotency-Key', idempotencyKey)
                        .auth(firstSession.accessToken, { type: 'bearer' }),
                    503,
                );

                expect(await readJobs(sourceQueue, account.id)).toStrictEqual([]);
                expect(await readAudit(database, account.id, AuthAuditAction.LOGOUT_ALL)).toStrictEqual([]);

                const response = await http
                    .post(logoutAllPath)
                    .set('Idempotency-Key', idempotencyKey)
                    .auth(firstSession.accessToken, { type: 'bearer' })
                    .expect(204, '')
                    .expect('Cache-Control', 'no-store');

                expectOperationResponseSchema('post', logoutAllPath, response);

                const [requestAudit] = await readAudit(database, account.id, AuthAuditAction.LOGOUT_ALL);
                assert(requestAudit);

                expect(requestAudit).toMatchObject({ actorType: type, route: logoutAllPath, targetId: null });

                await expect
                    .poll(() => readJobs(sourceQueue, account.id), { timeout: jobTimeout })
                    .toMatchObject([{ state: 'completed', data: { deliveryId: requestAudit.detail?.['deliveryId'] } }]);
                await expect
                    .poll(() => readJobs(reconcileQueue, account.id), { timeout: jobTimeout })
                    .toMatchObject([{ state: 'completed' }]);
                expect(await readAudit(database, account.id, AuthAuditAction.LOGOUT_ALL)).toHaveLength(1);
                expect(await readAuditRecordsByAction(database, action)).toMatchObject([
                    {
                        targetId: account.id,
                        detail: {
                            ...requestAudit.detail,
                            reason: SessionRevocationReason.LOGOUT_ALL,
                            sessionVersion: '1',
                        },
                    },
                ]);
                expect(
                    await database
                        .select({ sessionVersion: table.sessionVersion, revocationVersion: table.revocationVersion })
                        .from(table)
                        .where(eq(table.id, account.id)),
                ).toStrictEqual([{ sessionVersion: 1, revocationVersion: 1 }]);

                const profilePath = `/api/v1/${type}/me`;

                for (const { accessToken, refreshToken } of [firstSession, otherSession]) {
                    await expectHttpErrorResponse(http.get(profilePath).auth(accessToken, { type: 'bearer' }), 401);
                    await expectHttpErrorResponse(postRefresh(refreshToken), 401);
                }

                const { accessToken } = await expectIssuedTokens(postLogin(type, account.email), isUserLogin);

                await http
                    .post(logoutAllPath)
                    .set('Idempotency-Key', idempotencyKey)
                    .auth(accessToken, { type: 'bearer' })
                    .expect(204, '')
                    .expect('Cache-Control', 'no-store');
                await http.get(profilePath).auth(accessToken, { type: 'bearer' }).expect(200);

                expect(await readJobs(sourceQueue, account.id)).toHaveLength(1);
                expect(await readAudit(database, account.id, AuthAuditAction.LOGOUT_ALL)).toHaveLength(1);
            },
            20_000,
        );
    });
});
