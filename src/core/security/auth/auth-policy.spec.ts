/**
 * @file auth-policy.spec.ts
 * @description Verifies effective access policy resolution from controller and endpoint metadata.
 */

import type { Type } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { isPublicAuthPolicy, resolveAuthPolicy } from 'src/core/security/auth/auth-policy';
import { Authenticated } from 'src/core/security/auth/decorator/authenticated.decorator';
import { KEY_DECORATOR_PERMISSIONS, Permissions } from 'src/core/security/auth/decorator/permissions.decorator';
import { PrincipalOnly } from 'src/core/security/auth/decorator/principal-only.decorator';
import { Public } from 'src/core/security/auth/decorator/public.decorator';
import { Permission, PrincipalType } from 'src/shared/domain/principal';
import { beforeEach, describe, expect, it } from 'vitest';

describe('auth policy resolution', () => {
    let /**
         * Reads real metadata from the test declarations.
         */
        reflector: Reflector,
        /**
         * Controller-level metadata target.
         */
        controller: Type<{ endpoint(): void }>,
        /**
         * Endpoint-level metadata target.
         */
        handler: () => void;

    /**
     * Applies metadata through the decorator's method form.
     *
     * @param policy Access declaration for the endpoint.
     */
    function declareEndpointPolicy(policy: MethodDecorator) {
        const prototype = controller.prototype as { endpoint(): void };

        policy(prototype, 'endpoint', Object.getOwnPropertyDescriptor(prototype, 'endpoint')!);
    }

    beforeEach(() => {
        reflector = new Reflector();
        controller = class ControllerFixture {
            /**
             * Target for method-level access metadata.
             */
            endpoint(this: void) {}
        };
        handler = (controller.prototype as { endpoint(this: void): void }).endpoint;
    });

    it.each([
        { level: 'controller', declare: (policy: ClassDecorator) => policy(controller) },
        { level: 'handler', declare: declareEndpointPolicy },
    ])('recognizes explicit public access from the $level', ({ declare }) => {
        declare(Public());

        expect(isPublicAuthPolicy(reflector, controller, handler)).toBe(true);
        expect(resolveAuthPolicy(reflector, controller, handler)).toStrictEqual({
            public: true,
            principalType: undefined,
            permissions: [],
        });
    });

    it('resolves explicit authenticated access without adding restrictions', () => {
        declareEndpointPolicy(Authenticated());

        expect(isPublicAuthPolicy(reflector, controller, handler)).toBe(false);
        expect(resolveAuthPolicy(reflector, controller, handler)).toStrictEqual({
            public: false,
            principalType: undefined,
            permissions: [],
        });
    });

    it.each([
        { level: 'controller', declare: (policy: ClassDecorator) => policy(controller) },
        { level: 'handler', declare: declareEndpointPolicy },
    ])('preserves the principal restriction from the $level', ({ declare }) => {
        declare(PrincipalOnly(PrincipalType.ADMIN));

        expect(resolveAuthPolicy(reflector, controller, handler)).toStrictEqual({
            public: false,
            principalType: PrincipalType.ADMIN,
            permissions: [],
        });
    });

    it('merges and deduplicates permissions without changing either declaration', () => {
        const controllerPermissions = [Permission.ADMIN_ACCOUNT_READ, Permission.ADMIN_ACCOUNT_BAN] as const,
            handlerPermissions = [Permission.ADMIN_ACCOUNT_BAN, Permission.ADMIN_ACCOUNT_INVITE] as const;

        Permissions(...controllerPermissions)(controller);
        declareEndpointPolicy(Permissions(...handlerPermissions));

        expect(resolveAuthPolicy(reflector, controller, handler)).toStrictEqual({
            public: false,
            principalType: undefined,
            permissions: [Permission.ADMIN_ACCOUNT_READ, Permission.ADMIN_ACCOUNT_BAN, Permission.ADMIN_ACCOUNT_INVITE],
        });
        expect(reflector.get(KEY_DECORATOR_PERMISSIONS, controller)).toStrictEqual(controllerPermissions);
        expect(reflector.get(KEY_DECORATOR_PERMISSIONS, handler)).toStrictEqual(handlerPermissions);
    });

    it('combines permissions inherited from a base controller and its endpoint', () => {
        @Permissions(Permission.ADMIN_ACCOUNT_READ)
        class BaseController {
            /**
             * Method inherited without an override.
             */
            @Permissions(Permission.ADMIN_ACCOUNT_BAN)
            endpoint(this: void) {}
        }

        class DerivedController extends BaseController {}

        expect(resolveAuthPolicy(reflector, DerivedController, DerivedController.prototype.endpoint)).toStrictEqual({
            public: false,
            principalType: undefined,
            permissions: [Permission.ADMIN_ACCOUNT_READ, Permission.ADMIN_ACCOUNT_BAN],
        });
    });
});
