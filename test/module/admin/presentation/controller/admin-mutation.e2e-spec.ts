/**
 * @file admin-mutation.e2e-spec.ts
 * @description Verifies the Admin mutation endpoints and their committed account, audit, and job effects.
 */

import type { ValueProvider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { JobWithMetadata, PgBoss } from 'pg-boss';
import { ENV, Environment, validateConfig } from 'src/core/config';
import { TOKEN_DATABASE_CLIENT } from 'src/core/database';
import { TOKEN_EMAILER_PORT, type IEmailerPort } from 'src/core/email';
import { ResponseSingleUploadInitiateDto } from 'src/core/http';
import { TOKEN_JOB_QUEUE_WRITER_PORT, type IJobQueueWriterPort, type Job } from 'src/core/job-queue';
import { TOKEN_JOB_QUEUE_CLIENT } from 'src/core/job-queue/job-queue-client.token';
import { audit, TOKEN_AUDIT_PORT, type IAuditPort } from 'src/core/observability/audit';
import { TOKEN_HASHING_PORT, type IHashingPort } from 'src/core/security/hashing';
import { TOKEN_STORAGE_PORT, type IStoragePort } from 'src/core/storage';
import {
    buildAdminPendingAvatarKey,
    buildAdminPermanentAvatarKey,
} from 'src/module/admin/domain/admin-avatar-key.util';
import { AdminJobQueue } from 'src/module/admin/domain/job/admin-job-queue.enum';
import { admin, emailChangeNotification } from 'src/module/admin/infrastructure/admin.schema';
import { ResponseAdminDto } from 'src/module/admin/presentation/dto/response-admin.dto';
import { AdminAuditAction } from 'src/module/admin/shared/admin-audit';
import { ResponseTokensDto } from 'src/module/auth/presentation/dto/response-tokens.dto';
import { AVATAR_MAX_SIZE_BYTES } from 'src/shared/domain/avatar';
import { getHoldablePermissions, Permission, PrincipalAuditAction, PrincipalType } from 'src/shared/domain/principal';
import { DependencyUnavailableException, ExceptionKind, ResourceConflictException } from 'src/shared/exception';
import request from 'supertest';
import { seedAdmin } from 'test/module/admin/presentation/controller/admin-controller.fixture';
import { readAudit } from 'test/shared/audit-query.util';
import { expectDataDto, expectErrorDto } from 'test/shared/dto-assertion.util';
import { expectHttpErrorResponse } from 'test/shared/http-assertion.util';
import { openAdminSession, openUserSession } from 'test/shared/session-token.fixture';
import { TestApp } from 'test/shared/test-app';
import { uuidv7 } from 'uuidv7';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('Admin HTTP mutations', () => {
    const /**
         * Owns the production HTTP app and state cleanup for each scenario.
         */
        testApp = TestApp.registerForSuite(),
        /**
         * Production base path for the Admin API.
         */
        path = '/api/v1/admin',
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
     * Seeds an activated account with a permanent avatar reference.
     *
     * @param passwordHash Stored credential for the scenario.
     * @returns The committed active account.
     */
    function seedActivatedAdmin(passwordHash = 'fixture-hash'): Promise<typeof admin.$inferSelect> {
        const id = uuidv7();

        return seedAdmin(database, {
            id,
            password: passwordHash,
            avatarKey: buildAdminPermanentAvatarKey(id, randomUUID()),
        });
    }

    /**
     * Reads the committed state of a scenario-owned admin.
     *
     * @param id Account identity.
     * @returns The admin row, including soft-deleted state.
     */
    async function readAdmin(id: string): Promise<typeof admin.$inferSelect> {
        const [account] = await database.select().from(admin).where(eq(admin.id, id));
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
    function readJobs(queue: AdminJobQueue, id: string): Promise<readonly JobWithMetadata<Job>[]> {
        return testApp.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT).findJobs<Job>(queue, { data: { aggregateId: id } });
    }

    /**
     * Extracts the workflow proof sent by the production email handler.
     *
     * @param html Captured outbound email.
     * @returns The invitation or confirmation JWT from the client link.
     */
    function readEmailToken(html: string): string {
        const link = /href="([^"]+)"/u.exec(html)?.[1];
        assert(link);

        const token = new URL(link.replaceAll('&amp;', '&')).searchParams.get('token');
        assert(token);

        return token;
    }

    /**
     * Sends fixture contents using the exact URL and headers supplied by the signed upload plan.
     *
     * @param uploadRequest Signed request returned by the endpoint.
     * @param body Fixture contents to send to storage.
     * @returns The storage service response.
     */
    function uploadAvatar(
        uploadRequest: Pick<ResponseSingleUploadInitiateDto['request'], 'url' | 'headers'>,
        body: string,
    ): Promise<Response> {
        return fetch(uploadRequest.url, { method: 'PUT', headers: uploadRequest.headers, body });
    }

    beforeEach(async () => {
        http = request(await testApp.getUrl());
        database = testApp.get(TOKEN_DATABASE_CLIENT);
    });

    describe('Access policies', () => {
        it.each([
            ['delete', '/:id'],
            ['post', '/invite'],
            ['post', '/:id/re-invite'],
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
            ['patch', '/me'],
            ['patch', '/me/password'],
            ['post', '/me/avatar/initiate'],
            ['post', '/me/email/initiate'],
            ['post', '/me/email/confirm'],
        ] as const)('%s %s requires an admin session', async (method, suffix) => {
            const url = path + suffix;

            await expectHttpErrorResponse(http[method](url), 401);
            await expectHttpErrorResponse(
                http[method](url).auth(await openUserSession(testApp, uuidv7(), []), { type: 'bearer' }),
                403,
            );
        });
    });

    describe('Administration', () => {
        it('bans and unbans once without reviving the pre-ban session', async () => {
            const actorId = uuidv7(),
                token = await openAdminSession(testApp, actorId, [Permission.ADMIN_ACCOUNT_BAN]),
                target = await seedActivatedAdmin(),
                targetToken = await openAdminSession(testApp, target.id, []),
                targetPath = `${path}/${target.id}`,
                banPath = `${targetPath}/ban`;

            await http
                .post(banPath)
                .auth(token, { type: 'bearer' })
                .expect(204, '')
                .expect('Cache-Control', 'no-store');
            await http.post(banPath).auth(token, { type: 'bearer' }).expect(204, '');

            expect(await readAdmin(target.id)).toMatchObject({
                isBanned: true,
                sessionVersion: 1,
                revocationVersion: 1,
            });
            expect(await readAudit(database, actorId, AdminAuditAction.ADMIN_BANNED)).toMatchObject([
                { targetId: target.id },
            ]);
            await expect
                .poll(() => readJobs(AdminJobQueue.SESSION_RECONCILE, target.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed' }]);

            const unbanPath = `${targetPath}/unban`;

            await http
                .post(unbanPath)
                .auth(token, { type: 'bearer' })
                .expect(204, '')
                .expect('Cache-Control', 'no-store');
            await http.post(unbanPath).auth(token, { type: 'bearer' }).expect(204, '');

            expect(await readAdmin(target.id)).toMatchObject({
                isBanned: false,
                sessionVersion: 1,
                revocationVersion: 1,
            });
            expect(await readAudit(database, actorId, AdminAuditAction.ADMIN_UNBANNED)).toMatchObject([
                { targetId: target.id },
            ]);

            await expectHttpErrorResponse(http.get(profilePath).auth(targetToken, { type: 'bearer' }), 401);
        });

        it('soft-deletes one account once and retires its existing session', async () => {
            const actorId = uuidv7(),
                token = await openAdminSession(testApp, actorId, [
                    Permission.ADMIN_ACCOUNT_DELETE,
                    Permission.ADMIN_ACCOUNT_READ,
                ]),
                target = await seedActivatedAdmin(),
                targetToken = await openAdminSession(testApp, target.id, []),
                url = `${path}/${target.id}`,
                idempotencyKey = randomUUID();

            await http
                .delete(url)
                .auth(token, { type: 'bearer' })
                .set(idempotencyHeader, idempotencyKey)
                .expect(204, '')
                .expect('Cache-Control', 'no-store');
            await http
                .delete(url)
                .auth(token, { type: 'bearer' })
                .set(idempotencyHeader, idempotencyKey)
                .expect(204, '');

            const deleted = await readAdmin(target.id);

            expect(deleted.deletedAt).toBeInstanceOf(Date);
            expect(deleted).toMatchObject({ sessionVersion: 1, revocationVersion: 1 });
            expect(await readAudit(database, actorId, AdminAuditAction.ADMIN_DELETED)).toMatchObject([
                { targetId: target.id },
            ]);
            await expect
                .poll(() => readJobs(AdminJobQueue.SESSION_RECONCILE, target.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed' }]);

            await expectHttpErrorResponse(http.get(url).auth(token, { type: 'bearer' }), 404);
            await expectHttpErrorResponse(http.get(profilePath).auth(targetToken, { type: 'bearer' }), 401);
        });

        it('replaces permissions, retiring access without advancing the refresh revocation floor', async () => {
            const actorId = uuidv7(),
                token = await openAdminSession(testApp, actorId, [Permission.ADMIN_PERMISSION_MANAGE]),
                target = await seedAdmin(database, {
                    password: 'fixture-hash',
                    permissions: [Permission.ADMIN_ACCOUNT_BAN],
                }),
                targetToken = await openAdminSession(testApp, target.id, target.permissions),
                url = `${path}/${target.id}/permission`,
                payload = { permissions: [Permission.ADMIN_ACCOUNT_READ] } as const;

            await http
                .put(url)
                .auth(token, { type: 'bearer' })
                .send(payload)
                .expect(204, '')
                .expect('Cache-Control', 'no-store');
            await http.put(url).auth(token, { type: 'bearer' }).send(payload).expect(204, '');

            expect(await readAdmin(target.id)).toMatchObject({ ...payload, sessionVersion: 1, revocationVersion: 0 });
            expect(await readAudit(database, actorId, AdminAuditAction.ADMIN_PERMISSIONS_CHANGED)).toMatchObject([
                { targetId: target.id },
            ]);
            await expect
                .poll(() => readJobs(AdminJobQueue.SESSION_RECONCILE, target.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed' }]);

            await expectHttpErrorResponse(http.get(profilePath).auth(targetToken, { type: 'bearer' }), 401);

            await http.put(url).auth(token, { type: 'bearer' }).send({ permissions: [] }).expect(204, '');

            expect(await readAdmin(target.id)).toMatchObject({
                permissions: [],
                sessionVersion: 2,
                revocationVersion: 0,
            });
        });

        it.each([
            ['delete', '/:id', Permission.ADMIN_ACCOUNT_DELETE],
            ['post', '/:id/ban', Permission.ADMIN_ACCOUNT_BAN],
            ['post', '/:id/unban', Permission.ADMIN_ACCOUNT_BAN],
            ['post', '/:id/re-invite', Permission.ADMIN_ACCOUNT_INVITE],
            ['put', '/:id/permission', Permission.ADMIN_PERMISSION_MANAGE],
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
            { permissions: [Permission.ADMIN_ROOT], status: 403 },
            { permissions: [Permission.ADMIN_PERMISSION_MANAGE], status: 403 },
            { permissions: ['invalid:permission'], status: 400 },
            { permissions: [Permission.ADMIN_ACCOUNT_READ, Permission.ADMIN_ACCOUNT_READ], status: 400 },
            { permissions: null, status: 400 },
        ])('rejects an invalid or forbidden replacement set $permissions', async ({ permissions, status }) => {
            const target = await seedAdmin(database),
                actorId = uuidv7();

            await expectHttpErrorResponse(
                http
                    .put(`${path}/${target.id}/permission`)
                    .auth(await openAdminSession(testApp, actorId, [Permission.ADMIN_PERMISSION_MANAGE]), {
                        type: 'bearer',
                    })
                    .send({ permissions }),
                status,
            );

            expect(await readAdmin(target.id)).toStrictEqual(target);
            expect(await readAudit(database, actorId, AdminAuditAction.ADMIN_PERMISSIONS_CHANGED)).toStrictEqual([]);
            expect(await readJobs(AdminJobQueue.SESSION_RECONCILE, target.id)).toStrictEqual([]);
        });

        it.each([
            { permissions: [], self: true },
            { permissions: [Permission.ADMIN_ROOT], self: false },
            { permissions: [Permission.ADMIN_PERMISSION_MANAGE], self: false },
        ])(
            'enforces the ban hierarchy for target permissions $permissions and self=$self',
            async ({ permissions, self }) => {
                const target = await seedAdmin(database, { permissions }),
                    actorId = self ? target.id : uuidv7();

                await expectHttpErrorResponse(
                    http
                        .post(`${path}/${target.id}/ban`)
                        .auth(await openAdminSession(testApp, actorId, [Permission.ADMIN_ACCOUNT_BAN]), {
                            type: 'bearer',
                        }),
                    403,
                );

                expect(await readAdmin(target.id)).toStrictEqual(target);
                expect(await readAudit(database, actorId, AdminAuditAction.ADMIN_ADMINISTRATION_DENIED)).toMatchObject([
                    { targetId: target.id },
                ]);
                expect(await readJobs(AdminJobQueue.SESSION_RECONCILE, target.id)).toStrictEqual([]);
            },
        );

        it('allows root to appoint and dismiss a permission manager', async () => {
            const permissions = [Permission.ADMIN_ROOT, Permission.ADMIN_PERMISSION_MANAGE],
                root = await seedAdmin(database, { permissions }),
                target = await seedAdmin(database),
                token = await openAdminSession(testApp, root.id, permissions),
                url = `${path}/${target.id}/permission`,
                managerPermissions = [Permission.ADMIN_PERMISSION_MANAGE] as const;

            await http
                .put(url)
                .auth(token, { type: 'bearer' })
                .send({ permissions: managerPermissions })
                .expect(204, '');

            expect((await readAdmin(target.id)).permissions).toStrictEqual(managerPermissions);

            await http.put(url).auth(token, { type: 'bearer' }).send({ permissions: [] }).expect(204, '');

            expect((await readAdmin(target.id)).permissions).toStrictEqual([]);
        });
    });

    describe('Invitations and activation', () => {
        const /**
             * Credential submitted during public account activation.
             */
            password = 'Admin-avatar!Test123',
            /**
             * Descriptor for the four-byte fixture uploaded through the signed URL.
             */
            avatar = { sizeBytes: 4, contentType: 'image/png' } as const,
            /**
             * Four bytes uploaded using the activation plan.
             */
            avatarContents = 'test',
            /**
             * Endpoint that creates an invitation and schedules its delivery.
             */
            invitePath = `${path}/invite`,
            /**
             * Endpoint that issues a signed activation upload.
             */
            activationInitiatePath = `${path}/activation/initiate`,
            /**
             * Endpoint that consumes the invitation and upload proofs.
             */
            activationCompletePath = `${path}/activation/complete`;

        /**
         * Observes delivery requests at the external email provider boundary.
         */
        let sendEmail: Mock<IEmailerPort['sendEmail']>;

        /**
         * Invites an admin through HTTP and obtains the proof produced by its worker.
         *
         * @returns The invited account and the delivered proof.
         */
        async function inviteAdmin(): Promise<{
            readonly account: typeof admin.$inferSelect;
            readonly token: string;
        }> {
            const email = `${uuidv7()}@example.test`;

            await http
                .post(invitePath)
                .auth(await openAdminSession(testApp, uuidv7(), [Permission.ADMIN_ACCOUNT_INVITE]), { type: 'bearer' })
                .set(idempotencyHeader, randomUUID())
                .send({ email, name: 'Invited Admin' })
                .expect(204, '');

            const [account] = await database.select().from(admin).where(eq(admin.email, email));
            assert(account);

            await expect
                .poll(() => readJobs(AdminJobQueue.INVITE, account.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed' }]);

            const message = sendEmail.mock.lastCall?.[0];
            assert(message);

            expect(message.to).toBe(email);

            return { account, token: readEmailToken(message.body) };
        }

        beforeEach(() => {
            sendEmail = vi.fn<IEmailerPort['sendEmail']>().mockResolvedValue(undefined);
            vi.spyOn(testApp.get<IEmailerPort>(TOKEN_EMAILER_PORT), 'sendEmail').mockImplementation(sendEmail);
        });

        describe('Initial root provisioning', () => {
            /**
             * Exercises Unicode persistence and HTML escaping in the invitation.
             */
            const rootName = "İpek O'Neil";

            /**
             * Enables provisioning for a scenario instance using disposable test configuration.
             *
             * @param email Address supplied to the provisioning handler
             * @returns The scenario's ConfigService override
             */
            function rootConfigOverride(email: string): ValueProvider<ConfigService> {
                return {
                    provide: ConfigService,
                    useValue: new ConfigService({
                        ...validateConfig(process.env),
                        [ENV.NODE_ENV]: Environment.DEVELOPMENT,
                        [ENV.INITIAL_ROOT_EMAIL]: email,
                        [ENV.INITIAL_ROOT_NAME]: rootName,
                    }),
                };
            }

            /**
             * Boots API instances with the same configured address and awaits their shutdown.
             *
             * @param email Address that the API instances receive at startup
             * @param count Number of API instances to start together
             */
            async function startRootInstances(email: string, count = 1) {
                for (const result of await Promise.allSettled(
                    Array.from({ length: count }, async () => {
                        const instance = await TestApp.startSecondApp({
                            overrides: [
                                rootConfigOverride(email),
                                { provide: TOKEN_EMAILER_PORT, useValue: { sendEmail } satisfies IEmailerPort },
                            ],
                        });

                        try {
                            await request(await instance.getUrl())
                                .get('/api/health/live')
                                .expect(204, '');
                        } finally {
                            await instance.close();
                        }
                    }),
                )) {
                    if (result.status === 'rejected') {
                        throw result.reason;
                    }
                }
            }

            /**
             * Uses the delivered root invitation to prepare an activation with its uploaded avatar.
             *
             * @param email Address used to start provisioning
             * @returns The posted activation form and its upload proof
             */
            async function prepareRootActivation(email: string): Promise<{
                readonly token: string;
                readonly password: string;
                readonly avatar: typeof avatar;
                readonly uploadToken: string;
            }> {
                await expect
                    .poll(() => sendEmail.mock.calls.some(([message]) => message.to === email), {
                        timeout: jobTimeout,
                    })
                    .toBe(true);

                const message = sendEmail.mock.calls.find(([payload]) => payload.to === email)?.[0];
                assert(message);

                expect(message.body).toContain('İpek O&#39;Neil');

                const form = { token: readEmailToken(message.body), password, avatar },
                    response = await http
                        .post(activationInitiatePath)
                        .send(form)
                        .expect(200)
                        .expect('Cache-Control', 'no-store'),
                    plan = expectDataDto(response.body, ResponseSingleUploadInitiateDto);

                expect((await uploadAvatar(plan.request, avatarContents)).ok).toBe(true);

                return { ...form, uploadToken: plan.uploadToken };
            }

            it('provisions a single pending root across concurrent startups and enables login after activation', async () => {
                const email = 'initial-root@example.test';

                await startRootInstances(email, 2);

                const accounts = await database.select().from(admin),
                    rootPermissions = getHoldablePermissions(PrincipalType.ADMIN);

                expect(accounts).toMatchObject([
                    { email, name: rootName, password: null, permissions: rootPermissions },
                ]);

                const [account] = accounts;
                assert(account);

                const loginPath = '/api/v1/auth/admin/login';

                await expectHttpErrorResponse(
                    http.post(loginPath).set(idempotencyHeader, randomUUID()).send({ email, password }),
                    401,
                );

                await http
                    .post(activationCompletePath)
                    .set(idempotencyHeader, randomUUID())
                    .send(await prepareRootActivation(email))
                    .expect(204, '')
                    .expect('Cache-Control', 'no-store');

                const response = await http
                        .post(loginPath)
                        .set(idempotencyHeader, randomUUID())
                        .send({ email, password })
                        .expect(200)
                        .expect('Cache-Control', 'no-store'),
                    { accessToken } = expectDataDto(response.body, ResponseTokensDto),
                    profile = await http.get(profilePath).auth(accessToken, { type: 'bearer' }).expect(200);

                expect(expectDataDto(profile.body, ResponseAdminDto)).toMatchObject({
                    id: account.id,
                    email,
                    name: rootName,
                    permissions: rootPermissions,
                });

                await startRootInstances(email);

                expect(
                    await testApp.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT).findJobs<Job>(AdminJobQueue.INVITE),
                ).toMatchObject([
                    { state: 'completed', data: { aggregateId: account.id, deliveryId: account.inviteId } },
                ]);
                expect(sendEmail).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({ to: email }),
                    expect.objectContaining({ deliveryId: account.inviteId }),
                );
                expect(await readAdmin(account.id)).toMatchObject({
                    email,
                    name: rootName,
                    inviteId: null,
                    permissions: rootPermissions,
                });

                const actions = await database.select().from(audit).where(eq(audit.targetId, account.id));
                for (const action of [AdminAuditAction.ADMIN_CREATED, AdminAuditAction.ADMIN_ACTIVATED]) {
                    expect(actions.filter((entry) => entry.action === action)).toMatchObject([{ detail: null }]);
                }
            });

            it('refuses to replace the pending root invitation through the ordinary re-invite endpoint', async () => {
                const email = 'protected-root@example.test',
                    actor = await seedAdmin(database, { permissions: [Permission.ADMIN_ACCOUNT_INVITE] });

                await startRootInstances(email);

                const [account] = await database.select().from(admin).where(eq(admin.email, email));
                assert(account);

                await expectHttpErrorResponse(
                    http
                        .post(`${path}/${account.id}/re-invite`)
                        .auth(await openAdminSession(testApp, actor.id, actor.permissions), { type: 'bearer' })
                        .set(idempotencyHeader, randomUUID()),
                    403,
                );

                expect(await readAdmin(account.id)).toStrictEqual(account);
                expect(await readJobs(AdminJobQueue.INVITE, account.id)).toMatchObject([
                    { data: { deliveryId: account.inviteId } },
                ]);
                expect(await readAudit(database, actor.id, AdminAuditAction.ADMIN_ADMINISTRATION_DENIED)).toMatchObject(
                    [{ targetId: account.id }],
                );
            });

            it.each([
                { password: null, permissions: [] },
                { password: 'fixture-hash', permissions: [Permission.ADMIN_ACCOUNT_INVITE] },
                { deletedAt: new Date('2026-10-07T08:00:00Z'), permissions: [] },
            ])('leaves a registered address untouched when its account has state %j', async (state) => {
                const account = await seedAdmin(database, { ...state, email: 'registered-root@example.test' });

                await startRootInstances(account.email);

                expect(await database.select().from(admin)).toStrictEqual([account]);
                expect(await testApp.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT).findJobs(AdminJobQueue.INVITE)).toStrictEqual(
                    [],
                );
                expect(sendEmail).not.toHaveBeenCalled();
                expect(
                    await database.select().from(audit).where(eq(audit.action, AdminAuditAction.ADMIN_CREATED)),
                ).toStrictEqual([]);
            });

            it.each([
                { label: 'unavailability', createError: () => new DependencyUnavailableException() },
                { label: 'conflict', createError: () => new ResourceConflictException() },
            ])(
                'rolls back the account and queued invitation when the startup audit reports $label',
                async ({ createError }) => {
                    const email = 'retry-root@example.test',
                        error = createError(),
                        record = vi.fn<IAuditPort['record']>().mockRejectedValue(error);

                    await expect(async () => {
                        const app = await TestApp.startSecondApp({
                            overrides: [
                                rootConfigOverride(email),
                                { provide: TOKEN_EMAILER_PORT, useValue: { sendEmail } satisfies IEmailerPort },
                                { provide: TOKEN_AUDIT_PORT, useValue: { record } satisfies IAuditPort },
                            ],
                        });
                        await app.close();
                    }).rejects.toBe(error);

                    expect(record).toHaveBeenCalledOnce();

                    const attempt = record.mock.lastCall?.[0];
                    assert(attempt?.targetId);

                    expect(attempt).toStrictEqual({
                        action: AdminAuditAction.ADMIN_CREATED,
                        targetId: attempt.targetId,
                    });
                    expect(await database.select().from(admin)).toStrictEqual([]);
                    expect(await readJobs(AdminJobQueue.INVITE, attempt.targetId)).toStrictEqual([]);
                    expect(sendEmail).not.toHaveBeenCalled();
                    expect(
                        await database.select().from(audit).where(eq(audit.action, AdminAuditAction.ADMIN_CREATED)),
                    ).toStrictEqual([]);

                    await startRootInstances(email);

                    expect(await database.select().from(admin)).toMatchObject([
                        { email, password: null, permissions: getHoldablePermissions(PrincipalType.ADMIN) },
                    ]);
                },
            );

            it('rolls back the account and audit when the startup invitation queue fails', async () => {
                const email = 'queue-retry-root@example.test',
                    error = new DependencyUnavailableException(),
                    enqueue = vi.fn<IJobQueueWriterPort['enqueue']>().mockRejectedValue(error);

                await expect(async () => {
                    await (
                        await TestApp.startSecondApp({
                            overrides: [
                                rootConfigOverride(email),
                                { provide: TOKEN_EMAILER_PORT, useValue: { sendEmail } satisfies IEmailerPort },
                                {
                                    provide: TOKEN_JOB_QUEUE_WRITER_PORT,
                                    useValue: { enqueue } satisfies IJobQueueWriterPort,
                                },
                            ],
                        })
                    ).close();
                }).rejects.toBe(error);

                expect(enqueue).toHaveBeenCalledOnce();
                expect(await database.select().from(admin)).toStrictEqual([]);
                expect(await testApp.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT).findJobs(AdminJobQueue.INVITE)).toStrictEqual(
                    [],
                );
                expect(
                    await database.select().from(audit).where(eq(audit.action, AdminAuditAction.ADMIN_CREATED)),
                ).toStrictEqual([]);
                expect(sendEmail).not.toHaveBeenCalled();

                await startRootInstances(email);

                expect(await database.select().from(admin)).toMatchObject([
                    { email, password: null, permissions: getHoldablePermissions(PrincipalType.ADMIN) },
                ]);
            });

            it('starts without provisioning when another address already holds root', async () => {
                const root = await seedAdmin(database, {
                    password: 'fixture-hash',
                    permissions: [Permission.ADMIN_ROOT],
                });

                await startRootInstances('another-root@example.test');

                expect(await database.select().from(admin)).toStrictEqual([root]);
                expect(await testApp.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT).findJobs(AdminJobQueue.INVITE)).toStrictEqual(
                    [],
                );
                expect(sendEmail).not.toHaveBeenCalled();
                expect(
                    await database.select().from(audit).where(eq(audit.action, AdminAuditAction.ADMIN_CREATED)),
                ).toStrictEqual([]);
            });
        });

        it('replays an equivalent invitation without creating a second account or delivery', async () => {
            const actorId = uuidv7(),
                token = await openAdminSession(testApp, actorId, [Permission.ADMIN_ACCOUNT_INVITE]),
                idempotencyKey = randomUUID(),
                payload = { email: 'invite@example.test', name: 'Invited Admin' };

            await http
                .post(invitePath)
                .auth(token, { type: 'bearer' })
                .set(idempotencyHeader, idempotencyKey)
                .send({ ...payload, email: ` ${payload.email} ` })
                .expect(204, '')
                .expect('Cache-Control', 'no-store');
            await http
                .post(invitePath)
                .auth(token, { type: 'bearer' })
                .set(idempotencyHeader, idempotencyKey)
                .send(payload)
                .expect(204, '');

            const accounts = await database.select().from(admin);

            expect(accounts).toMatchObject([{ ...payload, password: null, permissions: [] }]);

            const [account] = accounts;
            assert(account);

            expect(await readAudit(database, actorId, AdminAuditAction.ADMIN_CREATED)).toMatchObject([
                { targetId: account.id },
            ]);
            await expect
                .poll(() => readJobs(AdminJobQueue.INVITE, account.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed', data: { deliveryId: account.inviteId } }]);
            expect(sendEmail).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ to: payload.email }),
                expect.objectContaining({ deliveryId: account.inviteId }),
            );
        });

        it.each([true, false])(
            'refuses conflicting invitation input with idempotency-key reuse=%s',
            async (reuseKey) => {
                const actorId = uuidv7(),
                    token = await openAdminSession(testApp, actorId, [Permission.ADMIN_ACCOUNT_INVITE]),
                    idempotencyKey = randomUUID(),
                    payload = { email: 'invite-conflict@example.test', name: 'Invited Admin' };

                await http
                    .post(invitePath)
                    .auth(token, { type: 'bearer' })
                    .set(idempotencyHeader, idempotencyKey)
                    .send(payload)
                    .expect(204, '');
                await expectHttpErrorResponse(
                    http
                        .post(invitePath)
                        .auth(token, { type: 'bearer' })
                        .set(idempotencyHeader, reuseKey ? idempotencyKey : randomUUID())
                        .send({ ...payload, name: 'Different Name' }),
                    409,
                );

                expect(await database.select().from(admin)).toMatchObject([payload]);
                expect(await readAudit(database, actorId, AdminAuditAction.ADMIN_CREATED)).toHaveLength(1);
            },
        );

        it.each([
            { email: 'invalid', name: 'Valid Name' },
            { email: 'valid@example.test', name: '' },
            { email: 'valid@example.test', name: 'Valid Name', permissions: [Permission.ADMIN_ROOT] },
            { email: 'valid@example.test' },
        ])('rejects invalid invitation input %j without creating an account', async (payload) => {
            const actorId = uuidv7();

            await expectHttpErrorResponse(
                http
                    .post(invitePath)
                    .auth(await openAdminSession(testApp, actorId, [Permission.ADMIN_ACCOUNT_INVITE]), {
                        type: 'bearer',
                    })
                    .set(idempotencyHeader, randomUUID())
                    .send(payload),
                400,
            );

            expect(await database.select().from(admin)).toStrictEqual([]);
            expect(await readAudit(database, actorId, AdminAuditAction.ADMIN_CREATED)).toStrictEqual([]);
            expect(sendEmail).not.toHaveBeenCalled();
        });

        it('replaces an invitation, delivers the new proof, and rate-limits an immediate re-invitation', async () => {
            const { account, token: previousInvitationToken } = await inviteAdmin(),
                actorId = uuidv7(),
                token = await openAdminSession(testApp, actorId, [Permission.ADMIN_ACCOUNT_INVITE]),
                url = `${path}/${account.id}/re-invite`;

            await http
                .post(url)
                .auth(token, { type: 'bearer' })
                .set(idempotencyHeader, randomUUID())
                .expect(204, '')
                .expect('Cache-Control', 'no-store');

            const replaced = await readAdmin(account.id);

            expect(replaced.inviteId).not.toBe(account.inviteId);
            expect(replaced.revocationVersion).toBe(account.revocationVersion + 1);
            expect(await readAudit(database, actorId, AdminAuditAction.ADMIN_INVITED)).toMatchObject([
                { targetId: account.id },
            ]);
            await expect
                .poll(
                    async () =>
                        (await readJobs(AdminJobQueue.INVITE, account.id)).find(
                            (job) => job.data.deliveryId === replaced.inviteId,
                        )?.state,
                    { timeout: jobTimeout },
                )
                .toBe('completed');
            expect(sendEmail).toHaveBeenCalledTimes(2);

            await expectHttpErrorResponse(
                http
                    .post(url)
                    .auth(token, { type: 'bearer' })
                    .set(idempotencyHeader, randomUUID())
                    .expect('Retry-After', /^[1-9]\d*$/u),
                429,
            );
            await expectHttpErrorResponse(
                http.post(activationInitiatePath).send({ token: previousInvitationToken, password, avatar }),
                400,
            );

            expect(await readAdmin(account.id)).toStrictEqual(replaced);
        });

        it('refuses to re-invite an activated account', async () => {
            const target = await seedActivatedAdmin(),
                actorId = uuidv7();

            await expectHttpErrorResponse(
                http
                    .post(`${path}/${target.id}/re-invite`)
                    .auth(await openAdminSession(testApp, actorId, [Permission.ADMIN_ACCOUNT_INVITE]), {
                        type: 'bearer',
                    })
                    .set(idempotencyHeader, randomUUID()),
                409,
            );

            expect(await readAdmin(target.id)).toStrictEqual(target);
            expect(await readAudit(database, actorId, AdminAuditAction.ADMIN_INVITED)).toStrictEqual([]);
            expect(await readJobs(AdminJobQueue.INVITE, target.id)).toStrictEqual([]);
        });

        it('activates through a signed upload and finalizes the avatar once across a request replay', async () => {
            const { account, token } = await inviteAdmin(),
                form = { token, password, avatar },
                initiation = await http
                    .post(activationInitiatePath)
                    .send(form)
                    .expect(200)
                    .expect('Cache-Control', 'no-store')
                    .expect('Content-Type', /application\/json/u),
                plan = expectDataDto(initiation.body, ResponseSingleUploadInitiateDto);

            expect(plan).toMatchObject({
                mode: 'single',
                request: {
                    headers: {
                        'content-type': avatar.contentType,
                        'if-none-match': '*',
                        'cache-control': 'no-store',
                    },
                },
            });
            expect(await readAdmin(account.id)).toStrictEqual(account);
            expect(await readJobs(AdminJobQueue.AVATAR_FINALIZE, account.id)).toStrictEqual([]);
            expect((await uploadAvatar(plan.request, avatarContents)).ok).toBe(true);

            const idempotencyKey = randomUUID(),
                payload = { ...form, uploadToken: plan.uploadToken };

            await http
                .post(activationCompletePath)
                .set(idempotencyHeader, idempotencyKey)
                .send(payload)
                .expect(204, '')
                .expect('Cache-Control', 'no-store');
            await http
                .post(activationCompletePath)
                .set(idempotencyHeader, idempotencyKey)
                .send(payload)
                .expect(204, '');

            const { id, inviteId } = account;
            assert(inviteId);

            await expect
                .poll(() => readJobs(AdminJobQueue.AVATAR_FINALIZE, id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed', data: { deliveryId: inviteId } }]);

            const activated = await readAdmin(id),
                permanentAvatarKey = buildAdminPermanentAvatarKey(id, inviteId);

            expect(activated).toMatchObject({ avatarKey: permanentAvatarKey, inviteId: null, inviteExpiresAt: null });
            assert(activated.password);
            expect(
                await testApp.get<IHashingPort>(TOKEN_HASHING_PORT).verifyPassword(activated.password, password),
            ).toBe(true);

            const storage = testApp.get<IStoragePort>(TOKEN_STORAGE_PORT);

            expect(await storage.headObject(permanentAvatarKey)).toMatchObject(avatar);
            await expect(storage.headObject(buildAdminPendingAvatarKey(id, inviteId))).rejects.toMatchObject({
                kind: ExceptionKind.RESOURCE_NOT_FOUND,
            });
            expect(
                await database
                    .select()
                    .from(audit)
                    .where(and(eq(audit.targetId, id), eq(audit.action, AdminAuditAction.ADMIN_ACTIVATED))),
            ).toHaveLength(1);
        });

        it.each([
            { sizeBytes: 0, contentType: 'image/png' },
            { sizeBytes: AVATAR_MAX_SIZE_BYTES + 1, contentType: 'image/png' },
            { sizeBytes: 4, contentType: 'text/plain' },
        ])('rejects an invalid activation avatar %j', async (invalidAvatar) => {
            await expectHttpErrorResponse(
                http.post(activationInitiatePath).send({ token: 'a.b.c', password, avatar: invalidAvatar }),
                400,
            );

            expect(await database.select().from(admin)).toStrictEqual([]);
        });

        it('commits only one of two concurrent activations using distinct request keys', async () => {
            const { account, token } = await inviteAdmin(),
                form = { token, password, avatar },
                response = await http.post(activationInitiatePath).send(form).expect(200),
                plan = expectDataDto(response.body, ResponseSingleUploadInitiateDto);

            expect((await uploadAvatar(plan.request, avatarContents)).ok).toBe(true);

            const responses = await Promise.all(
                [randomUUID(), randomUUID()].map((idempotencyKey) =>
                    http
                        .post(activationCompletePath)
                        .set(idempotencyHeader, idempotencyKey)
                        .send({ ...form, uploadToken: plan.uploadToken }),
                ),
            );

            expect(responses.map(({ status }) => status).sort()).toStrictEqual([204, 409]);

            const accepted = responses.find(({ status }) => status === 204),
                refused = responses.find(({ status }) => status === 409);

            assert(accepted && refused);
            expect(accepted.text).toBe('');
            expect(expectErrorDto(refused.body).statusCode).toBe(409);
            await expect
                .poll(() => readJobs(AdminJobQueue.AVATAR_FINALIZE, account.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed' }]);
            expect(
                await database
                    .select()
                    .from(audit)
                    .where(and(eq(audit.targetId, account.id), eq(audit.action, AdminAuditAction.ADMIN_ACTIVATED))),
            ).toHaveLength(1);
        });

        it.each(['audit', 'queue'] as const)('rolls back activation if the %s write fails', async (failure) => {
            const { account, token } = await inviteAdmin(),
                form = { token, password, avatar },
                response = await http.post(activationInitiatePath).send(form).expect(200),
                plan = expectDataDto(response.body, ResponseSingleUploadInitiateDto);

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
                    .post(activationCompletePath)
                    .set(idempotencyHeader, randomUUID())
                    .send({ ...form, uploadToken: plan.uploadToken }),
                503,
            );

            expect(await readAdmin(account.id)).toStrictEqual(account);
            expect(await readJobs(AdminJobQueue.AVATAR_FINALIZE, account.id)).toStrictEqual([]);
            expect(
                await database
                    .select()
                    .from(audit)
                    .where(and(eq(audit.targetId, account.id), eq(audit.action, AdminAuditAction.ADMIN_ACTIVATED))),
            ).toStrictEqual([]);

            assert(account.inviteId);

            expect(
                await testApp
                    .get<IStoragePort>(TOKEN_STORAGE_PORT)
                    .headObject(buildAdminPendingAvatarKey(account.id, account.inviteId)),
            ).toMatchObject(avatar);
        });

        it.each([
            { action: 'ban', permission: Permission.ADMIN_ACCOUNT_BAN, status: 403 },
            { action: 're-invite', permission: Permission.ADMIN_ACCOUNT_INVITE, status: 400 },
            { action: 'delete', permission: Permission.ADMIN_ACCOUNT_DELETE, status: 404 },
        ])('rejects a prepared activation after $action', async ({ action, permission, status }) => {
            const { account, token } = await inviteAdmin(),
                form = { token, password, avatar },
                response = await http.post(activationInitiatePath).send(form).expect(200),
                plan = expectDataDto(response.body, ResponseSingleUploadInitiateDto);

            expect((await uploadAvatar(plan.request, avatarContents)).ok).toBe(true);

            const adminToken = await openAdminSession(testApp, uuidv7(), [permission]),
                url = `${path}/${account.id}`;

            if (action === 'delete') {
                await http
                    .delete(url)
                    .auth(adminToken, { type: 'bearer' })
                    .set(idempotencyHeader, randomUUID())
                    .expect(204, '');
            } else {
                await http
                    .post(`${url}/${action}`)
                    .auth(adminToken, { type: 'bearer' })
                    .set(idempotencyHeader, randomUUID())
                    .expect(204, '');
            }

            const accountBeforeActivation = await readAdmin(account.id);

            await expectHttpErrorResponse(
                http
                    .post(activationCompletePath)
                    .set(idempotencyHeader, randomUUID())
                    .send({ ...form, uploadToken: plan.uploadToken }),
                status,
            );

            expect(await readAdmin(account.id)).toStrictEqual(accountBeforeActivation);
            expect(await readJobs(AdminJobQueue.AVATAR_FINALIZE, account.id)).toStrictEqual([]);
        });

        it('refuses activation when a signed upload has not been used', async () => {
            const { account, token } = await inviteAdmin(),
                form = { token, password, avatar },
                response = await http.post(activationInitiatePath).send(form).expect(200),
                { uploadToken } = expectDataDto(response.body, ResponseSingleUploadInitiateDto);

            await expectHttpErrorResponse(
                http
                    .post(activationCompletePath)
                    .set(idempotencyHeader, randomUUID())
                    .send({ ...form, uploadToken }),
                400,
            );

            expect(await readAdmin(account.id)).toStrictEqual(account);
            expect(await readJobs(AdminJobQueue.AVATAR_FINALIZE, account.id)).toStrictEqual([]);
        });
    });

    describe('Profile updates', () => {
        const /**
             * Endpoint that signs the profile's avatar upload.
             */
            avatarInitiatePath = `${profilePath}/avatar/initiate`,
            /**
             * Metadata of the four-byte replacement avatar uploaded by these scenarios.
             */
            replacementAvatar = { sizeBytes: 4, contentType: 'image/png' } as const,
            /**
             * Four bytes uploaded using the replacement plan.
             */
            replacementAvatarContents = 'next';

        it('returns the updated name from the primary and treats a repeated name as a no-op', async () => {
            const account = await seedActivatedAdmin(),
                token = await openAdminSession(testApp, account.id, []),
                name = 'Updated Admin',
                response = await http
                    .patch(profilePath)
                    .auth(token, { type: 'bearer' })
                    .send({ name: ` ${name} ` })
                    .expect(200)
                    .expect('Cache-Control', 'no-store')
                    .expect('Content-Type', /application\/json/u);

            expect(expectDataDto(response.body, ResponseAdminDto)).toMatchObject({ id: account.id, name });

            const updated = await readAdmin(account.id);

            expect(updated).toMatchObject({ name, avatarKey: account.avatarKey });

            const replay = await http.patch(profilePath).auth(token, { type: 'bearer' }).send({ name }).expect(200);

            expect(expectDataDto(replay.body, ResponseAdminDto)).toMatchObject({ id: account.id, name });
            expect(await readAdmin(account.id)).toStrictEqual(updated);
            expect(await readAudit(database, account.id, AdminAuditAction.ADMIN_UPDATED)).toHaveLength(1);
            expect(await readJobs(AdminJobQueue.AVATAR_REPLACE, account.id)).toStrictEqual([]);
        });

        it.each([
            {},
            { name: null },
            { name: '' },
            { permissions: [] },
            { uploadToken: 'a.b.c' },
            { avatar: { sizeBytes: 4, contentType: 'image/png' } },
        ])('rejects an invalid profile patch %j without persisting changes', async (payload) => {
            const account = await seedActivatedAdmin();

            await expectHttpErrorResponse(
                http
                    .patch(profilePath)
                    .auth(await openAdminSession(testApp, account.id, []), { type: 'bearer' })
                    .send(payload),
                400,
            );

            expect(await readAdmin(account.id)).toStrictEqual(account);
            expect(await readAudit(database, account.id, AdminAuditAction.ADMIN_UPDATED)).toStrictEqual([]);
            expect(await readJobs(AdminJobQueue.AVATAR_REPLACE, account.id)).toStrictEqual([]);
        });

        it('authorizes an avatar at the inclusive size limit without requiring a profile name', async () => {
            const account = await seedActivatedAdmin(),
                response = await http
                    .post(avatarInitiatePath)
                    .auth(await openAdminSession(testApp, account.id, []), { type: 'bearer' })
                    .send({ avatar: { sizeBytes: AVATAR_MAX_SIZE_BYTES, contentType: 'image/png' } })
                    .expect(200)
                    .expect('Cache-Control', 'no-store'),
                plan = expectDataDto(response.body, ResponseSingleUploadInitiateDto);

            expect(plan.mode).toBe('single');
            expect(plan.request.headers).toMatchObject({ 'content-type': 'image/png', 'if-none-match': '*' });
            expect(await readAdmin(account.id)).toStrictEqual(account);
            expect(await readJobs(AdminJobQueue.AVATAR_REPLACE, account.id)).toStrictEqual([]);
        });

        it.each([
            {},
            { avatar: { sizeBytes: 0, contentType: 'image/png' } },
            { avatar: { sizeBytes: AVATAR_MAX_SIZE_BYTES + 1, contentType: 'image/png' } },
            { avatar: { sizeBytes: 4, contentType: 'text/plain' } },
            { name: null, avatar: { sizeBytes: 4, contentType: 'image/png' } },
        ])('rejects an invalid avatar request %j', async (payload) => {
            const account = await seedActivatedAdmin();

            await expectHttpErrorResponse(
                http
                    .post(avatarInitiatePath)
                    .auth(await openAdminSession(testApp, account.id, []), { type: 'bearer' })
                    .send(payload),
                400,
            );

            expect(await readAdmin(account.id)).toStrictEqual(account);
            expect(await readJobs(AdminJobQueue.AVATAR_REPLACE, account.id)).toStrictEqual([]);
        });

        it.each(['audit', 'queue'] as const)(
            'rolls back the profile and its avatar job if the %s write fails',
            async (failure) => {
                const account = await seedActivatedAdmin(),
                    token = await openAdminSession(testApp, account.id, []),
                    form = { name: 'Updated Admin', avatar: replacementAvatar },
                    response = await http
                        .post(avatarInitiatePath)
                        .auth(token, { type: 'bearer' })
                        .send(form)
                        .expect(200),
                    plan = expectDataDto(response.body, ResponseSingleUploadInitiateDto);

                expect((await uploadAvatar(plan.request, replacementAvatarContents)).ok).toBe(true);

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

                expect(await readAdmin(account.id)).toStrictEqual(account);
                expect(await readAudit(database, account.id, AdminAuditAction.ADMIN_UPDATED)).toStrictEqual([]);
                expect(await readJobs(AdminJobQueue.AVATAR_REPLACE, account.id)).toStrictEqual([]);
            },
        );

        it('rejects one of two avatar replacements that read the same account version', async () => {
            const account = await seedActivatedAdmin(),
                token = await openAdminSession(testApp, account.id, []),
                replacementPayloads = [];

            for (const name of ['First Update', 'Second Update']) {
                const form = { name, avatar: replacementAvatar },
                    initiation = await http
                        .post(avatarInitiatePath)
                        .auth(token, { type: 'bearer' })
                        .send(form)
                        .expect(200),
                    plan = expectDataDto(initiation.body, ResponseSingleUploadInitiateDto);

                expect((await uploadAvatar(plan.request, replacementAvatarContents)).ok).toBe(true);

                replacementPayloads.push({ ...form, uploadToken: plan.uploadToken });
            }

            let release: () => void;

            const storage = testApp.get<IStoragePort>(TOKEN_STORAGE_PORT),
                headObject = storage.headObject.bind(storage),
                bothObjectsRead = new Promise<void>((resolve) => {
                    release = resolve;
                }),
                pendingAvatarPrefix = `pending/avatar/admin/${account.id}/`,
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

            const profile = expectDataDto(accepted.body, ResponseAdminDto);

            expect(await readAdmin(account.id)).toMatchObject({ name: profile.name });
            expect(await readAudit(database, account.id, AdminAuditAction.ADMIN_UPDATED)).toHaveLength(1);
            await expect
                .poll(() => readJobs(AdminJobQueue.AVATAR_REPLACE, account.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed' }]);
        });

        it('binds the signed upload to the profile form and settles one immutable avatar replacement', async () => {
            const account = await seedActivatedAdmin(),
                token = await openAdminSession(testApp, account.id, []),
                form = { name: 'Updated Admin', avatar: replacementAvatar },
                initiation = await http
                    .post(avatarInitiatePath)
                    .auth(token, { type: 'bearer' })
                    .send(form)
                    .expect(200)
                    .expect('Cache-Control', 'no-store'),
                plan = expectDataDto(initiation.body, ResponseSingleUploadInitiateDto);

            expect(plan.mode).toBe('single');
            expect(plan.request.headers).toMatchObject({ 'content-type': 'image/png', 'if-none-match': '*' });
            expect(await readAdmin(account.id)).toStrictEqual(account);
            expect((await uploadAvatar(plan.request, replacementAvatarContents)).ok).toBe(true);

            const payload = { ...form, uploadToken: plan.uploadToken };

            await expectHttpErrorResponse(
                http
                    .patch(profilePath)
                    .auth(token, { type: 'bearer' })
                    .send({ ...payload, name: 'Different Admin' }),
                400,
            );

            expect(await readAdmin(account.id)).toStrictEqual(account);
            expect(await readJobs(AdminJobQueue.AVATAR_REPLACE, account.id)).toStrictEqual([]);

            const response = await http
                .patch(profilePath)
                .auth(token, { type: 'bearer' })
                .send(payload)
                .expect(200)
                .expect('Cache-Control', 'no-store');

            expect(expectDataDto(response.body, ResponseAdminDto)).toMatchObject({ id: account.id, name: form.name });
            await expect
                .poll(() => readJobs(AdminJobQueue.AVATAR_REPLACE, account.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed' }]);

            const updated = await readAdmin(account.id);
            assert(updated.avatarKey);

            expect(updated.avatarKey).toMatch(new RegExp(`^avatar/admin/${account.id}/`, 'u'));
            expect(await testApp.get<IStoragePort>(TOKEN_STORAGE_PORT).headObject(updated.avatarKey)).toMatchObject(
                replacementAvatar,
            );
            expect(await readAudit(database, account.id, AdminAuditAction.ADMIN_UPDATED)).toHaveLength(1);

            await expectHttpErrorResponse(http.patch(profilePath).auth(token, { type: 'bearer' }).send(payload), 409);

            expect(await readJobs(AdminJobQueue.AVATAR_REPLACE, account.id)).toHaveLength(1);
        });
    });

    describe('Password and email changes', () => {
        const /**
             * Credential stored for the active-account fixture.
             */
            currentPassword = 'Current-password!123',
            /**
             * Endpoint that replaces an admin's current password.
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
        async function openActivatedAdmin(): Promise<{
            readonly account: typeof admin.$inferSelect;
            readonly token: string;
        }> {
            const account = await seedActivatedAdmin(
                await testApp.get<IHashingPort>(TOKEN_HASHING_PORT).hashPassword(currentPassword),
            );

            return { account, token: await openAdminSession(testApp, account.id, []) };
        }

        it('changes the stored password and retires the previous session', async () => {
            const { account, token } = await openActivatedAdmin(),
                newPassword = 'Replacement-password!456';

            await http
                .patch(passwordPath)
                .auth(token, { type: 'bearer' })
                .set(idempotencyHeader, randomUUID())
                .send({ currentPassword, newPassword })
                .expect(204, '')
                .expect('Cache-Control', 'no-store');

            const changed = await readAdmin(account.id);
            assert(changed.password);

            const hashing = testApp.get<IHashingPort>(TOKEN_HASHING_PORT);

            expect(await hashing.verifyPassword(changed.password, newPassword)).toBe(true);
            expect(await hashing.verifyPassword(changed.password, currentPassword)).toBe(false);
            expect(changed).toMatchObject({ sessionVersion: 1, revocationVersion: 1 });
            expect(await readAudit(database, account.id, PrincipalAuditAction.PASSWORD_CHANGED)).toHaveLength(1);
            await expect
                .poll(() => readJobs(AdminJobQueue.SESSION_RECONCILE, account.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed' }]);

            await expectHttpErrorResponse(http.get(profilePath).auth(token, { type: 'bearer' }), 401);
        });

        it.each([
            { currentPassword, newPassword: currentPassword },
            { currentPassword: 'Other-password!456', newPassword: 'New-password!456' },
            { currentPassword, newPassword: 'weak' },
            { currentPassword },
        ])('refuses invalid password changes without committing state or scheduling revocation', async (payload) => {
            const { account, token } = await openActivatedAdmin();

            await expectHttpErrorResponse(
                http
                    .patch(passwordPath)
                    .auth(token, { type: 'bearer' })
                    .set(idempotencyHeader, randomUUID())
                    .send(payload),
                400,
            );

            expect(await readAdmin(account.id)).toStrictEqual(account);
            expect(await readAudit(database, account.id, PrincipalAuditAction.PASSWORD_CHANGED)).toStrictEqual([]);
            expect(await readJobs(AdminJobQueue.SESSION_RECONCILE, account.id)).toStrictEqual([]);
        });

        it('confirms ownership of a new address and durably notifies the original address', async () => {
            const { account, token } = await openActivatedAdmin(),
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

            const pending = await readAdmin(account.id);

            expect(pending).toMatchObject({ email: account.email, pendingEmail: newEmail, sessionVersion: 0 });
            expect(await readAudit(database, account.id, PrincipalAuditAction.EMAIL_CHANGE_REQUESTED)).toHaveLength(1);
            await expect
                .poll(() => readJobs(AdminJobQueue.EMAIL_CONFIRMATION, account.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed', data: { deliveryId: pending.pendingEmailRequestId } }]);

            const message = sendEmail.mock.lastCall?.[0];
            assert(message);

            expect(message.to).toBe(newEmail);

            const confirmationToken = readEmailToken(message.body);

            await expectHttpErrorResponse(
                http
                    .post(emailConfirmPath)
                    .auth(await openAdminSession(testApp, uuidv7(), []), { type: 'bearer' })
                    .set(idempotencyHeader, randomUUID())
                    .send({ token: confirmationToken }),
                403,
            );

            expect(await readAdmin(account.id)).toStrictEqual(pending);

            await http
                .post(emailConfirmPath)
                .auth(token, { type: 'bearer' })
                .set(idempotencyHeader, randomUUID())
                .send({ token: confirmationToken })
                .expect(204, '')
                .expect('Cache-Control', 'no-store');

            expect(await readAdmin(account.id)).toMatchObject({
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
                .poll(() => readJobs(AdminJobQueue.EMAIL_CHANGE_NOTIFICATION, account.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed', data: { deliveryId: notification.id } }]);
            expect(sendEmail).toHaveBeenCalledTimes(2);
            expect(sendEmail).toHaveBeenLastCalledWith(
                expect.objectContaining({ to: account.email }),
                expect.objectContaining({ deliveryId: notification.id }),
            );
            await expect
                .poll(() => readJobs(AdminJobQueue.SESSION_RECONCILE, account.id), { timeout: jobTimeout })
                .toMatchObject([{ state: 'completed' }]);

            await expectHttpErrorResponse(http.get(profilePath).auth(token, { type: 'bearer' }), 401);
        });

        it.each([
            { newEmail: 'invalid', currentPassword },
            { newEmail: 'changed@example.test', currentPassword: 'Wrong-password!123' },
        ])('refuses invalid email change requests without scheduling confirmation', async (payload) => {
            const { account, token } = await openActivatedAdmin();

            await expectHttpErrorResponse(
                http
                    .post(emailInitiatePath)
                    .auth(token, { type: 'bearer' })
                    .set(idempotencyHeader, randomUUID())
                    .send(payload),
                400,
            );

            expect(await readAdmin(account.id)).toStrictEqual(account);
            expect(await readAudit(database, account.id, PrincipalAuditAction.EMAIL_CHANGE_REQUESTED)).toStrictEqual(
                [],
            );
            expect(await readJobs(AdminJobQueue.EMAIL_CONFIRMATION, account.id)).toStrictEqual([]);
        });

        it('refuses a previously claimed address and a confirmation proof without a valid signature', async () => {
            const { account, token } = await openActivatedAdmin(),
                deletedAccount = await seedAdmin(database, { deletedAt: new Date() });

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

            expect(await readAdmin(account.id)).toStrictEqual(account);
            expect(await readAudit(database, account.id, PrincipalAuditAction.EMAIL_CHANGE_REQUESTED)).toStrictEqual(
                [],
            );
            expect(await readAudit(database, account.id, PrincipalAuditAction.EMAIL_CHANGED)).toStrictEqual([]);
            expect(await readJobs(AdminJobQueue.EMAIL_CONFIRMATION, account.id)).toStrictEqual([]);
        });
    });

    it('rejects missing and malformed idempotency headers before deletion can persist', async () => {
        const target = await seedAdmin(database),
            actorId = uuidv7(),
            token = await openAdminSession(testApp, actorId, [Permission.ADMIN_ACCOUNT_DELETE]),
            url = `${path}/${target.id}`;

        await expectHttpErrorResponse(http.delete(url).auth(token, { type: 'bearer' }), 400);
        await expectHttpErrorResponse(
            http.delete(url).auth(token, { type: 'bearer' }).set(idempotencyHeader, 'invalid'),
            400,
        );

        expect(await readAdmin(target.id)).toStrictEqual(target);
        expect(await readAudit(database, actorId, AdminAuditAction.ADMIN_DELETED)).toStrictEqual([]);
    });
});
