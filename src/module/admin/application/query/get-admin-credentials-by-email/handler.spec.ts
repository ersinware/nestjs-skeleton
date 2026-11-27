/**
 * @file handler.spec.ts
 * @description Verifies the get admin credentials by email query's result and failure semantics.
 */

import { GetAdminCredentialsByEmailQueryHandler } from 'src/module/admin/application/query/get-admin-credentials-by-email/handler';
import type { IGetAdminCredentialsByEmailPort } from 'src/module/admin/application/query/get-admin-credentials-by-email/port';
import {
    GetAdminCredentialsByEmailQuery,
    type GetAdminCredentialsByEmailResult,
} from 'src/module/admin/application/query/get-admin-credentials-by-email/query';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('GetAdminCredentialsByEmailQueryHandler', () => {
    let /**
         * Provides the read model or failure from the reader.
         */
        getCredentialsByEmail: Mock<IGetAdminCredentialsByEmailPort['getCredentialsByEmail']>,
        /**
         * Executes the query through the reader boundary.
         */
        handler: GetAdminCredentialsByEmailQueryHandler;

    beforeEach(() => {
        getCredentialsByEmail = vi.fn<IGetAdminCredentialsByEmailPort['getCredentialsByEmail']>();
        handler = new GetAdminCredentialsByEmailQueryHandler({ getCredentialsByEmail });
    });

    it('preserves an existing account with no password', async () => {
        const email = 'admin@example.test',
            result: GetAdminCredentialsByEmailResult = {
                id: 'admin-id',
                password: null,
                permissions: [],
                isBanned: false,
                sessionVersion: 3,
            };
        getCredentialsByEmail.mockResolvedValue(result);

        await expect(handler.execute(new GetAdminCredentialsByEmailQuery(email))).resolves.toEqual(result);
        expect(getCredentialsByEmail).toHaveBeenCalledExactlyOnceWith(email);
    });

    it('translates an absent read model to a not-found failure', async () => {
        getCredentialsByEmail.mockResolvedValue(null);

        await expect(handler.execute(new GetAdminCredentialsByEmailQuery('admin@example.test'))).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_NOT_FOUND,
        });
    });

    it('preserves reader unavailability', async () => {
        const error = new DependencyUnavailableException();
        getCredentialsByEmail.mockRejectedValue(error);

        await expect(handler.execute(new GetAdminCredentialsByEmailQuery('admin@example.test'))).rejects.toBe(error);
    });
});
