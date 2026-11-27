/**
 * @file handler.spec.ts
 * @description Verifies the ordered grantable permissions exposed by the admin catalog query.
 */

import { ListAdminPermissionCatalogQueryHandler } from 'src/module/admin/application/query/list-admin-permission-catalog/handler';
import { Permission } from 'src/shared/domain/principal';
import { describe, expect, it } from 'vitest';

describe('ListAdminPermissionCatalogQueryHandler', () => {
    it('returns the grantable admin permissions in catalog order and excludes root', async () => {
        await expect(new ListAdminPermissionCatalogQueryHandler().execute()).resolves.toEqual({
            permissions: [
                Permission.ADMIN_ACCOUNT_READ,
                Permission.ADMIN_ACCOUNT_INVITE,
                Permission.ADMIN_ACCOUNT_BAN,
                Permission.ADMIN_ACCOUNT_DELETE,
                Permission.ADMIN_PERMISSION_MANAGE,
                Permission.AUDIT_TRAIL_RECORD_READ,
                Permission.HEALTH_DETAIL_READ,
                Permission.JOB_DEAD_LETTER_READ,
                Permission.JOB_DEAD_LETTER_REDRIVE,
                Permission.JOB_DEAD_LETTER_DISCARD,
                Permission.USER_ACCOUNT_READ,
                Permission.USER_ACCOUNT_BAN,
                Permission.USER_PERMISSION_MANAGE,
            ],
        });
    });
});
