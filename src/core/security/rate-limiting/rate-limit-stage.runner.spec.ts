/**
 * @file rate-limit-stage.runner.spec.ts
 * @description Verifies rate-limit stage selection and admission short-circuiting.
 */

import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { KEY_DECORATOR_RATE_LIMIT_EXEMPT } from 'src/core/security/rate-limiting/decorator/rate-limit-exempt.decorator';
import { KEY_DECORATOR_RATE_LIMIT } from 'src/core/security/rate-limiting/decorator/rate-limit.decorator';
import type {
    IRateLimitCounterPort,
    RateLimitCounterResult,
} from 'src/core/security/rate-limiting/port/rate-limit-counter.port';
import type { IRateLimitTrackerResolverPort } from 'src/core/security/rate-limiting/port/rate-limit-tracker-resolver.port';
import { RateLimitPolicy, RateLimitTrackerField } from 'src/core/security/rate-limiting/rate-limit-policy';
import { RateLimitStage } from 'src/core/security/rate-limiting/rate-limit-stage';
import { RateLimitStageRunner } from 'src/core/security/rate-limiting/rate-limit-stage.runner';
import { RateLimitTrackerSource } from 'src/core/security/rate-limiting/rate-limit-tracker-source';
import { DependencyUnavailableException, ExceptionKind, InvalidInputException } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('RateLimitStageRunner', () => {
    let /**
         * Resolves the request IP tracker.
         */
        resolveIp: Mock<IRateLimitTrackerResolverPort['resolve']>,
        /**
         * Resolves the target account tracker.
         */
        resolveTarget: Mock<IRateLimitTrackerResolverPort['resolve']>,
        /**
         * Resolves the verified caller tracker.
         */
        resolvePrincipal: Mock<IRateLimitTrackerResolverPort['resolve']>,
        /**
         * Captures admission attempts and controls their outcomes.
         */
        consume: Mock<IRateLimitCounterPort['consume']>,
        /**
         * Minimal request passed through unchanged to the tracker resolver.
         */
        request: object,
        /**
         * Endpoint handler that carries the scenario's policy.
         */
        handler: () => void,
        /**
         * Nest context for the handler and request.
         */
        context: ExecutionContextHost,
        /**
         * Runner created for each scenario.
         */
        runner: RateLimitStageRunner;

    beforeEach(() => {
        resolveIp = vi.fn<IRateLimitTrackerResolverPort['resolve']>().mockReturnValue('192.0.2.1');
        resolveTarget = vi.fn<IRateLimitTrackerResolverPort['resolve']>().mockReturnValue('target-tracker');
        resolvePrincipal = vi.fn<IRateLimitTrackerResolverPort['resolve']>().mockReturnValue('caller-id');
        consume = vi.fn<IRateLimitCounterPort['consume']>().mockResolvedValue({ allowed: true });
        request = {};
        handler = () => {};
        context = new ExecutionContextHost([request], null, handler);
        runner = new RateLimitStageRunner(
            new Reflector(),
            {
                [RateLimitTrackerSource.IP]: { resolve: resolveIp },
                [RateLimitTrackerSource.TARGET_ACCOUNT]: { resolve: resolveTarget },
                [RateLimitTrackerSource.PRINCIPAL]: { resolve: resolvePrincipal },
            },
            { consume },
        );
    });

    it.each([RateLimitStage.PRE_AUTH, RateLimitStage.POST_AUTH])(
        'admits an exempt handler during %s without touching storage',
        async (stage) => {
            Reflect.defineMetadata(KEY_DECORATOR_RATE_LIMIT_EXEMPT, true, handler);

            await expect(runner.run(context, stage)).resolves.toBe(true);
            expect(consume).not.toHaveBeenCalled();
            expect(resolveIp).not.toHaveBeenCalled();
            expect(resolveTarget).not.toHaveBeenCalled();
            expect(resolvePrincipal).not.toHaveBeenCalled();
        },
    );

    it('admits a handler when its policy has no counters for the current stage', async () => {
        Reflect.defineMetadata(KEY_DECORATOR_RATE_LIMIT, RateLimitPolicy.DEFAULT, handler);

        await expect(runner.run(context, RateLimitStage.POST_AUTH)).resolves.toBe(true);
        expect(consume).not.toHaveBeenCalled();
        expect(resolveIp).not.toHaveBeenCalled();
    });

    it('runs the pre-auth IP and email counters in policy order using budget keys', async () => {
        Reflect.defineMetadata(KEY_DECORATOR_RATE_LIMIT, RateLimitPolicy.USER_LOGIN, handler);

        await expect(runner.run(context, RateLimitStage.PRE_AUTH)).resolves.toBe(true);
        expect(consume.mock.calls.map(([attempt]) => attempt.key)).toStrictEqual([
            'user-login-ip-short:192.0.2.1',
            'user-login-ip-long:192.0.2.1',
            'user-login-target-short:target-tracker',
            'user-login-target-long:target-tracker',
        ]);
        expect(consume).toHaveBeenNthCalledWith(4, {
            key: 'user-login-target-long:target-tracker',
            limit: 5,
            windowSeconds: 900,
            blockDurationSeconds: 300,
        });
        expect(resolveTarget).toHaveBeenCalledWith(request, RateLimitTrackerField.TARGET_EMAIL);
        expect(resolvePrincipal).not.toHaveBeenCalled();
    });

    it('uses the route ID and caller budgets during post-auth without consuming IP budgets', async () => {
        Reflect.defineMetadata(KEY_DECORATOR_RATE_LIMIT, RateLimitPolicy.ADMIN_REINVITATION, handler);

        await expect(runner.run(context, RateLimitStage.POST_AUTH)).resolves.toBe(true);
        expect(consume.mock.calls.map(([attempt]) => attempt.key)).toStrictEqual([
            'admin-reinvitation-target-short:target-tracker',
            'admin-reinvitation-target-long:target-tracker',
            'admin-reinvitation-target-daily:target-tracker',
            'admin-invitation-short:caller-id',
            'admin-invitation-long:caller-id',
        ]);
        expect(resolveTarget).toHaveBeenCalledWith(request, RateLimitTrackerField.TARGET_ID);
        expect(resolvePrincipal).toHaveBeenCalledWith(request, undefined);
        expect(resolveIp).not.toHaveBeenCalled();
    });

    it('waits for admission before proceeding and stops at the first denied counter', async () => {
        Reflect.defineMetadata(KEY_DECORATOR_RATE_LIMIT, RateLimitPolicy.USER_LOGIN, handler);

        let finishAdmission!: (result: RateLimitCounterResult) => void;
        consume.mockReturnValueOnce(
            new Promise((resolve) => {
                finishAdmission = resolve;
            }),
        );

        const result = expect(runner.run(context, RateLimitStage.PRE_AUTH)).rejects.toMatchObject({
            kind: ExceptionKind.RATE_LIMITED,
            retryAfterSeconds: 17,
        });
        expect(consume).toHaveBeenCalledOnce();
        expect(resolveTarget).not.toHaveBeenCalled();

        finishAdmission({ allowed: false, retryAfterSeconds: 17 });
        await result;

        expect(consume).toHaveBeenCalledOnce();
        expect(resolveTarget).not.toHaveBeenCalled();
    });

    it('propagates a storage failure without trying another counter', async () => {
        Reflect.defineMetadata(KEY_DECORATOR_RATE_LIMIT, RateLimitPolicy.USER_LOGIN, handler);

        const error = new DependencyUnavailableException();
        consume.mockRejectedValueOnce(error);

        await expect(runner.run(context, RateLimitStage.PRE_AUTH)).rejects.toBe(error);
        expect(consume).toHaveBeenCalledOnce();
        expect(resolveTarget).not.toHaveBeenCalled();
    });

    it('preserves a resolver failure and consumes no budget for the failed tracker', async () => {
        Reflect.defineMetadata(KEY_DECORATOR_RATE_LIMIT, RateLimitPolicy.ADMIN_REINVITATION, handler);

        const error = new InvalidInputException();
        resolveTarget.mockImplementation(() => {
            throw error;
        });

        await expect(runner.run(context, RateLimitStage.POST_AUTH)).rejects.toBe(error);
        expect(consume).not.toHaveBeenCalled();
        expect(resolvePrincipal).not.toHaveBeenCalled();
    });

    it('fails closed when a resolver returns an empty tracker', async () => {
        Reflect.defineMetadata(KEY_DECORATOR_RATE_LIMIT, RateLimitPolicy.ADMIN_INVITATION, handler);
        resolvePrincipal.mockReturnValue('');

        await expect(runner.run(context, RateLimitStage.POST_AUTH)).rejects.toMatchObject({
            kind: ExceptionKind.SYSTEM,
        });
        expect(consume).not.toHaveBeenCalled();
    });
});
