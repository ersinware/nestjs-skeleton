/**
 * @file handler.spec.ts
 * @description Verifies logout proof handling, stable session identity, and closure failures.
 */

import { REFRESH_TOKEN_TYPE, type RefreshTokenPayload } from 'src/core/security/auth';
import type { ISessionPort } from 'src/core/security/session';
import type { ITokenPort } from 'src/core/security/token';
import { LogoutCommand } from 'src/module/auth/application/command/logout/command';
import { LogoutCommandHandler } from 'src/module/auth/application/command/logout/handler';
import { PrincipalType } from 'src/shared/domain/principal';
import { DependencyUnavailableException, UnauthenticatedException } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('LogoutCommandHandler', () => {
    /**
     * Narrows the generic token verifier to the refresh payload read by the handler.
     */
    type VerifyRefreshToken = (
        ...args: Parameters<ITokenPort<typeof REFRESH_TOKEN_TYPE>['verify']>
    ) => Promise<RefreshTokenPayload>;

    /**
     * Absolute expiry of the fixture session.
     */
    const sessionExpiresAt = 2_000_000_000;

    let /**
         * Verifies the presented refresh credential.
         */
        verify: Mock<VerifyRefreshToken>,
        /**
         * Removes the session named by the verified credential.
         */
        closeSession: Mock<ISessionPort['closeSession']>,
        /**
         * Executes logout with fresh port mocks.
         */
        handler: LogoutCommandHandler;

    beforeEach(() => {
        vi.spyOn(Date, 'now').mockReturnValue((sessionExpiresAt - 1) * 1000);

        verify = vi.fn<VerifyRefreshToken>().mockResolvedValue({
            sub: 'user-1',
            principalType: PrincipalType.USER,
            sid: 'stable-session',
            jti: 'old-credential',
            sessionVersion: 1,
            exp: sessionExpiresAt - 60,
            sessionExpiresAt,
            type: REFRESH_TOKEN_TYPE,
        });
        closeSession = vi.fn<ISessionPort['closeSession']>().mockResolvedValue(undefined);
        handler = new LogoutCommandHandler(
            { verify: verify as ITokenPort<typeof REFRESH_TOKEN_TYPE>['verify'], sign: vi.fn() },
            { closeSession } satisfies Pick<ISessionPort, 'closeSession'> as unknown as ISessionPort,
        );
    });

    it('closes the signed stable session when only the refresh credential has expired', async () => {
        const refreshToken = 'old-refresh';

        await handler.execute(new LogoutCommand(refreshToken));

        expect(verify).toHaveBeenCalledExactlyOnceWith(refreshToken, REFRESH_TOKEN_TYPE, { ignoreExpiration: true });
        expect(closeSession).toHaveBeenCalledExactlyOnceWith('user-1', PrincipalType.USER, 'stable-session');
    });

    it('treats an unverifiable credential as a no-op', async () => {
        verify.mockRejectedValueOnce(new UnauthenticatedException());

        await handler.execute(new LogoutCommand('invalid'));

        expect(closeSession).not.toHaveBeenCalled();
    });

    it('leaves the session untouched at the absolute expiration boundary', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(sessionExpiresAt * 1000);

        await handler.execute(new LogoutCommand('expired-session'));

        expect(closeSession).not.toHaveBeenCalled();
    });

    it('passes through unexpected verification errors without closing a session', async () => {
        const error = new Error('Verification failed.');
        verify.mockRejectedValueOnce(error);

        await expect(handler.execute(new LogoutCommand('refresh'))).rejects.toBe(error);
        expect(closeSession).not.toHaveBeenCalled();
    });

    it('passes through a session closure failure', async () => {
        const error = new DependencyUnavailableException();
        closeSession.mockRejectedValueOnce(error);

        await expect(handler.execute(new LogoutCommand('valid'))).rejects.toBe(error);
    });
});
