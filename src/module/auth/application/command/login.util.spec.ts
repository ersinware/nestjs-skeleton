/**
 * @file login.util.spec.ts
 * @description Verifies credential preparation, session issuance, replay, and audit decisions.
 */

import { ConfigService } from '@nestjs/config';
import { ENV } from 'src/core/config';
import type { IdempotencyRequest } from 'src/core/idempotency';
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
    OpenSessionOutcome,
    ReplaySessionOutcome,
    SessionOutcome,
    type ISessionPort,
    type SessionRegistration,
} from 'src/core/security/session';
import type { ITokenPort } from 'src/core/security/token';
import { login, type CredentialLoginResult } from 'src/module/auth/application/command/login.util';
import type { AuthIdentity, IIdentityReaderPort } from 'src/module/auth/application/command/port/identity-reader.port';
import { AuthAuditAction } from 'src/module/auth/shared/auth-audit';
import { Permission, PrincipalType } from 'src/shared/domain/principal';
import {
    DependencyUnavailableException,
    ExceptionKind,
    ResourceConflictMessage,
    ResourceNotFoundException,
    UnauthenticatedMessage,
} from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('login', () => {
    const /**
         * A user with password proof and access permissions available for signing.
         */
        identity: AuthIdentity = {
            id: 'owner',
            password: 'stored-hash',
            isBanned: false,
            requiresActivation: false,
            permissions: [Permission.HEALTH_DETAIL_READ],
            sessionVersion: 2,
        },
        /**
         * Registration retained by the session port, which can have an older version than the identity.
         */
        session: SessionRegistration = {
            principalType: PrincipalType.USER,
            sessionVersion: 1,
            sid: 'retained-sid',
            refreshCredentialId: 'retained-jti',
            sessionExpiresAt: 2_000_000_000,
            refreshExpiresAt: 1_900_000_000,
        },
        /**
         * Request identity fingerprinted at the session boundary.
         */
        request: IdempotencyRequest = { key: 'request-key', canonicalValue: 'canonical-login' },
        /**
         * Password supplied for real or simulated verification.
         */
        password = 'supplied-password',
        /**
         * Signed credentials returned by the token ports.
         */
        issuedCredentials = {
            session: SessionOutcome.CREATED,
            accessToken: 'access',
            refreshToken: 'refresh',
        } as const,
        /**
         * Uniform public rejection for invalid login credentials and ineligible retained sessions.
         */
        credentialsFailure = {
            kind: ExceptionKind.UNAUTHENTICATED,
            message: UnauthenticatedMessage.CREDENTIALS,
        } as const,
        /**
         * Public rejection for a retained key belonging to another request.
         */
        requestConflict = {
            kind: ExceptionKind.RESOURCE_CONFLICT,
            message: ResourceConflictMessage.IDEMPOTENCY_KEY_CONFLICT,
        } as const;

    let /**
         * Supplies credential and eligibility data.
         */
        getCredentialsByEmail: Mock<IIdentityReaderPort['getCredentialsByEmail']>,
        /**
         * Checks the supplied password when an eligible identity has a stored hash.
         */
        verifyPassword: Mock<IHashingPort['verifyPassword']>,
        /**
         * Provides comparable password verification work for early refusals.
         */
        simulatePasswordVerify: Mock<IHashingPort['simulatePasswordVerify']>,
        /**
         * Fingerprints the request before querying the retained result.
         */
        hmacSha256: Mock<IHashingPort['hmacSha256']>,
        /**
         * Determines whether a retained login can issue credentials.
         */
        findSessionRequestReplay: Mock<ISessionPort['findSessionRequestReplay']>,
        /**
         * Requests a new session and observes the winning registration.
         */
        openSession: Mock<ISessionPort['openSession']>,
        /**
         * Captures the access claims issued for the selected session.
         */
        signAccess: Mock<ITokenPort<typeof ACCESS_TOKEN_TYPE>['sign']>,
        /**
         * Captures the refresh claims issued for the selected session.
         */
        signRefresh: Mock<ITokenPort<typeof REFRESH_TOKEN_TYPE>['sign']>,
        /**
         * Accepts audit evidence or fails its persistence.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Applies the actual access lifetime policy with an isolated configuration.
         */
        accessTokenLifetimePolicy: AccessTokenLifetimePolicy;

    /**
     * Executes login with the dependencies controlled by the current scenario.
     *
     * @returns The shared login result.
     */
    function execute(): Promise<CredentialLoginResult> {
        return login(
            {
                identityReaderPort: { getCredentialsByEmail, getRefreshState: vi.fn() },
                hashingPort: {
                    hashPassword: vi.fn(),
                    verifyPassword,
                    simulatePasswordVerify,
                    hmacSha256,
                    verifyHmacSha256: vi.fn(),
                },
                sessionPort: {
                    findSessionRequestReplay,
                    openSession,
                    rotateSession: vi.fn(),
                    closeSession: vi.fn(),
                    isSessionActive: vi.fn(),
                    setVersion: vi.fn(),
                    getVersion: vi.fn(),
                },
                accessTokenPort: { sign: signAccess, verify: vi.fn<() => Promise<never>>() },
                refreshTokenPort: { sign: signRefresh, verify: vi.fn<() => Promise<never>>() },
                auditPort: { record },
                accessTokenLifetimePolicy,
            },
            PrincipalType.USER,
            request,
            'owner@example.test',
            password,
        );
    }

    beforeEach(() => {
        getCredentialsByEmail = vi.fn<IIdentityReaderPort['getCredentialsByEmail']>().mockResolvedValue(identity);
        verifyPassword = vi.fn<IHashingPort['verifyPassword']>().mockResolvedValue(true);
        simulatePasswordVerify = vi.fn<IHashingPort['simulatePasswordVerify']>().mockResolvedValue(undefined);
        hmacSha256 = vi.fn<IHashingPort['hmacSha256']>().mockReturnValue('fingerprint');
        findSessionRequestReplay = vi
            .fn<ISessionPort['findSessionRequestReplay']>()
            .mockResolvedValue({ outcome: ReplaySessionOutcome.NOT_FOUND, session: null });
        openSession = vi.fn<ISessionPort['openSession']>().mockResolvedValue({
            outcome: OpenSessionOutcome.OPENED,
            session: { ...session, sessionVersion: identity.sessionVersion },
        });
        signAccess = vi.fn<ITokenPort<typeof ACCESS_TOKEN_TYPE>['sign']>().mockResolvedValue('access');
        signRefresh = vi.fn<ITokenPort<typeof REFRESH_TOKEN_TYPE>['sign']>().mockResolvedValue('refresh');
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);
        accessTokenLifetimePolicy = new AccessTokenLifetimePolicy(new ConfigService({ [ENV.JWT_ACCESS_TTL]: '15m' }));
        vi.spyOn(Date, 'now').mockReturnValue(1_899_999_900_000);
    });

    it('opens a session after password proof and records the successful login', async () => {
        await expect(execute()).resolves.toEqual(issuedCredentials);
        expect(hmacSha256).toHaveBeenCalledExactlyOnceWith('session:request-fingerprint', request.canonicalValue);
        expect(findSessionRequestReplay).toHaveBeenCalledExactlyOnceWith(
            { key: request.key, fingerprint: 'fingerprint' },
            identity.id,
            PrincipalType.USER,
        );
        expect(verifyPassword).toHaveBeenCalledExactlyOnceWith(identity.password, password);
        expect(findSessionRequestReplay).toHaveBeenCalledBefore(verifyPassword);
        expect(verifyPassword).toHaveBeenCalledBefore(openSession);
        expect(openSession).toHaveBeenCalledExactlyOnceWith(
            { key: request.key, fingerprint: 'fingerprint' },
            identity.id,
            PrincipalType.USER,
            identity.sessionVersion,
        );
        expect(record).toHaveBeenCalledExactlyOnceWith({
            action: AuthAuditAction.LOGIN_SUCCESS,
            targetId: identity.id,
        });
    });

    it('reissues credentials from the retained registration without opening a session or recording another success', async () => {
        findSessionRequestReplay.mockResolvedValue({ outcome: ReplaySessionOutcome.REPLAYED, session });

        await expect(execute()).resolves.toEqual(issuedCredentials);
        expect(verifyPassword).not.toHaveBeenCalled();
        expect(openSession).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
        expect(signAccess).toHaveBeenCalledExactlyOnceWith(ACCESS_TOKEN_TYPE, {
            exp: session.refreshExpiresAt,
            sub: identity.id,
            sid: session.sid,
            principalType: session.principalType,
            permissions: identity.permissions,
            sessionVersion: session.sessionVersion,
        } satisfies Omit<AccessTokenPayload, 'type'>);
        expect(signRefresh).toHaveBeenCalledExactlyOnceWith(REFRESH_TOKEN_TYPE, {
            sid: session.sid,
            sessionExpiresAt: session.sessionExpiresAt,
            exp: session.refreshExpiresAt,
            sub: identity.id,
            principalType: session.principalType,
            jti: session.refreshCredentialId,
            sessionVersion: session.sessionVersion,
        } satisfies Omit<RefreshTokenPayload, 'type'>);
    });

    it('uses the winning session without recording another success when opening returns a replay', async () => {
        openSession.mockResolvedValue({ outcome: ReplaySessionOutcome.REPLAYED, session });

        await expect(execute()).resolves.toEqual(issuedCredentials);
        expect(verifyPassword).toHaveBeenCalledBefore(openSession);
        expect(signAccess).toHaveBeenCalledWith(
            ACCESS_TOKEN_TYPE,
            expect.objectContaining({ sessionVersion: session.sessionVersion }),
        );
        expect(signRefresh).toHaveBeenCalledWith(
            REFRESH_TOKEN_TYPE,
            expect.objectContaining({ jti: session.refreshCredentialId }),
        );
        expect(record).not.toHaveBeenCalled();
    });

    it.each([
        { outcome: ReplaySessionOutcome.CONFLICT, expected: requestConflict },
        { outcome: ReplaySessionOutcome.REPLAY_UNAVAILABLE, expected: credentialsFailure },
        { outcome: ReplaySessionOutcome.SESSION_UNAVAILABLE, expected: credentialsFailure },
        { outcome: ReplaySessionOutcome.VERSION_SUPERSEDED, expected: credentialsFailure },
    ] as const)('rejects the retained decision $outcome before password proof', async ({ outcome, expected }) => {
        findSessionRequestReplay.mockResolvedValue({ outcome, session: null });

        await expect(execute()).rejects.toMatchObject(expected);
        expect(verifyPassword).not.toHaveBeenCalled();
        expect(openSession).not.toHaveBeenCalled();
        expect(signAccess).not.toHaveBeenCalled();
        expect(signRefresh).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it.each([
        { outcome: ReplaySessionOutcome.CONFLICT, expected: requestConflict },
        { outcome: ReplaySessionOutcome.REPLAY_UNAVAILABLE, expected: credentialsFailure },
        { outcome: ReplaySessionOutcome.SESSION_UNAVAILABLE, expected: credentialsFailure },
        { outcome: ReplaySessionOutcome.VERSION_SUPERSEDED, expected: credentialsFailure },
        { outcome: OpenSessionOutcome.VERSION_SUPERSEDED, expected: credentialsFailure },
    ] as const)('rejects the opening decision $outcome without issuing credentials', async ({ outcome, expected }) => {
        openSession.mockResolvedValue({ outcome, session: null });

        await expect(execute()).rejects.toMatchObject(expected);
        expect(verifyPassword).toHaveBeenCalledBefore(openSession);
        expect(signAccess).not.toHaveBeenCalled();
        expect(signRefresh).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('simulates password verification and audits an unknown account before rejecting', async () => {
        const error = new ResourceNotFoundException();
        getCredentialsByEmail.mockRejectedValue(error);

        await expect(execute()).rejects.toMatchObject({ ...credentialsFailure, cause: error });
        expect(simulatePasswordVerify).toHaveBeenCalledExactlyOnceWith(password);
        expect(simulatePasswordVerify).toHaveBeenCalledBefore(record);
        expect(record).toHaveBeenCalledExactlyOnceWith({
            action: AuthAuditAction.LOGIN_FAILED,
            reason: 'ACCOUNT_NOT_FOUND',
        });
        expect(verifyPassword).not.toHaveBeenCalled();
        expect(findSessionRequestReplay).not.toHaveBeenCalled();
        expect(openSession).not.toHaveBeenCalled();
        expect(signAccess).not.toHaveBeenCalled();
        expect(signRefresh).not.toHaveBeenCalled();
    });

    it.each([
        { reason: 'INACTIVE_ACCOUNT', account: { ...identity, isBanned: true } },
        { reason: 'PENDING_ACCOUNT', account: { ...identity, password: null } },
    ])('simulates password verification and audits a $reason refusal', async ({ reason, account }) => {
        getCredentialsByEmail.mockResolvedValue(account);

        await expect(execute()).rejects.toMatchObject(credentialsFailure);
        expect(simulatePasswordVerify).toHaveBeenCalledExactlyOnceWith(password);
        expect(simulatePasswordVerify).toHaveBeenCalledBefore(record);
        expect(record).toHaveBeenCalledExactlyOnceWith({
            action: AuthAuditAction.LOGIN_FAILED,
            reason,
            targetId: identity.id,
        });
        expect(verifyPassword).not.toHaveBeenCalled();
        expect(findSessionRequestReplay).not.toHaveBeenCalled();
        expect(openSession).not.toHaveBeenCalled();
        expect(signAccess).not.toHaveBeenCalled();
        expect(signRefresh).not.toHaveBeenCalled();
    });

    it('audits invalid password proof without rechecking replay or revealing activation eligibility', async () => {
        getCredentialsByEmail.mockResolvedValue({ ...identity, requiresActivation: true });
        verifyPassword.mockResolvedValue(false);

        await expect(execute()).rejects.toMatchObject(credentialsFailure);
        expect(findSessionRequestReplay).toHaveBeenCalledTimes(1);
        expect(openSession).not.toHaveBeenCalled();
        expect(signAccess).not.toHaveBeenCalled();
        expect(signRefresh).not.toHaveBeenCalled();
        expect(record).toHaveBeenCalledExactlyOnceWith({
            action: AuthAuditAction.LOGIN_FAILED,
            reason: 'INVALID_PASSWORD',
            targetId: identity.id,
        });
    });

    it('returns the activation outcome only after valid password proof without opening a session', async () => {
        getCredentialsByEmail.mockResolvedValue({ ...identity, requiresActivation: true });

        await expect(execute()).resolves.toEqual({ session: SessionOutcome.ACTIVATION_REQUIRED });
        expect(verifyPassword).toHaveBeenCalledBefore(record);
        expect(record).toHaveBeenCalledExactlyOnceWith({
            action: AuthAuditAction.LOGIN_FAILED,
            reason: 'PENDING_ACCOUNT',
            targetId: identity.id,
        });
        expect(openSession).not.toHaveBeenCalled();
        expect(signAccess).not.toHaveBeenCalled();
        expect(signRefresh).not.toHaveBeenCalled();
    });

    it('propagates an identity lookup outage without doing password work or creating an audit record', async () => {
        const error = new DependencyUnavailableException();
        getCredentialsByEmail.mockRejectedValue(error);

        await expect(execute()).rejects.toBe(error);
        expect(simulatePasswordVerify).not.toHaveBeenCalled();
        expect(verifyPassword).not.toHaveBeenCalled();
        expect(findSessionRequestReplay).not.toHaveBeenCalled();
        expect(openSession).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('fails the login when the successful outcome cannot be audited', async () => {
        const error = new DependencyUnavailableException();
        record.mockRejectedValue(error);

        await expect(execute()).rejects.toBe(error);
    });
});
