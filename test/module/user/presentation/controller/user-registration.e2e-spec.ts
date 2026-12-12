/**
 * @file user-registration.e2e-spec.ts
 * @description Verifies the public User registration, avatar finalization, and activation workflow.
 */

import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { decode } from 'jsonwebtoken';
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
import { buildUserPermanentAvatarKey } from 'src/module/user/domain/user-avatar-key.util';
import { user } from 'src/module/user/infrastructure/user.schema';
import type { PostUserRegistrationInitiateDto } from 'src/module/user/presentation/dto/post-user-registration-initiate.dto';
import { UserAuditAction } from 'src/module/user/shared/user-audit';
import { AVATAR_MAX_SIZE_BYTES } from 'src/shared/domain/avatar';
import { Permission } from 'src/shared/domain/principal';
import { DependencyUnavailableException, ResourceConflictMessage } from 'src/shared/exception';
import request from 'supertest';
import {
    avatarContents,
    avatarDescriptor,
    readAvatarBytes,
    readEmailToken,
    seedUser,
    uploadAvatar,
} from 'test/module/user/presentation/controller/user-controller.fixture';
import { readAuditRecordsByAction } from 'test/shared/audit-query.util';
import { expectDataDto, expectErrorDto, type Serialized } from 'test/shared/dto-assertion.util';
import { expectHttpErrorResponse, expectRateLimitedResponse } from 'test/shared/http-assertion.util';
import { openAdminSession } from 'test/shared/session-token.fixture';
import { TestApp } from 'test/shared/test-app';
import { uuidv7 } from 'uuidv7';
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('User registration and activation', () => {
    const /**
         * Owns the production HTTP app and state cleanup for each scenario.
         */
        testApp = TestApp.registerForSuite(),
        /**
         * Endpoint that signs the initial avatar upload.
         */
        initiatePath = '/api/v1/user/registration/initiate',
        /**
         * Endpoint that commits the pending account.
         */
        registrationPath = '/api/v1/user/registration/complete',
        /**
         * Endpoint that consumes email proof and the current password.
         */
        activationPath = '/api/v1/user/activation/complete',
        /**
         * Endpoint that replaces a pending account's activation proof.
         */
        resendPath = '/api/v1/user/activation/resend',
        /**
         * Header used for replayable mutations.
         */
        idempotencyHeader = 'Idempotency-Key',
        /**
         * Maximum wait in milliseconds for a scenario's background job to settle.
         */
        jobTimeout = 5000,
        /**
         * Valid registration form shared by scenarios with isolated data.
         */
        form = {
            email: 'registration@example.test',
            name: 'Pending User',
            password: 'Registration-password!123',
            avatar: avatarDescriptor,
        } as const satisfies PostUserRegistrationInitiateDto;

    let /**
         * Sends requests to the scenario's listening Fastify server.
         */
        http: ReturnType<typeof request>,
        /**
         * Observes committed PostgreSQL state outside the request.
         */
        database: NodePgDatabase;

    /**
     * Inspects actual pg-boss jobs for the account.
     *
     * @param queue Queue owned by the workflow.
     * @param id Account identity in the job payload.
     * @returns Jobs and their settlement state.
     */
    function readJobs(queue: UserJobQueue, id: string): Promise<readonly JobWithMetadata<Job>[]> {
        return testApp.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT).findJobs<Job>(queue, { data: { aggregateId: id } });
    }

    /**
     * Requests a signed avatar upload for the current registration form.
     *
     * @returns The upload plan accepted by registration.
     */
    async function initiateRegistration(): Promise<Serialized<ResponseSingleUploadInitiateDto>> {
        const response = await http
            .post(initiatePath)
            .send(form)
            .expect(200)
            .expect('Cache-Control', 'no-store')
            .expect('Content-Type', /application\/json/u);

        return expectDataDto(response.body, ResponseSingleUploadInitiateDto);
    }

    beforeEach(async () => {
        http = request(await testApp.getUrl());
        database = testApp.get(TOKEN_DATABASE_CLIENT);
    });

    describe('Registration', () => {
        it('commits one pending account and delivers activation after a signed avatar upload and request replay', async () => {
            const sendEmail = vi.spyOn(testApp.get<IEmailerPort>(TOKEN_EMAILER_PORT), 'sendEmail').mockResolvedValue(),
                plan = await initiateRegistration();

            expect(plan.mode).toBe('single');
            expect(plan.request.headers).toMatchObject({ 'content-type': 'image/png', 'if-none-match': '*' });
            expect(await database.select().from(user)).toStrictEqual([]);
            expect(sendEmail).not.toHaveBeenCalled();
            expect((await uploadAvatar(plan.request, avatarContents)).ok).toBe(true);

            const payload = { ...form, uploadToken: plan.uploadToken };

            await expectHttpErrorResponse(http.post(registrationPath).send(payload), 400);
            await expectHttpErrorResponse(
                http.post(registrationPath).set(idempotencyHeader, 'invalid').send(payload),
                400,
            );

            expect(await database.select().from(user)).toStrictEqual([]);
            expect(await readAuditRecordsByAction(database, UserAuditAction.USER_REGISTERED)).toStrictEqual([]);

            const idempotencyKey = randomUUID();

            await http
                .post(registrationPath)
                .set(idempotencyHeader, idempotencyKey)
                .send({ ...payload, email: ` ${form.email} ` })
                .expect(204, '')
                .expect('Cache-Control', 'no-store');
            await http.post(registrationPath).set(idempotencyHeader, idempotencyKey).send(payload).expect(204, '');
            await expectHttpErrorResponse(
                http
                    .post(registrationPath)
                    .set(idempotencyHeader, idempotencyKey)
                    .send({ ...payload, name: 'Different User' }),
                409,
            );

            const accounts = await database.select().from(user),
                [account] = accounts;

            assert(account);

            expect(accounts).toHaveLength(1);
            expect(account).toMatchObject({ email: form.email, name: form.name, activationRevocationVersion: 0 });
            expect(account.activationExpiresAt).toBeInstanceOf(Date);
            assert(account.activationId);
            expect(
                await testApp.get<IHashingPort>(TOKEN_HASHING_PORT).verifyPassword(account.password, form.password),
            ).toBe(true);
            expect(await readAuditRecordsByAction(database, UserAuditAction.USER_REGISTERED)).toMatchObject([
                { targetId: account.id, actorId: null },
            ]);

            await expect
                .poll(() => readJobs(UserJobQueue.ACTIVATION, account.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed', data: { deliveryId: account.activationId } }]);
            expect(sendEmail).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ to: form.email }),
                expect.objectContaining({ deliveryId: account.activationId }),
            );
            await expect
                .poll(() => readJobs(UserJobQueue.AVATAR_FINALIZE, account.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed' }]);

            const avatarKey = buildUserPermanentAvatarKey(account.id, account.id);

            expect(
                await database.select({ avatarKey: user.avatarKey }).from(user).where(eq(user.id, account.id)),
            ).toStrictEqual([{ avatarKey }]);
            expect(await testApp.get<IStoragePort>(TOKEN_STORAGE_PORT).headObject(avatarKey)).toMatchObject(
                avatarDescriptor,
            );
            expect(await readAvatarBytes(testApp, avatarKey)).toStrictEqual(avatarContents);
            expect(await readAuditRecordsByAction(database, UserAuditAction.USER_AVATAR_FINALIZED)).toMatchObject([
                { targetId: account.id },
            ]);
        });

        it('accepts the inclusive avatar boundary and refuses a claimed email', async () => {
            const response = await http
                .post(initiatePath)
                .send({ ...form, avatar: { ...form.avatar, sizeBytes: AVATAR_MAX_SIZE_BYTES } })
                .expect(200)
                .expect('Cache-Control', 'no-store');

            expect(expectDataDto(response.body, ResponseSingleUploadInitiateDto).mode).toBe('single');

            const account = await seedUser(database, { email: form.email, deletedAt: new Date() });

            await expectHttpErrorResponse(http.post(initiatePath).send(form), 409);

            expect(await database.select().from(user)).toStrictEqual([account]);
        });

        it.each([
            { email: 'invalid' },
            { name: '' },
            { password: 'weak' },
            { avatar: null },
            { avatar: { ...form.avatar, sizeBytes: 0 } },
            { avatar: { ...form.avatar, sizeBytes: AVATAR_MAX_SIZE_BYTES + 1 } },
            { avatar: { ...form.avatar, contentType: 'text/plain' } },
            { permissions: [] },
        ])('rejects invalid registration details %j at both endpoints', async (invalidFields) => {
            const { uploadToken } = await initiateRegistration(),
                invalidForm = { ...form, ...invalidFields };

            await expectHttpErrorResponse(http.post(initiatePath).send(invalidForm), 400);
            await expectHttpErrorResponse(
                http
                    .post(registrationPath)
                    .set(idempotencyHeader, randomUUID())
                    .send({ ...invalidForm, uploadToken }),
                400,
            );

            expect(await database.select().from(user)).toStrictEqual([]);
            expect(await readAuditRecordsByAction(database, UserAuditAction.USER_REGISTERED)).toStrictEqual([]);
        });

        it('rejects a missing upload and a form changed after upload without creating an account', async () => {
            const plan = await initiateRegistration(),
                payload = { ...form, uploadToken: plan.uploadToken };

            await expectHttpErrorResponse(
                http.post(registrationPath).set(idempotencyHeader, randomUUID()).send(payload),
                400,
            );

            expect((await uploadAvatar(plan.request, avatarContents)).ok).toBe(true);

            await expectHttpErrorResponse(
                http
                    .post(registrationPath)
                    .set(idempotencyHeader, randomUUID())
                    .send({ ...payload, name: 'Different User' }),
                400,
            );

            expect(await database.select().from(user)).toStrictEqual([]);
            expect(await readAuditRecordsByAction(database, UserAuditAction.USER_REGISTERED)).toStrictEqual([]);
        });

        it('commits only one registration when distinct upload plans race for the same email', async () => {
            vi.spyOn(testApp.get<IEmailerPort>(TOKEN_EMAILER_PORT), 'sendEmail').mockResolvedValue();

            const firstPlan = await initiateRegistration(),
                secondPlan = await initiateRegistration();

            expect((await uploadAvatar(firstPlan.request, avatarContents)).ok).toBe(true);
            expect((await uploadAvatar(secondPlan.request, avatarContents)).ok).toBe(true);

            const responses = await Promise.all(
                [firstPlan, secondPlan].map(({ uploadToken }) =>
                    http
                        .post(registrationPath)
                        .set(idempotencyHeader, randomUUID())
                        .send({ ...form, uploadToken }),
                ),
            );

            expect(responses.map(({ status }) => status).sort()).toStrictEqual([204, 409]);

            const refused = responses.find(({ status }) => status === 409);
            assert(refused);

            expect(expectErrorDto(refused.body).statusCode).toBe(409);
            expect(await database.select().from(user)).toHaveLength(1);
            expect(await readAuditRecordsByAction(database, UserAuditAction.USER_REGISTERED)).toHaveLength(1);
        });

        it('returns a generic conflict when the registration identity is already claimed', async () => {
            const sendEmail = vi.spyOn(testApp.get<IEmailerPort>(TOKEN_EMAILER_PORT), 'sendEmail').mockResolvedValue(),
                plan = await initiateRegistration(),
                claims = decode(plan.uploadToken);

            assert(claims && typeof claims !== 'string' && claims.sub);

            expect((await uploadAvatar(plan.request, avatarContents)).ok).toBe(true);

            const account = await seedUser(database, { id: claims.sub, email: 'claimed-identity@example.test' }),
                { error } = await expectHttpErrorResponse(
                    http
                        .post(registrationPath)
                        .set(idempotencyHeader, randomUUID())
                        .send({ ...form, uploadToken: plan.uploadToken }),
                    409,
                );

            expect(error.message).toStrictEqual([ResourceConflictMessage.DEFAULT]);
            expect(await database.select().from(user)).toStrictEqual([account]);
            expect(await readAuditRecordsByAction(database, UserAuditAction.USER_REGISTERED)).toStrictEqual([]);
            expect(await readJobs(UserJobQueue.ACTIVATION, account.id)).toStrictEqual([]);
            expect(await readJobs(UserJobQueue.AVATAR_FINALIZE, account.id)).toStrictEqual([]);
            expect(sendEmail).not.toHaveBeenCalled();
        });

        it.each(['audit', 'queue'] as const)(
            'rolls back the pending account if the %s write fails',
            async (failure) => {
                const plan = await initiateRegistration();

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
                        .post(registrationPath)
                        .set(idempotencyHeader, randomUUID())
                        .send({ ...form, uploadToken: plan.uploadToken }),
                    503,
                );

                expect(await database.select().from(user)).toStrictEqual([]);
                expect(await readAuditRecordsByAction(database, UserAuditAction.USER_REGISTERED)).toStrictEqual([]);
                expect(
                    await testApp.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT).findJobs(UserJobQueue.ACTIVATION),
                ).toStrictEqual([]);
                expect(
                    await testApp.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT).findJobs(UserJobQueue.AVATAR_FINALIZE),
                ).toStrictEqual([]);
            },
        );
    });

    describe('Activation', () => {
        /**
         * Obtains a fresh signed activation proof using the actual resend and delivery workflow.
         *
         * @returns The pending account ID and the proof delivered to its email address.
         */
        async function requestActivationProof(): Promise<{ readonly id: string; readonly token: string }> {
            const sendEmail = vi.spyOn(testApp.get<IEmailerPort>(TOKEN_EMAILER_PORT), 'sendEmail').mockResolvedValue(),
                account = await seedUser(database, {
                    password: await testApp.get<IHashingPort>(TOKEN_HASHING_PORT).hashPassword(form.password),
                    activationId: randomUUID(),
                    activationExpiresAt: new Date(Date.now() + 60_000),
                    activationRevocationVersion: 0,
                });

            await http
                .post(resendPath)
                .set(idempotencyHeader, randomUUID())
                .send({ email: account.email })
                .expect(204, '');
            await expect
                .poll(() => readJobs(UserJobQueue.ACTIVATION, account.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed' }]);

            const message = sendEmail.mock.lastCall?.[0];
            assert(message);

            return { id: account.id, token: readEmailToken(message.body) };
        }

        it('rotates the emailed proof, rejects the old proof, and activates once with the current password', async () => {
            const sendEmail = vi.spyOn(testApp.get<IEmailerPort>(TOKEN_EMAILER_PORT), 'sendEmail').mockResolvedValue(),
                plan = await initiateRegistration();

            expect((await uploadAvatar(plan.request, avatarContents)).ok).toBe(true);

            await http
                .post(registrationPath)
                .set(idempotencyHeader, randomUUID())
                .send({ ...form, uploadToken: plan.uploadToken })
                .expect(204, '');

            const [account] = await database.select().from(user).where(eq(user.email, form.email));
            assert(account?.activationId);

            await expect
                .poll(() => readJobs(UserJobQueue.ACTIVATION, account.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed', data: { deliveryId: account.activationId } }]);

            const firstEmail = sendEmail.mock.lastCall?.[0];
            assert(firstEmail);

            await http
                .post(resendPath)
                .set(idempotencyHeader, randomUUID())
                .send({ email: ` ${form.email} ` })
                .expect(204, '')
                .expect('Cache-Control', 'no-store');

            const [pending] = await database.select().from(user).where(eq(user.id, account.id));
            assert(pending?.activationId);

            expect(pending.activationId).not.toBe(account.activationId);
            expect(await readAuditRecordsByAction(database, UserAuditAction.USER_ACTIVATION_REQUESTED)).toMatchObject([
                { targetId: account.id, detail: { deliveryId: pending.activationId } },
            ]);
            await expect
                .poll(
                    async () => {
                        const jobs = await readJobs(UserJobQueue.ACTIVATION, account.id);

                        return jobs.find(({ data }) => data.deliveryId === pending.activationId)?.state;
                    },
                    { timeout: jobTimeout },
                )
                .toBe('completed');

            const secondEmail = sendEmail.mock.lastCall?.[0];
            assert(secondEmail);

            expect(secondEmail.to).toBe(form.email);
            expect(sendEmail).toHaveBeenCalledTimes(2);

            await expectHttpErrorResponse(
                http
                    .post(activationPath)
                    .set(idempotencyHeader, randomUUID())
                    .send({ token: readEmailToken(firstEmail.body), password: form.password }),
                400,
            );

            const payload = { token: readEmailToken(secondEmail.body), password: form.password };

            await expectHttpErrorResponse(http.post(activationPath).send(payload), 400);
            await expectHttpErrorResponse(
                http.post(activationPath).set(idempotencyHeader, 'invalid').send(payload),
                400,
            );
            await expectHttpErrorResponse(
                http
                    .post(activationPath)
                    .set(idempotencyHeader, randomUUID())
                    .send({ ...payload, password: 'Wrong-password!456' }),
                400,
            );

            expect(
                await database.select({ activationId: user.activationId }).from(user).where(eq(user.id, account.id)),
            ).toStrictEqual([{ activationId: pending.activationId }]);
            expect(await readAuditRecordsByAction(database, UserAuditAction.USER_ACTIVATED)).toStrictEqual([]);

            const idempotencyKey = randomUUID();

            await http
                .post(activationPath)
                .set(idempotencyHeader, idempotencyKey)
                .send(payload)
                .expect(204, '')
                .expect('Cache-Control', 'no-store');
            await http.post(activationPath).set(idempotencyHeader, idempotencyKey).send(payload).expect(204, '');

            expect(await database.select().from(user).where(eq(user.id, account.id))).toMatchObject([
                { activationId: null, activationExpiresAt: null, activationRevocationVersion: null },
            ]);
            expect(await readAuditRecordsByAction(database, UserAuditAction.USER_ACTIVATED)).toMatchObject([
                { targetId: account.id, actorId: null },
            ]);

            await expectHttpErrorResponse(
                http.post(activationPath).set(idempotencyHeader, randomUUID()).send(payload),
                409,
            );
        });

        it('rejects valid activation proof after an administrator bans the pending account', async () => {
            const { id, token } = await requestActivationProof();

            await http
                .post(`/api/v1/user/${id}/ban`)
                .auth(await openAdminSession(testApp, uuidv7(), [Permission.USER_ACCOUNT_BAN]), { type: 'bearer' })
                .expect(204, '');

            const banned = await database.select().from(user).where(eq(user.id, id));

            await expectHttpErrorResponse(
                http.post(activationPath).set(idempotencyHeader, randomUUID()).send({ token, password: form.password }),
                403,
            );

            expect(await database.select().from(user).where(eq(user.id, id))).toStrictEqual(banned);
            expect(await readAuditRecordsByAction(database, UserAuditAction.USER_ACTIVATION_FAILED)).toMatchObject([
                { targetId: id },
            ]);
            expect(await readAuditRecordsByAction(database, UserAuditAction.USER_ACTIVATED)).toStrictEqual([]);
        });

        it('rolls back activation on audit failure and lets the same logical request retry', async () => {
            const { id, token } = await requestActivationProof(),
                pending = await database.select().from(user).where(eq(user.id, id)),
                payload = { token, password: form.password },
                idempotencyKey = randomUUID();

            vi.spyOn(testApp.get<IAuditPort>(TOKEN_AUDIT_PORT), 'record').mockRejectedValueOnce(
                new DependencyUnavailableException(),
            );

            await expectHttpErrorResponse(
                http.post(activationPath).set(idempotencyHeader, idempotencyKey).send(payload),
                503,
            );

            expect(await database.select().from(user).where(eq(user.id, id))).toStrictEqual(pending);
            expect(await readAuditRecordsByAction(database, UserAuditAction.USER_ACTIVATED)).toStrictEqual([]);

            await http.post(activationPath).set(idempotencyHeader, idempotencyKey).send(payload).expect(204, '');

            expect(
                await database.select({ activationId: user.activationId }).from(user).where(eq(user.id, id)),
            ).toStrictEqual([{ activationId: null }]);
            expect(await readAuditRecordsByAction(database, UserAuditAction.USER_ACTIVATED)).toMatchObject([
                { targetId: id },
            ]);
        });

        it('activates only once when concurrent requests use distinct idempotency keys', async () => {
            const { id, token } = await requestActivationProof(),
                payload = { token, password: form.password },
                responses = await Promise.all(
                    [randomUUID(), randomUUID()].map((key) =>
                        http.post(activationPath).set(idempotencyHeader, key).send(payload),
                    ),
                );

            expect(responses.map(({ status }) => status).sort()).toStrictEqual([204, 409]);

            const refused = responses.find(({ status }) => status === 409);
            assert(refused);

            expect(expectErrorDto(refused.body).statusCode).toBe(409);
            expect(
                await database.select({ activationId: user.activationId }).from(user).where(eq(user.id, id)),
            ).toStrictEqual([{ activationId: null }]);
            expect(await readAuditRecordsByAction(database, UserAuditAction.USER_ACTIVATED)).toMatchObject([
                { targetId: id },
            ]);
        });

        it.each([
            [activationPath, { password: form.password }],
            [activationPath, { token: 'invalid-token', password: form.password }],
            [resendPath, { email: 'invalid' }],
            [resendPath, {}],
        ] as const)('rejects invalid activation input at %s: %j', async (path, payload) => {
            await expectHttpErrorResponse(http.post(path).set(idempotencyHeader, randomUUID()).send(payload), 400);

            expect(await readAuditRecordsByAction(database, UserAuditAction.USER_ACTIVATED)).toStrictEqual([]);
            expect(await readAuditRecordsByAction(database, UserAuditAction.USER_ACTIVATION_REQUESTED)).toStrictEqual(
                [],
            );
        });

        it('uses the same resend response for missing, active, and banned accounts without scheduling delivery', async () => {
            const active = await seedUser(database),
                banned = await seedUser(database, {
                    isBanned: true,
                    activationId: randomUUID(),
                    activationExpiresAt: new Date(Date.now() + 60_000),
                    activationRevocationVersion: 0,
                });

            for (const email of ['missing@example.test', active.email, banned.email]) {
                await http
                    .post(resendPath)
                    .set(idempotencyHeader, randomUUID())
                    .send({ email })
                    .expect(204, '')
                    .expect('Cache-Control', 'no-store');
            }

            expect(await database.select().from(user)).toEqual(expect.arrayContaining([active, banned]));
            expect(await readAuditRecordsByAction(database, UserAuditAction.USER_ACTIVATION_REQUESTED)).toStrictEqual(
                [],
            );
            expect(
                await readAuditRecordsByAction(database, UserAuditAction.USER_ACTIVATION_RESEND_FAILED),
            ).toMatchObject([{ targetId: banned.id }]);
            expect(await testApp.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT).findJobs(UserJobQueue.ACTIVATION)).toStrictEqual(
                [],
            );
        });

        it('rate-limits an immediate resend to the same trimmed email target', async () => {
            await http
                .post(resendPath)
                .set(idempotencyHeader, randomUUID())
                .send({ email: form.email })
                .expect(204, '');

            await expectRateLimitedResponse(
                http
                    .post(resendPath)
                    .set(idempotencyHeader, randomUUID())
                    .send({ email: ` ${form.email} ` }),
            );

            expect(await readAuditRecordsByAction(database, UserAuditAction.USER_ACTIVATION_REQUESTED)).toStrictEqual(
                [],
            );
        });
    });

    it('rejects a resend without an idempotency header', async () => {
        await expectHttpErrorResponse(http.post(resendPath).send({ email: form.email }), 400);

        expect(await readAuditRecordsByAction(database, UserAuditAction.USER_ACTIVATION_REQUESTED)).toStrictEqual([]);
    });

    it('rejects a resend with a malformed idempotency header', async () => {
        await expectHttpErrorResponse(
            http.post(resendPath).set(idempotencyHeader, 'invalid').send({ email: form.email }),
            400,
        );

        expect(await readAuditRecordsByAction(database, UserAuditAction.USER_ACTIVATION_REQUESTED)).toStrictEqual([]);
    });
});
