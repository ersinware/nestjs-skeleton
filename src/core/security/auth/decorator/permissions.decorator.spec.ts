/**
 * @file permissions.decorator.spec.ts
 * @description Verifies the runtime contract of the route permissions decorator.
 */

import { Reflector } from '@nestjs/core';
import { KEY_DECORATOR_PERMISSIONS, Permissions } from 'src/core/security/auth/decorator/permissions.decorator';
import { Permission } from 'src/shared/domain/principal';
import { describe, expect, it } from 'vitest';

describe('Permissions', () => {
    it('rejects an empty permission list at runtime', () => {
        expect(() => {
            Reflect.apply(Permissions, undefined, []);
        }).toThrow('@Permissions() requires at least one permission.');
    });

    it('stores the complete permission list in the route metadata', () => {
        /**
         * Target of the permission declaration.
         */
        class Endpoint {}

        const permissions = [Permission.ADMIN_ACCOUNT_READ, Permission.ADMIN_ACCOUNT_BAN] as const;

        Permissions(...permissions)(Endpoint);

        expect(new Reflector().get(KEY_DECORATOR_PERMISSIONS, Endpoint)).toStrictEqual(permissions);
    });
});
