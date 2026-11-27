/**
 * @file admin.controller.spec.ts
 * @description Verifies admin retry identity and the read after a profile update.
 */

import type { FastifyRequest } from 'fastify';
import type { CommandPipeline, QueryPipeline } from 'src/core/cqrs';
import type { IdempotencyRequest } from 'src/core/idempotency';
import { UpdateAdminCommand } from 'src/module/admin/application/command/update-admin/command';
import {
    GetFreshAdminByIdQuery,
    type GetFreshAdminByIdResult,
} from 'src/module/admin/application/query/get-fresh-admin-by-id/query';
import { AdminController } from 'src/module/admin/presentation/controller/admin.controller';
import type { PostAdminActivationDto } from 'src/module/admin/presentation/dto/post-admin-activation.dto';
import { PrincipalType, type Principal } from 'src/shared/domain/principal';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

describe('AdminController', () => {
    let /**
         * Captures commands before they enter the application pipeline.
         */
        executeCommand: MockInstance<CommandPipeline['execute']>,
        /**
         * Captures reads selected by the controller.
         */
        executeQuery: MockInstance<QueryPipeline['execute']>,
        /**
         * Verified admin supplied to authenticated methods.
         */
        principal: Principal,
        /**
         * Controller wired to the current test's pipelines.
         */
        controller: AdminController;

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
        principal = { id: 'admin-actor', type: PrincipalType.ADMIN, permissions: [] };
        controller = new AdminController(commandPipeline as CommandPipeline, queryPipeline as QueryPipeline);
    });

    describe('idempotency', () => {
        /**
         * Client key forwarded with each operation's canonical input.
         */
        const idempotencyKey = '5da5f3ce-87a7-4a0c-917e-1388b1c707b3';

        /**
         * Supplies the request identity fields available to the controller after routing.
         *
         * @param method Request method.
         * @param route Matched route template.
         * @param url Raw request URL when it differs from the template.
         * @returns Minimal Fastify request for a direct controller call.
         */
        function createRequest(method: string, route: string, url: string = route): FastifyRequest {
            return { method, url, routeOptions: { url: route } } satisfies Pick<FastifyRequest, 'method' | 'url'> & {
                readonly routeOptions: Pick<FastifyRequest['routeOptions'], 'url'>;
            } as FastifyRequest;
        }

        /**
         * Encodes the expected ordered fields of one logical request.
         *
         * @param fields Expected endpoint and operation data.
         * @returns Request identity expected at command dispatch.
         */
        function buildExpectedIdempotencyRequest(...fields: readonly (string | number)[]): IdempotencyRequest {
            return { key: idempotencyKey, canonicalValue: JSON.stringify(fields) };
        }

        it('keeps deletion identity scoped to the actor and target across raw URL changes', async () => {
            const route = '/api/v1/admin/:id',
                params = { id: 'admin-target' } as const,
                idempotencyRequest = buildExpectedIdempotencyRequest('DELETE', route, principal.id, params.id);

            await controller.delete(
                createRequest('DELETE', route, `/api/v1/admin/${params.id}`),
                idempotencyKey,
                principal,
                params,
            );
            await controller.delete(
                createRequest('DELETE', route, `/api/v1/admin/${params.id}?view=summary`),
                idempotencyKey,
                principal,
                params,
            );

            const expected = { idempotencyRequest, id: params.id, actor: principal } as const;

            expect(executeCommand.mock.calls).toEqual([
                [expect.objectContaining(expected)],
                [expect.objectContaining(expected)],
            ]);
        });

        it('includes the account and both passwords in the password-change identity', async () => {
            const route = '/api/v1/admin/me/password',
                body = { currentPassword: 'old password', newPassword: 'new password' } as const;

            await controller.changePasswordMe(createRequest('PATCH', route), idempotencyKey, principal, body);

            expect(executeCommand).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    idempotencyRequest: buildExpectedIdempotencyRequest(
                        'PATCH',
                        route,
                        principal.id,
                        body.currentPassword,
                        body.newPassword,
                    ),
                }),
            );
        });

        it('includes the account, new address, and current password in the email-change initiation identity', async () => {
            const route = '/api/v1/admin/me/email/initiate',
                body = { newEmail: 'new@example.test', currentPassword: 'current password' } as const;

            await controller.initiateEmailChangeMe(createRequest('POST', route), idempotencyKey, principal, body);

            expect(executeCommand).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    idempotencyRequest: buildExpectedIdempotencyRequest(
                        'POST',
                        route,
                        principal.id,
                        body.newEmail,
                        body.currentPassword,
                    ),
                }),
            );
        });

        it('includes the account and proof in the email-change confirmation identity', async () => {
            const route = '/api/v1/admin/me/email/confirm',
                body = { token: 'email-confirmation-proof' } as const;

            await controller.confirmEmailChangeMe(createRequest('POST', route), idempotencyKey, principal, body);

            expect(executeCommand).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    idempotencyRequest: buildExpectedIdempotencyRequest('POST', route, principal.id, body.token),
                }),
            );
        });

        it('includes the inviter, address, and name in the invitation identity', async () => {
            const route = '/api/v1/admin/invite',
                body = { email: 'invitee@example.test', name: 'Invited Admin' } as const;

            await controller.invite(createRequest('POST', route), idempotencyKey, principal, body);

            expect(executeCommand).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    idempotencyRequest: buildExpectedIdempotencyRequest(
                        'POST',
                        route,
                        principal.id,
                        body.email,
                        body.name,
                    ),
                }),
            );
        });

        it('includes both proofs, the password, and the avatar descriptor in the activation identity', async () => {
            const route = '/api/v1/admin/activation/complete',
                body: PostAdminActivationDto = {
                    token: 'invitation-proof',
                    password: 'initial password',
                    avatar: { sizeBytes: 1024, contentType: 'image/png' },
                    uploadToken: 'avatar-upload-proof',
                };

            await controller.activate(createRequest('POST', route), idempotencyKey, body);

            expect(executeCommand).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    idempotencyRequest: buildExpectedIdempotencyRequest(
                        'POST',
                        route,
                        body.token,
                        body.password,
                        body.avatar.sizeBytes,
                        body.avatar.contentType,
                        body.uploadToken,
                    ),
                }),
            );
        });

        it('includes the actor and target in the replacement invitation identity', async () => {
            const route = '/api/v1/admin/:id/re-invite',
                params = { id: 'admin-target' } as const;

            await controller.reInvite(createRequest('POST', route), idempotencyKey, principal, params);

            expect(executeCommand).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    idempotencyRequest: buildExpectedIdempotencyRequest('POST', route, principal.id, params.id),
                }),
            );
        });
    });

    describe('updateMe', () => {
        it('reads the fresh profile for the verified account after the update completes', async () => {
            let completeUpdate!: () => void;

            const profile: GetFreshAdminByIdResult = {
                id: principal.id,
                email: 'admin@example.test',
                name: 'Updated Admin',
                avatarKey: 'avatar/admin/admin-actor/avatar-id',
                permissions: [],
                isBanned: false,
                isActivated: true,
            };

            executeCommand.mockReturnValue(
                new Promise<void>((resolve) => {
                    completeUpdate = resolve;
                }),
            );
            executeQuery.mockResolvedValue(profile);

            const response = controller.updateMe(principal, { name: profile.name });

            try {
                expect(executeCommand.mock.calls).toStrictEqual([[new UpdateAdminCommand(principal.id, profile.name)]]);
                expect(executeQuery).not.toHaveBeenCalled();
            } finally {
                completeUpdate();
            }

            await expect(response).resolves.toEqual(profile);
            expect(executeQuery.mock.calls).toStrictEqual([[new GetFreshAdminByIdQuery(principal.id)]]);
        });

        it('leaves the profile unread when the update fails', async () => {
            const error = new Error('Profile update failed.');
            executeCommand.mockRejectedValue(error);

            await expect(controller.updateMe(principal, { name: 'Updated Admin' })).rejects.toBe(error);
            expect(executeQuery).not.toHaveBeenCalled();
        });
    });
});
