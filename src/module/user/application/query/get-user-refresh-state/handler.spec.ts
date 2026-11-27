/**
 * @file handler.spec.ts
 * @description Verifies the get user refresh state query's result and failure semantics.
 */

import { GetUserRefreshStateQueryHandler } from 'src/module/user/application/query/get-user-refresh-state/handler';
import type { IGetUserRefreshStatePort } from 'src/module/user/application/query/get-user-refresh-state/port';
import {
    GetUserRefreshStateQuery,
    type GetUserRefreshStateResult,
} from 'src/module/user/application/query/get-user-refresh-state/query';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('GetUserRefreshStateQueryHandler', () => {
    let /**
         * Provides the read model or failure from the reader.
         */
        getRefreshState: Mock<IGetUserRefreshStatePort['getRefreshState']>,
        /**
         * Executes the query through the reader boundary.
         */
        handler: GetUserRefreshStateQueryHandler;

    beforeEach(() => {
        getRefreshState = vi.fn<IGetUserRefreshStatePort['getRefreshState']>();
        handler = new GetUserRefreshStateQueryHandler({ getRefreshState });
    });

    it('reads claims using the verified token version and returns the current version', async () => {
        const id = 'user-id',
            tokenSessionVersion = 3,
            result: GetUserRefreshStateResult = {
                sessionVersion: 7,
                permissions: [],
            };
        getRefreshState.mockResolvedValue(result);

        await expect(handler.execute(new GetUserRefreshStateQuery(id, tokenSessionVersion))).resolves.toEqual(result);
        expect(getRefreshState).toHaveBeenCalledExactlyOnceWith(id, tokenSessionVersion);
    });

    it('translates an absent read model to a not-found failure', async () => {
        getRefreshState.mockResolvedValue(null);

        await expect(handler.execute(new GetUserRefreshStateQuery('user-id', 3))).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_NOT_FOUND,
        });
    });

    it('preserves reader unavailability', async () => {
        const error = new DependencyUnavailableException();
        getRefreshState.mockRejectedValue(error);

        await expect(handler.execute(new GetUserRefreshStateQuery('user-id', 3))).rejects.toBe(error);
    });
});
