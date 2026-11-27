/**
 * @file handler.spec.ts
 * @description Verifies the get user credentials by email query's result and failure semantics.
 */

import { GetUserCredentialsByEmailQueryHandler } from 'src/module/user/application/query/get-user-credentials-by-email/handler';
import type { IGetUserCredentialsByEmailPort } from 'src/module/user/application/query/get-user-credentials-by-email/port';
import {
    GetUserCredentialsByEmailQuery,
    type GetUserCredentialsByEmailResult,
} from 'src/module/user/application/query/get-user-credentials-by-email/query';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('GetUserCredentialsByEmailQueryHandler', () => {
    let /**
         * Provides the read model or failure from the reader.
         */
        getCredentialsByEmail: Mock<IGetUserCredentialsByEmailPort['getCredentialsByEmail']>,
        /**
         * Executes the query through the reader boundary.
         */
        handler: GetUserCredentialsByEmailQueryHandler;

    beforeEach(() => {
        getCredentialsByEmail = vi.fn<IGetUserCredentialsByEmailPort['getCredentialsByEmail']>();
        handler = new GetUserCredentialsByEmailQueryHandler({ getCredentialsByEmail });
    });

    it('returns the pending account credentials used for login', async () => {
        const email = 'user@example.test',
            result: GetUserCredentialsByEmailResult = {
                id: 'user-id',
                password: 'stored-hash',
                requiresActivation: true,
                permissions: [],
                isBanned: false,
                sessionVersion: 3,
            };
        getCredentialsByEmail.mockResolvedValue(result);

        await expect(handler.execute(new GetUserCredentialsByEmailQuery(email))).resolves.toEqual(result);
        expect(getCredentialsByEmail).toHaveBeenCalledExactlyOnceWith(email);
    });

    it('translates an absent read model to a not-found failure', async () => {
        getCredentialsByEmail.mockResolvedValue(null);

        await expect(handler.execute(new GetUserCredentialsByEmailQuery('user@example.test'))).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_NOT_FOUND,
        });
    });

    it('preserves reader unavailability', async () => {
        const error = new DependencyUnavailableException();
        getCredentialsByEmail.mockRejectedValue(error);

        await expect(handler.execute(new GetUserCredentialsByEmailQuery('user@example.test'))).rejects.toBe(error);
    });
});
