/**
 * @file rate-limit-policy.validator.spec.ts
 * @description Verifies the startup rules for endpoint declarations and rate-limit budgets.
 */

import { Get, type Type } from '@nestjs/common';
import { DiscoveryService, MetadataScanner, ModulesContainer, Reflector } from '@nestjs/core';
import { Public } from 'src/core/security/auth';
import {
    KEY_DECORATOR_RATE_LIMIT_EXEMPT,
    RateLimitExempt,
} from 'src/core/security/rate-limiting/decorator/rate-limit-exempt.decorator';
import { KEY_DECORATOR_RATE_LIMIT, RateLimit } from 'src/core/security/rate-limiting/decorator/rate-limit.decorator';
import { RATE_LIMIT_POLICIES, RateLimitPolicy } from 'src/core/security/rate-limiting/rate-limit-policy';
import { RateLimitPolicyValidator } from 'src/core/security/rate-limiting/rate-limit-policy.validator';
import { RateLimitStage } from 'src/core/security/rate-limiting/rate-limit-stage';
import type { RateLimitTrackerResolverRegistry } from 'src/core/security/rate-limiting/rate-limit-tracker-resolver-registry';
import { RateLimitTrackerSource } from 'src/core/security/rate-limiting/rate-limit-tracker-source';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('RateLimitPolicyValidator', () => {
    let /**
         * Supplies registered controller metadata to the bootstrap validator.
         */
        getControllers: Mock<DiscoveryService['getControllers']>,
        /**
         * Resolver registrations available to the catalog.
         */
        registry: Record<RateLimitTrackerSource, RateLimitTrackerResolverRegistry[RateLimitTrackerSource] | undefined>,
        /**
         * Validator created for each scenario.
         */
        validator: RateLimitPolicyValidator;

    /**
     * Provides an inherited handler with a valid policy that requires a verified caller.
     */
    class ProtectedEndpoint {
        /**
         * Declares the policy the validator should discover.
         */
        @Get()
        @RateLimit(RateLimitPolicy.ADMIN_REINVITATION)
        endpoint() {}
    }

    /**
     * Supplies the only controller-wrapper property that discovery validation reads.
     *
     * @param controller Controller class discovered by Nest.
     */
    function registerController(controller: Type<unknown>) {
        getControllers.mockReturnValue([
            { metatype: controller } as ReturnType<DiscoveryService['getControllers']>[number],
        ]);
    }

    beforeEach(() => {
        const discovery = new DiscoveryService(new ModulesContainer());

        getControllers = vi.spyOn(discovery, 'getControllers').mockReturnValue([]);
        registry = {
            [RateLimitTrackerSource.IP]: { resolve: () => '192.0.2.1' },
            [RateLimitTrackerSource.TARGET_ACCOUNT]: { resolve: () => 'target-tracker' },
            [RateLimitTrackerSource.PRINCIPAL]: { resolve: () => 'caller-id' },
        };
        validator = new RateLimitPolicyValidator(
            discovery,
            new MetadataScanner(),
            new Reflector(),
            registry as RateLimitTrackerResolverRegistry,
        );
    });

    describe('endpoint declarations', () => {
        it('accepts inherited policy declarations and an explicit exemption alongside undecorated helpers', () => {
            /**
             * Exercises endpoint discovery without a controller instance.
             */
            class ProbeController extends ProtectedEndpoint {
                /**
                 * Declares the probe exemption.
                 */
                @Get()
                @RateLimitExempt()
                probe() {}

                /**
                 * Provides a non-route method the validator should skip.
                 */
                helper() {}
            }

            registerController(ProbeController);

            expect(() => validator.onApplicationBootstrap()).not.toThrow();
        });

        it('rejects a route that inherits an endpoint without a rate-limit declaration', () => {
            /**
             * Defines a route without required policy metadata.
             */
            class MissingPolicy {
                /**
                 * Exercises the missing policy check.
                 */
                @Get()
                endpoint() {}
            }
            /**
             * Exercises validation of inherited route methods.
             */
            class ControllerFixture extends MissingPolicy {}

            registerController(ControllerFixture);

            expect(() => validator.onApplicationBootstrap()).toThrow(
                expect.objectContaining({
                    kind: ExceptionKind.SYSTEM,
                    context: expect.objectContaining({ handler: 'ControllerFixture.endpoint' }) as unknown,
                }),
            );
        });

        it.each([
            [KEY_DECORATOR_RATE_LIMIT, RateLimitPolicy.DEFAULT],
            [KEY_DECORATOR_RATE_LIMIT_EXEMPT, true],
        ])('rejects class-level declarations for %s', (key, value) => {
            /**
             * Inherits a valid method policy so rejection depends on class placement.
             */
            class ControllerFixture extends ProtectedEndpoint {}

            Reflect.defineMetadata(key, value, ControllerFixture);
            registerController(ControllerFixture);

            expect(() => validator.onApplicationBootstrap()).toThrow(
                'Rate-limit policies must be declared on endpoints',
            );
        });

        it.each([
            [RateLimitPolicy.DEFAULT, true],
            ['unknown-policy', undefined],
        ])('rejects invalid endpoint metadata for policy %s and exemption %s', (policy, exemption) => {
            /**
             * Supplies a route that receives invalid runtime metadata.
             */
            class ControllerFixture {
                /**
                 * Identifies the route for metadata inspection.
                 */
                @Get()
                endpoint(this: void) {}
            }

            const handler = ControllerFixture.prototype.endpoint;
            Reflect.defineMetadata(KEY_DECORATOR_RATE_LIMIT, policy, handler);
            Reflect.defineMetadata(KEY_DECORATOR_RATE_LIMIT_EXEMPT, exemption, handler);
            registerController(ControllerFixture);

            expect(() => validator.onApplicationBootstrap()).toThrow('Missing or conflicting rate-limit policy');
        });

        it('rejects a post-auth policy on an inherited endpoint when its controller is public', () => {
            /**
             * Marks the inherited post-auth route as public.
             */
            @Public()
            class PublicController extends ProtectedEndpoint {}

            registerController(PublicController);

            expect(() => validator.onApplicationBootstrap()).toThrow(
                'Public endpoint cannot use a principal or post-auth target',
            );
        });

        it('rejects a post-auth policy on an explicitly public method', () => {
            /**
             * Places both public access and the post-auth policy on the method.
             */
            class PublicController {
                /**
                 * Declares incompatible access and rate-limit policy.
                 */
                @Get()
                @Public()
                @RateLimit(RateLimitPolicy.ADMIN_INVITATION)
                endpoint() {}
            }

            registerController(PublicController);

            expect(() => validator.onApplicationBootstrap()).toThrow(
                'Public endpoint cannot use a principal or post-auth target',
            );
        });
    });

    describe('policy catalog', () => {
        /**
         * Runs synchronous validation with one replaced catalog entry and immediately restores it.
         *
         * @param policy Catalog entry to replace during validation.
         * @param limiters Replacement runtime configuration.
         * @throws {SystemException} When the replacement violates catalog rules.
         */
        function validateWithLimiters(policy: RateLimitPolicy, limiters: readonly object[]) {
            const original = RATE_LIMIT_POLICIES[policy];

            try {
                Object.assign(RATE_LIMIT_POLICIES, { [policy]: limiters });
                validator.onApplicationBootstrap();
            } finally {
                Object.assign(RATE_LIMIT_POLICIES, { [policy]: original });
            }
        }

        it('rejects a policy without any counters', () => {
            expect(() => validateWithLimiters(RateLimitPolicy.DEFAULT, [])).toThrow(
                'Rate-limit policy has no limiters',
            );
        });

        it('rejects a policy with the same budget configured twice', () => {
            const [limiter] = RATE_LIMIT_POLICIES[RateLimitPolicy.DEFAULT];

            expect(() => validateWithLimiters(RateLimitPolicy.DEFAULT, [limiter, limiter])).toThrow(
                'Invalid rate-limit configuration',
            );
        });

        it('rejects a policy that requires an unregistered resolver', () => {
            registry[RateLimitTrackerSource.TARGET_ACCOUNT] = undefined;

            expect(() => validator.onApplicationBootstrap()).toThrow(
                expect.objectContaining({
                    kind: ExceptionKind.SYSTEM,
                    context: expect.objectContaining({
                        limiter: expect.objectContaining({ source: RateLimitTrackerSource.TARGET_ACCOUNT }) as unknown,
                    }) as unknown,
                }),
            );
        });

        it.each([
            { limit: 0 },
            { limit: 1.5 },
            { limit: Number.MAX_SAFE_INTEGER },
            { windowSeconds: 0 },
            { windowSeconds: 0.0005 },
            { windowSeconds: Math.floor(Number.MAX_SAFE_INTEGER / 1000) },
            { blockDurationSeconds: -1 },
            { blockDurationSeconds: 0.0005 },
        ])('rejects unusable counter settings %j', (invalid) => {
            expect(() =>
                validateWithLimiters(RateLimitPolicy.DEFAULT, [
                    { ...RATE_LIMIT_POLICIES[RateLimitPolicy.DEFAULT][0], ...invalid },
                ]),
            ).toThrow('Invalid rate-limit configuration');
        });

        it.each([
            { source: RateLimitTrackerSource.PRINCIPAL },
            { stage: RateLimitStage.POST_AUTH },
            { field: 'email' },
            { limit: 601 },
            { windowSeconds: 61 },
            { blockDurationSeconds: 11 },
        ])('rejects conflicting definitions of a shared counter for %j', (change) => {
            const [shared, ...remaining] = RATE_LIMIT_POLICIES[RateLimitPolicy.JOB_QUEUE_MUTATION];

            expect(() =>
                validateWithLimiters(RateLimitPolicy.JOB_QUEUE_MUTATION, [{ ...shared, ...change }, ...remaining]),
            ).toThrow('Conflicting shared rate-limit counter');
        });
    });
});
