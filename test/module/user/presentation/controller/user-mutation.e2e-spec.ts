/**
 * @file user-mutation.e2e-spec.ts
 * @description Verifies the User mutation endpoints and their committed account, audit, and job effects.
 */

import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { JobWithMetadata, PgBoss } from 'pg-boss';
import { TOKEN_DATABASE_CLIENT } from 'src/core/database';
import { TOKEN_EMAILER_PORT, type IEmailerPort } from 'src/core/email';
import { ResponseSingleUploadInitiateDto } from 'src/core/http';
import { TOKEN_JOB_QUEUE_WRITER_PORT, type IJobQueueWriterPort, type Job } from 'src/core/job-queue';
import { TOKEN_JOB_QUEUE_CLIENT } from 'src/core/job-queue/job-queue-client.token';
import { TOKEN_AUDIT_PORT, type IAuditPort } from 'src/core/observability/audit';
import { TOKEN_HASHING_PORT, type IHashingPort } from 'src/core/security/hashing';
import { TOKEN_STORAGE_PORT, type IStoragePort } from 'src/core/storage';
import { UserJobQueue } from 'src/module/user/domain/job/user-job-queue.enum';
import { emailChangeNotification, user } from 'src/module/user/infrastructure/user.schema';
import { ResponseUserDto } from 'src/module/user/presentation/dto/response-user.dto';
import { UserAuditAction } from 'src/module/user/shared/user-audit';
import { AVATAR_MAX_SIZE_BYTES } from 'src/shared/domain/avatar';
import { Permission, PrincipalAuditAction } from 'src/shared/domain/principal';
import { DependencyUnavailableException } from 'src/shared/exception';
import request from 'supertest';
import {
    avatarContents,
    avatarDescriptor,
    readAvatarBytes,
    readEmailToken,
    seedUser,
    uploadAvatar,
} from 'test/module/user/presentation/controller/user-controller.fixture';
import { readAudit } from 'test/shared/audit-query.util';
import { expectDataDto, expectErrorDto } from 'test/shared/dto-assertion.util';
import { expectHttpErrorResponse } from 'test/shared/http-assertion.util';
import { openAdminSession, openUserSession } from 'test/shared/session-token.fixture';
import { TestApp } from 'test/shared/test-app';
import { uuidv7 } from 'uuidv7';
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('User HTTP mutations', () => {
    const /**
         * Owns the production HTTP app and state cleanup for each scenario.
         */
        testApp = TestApp.registerForSuite(),
        /**
         * Production base path for the User API.
         */
        path = '/api/v1/user',
        /**
         * Self-service profile route used to check updates and session revocation.
         */
        profilePath = `${path}/me`,
        /**
         * Header used to replay or reject a mutation request.
         */
        idempotencyHeader = 'Idempotency-Key',
        /**
         * Maximum wait in milliseconds for a scenario's background job to settle.
         */
        jobTimeout = 5000;

    let /**
         * Sends requests to the scenario's listening Fastify server.
         */
        http: ReturnType<typeof request>,
        /**
         * Seeds and observes committed PostgreSQL state outside the request.
         */
        database: NodePgDatabase;

    /**
     * Reads the committed state of a scenario-owned user.
     *
     * @param id Account identity.
     * @returns The user row, including soft-deleted state.
     */
    async function readUser(id: string): Promise<typeof user.$inferSelect> {
        const [account] = await database.select().from(user).where(eq(user.id, id));
        assert(account);

        return account;
    }

    /**
     * Inspects actual pg-boss jobs for the account.
     *
     * @param queue Queue owned by the workflow.
     * @param id Account identity persisted in the job payload.
     * @returns Jobs and their settlement state.
     */
    function readJobs(queue: UserJobQueue, id: string): Promise<readonly JobWithMetadata<Job>[]> {
        return testApp.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT).findJobs<Job>(queue, { data: { aggregateId: id } });
    }

    beforeEach(async () => {
        http = request(await testApp.getUrl());
        database = testApp.get(TOKEN_DATABASE_CLIENT);
    });

    describe('Access policies', () => {
        it.each([
            ['post', '/:id/ban'],
            ['post', '/:id/unban'],
            ['put', '/:id/permission'],
        ] as const)('%s %s requires its declared permission', async (method, suffix) => {
            const url = path + suffix.replace(':id', uuidv7());

            await expectHttpErrorResponse(http[method](url), 401);
            await expectHttpErrorResponse(
                http[method](url).auth(await openAdminSession(testApp, uuidv7(), []), { type: 'bearer' }),
                403,
            );
        });

        it.each([
            ['delete', '/me'],
            ['patch', '/me'],
            ['patch', '/me/password'],
            ['post', '/me/avatar/initiate'],
            ['post', '/me/email/initiate'],
            ['post', '/me/email/confirm'],
        ] as const)('%s %s requires a user session', async (method, suffix) => {
            const url = path + suffix;

            await expectHttpErrorResponse(http[method](url), 401);
            await expectHttpErrorResponse(
                http[method](url).auth(await openAdminSession(testApp, uuidv7(), []), { type: 'bearer' }),
                403,
            );
        });
    });

    describe('Administration', () => {
        it('bans and unbans once without reviving the pre-ban session', async () => {
            const actorId = uuidv7(),
                token = await openAdminSession(testApp, actorId, [Permission.USER_ACCOUNT_BAN]),
                target = await seedUser(database),
                targetToken = await openUserSession(testApp, target.id, []),
                targetPath = `${path}/${target.id}`,
                banPath = `${targetPath}/ban`;

            await http
                .post(banPath)
                .auth(token, { type: 'bearer' })
                .expect(204, '')
                .expect('Cache-Control', 'no-store');
            await http.post(banPath).auth(token, { type: 'bearer' }).expect(204, '');

            expect(await readUser(target.id)).toMatchObject({
                isBanned: true,
                sessionVersion: 1,
                revocationVersion: 1,
            });
            expect(await readAudit(database, actorId, UserAuditAction.USER_BANNED)).toMatchObject([
                { targetId: target.id },
            ]);
            await expect
                .poll(() => readJobs(UserJobQueue.SESSION_RECONCILE, target.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed' }]);

            const unbanPath = `${targetPath}/unban`;

            await http
                .post(unbanPath)
                .auth(token, { type: 'bearer' })
                .expect(204, '')
                .expect('Cache-Control', 'no-store');
            await http.post(unbanPath).auth(token, { type: 'bearer' }).expect(204, '');

            expect(await readUser(target.id)).toMatchObject({
                isBanned: false,
                sessionVersion: 1,
                revocationVersion: 1,
            });
            expect(await readAudit(database, actorId, UserAuditAction.USER_UNBANNED)).toMatchObject([
                { targetId: target.id },
            ]);

            await expectHttpErrorResponse(http.get(profilePath).auth(targetToken, { type: 'bearer' }), 401);
        });

        it('soft-deletes the current account and retires its existing session', async () => {
            const target = await seedUser(database),
                token = await openUserSession(testApp, target.id, []),
                idempotencyKey = randomUUID();

            await http
                .delete(profilePath)
                .auth(token, { type: 'bearer' })
                .set(idempotencyHeader, idempotencyKey)
                .expect(204, '')
                .expect('Cache-Control', 'no-store');

            const deleted = await readUser(target.id);

            expect(deleted.deletedAt).toBeInstanceOf(Date);
            expect(deleted).toMatchObject({ sessionVersion: 1, revocationVersion: 1 });
            expect(await readAudit(database, target.id, UserAuditAction.USER_DELETED)).toHaveLength(1);
            await expect
                .poll(() => readJobs(UserJobQueue.SESSION_RECONCILE, target.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed' }]);

            await expectHttpErrorResponse(http.get(profilePath).auth(token, { type: 'bearer' }), 401);

            const readerToken = await openAdminSession(testApp, uuidv7(), [Permission.USER_ACCOUNT_READ]);

            await expectHttpErrorResponse(http.get(`${path}/${target.id}`).auth(readerToken, { type: 'bearer' }), 404);
        });

        it('accepts an empty permission set without retiring the existing session', async () => {
            const actorId = uuidv7(),
                target = await seedUser(database),
                targetToken = await openUserSession(testApp, target.id, []),
                token = await openAdminSession(testApp, actorId, [Permission.USER_PERMISSION_MANAGE]);

            await http
                .put(`${path}/${target.id}/permission`)
                .auth(token, { type: 'bearer' })
                .send({ permissions: [] })
                .expect(204, '')
                .expect('Cache-Control', 'no-store');

            expect(await readUser(target.id)).toStrictEqual(target);
            expect(await readAudit(database, actorId, UserAuditAction.USER_PERMISSIONS_CHANGED)).toStrictEqual([]);
            expect(await readJobs(UserJobQueue.SESSION_RECONCILE, target.id)).toStrictEqual([]);

            await http.get(profilePath).auth(targetToken, { type: 'bearer' }).expect(200);
        });

        it.each([
            ['post', '/:id/ban', Permission.USER_ACCOUNT_BAN],
            ['post', '/:id/unban', Permission.USER_ACCOUNT_BAN],
            ['put', '/:id/permission', Permission.USER_PERMISSION_MANAGE],
        ] as const)('%s %s rejects malformed and missing targets', async (method, suffix, permission) => {
            const token = await openAdminSession(testApp, uuidv7(), [permission]);

            await expectHttpErrorResponse(
                http[method](path + suffix.replace(':id', 'invalid'))
                    .auth(token, { type: 'bearer' })
                    .set(idempotencyHeader, randomUUID())
                    .send({ permissions: [] }),
                400,
            );
            await expectHttpErrorResponse(
                http[method](path + suffix.replace(':id', uuidv7()))
                    .auth(token, { type: 'bearer' })
                    .set(idempotencyHeader, randomUUID())
                    .send({ permissions: [] }),
                404,
            );
        });

        it.each([
            { permissions: [Permission.ADMIN_ROOT], status: 400 },
            { permissions: [Permission.USER_PERMISSION_MANAGE], status: 400 },
            { permissions: ['invalid:permission'], status: 400 },
            { permissions: [Permission.USER_ACCOUNT_READ, Permission.USER_ACCOUNT_READ], status: 400 },
            { permissions: null, status: 400 },
        ])('rejects an invalid or forbidden replacement set $permissions', async ({ permissions, status }) => {
            const target = await seedUser(database),
                actorId = uuidv7(),
                token = await openAdminSession(testApp, actorId, [Permission.USER_PERMISSION_MANAGE]);

            await expectHttpErrorResponse(
                http.put(`${path}/${target.id}/permission`).auth(token, { type: 'bearer' }).send({ permissions }),
                status,
            );

            expect(await readUser(target.id)).toStrictEqual(target);
            expect(await readAudit(database, actorId, UserAuditAction.USER_PERMISSIONS_CHANGED)).toStrictEqual([]);
            expect(await readJobs(UserJobQueue.SESSION_RECONCILE, target.id)).toStrictEqual([]);
        });
    });

    describe('Profile updates', () => {
        const /**
             * Endpoint that signs the profile's avatar upload.
             */
            avatarInitiatePath = `${profilePath}/avatar/initiate`;

        it('returns the updated name from the primary and treats a repeated name as a no-op', async () => {
            const account = await seedUser(database),
                token = await openUserSession(testApp, account.id, []),
                name = 'Updated User',
                response = await http
                    .patch(profilePath)
                    .auth(token, { type: 'bearer' })
                    .send({ name: ` ${name} ` })
                    .expect(200)
                    .expect('Cache-Control', 'no-store')
                    .expect('Content-Type', /application\/json/u);

            expect(expectDataDto(response.body, ResponseUserDto)).toMatchObject({ id: account.id, name });

            const updated = await readUser(account.id);

            expect(updated).toMatchObject({ name, avatarKey: account.avatarKey });

            const replay = await http.patch(profilePath).auth(token, { type: 'bearer' }).send({ name }).expect(200);

            expect(expectDataDto(replay.body, ResponseUserDto)).toMatchObject({ id: account.id, name });
            expect(await readUser(account.id)).toStrictEqual(updated);
            expect(await readAudit(database, account.id, UserAuditAction.USER_UPDATED)).toHaveLength(1);
            expect(await readJobs(UserJobQueue.AVATAR_REPLACE, account.id)).toStrictEqual([]);
        });

        it.each([
            {},
            { name: null },
            { name: '' },
            { permissions: [] },
            { uploadToken: 'a.b.c' },
            { avatar: { sizeBytes: 4, contentType: 'image/png' } },
        ])('rejects an invalid profile patch %j without persisting changes', async (payload) => {
            const account = await seedUser(database);

            await expectHttpErrorResponse(
                http
                    .patch(profilePath)
                    .auth(await openUserSession(testApp, account.id, []), { type: 'bearer' })
                    .send(payload),
                400,
            );

            expect(await readUser(account.id)).toStrictEqual(account);
            expect(await readAudit(database, account.id, UserAuditAction.USER_UPDATED)).toStrictEqual([]);
            expect(await readJobs(UserJobQueue.AVATAR_REPLACE, account.id)).toStrictEqual([]);
        });

        it('authorizes an avatar at the inclusive size limit without requiring a profile name', async () => {
            const account = await seedUser(database),
                response = await http
                    .post(avatarInitiatePath)
                    .auth(await openUserSession(testApp, account.id, []), { type: 'bearer' })
                    .send({ avatar: { sizeBytes: AVATAR_MAX_SIZE_BYTES, contentType: 'image/png' } })
                    .expect(200)
                    .expect('Cache-Control', 'no-store'),
                plan = expectDataDto(response.body, ResponseSingleUploadInitiateDto);

            expect(plan.mode).toBe('single');
            expect(plan.request.headers).toMatchObject({ 'content-type': 'image/png', 'if-none-match': '*' });
            expect(await readUser(account.id)).toStrictEqual(account);
            expect(await readJobs(UserJobQueue.AVATAR_REPLACE, account.id)).toStrictEqual([]);
        });

        it.each([
            {},
            { avatar: { sizeBytes: 0, contentType: 'image/png' } },
            { avatar: { sizeBytes: AVATAR_MAX_SIZE_BYTES + 1, contentType: 'image/png' } },
            { avatar: { sizeBytes: 4, contentType: 'text/plain' } },
            { name: null, avatar: { sizeBytes: 4, contentType: 'image/png' } },
        ])('rejects an invalid avatar request %j', async (payload) => {
            const account = await seedUser(database);

            await expectHttpErrorResponse(
                http
                    .post(avatarInitiatePath)
                    .auth(await openUserSession(testApp, account.id, []), { type: 'bearer' })
                    .send(payload),
                400,
            );

            expect(await readUser(account.id)).toStrictEqual(account);
            expect(await readJobs(UserJobQueue.AVATAR_REPLACE, account.id)).toStrictEqual([]);
        });

        it.each(['audit', 'queue'] as const)(
            'rolls back the profile and its avatar job if the %s write fails',
            async (failure) => {
                const account = await seedUser(database),
                    token = await openUserSession(testApp, account.id, []),
                    form = { name: 'Updated User', avatar: avatarDescriptor },
                    initiation = await http
                        .post(avatarInitiatePath)
                        .auth(token, { type: 'bearer' })
                        .send(form)
                        .expect(200),
                    plan = expectDataDto(initiation.body, ResponseSingleUploadInitiateDto);

                expect((await uploadAvatar(plan.request, avatarContents)).ok).toBe(true);

                if (failure === 'audit') {
                    vi.spyOn(testApp.get<IAuditPort>(TOKEN_AUDIT_PORT), 'record').mockRejectedValueOnce(
                        new DependencyUnavailableException(),
                    );
                } else {
                    vi.spyOn(
                        testApp.get<IJobQueueWriterPort>(TOKEN_JOB_QUEUE_WRITER_PORT),
                        'enqueue',
                    ).mockRejectedValueOnce(new DependencyUnavailableException());
                }

                await expectHttpErrorResponse(
                    http
                        .patch(profilePath)
                        .auth(token, { type: 'bearer' })
                        .send({ ...form, uploadToken: plan.uploadToken }),
                    503,
                );

                expect(await readUser(account.id)).toStrictEqual(account);
                expect(await readAudit(database, account.id, UserAuditAction.USER_UPDATED)).toStrictEqual([]);
                expect(await readJobs(UserJobQueue.AVATAR_REPLACE, account.id)).toStrictEqual([]);
            },
        );

        it('rejects one of two avatar replacements that read the same account version', async () => {
            const account = await seedUser(database),
                token = await openUserSession(testApp, account.id, []),
                replacementPayloads = [];

            for (const name of ['First Update', 'Second Update']) {
                const form = { name, avatar: avatarDescriptor },
                    initiation = await http
                        .post(avatarInitiatePath)
                        .auth(token, { type: 'bearer' })
                        .send(form)
                        .expect(200),
                    plan = expectDataDto(initiation.body, ResponseSingleUploadInitiateDto);

                expect((await uploadAvatar(plan.request, avatarContents)).ok).toBe(true);

                replacementPayloads.push({ ...form, uploadToken: plan.uploadToken });
            }

            let release: () => void;

            const storage = testApp.get<IStoragePort>(TOKEN_STORAGE_PORT),
                headObject = storage.headObject.bind(storage),
                bothObjectsRead = new Promise<void>((resolve) => {
                    release = resolve;
                }),
                pendingAvatarPrefix = `pending/avatar/user/${account.id}/`,
                pendingAvatarKeys = new Set<string>();

            // Both handlers read account state before either request can write its replacement.
            vi.spyOn(storage, 'headObject').mockImplementation(async (key) => {
                const metadata = await headObject(key);

                if (key.startsWith(pendingAvatarPrefix)) {
                    pendingAvatarKeys.add(key);

                    if (pendingAvatarKeys.size === replacementPayloads.length) {
                        release();
                    }

                    await bothObjectsRead;
                }

                return metadata;
            });

            const responses = await Promise.all(
                replacementPayloads.map((payload) =>
                    http.patch(profilePath).auth(token, { type: 'bearer' }).send(payload).timeout({ deadline: 4000 }),
                ),
            );

            expect(responses.map(({ status }) => status).sort()).toStrictEqual([200, 409]);

            const accepted = responses.find(({ status }) => status === 200),
                refused = responses.find(({ status }) => status === 409);

            assert(accepted && refused);

            expect(expectErrorDto(refused.body).statusCode).toBe(409);

            const profile = expectDataDto(accepted.body, ResponseUserDto);

            expect(await readUser(account.id)).toMatchObject({ name: profile.name });
            expect(await readAudit(database, account.id, UserAuditAction.USER_UPDATED)).toHaveLength(1);
            await expect
                .poll(() => readJobs(UserJobQueue.AVATAR_REPLACE, account.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed' }]);
        });

        it('binds the signed upload to the profile form and settles one immutable avatar replacement', async () => {
            const account = await seedUser(database),
                token = await openUserSession(testApp, account.id, []),
                form = { name: 'Updated User', avatar: avatarDescriptor },
                initiation = await http
                    .post(avatarInitiatePath)
                    .auth(token, { type: 'bearer' })
                    .send(form)
                    .expect(200)
                    .expect('Cache-Control', 'no-store'),
                plan = expectDataDto(initiation.body, ResponseSingleUploadInitiateDto);

            expect(plan.mode).toBe('single');
            expect(plan.request.headers).toMatchObject({ 'content-type': 'image/png', 'if-none-match': '*' });
            expect(await readUser(account.id)).toStrictEqual(account);
            expect((await uploadAvatar(plan.request, avatarContents)).ok).toBe(true);

            const payload = { ...form, uploadToken: plan.uploadToken };

            await expectHttpErrorResponse(
                http
                    .patch(profilePath)
                    .auth(token, { type: 'bearer' })
                    .send({ ...payload, name: 'Different User' }),
                400,
            );

            expect(await readUser(account.id)).toStrictEqual(account);
            expect(await readJobs(UserJobQueue.AVATAR_REPLACE, account.id)).toStrictEqual([]);

            const response = await http
                .patch(profilePath)
                .auth(token, { type: 'bearer' })
                .send(payload)
                .expect(200)
                .expect('Cache-Control', 'no-store');

            expect(expectDataDto(response.body, ResponseUserDto)).toMatchObject({ id: account.id, name: form.name });
            await expect
                .poll(() => readJobs(UserJobQueue.AVATAR_REPLACE, account.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed' }]);

            const updated = await readUser(account.id);
            assert(updated.avatarKey);

            expect(updated.avatarKey).toMatch(new RegExp(`^avatar/user/${account.id}/`, 'u'));
            expect(await testApp.get<IStoragePort>(TOKEN_STORAGE_PORT).headObject(updated.avatarKey)).toMatchObject(
                avatarDescriptor,
            );
            expect(await readAvatarBytes(testApp, updated.avatarKey)).toStrictEqual(avatarContents);
            expect(await readAudit(database, account.id, UserAuditAction.USER_UPDATED)).toHaveLength(1);

            await expectHttpErrorResponse(http.patch(profilePath).auth(token, { type: 'bearer' }).send(payload), 409);

            expect(await readJobs(UserJobQueue.AVATAR_REPLACE, account.id)).toHaveLength(1);
        });
    });

    describe('Password and email changes', () => {
        const /**
             * Credential stored for the active-account fixture.
             */
            currentPassword = 'Current-password!123',
            /**
             * Endpoint that replaces a user's current password.
             */
            passwordPath = `${profilePath}/password`,
            /**
             * Endpoint that sends a confirmation proof to the requested address.
             */
            emailInitiatePath = `${profilePath}/email/initiate`,
            /**
             * Endpoint that consumes the proof of ownership of the new address.
             */
            emailConfirmPath = `${profilePath}/email/confirm`;

        /**
         * Seeds an active account with a known current credential.
         *
         * @returns The account and its authenticated session.
         */
        async function openActivatedUser(): Promise<{
            readonly account: typeof user.$inferSelect;
            readonly token: string;
        }> {
            const account = await seedUser(database, {
                password: await testApp.get<IHashingPort>(TOKEN_HASHING_PORT).hashPassword(currentPassword),
            });

            return { account, token: await openUserSession(testApp, account.id, []) };
        }

        it('changes the stored password and retires the previous session', async () => {
            const { account, token } = await openActivatedUser(),
                newPassword = 'Replacement-password!456';

            await http
                .patch(passwordPath)
                .auth(token, { type: 'bearer' })
                .set(idempotencyHeader, randomUUID())
                .send({ currentPassword, newPassword })
                .expect(204, '')
                .expect('Cache-Control', 'no-store');

            const changed = await readUser(account.id);
            assert(changed.password);

            const hashing = testApp.get<IHashingPort>(TOKEN_HASHING_PORT);

            expect(await hashing.verifyPassword(changed.password, newPassword)).toBe(true);
            expect(await hashing.verifyPassword(changed.password, currentPassword)).toBe(false);
            expect(changed).toMatchObject({ sessionVersion: 1, revocationVersion: 1 });
            expect(await readAudit(database, account.id, PrincipalAuditAction.PASSWORD_CHANGED)).toHaveLength(1);
            await expect
                .poll(() => readJobs(UserJobQueue.SESSION_RECONCILE, account.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed' }]);

            await expectHttpErrorResponse(http.get(profilePath).auth(token, { type: 'bearer' }), 401);
        });

        it.each([
            { currentPassword, newPassword: currentPassword },
            { currentPassword: 'Other-password!456', newPassword: 'New-password!456' },
            { currentPassword, newPassword: 'weak' },
            { currentPassword },
        ])('refuses invalid password changes without committing state or scheduling revocation', async (payload) => {
            const { account, token } = await openActivatedUser();

            await expectHttpErrorResponse(
                http
                    .patch(passwordPath)
                    .auth(token, { type: 'bearer' })
                    .set(idempotencyHeader, randomUUID())
                    .send(payload),
                400,
            );

            expect(await readUser(account.id)).toStrictEqual(account);
            expect(await readAudit(database, account.id, PrincipalAuditAction.PASSWORD_CHANGED)).toStrictEqual([]);
            expect(await readJobs(UserJobQueue.SESSION_RECONCILE, account.id)).toStrictEqual([]);
        });

        it('confirms ownership of a new address and durably notifies the original address', async () => {
            const { account, token } = await openActivatedUser(),
                sendEmail = vi.spyOn(testApp.get<IEmailerPort>(TOKEN_EMAILER_PORT), 'sendEmail').mockResolvedValue(),
                newEmail = 'changed@example.test',
                idempotencyKey = randomUUID();

            await http
                .post(emailInitiatePath)
                .auth(token, { type: 'bearer' })
                .set(idempotencyHeader, idempotencyKey)
                .send({ newEmail: ` ${newEmail} `, currentPassword })
                .expect(204, '')
                .expect('Cache-Control', 'no-store');
            await http
                .post(emailInitiatePath)
                .auth(token, { type: 'bearer' })
                .set(idempotencyHeader, idempotencyKey)
                .send({ newEmail, currentPassword })
                .expect(204, '');

            const pending = await readUser(account.id);

            expect(pending).toMatchObject({ email: account.email, pendingEmail: newEmail, sessionVersion: 0 });
            expect(await readAudit(database, account.id, PrincipalAuditAction.EMAIL_CHANGE_REQUESTED)).toHaveLength(1);
            await expect
                .poll(() => readJobs(UserJobQueue.EMAIL_CONFIRMATION, account.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed', data: { deliveryId: pending.pendingEmailRequestId } }]);

            const message = sendEmail.mock.lastCall?.[0];
            assert(message);

            expect(message.to).toBe(newEmail);

            const confirmationToken = readEmailToken(message.body);

            await expectHttpErrorResponse(
                http
                    .post(emailConfirmPath)
                    .auth(await openUserSession(testApp, uuidv7(), []), { type: 'bearer' })
                    .set(idempotencyHeader, randomUUID())
                    .send({ token: confirmationToken }),
                403,
            );

            expect(await readUser(account.id)).toStrictEqual(pending);

            await http
                .post(emailConfirmPath)
                .auth(token, { type: 'bearer' })
                .set(idempotencyHeader, randomUUID())
                .send({ token: confirmationToken })
                .expect(204, '')
                .expect('Cache-Control', 'no-store');

            expect(await readUser(account.id)).toMatchObject({
                email: newEmail,
                pendingEmail: null,
                pendingEmailRequestId: null,
                sessionVersion: 1,
                revocationVersion: 1,
            });
            expect(await readAudit(database, account.id, PrincipalAuditAction.EMAIL_CHANGED)).toHaveLength(1);

            const notifications = await database
                .select()
                .from(emailChangeNotification)
                .where(eq(emailChangeNotification.aggregateId, account.id));

            expect(notifications).toMatchObject([{ previousEmail: account.email }]);

            const [notification] = notifications;
            assert(notification);

            await expect
                .poll(() => readJobs(UserJobQueue.EMAIL_CHANGE_NOTIFICATION, account.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed', data: { deliveryId: notification.id } }]);
            expect(sendEmail).toHaveBeenCalledTimes(2);
            expect(sendEmail).toHaveBeenLastCalledWith(
                expect.objectContaining({ to: account.email }),
                expect.objectContaining({ deliveryId: notification.id }),
            );
            await expect
                .poll(() => readJobs(UserJobQueue.SESSION_RECONCILE, account.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed' }]);

            await expectHttpErrorResponse(http.get(profilePath).auth(token, { type: 'bearer' }), 401);
        });

        it.each([
            { newEmail: 'invalid', currentPassword },
            { newEmail: 'changed@example.test', currentPassword: 'Wrong-password!123' },
        ])('refuses invalid email change requests without scheduling confirmation', async (payload) => {
            const { account, token } = await openActivatedUser();

            await expectHttpErrorResponse(
                http
                    .post(emailInitiatePath)
                    .auth(token, { type: 'bearer' })
                    .set(idempotencyHeader, randomUUID())
                    .send(payload),
                400,
            );

            expect(await readUser(account.id)).toStrictEqual(account);
            expect(await readAudit(database, account.id, PrincipalAuditAction.EMAIL_CHANGE_REQUESTED)).toStrictEqual(
                [],
            );
            expect(await readJobs(UserJobQueue.EMAIL_CONFIRMATION, account.id)).toStrictEqual([]);
        });

        it('refuses a previously claimed address and a confirmation proof without a valid signature', async () => {
            const { account, token } = await openActivatedUser(),
                deletedAccount = await seedUser(database, { deletedAt: new Date() });

            await expectHttpErrorResponse(
                http
                    .post(emailInitiatePath)
                    .auth(token, { type: 'bearer' })
                    .set(idempotencyHeader, randomUUID())
                    .send({ newEmail: deletedAccount.email, currentPassword }),
                409,
            );
            await expectHttpErrorResponse(
                http
                    .post(emailConfirmPath)
                    .auth(token, { type: 'bearer' })
                    .set(idempotencyHeader, randomUUID())
                    .send({ token: 'a.b.c' }),
                400,
            );

            expect(await readUser(account.id)).toStrictEqual(account);
            expect(await readAudit(database, account.id, PrincipalAuditAction.EMAIL_CHANGE_REQUESTED)).toStrictEqual(
                [],
            );
            expect(await readAudit(database, account.id, PrincipalAuditAction.EMAIL_CHANGED)).toStrictEqual([]);
            expect(await readJobs(UserJobQueue.EMAIL_CONFIRMATION, account.id)).toStrictEqual([]);
        });
    });

    it('rejects missing and malformed idempotency headers before deletion can persist', async () => {
        const target = await seedUser(database),
            token = await openUserSession(testApp, target.id, []);

        await expectHttpErrorResponse(http.delete(profilePath).auth(token, { type: 'bearer' }), 400);
        await expectHttpErrorResponse(
            http.delete(profilePath).auth(token, { type: 'bearer' }).set(idempotencyHeader, 'invalid'),
            400,
        );

        expect(await readUser(target.id)).toStrictEqual(target);
        expect(await readAudit(database, target.id, UserAuditAction.USER_DELETED)).toStrictEqual([]);
    });
});
