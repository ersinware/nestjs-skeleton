/**
 * @file handler.spec.ts
 * @description Verifies the get admin refresh state query's result and failure semantics.
 */

import { GetAdminRefreshStateQueryHandler } from 'src/module/admin/application/query/get-admin-refresh-state/handler';
import type { IGetAdminRefreshStatePort } from 'src/module/admin/application/query/get-admin-refresh-state/port';
import {
    GetAdminRefreshStateQuery,
    type GetAdminRefreshStateResult,
} from 'src/module/admin/application/query/get-admin-refresh-state/query';
import { Permission } from 'src/shared/domain/principal';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('GetAdminRefreshStateQueryHandler', () => {
    let /**
         * Provides the read model or failure from the reader.
         */
        getRefreshState: Mock<IGetAdminRefreshStatePort['getRefreshState']>,
        /**
         * Executes the query through the reader boundary.
         */
        handler: GetAdminRefreshStateQueryHandler;

    beforeEach(() => {
        getRefreshState = vi.fn<IGetAdminRefreshStatePort['getRefreshState']>();
        handler = new GetAdminRefreshStateQueryHandler({ getRefreshState });
    });

    it('reads claims using the verified token version and returns the current version', async () => {
        const id = 'admin-id',
            tokenSessionVersion = 3,
            result: GetAdminRefreshStateResult = {
                sessionVersion: 7,
                permissions: [Permission.ADMIN_ACCOUNT_READ],
            };

        getRefreshState.mockResolvedValue(result);

        await expect(handler.execute(new GetAdminRefreshStateQuery(id, tokenSessionVersion))).resolves.toEqual(result);
        expect(getRefreshState).toHaveBeenCalledExactlyOnceWith(id, tokenSessionVersion);
    });

    it('translates an absent read model to a not-found failure', async () => {
        getRefreshState.mockResolvedValue(null);

        await expect(handler.execute(new GetAdminRefreshStateQuery('admin-id', 3))).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_NOT_FOUND,
        });
    });

    it('preserves reader unavailability', async () => {
        const error = new DependencyUnavailableException();
        getRefreshState.mockRejectedValue(error);

        await expect(handler.execute(new GetAdminRefreshStateQuery('admin-id', 3))).rejects.toBe(error);
    });
});
