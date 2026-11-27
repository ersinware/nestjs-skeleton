/**
 * @file session-revocation-jobs.e2e-spec.ts
 * @description Verifies Auth revocation jobs through pg-boss and the owning aggregate consumers.
 */

import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { eq, or } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { resolveEnvFilePath, validateConfig } from 'src/core/config';
import { CqrsPipelineModule } from 'src/core/cqrs';
import { DatabaseModule, TOKEN_DATABASE_CLIENT } from 'src/core/database';
import { IdempotencyModule } from 'src/core/idempotency';
import { JobQueueModule, type Job } from 'src/core/job-queue';
import { TOKEN_JOB_QUEUE_CLIENT } from 'src/core/job-queue/job-queue-client.token';
import { AuditModule, audit } from 'src/core/observability/audit';
import { runWithAuditContext } from 'src/core/observability/audit/audit-context';
import { TOKEN_ERROR_REPORTER_PORT, type IErrorReporterPort } from 'src/core/observability/error-reporter';
import {
    ACCESS_TOKEN_TYPE,
    AccessTokenLifetimePolicy,
    REFRESH_TOKEN_TYPE,
    TOKEN_AUTH_ACCESS_TOKEN_PORT,
    TOKEN_AUTH_REFRESH_TOKEN_PORT,
    type RefreshTokenPayload,
} from 'src/core/security/auth';
import { HashingModule } from 'src/core/security/hashing';
import {
    ReplaySessionOutcome,
    RotateSessionOutcome,
    TOKEN_SESSION_PORT,
    type ISessionPort,
} from 'src/core/security/session';
import type { ITokenPort, TokenVerifyOptions } from 'src/core/security/token';
import { TOKEN_ADMIN_WRITER_PORT } from 'src/module/admin/application/command/port/admin-writer.port';
import { RevokeAdminSessionsCommandHandler } from 'src/module/admin/application/command/revoke-admin-sessions/handler';
import { AdminSessionRevocationLogoutAllConsumer } from 'src/module/admin/application/consumer/admin-session-revocation-logout-all.consumer';
import { AdminSessionRevocationRefreshReuseConsumer } from 'src/module/admin/application/consumer/admin-session-revocation-refresh-reuse.consumer';
import { AdminJobQueue } from 'src/module/admin/domain/job/admin-job-queue.enum';
import { AdminWriterAdapter } from 'src/module/admin/infrastructure/adapter/admin-writer.adapter';
import { admin } from 'src/module/admin/infrastructure/admin.schema';
import { AdminAuditAction } from 'src/module/admin/shared/admin-audit';
import { LogoutAllCommand } from 'src/module/auth/application/command/logout-all/command';
import { LogoutAllCommandHandler } from 'src/module/auth/application/command/logout-all/handler';
import {
    TOKEN_IDENTITY_READER_PORT,
    type IIdentityReaderPort,
} from 'src/module/auth/application/command/port/identity-reader.port';
import { RefreshTokensCommand } from 'src/module/auth/application/command/refresh-tokens/command';
import { RefreshTokensCommandHandler } from 'src/module/auth/application/command/refresh-tokens/handler';
import { AuthAuditAction } from 'src/module/auth/shared/auth-audit';
import { TOKEN_USER_WRITER_PORT } from 'src/module/user/application/command/port/user-writer.port';
import { RevokeUserSessionsCommandHandler } from 'src/module/user/application/command/revoke-user-sessions/handler';
import { UserSessionRevocationLogoutAllConsumer } from 'src/module/user/application/consumer/user-session-revocation-logout-all.consumer';
import { UserSessionRevocationRefreshReuseConsumer } from 'src/module/user/application/consumer/user-session-revocation-refresh-reuse.consumer';
import { UserJobQueue } from 'src/module/user/domain/job/user-job-queue.enum';
import { UserWriterAdapter } from 'src/module/user/infrastructure/adapter/user-writer.adapter';
import { user } from 'src/module/user/infrastructure/user.schema';
import { UserAuditAction } from 'src/module/user/shared/user-audit';
import { AdminSessionRevocationJobQueue } from 'src/shared/domain/admin';
import { PrincipalType } from 'src/shared/domain/principal';
import { UserSessionRevocationJobQueue } from 'src/shared/domain/user';
import { UnauthenticatedException } from 'src/shared/exception';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * Auth dependencies replaced only at the Redis/JWT edges so PostgreSQL, transactions, pg-boss,
 * owner writers, command dispatch, and audit persistence remain real.
 */
const verifyRefreshToken =
        vi.fn<
            (
                token: string,
                expectedType: typeof REFRESH_TOKEN_TYPE,
                options?: TokenVerifyOptions,
            ) => Promise<RefreshTokenPayload>
        >(),
    getRefreshState = vi.fn<IIdentityReaderPort['getRefreshState']>(),
    rotateSession = vi.fn<ISessionPort['rotateSession']>(),
    accessTokenPort: ITokenPort<typeof ACCESS_TOKEN_TYPE> = {
        sign: vi.fn(),
        verify: vi.fn(),
    },
    refreshTokenPort = {
        sign: vi.fn(),
        verify: verifyRefreshToken,
    } as unknown as ITokenPort<typeof REFRESH_TOKEN_TYPE>,
    identityReaderPort: IIdentityReaderPort = {
        getCredentialsByEmail: vi.fn(),
        getRefreshState,
    },
    sessionPort: ISessionPort = {
        findSessionRequestReplay: vi.fn<ISessionPort['findSessionRequestReplay']>().mockResolvedValue({
            outcome: ReplaySessionOutcome.NOT_FOUND,
            session: null,
        }),
        openSession: vi.fn(),
        rotateSession,
        closeSession: vi.fn(),
        isSessionActive: vi.fn(),
        setVersion: vi.fn(),
        getVersion: vi.fn(),
    };

/**
 * Test composition retaining the production application handlers and persistence adapters.
 */
@Module({
    imports: [HashingModule, IdempotencyModule, DatabaseModule, JobQueueModule, AuditModule, CqrsPipelineModule],
    providers: [
        AccessTokenLifetimePolicy,
        LogoutAllCommandHandler,
        RefreshTokensCommandHandler,
        RevokeAdminSessionsCommandHandler,
        RevokeUserSessionsCommandHandler,
        { provide: TOKEN_ADMIN_WRITER_PORT, useClass: AdminWriterAdapter },
        { provide: TOKEN_USER_WRITER_PORT, useClass: UserWriterAdapter },
        { provide: TOKEN_AUTH_ACCESS_TOKEN_PORT, useValue: accessTokenPort },
        { provide: TOKEN_AUTH_REFRESH_TOKEN_PORT, useValue: refreshTokenPort },
        { provide: TOKEN_IDENTITY_READER_PORT, useValue: identityReaderPort },
        { provide: TOKEN_SESSION_PORT, useValue: sessionPort },
    ],
    exports: [CqrsPipelineModule],
})
class AuthRevocationJobTestModule {}

/**
 * One Auth producer path and the owner-side effects it must cause.
 */
type RevocationCase = {
    readonly principalType: PrincipalType;
    readonly cause: 'logout-all' | 'refresh-reuse';
    readonly sourceQueue: AdminSessionRevocationJobQueue | UserSessionRevocationJobQueue;
    readonly sessionQueue: AdminJobQueue.SESSION_RECONCILE | UserJobQueue.SESSION_RECONCILE;
    readonly noticeQueue: AdminJobQueue.REFRESH_REUSE_NOTICE | UserJobQueue.REFRESH_REUSE_NOTICE;
};

/**
 * All cross-context source queues under test.
 */
const SOURCE_QUEUES = [
    AdminSessionRevocationJobQueue.LOGOUT_ALL,
    AdminSessionRevocationJobQueue.REFRESH_REUSE,
    UserSessionRevocationJobQueue.LOGOUT_ALL,
    UserSessionRevocationJobQueue.REFRESH_REUSE,
] as const;

/**
 * Owner queues receiving follow-up jobs from the revocation aggregate mutation.
 */
const FOLLOW_UP_QUEUES = [
    AdminJobQueue.SESSION_RECONCILE,
    AdminJobQueue.REFRESH_REUSE_NOTICE,
    UserJobQueue.SESSION_RECONCILE,
    UserJobQueue.REFRESH_REUSE_NOTICE,
] as const;

/**
 * Complete routing matrix for both Auth causes and both principal owners.
 */
const CASES: readonly RevocationCase[] = [
    {
        principalType: PrincipalType.USER,
        cause: 'logout-all',
        sourceQueue: UserSessionRevocationJobQueue.LOGOUT_ALL,
        sessionQueue: UserJobQueue.SESSION_RECONCILE,
        noticeQueue: UserJobQueue.REFRESH_REUSE_NOTICE,
    },
    {
        principalType: PrincipalType.ADMIN,
        cause: 'logout-all',
        sourceQueue: AdminSessionRevocationJobQueue.LOGOUT_ALL,
        sessionQueue: AdminJobQueue.SESSION_RECONCILE,
        noticeQueue: AdminJobQueue.REFRESH_REUSE_NOTICE,
    },
    {
        principalType: PrincipalType.USER,
        cause: 'refresh-reuse',
        sourceQueue: UserSessionRevocationJobQueue.REFRESH_REUSE,
        sessionQueue: UserJobQueue.SESSION_RECONCILE,
        noticeQueue: UserJobQueue.REFRESH_REUSE_NOTICE,
    },
    {
        principalType: PrincipalType.ADMIN,
        cause: 'refresh-reuse',
        sourceQueue: AdminSessionRevocationJobQueue.REFRESH_REUSE,
        sessionQueue: AdminJobQueue.SESSION_RECONCILE,
        noticeQueue: AdminJobQueue.REFRESH_REUSE_NOTICE,
    },
];

describe('Auth session-revocation jobs', () => {
    let module: TestingModule;
    let boss: PgBoss;
    let database: NodePgDatabase;
    let logoutAllHandler: LogoutAllCommandHandler;
    let refreshTokensHandler: RefreshTokensCommandHandler;
    const aggregateIds: string[] = [];
    const report = vi.fn<IErrorReporterPort['report']>();

    beforeAll(async () => {
        const builder = Test.createTestingModule({
            imports: [
                ConfigModule.forRoot({
                    isGlobal: true,
                    envFilePath: resolveEnvFilePath(),
                    validate: validateConfig,
                }),
                AuthRevocationJobTestModule,
                JobQueueModule.forFeature(
                    [
                        AdminSessionRevocationLogoutAllConsumer,
                        AdminSessionRevocationRefreshReuseConsumer,
                        UserSessionRevocationLogoutAllConsumer,
                        UserSessionRevocationRefreshReuseConsumer,
                    ],
                    [AuthRevocationJobTestModule],
                ),
            ],
        });

        builder.overrideProvider(TOKEN_ERROR_REPORTER_PORT).useValue({ report });
        module = await builder.compile();
        boss = module.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT);
        database = module.get<NodePgDatabase>(TOKEN_DATABASE_CLIENT);
        logoutAllHandler = module.get(LogoutAllCommandHandler);
        refreshTokensHandler = module.get(RefreshTokensCommandHandler);

        for (const queueName of FOLLOW_UP_QUEUES) {
            await boss.createQueue(queueName, { policy: 'standard' });
        }

        await module.init();
    });

    afterAll(async () => {
        if (!module || !boss || !database) {
            return;
        }

        for (const queueName of SOURCE_QUEUES) {
            await boss.offWork(queueName);
        }

        for (const queueName of [...SOURCE_QUEUES, ...FOLLOW_UP_QUEUES]) {
            for (const aggregateId of aggregateIds) {
                const jobs = await boss.findJobs<Job>(queueName, { data: { aggregateId } });

                if (jobs.length > 0) {
                    await boss.deleteJob(
                        queueName,
                        jobs.map((job) => job.id),
                    );
                }
            }
        }

        for (const aggregateId of aggregateIds) {
            await database.delete(audit).where(or(eq(audit.actorId, aggregateId), eq(audit.targetId, aggregateId)));
            await database.delete(admin).where(eq(admin.id, aggregateId));
            await database.delete(user).where(eq(user.id, aggregateId));
        }

        await module.close();
    });

    it.each(CASES)(
        'delivers $cause for $principalType only through its owner queue and commits every owner effect',
        async ({ principalType, cause, sourceQueue, sessionQueue, noticeQueue }) => {
            const aggregateId = uuidv7();
            aggregateIds.push(aggregateId);
            await insertPrincipal(aggregateId, principalType);

            if (cause === 'logout-all') {
                await runWithAuditContext(
                    {
                        actorId: aggregateId,
                        actorType: principalType,
                        remoteAddress: '127.0.0.1',
                        route: '/test/auth/logout-all',
                        method: 'POST',
                    },
                    () =>
                        logoutAllHandler.execute(
                            new LogoutAllCommand(
                                { key: randomUUID(), canonicalValue: JSON.stringify(['POST', '/test/LogoutAll']) },
                                aggregateId,
                                principalType,
                            ),
                        ),
                );
            } else {
                verifyRefreshToken.mockResolvedValueOnce({
                    sub: aggregateId,
                    principalType,
                    sid: uuidv7(),
                    sessionExpiresAt: 2_000_000_000,
                    exp: 1_900_000_000,
                    jti: uuidv7(),
                    sessionVersion: 0,
                    type: REFRESH_TOKEN_TYPE,
                });
                getRefreshState.mockResolvedValueOnce({
                    permissions: [],
                    sessionVersion: 0,
                });
                rotateSession.mockResolvedValueOnce({ outcome: RotateSessionOutcome.REUSE_DETECTED, session: null });

                await expect(
                    refreshTokensHandler.execute(
                        new RefreshTokensCommand(
                            { key: randomUUID(), canonicalValue: 'refresh-fixture' },
                            'reused-refresh-token',
                        ),
                    ),
                ).rejects.toBeInstanceOf(UnauthenticatedException);
            }

            await expect
                .poll(async () => (await findJobs(sourceQueue, aggregateId))[0]?.state, {
                    timeout: 15_000,
                    interval: 100,
                })
                .toBe('completed');

            const sourceJobs = await findJobs(sourceQueue, aggregateId),
                ownerState = await readPrincipalState(aggregateId, principalType),
                auditRows = await database
                    .select({
                        action: audit.action,
                        actorId: audit.actorId,
                        targetId: audit.targetId,
                        detail: audit.detail,
                    })
                    .from(audit)
                    .where(or(eq(audit.actorId, aggregateId), eq(audit.targetId, aggregateId))),
                sessionJobs = await findJobs(sessionQueue, aggregateId),
                noticeJobs = await findJobs(noticeQueue, aggregateId),
                expectedProducerAudit =
                    cause === 'logout-all' ? AuthAuditAction.LOGOUT_ALL : AuthAuditAction.REFRESH_REUSE_DETECTED;

            expect(sourceJobs).toHaveLength(1);
            expect(sourceJobs[0]?.data.deliveryId).toMatch(/^[0-9a-f-]{36}$/);
            expect(sourceJobs[0]?.data).toEqual({
                deliveryId: sourceJobs[0]?.data.deliveryId,
                aggregateId,
            });
            expect(ownerState).toEqual({ version: 1, sessionVersion: 1, revocationVersion: 1 });
            expect(auditRows).toHaveLength(2);
            expect(auditRows).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        action: expectedProducerAudit,
                        detail: { deliveryId: sourceJobs[0]?.data.deliveryId },
                    }),
                    {
                        action:
                            principalType === PrincipalType.ADMIN
                                ? AdminAuditAction.ADMIN_SESSIONS_REVOKED
                                : UserAuditAction.USER_SESSIONS_REVOKED,
                        actorId: null,
                        targetId: aggregateId,
                        detail: {
                            deliveryId: sourceJobs[0]?.data.deliveryId,
                            reason: cause === 'logout-all' ? 'logout_all' : 'refresh_reuse',
                            sessionVersion: '1',
                        },
                    },
                ]),
            );
            expect(sessionJobs).toHaveLength(1);
            expect(sessionJobs[0]?.data.aggregateId).toBe(aggregateId);
            expect(noticeJobs).toHaveLength(cause === 'refresh-reuse' ? 1 : 0);
            if (cause === 'refresh-reuse') {
                expect(noticeJobs[0]?.data.payload).toEqual({
                    recipientEmail: `${aggregateId}@example.test`,
                    recipientName: 'Auth queue integration test',
                });
            }

            for (const wrongSourceQueue of SOURCE_QUEUES.filter((queueName) => queueName !== sourceQueue)) {
                await expect(findJobs(wrongSourceQueue, aggregateId)).resolves.toHaveLength(0);
            }

            const wrongOwnerQueues = FOLLOW_UP_QUEUES.filter(
                (queueName) => queueName !== sessionQueue && queueName !== noticeQueue,
            );
            for (const wrongOwnerQueue of wrongOwnerQueues) {
                await expect(findJobs(wrongOwnerQueue, aggregateId)).resolves.toHaveLength(0);
            }
        },
        20_000,
    );

    /**
     * Inserts one active principal at version zero.
     *
     * @param aggregateId Principal identifier
     * @param principalType Owning context
     */
    async function insertPrincipal(aggregateId: string, principalType: PrincipalType) {
        const values = {
            id: aggregateId,
            email: `${aggregateId}@example.test`,
            name: 'Auth queue integration test',
            password: 'not-used-by-this-test',
        } as const;

        if (principalType === PrincipalType.ADMIN) {
            await database.insert(admin).values(values);
        } else {
            await database.insert(user).values({ ...values, avatarKey: `avatar/user/${aggregateId}` });
        }
    }

    /**
     * Reads the persisted optimistic-lock and session counters.
     *
     * @param aggregateId Principal identifier
     * @param principalType Owning context
     * @returns Persisted versions after owner consumption
     */
    async function readPrincipalState(aggregateId: string, principalType: PrincipalType) {
        const selection = {
            version: user.version,
            sessionVersion: user.sessionVersion,
            revocationVersion: user.revocationVersion,
        } as const;

        if (principalType === PrincipalType.ADMIN) {
            return (
                await database
                    .select({
                        version: admin.version,
                        sessionVersion: admin.sessionVersion,
                        revocationVersion: admin.revocationVersion,
                    })
                    .from(admin)
                    .where(eq(admin.id, aggregateId))
            )[0];
        }

        return (await database.select(selection).from(user).where(eq(user.id, aggregateId)))[0];
    }

    /**
     * Finds jobs belonging to one test principal in a named queue.
     *
     * @param queueName Queue to inspect
     * @param aggregateId Test principal identifier
     * @returns Matching persisted jobs
     */
    function findJobs(queueName: string, aggregateId: string) {
        return boss.findJobs<Job>(queueName, { data: { aggregateId } });
    }
});
