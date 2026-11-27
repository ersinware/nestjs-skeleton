/**
 * @file handler.spec.ts
 * @description Verifies the get fresh user by id query's result and failure semantics.
 */

import { GetFreshUserByIdQueryHandler } from 'src/module/user/application/query/get-fresh-user-by-id/handler';
import type { IGetFreshUserByIdPort } from 'src/module/user/application/query/get-fresh-user-by-id/port';
import {
    GetFreshUserByIdQuery,
    type GetFreshUserByIdResult,
} from 'src/module/user/application/query/get-fresh-user-by-id/query';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('GetFreshUserByIdQueryHandler', () => {
    let /**
         * Provides the read model or failure from the reader.
         */
        getById: Mock<IGetFreshUserByIdPort['getById']>,
        /**
         * Executes the query through the reader boundary.
         */
        handler: GetFreshUserByIdQueryHandler;

    beforeEach(() => {
        getById = vi.fn<IGetFreshUserByIdPort['getById']>();
        handler = new GetFreshUserByIdQueryHandler({ getById });
    });

    it('returns the profile supplied by the fresh reader', async () => {
        const result: GetFreshUserByIdResult = {
            id: 'user-id',
            email: 'current@example.test',
            name: 'Updated User',
            avatarKey: 'current-avatar',
            permissions: [],
            isBanned: false,
        };
        getById.mockResolvedValue(result);

        await expect(handler.execute(new GetFreshUserByIdQuery(result.id))).resolves.toEqual(result);
        expect(getById).toHaveBeenCalledExactlyOnceWith(result.id);
    });

    it('translates an absent read model to a not-found failure', async () => {
        getById.mockResolvedValue(null);

        await expect(handler.execute(new GetFreshUserByIdQuery('user-id'))).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_NOT_FOUND,
        });
    });

    it('preserves reader unavailability', async () => {
        const error = new DependencyUnavailableException();
        getById.mockRejectedValue(error);

        await expect(handler.execute(new GetFreshUserByIdQuery('user-id'))).rejects.toBe(error);
    });
});
