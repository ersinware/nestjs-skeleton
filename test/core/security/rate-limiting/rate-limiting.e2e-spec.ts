/**
 * @file rate-limiting.e2e-spec.ts
 * @description Verifies IP admission and failure behavior through production HTTP and Redis.
 */

import type { RedisClientType } from 'redis';
import { QueryPipeline } from 'src/core/cqrs';
import {
    TOKEN_RATE_LIMIT_COUNTER_PORT,
    type IRateLimitCounterPort,
} from 'src/core/security/rate-limiting/port/rate-limit-counter.port';
import { TOKEN_RATE_LIMIT_CONNECTION } from 'src/core/security/rate-limiting/rate-limit-connection.token';
import { RATE_LIMIT_POLICIES, type RateLimiterDefinition } from 'src/core/security/rate-limiting/rate-limit-policy';
import { DependencyUnavailableMessage, RateLimitedMessage } from 'src/shared/exception';
import request from 'supertest';
import { expectHttpErrorResponse, expectRateLimitedResponse } from 'test/shared/http-assertion.util';
import { openUserSession } from 'test/shared/session-token.fixture';
import { TestApp } from 'test/shared/test-app';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

describe('IP rate limiting', () => {
    const /**
         * Runs the production HTTP pipeline with fresh shared state for each test.
         */
        testApp = TestApp.registerForSuite(),
        /**
         * Protected endpoint using the default IP budgets.
         */
        profilePath = '/api/v1/user/me',
        /**
         * Default IP budgets shared with job operations.
         */
        [shortBudget, longBudget] = RATE_LIMIT_POLICIES.default;

    let /**
         * HTTP client for the current application.
         */
        http: ReturnType<typeof request>,
        /**
         * Redis-backed admission port used to prepare existing usage.
         */
        counter: IRateLimitCounterPort;

    /**
     * Prepares an exhausted budget through the same counter used by the guard.
     *
     * @param budget Production limiter parameters.
     * @param ip Canonical client IP.
     * @throws {Error} If the configured budget cannot be exhausted.
     */
    async function exhaustIpBudget(budget: RateLimiterDefinition, ip: string) {
        const attempt = { ...budget, key: `${budget.budget}:${ip}` } as const;

        // Weighted carry-over can admit additional attempts when setup crosses a Redis window.
        for (let index = 0; index <= budget.limit * 2; index++) {
            if (!(await counter.consume(attempt)).allowed) {
                return;
            }
        }

        throw new Error(`Could not exhaust the ${budget.budget} budget.`);
    }

    beforeEach(async () => {
        http = request(await testApp.getUrl());
        counter = testApp.get(TOKEN_RATE_LIMIT_COUNTER_PORT);
    });

    it('consumes the shared IP budget before authentication and ignores untrusted forwarding', async () => {
        const consume = vi.spyOn(counter, 'consume');

        await expectHttpErrorResponse(http.get('/api/v1/admin/me').set('x-forwarded-for', '192.0.2.1'), 401);
        expect(consume.mock.calls.map(([attempt]) => attempt.key)).toStrictEqual([
            'default-ip-short:127.0.0.1',
            'default-ip-long:127.0.0.1',
        ]);
    });

    it.each([shortBudget, longBudget])(
        'rejects an exhausted $budget before authentication or dispatch',
        async (budget) => {
            await exhaustIpBudget(budget, '127.0.0.1');

            const execute = vi.spyOn(testApp.get(QueryPipeline), 'execute'),
                { error } = await expectRateLimitedResponse(
                    http.get(profilePath).set('x-forwarded-for', '192.0.2.2'),
                    budget.blockDurationSeconds,
                );

            expect(error).toStrictEqual({
                statusCode: 429,
                statusText: 'Too Many Requests',
                message: [RateLimitedMessage.DEFAULT],
            });

            const token = await openUserSession(testApp, uuidv7(), []);

            await expectHttpErrorResponse(http.get(profilePath).auth(token, { type: 'bearer' }), 429);
            expect(execute).not.toHaveBeenCalled();

            await expectHttpErrorResponse(http.post('/api/v1/job-operation/dead-letter/redrive').send({}), 429);
            await expectHttpErrorResponse(http.post('/api/v1/auth/refresh').send({}), 400);
        },
    );

    describe('Trusted forwarding', () => {
        beforeAll(() => vi.stubEnv('TRUST_PROXY', '127.0.0.1'));
        afterAll(() => vi.unstubAllEnvs());

        it.each([
            { ip: '192.0.2.1', equivalent: '192.0.2.1', other: '192.0.2.2' },
            { ip: '2001:db8::1', equivalent: '2001:0db8:0:0:0:0:0:1', other: '2001:db8::2' },
        ])('shares the canonical quota for $ip and keeps $other independent', async ({ ip, equivalent, other }) => {
            await exhaustIpBudget(shortBudget, ip);

            await expectHttpErrorResponse(http.get(profilePath).set('x-forwarded-for', equivalent), 429);
            await expectHttpErrorResponse(http.get(profilePath).set('x-forwarded-for', other), 401);
        });
    });

    it('fails closed during a counter-store outage while keeping probes exempt', async () => {
        const redis = testApp.get<RedisClientType>(TOKEN_RATE_LIMIT_CONNECTION);

        redis.destroy();

        const execute = vi.spyOn(testApp.get(QueryPipeline), 'execute'),
            { response, error } = await expectHttpErrorResponse(http.get(profilePath), 503);

        expect(error).toMatchObject({
            statusCode: 503,
            message: [DependencyUnavailableMessage.DEFAULT],
        });
        expect(response.headers['retry-after']).toBeUndefined();
        expect(execute).not.toHaveBeenCalled();

        await http.get('/api/health/live').expect(204, '').expect('Cache-Control', 'no-store');
        await http.get('/api/health/ready').expect(503, '').expect('Cache-Control', 'no-store');

        await redis.connect();

        await expectHttpErrorResponse(http.get(profilePath), 401);

        await http.get('/api/health/ready').expect(204, '').expect('Cache-Control', 'no-store');
    });
});
