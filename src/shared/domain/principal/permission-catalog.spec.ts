/**
 * @file permission-catalog.spec.ts
 * @description Verifies which principal types may hold the application's permissions.
 */

import { getHoldablePermissions } from 'src/shared/domain/principal/permission-catalog';
import { Permission } from 'src/shared/domain/principal/permission.enum';
import { PrincipalType } from 'src/shared/domain/principal/principal-type.enum';
import { describe, expect, it } from 'vitest';

describe('getHoldablePermissions', () => {
    it('includes every defined permission in the admin catalog, including permissions over user accounts', () => {
        const definedPermissions = Object.values(Permission),
            adminPermissions = getHoldablePermissions(PrincipalType.ADMIN);

        expect(adminPermissions).toEqual(expect.arrayContaining(definedPermissions));
        expect(adminPermissions).toHaveLength(definedPermissions.length);
    });

    it('exposes no administrative permissions as holdable by user accounts', () => {
        expect(getHoldablePermissions(PrincipalType.USER)).toStrictEqual([]);
    });
});
