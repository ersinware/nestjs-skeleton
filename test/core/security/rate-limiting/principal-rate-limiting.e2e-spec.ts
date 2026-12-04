/**
 * @file principal-rate-limiting.e2e-spec.ts
 * @description Verified-principal budgets through real authentication, sessions and Redis counters.
 */

import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { randomUUID } from 'node:crypto';
import { CommandPipeline } from 'src/core/cqrs';
import { TOKEN_DATABASE_CLIENT } from 'src/core/database';
import { ResponseSingleUploadInitiateDto } from 'src/core/http';
import {
    TOKEN_RATE_LIMIT_COUNTER_PORT,
    type IRateLimitCounterPort,
} from 'src/core/security/rate-limiting/port/rate-limit-counter.port';
import { RATE_LIMIT_POLICIES, RateLimitPolicy } from 'src/core/security/rate-limiting/rate-limit-policy';
import { RateLimitTrackerSource } from 'src/core/security/rate-limiting/rate-limit-tracker-source';
import { TOKEN_SESSION_PORT, type ISessionPort } from 'src/core/security/session';
import { user } from 'src/module/user/infrastructure/user.schema';
import { AVATAR_MAX_SIZE_BYTES } from 'src/shared/domain/avatar';
import { Permission, PrincipalType } from 'src/shared/domain/principal';
import request from 'supertest';
import { expectDataDto } from 'test/shared/dto-assertion.util';
import { expectHttpErrorResponse, expectRateLimitedResponse } from 'test/shared/http-assertion.util';
import { openSession, openUserSession } from 'test/shared/session-token.fixture';
import { TestApp } from 'test/shared/test-app';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

describe('Principal policies with production guards and Redis', () => {
    const /**
         * Runs the production HTTP pipeline with fresh shared state for each test.
         */
        testApp = TestApp.registerForSuite(),
        /**
         * Endpoints grouped by the principal budget they share.
         */
        policyGroups = [
            {
                policy: RateLimitPolicy.CREDENTIAL_CHANGE,
                endpoints: [
                    { method: 'PATCH', url: '/api/v1/user/me/password', kind: PrincipalType.USER },
                    { method: 'POST', url: '/api/v1/user/me/email/initiate', kind: PrincipalType.USER },
                    { method: 'PATCH', url: '/api/v1/admin/me/password', kind: PrincipalType.ADMIN },
                    { method: 'POST', url: '/api/v1/admin/me/email/initiate', kind: PrincipalType.ADMIN },
                ],
            },
            {
                policy: RateLimitPolicy.ADMIN_INVITATION,
                endpoints: [{ method: 'POST', url: '/api/v1/admin/invite', kind: PrincipalType.ADMIN }],
            },
            {
                policy: RateLimitPolicy.AVATAR_UPLOAD_INITIATE,
                endpoints: [
                    { method: 'POST', url: '/api/v1/user/me/avatar/initiate', kind: PrincipalType.USER },
                    { method: 'POST', url: '/api/v1/admin/me/avatar/initiate', kind: PrincipalType.ADMIN },
                ],
            },
        ] as const;

    let /**
         * HTTP client for the current application.
         */
        http: ReturnType<typeof request>,
        /**
         * Production counter used to seed and observe quota consumption.
         */
        counter: IRateLimitCounterPort;

    /**
     * Opens a live session and signs credentials for the production authentication guard.
     *
     * @param kind Context that owns the caller.
     * @param id Existing identity when testing multiple sessions for one caller.
     * @param permissions Permissions encoded in the access token.
     * @returns Caller and session identifiers with their signed access token.
     * @throws {AssertionError} If the fixture session could not be opened.
     */
    async function openCallerSession(
        kind = PrincipalType.ADMIN,
        id = uuidv7(),
        permissions: readonly Permission[] = kind === PrincipalType.ADMIN ? [Permission.ADMIN_ACCOUNT_INVITE] : [],
    ): Promise<{
        readonly id: string;
        readonly type: PrincipalType;
        readonly sid: string;
        readonly token: string;
    }> {
        const session = await openSession(testApp, id, kind, permissions);

        return { id: session.id, type: session.principalType, sid: session.sid, token: session.token };
    }

    beforeAll(() => vi.stubEnv('TRUST_PROXY', '127.0.0.1'));
    afterAll(() => vi.unstubAllEnvs());

    beforeEach(async () => {
        http = request(await testApp.getUrl());
        counter = testApp.get(TOKEN_RATE_LIMIT_COUNTER_PORT);
    });

    it.each(
        policyGroups.flatMap((group) => group.endpoints.map((endpoint) => ({ ...endpoint, policy: group.policy }))),
    )('maps $method $url to exactly the selected post-auth counters', async ({ method, url, kind, policy }) => {
        const account = await openCallerSession(kind),
            consume = vi.spyOn(counter, 'consume'),
            execute = vi.spyOn(testApp.get(CommandPipeline), 'execute');

        await expectHttpErrorResponse(
            http[method === 'PATCH' ? 'patch' : 'post'](url).auth(account.token, { type: 'bearer' }).send({}),
            400,
        );
        expect(consume.mock.calls.map(([attempt]) => attempt.key)).toEqual(
            RATE_LIMIT_POLICIES[policy].map(
                (limiter) =>
                    `${limiter.budget}:${limiter.source === RateLimitTrackerSource.IP ? '127.0.0.1' : account.id}`,
            ),
        );
        expect(execute).not.toHaveBeenCalled();
    });

    it.each(
        policyGroups.flatMap((group) =>
            RATE_LIMIT_POLICIES[group.policy]
                .filter((limiter) => limiter.source === RateLimitTrackerSource.PRINCIPAL)
                .map((limiter, index) => ({
                    ...group,
                    limiter,
                    index,
                })),
        ),
    )(
        'enforces $policy $limiter.budget independently before any workflow',
        async ({ policy, endpoints, limiter, index }) => {
            const callerId = uuidv7(),
                attempt = { ...limiter, key: `${limiter.budget}:${callerId}` } as const;

            for (let hit = 0; hit < limiter.limit; hit++) {
                expect((await counter.consume(attempt)).allowed).toBe(true);
            }

            const { method, url, kind } = endpoints[0],
                { token } = await openCallerSession(kind, callerId),
                consume = vi.spyOn(counter, 'consume'),
                execute = vi.spyOn(testApp.get(CommandPipeline), 'execute');

            await expectRateLimitedResponse(
                http[method === 'PATCH' ? 'patch' : 'post'](url).auth(token, { type: 'bearer' }).send({}),
            );
            expect(consume.mock.calls.map(([attempt]) => attempt.key.split(':')[0])).toEqual(
                RATE_LIMIT_POLICIES[policy].slice(0, index + 3).map((limiter) => limiter.budget),
            );
            expect(execute).not.toHaveBeenCalled();
        },
    );

    it.each(policyGroups)(
        'shares $policy across IPs and sessions while separating callers',
        async ({ policy, endpoints }) => {
            const account = await openCallerSession(endpoints[0].kind),
                otherSession = await openCallerSession(account.type, account.id),
                matchingEndpoints = endpoints.filter((endpoint) => endpoint.kind === account.type),
                limit = RATE_LIMIT_POLICIES[policy].find(
                    (limiter) => limiter.source === RateLimitTrackerSource.PRINCIPAL,
                )!.limit;

            for (let index = 0; index < limit; index++) {
                const { method, url } = matchingEndpoints[index % matchingEndpoints.length]!,
                    _token = index % 2 === 0 ? account.token : otherSession.token;

                await expectHttpErrorResponse(
                    http[method === 'PATCH' ? 'patch' : 'post'](url)
                        .set('x-forwarded-for', `192.0.2.${index + 1}`)
                        .auth(_token, { type: 'bearer' })
                        .send({}),
                    400,
                );
            }

            const execute = vi.spyOn(testApp.get(CommandPipeline), 'execute'),
                { method, url } = matchingEndpoints[0]!;

            await expectRateLimitedResponse(
                http[method === 'PATCH' ? 'patch' : 'post'](url)
                    .set('x-forwarded-for', '198.51.100.1')
                    .auth(otherSession.token, { type: 'bearer' })
                    .send({}),
            );

            const { token } = await openCallerSession(account.type);

            await expectHttpErrorResponse(
                http[method === 'PATCH' ? 'patch' : 'post'](url).auth(token, { type: 'bearer' }).send({}),
                400,
            );
            expect(execute).not.toHaveBeenCalled();
        },
    );

    it.each(policyGroups)(
        'consumes only pre-auth IP budgets for absent, invalid, or closed-session credentials in $policy',
        async ({ endpoints }) => {
            const { method, url, kind } = endpoints[0],
                { id, type, sid, token } = await openCallerSession(kind);

            await testApp.get<ISessionPort>(TOKEN_SESSION_PORT).closeSession(id, type, sid);

            const consume = vi.spyOn(counter, 'consume'),
                execute = vi.spyOn(testApp.get(CommandPipeline), 'execute');

            for (const authorization of [undefined, 'Bearer invalid', `Bearer ${token}`]) {
                await expectHttpErrorResponse(
                    http[method === 'PATCH' ? 'patch' : 'post'](url)
                        .set({ ...(authorization !== undefined ? { authorization } : {}) })
                        .send({}),
                    401,
                );
            }

            expect(consume.mock.calls).toHaveLength(6);
            expect(consume.mock.calls.every(([attempt]) => attempt.key.includes('-ip-'))).toBe(true);
            expect(execute).not.toHaveBeenCalled();
        },
    );

    it('preserves invitation consumption after authorization rejection and tracks the caller instead of the target', async () => {
        const account = await openCallerSession(PrincipalType.ADMIN, uuidv7(), []),
            execute = vi.spyOn(testApp.get(CommandPipeline), 'execute'),
            consume = vi.spyOn(counter, 'consume');

        for (let hit = 0; hit < RATE_LIMIT_POLICIES[RateLimitPolicy.ADMIN_INVITATION][2].limit; hit++) {
            await expectHttpErrorResponse(
                http.post(`/api/v1/admin/${uuidv7()}/re-invite`).auth(account.token, { type: 'bearer' }),
                403,
            );
        }

        expect(
            consume.mock.calls
                .filter(([attempt]) => !attempt.key.includes('-ip-') && !attempt.key.includes('-target-'))
                .every(([attempt]) => attempt.key.endsWith(`:${account.id}`)),
        ).toBe(true);
        await expectRateLimitedResponse(
            http.post('/api/v1/admin/invite').auth(account.token, { type: 'bearer' }).send({}),
        );
        expect(execute).not.toHaveBeenCalled();
    });

    it.each([0, 1])('shares invitation IP counter %i with re-invitations before authentication', async (index) => {
        const limiter = RATE_LIMIT_POLICIES[RateLimitPolicy.ADMIN_INVITATION][index]!,
            ip = '192.0.2.92';

        for (let hit = 0; hit < limiter.limit; hit++) {
            expect((await counter.consume({ ...limiter, key: `${limiter.budget}:${ip}` })).allowed).toBe(true);
        }

        const execute = vi.spyOn(testApp.get(CommandPipeline), 'execute');

        await expectRateLimitedResponse(http.post(`/api/v1/admin/${uuidv7()}/re-invite`).set('x-forwarded-for', ip));
        expect(execute).not.toHaveBeenCalled();
    });

    it('enforces the long job mutation budget independently', async () => {
        const callerId = uuidv7(),
            limiter = RATE_LIMIT_POLICIES[RateLimitPolicy.JOB_QUEUE_MUTATION][3];

        for (let hit = 0; hit < limiter.limit; hit++) {
            expect((await counter.consume({ ...limiter, key: `${limiter.budget}:${callerId}` })).allowed).toBe(true);
        }

        const { token } = await openCallerSession(PrincipalType.ADMIN, callerId, []),
            execute = vi.spyOn(testApp.get(CommandPipeline), 'execute');

        await expectRateLimitedResponse(
            http.post('/api/v1/job-operation/dead-letter/job/discard').auth(token, { type: 'bearer' }).send({}),
        );
        expect(execute).not.toHaveBeenCalled();
    });

    it.each(
        RATE_LIMIT_POLICIES[RateLimitPolicy.ADMIN_REINVITATION].filter(
            (limiter) => limiter.source === RateLimitTrackerSource.TARGET_ACCOUNT,
        ),
    )('enforces re-invitation $budget across callers and canonical UUID spellings', async (limiter) => {
        const targetId = uuidv7();

        for (let hit = 0; hit < limiter.limit; hit++) {
            expect((await counter.consume({ ...limiter, key: `${limiter.budget}:${targetId}` })).allowed).toBe(true);
        }

        const { token } = await openCallerSession(PrincipalType.ADMIN, uuidv7(), []),
            execute = vi.spyOn(testApp.get(CommandPipeline), 'execute');

        await expectRateLimitedResponse(
            http.post(`/api/v1/admin/${targetId.toUpperCase()}/re-invite`).auth(token, { type: 'bearer' }),
        );
        expect(execute).not.toHaveBeenCalled();
        await expectHttpErrorResponse(
            http.post(`/api/v1/admin/${uuidv7()}/re-invite`).auth(token, { type: 'bearer' }),
            403,
        );
    });

    it('rejects discard batches above 100 before workflow execution', async () => {
        const { token } = await openCallerSession(PrincipalType.ADMIN, uuidv7(), [Permission.JOB_DEAD_LETTER_DISCARD]),
            execute = vi.spyOn(testApp.get(CommandPipeline), 'execute'),
            { error } = await expectHttpErrorResponse(
                http
                    .post('/api/v1/job-operation/dead-letter/job/discard')
                    .auth(token, { type: 'bearer' })
                    .set('Idempotency-Key', randomUUID())
                    .send({ ids: Array.from({ length: 101 }, () => uuidv7()) }),
                400,
            );

        expect(error.message).toContain('The job IDs must contain at most 100 jobs.');
        expect(execute).not.toHaveBeenCalled();
    });

    it('validates re-invitation targets only after authentication and before authorization', async () => {
        const { token } = await openCallerSession(PrincipalType.ADMIN, uuidv7(), []),
            consume = vi.spyOn(counter, 'consume'),
            url = '/api/v1/admin/invalid/re-invite';

        await expectHttpErrorResponse(http.post(url), 401);
        expect(consume).toHaveBeenCalledTimes(2);

        consume.mockClear();

        await expectHttpErrorResponse(http.post(url).auth(token, { type: 'bearer' }), 400);
        expect(consume).toHaveBeenCalledTimes(2);
        expect(consume.mock.calls.every(([attempt]) => attempt.key.includes('-ip-'))).toBe(true);
    });

    it('shares job mutation caller budgets between redrive and discard before workflow effects', async () => {
        const { token } = await openCallerSession(PrincipalType.ADMIN, uuidv7(), []),
            headers = { authorization: `Bearer ${token}` } as const,
            execute = vi.spyOn(testApp.get(CommandPipeline), 'execute');

        for (const action of ['redrive', 'job/discard', 'redrive']) {
            await expectHttpErrorResponse(
                http.post(`/api/v1/job-operation/dead-letter/${action}`).set(headers).send({}),
                403,
            );
        }

        await expectRateLimitedResponse(
            http.post('/api/v1/job-operation/dead-letter/job/discard').set(headers).send({}),
        );
        expect(execute).not.toHaveBeenCalled();
    });

    it.each([
        { kind: PrincipalType.USER, url: '/api/v1/admin/me/avatar/initiate' },
        { kind: PrincipalType.ADMIN, url: '/api/v1/user/me/avatar/initiate' },
    ])('consumes the caller budget before principal-kind authorization at $url', async ({ kind, url }) => {
        const { token } = await openCallerSession(kind),
            execute = vi.spyOn(testApp.get(CommandPipeline), 'execute');

        for (let hit = 0; hit < RATE_LIMIT_POLICIES[RateLimitPolicy.AVATAR_UPLOAD_INITIATE][2].limit; hit++) {
            await expectHttpErrorResponse(http.post(url).auth(token, { type: 'bearer' }).send({}), 403);
        }

        await expectRateLimitedResponse(http.post(url).auth(token, { type: 'bearer' }).send({}));
        expect(execute).not.toHaveBeenCalled();
    });

    it.each([
        { method: 'PATCH', url: '/api/v1/user/me' },
        { method: 'PATCH', url: '/api/v1/admin/me' },
        { method: 'POST', url: '/api/v1/user/me/email/confirm' },
        { method: 'POST', url: '/api/v1/admin/me/email/confirm' },
        { method: 'POST', url: '/api/v1/auth/logout' },
        { method: 'POST', url: '/api/v1/auth/logout-all' },
    ] as const)('retains default IP limiting at $method $url', async ({ method, url }) => {
        const consume = vi.spyOn(counter, 'consume'),
            execute = vi.spyOn(testApp.get(CommandPipeline), 'execute');

        await expectHttpErrorResponse(
            http[method === 'PATCH' ? 'patch' : 'post'](url)
                .set('x-forwarded-for', '192.0.2.80')
                .send({ unexpected: true }),
            url.endsWith('/logout') ? 400 : 401,
        );
        expect(consume.mock.calls.map(([attempt]) => attempt.key)).toEqual([
            'default-ip-short:192.0.2.80',
            'default-ip-long:192.0.2.80',
        ]);
        expect(execute).not.toHaveBeenCalled();
    });

    it('keeps consuming the caller quota after successful avatar upload planning', async () => {
        const id = uuidv7(),
            avatarKey = `avatar/user/${id}/${uuidv7()}`,
            database = testApp.get<NodePgDatabase>(TOKEN_DATABASE_CLIENT);

        await database.insert(user).values({
            id,
            avatarKey,
            email: `${id}@example.test`,
            name: 'Avatar Quota Fixture',
            password: 'unused-by-avatar-planning',
        });

        const path = '/api/v1/user/me/avatar/initiate',
            token = await openUserSession(testApp, id, []),
            payload = { avatar: { sizeBytes: AVATAR_MAX_SIZE_BYTES, contentType: 'image/png' } } as const,
            execute = vi.spyOn(testApp.get(CommandPipeline), 'execute'),
            { limit } = RATE_LIMIT_POLICIES[RateLimitPolicy.AVATAR_UPLOAD_INITIATE][2];

        for (let attempt = 0; attempt < limit; attempt++) {
            const response = await http
                    .post(path)
                    .auth(token, { type: 'bearer' })
                    .send(payload)
                    .expect(200)
                    .expect('Content-Type', /application\/json/u),
                plan = expectDataDto(response.body, ResponseSingleUploadInitiateDto);

            expect(plan.mode).toBe('single');
            expect(new URL(plan.request.url).pathname).toContain(id);
        }

        await expectRateLimitedResponse(http.post(path).auth(token, { type: 'bearer' }).send(payload));

        expect(execute).toHaveBeenCalledTimes(limit);

        const persisted = await database.select({ avatarKey: user.avatarKey }).from(user).where(eq(user.id, id));

        expect(persisted).toStrictEqual([{ avatarKey }]);
    });

    it('keeps invitation, credential-change and avatar budgets independent for one admin', async () => {
        const { token } = await openCallerSession(),
            invitationPath = '/api/v1/admin/invite',
            { limit } = RATE_LIMIT_POLICIES[RateLimitPolicy.ADMIN_INVITATION][2];

        for (let attempt = 0; attempt < limit; attempt++) {
            await expectHttpErrorResponse(http.post(invitationPath).auth(token, { type: 'bearer' }).send({}), 400);
        }

        await expectRateLimitedResponse(http.post(invitationPath).auth(token, { type: 'bearer' }).send({}));
        await expectHttpErrorResponse(
            http.patch('/api/v1/admin/me/password').auth(token, { type: 'bearer' }).send({}),
            400,
        );
        await expectHttpErrorResponse(
            http.post('/api/v1/admin/me/avatar/initiate').auth(token, { type: 'bearer' }).send({}),
            400,
        );
    });
});
