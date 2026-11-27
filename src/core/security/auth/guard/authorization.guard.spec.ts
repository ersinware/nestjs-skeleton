/**
 * @file authorization.guard.spec.ts
 * @description Verifies principal and permission requirements for endpoint access.
 */

import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { ACCESS_TOKEN_TYPE, type AccessTokenPayload } from 'src/core/security/auth/access-token';
import { Authenticated } from 'src/core/security/auth/decorator/authenticated.decorator';
import { Permissions } from 'src/core/security/auth/decorator/permissions.decorator';
import { PrincipalOnly } from 'src/core/security/auth/decorator/principal-only.decorator';
import { Public } from 'src/core/security/auth/decorator/public.decorator';
import { AuthorizationGuard } from 'src/core/security/auth/guard/authorization.guard';
import { Permission, PrincipalType } from 'src/shared/domain/principal';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it } from 'vitest';

describe('AuthorizationGuard', () => {
    let /**
         * Guard using real policy metadata.
         */
        guard: AuthorizationGuard,
        /**
         * Verified claims provided to protected requests.
         */
        payload: AccessTokenPayload;

    /**
     * Creates an HTTP context whose policy metadata is read by the authorization guard.
     *
     * @param request Request observed by the guard.
     * @param policies.handler Method access declarations.
     * @param policies.controller Controller access declarations.
     * @returns The Nest execution context for the request.
     */
    function createContext(
        request: object,
        {
            handler = [],
            controller = [],
        }: {
            readonly handler?: readonly MethodDecorator[];
            readonly controller?: readonly ClassDecorator[];
        } = {},
    ): ExecutionContextHost {
        class ControllerFixture {
            /**
             * Target for endpoint-specific access policies.
             */
            endpoint(this: void) {}
        }

        for (const policy of controller) {
            policy(ControllerFixture);
        }

        for (const policy of handler) {
            policy(
                ControllerFixture.prototype,
                'endpoint',
                Object.getOwnPropertyDescriptor(ControllerFixture.prototype, 'endpoint')!,
            );
        }

        return new ExecutionContextHost([request], ControllerFixture, ControllerFixture.prototype.endpoint);
    }

    beforeEach(() => {
        guard = new AuthorizationGuard(new Reflector());
        payload = {
            sub: 'principal-1',
            sid: 'session-1',
            exp: 2_000_000_000,
            principalType: PrincipalType.ADMIN,
            permissions: [],
            sessionVersion: 3,
            type: ACCESS_TOKEN_TYPE,
        };
    });

    it('admits a public request without verified identity', () => {
        expect(guard.canActivate(createContext({}, { handler: [Public()] }))).toBe(true);
    });

    it('rejects requests without verified identity even when there are no extra restrictions', () => {
        expect(() => guard.canActivate(createContext({}, { handler: [Authenticated()] }))).toThrow(
            expect.objectContaining({ kind: ExceptionKind.ACCESS_DENIED }),
        );
    });

    it.each([PrincipalType.USER, PrincipalType.ADMIN])(
        'admits authenticated %s without permissions',
        (principalType) => {
            expect(
                guard.canActivate(
                    createContext(
                        { accessTokenPayload: { ...payload, principalType } },
                        { handler: [Authenticated()] },
                    ),
                ),
            ).toBe(true);
        },
    );

    it('admits a verified principal of the required type', () => {
        expect(
            guard.canActivate(
                createContext({ accessTokenPayload: payload }, { handler: [PrincipalOnly(PrincipalType.ADMIN)] }),
            ),
        ).toBe(true);
    });

    it('rejects a different principal type even when the token carries the required permission', () => {
        const permission = Permission.ADMIN_ACCOUNT_READ;

        expect(() =>
            guard.canActivate(
                createContext(
                    {
                        accessTokenPayload: {
                            ...payload,
                            principalType: PrincipalType.USER,
                            permissions: [permission],
                        },
                    },
                    { controller: [PrincipalOnly(PrincipalType.ADMIN)], handler: [Permissions(permission)] },
                ),
            ),
        ).toThrow(expect.objectContaining({ kind: ExceptionKind.ACCESS_DENIED }));
    });

    it.each([
        { label: 'only the controller permission', permissions: [Permission.ADMIN_ACCOUNT_READ] },
        { label: 'only the method permission', permissions: [Permission.ADMIN_ACCOUNT_BAN] },
        { label: 'only root authority', permissions: [Permission.ADMIN_ROOT] },
    ])('rejects a token with $label when both declaration levels require permissions', ({ permissions }) => {
        expect(() =>
            guard.canActivate(
                createContext(
                    { accessTokenPayload: { ...payload, permissions } },
                    {
                        controller: [Permissions(Permission.ADMIN_ACCOUNT_READ)],
                        handler: [Permissions(Permission.ADMIN_ACCOUNT_BAN)],
                    },
                ),
            ),
        ).toThrow(expect.objectContaining({ kind: ExceptionKind.ACCESS_DENIED }));
    });

    it('admits a token carrying every required permission and an unrelated extra permission', () => {
        expect(
            guard.canActivate(
                createContext(
                    {
                        accessTokenPayload: {
                            ...payload,
                            permissions: [
                                Permission.ADMIN_ACCOUNT_READ,
                                Permission.ADMIN_ACCOUNT_BAN,
                                Permission.ADMIN_ROOT,
                            ],
                        },
                    },
                    {
                        controller: [PrincipalOnly(PrincipalType.ADMIN), Permissions(Permission.ADMIN_ACCOUNT_READ)],
                        handler: [Permissions(Permission.ADMIN_ACCOUNT_BAN)],
                    },
                ),
            ),
        ).toBe(true);
    });
});
