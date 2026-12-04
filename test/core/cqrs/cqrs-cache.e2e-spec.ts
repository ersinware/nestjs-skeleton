/**
 * @file cqrs-cache.e2e-spec.ts
 * @description Verifies CQRS profile cache reads and request-time invalidation through production HTTP and Redis.
 */

import { hash } from 'argon2';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Redis } from 'ioredis';
import assert from 'node:assert/strict';
import type { PgBoss } from 'pg-boss';
import { TOKEN_CACHE_CONNECTION } from 'src/core/cache/cache-connection.token';
import { TOKEN_DATABASE_CLIENT } from 'src/core/database';
import { TOKEN_JOB_QUEUE_CLIENT } from 'src/core/job-queue/job-queue-client.token';
import { CacheKeys } from 'src/module/user/application/user-cache-key.util';
import { UserJobQueue } from 'src/module/user/domain/job/user-job-queue.enum';
import { user } from 'src/module/user/infrastructure/user.schema';
import { ResponseUserDto } from 'src/module/user/presentation/dto/response-user.dto';
import { UserAuditAction } from 'src/module/user/shared/user-audit';
import { PrincipalType } from 'src/shared/domain/principal';
import request from 'supertest';
import { readAudit } from 'test/shared/audit-query.util';
import { expectDataDto } from 'test/shared/dto-assertion.util';
import { expectHttpErrorResponse } from 'test/shared/http-assertion.util';
import { openAdminSession, openUserSession } from 'test/shared/session-token.fixture';
import { TestApp } from 'test/shared/test-app';
import { uuidv7 } from 'uuidv7';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

describe('CQRS user profile cache over GET and PATCH /api/v1/user/me', () => {
    const /**
         * Owns application startup, shutdown, and shared state cleanup.
         */
        testApp = TestApp.registerForSuite(),
        /**
         * Profile route shared by the cached read and profile updates.
         */
        path = '/api/v1/user/me';

    let /**
         * Password hash required by the persisted user fixtures.
         */
        passwordHash: string,
        /**
         * HTTP client for the current application.
         */
        http: ReturnType<typeof request>,
        /**
         * Primary database for fixtures and persisted evidence.
         */
        database: NodePgDatabase,
        /**
         * Raw Redis connection for observing application cache entries.
         */
        redis: Redis,
        /**
         * Queue client for observing the durable invalidation job independently.
         */
        boss: PgBoss;

    /**
     * Seeds a profile and opens its session for authenticated profile requests.
     *
     * @returns The expected profile and the session's access token.
     */
    async function createUserWithSession(): Promise<{
        readonly profile: ResponseUserDto;
        readonly token: string;
    }> {
        const id = uuidv7(),
            profile = {
                id,
                email: `${id}@example.test`,
                name: 'Original Profile',
                avatarKey: `avatar/user/${id}/${id}`,
                permissions: [],
                isBanned: false,
            } satisfies ResponseUserDto;

        await database.insert(user).values({ ...profile, password: passwordHash });

        return { profile, token: await openUserSession(testApp, id, profile.permissions) };
    }

    /**
     * Asserts the HTTP profile response and the Redis cache entry.
     *
     * @param profile Expected HTTP and Redis projection.
     * @param token Access token for the profile owner.
     * @returns The ETag of the returned representation.
     */
    async function assertProfileResponseAndCacheEntry(profile: ResponseUserDto, token: string): Promise<string> {
        const response = await http
            .get(path)
            .auth(token, { type: 'bearer' })
            .expect(200)
            .expect('Content-Type', /application\/json/u)
            .expect('Cache-Control', 'private, no-cache')
            .expect('ETag', /^W\/"[^"]+"$/u);

        expect(expectDataDto(response.body, ResponseUserDto)).toStrictEqual(profile);
        await expect.poll(() => readProfileCacheEntry(profile.id)).toStrictEqual(profile);

        const etag = response.get('ETag');
        assert(etag !== undefined);

        return etag;
    }

    /**
     * Reads the cached projection directly from Redis.
     *
     * @param id Profile owner's identifier.
     * @returns Decoded Redis value or null when the entry is missing.
     */
    async function readProfileCacheEntry(id: string): Promise<unknown> {
        const value = await redis.get(CacheKeys.userById(id));

        return value === null ? null : (JSON.parse(value) as unknown);
    }

    beforeAll(async () => {
        passwordHash = await hash('Profile-cache-fixture!123');
    });

    beforeEach(async () => {
        http = request(await testApp.getUrl());
        database = testApp.get(TOKEN_DATABASE_CLIENT);
        redis = testApp.get(TOKEN_CACHE_CONNECTION);
        boss = testApp.get(TOKEN_JOB_QUEUE_CLIENT);

        // Stop the background eviction path so it cannot satisfy a request-time assertion.
        await boss.offWork(UserJobQueue.CACHE_INVALIDATE, { wait: true });
    });

    it('fills Redis from the primary and serves the cached projection on subsequent requests', async () => {
        const { profile, token } = await createUserWithSession(),
            key = CacheKeys.userById(profile.id);

        expect(await redis.get(key)).toBeNull();

        const etag = await assertProfileResponseAndCacheEntry(profile, token),
            ttl = await redis.ttl(key);

        expect(ttl).toBeGreaterThanOrEqual(290);
        expect(ttl).toBeLessThanOrEqual(329);

        // Change the source independently so a fresh database read differs from the cached projection.
        await database.update(user).set({ name: 'Primary Only' }).where(eq(user.id, profile.id));

        await assertProfileResponseAndCacheEntry(profile, token);
        await http
            .get(path)
            .auth(token, { type: 'bearer' })
            .set('If-None-Match', etag)
            .expect(304, '')
            .expect('Cache-Control', 'private, no-cache')
            .expect('ETag', etag);
    });

    it.each(['Al', 'A'.repeat(100)])(
        'evicts the cached profile after committing a valid name change %#',
        async (name) => {
            const { profile, token } = await createUserWithSession();

            await assertProfileResponseAndCacheEntry(profile, token);

            const response = await http
                    .patch(path)
                    .auth(token, { type: 'bearer' })
                    .send({ name })
                    .expect(200)
                    .expect('Content-Type', /application\/json/u)
                    .expect('Cache-Control', 'no-store'),
                updated = { ...profile, name };

            expect(expectDataDto(response.body, ResponseUserDto)).toStrictEqual(updated);
            expect(await redis.get(CacheKeys.userById(profile.id))).toBeNull();
            expect(await database.select({ name: user.name }).from(user).where(eq(user.id, profile.id))).toStrictEqual([
                { name },
            ]);
            expect(await readAudit(database, profile.id, UserAuditAction.USER_UPDATED)).toMatchObject([
                { actorType: PrincipalType.USER, method: 'PATCH', route: path },
            ]);
            expect(
                await boss.findJobs(UserJobQueue.CACHE_INVALIDATE, { data: { aggregateId: profile.id } }),
            ).toMatchObject([{ state: 'created', data: { aggregateId: profile.id } }]);

            await assertProfileResponseAndCacheEntry(updated, token);
        },
    );

    it('evicts on a successful unchanged name without a mutation audit or durable eviction job', async () => {
        const { profile, token } = await createUserWithSession();

        await assertProfileResponseAndCacheEntry(profile, token);

        const response = await http
            .patch(path)
            .auth(token, { type: 'bearer' })
            .send({ name: profile.name })
            .expect(200)
            .expect('Content-Type', /application\/json/u)
            .expect('Cache-Control', 'no-store');

        expect(expectDataDto(response.body, ResponseUserDto)).toStrictEqual(profile);
        expect(await redis.get(CacheKeys.userById(profile.id))).toBeNull();
        expect(await readAudit(database, profile.id, UserAuditAction.USER_UPDATED)).toStrictEqual([]);
        expect(await boss.findJobs(UserJobQueue.CACHE_INVALIDATE, { data: { aggregateId: profile.id } })).toStrictEqual(
            [],
        );
    });

    it('does not cache a failed profile read', async () => {
        const { profile, token } = await createUserWithSession();

        await database.update(user).set({ deletedAt: new Date() }).where(eq(user.id, profile.id));

        await expectHttpErrorResponse(http.get(path).auth(token, { type: 'bearer' }), 404);
        expect(await redis.get(CacheKeys.userById(profile.id))).toBeNull();
    });

    it('preserves an existing entry when the dispatched update is refused', async () => {
        const { profile, token } = await createUserWithSession();

        await assertProfileResponseAndCacheEntry(profile, token);
        await database.update(user).set({ isBanned: true }).where(eq(user.id, profile.id));

        await expectHttpErrorResponse(
            http.patch(path).auth(token, { type: 'bearer' }).send({ name: 'Rejected Profile' }),
            403,
        );
        expect(await readProfileCacheEntry(profile.id)).toStrictEqual(profile);
        expect(await database.select({ name: user.name }).from(user).where(eq(user.id, profile.id))).toStrictEqual([
            { name: profile.name },
        ]);
        expect(await readAudit(database, profile.id, UserAuditAction.USER_UPDATED)).toStrictEqual([]);
        expect(await readAudit(database, profile.id, UserAuditAction.USER_UPDATE_FAILED)).toMatchObject([
            { actorType: PrincipalType.USER, method: 'PATCH', route: path },
        ]);
        expect(await boss.findJobs(UserJobQueue.CACHE_INVALIDATE, { data: { aggregateId: profile.id } })).toStrictEqual(
            [],
        );
    });

    it.each([
        { label: 'empty patch', payload: {} },
        { label: 'null name', payload: { name: null } },
        { label: 'name below the lower bound', payload: { name: 'A' } },
        { label: 'name above the upper bound', payload: { name: 'A'.repeat(101) } },
        { label: 'unknown field', payload: { name: 'Valid Profile', id: uuidv7() } },
    ])('rejects $label without changing the profile or invalidating its cache entry', async ({ payload }) => {
        const { profile, token } = await createUserWithSession();

        await assertProfileResponseAndCacheEntry(profile, token);

        await expectHttpErrorResponse(http.patch(path).auth(token, { type: 'bearer' }).send(payload), 400);
        expect(await readProfileCacheEntry(profile.id)).toStrictEqual(profile);
        expect(await database.select({ name: user.name }).from(user).where(eq(user.id, profile.id))).toStrictEqual([
            { name: profile.name },
        ]);
        expect(await readAudit(database, profile.id, UserAuditAction.USER_UPDATED)).toStrictEqual([]);
        expect(await boss.findJobs(UserJobQueue.CACHE_INVALIDATE, { data: { aggregateId: profile.id } })).toStrictEqual(
            [],
        );
    });

    it.each(['get', 'patch'] as const)('requires a user session for %s', async (method) => {
        await expectHttpErrorResponse(http[method](path), 401);

        const adminId = uuidv7(),
            token = await openAdminSession(testApp, adminId, []);

        await expectHttpErrorResponse(http[method](path).auth(token, { type: 'bearer' }), 403);
        expect(await redis.get(CacheKeys.userById(adminId))).toBeNull();
    });
});
