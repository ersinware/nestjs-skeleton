/**
 * @file handler.spec.ts
 * @description Verifies the get user by id query's result and failure semantics.
 */

import { GetUserByIdQueryHandler } from 'src/module/user/application/query/get-user-by-id/handler';
import type { IGetUserByIdPort } from 'src/module/user/application/query/get-user-by-id/port';
import { GetUserByIdQuery, type GetUserByIdResult } from 'src/module/user/application/query/get-user-by-id/query';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('GetUserByIdQueryHandler', () => {
    let /**
         * Provides the read model or failure from the reader.
         */
        getById: Mock<IGetUserByIdPort['getById']>,
        /**
         * Executes the query through the reader boundary.
         */
        handler: GetUserByIdQueryHandler;

    beforeEach(() => {
        getById = vi.fn<IGetUserByIdPort['getById']>();
        handler = new GetUserByIdQueryHandler({ getById });
    });

    it('returns the public profile for the requested account', async () => {
        const result: GetUserByIdResult = {
            id: 'user-id',
            email: 'user@example.test',
            name: 'User',
            avatarKey: 'user-avatar',
            permissions: [],
            isBanned: false,
        };
        getById.mockResolvedValue(result);

        await expect(handler.execute(new GetUserByIdQuery(result.id))).resolves.toEqual(result);
        expect(getById).toHaveBeenCalledExactlyOnceWith(result.id);
    });

    it('translates an absent read model to a not-found failure', async () => {
        getById.mockResolvedValue(null);

        await expect(handler.execute(new GetUserByIdQuery('user-id'))).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_NOT_FOUND,
        });
    });

    it('preserves reader unavailability', async () => {
        const error = new DependencyUnavailableException();
        getById.mockRejectedValue(error);

        await expect(handler.execute(new GetUserByIdQuery('user-id'))).rejects.toBe(error);
    });
});
