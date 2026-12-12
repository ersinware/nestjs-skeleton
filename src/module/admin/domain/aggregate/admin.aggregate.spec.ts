/**
 * @file admin.aggregate.spec.ts
 * @description Verifies admin lifecycle, hierarchy, credential proofs, and durable job decisions.
 */

import {
    buildAdminPendingAvatarKey,
    buildAdminPermanentAvatarKey,
} from 'src/module/admin/domain/admin-avatar-key.util';
import { Admin } from 'src/module/admin/domain/aggregate/admin.aggregate';
import { AdminJobQueue } from 'src/module/admin/domain/job/admin-job-queue.enum';
import { AdminAuditAction } from 'src/module/admin/shared/admin-audit';
import { DomainFailureAuditAction } from 'src/shared/domain/audit';
import { AvatarDeliveryState } from 'src/shared/domain/avatar';
import {
    getHoldablePermissions,
    Permission,
    PrincipalType,
    SessionRevocationReason,
    type Principal,
} from 'src/shared/domain/principal';
import { ExceptionKind } from 'src/shared/exception';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('Admin', () => {
    const /**
         * Identity and profile of the account under test.
         */
        profile = {
            id: '01960000-0000-7000-8000-000000000001',
            name: 'Example Admin',
            email: 'old@example.test',
        } as const,
        /**
         * Separate principal allowed to administer ordinary accounts.
         */
        actor: Principal = { id: 'acting-admin', type: PrincipalType.ADMIN, permissions: [] },
        /**
         * Established avatar identity reused across profile and delivery scenarios.
         */
        previousAvatarId = 'c116ffde-c006-4b3f-902c-e658d6ad4142';

    /**
     * Fresh activated account at a known version.
     */
    let account: Admin;

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-09-24T10:00:00.987Z'));

        account = Admin.reconstitute({
            ...profile,
            version: 4,
            deletedAt: null,
            permissions: [],
            sessionVersion: 4,
            revocationVersion: 2,
            password: 'existing-hash',
            avatarKey: buildAdminPermanentAvatarKey(profile.id, previousAvatarId),
            inviteId: null,
            inviteExpiresAt: null,
            inviteRevocationVersion: null,
            pendingEmailRequestId: null,
            pendingEmail: null,
            pendingEmailExpiresAt: null,
            pendingEmailRevocationVersion: null,
            isBanned: false,
            createdAt: new Date('2026-09-01T00:00:00Z'),
            updatedAt: new Date('2026-09-01T00:00:00Z'),
        });
    });

    afterEach(() => vi.useRealTimers());

    describe('initial root creation', () => {
        it('creates a pending root with every admin permission and queues its invitation', () => {
            const createdAt = new Date('2026-09-24T10:00:00.987Z'),
                root = Admin.createInitialRoot(profile),
                snapshot = root.toSnapshot();

            expect(snapshot).toEqual({
                id: profile.id,
                email: profile.email,
                name: profile.name,
                password: null,
                avatarKey: null,
                inviteId: snapshot.inviteId,
                inviteExpiresAt: new Date('2026-09-27T10:00:00.000Z'),
                inviteRevocationVersion: 0,
                pendingEmailRequestId: null,
                pendingEmail: null,
                pendingEmailExpiresAt: null,
                pendingEmailRevocationVersion: null,
                isBanned: false,
                version: 0,
                deletedAt: null,
                permissions: getHoldablePermissions(PrincipalType.ADMIN),
                sessionVersion: 1,
                revocationVersion: 0,
                createdAt,
                updatedAt: createdAt,
            });
            expect(snapshot.inviteId).toEqual(expect.any(String));
            expect(root.permissions).toContain(Permission.ADMIN_ROOT);
            expect(root.pullJobs()).toEqual([
                { aggregateId: root.id, deliveryId: snapshot.inviteId, queueName: AdminJobQueue.INVITE },
            ]);
        });

        it('blocks administrative re-invitation and allows activation with full permissions', () => {
            const root = Admin.createInitialRoot(profile),
                inviteId = root.inviteId!,
                inviteExpiresAt = root.inviteExpiresAt!,
                inviteRevocationVersion = root.inviteRevocationVersion!;

            root.pullJobs();

            expect(() => root.reInvite(actor)).toThrow(
                expect.objectContaining({
                    kind: ExceptionKind.ACCESS_DENIED,
                    audit: {
                        action: AdminAuditAction.ADMIN_ADMINISTRATION_DENIED,
                        reason: 'ROOT_TARGET',
                    },
                }),
            );
            expect(root.inviteId).toBe(inviteId);
            expect(root.inviteExpiresAt).toEqual(inviteExpiresAt);
            expect(root.inviteRevocationVersion).toBe(inviteRevocationVersion);
            expect(root.pullJobs()).toEqual([]);

            const avatarKey = buildAdminPendingAvatarKey(root.id, inviteId);

            root.activate(
                'initial-password-hash',
                {
                    sub: root.id,
                    jti: inviteId,
                    exp: inviteExpiresAt.getTime() / 1000,
                    inviteRevocationVersion,
                },
                avatarKey,
            );

            expect(root.toSnapshot()).toMatchObject({
                password: 'initial-password-hash',
                avatarKey,
                inviteId: null,
                inviteExpiresAt: null,
                inviteRevocationVersion: null,
                permissions: getHoldablePermissions(PrincipalType.ADMIN),
            });
            expect(root.pullJobs()).toEqual([
                { aggregateId: root.id, deliveryId: inviteId, queueName: AdminJobQueue.AVATAR_FINALIZE },
            ]);
        });
    });

    describe('invitation and activation', () => {
        /**
         * Fresh pending administrator used to exercise invitation and activation behavior.
         */
        let pending: Admin;

        /**
         * Captures the live invitation as verified token claims.
         *
         * @returns The current invitation identity, deadline, and revocation version.
         */
        function readInvitation(): Parameters<Admin['assertActivationInvitationValid']>[0] {
            return {
                sub: pending.id,
                jti: pending.inviteId!,
                exp: pending.inviteExpiresAt!.getTime() / 1000,
                inviteRevocationVersion: pending.inviteRevocationVersion!,
            };
        }

        beforeEach(() => {
            pending = Admin.create(profile);
        });

        it('creates a passwordless account with a fixed three-day invitation and matching delivery', () => {
            expect(pending.toSnapshot()).toMatchObject({
                password: null,
                avatarKey: null,
                inviteExpiresAt: new Date('2026-09-27T10:00:00Z'),
                inviteRevocationVersion: 0,
                sessionVersion: 0,
                revocationVersion: 0,
            });
            expect(pending.inviteId).toEqual(expect.any(String));
            expect(pending.pullJobs()).toEqual([
                { aggregateId: pending.id, deliveryId: pending.inviteId, queueName: AdminJobQueue.INVITE },
            ]);
        });

        it('re-invites with a fresh identity and session floor, rejecting the previous invitation', () => {
            const prior = readInvitation();

            pending.pullJobs();
            vi.setSystemTime(new Date('2026-09-24T10:01:00Z'));

            pending.reInvite(actor);

            expect(pending.inviteId).not.toBe(prior.jti);
            expect(pending.inviteExpiresAt).toEqual(new Date('2026-09-27T10:01:00Z'));
            expect(pending.toSnapshot()).toMatchObject({
                inviteRevocationVersion: 1,
                sessionVersion: 1,
                revocationVersion: 1,
            });
            expect(pending.pullJobs()).toEqual([
                { aggregateId: pending.id, deliveryId: pending.inviteId, queueName: AdminJobQueue.INVITE },
            ]);
            expect(() => pending.assertActivationInvitationValid(prior)).toThrow(
                expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT }),
            );
        });

        it.each([
            { label: 'an active account', isBanned: false, audit: undefined },
            {
                label: 'a banned pending account',
                isBanned: true,
                audit: { action: AdminAuditAction.ADMIN_INVITATION_FAILED, reason: 'ACCOUNT_BANNED' },
            },
        ])('refuses to re-invite $label without effects', ({ isBanned, audit }) => {
            const target = isBanned
                    ? Admin.reconstitute({
                          ...pending.toSnapshot(),
                          isBanned,
                      })
                    : account,
                before = target.toSnapshot();

            expect(() => target.reInvite(actor)).toThrow(
                expect.objectContaining({ kind: ExceptionKind.RESOURCE_CONFLICT, audit }),
            );
            expect(target.toSnapshot()).toEqual(before);
            expect(target.pullJobs()).toEqual([]);
        });

        it('checks a live invitation without consuming it, then activates once and queues avatar finalization', () => {
            const invitation = readInvitation(),
                before = pending.toSnapshot();

            pending.pullJobs();
            pending.assertActivationInvitationValid(invitation);

            expect(pending.toSnapshot()).toEqual(before);
            expect(pending.pullJobs()).toEqual([]);

            const key = buildAdminPendingAvatarKey(pending.id, invitation.jti);
            pending.activate('initial-hash', invitation, key);

            const active = pending.toSnapshot();

            expect(active).toMatchObject({
                password: 'initial-hash',
                avatarKey: key,
                inviteId: null,
                inviteExpiresAt: null,
                inviteRevocationVersion: null,
                sessionVersion: 0,
                revocationVersion: 0,
            });
            expect(pending.pullJobs()).toEqual([
                { aggregateId: pending.id, deliveryId: invitation.jti, queueName: AdminJobQueue.AVATAR_FINALIZE },
            ]);
            expect(() => pending.activate('replacement-hash', invitation, key)).toThrow(
                expect.objectContaining({ kind: ExceptionKind.RESOURCE_CONFLICT }),
            );
            expect(pending.toSnapshot()).toEqual(active);
            expect(pending.pullJobs()).toEqual([]);
        });

        it.each([
            { label: 'an unrelated subject', claims: { sub: 'other-admin' }, kind: ExceptionKind.SYSTEM },
            { label: 'an unrelated invitation', claims: { jti: 'other-invite' }, kind: ExceptionKind.INVALID_INPUT },
            { label: 'an incorrect deadline', claims: { exp: 1 }, kind: ExceptionKind.INVALID_INPUT },
            {
                label: 'a stale revocation version',
                claims: { inviteRevocationVersion: 1 },
                kind: ExceptionKind.INVALID_INPUT,
            },
        ])('rejects $label before activation without effects', ({ claims, kind }) => {
            const valid = readInvitation(),
                invalid = {
                    ...valid,
                    ...claims,
                } as const,
                before = pending.toSnapshot();

            pending.pullJobs();

            expect(() => pending.assertActivationInvitationValid(invalid)).toThrow(expect.objectContaining({ kind }));
            expect(() =>
                pending.activate('initial-hash', invalid, buildAdminPendingAvatarKey(pending.id, valid.jti)),
            ).toThrow(expect.objectContaining({ kind }));
            expect(pending.toSnapshot()).toEqual(before);
            expect(pending.pullJobs()).toEqual([]);
        });

        it('rejects activation at the exact stored deadline', () => {
            const invitation = readInvitation(),
                before = pending.toSnapshot();

            pending.pullJobs();
            vi.setSystemTime(invitation.exp * 1000);

            expect(() =>
                pending.activate('initial-hash', invitation, buildAdminPendingAvatarKey(pending.id, invitation.jti)),
            ).toThrow(expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT }));
            expect(pending.toSnapshot()).toEqual(before);
            expect(pending.pullJobs()).toEqual([]);
        });

        it('rejects a stored invitation after full session revocation while leaving its record intact', () => {
            const invitation = readInvitation();

            pending.revokeSessions(SessionRevocationReason.LOGOUT_ALL);
            pending.pullJobs();

            const before = pending.toSnapshot();

            expect(() => pending.assertActivationInvitationValid(invitation)).toThrow(
                expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT }),
            );
            expect(pending.toSnapshot()).toEqual(before);
            expect(pending.pullJobs()).toEqual([]);
        });

        it('treats a pending account with an attached avatar as inconsistent state', () => {
            const invitation = readInvitation();
            pending = Admin.reconstitute({
                ...pending.toSnapshot(),
                avatarKey: buildAdminPendingAvatarKey(pending.id, invitation.jti),
            });

            const before = pending.toSnapshot();

            expect(() => pending.assertActivationInvitationValid(invitation)).toThrow(
                expect.objectContaining({ kind: ExceptionKind.SYSTEM }),
            );
            expect(pending.toSnapshot()).toEqual(before);
            expect(pending.pullJobs()).toEqual([]);
        });

        it('rejects a pending avatar that belongs to another invitation', () => {
            const before = pending.toSnapshot();

            pending.pullJobs();

            expect(() =>
                pending.activate('initial-hash', readInvitation(), buildAdminPendingAvatarKey(pending.id, 'other')),
            ).toThrow(expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT }));
            expect(pending.toSnapshot()).toEqual(before);
            expect(pending.pullJobs()).toEqual([]);
        });

        it('preserves the banned activation refusal metadata without consuming the invitation', () => {
            const invitation = readInvitation();

            pending = Admin.reconstitute({
                ...pending.toSnapshot(),
                isBanned: true,
            });

            const before = pending.toSnapshot();

            expect(() => pending.assertActivationInvitationValid(invitation)).toThrow(
                expect.objectContaining({
                    kind: ExceptionKind.ACCESS_DENIED,
                    audit: { action: AdminAuditAction.ADMIN_ACTIVATION_FAILED, reason: 'ACCOUNT_BANNED' },
                }),
            );
            expect(pending.toSnapshot()).toEqual(before);
            expect(pending.pullJobs()).toEqual([]);
        });
    });

    describe('profile and avatar', () => {
        const /**
             * Avatar identity kept stable from selection through delivery retries.
             */
            avatarId = 'b603fdc2-5c63-4912-b40e-f0bf3b96f156',
            /**
             * Reserved object used before promotion.
             */
            pendingKey = buildAdminPendingAvatarKey(profile.id, avatarId),
            /**
             * Permanent object for this specific avatar version.
             */
            permanentKey = buildAdminPermanentAvatarKey(profile.id, avatarId);

        it('changes only the name and treats an identical value as a no-op', () => {
            const before = account.toSnapshot();

            expect(account.update(account.name)).toBe(false);
            expect(account.toSnapshot()).toEqual(before);
            expect(account.update('Changed')).toBe(true);
            expect(account.toSnapshot()).toEqual({ ...before, name: 'Changed', updatedAt: new Date() });
            expect(account.pullJobs()).toEqual([]);
        });

        it.each([
            { label: 'pending', key: buildAdminPendingAvatarKey(profile.id, previousAvatarId) },
            { label: 'permanent', key: buildAdminPermanentAvatarKey(profile.id, previousAvatarId) },
        ])('captures the previous $label avatar identity when accepting a replacement', ({ key }) => {
            account = Admin.reconstitute({
                ...account.toSnapshot(),
                avatarKey: key,
            });
            const proof = {
                    fileKey: pendingKey,
                    jti: avatarId,
                    revocationVersion: account.revocationVersion,
                } as const,
                before = account.toSnapshot();

            account.assertAvatarChangeEligible();
            account.assertProfileUpdateAllowed();
            account.assertProfileUpdateAllowed(proof);

            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);

            expect(account.update(undefined, proof)).toBe(true);
            expect(account.toSnapshot()).toEqual({ ...before, avatarKey: pendingKey, updatedAt: new Date() });
            expect(account.pullJobs()).toEqual([
                {
                    deliveryId: avatarId,
                    aggregateId: account.id,
                    queueName: AdminJobQueue.AVATAR_REPLACE,
                    payload: { previousAvatarId },
                },
            ]);
        });

        it.each([
            { label: 'revocation', snapshot: {}, proof: { revocationVersion: 1 }, kind: ExceptionKind.INVALID_INPUT },
            { label: 'a different key', snapshot: {}, proof: { fileKey: 'other' }, kind: ExceptionKind.SYSTEM },
            {
                label: 'a pending replay',
                snapshot: { avatarKey: pendingKey },
                proof: {},
                kind: ExceptionKind.RESOURCE_CONFLICT,
            },
            {
                label: 'a finalized replay',
                snapshot: { avatarKey: permanentKey },
                proof: {},
                kind: ExceptionKind.RESOURCE_CONFLICT,
            },
            { label: 'a ban', snapshot: { isBanned: true }, proof: {}, kind: ExceptionKind.ACCESS_DENIED },
        ])('refuses a profile change after $label without partial mutation or jobs', ({ snapshot, proof, kind }) => {
            account = Admin.reconstitute({
                ...account.toSnapshot(),
                ...snapshot,
            });
            const proposed = {
                    fileKey: pendingKey,
                    jti: avatarId,
                    revocationVersion: 2,
                    ...proof,
                } as const,
                before = account.toSnapshot();

            expect(() => account.assertProfileUpdateAllowed(proposed)).toThrow(expect.objectContaining({ kind }));
            expect(() => account.update('Changed', proposed)).toThrow(expect.objectContaining({ kind }));
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it('includes the avatar-specific refusal metadata when a banned admin requests an upload', () => {
            const banned = Admin.reconstitute({
                    ...account.toSnapshot(),
                    isBanned: true,
                }),
                before = banned.toSnapshot();

            expect(() => banned.assertAvatarChangeEligible()).toThrow(
                expect.objectContaining({
                    kind: ExceptionKind.ACCESS_DENIED,
                    audit: { action: AdminAuditAction.ADMIN_AVATAR_CHANGE_FAILED, reason: 'ACCOUNT_BANNED' },
                }),
            );
            expect(banned.toSnapshot()).toEqual(before);
            expect(banned.pullJobs()).toEqual([]);
        });

        it.each([
            { selectedKey: null, state: AvatarDeliveryState.MISSING, obsoleteKeys: [pendingKey, permanentKey] },
            { selectedKey: pendingKey, state: AvatarDeliveryState.PENDING, obsoleteKeys: [] },
            { selectedKey: permanentKey, state: AvatarDeliveryState.FINALIZED, obsoleteKeys: [pendingKey] },
            {
                selectedKey: buildAdminPendingAvatarKey(profile.id, previousAvatarId),
                state: AvatarDeliveryState.SUPERSEDED,
                obsoleteKeys: [pendingKey, permanentKey],
            },
            {
                selectedKey: buildAdminPermanentAvatarKey(profile.id, previousAvatarId),
                state: AvatarDeliveryState.SUPERSEDED,
                obsoleteKeys: [pendingKey, permanentKey],
            },
        ])('reports $state and protects selected objects without mutation', ({ selectedKey, state, obsoleteKeys }) => {
            account = Admin.reconstitute({
                ...account.toSnapshot(),
                avatarKey: selectedKey,
            });
            const before = account.toSnapshot();

            expect(account.getAvatarDeliveryState(avatarId)).toBe(state);
            expect(account.getObsoleteAvatarKeys(avatarId)).toEqual(obsoleteKeys);
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it('finalizes a pending selection once without changing the delivery identity', () => {
            account = Admin.reconstitute({
                ...account.toSnapshot(),
                avatarKey: pendingKey,
            });

            const before = account.toSnapshot();

            expect(account.finalizeAvatar(pendingKey, permanentKey, avatarId)).toBe(true);
            expect(account.toSnapshot()).toEqual({ ...before, avatarKey: permanentKey, updatedAt: new Date() });
            vi.setSystemTime(new Date('2026-09-24T11:00:00Z'));

            expect(account.finalizeAvatar(pendingKey, permanentKey, avatarId)).toBe(false);
            expect(account.updatedAt).toEqual(new Date('2026-09-24T10:00:00.987Z'));
            expect(account.pullJobs()).toEqual([]);
        });

        it.each([
            { source: 'wrong', destination: permanentKey },
            { source: pendingKey, destination: 'wrong' },
        ])('rejects a finalization key outside the expected identity', ({ source, destination }) => {
            account = Admin.reconstitute({
                ...account.toSnapshot(),
                avatarKey: pendingKey,
            });
            const before = account.toSnapshot();

            expect(() => account.finalizeAvatar(source, destination, avatarId)).toThrow(
                expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT }),
            );
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it('refuses to overwrite a different selected avatar during finalization', () => {
            const before = account.toSnapshot();

            expect(() => account.finalizeAvatar(pendingKey, permanentKey, avatarId)).toThrow(
                expect.objectContaining({ kind: ExceptionKind.RESOURCE_CONFLICT }),
            );
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });
    });

    describe('email change', () => {
        const /**
             * Pending address changed only after its current proof is consumed.
             */
            newEmail = 'new@example.test',
            /**
             * Correlation identity for the immutable previous-address notification.
             */
            notificationId = '01960000-0000-7000-8000-000000000002';

        /**
         * Reads confirmation claims issued for the current email change.
         *
         * @returns The current request identity, deadline, and revocation version.
         */
        function readConfirmation(): Parameters<Admin['confirmEmailChange']>[0] {
            return {
                sub: account.id,
                jti: account.pendingEmailRequestId!,
                exp: account.pendingEmailExpiresAt!.getTime() / 1000,
                emailRevocationVersion: account.pendingEmailRevocationVersion!,
            };
        }

        it('creates a fixed thirty-minute request without changing email, password, or session floors', () => {
            const before = account.toSnapshot();

            account.requestEmailChange(newEmail, true, false);

            expect(account.pendingEmailRequestId).toEqual(expect.any(String));
            expect(account.toSnapshot()).toEqual({
                ...before,
                pendingEmailRequestId: account.pendingEmailRequestId,
                pendingEmail: newEmail,
                pendingEmailExpiresAt: new Date('2026-09-24T10:30:00Z'),
                pendingEmailRevocationVersion: before.revocationVersion,
                updatedAt: new Date(),
            });
            expect(account.pullJobs()).toEqual([
                {
                    aggregateId: account.id,
                    deliveryId: account.pendingEmailRequestId,
                    queueName: AdminJobQueue.EMAIL_CONFIRMATION,
                    payload: { recipientName: profile.name },
                },
            ]);
        });

        it('replaces a request for the same new address and makes the previous proof unusable', () => {
            account.requestEmailChange(newEmail, true, false);

            const prior = readConfirmation();

            account.pullJobs();
            vi.setSystemTime(new Date('2026-09-24T10:01:00Z'));

            account.requestEmailChange(newEmail, true, false);

            expect(account.pendingEmailRequestId).not.toBe(prior.jti);
            expect(account.pendingEmailExpiresAt).toEqual(new Date('2026-09-24T10:31:00Z'));
            expect(account.pullJobs()).toEqual([
                {
                    aggregateId: account.id,
                    deliveryId: account.pendingEmailRequestId,
                    queueName: AdminJobQueue.EMAIL_CONFIRMATION,
                    payload: { recipientName: profile.name },
                },
            ]);
            const before = account.toSnapshot();
            expect(() => account.confirmEmailChange(prior, notificationId)).toThrow(
                expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT }),
            );
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it.each([
            {
                label: 'the same address',
                address: profile.email,
                matches: true,
                inUse: true,
                error: { kind: ExceptionKind.INVALID_INPUT },
            },
            {
                label: 'an address in use',
                address: newEmail,
                matches: true,
                inUse: true,
                error: { kind: ExceptionKind.RESOURCE_CONFLICT },
            },
            {
                label: 'a password mismatch',
                address: newEmail,
                matches: false,
                inUse: false,
                error: {
                    kind: ExceptionKind.INVALID_INPUT,
                    audit: {
                        action: DomainFailureAuditAction.EMAIL_CHANGE_REQUEST_FAILED,
                        reason: 'CURRENT_PASSWORD_MISMATCH',
                    },
                },
            },
        ])('rejects $label without replacing the current pending request', ({ address, matches, inUse, error }) => {
            account.requestEmailChange('pending@example.test', true, false);
            account.pullJobs();
            const before = account.toSnapshot();

            expect(() => account.requestEmailChange(address, matches, inUse)).toThrow(expect.objectContaining(error));
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it('consumes proof once, revokes through the latest access version, and queues the old-address notice', () => {
            account.requestEmailChange(newEmail, true, false);

            const proof = readConfirmation();

            account.changePermissions([Permission.ADMIN_ACCOUNT_READ], actor);
            account.pullJobs();

            account.confirmEmailChange(proof, notificationId);

            const after = account.toSnapshot();

            expect(after).toMatchObject({
                email: newEmail,
                password: 'existing-hash',
                pendingEmailRequestId: null,
                pendingEmail: null,
                pendingEmailExpiresAt: null,
                pendingEmailRevocationVersion: null,
                sessionVersion: 6,
                revocationVersion: 6,
            });

            const jobs = account.pullJobs();

            expect(jobs).toHaveLength(2);
            expect(jobs).toContainEqual(
                expect.objectContaining({ aggregateId: account.id, queueName: AdminJobQueue.SESSION_RECONCILE }),
            );
            expect(jobs).toContainEqual({
                aggregateId: account.id,
                deliveryId: notificationId,
                queueName: AdminJobQueue.EMAIL_CHANGE_NOTIFICATION,
            });

            expect(() => account.confirmEmailChange(proof, notificationId)).toThrow(
                expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT }),
            );
            expect(account.toSnapshot()).toEqual(after);
            expect(account.pullJobs()).toEqual([]);
        });

        it.each([
            { label: 'a misrouted subject', claims: { sub: actor.id }, kind: ExceptionKind.SYSTEM },
            { label: 'a different request identity', claims: { jti: 'different' }, kind: ExceptionKind.INVALID_INPUT },
            { label: 'a different expiry', claims: { exp: 1 }, kind: ExceptionKind.INVALID_INPUT },
            {
                label: 'a different revocation version',
                claims: { emailRevocationVersion: 1 },
                kind: ExceptionKind.INVALID_INPUT,
            },
        ])('rejects $label without consuming the request', ({ claims, kind }) => {
            account.requestEmailChange(newEmail, true, false);

            const before = account.toSnapshot();

            account.pullJobs();

            expect(() =>
                account.confirmEmailChange(
                    {
                        ...readConfirmation(),
                        ...claims,
                    },
                    notificationId,
                ),
            ).toThrow(expect.objectContaining({ kind }));
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it('rejects confirmation at the exact stored deadline without consuming the request', () => {
            account.requestEmailChange(newEmail, true, false);
            const proof = readConfirmation(),
                before = account.toSnapshot();

            account.pullJobs();
            vi.setSystemTime(proof.exp * 1000);

            expect(() => account.confirmEmailChange(proof, notificationId)).toThrow(
                expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT }),
            );
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it.each([
            {
                label: 'a password change',
                change: (target: Admin) => target.changePassword('replacement-hash', true, false),
                error: { kind: ExceptionKind.INVALID_INPUT },
            },
            {
                label: 'a ban',
                change: (target: Admin) => target.ban(actor),
                error: {
                    kind: ExceptionKind.ACCESS_DENIED,
                    audit: {
                        action: DomainFailureAuditAction.EMAIL_CHANGE_CONFIRMATION_FAILED,
                        reason: 'ACCOUNT_BANNED',
                    },
                },
            },
            {
                label: 'a full session revocation',
                change: (target: Admin) => target.revokeSessions(SessionRevocationReason.LOGOUT_ALL),
                error: { kind: ExceptionKind.INVALID_INPUT },
            },
            {
                label: 'a deletion',
                change: (target: Admin) => target.markAsDeleted(actor),
                error: { kind: ExceptionKind.SYSTEM },
            },
        ])('rejects the previous proof after $label with no further effects', ({ change, error }) => {
            account.requestEmailChange(newEmail, true, false);
            const proof = readConfirmation();

            change(account);
            account.pullJobs();

            const before = account.toSnapshot();

            expect(() => account.confirmEmailChange(proof, notificationId)).toThrow(expect.objectContaining(error));
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it('records the email-request refusal metadata for a banned account', () => {
            account = Admin.reconstitute({
                ...account.toSnapshot(),
                isBanned: true,
            });
            const before = account.toSnapshot();

            expect(() => account.requestEmailChange(newEmail, true, false)).toThrow(
                expect.objectContaining({
                    kind: ExceptionKind.ACCESS_DENIED,
                    audit: {
                        action: DomainFailureAuditAction.EMAIL_CHANGE_REQUEST_FAILED,
                        reason: 'ACCOUNT_BANNED',
                    },
                }),
            );
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });
    });

    describe('password and session state', () => {
        it('replaces the password and queues reconciliation with both token floors advanced', () => {
            const before = account.toSnapshot();

            account.changePassword('replacement-hash', true, false);

            expect(account.toSnapshot()).toEqual({
                ...before,
                password: 'replacement-hash',
                sessionVersion: 5,
                revocationVersion: 5,
                updatedAt: new Date(),
            });
            expect(account.pullJobs()).toEqual([
                expect.objectContaining({ aggregateId: account.id, queueName: AdminJobQueue.SESSION_RECONCILE }),
            ]);
        });

        it.each([
            {
                label: 'a password mismatch',
                matches: false,
                unchanged: false,
                isBanned: false,
                error: {
                    kind: ExceptionKind.INVALID_INPUT,
                    audit: {
                        action: DomainFailureAuditAction.PASSWORD_CHANGE_FAILED,
                        reason: 'CURRENT_PASSWORD_MISMATCH',
                    },
                },
            },
            {
                label: 'the same password',
                matches: true,
                unchanged: true,
                isBanned: false,
                error: { kind: ExceptionKind.INVALID_INPUT },
            },
            {
                label: 'a ban',
                matches: true,
                unchanged: false,
                isBanned: true,
                error: {
                    kind: ExceptionKind.ACCESS_DENIED,
                    audit: { action: DomainFailureAuditAction.PASSWORD_CHANGE_FAILED, reason: 'ACCOUNT_BANNED' },
                },
            },
        ])(
            'rejects password change after $label without changing credentials or sessions',
            ({ matches, unchanged, isBanned, error }) => {
                account = Admin.reconstitute({
                    ...account.toSnapshot(),
                    isBanned,
                });
                const before = account.toSnapshot();

                expect(() => account.changePassword('replacement-hash', matches, unchanged)).toThrow(
                    expect.objectContaining(error),
                );
                expect(account.toSnapshot()).toEqual(before);
                expect(account.pullJobs()).toEqual([]);
            },
        );

        it('revokes all sessions for logout and queues reconciliation alone', () => {
            account.revokeSessions(SessionRevocationReason.LOGOUT_ALL);

            expect(account.toSnapshot()).toMatchObject({ sessionVersion: 5, revocationVersion: 5, isBanned: false });
            expect(account.pullJobs()).toEqual([
                expect.objectContaining({ aggregateId: account.id, queueName: AdminJobQueue.SESSION_RECONCILE }),
            ]);
        });

        it('captures recipient facts and a distinct delivery identity on each refresh reuse revocation', () => {
            account.revokeSessions(SessionRevocationReason.REFRESH_REUSE);

            const first = account.pullJobs();

            account.update('Later name');
            account.revokeSessions(SessionRevocationReason.REFRESH_REUSE);

            const second = account.pullJobs();

            expect(account.toSnapshot()).toMatchObject({ sessionVersion: 6, revocationVersion: 6, isBanned: false });
            expect(first).toHaveLength(2);
            expect(second).toHaveLength(2);
            expect(first).toContainEqual(
                expect.objectContaining({ aggregateId: account.id, queueName: AdminJobQueue.SESSION_RECONCILE }),
            );
            expect(second).toContainEqual(
                expect.objectContaining({ aggregateId: account.id, queueName: AdminJobQueue.SESSION_RECONCILE }),
            );

            const firstNotice = first.find((job) => job.queueName === String(AdminJobQueue.REFRESH_REUSE_NOTICE)),
                secondNotice = second.find((job) => job.queueName === String(AdminJobQueue.REFRESH_REUSE_NOTICE));

            expect(firstNotice).toMatchObject({
                aggregateId: account.id,
                payload: { recipientEmail: profile.email, recipientName: profile.name },
            });
            expect(secondNotice).toMatchObject({
                aggregateId: account.id,
                payload: { recipientEmail: profile.email, recipientName: 'Later name' },
            });
            expect(secondNotice?.deliveryId).not.toBe(firstNotice?.deliveryId);
        });
    });

    describe('administration', () => {
        /**
         * Root principal distinct from the target.
         */
        const root: Principal = { id: 'root-admin', type: PrincipalType.ADMIN, permissions: [Permission.ADMIN_ROOT] };

        it.each([
            { label: 'self-administration', acting: { ...actor, id: profile.id }, held: [], reason: 'SELF_TARGET' },
            { label: 'a root target', acting: actor, held: [Permission.ADMIN_ROOT], reason: 'ROOT_TARGET' },
            {
                label: 'a permission manager targeted by a non-root admin',
                acting: actor,
                held: [Permission.ADMIN_PERMISSION_MANAGE],
                reason: 'MANAGER_REQUIRES_ROOT',
            },
        ])('rejects $label with the hierarchy refusal and no effects', ({ acting, held, reason }) => {
            account = Admin.reconstitute({
                ...account.toSnapshot(),
                permissions: held,
            });
            const before = account.toSnapshot();

            expect(() => account.ban(acting)).toThrow(
                expect.objectContaining({
                    kind: ExceptionKind.ACCESS_DENIED,
                    audit: { action: AdminAuditAction.ADMIN_ADMINISTRATION_DENIED, reason },
                }),
            );
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it('treats a non-admin actor reaching administration as a programming error', () => {
            const before = account.toSnapshot();

            expect(() => account.ban({ ...actor, type: PrincipalType.USER })).toThrow(
                expect.objectContaining({ kind: ExceptionKind.SYSTEM }),
            );
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it.each([
            { acting: root, permission: Permission.ADMIN_ROOT, reason: 'ROOT_PERMISSION_GRANT_FORBIDDEN' },
            {
                acting: actor,
                permission: Permission.ADMIN_PERMISSION_MANAGE,
                reason: 'MANAGER_APPOINTMENT_REQUIRES_ROOT',
            },
        ])('refuses to grant $permission through an unauthorized mutation', ({ acting, permission, reason }) => {
            const before = account.toSnapshot();

            expect(() => account.changePermissions([permission], acting)).toThrow(
                expect.objectContaining({
                    kind: ExceptionKind.ACCESS_DENIED,
                    audit: { action: AdminAuditAction.ADMIN_ADMINISTRATION_DENIED, reason },
                }),
            );
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it('lets root appoint and dismiss a permission manager while retiring only access tokens', () => {
            expect(account.changePermissions([Permission.ADMIN_PERMISSION_MANAGE], root)).toEqual({
                granted: [Permission.ADMIN_PERMISSION_MANAGE],
                revoked: [],
            });
            expect(account.permissions).toEqual([Permission.ADMIN_PERMISSION_MANAGE]);
            expect(account.changePermissions([], root)).toEqual({
                granted: [],
                revoked: [Permission.ADMIN_PERMISSION_MANAGE],
            });
            expect(account.toSnapshot()).toMatchObject({ permissions: [], sessionVersion: 6, revocationVersion: 2 });
            expect(account.pullJobs()).toEqual([
                expect.objectContaining({ aggregateId: account.id, queueName: AdminJobQueue.SESSION_RECONCILE }),
                expect.objectContaining({ aggregateId: account.id, queueName: AdminJobQueue.SESSION_RECONCILE }),
            ]);
        });

        it('treats an unchanged permission set as a no-op regardless of order or duplication', () => {
            account = Admin.reconstitute({
                ...account.toSnapshot(),
                permissions: [Permission.ADMIN_ACCOUNT_READ, Permission.ADMIN_ACCOUNT_BAN],
            });

            const before = account.toSnapshot();

            expect(
                account.changePermissions(
                    [Permission.ADMIN_ACCOUNT_BAN, Permission.ADMIN_ACCOUNT_READ, Permission.ADMIN_ACCOUNT_BAN],
                    actor,
                ),
            ).toBeNull();
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it('revokes sessions once on ban and keeps both floors in place when unbanned', () => {
            expect(account.ban(actor)).toBe(true);
            expect(account.toSnapshot()).toMatchObject({ isBanned: true, sessionVersion: 5, revocationVersion: 5 });
            expect(account.pullJobs()).toEqual([
                expect.objectContaining({ aggregateId: account.id, queueName: AdminJobQueue.SESSION_RECONCILE }),
            ]);
            const banned = account.toSnapshot();

            vi.setSystemTime(new Date('2026-09-24T10:01:00Z'));

            expect(account.ban(actor)).toBe(false);
            expect(account.toSnapshot()).toEqual(banned);
            expect(account.unban(actor)).toBe(true);
            expect(account.toSnapshot()).toEqual({ ...banned, isBanned: false, updatedAt: new Date() });
            expect(account.unban(actor)).toBe(false);
            expect(account.pullJobs()).toEqual([]);
        });

        it('soft-deletes once, preserving avatar and ban state while revoking sessions', () => {
            account = Admin.reconstitute({
                ...account.toSnapshot(),
                isBanned: true,
            });
            const before = account.toSnapshot();

            account.markAsDeleted(actor);

            const deleted = account.toSnapshot();

            expect(deleted).toEqual({
                ...before,
                deletedAt: new Date(),
                updatedAt: new Date(),
                sessionVersion: 5,
                revocationVersion: 5,
            });
            expect(account.pullJobs()).toEqual([
                expect.objectContaining({ aggregateId: account.id, queueName: AdminJobQueue.SESSION_RECONCILE }),
            ]);
            vi.setSystemTime(new Date('2026-09-24T10:01:00Z'));

            account.markAsDeleted(actor);

            expect(() => account.markAsDeleted({ ...actor, id: account.id })).toThrow(
                expect.objectContaining({ kind: ExceptionKind.ACCESS_DENIED }),
            );
            expect(account.toSnapshot()).toEqual(deleted);
            expect(account.pullJobs()).toEqual([]);
        });

        it('allows an authorized actor to delete a pending account', () => {
            const pending = Admin.create(profile);
            pending.pullJobs();

            pending.markAsDeleted(actor);

            expect(pending.toSnapshot()).toMatchObject({
                password: null,
                avatarKey: null,
                deletedAt: new Date(),
                sessionVersion: 1,
                revocationVersion: 1,
            });
            expect(pending.pullJobs()).toEqual([
                expect.objectContaining({ aggregateId: pending.id, queueName: AdminJobQueue.SESSION_RECONCILE }),
            ]);
        });
    });

    describe('state guards', () => {
        it.each([
            { label: 'a pending account', snapshot: { password: null, avatarKey: null } },
            { label: 'an account without an avatar', snapshot: { avatarKey: null } },
            { label: 'a deleted account', snapshot: { deletedAt: new Date('2026-09-01T00:00:00Z') } },
        ])('rejects self-service on $label without effects', ({ snapshot }) => {
            account = Admin.reconstitute({
                ...account.toSnapshot(),
                ...snapshot,
            });

            const before = account.toSnapshot(),
                error = expect.objectContaining({ kind: ExceptionKind.SYSTEM }) as unknown;

            expect(() => account.assertAvatarChangeEligible()).toThrow(error);
            expect(() => account.update('Changed')).toThrow(error);
            expect(() => account.changePassword('replacement-hash', true, false)).toThrow(error);
            expect(() => account.requestEmailChange('new@example.test', true, false)).toThrow(error);
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });
    });
});
