/**
 * @file trust-proxy.e2e-spec.ts
 * @description Verifies that production audit and rate limiting use the trusted HTTP client address.
 */

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { randomUUID } from 'node:crypto';
import type { RedisClientType } from 'redis';
import { ENV } from 'src/core/config';
import { TOKEN_DATABASE_CLIENT } from 'src/core/database';
import { TOKEN_RATE_LIMIT_CONNECTION } from 'src/core/security/rate-limiting/rate-limit-connection.token';
import { RateLimitBudget } from 'src/core/security/rate-limiting/rate-limit-policy';
import { AuthAuditAction } from 'src/module/auth/shared/auth-audit';
import request from 'supertest';
import { readAuditRecordsByAction } from 'test/shared/audit-query.util';
import { expectHttpErrorResponse } from 'test/shared/http-assertion.util';
import { TestApp } from 'test/shared/test-app';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

describe.each([
    {
        name: 'proxy trust is disabled',
        trustedProxies: 'false',
        forwardedFor: '192.0.2.10',
        clientAddress: '127.0.0.1',
    },
    {
        name: 'the socket peer is outside the trusted proxy list',
        trustedProxies: '198.51.100.0/24',
        forwardedFor: '192.0.2.10',
        clientAddress: '127.0.0.1',
    },
    {
        name: 'a trusted proxy supplies a client address',
        trustedProxies: '127.0.0.1',
        forwardedFor: '192.0.2.10',
        clientAddress: '192.0.2.10',
    },
    {
        name: 'an untrusted hop precedes two trusted proxies',
        trustedProxies: '127.0.0.1, 198.51.100.0/24',
        forwardedFor: '192.0.2.10, 203.0.113.20, 198.51.100.30',
        clientAddress: '203.0.113.20',
    },
    {
        name: 'a trusted socket peer supplies no forwarded address',
        trustedProxies: '127.0.0.1',
        forwardedFor: '',
        clientAddress: '127.0.0.1',
    },
])('Trusted HTTP client address when $name', ({ trustedProxies, forwardedFor, clientAddress }) => {
    /**
     * Starts the production HTTP pipeline with the scenario's proxy configuration.
     */
    const testApp = TestApp.registerForSuite();

    beforeAll(() => vi.stubEnv(ENV.TRUST_PROXY, trustedProxies));

    afterAll(() => vi.unstubAllEnvs());

    it('uses the same resolved client address for login refusal audit and IP admission', async () => {
        const route = '/api/v1/auth/admin/login',
            { error } = await expectHttpErrorResponse(
                request(await testApp.getUrl())
                    .post(route)
                    .set({ 'Idempotency-Key': randomUUID(), ...(forwardedFor && { 'X-Forwarded-For': forwardedFor }) })
                    .send({ email: 'unknown-admin@example.test', password: 'Unknown-credentials!123' }),
                401,
            );

        expect(error).toMatchObject({ statusCode: 401, statusText: 'Unauthorized' });

        const database = testApp.get<NodePgDatabase>(TOKEN_DATABASE_CLIENT),
            refusals = await readAuditRecordsByAction(database, AuthAuditAction.LOGIN_FAILED);

        expect(refusals).toMatchObject([{ remoteAddress: clientAddress, route, method: 'POST' }]);

        const rateLimitRedis = testApp.get<RedisClientType>(TOKEN_RATE_LIMIT_CONNECTION),
            budget = RateLimitBudget.ADMIN_LOGIN_IP_SHORT,
            keys = await rateLimitRedis.keys(`*:{${budget}:*}:r:*`);

        expect(keys).toHaveLength(1);
        expect(keys[0]).toContain(`:{${budget}:${clientAddress}}:r:`);
        expect(await rateLimitRedis.get(keys[0]!)).toBe('1');
    });
});
