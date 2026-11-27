/**
 * @file authentication.guard.spec.ts
 * @description Verifies access credential checks, session admission, and verified identity publication.
 */

import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import * as audit from 'src/core/observability/audit';
import { ACCESS_TOKEN_TYPE, type AccessTokenPayload } from 'src/core/security/auth/access-token';
import { Authenticated } from 'src/core/security/auth/decorator/authenticated.decorator';
import { Public } from 'src/core/security/auth/decorator/public.decorator';
import { AuthenticationGuard } from 'src/core/security/auth/guard/authentication.guard';
import type { ISessionPort } from 'src/core/security/session';
import type { ITokenPort } from 'src/core/security/token';
import { PrincipalType } from 'src/shared/domain/principal';
import {
    DependencyUnavailableException,
    ExceptionKind,
    UnauthenticatedException,
    UnauthenticatedMessage,
} from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from 'vitest';

describe('AuthenticationGuard', () => {
    /**
     * Request fields read and written during authentication.
     */
    type RequestFixture = {
        /**
         * Credentials supplied by the client.
         */
        headers: { readonly authorization?: string };
        /**
         * Verified identity attached after session admission.
         */
        accessTokenPayload?: AccessTokenPayload;
    };

    let /**
         * Verified claims returned by the token port.
         */
        payload: AccessTokenPayload,
        /**
         * Request admitted or refused by the guard.
         */
        request: RequestFixture,
        /**
         * Captures access credential verification.
         */
        verify: Mock<ITokenPort<typeof ACCESS_TOKEN_TYPE>['verify']>,
        /**
         * Controls admission by the session store.
         */
        isSessionActive: Mock<ISessionPort['isSessionActive']>,
        /**
         * Captures identity publication to the audit context.
         */
        publishActor: MockInstance<typeof audit.publishAuditActor>,
        /**
         * Guard under test with isolated token and session ports.
         */
        guard: AuthenticationGuard;

    /**
     * Creates an HTTP context whose policy metadata is read by the authentication guard.
     *
     * @param request Request observed by the guard.
     * @param policy Optional method access declaration.
     * @returns The Nest execution context for the request.
     */
    function createContext(request: object, policy?: MethodDecorator): ExecutionContextHost {
        class ControllerFixture {
            /**
             * Target for endpoint-specific access policies.
             */
            endpoint(this: void) {}
        }

        if (policy) {
            policy(
                ControllerFixture.prototype,
                'endpoint',
                Object.getOwnPropertyDescriptor(ControllerFixture.prototype, 'endpoint')!,
            );
        }

        return new ExecutionContextHost([request], ControllerFixture, ControllerFixture.prototype.endpoint);
    }

    beforeEach(() => {
        payload = {
            sub: 'principal-1',
            sid: 'session-1',
            exp: 2_000_000_000,
            principalType: PrincipalType.ADMIN,
            permissions: [],
            sessionVersion: 3,
            type: ACCESS_TOKEN_TYPE,
        };
        request = { headers: { authorization: 'Bearer signed-token' } };
        verify = vi.fn<ITokenPort<typeof ACCESS_TOKEN_TYPE>['verify']>().mockResolvedValue(payload);
        isSessionActive = vi.fn<ISessionPort['isSessionActive']>().mockResolvedValue(true);
        publishActor = vi.spyOn(audit, 'publishAuditActor').mockImplementation(() => {});
        guard = new AuthenticationGuard(
            // The guard uses only the access payload specialization of the generic port.
            {
                sign: vi.fn(),
                verify: verify as ITokenPort<typeof ACCESS_TOKEN_TYPE>['verify'],
            },
            {
                getVersion: vi.fn(),
                isSessionActive,
                findSessionRequestReplay: vi.fn(),
                openSession: vi.fn(),
                rotateSession: vi.fn(),
                closeSession: vi.fn(),
                setVersion: vi.fn(),
            },
            new Reflector(),
        );
    });

    it('skips authentication for a public request even when credentials are present', async () => {
        await expect(guard.canActivate(createContext(request, Public()))).resolves.toBe(true);

        expect(verify).not.toHaveBeenCalled();
        expect(isSessionActive).not.toHaveBeenCalled();
        expect(request.accessTokenPayload).toBeUndefined();
        expect(publishActor).not.toHaveBeenCalled();
    });

    it.each([
        { headers: {}, message: UnauthenticatedMessage.MISSING_CREDENTIALS },
        { headers: { authorization: 'Basic token' }, message: UnauthenticatedMessage.DEFAULT },
        { headers: { authorization: 'Bearer' }, message: UnauthenticatedMessage.DEFAULT },
    ])('rejects invalid credentials before verification ($headers)', async ({ headers, message }) => {
        request.headers = headers;

        await expect(guard.canActivate(createContext(request, Authenticated()))).rejects.toMatchObject({
            kind: ExceptionKind.UNAUTHENTICATED,
            message,
        });

        expect(verify).not.toHaveBeenCalled();
        expect(isSessionActive).not.toHaveBeenCalled();
        expect(request.accessTokenPayload).toBeUndefined();
        expect(publishActor).not.toHaveBeenCalled();
    });

    it('propagates token refusal without consulting sessions or publishing identity', async () => {
        const error = new UnauthenticatedException();
        verify.mockRejectedValue(error);

        await expect(guard.canActivate(createContext(request))).rejects.toBe(error);

        expect(isSessionActive).not.toHaveBeenCalled();
        expect(request.accessTokenPayload).toBeUndefined();
        expect(publishActor).not.toHaveBeenCalled();
    });

    it('refuses authentication when the session store does not admit the verified token', async () => {
        isSessionActive.mockResolvedValue(false);

        await expect(guard.canActivate(createContext(request))).rejects.toMatchObject({
            kind: ExceptionKind.UNAUTHENTICATED,
        });

        expect(request.accessTokenPayload).toBeUndefined();
        expect(publishActor).not.toHaveBeenCalled();
    });

    it.each([
        { label: 'dependency unavailability', createFailure: () => new DependencyUnavailableException() },
        { label: 'an unexpected error', createFailure: () => new Error('Unexpected session store failure.') },
    ])('propagates $label from the session store without publishing identity', async ({ createFailure }) => {
        const error = createFailure();
        isSessionActive.mockRejectedValue(error);

        await expect(guard.canActivate(createContext(request))).rejects.toBe(error);

        expect(request.accessTokenPayload).toBeUndefined();
        expect(publishActor).not.toHaveBeenCalled();
    });

    it('publishes the verified identity after the session check completes', async () => {
        let admitSession!: (active: boolean) => void;
        isSessionActive.mockReturnValue(
            new Promise<boolean>((resolve) => {
                admitSession = resolve;
            }),
        );

        const pending = guard.canActivate(createContext(request));

        try {
            // Let verification finish and the guard reach the pending session check.
            await Promise.resolve();

            expect(verify).toHaveBeenCalledExactlyOnceWith('signed-token', ACCESS_TOKEN_TYPE);
            expect(isSessionActive).toHaveBeenCalledExactlyOnceWith(
                payload.sub,
                payload.principalType,
                payload.sid,
                payload.sessionVersion,
            );
            expect(request.accessTokenPayload).toBeUndefined();
            expect(publishActor).not.toHaveBeenCalled();
        } finally {
            admitSession(true);
            await pending;
        }

        await expect(pending).resolves.toBe(true);
        expect(request.accessTokenPayload).toBe(payload);
        expect(publishActor).toHaveBeenCalledExactlyOnceWith(payload.sub, payload.principalType);
    });
});
