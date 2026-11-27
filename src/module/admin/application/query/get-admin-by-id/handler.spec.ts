/**
 * @file handler.spec.ts
 * @description Verifies the get admin by id query's result and failure semantics.
 */

import { GetAdminByIdQueryHandler } from 'src/module/admin/application/query/get-admin-by-id/handler';
import type { IGetAdminByIdPort } from 'src/module/admin/application/query/get-admin-by-id/port';
import { GetAdminByIdQuery, type GetAdminByIdResult } from 'src/module/admin/application/query/get-admin-by-id/query';
import { Permission } from 'src/shared/domain/principal';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('GetAdminByIdQueryHandler', () => {
    let /**
         * Provides the read model or failure from the reader.
         */
        getById: Mock<IGetAdminByIdPort['getById']>,
        /**
         * Executes the query through the reader boundary.
         */
        handler: GetAdminByIdQueryHandler;

    beforeEach(() => {
        getById = vi.fn<IGetAdminByIdPort['getById']>();
        handler = new GetAdminByIdQueryHandler({ getById });
    });

    it('returns the public profile for the requested account', async () => {
        const result: GetAdminByIdResult = {
            id: 'admin-id',
            email: 'admin@example.test',
            name: 'Admin',
            avatarKey: null,
            permissions: [Permission.ADMIN_ACCOUNT_READ],
            isBanned: false,
            isActivated: true,
        };
        getById.mockResolvedValue(result);

        await expect(handler.execute(new GetAdminByIdQuery(result.id))).resolves.toEqual(result);
        expect(getById).toHaveBeenCalledExactlyOnceWith(result.id);
    });

    it('translates an absent read model to a not-found failure', async () => {
        getById.mockResolvedValue(null);

        await expect(handler.execute(new GetAdminByIdQuery('admin-id'))).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_NOT_FOUND,
        });
    });

    it('preserves reader unavailability', async () => {
        const error = new DependencyUnavailableException();
        getById.mockRejectedValue(error);

        await expect(handler.execute(new GetAdminByIdQuery('admin-id'))).rejects.toBe(error);
    });
});
