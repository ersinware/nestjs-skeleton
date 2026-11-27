/**
 * @file identity-reader.adapter.spec.ts
 * @description Verifies principal routing and credential mapping for auth identity reads.
 */

import type { AdminFacade } from 'src/module/admin';
import { IdentityReaderAdapter } from 'src/module/auth/infrastructure/adapter/identity-reader.adapter';
import type { UserFacade } from 'src/module/user';
import { Permission, PrincipalType } from 'src/shared/domain/principal';
import { DependencyUnavailableException, ResourceNotFoundException } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('IdentityReaderAdapter', () => {
    let /**
         * Supplies admin credentials for the email lookup.
         */
        getAdminCredentialsByEmail: Mock<AdminFacade['getCredentialsByEmail']>,
        /**
         * Supplies user credentials for the email lookup.
         */
        getUserCredentialsByEmail: Mock<UserFacade['getCredentialsByEmail']>,
        /**
         * Supplies current admin claims for a refresh request.
         */
        getAdminRefreshState: Mock<AdminFacade['getRefreshState']>,
        /**
         * Supplies current user claims for a refresh request.
         */
        getUserRefreshState: Mock<UserFacade['getRefreshState']>,
        /**
         * Routes auth reads through the current test's facades.
         */
        adapter: IdentityReaderAdapter;

    beforeEach(() => {
        getAdminCredentialsByEmail = vi.fn<AdminFacade['getCredentialsByEmail']>();
        getUserCredentialsByEmail = vi.fn<UserFacade['getCredentialsByEmail']>();
        getAdminRefreshState = vi.fn<AdminFacade['getRefreshState']>();
        getUserRefreshState = vi.fn<UserFacade['getRefreshState']>();

        const userFacade: Readonly<Pick<UserFacade, 'getCredentialsByEmail' | 'getRefreshState'>> = {
                getCredentialsByEmail: getUserCredentialsByEmail,
                getRefreshState: getUserRefreshState,
            },
            adminFacade: Readonly<Pick<AdminFacade, 'getCredentialsByEmail' | 'getRefreshState'>> = {
                getCredentialsByEmail: getAdminCredentialsByEmail,
                getRefreshState: getAdminRefreshState,
            };
        adapter = new IdentityReaderAdapter(userFacade as UserFacade, adminFacade as AdminFacade);
    });

    describe('getCredentialsByEmail', () => {
        it('looks up admin credentials only in the admin context and adds the activation flag', async () => {
            const email = 'admin@example.test',
                credentials = {
                    id: 'admin-id',
                    password: null,
                    isBanned: false,
                    permissions: [Permission.ADMIN_ACCOUNT_READ],
                    sessionVersion: 7,
                } as const;

            getAdminCredentialsByEmail.mockResolvedValue(credentials);

            await expect(adapter.getCredentialsByEmail(PrincipalType.ADMIN, email)).resolves.toStrictEqual({
                ...credentials,
                requiresActivation: false,
            });
            expect(getAdminCredentialsByEmail).toHaveBeenCalledWith(email);
            expect(getUserCredentialsByEmail).not.toHaveBeenCalled();
        });

        it('looks up user credentials only in the user context and preserves required activation', async () => {
            const email = 'user@example.test',
                credentials = {
                    id: 'user-id',
                    password: 'stored-password-hash',
                    isBanned: false,
                    requiresActivation: true,
                    permissions: [],
                    sessionVersion: 3,
                } as const;

            getUserCredentialsByEmail.mockResolvedValue(credentials);

            await expect(adapter.getCredentialsByEmail(PrincipalType.USER, email)).resolves.toStrictEqual(credentials);
            expect(getUserCredentialsByEmail).toHaveBeenCalledWith(email);
            expect(getAdminCredentialsByEmail).not.toHaveBeenCalled();
        });

        it('preserves a missing admin identity without falling back to the user context', async () => {
            const error = new ResourceNotFoundException();
            getAdminCredentialsByEmail.mockRejectedValue(error);

            await expect(adapter.getCredentialsByEmail(PrincipalType.ADMIN, 'missing@example.test')).rejects.toBe(
                error,
            );
            expect(getUserCredentialsByEmail).not.toHaveBeenCalled();
        });
    });

    describe('getRefreshState', () => {
        it.each([PrincipalType.ADMIN, PrincipalType.USER])(
            'looks up refresh claims only in the %s context with the supplied token version',
            async (principalType) => {
                const id = 'account-id',
                    tokenSessionVersion = 3,
                    claims = { permissions: [], sessionVersion: 4 } as const,
                    [selected, other] =
                        principalType === PrincipalType.ADMIN
                            ? [getAdminRefreshState, getUserRefreshState]
                            : [getUserRefreshState, getAdminRefreshState];

                selected.mockResolvedValue(claims);

                await expect(adapter.getRefreshState(principalType, id, tokenSessionVersion)).resolves.toStrictEqual(
                    claims,
                );
                expect(selected).toHaveBeenCalledWith(id, tokenSessionVersion);
                expect(other).not.toHaveBeenCalled();
            },
        );

        it('preserves a user refresh dependency failure without falling back to the admin context', async () => {
            const error = new DependencyUnavailableException();
            getUserRefreshState.mockRejectedValue(error);

            await expect(adapter.getRefreshState(PrincipalType.USER, 'user-id', 3)).rejects.toBe(error);
            expect(getAdminRefreshState).not.toHaveBeenCalled();
        });
    });
});
