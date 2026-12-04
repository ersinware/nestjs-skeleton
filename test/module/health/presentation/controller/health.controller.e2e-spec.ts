/**
 * @file health.controller.e2e-spec.ts
 * @description Verifies the public health probes and the protected diagnostic response over HTTP.
 */

import { ConfigService } from '@nestjs/config';
import { getSchemaPath } from '@nestjs/swagger';
import { TOKEN_CACHE_HEALTH_PORT, type ICacheHealthPort } from 'src/core/cache';
import { ENV, validateConfig, type EnvironmentVariables } from 'src/core/config';
import {
    TOKEN_DATABASE_HEALTH_PORT,
    TOKEN_DATABASE_REPLICA_HEALTH_PORT,
    type IDatabaseHealthPort,
} from 'src/core/database';
import { TOKEN_RATE_LIMIT_HEALTH_PORT } from 'src/core/security/rate-limiting';
import {
    TOKEN_RATE_LIMIT_COUNTER_PORT,
    type IRateLimitCounterPort,
} from 'src/core/security/rate-limiting/port/rate-limit-counter.port';
import { RATE_LIMIT_POLICIES, RateLimitPolicy } from 'src/core/security/rate-limiting/rate-limit-policy';
import { TOKEN_SESSION_HEALTH_PORT, TOKEN_SESSION_PORT, type ISessionPort } from 'src/core/security/session';
import { ResponseHealthyDto } from 'src/module/health/presentation/dto/response-healthy.dto';
import { ResponseUnhealthyDto } from 'src/module/health/presentation/dto/response-unhealthy.dto';
import { Permission } from 'src/shared/domain/principal';
import { DependencyUnavailableException } from 'src/shared/exception';
import request from 'supertest';
import { expectDataDto } from 'test/shared/dto-assertion.util';
import { expectHttpErrorResponse, expectRateLimitedResponse } from 'test/shared/http-assertion.util';
import { expectOpenApiSchema } from 'test/shared/openapi-assertion.util';
import { openAdminSession, openUserSession } from 'test/shared/session-token.fixture';
import { TestApp } from 'test/shared/test-app';
import { uuidv7 } from 'uuidv7';
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('Health HTTP probes', () => {
    const /**
         * Runs the production application with fresh test state for each scenario.
         */
        testApp = TestApp.registerForSuite(),
        /**
         * Public, dependency-free liveness route.
         */
        livePath = '/api/health/live',
        /**
         * Public traffic-eligibility route.
         */
        readyPath = '/api/health/ready',
        /**
         * Permission-protected diagnostic route.
         */
        statusPath = '/api/health/status',
        /**
         * Permission set granted to an authorized health status reader.
         */
        healthReadPermissions = [Permission.HEALTH_DETAIL_READ] as const;

    /**
     * HTTP client for the application listening in the current scenario.
     */
    let http: ReturnType<typeof request>;

    /**
     * Starts a second app with a scenario value available before the health adapter is constructed.
     *
     * @param values Overrides for the already loaded test environment.
     * @returns The second application, which the scenario must close.
     */
    function startAppWithHealthConfig(
        values: Readonly<
            Partial<Pick<EnvironmentVariables, 'HEALTH_HEAP_LIMIT_MB' | 'HEALTH_RSS_LIMIT_MB' | 'STORAGE_BUCKET'>>
        >,
    ): Promise<TestApp> {
        return TestApp.startSecondApp({
            overrides: [
                {
                    provide: ConfigService,
                    useValue: new ConfigService(validateConfig({ ...process.env, ...values })),
                },
            ],
        });
    }

    beforeEach(async () => {
        http = request(await testApp.getUrl());
    });

    it.each([livePath, readyPath])('serves the public probe at %s without a body or cache validator', async (path) => {
        const response = await http
            .get(path)
            .auth('invalid-token', { type: 'bearer' })
            .set('If-None-Match', '*')
            .expect(204, '')
            .expect('Cache-Control', 'no-store');

        expect(response.get('ETag')).toBeUndefined();

        await http.head(path).expect(204).expect('Cache-Control', 'no-store');
    });

    it.each([
        { dependency: 'PostgreSQL', healthPortToken: TOKEN_DATABASE_HEALTH_PORT },
        { dependency: 'session Redis', healthPortToken: TOKEN_SESSION_HEALTH_PORT },
        { dependency: 'rate-limit Redis', healthPortToken: TOKEN_RATE_LIMIT_HEALTH_PORT },
    ])(
        'removes traffic eligibility while $dependency is unavailable and restores it after recovery',
        async ({ healthPortToken }) => {
            const pingSpy = vi
                .spyOn(testApp.get<{ ping(): Promise<void> }>(healthPortToken), 'ping')
                .mockRejectedValue(new Error('Probe unavailable'));

            await http.get(readyPath).query({ source: 'probe' }).expect(503, '').expect('Cache-Control', 'no-store');

            await http.head(readyPath).expect(503).expect('Cache-Control', 'no-store');
            await http.get(livePath).expect(204, '').expect('Cache-Control', 'no-store');

            pingSpy.mockRestore();

            await http.get(readyPath).expect(204, '').expect('Cache-Control', 'no-store');
        },
    );

    it('reports a replica outage without removing traffic eligibility', async () => {
        vi.stubEnv(ENV.DATABASE_REPLICA_URL, testApp.get(ConfigService).getOrThrow<string>(ENV.DATABASE_URL));

        const replicaApp = await TestApp.startSecondApp().finally(() => vi.unstubAllEnvs());

        try {
            const replicaHttp = request(await replicaApp.getUrl()),
                replicaProbe = vi
                    .spyOn(replicaApp.get<IDatabaseHealthPort>(TOKEN_DATABASE_REPLICA_HEALTH_PORT), 'ping')
                    .mockRejectedValue(new Error('Replica probe unavailable'));

            await replicaHttp.get(readyPath).expect(204, '').expect('Cache-Control', 'no-store');
            expect(replicaProbe).not.toHaveBeenCalled();

            const detailResponse = await replicaHttp
                .get(statusPath)
                .auth(await openAdminSession(replicaApp, uuidv7(), healthReadPermissions), { type: 'bearer' })
                .expect(503);

            expect(detailResponse.body).toMatchObject({
                error: {
                    error: { database_replica: { status: 'down' } },
                    details: { database: { status: 'up' }, database_replica: { status: 'down' } },
                },
            });
        } finally {
            await replicaApp.close();
        }
    });

    it.each([
        { memory: 'heap', limitEnvKey: ENV.HEALTH_HEAP_LIMIT_MB },
        { memory: 'RSS', limitEnvKey: ENV.HEALTH_RSS_LIMIT_MB },
    ])('fails readiness when $memory exceeds its configured limit', async ({ limitEnvKey }) => {
        const memoryApp = await startAppWithHealthConfig({ [limitEnvKey]: 1 });

        try {
            const memoryHttp = request(await memoryApp.getUrl());

            await memoryHttp.get(readyPath).expect(503, '').expect('Cache-Control', 'no-store');

            await memoryHttp.get(livePath).expect(204, '').expect('Cache-Control', 'no-store');
        } finally {
            await memoryApp.close();
        }
    });

    describe('Detailed health status', () => {
        it('requires authenticated credentials for GET and HEAD', async () => {
            await expectHttpErrorResponse(http.get(statusPath), 401);
            await expectHttpErrorResponse(http.get(statusPath).auth('invalid-token', { type: 'bearer' }), 401);

            await http.head(statusPath).expect(401).expect('Cache-Control', 'no-store');
        });

        it('denies diagnostics to an admin without the permission and to an ordinary user', async () => {
            const adminToken = await openAdminSession(testApp, uuidv7(), [Permission.ADMIN_ACCOUNT_READ]);

            await expectHttpErrorResponse(http.get(statusPath).auth(adminToken, { type: 'bearer' }), 403);

            await http
                .head(statusPath)
                .auth(adminToken, { type: 'bearer' })
                .expect(403)
                .expect('Cache-Control', 'no-store');

            await expectHttpErrorResponse(
                http.get(statusPath).auth(await openUserSession(testApp, uuidv7(), []), { type: 'bearer' }),
                403,
            );
        });

        it('reports all healthy indicators and keeps the diagnostic response uncached', async () => {
            const token = await openAdminSession(testApp, uuidv7(), healthReadPermissions),
                response = await http
                    .get(statusPath)
                    .auth(token, { type: 'bearer' })
                    .set('If-None-Match', '*')
                    .expect(200)
                    .expect('Cache-Control', 'no-store')
                    .expect('Content-Type', /application\/json/u);

            expect(response.get('ETag')).toBeUndefined();

            const healthy = { status: 'up' } as const,
                indicators = {
                    memory_heap: healthy,
                    memory_rss: healthy,
                    database: healthy,
                    database_replica: healthy,
                    session: healthy,
                    rate_limit: healthy,
                    cache: healthy,
                    storage: healthy,
                } as const;

            expect(expectDataDto(response.body, ResponseHealthyDto)).toStrictEqual({
                status: 'ok',
                info: indicators,
                error: {},
                details: indicators,
            });

            await http
                .head(statusPath)
                .auth(token, { type: 'bearer' })
                .expect(200)
                .expect('Cache-Control', 'no-store')
                .expect(({ text }) => {
                    expect(text ?? '').toBe('');
                });
        });

        it('reports a cache outage without removing traffic eligibility', async () => {
            const probe = vi
                .spyOn(testApp.get<ICacheHealthPort>(TOKEN_CACHE_HEALTH_PORT), 'ping')
                .mockRejectedValue(new Error('Probe unavailable'));

            await http.get(readyPath).expect(204, '').expect('Cache-Control', 'no-store');

            expect(probe).not.toHaveBeenCalled();

            const token = await openAdminSession(testApp, uuidv7(), healthReadPermissions),
                response = await http
                    .get(statusPath)
                    .auth(token, { type: 'bearer' })
                    .expect(503)
                    .expect('Cache-Control', 'no-store')
                    .expect('Content-Type', /application\/json/u);

            const healthy = { status: 'up' } as const,
                cache = { status: 'down', message: 'Cache connection failed.' } as const,
                info = {
                    memory_heap: healthy,
                    memory_rss: healthy,
                    database: healthy,
                    database_replica: healthy,
                    session: healthy,
                    rate_limit: healthy,
                    storage: healthy,
                } as const;

            expect(response.body).toStrictEqual({
                error: { status: 'error', info, error: { cache }, details: { ...info, cache } },
            });

            await http
                .head(statusPath)
                .auth(token, { type: 'bearer' })
                .expect(503)
                .expect('Cache-Control', 'no-store')
                .expect(({ text }) => {
                    expect(text ?? '').toBe('');
                });
        });

        it('reports a missing configured S3 bucket without removing traffic eligibility', async () => {
            const storageApp = await startAppWithHealthConfig({ [ENV.STORAGE_BUCKET]: `missing-health-${uuidv7()}` });

            try {
                const storageHttp = request(await storageApp.getUrl());

                await storageHttp.get(livePath).expect(204, '').expect('Cache-Control', 'no-store');
                await storageHttp.get(readyPath).expect(204, '').expect('Cache-Control', 'no-store');

                const response = await storageHttp
                        .get(statusPath)
                        .auth(await openAdminSession(storageApp, uuidv7(), healthReadPermissions), { type: 'bearer' })
                        .expect(503)
                        .expect('Cache-Control', 'no-store')
                        .expect('Content-Type', /application\/json/u),
                    storage = { status: 'down', message: 'Storage bucket access failed.' } as const,
                    healthy = { status: 'up' } as const,
                    info = {
                        memory_heap: healthy,
                        memory_rss: healthy,
                        database: healthy,
                        database_replica: healthy,
                        session: healthy,
                        rate_limit: healthy,
                        cache: healthy,
                    } as const;

                expect(response.body).toStrictEqual({
                    error: { status: 'error', info, error: { storage }, details: { ...info, storage } },
                });
                expectOpenApiSchema(
                    (response.body as { readonly error: unknown }).error,
                    getSchemaPath(ResponseUnhealthyDto),
                );
            } finally {
                await storageApp.close();
            }
        });

        it('returns the standard 503 when session admission cannot decide whether a credential is active', async () => {
            const token = await openAdminSession(testApp, uuidv7(), healthReadPermissions);

            vi.spyOn(testApp.get<ISessionPort>(TOKEN_SESSION_PORT), 'isSessionActive').mockRejectedValue(
                new DependencyUnavailableException(),
            );

            await expectHttpErrorResponse(http.get(statusPath).auth(token, { type: 'bearer' }), 503);
        });

        it('enforces the shared default IP budget while leaving both public probes exempt', async () => {
            const [budget] = RATE_LIMIT_POLICIES[RateLimitPolicy.DEFAULT],
                counter = testApp.get<IRateLimitCounterPort>(TOKEN_RATE_LIMIT_COUNTER_PORT),
                attempt = { ...budget, key: `${budget.budget}:127.0.0.1` } as const;

            // Carry-over can require additional admissions when preparation crosses a window boundary.
            for (let index = 0; index <= budget.limit * 2; index++) {
                if (!(await counter.consume(attempt)).allowed) {
                    break;
                }
            }

            await expectRateLimitedResponse(
                http.get(statusPath).auth(await openAdminSession(testApp, uuidv7(), healthReadPermissions), {
                    type: 'bearer',
                }),
                budget.blockDurationSeconds,
            );

            await http.get(livePath).expect(204, '').expect('Cache-Control', 'no-store');
            await http.get(readyPath).expect(204, '').expect('Cache-Control', 'no-store');
        });
    });
});
