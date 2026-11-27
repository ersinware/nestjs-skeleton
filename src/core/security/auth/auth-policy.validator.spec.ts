/**
 * @file auth-policy.validator.spec.ts
 * @description Verifies endpoint access policy validation and Nest bootstrap discovery.
 */

import { Controller, Get, Scope, SetMetadata, type Type } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { DiscoveryService, MetadataScanner, ModulesContainer, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import 'reflect-metadata';
import { ENV } from 'src/core/config';
import { AuthPolicyValidator } from 'src/core/security/auth/auth-policy.validator';
import { Authenticated, KEY_DECORATOR_AUTHENTICATED } from 'src/core/security/auth/decorator/authenticated.decorator';
import { KEY_DECORATOR_PERMISSIONS, Permissions } from 'src/core/security/auth/decorator/permissions.decorator';
import { KEY_DECORATOR_PRINCIPAL_ONLY, PrincipalOnly } from 'src/core/security/auth/decorator/principal-only.decorator';
import { KEY_DECORATOR_PUBLIC, Public } from 'src/core/security/auth/decorator/public.decorator';
import { AuthPolicyModule } from 'src/core/security/auth/module';
import { Permission, PrincipalType } from 'src/shared/domain/principal';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Initializes the production policy module in a component-only Nest context.
 *
 * @param controllers Registered controllers to discover.
 * @returns Completion after bootstrap and resource cleanup.
 */
async function bootstrap(controllers: readonly Type<unknown>[]): Promise<void> {
    const module = await Test.createTestingModule({
        imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), AuthPolicyModule],
        controllers: [...controllers],
    })
        .overrideProvider(ConfigService)
        .useValue(
            new ConfigService({
                [ENV.JWT_ACCESS_TTL]: '15m',
                [ENV.JWT_ACCESS_SECRET]: 'a'.repeat(32),
                [ENV.JWT_REFRESH_SECRET]: 'r'.repeat(32),
            }),
        )
        .compile();
    try {
        await module.init();
    } finally {
        await module.close();
    }
}

describe('AuthPolicyModule bootstrap', () => {
    it('ignores helper methods without HTTP route metadata', async () => {
        @Controller('valid')
        class ValidController {
            /**
             * Endpoint with an explicit access policy.
             */
            @Get()
            @Authenticated()
            endpoint() {}

            /**
             * Internal method excluded from access policy validation.
             */
            helper() {}
        }

        await expect(bootstrap([ValidController])).resolves.toBeUndefined();
    });

    it('rejects an inherited unprotected GET even when another controller passes validation', async () => {
        @Controller('valid')
        @Public()
        class ValidController {
            /**
             * Public endpoint registered before the invalid controller.
             */
            @Get()
            endpoint() {}
        }

        class BaseController {
            /**
             * Inherited route deliberately missing an access policy.
             */
            @Get()
            inherited() {}
        }

        @Controller('child')
        class ChildController extends BaseController {}

        await expect(bootstrap([ValidController, ChildController])).rejects.toThrow('ChildController.inherited');
    });

    it('detects missing policies in request-scoped controllers without constructing them', async () => {
        let constructions = 0;

        @Controller({ path: 'scoped', scope: Scope.REQUEST })
        class ScopedController {
            /**
             * Construction must not be necessary for metadata validation.
             */
            constructor() {
                constructions++;
            }
            /**
             * Deliberately unprotected scoped route.
             */
            @Get()
            endpoint() {}
        }

        await expect(bootstrap([ScopedController])).rejects.toThrow('ScopedController.endpoint');
        expect(constructions).toBe(0);
    });
});

describe('AuthPolicyValidator', () => {
    /**
     * Policy decorator applicable to either declaration level.
     */
    type PolicyDecorator = ClassDecorator & MethodDecorator;

    let /**
         * Controller registered for the current test.
         */
        controller: Type<unknown>,
        /**
         * Validates the test controller through the startup lifecycle.
         */
        validator: AuthPolicyValidator;

    /**
     * Adds access declarations to the discovered HTTP endpoint.
     *
     * @param policies.controller Controller-level policies.
     * @param policies.handler Method-level policies.
     */
    function declarePolicies({
        controller: classPolicies = [],
        handler: methodPolicies = [],
    }: {
        readonly controller?: readonly PolicyDecorator[];
        readonly handler?: readonly PolicyDecorator[];
    }) {
        const prototype = controller.prototype as object;

        for (const policy of classPolicies) {
            policy(controller);
        }

        for (const policy of methodPolicies) {
            policy(prototype, 'endpoint', Object.getOwnPropertyDescriptor(prototype, 'endpoint')!);
        }
    }

    beforeEach(() => {
        class ControllerFixture {
            /**
             * Endpoint discovered by the production validator.
             */
            @Get()
            endpoint() {}
        }

        const discovery = new DiscoveryService(new ModulesContainer());

        controller = ControllerFixture;
        vi.spyOn(discovery, 'getControllers').mockReturnValue([{ metatype: controller }] as ReturnType<
            DiscoveryService['getControllers']
        >);
        validator = new AuthPolicyValidator(discovery, new MetadataScanner(), new Reflector());
    });

    it('identifies the endpoint when its access policy is absent', () => {
        expect(() => validator.onApplicationBootstrap()).toThrow(
            expect.objectContaining({
                kind: ExceptionKind.SYSTEM,
                message: 'Missing or conflicting auth policy: ControllerFixture.endpoint',
            }),
        );
    });

    it.each([
        ['authenticated access', Authenticated()],
        ['a principal restriction', PrincipalOnly(PrincipalType.ADMIN)],
        ['a permission restriction', Permissions(Permission.ADMIN_ACCOUNT_READ)],
    ] as const)('rejects public access mixed with %s', (_, restriction) => {
        declarePolicies({ controller: [Public()], handler: [restriction] });

        expect(() => validator.onApplicationBootstrap()).toThrow(
            expect.objectContaining({ kind: ExceptionKind.SYSTEM }),
        );
    });

    it('allows a method to narrow class-wide authenticated access', () => {
        declarePolicies({
            controller: [Authenticated()],
            handler: [PrincipalOnly(PrincipalType.ADMIN)],
        });

        expect(() => validator.onApplicationBootstrap()).not.toThrow();
    });

    it.each([
        ['a method declaration cannot loosen the controller', [PrincipalOnly(PrincipalType.ADMIN)], [Authenticated()]],
        [
            'a controller cannot use the broad marker and a restriction together',
            [Authenticated(), Permissions(Permission.ADMIN_ACCOUNT_READ)],
            [],
        ],
        [
            'a method cannot use the broad marker and a restriction together',
            [],
            [Authenticated(), PrincipalOnly(PrincipalType.ADMIN)],
        ],
        [
            'a method cannot make a restricted controller public',
            [Permissions(Permission.ADMIN_ACCOUNT_READ)],
            [Public()],
        ],
        [
            'controller and method cannot require different principal types',
            [PrincipalOnly(PrincipalType.USER)],
            [PrincipalOnly(PrincipalType.ADMIN)],
        ],
        [
            'controller principal must be eligible for a method permission',
            [PrincipalOnly(PrincipalType.USER)],
            [Permissions(Permission.ADMIN_ACCOUNT_READ)],
        ],
    ] as const)('rejects policies when %s', (_, classPolicies, methodPolicies) => {
        declarePolicies({ controller: classPolicies, handler: methodPolicies });

        expect(() => validator.onApplicationBootstrap()).toThrow(
            expect.objectContaining({ kind: ExceptionKind.SYSTEM }),
        );
    });

    it('accepts the same principal restriction at both levels', () => {
        const restriction = PrincipalOnly(PrincipalType.ADMIN);

        declarePolicies({ controller: [restriction], handler: [restriction] });

        expect(() => validator.onApplicationBootstrap()).not.toThrow();
    });

    it('accepts a permission held by the required principal type', () => {
        declarePolicies({
            controller: [Permissions(Permission.ADMIN_ACCOUNT_READ)],
            handler: [PrincipalOnly(PrincipalType.ADMIN)],
        });

        expect(() => validator.onApplicationBootstrap()).not.toThrow();
    });

    it.each([
        { key: KEY_DECORATOR_PUBLIC, value: false },
        { key: KEY_DECORATOR_AUTHENTICATED, value: 'true' },
        { key: KEY_DECORATOR_PRINCIPAL_ONLY, value: 'unknown' },
        { key: KEY_DECORATOR_PERMISSIONS, value: [] },
        { key: KEY_DECORATOR_PERMISSIONS, value: Permission.ADMIN_ACCOUNT_READ },
        { key: KEY_DECORATOR_PERMISSIONS, value: [Permission.ADMIN_ACCOUNT_READ, 'unknown'] },
    ])('rejects malformed $key metadata ($value)', ({ key, value }) => {
        declarePolicies({ handler: [SetMetadata(key, value)] });

        expect(() => validator.onApplicationBootstrap()).toThrow(
            expect.objectContaining({
                kind: ExceptionKind.SYSTEM,
                message: 'Invalid auth metadata: ControllerFixture.endpoint',
            }),
        );
    });
});
