/**
 * @file handler.spec.ts
 * @description Verifies that the catalog exposes only permissions a user can hold.
 */

import { ListUserPermissionCatalogQueryHandler } from 'src/module/user/application/query/list-user-permission-catalog/handler';
import { describe, expect, it } from 'vitest';

describe('ListUserPermissionCatalogQueryHandler', () => {
    it('excludes permissions reserved for administrators, including user account operations', async () => {
        await expect(new ListUserPermissionCatalogQueryHandler().execute()).resolves.toEqual({ permissions: [] });
    });
});
