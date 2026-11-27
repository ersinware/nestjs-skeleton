/**
 * @file principal-aggregate-root.spec.ts
 * @description Verifies shared permission, session, administration, and password rules.
 */

import {
    PrincipalAggregateRoot,
    type PermissionChange,
} from 'src/shared/domain/aggregate-root/principal-aggregate-root';
import { DomainFailureAuditAction, type AuditAction } from 'src/shared/domain/audit';
import { Permission, PrincipalType, type Principal } from 'src/shared/domain/principal';
import { ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it } from 'vitest';

describe('PrincipalAggregateRoot', () => {
    /**
     * Exposes the shared rules independently of an Admin or User workflow.
     */
    class PrincipalFixture extends PrincipalAggregateRoot {
        /**
         * Reconstitutes a principal with distinct access and refresh token floors.
         *
         * @param principalType Kind used for permission ownership checks.
         * @param permissions Currently held permissions.
         */
        constructor(
            protected readonly principalType: PrincipalType,
            permissions: readonly Permission[] = [],
        ) {
            super('principal-1', 3, null, permissions, 5, 2);
        }

        /**
         * Replaces the principal's complete permission set.
         *
         * @param permissions Permission set to apply.
         * @returns Grants and revocations, or null when the set is unchanged.
         */
        public override applyPermissions(permissions: readonly Permission[]): PermissionChange | null {
            return super.applyPermissions(permissions);
        }

        /**
         * Advances the access token floor without revoking refresh tokens.
         */
        public override retireAccessTokens() {
            super.retireAccessTokens();
        }

        /**
         * Invalidates every previously issued access and refresh token.
         */
        public override revokeAllSessions() {
            super.revokeAllSessions();
        }

        /**
         * Checks whether an actor can reach a shared administrative mutation.
         *
         * @param actor Principal attempting the mutation.
         */
        public override assertAdministrableBy(actor: Principal) {
            super.assertAdministrableBy(actor);
        }

        /**
         * Checks the current password proof for a sensitive operation.
         *
         * @param currentPasswordMatches Whether the submitted password matches.
         * @param auditAction Optional audit action for a mismatch.
         * @param message Optional refusal message for a mismatch.
         */
        public override assertCurrentPassword(
            currentPasswordMatches: boolean,
            auditAction?: AuditAction,
            message?: string,
        ) {
            super.assertCurrentPassword(currentPasswordMatches, auditAction, message);
        }

        /**
         * Checks current-password proof and password reuse before a change.
         *
         * @param currentPasswordMatches Whether the submitted current password matches.
         * @param newPasswordMatchesCurrent Whether the proposed password matches the current one.
         * @param auditAction Optional audit action for a current-password mismatch.
         */
        public override assertPasswordChange(
            currentPasswordMatches: boolean,
            newPasswordMatchesCurrent: boolean,
            auditAction?: AuditAction,
        ) {
            super.assertPasswordChange(currentPasswordMatches, newPasswordMatchesCurrent, auditAction);
        }
    }

    /**
     * Administrator used for rules that do not require a different principal type.
     */
    let principal: PrincipalFixture;

    beforeEach(() => {
        principal = new PrincipalFixture(PrincipalType.ADMIN, [
            Permission.ADMIN_ACCOUNT_READ,
            Permission.USER_ACCOUNT_READ,
        ]);
    });

    describe('permission replacement', () => {
        it('reports grants and revocations, deduplicates the result, and advances only the access floor', () => {
            expect(
                principal.applyPermissions([
                    Permission.USER_ACCOUNT_READ,
                    Permission.USER_ACCOUNT_BAN,
                    Permission.USER_ACCOUNT_BAN,
                ]),
            ).toStrictEqual({
                granted: [Permission.USER_ACCOUNT_BAN],
                revoked: [Permission.ADMIN_ACCOUNT_READ],
            });
            expect(principal.permissions).toStrictEqual([Permission.USER_ACCOUNT_READ, Permission.USER_ACCOUNT_BAN]);
            expect(principal.sessionVersion).toBe(6);
            expect(principal.revocationVersion).toBe(2);
        });

        it('treats the same permission set in a different order with duplicates as a no-op', () => {
            expect(
                principal.applyPermissions([
                    Permission.USER_ACCOUNT_READ,
                    Permission.ADMIN_ACCOUNT_READ,
                    Permission.USER_ACCOUNT_READ,
                ]),
            ).toBeNull();

            expect(principal.permissions).toStrictEqual([Permission.ADMIN_ACCOUNT_READ, Permission.USER_ACCOUNT_READ]);
            expect(principal.sessionVersion).toBe(5);
            expect(principal.revocationVersion).toBe(2);
        });

        it('rejects administrative permissions for a user without changing permissions or token floors', () => {
            const user = new PrincipalFixture(PrincipalType.USER);

            expect(() => user.applyPermissions([Permission.USER_ACCOUNT_READ])).toThrow(
                expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT }),
            );
            expect(user.permissions).toStrictEqual([]);
            expect(user.sessionVersion).toBe(5);
            expect(user.revocationVersion).toBe(2);
        });

        it('isolates loaded permissions from mutations to the caller’s array', () => {
            const permissions = [Permission.ADMIN_ACCOUNT_READ],
                loaded = new PrincipalFixture(PrincipalType.ADMIN, permissions);

            permissions.push(Permission.ADMIN_ROOT);

            expect(loaded.permissions).toStrictEqual([Permission.ADMIN_ACCOUNT_READ]);
        });
    });

    describe('session invalidation', () => {
        it('retires access tokens while leaving the refresh floor unchanged', () => {
            principal.retireAccessTokens();

            expect(principal.sessionVersion).toBe(6);
            expect(principal.revocationVersion).toBe(2);
        });

        it('advances both floors to the new access floor on full revocation', () => {
            principal.revokeAllSessions();

            expect(principal.sessionVersion).toBe(6);
            expect(principal.revocationVersion).toBe(6);
        });
    });

    describe('administration', () => {
        it('allows an admin actor through the shared principal-type check', () => {
            expect(() =>
                principal.assertAdministrableBy({ id: 'actor-1', type: PrincipalType.ADMIN, permissions: [] }),
            ).not.toThrow();
        });

        it('rejects a user actor and includes the target and actor in the diagnostic context', () => {
            const actor = { id: 'actor-1', type: PrincipalType.USER, permissions: [Permission.ADMIN_ROOT] } as const;

            expect(() => principal.assertAdministrableBy(actor)).toThrow(
                expect.objectContaining({
                    kind: ExceptionKind.SYSTEM,
                    context: {
                        class: PrincipalFixture.name,
                        method: 'assertAdministrableBy',
                        id: principal.id,
                        actorId: actor.id,
                        actorType: actor.type,
                    },
                }),
            );
        });
    });

    describe('password verification', () => {
        it('accepts a matching current password and a different replacement', () => {
            expect(() => principal.assertPasswordChange(true, false)).not.toThrow();
        });

        it('rejects current-password mismatch before checking reuse and attaches the supplied audit action', () => {
            const action = DomainFailureAuditAction.PASSWORD_CHANGE_FAILED;

            expect(() => principal.assertPasswordChange(false, true, action)).toThrow(
                expect.objectContaining({
                    kind: ExceptionKind.INVALID_INPUT,
                    audit: { action, reason: 'CURRENT_PASSWORD_MISMATCH' },
                }),
            );
        });

        it('rejects reuse without attaching current-password mismatch evidence', () => {
            expect(() =>
                principal.assertPasswordChange(true, true, DomainFailureAuditAction.PASSWORD_CHANGE_FAILED),
            ).toThrow(expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT, audit: undefined }));
        });

        it('uses the caller’s refusal message and omits audit evidence when no action is supplied', () => {
            const message = 'The supplied credentials are invalid.';

            expect(() => principal.assertCurrentPassword(false, undefined, message)).toThrow(
                expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT, message, audit: undefined }),
            );
        });
    });
});
