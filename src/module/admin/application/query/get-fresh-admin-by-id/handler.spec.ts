/**
 * @file handler.spec.ts
 * @description Verifies the get fresh admin by id query's result and failure semantics.
 */

import { GetFreshAdminByIdQueryHandler } from 'src/module/admin/application/query/get-fresh-admin-by-id/handler';
import type { IGetFreshAdminByIdPort } from 'src/module/admin/application/query/get-fresh-admin-by-id/port';
import {
    GetFreshAdminByIdQuery,
    type GetFreshAdminByIdResult,
} from 'src/module/admin/application/query/get-fresh-admin-by-id/query';
import { Permission } from 'src/shared/domain/principal';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('GetFreshAdminByIdQueryHandler', () => {
    let /**
         * Provides the read model or failure from the reader.
         */
        getById: Mock<IGetFreshAdminByIdPort['getById']>,
        /**
         * Executes the query through the reader boundary.
         */
        handler: GetFreshAdminByIdQueryHandler;

    beforeEach(() => {
        getById = vi.fn<IGetFreshAdminByIdPort['getById']>();
        handler = new GetFreshAdminByIdQueryHandler({ getById });
    });

    it('returns the profile supplied by the fresh reader', async () => {
        const result: GetFreshAdminByIdResult = {
            id: 'admin-id',
            email: 'current@example.test',
            name: 'Updated Admin',
            avatarKey: 'current-avatar',
            permissions: [Permission.ADMIN_ACCOUNT_READ],
            isBanned: false,
            isActivated: true,
        };
        getById.mockResolvedValue(result);

        await expect(handler.execute(new GetFreshAdminByIdQuery(result.id))).resolves.toEqual(result);
        expect(getById).toHaveBeenCalledExactlyOnceWith(result.id);
    });

    it('translates an absent read model to a not-found failure', async () => {
        getById.mockResolvedValue(null);

        await expect(handler.execute(new GetFreshAdminByIdQuery('admin-id'))).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_NOT_FOUND,
        });
    });

    it('preserves reader unavailability', async () => {
        const error = new DependencyUnavailableException();
        getById.mockRejectedValue(error);

        await expect(handler.execute(new GetFreshAdminByIdQuery('admin-id'))).rejects.toBe(error);
    });
});
