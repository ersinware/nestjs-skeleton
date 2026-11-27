/**
 * @file handler.spec.ts
 * @description Verifies the administrator-specific credential login result.
 */

import { ConfigService } from '@nestjs/config';
import { ENV } from 'src/core/config';
import { ACCESS_TOKEN_TYPE, AccessTokenLifetimePolicy, REFRESH_TOKEN_TYPE } from 'src/core/security/auth';
import { OpenSessionOutcome, ReplaySessionOutcome, SessionOutcome } from 'src/core/security/session';
import type { ITokenPort } from 'src/core/security/token';
import { LoginAdminCommand } from 'src/module/auth/application/command/login-admin/command';
import { LoginAdminCommandHandler } from 'src/module/auth/application/command/login-admin/handler';
import type { AuthIdentity, IIdentityReaderPort } from 'src/module/auth/application/command/port/identity-reader.port';
import { PrincipalType } from 'src/shared/domain/principal';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('LoginAdminCommandHandler', () => {
    /**
     * Identity supplied by the administrator reader for a valid account.
     */
    const identity: AuthIdentity = {
        id: 'administrator',
        password: 'stored-hash',
        requiresActivation: false,
        permissions: [],
        isBanned: false,
        sessionVersion: 2,
    };

    let /**
         * Supplies the account record for the current login scenario.
         */
        getCredentialsByEmail: Mock<IIdentityReaderPort['getCredentialsByEmail']>,
        /**
         * Runs the actual shared login and enforces the admin-only result.
         */
        handler: LoginAdminCommandHandler,
        /**
         * Carries a credential login request into the handler.
         */
        command: LoginAdminCommand;

    beforeEach(() => {
        getCredentialsByEmail = vi.fn<IIdentityReaderPort['getCredentialsByEmail']>().mockResolvedValue(identity);
        handler = new LoginAdminCommandHandler(
            { getCredentialsByEmail, getRefreshState: vi.fn() },
            {
                hashPassword: vi.fn(),
                verifyPassword: vi.fn().mockResolvedValue(true),
                simulatePasswordVerify: vi.fn(),
                hmacSha256: vi.fn().mockReturnValue('fingerprint'),
                verifyHmacSha256: vi.fn(),
            },
            {
                sign: vi.fn<ITokenPort<typeof ACCESS_TOKEN_TYPE>['sign']>().mockResolvedValue('access'),
                verify: vi.fn<() => Promise<never>>(),
            },
            {
                sign: vi.fn<ITokenPort<typeof REFRESH_TOKEN_TYPE>['sign']>().mockResolvedValue('refresh'),
                verify: vi.fn<() => Promise<never>>(),
            },
            {
                findSessionRequestReplay: vi
                    .fn()
                    .mockResolvedValue({ outcome: ReplaySessionOutcome.NOT_FOUND, session: null }),
                openSession: vi.fn().mockResolvedValue({
                    outcome: OpenSessionOutcome.OPENED,
                    session: {
                        principalType: PrincipalType.ADMIN,
                        sessionVersion: identity.sessionVersion,
                        sid: 'admin-session',
                        refreshCredentialId: 'admin-refresh',
                        sessionExpiresAt: 2_000_000_000,
                        refreshExpiresAt: 1_900_000_000,
                    },
                }),
                rotateSession: vi.fn(),
                closeSession: vi.fn(),
                isSessionActive: vi.fn(),
                setVersion: vi.fn(),
                getVersion: vi.fn(),
            },
            { record: vi.fn() },
            new AccessTokenLifetimePolicy(new ConfigService({ [ENV.JWT_ACCESS_TTL]: '15m' })),
        );
        command = new LoginAdminCommand(
            { key: 'login-key', canonicalValue: 'canonical-admin-login' },
            'admin@example.test',
            'supplied-password',
        );
    });

    it('authenticates against the administrator context and returns only the token pair', async () => {
        await expect(handler.execute(command)).resolves.toStrictEqual({
            accessToken: 'access',
            refreshToken: 'refresh',
        });
        expect(getCredentialsByEmail).toHaveBeenCalledExactlyOnceWith(PrincipalType.ADMIN, command.email);
    });

    it('rejects an unexpected activation outcome as a system failure', async () => {
        getCredentialsByEmail.mockResolvedValue({ ...identity, requiresActivation: true });

        await expect(handler.execute(command)).rejects.toMatchObject({
            kind: ExceptionKind.SYSTEM,
            context: { outcome: SessionOutcome.ACTIVATION_REQUIRED },
        });
    });
});
