/**
 * @file auth.controller.spec.ts
 * @description Verifies authentication request identity and the user login response alternatives.
 */

import type { FastifyRequest } from 'fastify';
import type { CommandPipeline } from 'src/core/cqrs';
import { SessionOutcome } from 'src/core/security/session';
import { LoginAdminCommand, type LoginAdminResult } from 'src/module/auth/application/command/login-admin/command';
import { LoginUserCommand, type LoginUserResult } from 'src/module/auth/application/command/login-user/command';
import { LogoutAllCommand } from 'src/module/auth/application/command/logout-all/command';
import { RefreshTokensCommand } from 'src/module/auth/application/command/refresh-tokens/command';
import { AuthController } from 'src/module/auth/presentation/controller/auth.controller';
import { PrincipalType, type Principal } from 'src/shared/domain/principal';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

describe('AuthController', () => {
    const /**
         * Client request key carried into the protected commands.
         */
        idempotencyKey = '5da5f3ce-87a7-4a0c-917e-1388b1c707b3',
        /**
         * Issued credentials used to complete session-producing commands.
         */
        issuedTokens = {
            accessToken: 'issued-access-token',
            refreshToken: 'issued-refresh-token',
        } as const satisfies LoginAdminResult;

    let /**
         * Captures the command selected by the controller.
         */
        executeCommand: MockInstance<CommandPipeline['execute']>,
        /**
         * Auth controller wired to the current test's pipeline.
         */
        controller: AuthController;

    /**
     * Provides a matched route and a distinct raw URL to detect incidental URL input in request identity.
     *
     * @param route Matched route template.
     * @returns Minimal Fastify request for a direct controller call.
     */
    function createRequest(route: string): FastifyRequest {
        return { method: 'POST', url: `${route}?source=test`, routeOptions: { url: route } } satisfies Pick<
            FastifyRequest,
            'method' | 'url'
        > & {
            readonly routeOptions: Pick<FastifyRequest['routeOptions'], 'url'>;
        } as FastifyRequest;
    }

    beforeEach(() => {
        const commandPipeline: Pick<CommandPipeline, 'execute'> = {
            execute: () => {
                throw new Error('Unexpected command dispatch.');
            },
        };

        executeCommand = vi.spyOn(commandPipeline, 'execute');
        controller = new AuthController(commandPipeline as CommandPipeline);
    });

    describe('idempotency', () => {
        it('uses the matched user login route and both credentials as request identity', async () => {
            const route = '/api/v1/auth/user/login',
                body = { email: 'user@example.test', password: 'UserPassword123' } as const;

            executeCommand.mockResolvedValue({ session: SessionOutcome.ACTIVATION_REQUIRED } satisfies LoginUserResult);

            await controller.loginUser(createRequest(route), idempotencyKey, body);

            expect(executeCommand.mock.calls).toStrictEqual([
                [
                    new LoginUserCommand(
                        {
                            key: idempotencyKey,
                            canonicalValue: JSON.stringify(['POST', route, body.email, body.password]),
                        },
                        body.email,
                        body.password,
                    ),
                ],
            ]);
        });

        it('uses the matched admin login route and both credentials as request identity', async () => {
            const route = '/api/v1/auth/admin/login',
                body = { email: 'admin@example.test', password: 'AdminPassword123' } as const;

            executeCommand.mockResolvedValue(issuedTokens);

            await controller.loginAdmin(createRequest(route), idempotencyKey, body);

            expect(executeCommand.mock.calls).toStrictEqual([
                [
                    new LoginAdminCommand(
                        {
                            key: idempotencyKey,
                            canonicalValue: JSON.stringify(['POST', route, body.email, body.password]),
                        },
                        body.email,
                        body.password,
                    ),
                ],
            ]);
        });

        it('uses the matched refresh route and the submitted refresh token as request identity', async () => {
            const route = '/api/v1/auth/refresh',
                refreshToken = 'submitted-refresh-token';

            executeCommand.mockResolvedValue(issuedTokens);

            await controller.refresh(createRequest(route), idempotencyKey, { refreshToken });

            expect(executeCommand.mock.calls).toStrictEqual([
                [
                    new RefreshTokensCommand(
                        { key: idempotencyKey, canonicalValue: JSON.stringify(['POST', route, refreshToken]) },
                        refreshToken,
                    ),
                ],
            ]);
        });

        it.each([PrincipalType.ADMIN, PrincipalType.USER])(
            'uses the matched logout-all route and the verified %s identity as request identity',
            async (type) => {
                const route = '/api/v1/auth/logout-all',
                    principal: Principal = { id: 'principal-id', type, permissions: [] } as const;

                executeCommand.mockResolvedValue(undefined);

                await controller.logoutAll(createRequest(route), idempotencyKey, principal);

                expect(executeCommand.mock.calls).toStrictEqual([
                    [
                        new LogoutAllCommand(
                            {
                                key: idempotencyKey,
                                canonicalValue: JSON.stringify(['POST', route, type, principal.id]),
                            },
                            principal.id,
                            type,
                        ),
                    ],
                ]);
            },
        );
    });

    describe('user login response', () => {
        /**
         * Valid transport credentials shared by both login outcomes.
         */
        const body = { email: 'user@example.test', password: 'UserPassword123' } as const;

        it('exposes the session outcome and both tokens when a session is created', async () => {
            const result = { session: SessionOutcome.CREATED, ...issuedTokens } as const satisfies LoginUserResult;
            executeCommand.mockResolvedValue({ ...result, internal: 'private-handler-data' });

            await expect(
                controller.loginUser(createRequest('/api/v1/auth/user/login'), idempotencyKey, body),
            ).resolves.toEqual(result);
        });

        it('exposes only the activation-required outcome before a session can be created', async () => {
            const result = { session: SessionOutcome.ACTIVATION_REQUIRED } as const satisfies LoginUserResult;
            executeCommand.mockResolvedValue({ ...result, ...issuedTokens });

            await expect(
                controller.loginUser(createRequest('/api/v1/auth/user/login'), idempotencyKey, body),
            ).resolves.toEqual(result);
        });
    });
});
