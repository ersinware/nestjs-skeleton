/**
 * @file user.controller.spec.ts
 * @description Verifies user mutation identity and post-update profile reads.
 */

import type { FastifyRequest } from 'fastify';
import type { CommandPipeline, QueryPipeline } from 'src/core/cqrs';
import type { IdempotencyRequest } from 'src/core/idempotency';
import { UpdateUserCommand } from 'src/module/user/application/command/update-user/command';
import {
    GetFreshUserByIdQuery,
    type GetFreshUserByIdResult,
} from 'src/module/user/application/query/get-fresh-user-by-id/query';
import { UserController } from 'src/module/user/presentation/controller/user.controller';
import { PrincipalType, type Principal } from 'src/shared/domain/principal';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

describe('UserController', () => {
    let /**
         * Captures commands passed to the application pipeline.
         */
        executeCommand: MockInstance<CommandPipeline['execute']>,
        /**
         * Captures queries passed to the application pipeline.
         */
        executeQuery: MockInstance<QueryPipeline['execute']>,
        /**
         * Verified user identity supplied to self-service operations.
         */
        principal: Principal,
        /**
         * Controller under test for the current scenario.
         */
        controller: UserController;

    beforeEach(() => {
        const commandPipeline: Pick<CommandPipeline, 'execute'> = {
                execute: () => {
                    throw new Error('Unexpected command dispatch.');
                },
            },
            queryPipeline: Pick<QueryPipeline, 'execute'> = {
                execute: () => {
                    throw new Error('Unexpected query dispatch.');
                },
            };

        executeCommand = vi.spyOn(commandPipeline, 'execute').mockResolvedValue(undefined);
        executeQuery = vi.spyOn(queryPipeline, 'execute');
        principal = { id: 'user-id', type: PrincipalType.USER, permissions: [] };
        controller = new UserController(commandPipeline as CommandPipeline, queryPipeline as QueryPipeline);
    });

    describe('idempotency', () => {
        /**
         * Client key shared by the idempotency scenarios.
         */
        const idempotencyKey = '68cf7099-913a-4e7a-a5eb-0f80662a353d';

        /**
         * Supplies the matched route and the raw URL independently at the request boundary.
         *
         * @param method HTTP method of the request.
         * @param route Matched route template.
         * @param url Raw request URL.
         * @returns The request fields read by the controller.
         */
        function createRequest(method: string, route: string, url: string = route): FastifyRequest {
            return { method, routeOptions: { url: route }, url } satisfies Pick<FastifyRequest, 'method' | 'url'> & {
                readonly routeOptions: Pick<FastifyRequest['routeOptions'], 'url'>;
            } as FastifyRequest;
        }

        /**
         * Encodes the expected endpoint identity and semantic values in replay order.
         *
         * @param values Expected matched endpoint and validated request data.
         * @returns The idempotency input expected by the application.
         */
        function buildExpectedIdempotencyRequest(...values: readonly (string | number)[]): IdempotencyRequest {
            return { key: idempotencyKey, canonicalValue: JSON.stringify(values) };
        }

        it('uses the verified account and matched route for deletion across raw URL changes', async () => {
            const method = 'DELETE',
                route = '/api/v1/user/me';

            await controller.deleteMe(createRequest(method, route, `${route}?trace=first`), idempotencyKey, principal);
            await controller.deleteMe(createRequest(method, route, `${route}?trace=second`), idempotencyKey, principal);

            const expected = {
                id: principal.id,
                idempotencyRequest: buildExpectedIdempotencyRequest(method, route, principal.id),
            } as const;

            expect(executeCommand.mock.calls).toEqual([
                [expect.objectContaining(expected)],
                [expect.objectContaining(expected)],
            ]);
        });

        it('includes both passwords and the verified account in password change identity', async () => {
            const method = 'PATCH',
                route = '/api/v1/user/me/password',
                body = {
                    currentPassword: 'Current fixture password1!',
                    newPassword: 'New fixture password2!',
                } as const;

            await controller.changePasswordMe(createRequest(method, route), idempotencyKey, principal, body);

            expect(executeCommand).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    idempotencyRequest: buildExpectedIdempotencyRequest(
                        method,
                        route,
                        principal.id,
                        body.currentPassword,
                        body.newPassword,
                    ),
                }),
            );
        });

        it('includes the new address, current password, and verified account in email change identity', async () => {
            const method = 'POST',
                route = '/api/v1/user/me/email/initiate',
                body = { newEmail: 'new@example.test', currentPassword: 'Current fixture password1!' } as const;

            await controller.initiateEmailChangeMe(createRequest(method, route), idempotencyKey, principal, body);

            expect(executeCommand).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    idempotencyRequest: buildExpectedIdempotencyRequest(
                        method,
                        route,
                        principal.id,
                        body.newEmail,
                        body.currentPassword,
                    ),
                }),
            );
        });

        it('includes the proof and verified account in email confirmation identity', async () => {
            const method = 'POST',
                route = '/api/v1/user/me/email/confirm',
                token = 'email-confirmation-proof';

            await controller.confirmEmailChangeMe(createRequest(method, route), idempotencyKey, principal, { token });

            expect(executeCommand).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    idempotencyRequest: buildExpectedIdempotencyRequest(method, route, principal.id, token),
                }),
            );
        });

        it('includes the form, avatar details, and upload proof in registration identity', async () => {
            const method = 'POST',
                route = '/api/v1/user/registration/complete',
                body = {
                    email: 'register@example.test',
                    name: 'Casey Jordan',
                    password: 'Registration fixture password3!',
                    avatar: { sizeBytes: 1024, contentType: 'image/png' },
                    uploadToken: 'registration-upload-proof',
                } as const;

            await controller.register(createRequest(method, route), idempotencyKey, body);

            expect(executeCommand).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    idempotencyRequest: buildExpectedIdempotencyRequest(
                        method,
                        route,
                        body.email,
                        body.name,
                        body.password,
                        body.avatar.sizeBytes,
                        body.avatar.contentType,
                        body.uploadToken,
                    ),
                }),
            );
        });

        it('includes both the activation proof and current password in activation identity', async () => {
            const method = 'POST',
                route = '/api/v1/user/activation/complete',
                body = { token: 'activation-proof', password: 'Existing fixture password4!' } as const;

            await controller.activate(createRequest(method, route), idempotencyKey, body);

            expect(executeCommand).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    idempotencyRequest: buildExpectedIdempotencyRequest(method, route, body.token, body.password),
                }),
            );
        });

        it('includes the validated address in activation resend identity', async () => {
            const method = 'POST',
                route = '/api/v1/user/activation/resend',
                email = 'pending@example.test';

            await controller.resendActivation(createRequest(method, route), idempotencyKey, { email });

            expect(executeCommand).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    idempotencyRequest: buildExpectedIdempotencyRequest(method, route, email),
                }),
            );
        });
    });

    describe('updateMe', () => {
        it('waits for the write and returns a fresh profile for the verified account', async () => {
            let completeCommand!: () => void;

            const pendingWrite = new Promise<void>((resolve) => {
                    completeCommand = resolve;
                }),
                profile: GetFreshUserByIdResult = {
                    id: principal.id,
                    email: 'user@example.test',
                    name: 'Updated User',
                    avatarKey: 'avatar/user/example',
                    permissions: [],
                    isBanned: false,
                };

            executeCommand.mockReturnValueOnce(pendingWrite);
            executeQuery.mockResolvedValueOnce(profile);

            const result = controller.updateMe(principal, { name: profile.name });

            try {
                expect(executeCommand.mock.calls).toStrictEqual([[new UpdateUserCommand(principal.id, profile.name)]]);
                expect(executeQuery).not.toHaveBeenCalled();
            } finally {
                completeCommand();
            }

            await expect(result).resolves.toEqual(profile);
            expect(executeQuery.mock.calls).toStrictEqual([[new GetFreshUserByIdQuery(principal.id)]]);
        });

        it('preserves the write failure and skips the fresh read', async () => {
            const error = new Error('Profile update failed.');
            executeCommand.mockRejectedValueOnce(error);

            await expect(controller.updateMe(principal, { name: 'Updated User' })).rejects.toBe(error);
            expect(executeQuery).not.toHaveBeenCalled();
        });
    });
});
