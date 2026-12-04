/**
 * @file target-account-rate-limiting.e2e-spec.ts
 * @description Target-account admission through production endpoints, guards and real Redis counters.
 */

import { randomUUID } from 'node:crypto';
import { CommandPipeline } from 'src/core/cqrs';
import { TOKEN_HASHING_PORT, type IHashingPort } from 'src/core/security/hashing';
import {
    TOKEN_RATE_LIMIT_COUNTER_PORT,
    type IRateLimitCounterPort,
} from 'src/core/security/rate-limiting/port/rate-limit-counter.port';
import { RATE_LIMIT_POLICIES, RateLimitPolicy } from 'src/core/security/rate-limiting/rate-limit-policy';
import { RateLimitTrackerSource } from 'src/core/security/rate-limiting/rate-limit-tracker-source';
import request from 'supertest';
import { expectHttpErrorResponse, expectRateLimitedResponse } from 'test/shared/http-assertion.util';
import { TestApp } from 'test/shared/test-app';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

describe('Target-account policies with production HTTP and Redis', () => {
    const /**
         * Production endpoints whose independent budgets include a target email.
         */
        endpoints = [
            { policy: RateLimitPolicy.USER_LOGIN, url: '/api/v1/auth/user/login', status: 401 },
            { policy: RateLimitPolicy.ADMIN_LOGIN, url: '/api/v1/auth/admin/login', status: 401 },
            { policy: RateLimitPolicy.USER_ACTIVATION_RESEND, url: '/api/v1/user/activation/resend', status: 204 },
        ] as const,
        /**
         * Runs the production HTTP pipeline with fresh shared state for each test.
         */
        testApp = TestApp.registerForSuite();

    let /**
         * HTTP client for the current application.
         */
        http: ReturnType<typeof request>,
        /**
         * Production counter used to seed and observe quota consumption.
         */
        counter: IRateLimitCounterPort;

    beforeAll(() => vi.stubEnv('TRUST_PROXY', '127.0.0.1'));
    afterAll(() => vi.unstubAllEnvs());

    beforeEach(async () => {
        http = request(await testApp.getUrl());
        counter = testApp.get(TOKEN_RATE_LIMIT_COUNTER_PORT);
    });

    it.each(endpoints)(
        'shares $policy account limits across IPs and trimmed inputs for unknown accounts',
        async ({ policy, url, status }) => {
            const email = `${randomUUID()}@example.test`,
                { limit } = RATE_LIMIT_POLICIES[policy][2];

            for (let index = 0; index < limit; index++) {
                const operation = http
                    .post(url)
                    .set('x-forwarded-for', `192.0.2.${index + 1}`)
                    .set({ 'idempotency-key': randomUUID() })
                    .send({ email: ` ${email} `, ...(status === 401 ? { password: 'Wrong-password-123!' } : {}) });

                if (status === 204) {
                    await operation.expect(204, '');
                } else {
                    await expectHttpErrorResponse(operation, 401);
                }
            }

            const execute = vi.spyOn(testApp.get(CommandPipeline), 'execute');

            await expectRateLimitedResponse(
                http
                    .post(url)
                    .set('x-forwarded-for', '198.51.100.1')
                    .send({ email, ...(status === 401 ? { password: 'Wrong-password-123!' } : {}) }),
            );

            expect(execute).not.toHaveBeenCalled();
        },
    );

    it.each(
        endpoints.flatMap((endpoint) =>
            RATE_LIMIT_POLICIES[endpoint.policy].map((limiter, index) => ({
                ...endpoint,
                limiter,
                index,
            })),
        ),
    )(
        'enforces $policy $limiter.budget independently and stops subsequent effects',
        async ({ policy, url, limiter, index, status }) => {
            const email = `${randomUUID()}@example.test`,
                ip = '192.0.2.50',
                tracker =
                    limiter.source === RateLimitTrackerSource.IP
                        ? ip
                        : testApp.get<IHashingPort>(TOKEN_HASHING_PORT).hmacSha256('rate-limit-target-email', email),
                attempt = { ...limiter, key: `${limiter.budget}:${tracker}` } as const;

            for (let hit = 0; hit < limiter.limit; hit++) {
                expect((await counter.consume(attempt)).allowed).toBe(true);
            }

            const consume = vi.spyOn(counter, 'consume'),
                execute = vi.spyOn(testApp.get(CommandPipeline), 'execute');

            await expectRateLimitedResponse(
                http
                    .post(url)
                    .set('x-forwarded-for', ip)
                    .send({ email, ...(status === 401 ? { password: 'Wrong-password-123!' } : {}) }),
            );

            expect(consume.mock.calls.map(([input]) => input.key.split(':')[0])).toEqual(
                RATE_LIMIT_POLICIES[policy].slice(0, index + 1).map((limiter) => limiter.budget),
            );
            expect(execute).not.toHaveBeenCalled();
        },
    );

    it.each(
        [
            { policy: RateLimitPolicy.USER_REGISTRATION, url: '/api/v1/user/registration/initiate' },
            { policy: RateLimitPolicy.USER_REGISTRATION, url: '/api/v1/user/registration/complete' },
            { policy: RateLimitPolicy.USER_ACTIVATION, url: '/api/v1/user/activation/complete' },
            { policy: RateLimitPolicy.ADMIN_ACTIVATION, url: '/api/v1/admin/activation/initiate' },
            { policy: RateLimitPolicy.ADMIN_ACTIVATION, url: '/api/v1/admin/activation/complete' },
        ].flatMap((endpoint) =>
            RATE_LIMIT_POLICIES[endpoint.policy].map((limiter, index) => ({ ...endpoint, limiter, index })),
        ),
    )(
        'enforces $limiter.budget on $url without consuming another public workflow budget',
        async ({ policy, url, limiter, index }) => {
            const ip = '192.0.2.90';

            for (let hit = 0; hit < limiter.limit; hit++) {
                expect((await counter.consume({ ...limiter, key: `${limiter.budget}:${ip}` })).allowed).toBe(true);
            }

            const consume = vi.spyOn(counter, 'consume'),
                execute = vi.spyOn(testApp.get(CommandPipeline), 'execute');

            await expectRateLimitedResponse(http.post(url).set('x-forwarded-for', ip).send({}));

            expect(consume.mock.calls.map(([attempt]) => attempt.key.split(':')[0])).toEqual(
                RATE_LIMIT_POLICIES[policy].slice(0, index + 1).map((definition) => definition.budget),
            );
            expect(execute).not.toHaveBeenCalled();

            await expectHttpErrorResponse(
                http
                    .post(
                        policy === RateLimitPolicy.USER_REGISTRATION
                            ? '/api/v1/admin/activation/initiate'
                            : '/api/v1/user/registration/initiate',
                    )
                    .set('x-forwarded-for', ip)
                    .send({}),
                400,
            );
        },
    );

    it('shares IP budgets across different accounts without merging their account counters', async () => {
        const { policy, url } = endpoints[0],
            { limit } = RATE_LIMIT_POLICIES[policy][0],
            ip = '192.0.2.60';

        // Omitting the password exercises rate limiting without performing credential verification.
        for (let hit = 0; hit < limit; hit++) {
            await expectHttpErrorResponse(
                http
                    .post(url)
                    .set('x-forwarded-for', ip)
                    .send({ email: `${randomUUID()}@example.test` }),
                400,
            );
        }

        await expectRateLimitedResponse(
            http
                .post(url)
                .set('x-forwarded-for', ip)
                .send({ email: `${randomUUID()}@example.test` }),
        );

        await expectHttpErrorResponse(
            http
                .post(url)
                .set('x-forwarded-for', '192.0.2.61')
                .send({ email: `${randomUUID()}@example.test` }),
            400,
        );
    });

    it.each(endpoints)(
        'rejects missing or malformed email in $policy after IP checks without account consumption',
        async ({ policy, url }) => {
            const consume = vi.spyOn(counter, 'consume'),
                execute = vi.spyOn(testApp.get(CommandPipeline), 'execute');

            for (const payload of [{}, { email: null }, { email: 'bad' }]) {
                consume.mockClear();

                const { response } = await expectHttpErrorResponse(http.post(url).send(payload), 400);

                expect(response.headers['retry-after']).toBeUndefined();
                expect(consume.mock.calls.map(([input]) => input.key.split(':')[0])).toEqual(
                    RATE_LIMIT_POLICIES[policy].slice(0, 2).map((limiter) => limiter.budget),
                );
            }

            expect(execute).not.toHaveBeenCalled();
        },
    );

    it('prioritizes an exhausted IP over missing email and never reaches the handler', async () => {
        const { policy, url } = endpoints[0],
            limiter = RATE_LIMIT_POLICIES[policy][0],
            ip = '192.0.2.70',
            attempt = { ...limiter, key: `${limiter.budget}:${ip}` } as const;

        for (let hit = 0; hit < limiter.limit; hit++) {
            await counter.consume(attempt);
        }

        const consume = vi.spyOn(counter, 'consume'),
            execute = vi.spyOn(testApp.get(CommandPipeline), 'execute');

        await expectRateLimitedResponse(http.post(url).set('x-forwarded-for', ip).send({}));

        expect(consume).toHaveBeenCalledOnce();
        expect(execute).not.toHaveBeenCalled();
    });

    it('keeps login kinds and resend independent for the same email and IP', async () => {
        const email = `${randomUUID()}@example.test`,
            { url } = endpoints[2],
            headers = { 'idempotency-key': randomUUID() } as const;

        await http.post(url).set(headers).send({ email }).expect(204, '');

        await expectRateLimitedResponse(http.post(url).set(headers).send({ email }));

        for (const { url: loginUrl } of endpoints.slice(0, 2)) {
            expect(
                (
                    await http
                        .post(loginUrl)
                        .set({ 'idempotency-key': randomUUID() })
                        .send({ email, password: 'Wrong-password-123!' })
                ).status,
            ).toBe(401);
        }
        expect(
            (
                await http
                    .post(url)
                    .set({ 'idempotency-key': randomUUID() })
                    .send({ email: `${randomUUID()}@example.test` })
            ).status,
        ).toBe(204);
    });
});
