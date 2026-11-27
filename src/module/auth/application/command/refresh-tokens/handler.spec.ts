/**
 * @file handler.spec.ts
 * @description Verifies refresh decisions, winning session claims, and reuse evidence.
 */

import { ConfigService } from '@nestjs/config';
import { ENV } from 'src/core/config';
import type { ITransactionPort } from 'src/core/database';
import type { IJobQueueWriterPort } from 'src/core/job-queue';
import type { IAuditPort } from 'src/core/observability/audit';
import {
    ACCESS_TOKEN_TYPE,
    AccessTokenLifetimePolicy,
    REFRESH_TOKEN_TYPE,
    type AccessTokenPayload,
    type RefreshTokenPayload,
} from 'src/core/security/auth';
import type { IHashingPort } from 'src/core/security/hashing';
import {
    ReplaySessionOutcome,
    RotateSessionOutcome,
    type ISessionPort,
    type SessionRegistration,
} from 'src/core/security/session';
import type { ITokenPort } from 'src/core/security/token';
import type { IIdentityReaderPort } from 'src/module/auth/application/command/port/identity-reader.port';
import {
    RefreshTokensCommand,
    RefreshTokensRejectionMessage,
} from 'src/module/auth/application/command/refresh-tokens/command';
import { RefreshTokensCommandHandler } from 'src/module/auth/application/command/refresh-tokens/handler';
import { AuthAuditAction } from 'src/module/auth/shared/auth-audit';
import { AdminSessionRevocationJobQueue } from 'src/shared/domain/admin';
import { Permission, PrincipalType } from 'src/shared/domain/principal';
import { UserSessionRevocationJobQueue } from 'src/shared/domain/user';
import {
    DependencyUnavailableException,
    ExceptionKind,
    ResourceConflictMessage,
    ResourceNotFoundException,
    UnauthenticatedException,
    UnauthenticatedMessage,
} from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('RefreshTokensCommandHandler', () => {
    /**
     * Narrows the generic token verifier to the refresh payload read by the handler.
     */
    type VerifyRefreshToken = (
        ...args: Parameters<ITokenPort<typeof REFRESH_TOKEN_TYPE>['verify']>
    ) => Promise<RefreshTokenPayload>;

    const /**
         * Fixed clock for credential expiry and access lifetime decisions, in epoch seconds.
         */
        now = 1_800_000_000,
        /**
         * Original credential and absolute session deadline.
         */
        presentedProof: RefreshTokenPayload = {
            type: REFRESH_TOKEN_TYPE,
            sub: 'admin-1',
            principalType: PrincipalType.ADMIN,
            sid: 'stable-session',
            jti: 'old-jti',
            sessionVersion: 1,
            exp: now + 300,
            sessionExpiresAt: now + 3600,
        },
        /**
         * Winning registration for the stable session after rotation.
         */
        session: SessionRegistration = {
            principalType: presentedProof.principalType,
            sid: presentedProof.sid,
            sessionVersion: 2,
            sessionExpiresAt: presentedProof.sessionExpiresAt,
            refreshCredentialId: 'new-jti',
            refreshExpiresAt: now + 600,
        };

    let /**
         * Signs access claims derived from the winning registration.
         */
        accessSign: Mock<ITokenPort<typeof ACCESS_TOKEN_TYPE>['sign']>,
        /**
         * Verifies the presented refresh credential.
         */
        refreshVerify: Mock<VerifyRefreshToken>,
        /**
         * Signs replacement refresh claims from the winning registration.
         */
        refreshSign: Mock<ITokenPort<typeof REFRESH_TOKEN_TYPE>['sign']>,
        /**
         * Digests the request canonical value for replay identity.
         */
        hmacSha256: Mock<IHashingPort['hmacSha256']>,
        /**
         * Reads current account eligibility and claims.
         */
        getRefreshState: Mock<IIdentityReaderPort['getRefreshState']>,
        /**
         * Finds retained success before mutation.
         */
        findSessionRequestReplay: Mock<ISessionPort['findSessionRequestReplay']>,
        /**
         * Settles refresh rotation or replay at the store boundary.
         */
        rotateSession: Mock<ISessionPort['rotateSession']>,
        /**
         * Submits the revocation request when reuse is detected.
         */
        enqueue: Mock<IJobQueueWriterPort['enqueue']>,
        /**
         * Runs the transaction for reuse-remediation writes.
         */
        start: Mock<ITransactionPort['start']>,
        /**
         * Writes evidence for concurrent replay or detected reuse.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Executes refresh with fresh port mocks.
         */
        handler: RefreshTokensCommandHandler;

    /**
     * Creates the command and canonical identity of a refresh request.
     *
     * @returns A fresh command for the presented credential.
     */
    function createCommand(): RefreshTokensCommand {
        return new RefreshTokensCommand(
            { key: '1f7dc607-6b09-4cdb-b2d0-513ffb0aadc6', canonicalValue: 'refresh-request-fixture' },
            'old-refresh',
        );
    }

    beforeEach(() => {
        vi.spyOn(Date, 'now').mockReturnValue(now * 1000);

        accessSign = vi.fn<ITokenPort<typeof ACCESS_TOKEN_TYPE>['sign']>().mockResolvedValue('access');
        refreshVerify = vi.fn<VerifyRefreshToken>().mockResolvedValue(presentedProof);
        refreshSign = vi.fn<ITokenPort<typeof REFRESH_TOKEN_TYPE>['sign']>().mockResolvedValue('refresh');
        hmacSha256 = vi.fn<IHashingPort['hmacSha256']>().mockReturnValue('fingerprint');
        getRefreshState = vi.fn<IIdentityReaderPort['getRefreshState']>().mockResolvedValue({
            sessionVersion: session.sessionVersion,
            permissions: [Permission.HEALTH_DETAIL_READ],
        });
        findSessionRequestReplay = vi.fn<ISessionPort['findSessionRequestReplay']>().mockResolvedValue({
            outcome: ReplaySessionOutcome.NOT_FOUND,
            session: null,
        });
        rotateSession = vi.fn<ISessionPort['rotateSession']>().mockResolvedValue({
            outcome: RotateSessionOutcome.ROTATED,
            session,
        });
        enqueue = vi.fn<IJobQueueWriterPort['enqueue']>().mockResolvedValue(undefined);
        start = vi.fn<ITransactionPort['start']>().mockImplementation((work) => work());
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);

        handler = new RefreshTokensCommandHandler(
            { sign: accessSign, verify: vi.fn() },
            { verify: refreshVerify as ITokenPort<typeof REFRESH_TOKEN_TYPE>['verify'], sign: refreshSign },
            { hmacSha256 } satisfies Pick<IHashingPort, 'hmacSha256'> as unknown as IHashingPort,
            { getRefreshState, getCredentialsByEmail: vi.fn() },
            { findSessionRequestReplay, rotateSession } satisfies Pick<
                ISessionPort,
                'findSessionRequestReplay' | 'rotateSession'
            > as unknown as ISessionPort,
            { enqueue },
            { start: start as ITransactionPort['start'], join: vi.fn() },
            { record },
            new AccessTokenLifetimePolicy(new ConfigService({ [ENV.JWT_ACCESS_TTL]: '15m' })),
        );
    });

    describe('credential and account eligibility', () => {
        it('normalizes token verification refusal without attempting replay or rotation', async () => {
            const error = new UnauthenticatedException('Verifier details.');
            refreshVerify.mockRejectedValueOnce(error);

            await expect(handler.execute(createCommand())).rejects.toMatchObject({
                kind: ExceptionKind.UNAUTHENTICATED,
                message: UnauthenticatedMessage.DEFAULT,
                cause: error,
            });
            expect(findSessionRequestReplay).not.toHaveBeenCalled();
            expect(rotateSession).not.toHaveBeenCalled();
            expect(accessSign).not.toHaveBeenCalled();
            expect(refreshSign).not.toHaveBeenCalled();
        });

        it('passes through other verification failures without touching session state', async () => {
            const error = new Error('Verification failed.');
            refreshVerify.mockRejectedValueOnce(error);

            await expect(handler.execute(createCommand())).rejects.toBe(error);
            expect(findSessionRequestReplay).not.toHaveBeenCalled();
            expect(rotateSession).not.toHaveBeenCalled();
        });

        it('rejects the absolute expiration boundary before even checking retained success', async () => {
            vi.spyOn(Date, 'now').mockReturnValue(presentedProof.sessionExpiresAt * 1000);
            findSessionRequestReplay.mockResolvedValueOnce({ outcome: ReplaySessionOutcome.REPLAYED, session });

            await expect(handler.execute(createCommand())).rejects.toMatchObject({
                kind: ExceptionKind.UNAUTHENTICATED,
            });
            expect(findSessionRequestReplay).not.toHaveBeenCalled();
            expect(accessSign).not.toHaveBeenCalled();
            expect(refreshSign).not.toHaveBeenCalled();
        });

        it('rejects an expired credential at the exact boundary when there is no retained success', async () => {
            refreshVerify.mockResolvedValueOnce({ ...presentedProof, exp: now });

            await expect(handler.execute(createCommand())).rejects.toMatchObject({
                kind: ExceptionKind.UNAUTHENTICATED,
            });
            expect(getRefreshState).not.toHaveBeenCalled();
            expect(rotateSession).not.toHaveBeenCalled();
            expect(accessSign).not.toHaveBeenCalled();
            expect(refreshSign).not.toHaveBeenCalled();
        });

        it('normalizes an ineligible or missing account without rotation or refusal audit', async () => {
            const error = new ResourceNotFoundException();
            getRefreshState.mockRejectedValueOnce(error);

            await expect(handler.execute(createCommand())).rejects.toMatchObject({
                kind: ExceptionKind.UNAUTHENTICATED,
                message: UnauthenticatedMessage.DEFAULT,
                cause: error,
            });
            expect(rotateSession).not.toHaveBeenCalled();
            expect(accessSign).not.toHaveBeenCalled();
            expect(refreshSign).not.toHaveBeenCalled();
            expect(record).not.toHaveBeenCalled();
        });

        it('passes through an identity store outage without rotating or signing', async () => {
            const error = new DependencyUnavailableException();
            getRefreshState.mockRejectedValueOnce(error);

            await expect(handler.execute(createCommand())).rejects.toBe(error);
            expect(rotateSession).not.toHaveBeenCalled();
            expect(accessSign).not.toHaveBeenCalled();
            expect(refreshSign).not.toHaveBeenCalled();
        });
    });

    describe('rotation and retained success', () => {
        it('rotates the original session and signs tokens using the winning registration', async () => {
            const command = createCommand(),
                requestIdentity = { key: command.idempotencyRequest.key, fingerprint: 'fingerprint' } as const;

            await expect(handler.execute(command)).resolves.toEqual({ accessToken: 'access', refreshToken: 'refresh' });
            expect(refreshVerify).toHaveBeenCalledExactlyOnceWith(command.refreshToken, REFRESH_TOKEN_TYPE, {
                ignoreExpiration: true,
            });
            expect(hmacSha256).toHaveBeenCalledExactlyOnceWith(
                'session:request-fingerprint',
                command.idempotencyRequest.canonicalValue,
            );
            expect(findSessionRequestReplay).toHaveBeenCalledExactlyOnceWith(
                requestIdentity,
                presentedProof.sub,
                presentedProof.principalType,
            );
            expect(getRefreshState).toHaveBeenCalledExactlyOnceWith(
                presentedProof.principalType,
                presentedProof.sub,
                presentedProof.sessionVersion,
            );
            expect(rotateSession).toHaveBeenCalledExactlyOnceWith(
                requestIdentity,
                presentedProof.sub,
                presentedProof.jti,
                {
                    principalType: presentedProof.principalType,
                    sessionVersion: session.sessionVersion,
                    sid: presentedProof.sid,
                    sessionExpiresAt: presentedProof.sessionExpiresAt,
                },
            );
            expect(accessSign).toHaveBeenCalledExactlyOnceWith(ACCESS_TOKEN_TYPE, {
                sub: presentedProof.sub,
                sid: session.sid,
                principalType: session.principalType,
                sessionVersion: session.sessionVersion,
                permissions: [Permission.HEALTH_DETAIL_READ],
                exp: session.refreshExpiresAt,
            } satisfies Omit<AccessTokenPayload, 'type'>);
            expect(refreshSign).toHaveBeenCalledExactlyOnceWith(REFRESH_TOKEN_TYPE, {
                sub: presentedProof.sub,
                sid: session.sid,
                principalType: session.principalType,
                sessionVersion: session.sessionVersion,
                jti: session.refreshCredentialId,
                sessionExpiresAt: session.sessionExpiresAt,
                exp: session.refreshExpiresAt,
            } satisfies Omit<RefreshTokenPayload, 'type'>);
        });

        it('reissues retained live credentials with current claims even after the original credential expires', async () => {
            refreshVerify.mockResolvedValueOnce({ ...presentedProof, exp: now });
            findSessionRequestReplay.mockResolvedValueOnce({ outcome: ReplaySessionOutcome.REPLAYED, session });

            await expect(handler.execute(createCommand())).resolves.toEqual({
                accessToken: 'access',
                refreshToken: 'refresh',
            });
            expect(getRefreshState).toHaveBeenCalledExactlyOnceWith(
                presentedProof.principalType,
                presentedProof.sub,
                session.sessionVersion,
            );
            expect(accessSign).toHaveBeenCalledWith(
                ACCESS_TOKEN_TYPE,
                expect.objectContaining({
                    sessionVersion: session.sessionVersion,
                    permissions: [Permission.HEALTH_DETAIL_READ],
                }),
            );
            expect(refreshSign).toHaveBeenCalledWith(
                REFRESH_TOKEN_TYPE,
                expect.objectContaining({ jti: session.refreshCredentialId }),
            );
            expect(rotateSession).not.toHaveBeenCalled();
            expect(enqueue).not.toHaveBeenCalled();
            expect(record).not.toHaveBeenCalled();
        });

        it('rereads claims for the competing winner discovered during rotation', async () => {
            const winner = { ...session, sessionVersion: 3, refreshCredentialId: 'winner-jti' } as const;

            rotateSession.mockResolvedValueOnce({ outcome: ReplaySessionOutcome.REPLAYED, session: winner });
            getRefreshState.mockResolvedValueOnce({ sessionVersion: session.sessionVersion, permissions: [] });
            getRefreshState.mockResolvedValueOnce({
                sessionVersion: winner.sessionVersion,
                permissions: [Permission.AUDIT_TRAIL_RECORD_READ],
            });

            await expect(handler.execute(createCommand())).resolves.toEqual({
                accessToken: 'access',
                refreshToken: 'refresh',
            });
            expect(getRefreshState.mock.calls).toEqual([
                [presentedProof.principalType, presentedProof.sub, presentedProof.sessionVersion],
                [presentedProof.principalType, presentedProof.sub, winner.sessionVersion],
            ]);
            expect(accessSign).toHaveBeenCalledWith(
                ACCESS_TOKEN_TYPE,
                expect.objectContaining({
                    sessionVersion: winner.sessionVersion,
                    permissions: [Permission.AUDIT_TRAIL_RECORD_READ],
                }),
            );
            expect(refreshSign).toHaveBeenCalledWith(
                REFRESH_TOKEN_TYPE,
                expect.objectContaining({ sessionVersion: winner.sessionVersion, jti: winner.refreshCredentialId }),
            );
            expect(enqueue).not.toHaveBeenCalled();
            expect(record).not.toHaveBeenCalled();
        });

        it.each([
            {
                outcome: ReplaySessionOutcome.CONFLICT,
                kind: ExceptionKind.RESOURCE_CONFLICT,
                message: ResourceConflictMessage.IDEMPOTENCY_KEY_CONFLICT,
            },
            {
                outcome: ReplaySessionOutcome.REPLAY_UNAVAILABLE,
                kind: ExceptionKind.UNAUTHENTICATED,
                message: UnauthenticatedMessage.DEFAULT,
            },
            {
                outcome: ReplaySessionOutcome.SESSION_UNAVAILABLE,
                kind: ExceptionKind.UNAUTHENTICATED,
                message: UnauthenticatedMessage.DEFAULT,
            },
            {
                outcome: ReplaySessionOutcome.VERSION_SUPERSEDED,
                kind: ExceptionKind.UNAUTHENTICATED,
                message: UnauthenticatedMessage.DEFAULT,
            },
        ] as const)(
            'rejects retained $outcome without rotating, signing, or requesting revocation',
            async ({ outcome, kind, message }) => {
                findSessionRequestReplay.mockResolvedValueOnce({ outcome, session: null });

                await expect(handler.execute(createCommand())).rejects.toMatchObject({ kind, message });
                expect(rotateSession).not.toHaveBeenCalled();
                expect(accessSign).not.toHaveBeenCalled();
                expect(refreshSign).not.toHaveBeenCalled();
                expect(enqueue).not.toHaveBeenCalled();
                expect(record).not.toHaveBeenCalled();
            },
        );

        it('reports an idempotency key conflict discovered during rotation', async () => {
            rotateSession.mockResolvedValueOnce({ outcome: ReplaySessionOutcome.CONFLICT, session: null });

            await expect(handler.execute(createCommand())).rejects.toMatchObject({
                kind: ExceptionKind.RESOURCE_CONFLICT,
                message: ResourceConflictMessage.IDEMPOTENCY_KEY_CONFLICT,
            });
            expect(accessSign).not.toHaveBeenCalled();
            expect(refreshSign).not.toHaveBeenCalled();
            expect(enqueue).not.toHaveBeenCalled();
            expect(record).not.toHaveBeenCalled();
        });

        it.each([
            ReplaySessionOutcome.REPLAY_UNAVAILABLE,
            ReplaySessionOutcome.SESSION_UNAVAILABLE,
            ReplaySessionOutcome.VERSION_SUPERSEDED,
            RotateSessionOutcome.SESSION_CLOSED,
            RotateSessionOutcome.SESSION_UNAVAILABLE,
            RotateSessionOutcome.VERSION_SUPERSEDED,
        ] as const)('rejects rotation outcome %s without signing or recording reuse', async (outcome) => {
            rotateSession.mockResolvedValueOnce({ outcome, session: null });

            await expect(handler.execute(createCommand())).rejects.toMatchObject({
                kind: ExceptionKind.UNAUTHENTICATED,
            });
            expect(accessSign).not.toHaveBeenCalled();
            expect(refreshSign).not.toHaveBeenCalled();
            expect(enqueue).not.toHaveBeenCalled();
            expect(record).not.toHaveBeenCalled();
        });

        it('passes through rotation store failure without signing replacement credentials', async () => {
            const error = new DependencyUnavailableException();
            rotateSession.mockRejectedValueOnce(error);

            await expect(handler.execute(createCommand())).rejects.toBe(error);
            expect(accessSign).not.toHaveBeenCalled();
            expect(refreshSign).not.toHaveBeenCalled();
            expect(enqueue).not.toHaveBeenCalled();
        });
    });

    describe('reuse decisions', () => {
        it('audits concurrent replay and returns a conflict without issuing tokens or requesting revocation', async () => {
            rotateSession.mockResolvedValueOnce({ outcome: RotateSessionOutcome.CONCURRENT_REPLAY, session: null });

            await expect(handler.execute(createCommand())).rejects.toMatchObject({
                kind: ExceptionKind.RESOURCE_CONFLICT,
                message: RefreshTokensRejectionMessage.CONCURRENT_REFRESH,
            });
            expect(record).toHaveBeenCalledExactlyOnceWith({
                action: AuthAuditAction.REFRESH_CONCURRENT_REPLAY,
                targetId: presentedProof.sub,
            });
            expect(enqueue).not.toHaveBeenCalled();
            expect(accessSign).not.toHaveBeenCalled();
            expect(refreshSign).not.toHaveBeenCalled();
        });

        it.each([
            { principalType: PrincipalType.USER, queueName: UserSessionRevocationJobQueue.REFRESH_REUSE },
            { principalType: PrincipalType.ADMIN, queueName: AdminSessionRevocationJobQueue.REFRESH_REUSE },
        ])(
            'requests $principalType reuse remediation and correlates the audit evidence',
            async ({ principalType, queueName }) => {
                refreshVerify.mockResolvedValueOnce({ ...presentedProof, sub: 'principal-1', principalType });
                getRefreshState.mockResolvedValueOnce({ sessionVersion: session.sessionVersion, permissions: [] });
                rotateSession.mockResolvedValueOnce({ outcome: RotateSessionOutcome.REUSE_DETECTED, session: null });

                await expect(handler.execute(createCommand())).rejects.toMatchObject({
                    kind: ExceptionKind.UNAUTHENTICATED,
                });

                const deliveryId = enqueue.mock.calls[0]?.[0][0]?.deliveryId;

                expect(start).toHaveBeenCalledTimes(1);
                expect(deliveryId).toEqual(expect.any(String));
                expect(enqueue).toHaveBeenCalledExactlyOnceWith([
                    { aggregateId: 'principal-1', queueName, deliveryId },
                ]);
                expect(record).toHaveBeenCalledExactlyOnceWith({
                    action: AuthAuditAction.REFRESH_REUSE_DETECTED,
                    targetId: 'principal-1',
                    detail: { deliveryId },
                });
                expect(accessSign).not.toHaveBeenCalled();
                expect(refreshSign).not.toHaveBeenCalled();
            },
        );

        it('passes through failure to enqueue reuse remediation without recording acceptance', async () => {
            rotateSession.mockResolvedValueOnce({ outcome: RotateSessionOutcome.REUSE_DETECTED, session: null });

            const error = new DependencyUnavailableException();
            enqueue.mockRejectedValueOnce(error);

            await expect(handler.execute(createCommand())).rejects.toBe(error);
            expect(record).not.toHaveBeenCalled();
            expect(accessSign).not.toHaveBeenCalled();
            expect(refreshSign).not.toHaveBeenCalled();
        });

        it('passes through a failed remediation commit after both writes complete', async () => {
            rotateSession.mockResolvedValueOnce({ outcome: RotateSessionOutcome.REUSE_DETECTED, session: null });

            const error = new DependencyUnavailableException();
            start.mockImplementationOnce(async (work) => {
                await work();
                throw error;
            });

            await expect(handler.execute(createCommand())).rejects.toBe(error);
            expect(enqueue).toHaveBeenCalledTimes(1);
            expect(record).toHaveBeenCalledTimes(1);
            expect(accessSign).not.toHaveBeenCalled();
            expect(refreshSign).not.toHaveBeenCalled();
        });
    });
});
