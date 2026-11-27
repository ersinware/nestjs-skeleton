/**
 * @file job-queue-operations.controller.spec.ts
 * @description Verifies the logical request identity of dead-letter redrive and discard mutations.
 */

import type { FastifyRequest } from 'fastify';
import type { CommandPipeline, QueryPipeline } from 'src/core/cqrs';
import { DiscardDeadLetterJobsCommand } from 'src/module/job-queue-operations/application/command/discard-dead-letter-jobs/command';
import { DiscardFailedDeadLetterRedrivesCommand } from 'src/module/job-queue-operations/application/command/discard-failed-dead-letter-redrives/command';
import { StartDeadLetterRedriveCommand } from 'src/module/job-queue-operations/application/command/start-dead-letter-redrive/command';
import { JobQueueOperationsController } from 'src/module/job-queue-operations/presentation/controller/job-queue-operations.controller';
import { PrincipalType, type Principal } from 'src/shared/domain/principal';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

describe('JobQueueOperationsController', () => {
    const /**
         * Verified operator whose identity scopes the request.
         */
        principal: Principal = { id: 'operator-id', type: PrincipalType.ADMIN, permissions: [] },
        /**
         * Client request key passed to each mutation command.
         */
        idempotencyKey = 'a4121d26-5485-44c9-a9f2-39b5d17b102f';

    let /**
         * Captures the commands sent to the application pipeline.
         */
        executeCommand: MockInstance<CommandPipeline['execute']>,
        /**
         * Controller instantiated with the current test's pipelines.
         */
        controller: JobQueueOperationsController;

    /**
     * Supplies the matched route and a distinct raw URL to detect incidental input in the request identity.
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
            },
            queryPipeline: Readonly<Pick<QueryPipeline, 'execute'>> = {
                execute: () => {
                    throw new Error('Unexpected query dispatch.');
                },
            };

        executeCommand = vi.spyOn(commandPipeline, 'execute').mockResolvedValue(undefined);
        controller = new JobQueueOperationsController(
            commandPipeline as CommandPipeline,
            queryPipeline as QueryPipeline,
        );
    });

    it('uses the matched redrive route and verified operator as request identity', async () => {
        const route = '/api/v1/job-operation/dead-letter/redrive';

        await controller.redrive(createRequest(route), idempotencyKey, principal);

        expect(executeCommand.mock.calls).toStrictEqual([
            [
                new StartDeadLetterRedriveCommand({
                    key: idempotencyKey,
                    canonicalValue: JSON.stringify(['POST', route, principal.type, principal.id]),
                }),
            ],
        ]);
    });

    it.each([
        {
            method: 'discardFailedRedrives',
            route: '/api/v1/job-operation/dead-letter/redrive/discard',
            Command: DiscardFailedDeadLetterRedrivesCommand,
        },
        {
            method: 'discardJobs',
            route: '/api/v1/job-operation/dead-letter/job/discard',
            Command: DiscardDeadLetterJobsCommand,
        },
    ] as const)(
        'gives $method the same request identity for either ID order and preserves the submitted order',
        async ({ method, route, Command }) => {
            const firstId = 'a3707926-fc21-42bc-afbe-8589979bc3a7',
                secondId = 'b33c6898-66cd-4e12-a8c8-bd20ec7c7f8f',
                descending = { ids: [secondId, firstId] } as const,
                ascending = { ids: [firstId, secondId] } as const,
                idempotencyRequest = {
                    key: idempotencyKey,
                    canonicalValue: JSON.stringify(['POST', route, principal.type, principal.id, [firstId, secondId]]),
                } as const;

            await controller[method](createRequest(route), idempotencyKey, principal, descending);
            await controller[method](createRequest(route), idempotencyKey, principal, ascending);

            expect(executeCommand.mock.calls).toStrictEqual([
                [new Command(idempotencyRequest, [secondId, firstId])],
                [new Command(idempotencyRequest, [firstId, secondId])],
            ]);
            expect(descending.ids).toStrictEqual([secondId, firstId]);
            expect(ascending.ids).toStrictEqual([firstId, secondId]);
        },
    );
});
