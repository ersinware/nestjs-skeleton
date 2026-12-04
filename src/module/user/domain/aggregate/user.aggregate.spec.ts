/**
 * @file user.aggregate.spec.ts
 * @description Verifies user state transitions, proof checks, and durable job decisions.
 */

import { User } from 'src/module/user/domain/aggregate/user.aggregate';
import { UserJobQueue } from 'src/module/user/domain/job/user-job-queue.enum';
import { buildUserPendingAvatarKey, buildUserPermanentAvatarKey } from 'src/module/user/domain/user-avatar-key.util';
import { UserAuditAction } from 'src/module/user/shared/user-audit';
import { DomainFailureAuditAction } from 'src/shared/domain/audit';
import { AvatarDeliveryState } from 'src/shared/domain/avatar';
import { Permission, PrincipalType, SessionRevocationReason, type Principal } from 'src/shared/domain/principal';
import { ExceptionKind } from 'src/shared/exception';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('User', () => {
    const /**
         * Account data shared by pending and active fixtures.
         */
        registration = {
            id: '01960000-0000-7000-8000-000000000011',
            name: 'Example User',
            email: 'old@example.test',
            password: 'existing-hash',
        } as const,
        /**
         * Actor permitted to reach the aggregate's administrative operations.
         */
        actor: Principal = { id: 'acting-admin', type: PrincipalType.ADMIN, permissions: [] },
        /**
         * Avatar identity selected before the replacement scenarios.
         */
        previousAvatarId = 'c116ffde-c006-4b3f-902c-e658d6ad4142';

    /**
     * Fresh active account with different access and revocation floors.
     */
    let account: User;

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-09-24T10:00:00.987Z'));

        account = User.reconstitute({
            ...registration,
            version: 4,
            deletedAt: null,
            permissions: [],
            sessionVersion: 4,
            revocationVersion: 2,
            avatarKey: buildUserPermanentAvatarKey(registration.id, previousAvatarId),
            activationId: null,
            activationExpiresAt: null,
            activationRevocationVersion: null,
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

    describe('registration and activation', () => {
        /**
         * Initial avatar reserved under the account identity.
         */
        const avatarKey = buildUserPendingAvatarKey(registration.id, registration.id);

        /**
         * Newly registered account awaiting activation.
         */
        let pending: User;

        /**
         * Reads verified activation claims corresponding to the current request.
         *
         * @returns Claims tied to the stored identity, deadline, and revocation version.
         */
        function readActivation(): Parameters<User['activate']>[0] {
            return {
                sub: pending.id,
                jti: pending.activationId!,
                exp: pending.activationExpiresAt!.getTime() / 1000,
                activationRevocationVersion: pending.activationRevocationVersion!,
            };
        }

        beforeEach(() => {
            pending = User.create({ ...registration, avatarKey });
        });

        it('creates a pending user with a three-day deadline and queues activation and initial avatar finalization', () => {
            expect(pending.activationId).toEqual(expect.any(String));
            expect(pending.activationId).not.toBe(pending.id);
            expect(pending.toSnapshot()).toEqual({
                ...registration,
                avatarKey,
                version: 0,
                deletedAt: null,
                permissions: [],
                sessionVersion: 0,
                revocationVersion: 0,
                activationId: pending.activationId,
                activationExpiresAt: new Date('2026-09-27T10:00:00Z'),
                activationRevocationVersion: 0,
                pendingEmailRequestId: null,
                pendingEmail: null,
                pendingEmailExpiresAt: null,
                pendingEmailRevocationVersion: null,
                isBanned: false,
                createdAt: new Date(),
                updatedAt: new Date(),
            });

            const jobs = pending.pullJobs();

            expect(jobs).toHaveLength(2);
            expect(jobs).toEqual(
                expect.arrayContaining([
                    { aggregateId: pending.id, deliveryId: pending.activationId, queueName: UserJobQueue.ACTIVATION },
                    { aggregateId: pending.id, deliveryId: pending.id, queueName: UserJobQueue.AVATAR_FINALIZE },
                ]),
            );
        });

        it.each([
            { label: 'another avatar version', key: buildUserPendingAvatarKey(registration.id, previousAvatarId) },
            { label: 'another account', key: buildUserPendingAvatarKey('other-user', registration.id) },
            { label: 'a permanent object', key: buildUserPermanentAvatarKey(registration.id, registration.id) },
        ])('rejects registration with $label', ({ key }) => {
            expect(() =>
                User.create({
                    ...registration,
                    avatarKey: key,
                }),
            ).toThrow(expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT }));
        });

        it.each([
            { label: 'live', resendAt: '2026-09-24T10:01:00Z', expiresAt: '2026-09-27T10:01:00Z' },
            { label: 'expired', resendAt: '2026-09-27T10:00:00Z', expiresAt: '2026-09-30T10:00:00Z' },
        ])('replaces $label proof with a fresh delivery and deadline', ({ resendAt, expiresAt }) => {
            const prior = readActivation();

            pending.pullJobs();
            vi.setSystemTime(new Date(resendAt));

            expect(pending.resendActivation()).toBe(true);
            expect(pending.activationId).not.toBe(prior.jti);
            expect(pending.activationExpiresAt).toEqual(new Date(expiresAt));
            expect(pending.updatedAt).toEqual(new Date());
            expect(pending.pullJobs()).toEqual([
                { aggregateId: pending.id, deliveryId: pending.activationId, queueName: UserJobQueue.ACTIVATION },
            ]);

            const before = pending.toSnapshot();

            expect(() => pending.activate(prior, true)).toThrow(
                expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT }),
            );
            expect(pending.toSnapshot()).toEqual(before);
            expect(pending.pullJobs()).toEqual([]);
        });

        it('treats an activation resend for an active account as a no-op', () => {
            const before = account.toSnapshot();

            expect(account.resendActivation()).toBe(false);
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it.each([{ activationExpiresAt: null }, { activationRevocationVersion: null }])(
            'refuses to resend activation when pending metadata is incomplete (%j)',
            (snapshot) => {
                pending = User.reconstitute({
                    ...pending.toSnapshot(),
                    ...snapshot,
                });

                const before = pending.toSnapshot();

                expect(() => pending.resendActivation()).toThrow(
                    expect.objectContaining({ kind: ExceptionKind.SYSTEM }),
                );
                expect(pending.toSnapshot()).toEqual(before);
                expect(pending.pullJobs()).toEqual([]);
            },
        );

        it('consumes a valid proof once without changing the stored hash, avatar, or session floors', () => {
            const proof = readActivation(),
                before = pending.toSnapshot();

            pending.pullJobs();
            vi.setSystemTime(new Date('2026-09-24T10:01:00Z'));

            pending.activate(proof, true);

            const activated = pending.toSnapshot();

            expect(activated).toEqual({
                ...before,
                activationId: null,
                activationExpiresAt: null,
                activationRevocationVersion: null,
                updatedAt: new Date(),
            });
            expect(pending.pullJobs()).toEqual([]);
            expect(() => pending.activate(proof, true)).toThrow(
                expect.objectContaining({ kind: ExceptionKind.RESOURCE_CONFLICT }),
            );
            expect(pending.toSnapshot()).toEqual(activated);
            expect(pending.pullJobs()).toEqual([]);
        });

        it.each([
            { label: 'a different subject', claims: { sub: 'other-user' }, kind: ExceptionKind.SYSTEM },
            {
                label: 'a different request identity',
                claims: { jti: 'other-activation' },
                kind: ExceptionKind.INVALID_INPUT,
            },
            { label: 'a different deadline', claims: { exp: 1 }, kind: ExceptionKind.INVALID_INPUT },
            {
                label: 'a different revocation version',
                claims: { activationRevocationVersion: 1 },
                kind: ExceptionKind.INVALID_INPUT,
            },
        ])('rejects $label without consuming proof', ({ claims, kind }) => {
            const before = pending.toSnapshot();

            pending.pullJobs();

            expect(() =>
                pending.activate(
                    {
                        ...readActivation(),
                        ...claims,
                    },
                    true,
                ),
            ).toThrow(expect.objectContaining({ kind }));
            expect(pending.toSnapshot()).toEqual(before);
            expect(pending.pullJobs()).toEqual([]);
        });

        it('requires the current password and preserves the refusal audit facts', () => {
            const before = pending.toSnapshot();

            pending.pullJobs();

            expect(() => pending.activate(readActivation(), false)).toThrow(
                expect.objectContaining({
                    kind: ExceptionKind.INVALID_INPUT,
                    audit: {
                        action: UserAuditAction.USER_ACTIVATION_FAILED,
                        reason: 'CURRENT_PASSWORD_MISMATCH',
                    },
                }),
            );

            expect(pending.toSnapshot()).toEqual(before);
            expect(pending.pullJobs()).toEqual([]);
        });

        it('rejects activation at the exact stored deadline without consuming the proof', () => {
            const proof = readActivation(),
                before = pending.toSnapshot();

            pending.pullJobs();
            vi.setSystemTime(proof.exp * 1000);

            expect(() => pending.activate(proof, true)).toThrow(
                expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT }),
            );
            expect(pending.toSnapshot()).toEqual(before);
            expect(pending.pullJobs()).toEqual([]);
        });

        it('invalidates outstanding proof on revocation and binds the next proof to the new floor', () => {
            const proof = readActivation();

            pending.revokeSessions(SessionRevocationReason.LOGOUT_ALL);
            pending.pullJobs();

            const before = pending.toSnapshot();

            expect(() => pending.activate(proof, true)).toThrow(
                expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT }),
            );
            expect(pending.toSnapshot()).toEqual(before);
            expect(pending.pullJobs()).toEqual([]);

            expect(pending.resendActivation()).toBe(true);
            expect(pending.activationId).not.toBe(proof.jti);
            expect(pending.activationRevocationVersion).toBe(1);
            expect(pending.pullJobs()).toEqual([
                { aggregateId: pending.id, deliveryId: pending.activationId, queueName: UserJobQueue.ACTIVATION },
            ]);
        });

        it('refuses activation and resend for a banned user with operation-specific audit facts', () => {
            const proof = readActivation();

            pending = User.reconstitute({
                ...pending.toSnapshot(),
                isBanned: true,
            });

            const before = pending.toSnapshot();

            expect(() => pending.activate(proof, true)).toThrow(
                expect.objectContaining({
                    kind: ExceptionKind.ACCESS_DENIED,
                    audit: { action: UserAuditAction.USER_ACTIVATION_FAILED, reason: 'ACCOUNT_BANNED' },
                }),
            );
            expect(() => pending.resendActivation()).toThrow(
                expect.objectContaining({
                    kind: ExceptionKind.ACCESS_DENIED,
                    audit: { action: UserAuditAction.USER_ACTIVATION_RESEND_FAILED, reason: 'ACCOUNT_BANNED' },
                }),
            );

            expect(pending.toSnapshot()).toEqual(before);
            expect(pending.pullJobs()).toEqual([]);
        });
    });

    describe('profile and avatar', () => {
        const /**
             * Replacement identity retained through delivery and cleanup.
             */
            avatarId = 'b603fdc2-5c63-4912-b40e-f0bf3b96f156',
            /**
             * Reserved object selected before finalization.
             */
            pendingKey = buildUserPendingAvatarKey(registration.id, avatarId),
            /**
             * Permanent object selected after finalization.
             */
            permanentKey = buildUserPermanentAvatarKey(registration.id, avatarId);

        it('updates only the supplied name and queues eviction only on a real change', () => {
            const before = account.toSnapshot();

            expect(account.update()).toBe(false);
            expect(account.update(account.name)).toBe(false);
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
            expect(account.update('Changed')).toBe(true);
            expect(account.toSnapshot()).toEqual({ ...before, name: 'Changed', updatedAt: new Date() });
            expect(account.pullJobs()).toEqual([
                expect.objectContaining({ aggregateId: account.id, queueName: UserJobQueue.CACHE_INVALIDATE }),
            ]);
        });

        it.each([
            {
                label: 'the initial pending registration avatar',
                key: buildUserPendingAvatarKey(registration.id, registration.id),
                previousId: registration.id,
            },
            {
                label: 'a pending replacement',
                key: buildUserPendingAvatarKey(registration.id, previousAvatarId),
                previousId: previousAvatarId,
            },
            {
                label: 'a permanent avatar',
                key: buildUserPermanentAvatarKey(registration.id, previousAvatarId),
                previousId: previousAvatarId,
                name: 'Changed',
            },
        ])('retains the previous delivery identity when replacing $label', ({ key, previousId, name }) => {
            account = User.reconstitute({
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
            expect(account.update(name, proof)).toBe(true);
            expect(account.toSnapshot()).toEqual({
                ...before,
                name: name ?? before.name,
                avatarKey: pendingKey,
                updatedAt: new Date(),
            });

            const jobs = account.pullJobs();

            expect(jobs).toHaveLength(2);
            expect(jobs).toContainEqual({
                aggregateId: account.id,
                deliveryId: avatarId,
                queueName: UserJobQueue.AVATAR_REPLACE,
                payload: { previousAvatarId: previousId },
            });
            expect(jobs).toContainEqual(
                expect.objectContaining({ aggregateId: account.id, queueName: UserJobQueue.CACHE_INVALIDATE }),
            );
        });

        it.each([
            {
                label: 'revocation',
                snapshot: {},
                proof: { revocationVersion: 1 },
                expected: { kind: ExceptionKind.INVALID_INPUT },
            },
            {
                label: 'a key outside the account and upload identity',
                snapshot: {},
                proof: { fileKey: 'other' },
                expected: { kind: ExceptionKind.SYSTEM },
            },
            {
                label: 'a pending replay',
                snapshot: { avatarKey: pendingKey },
                proof: {},
                expected: { kind: ExceptionKind.RESOURCE_CONFLICT },
            },
            {
                label: 'a finalized replay',
                snapshot: { avatarKey: permanentKey },
                proof: {},
                expected: { kind: ExceptionKind.RESOURCE_CONFLICT },
            },
            {
                label: 'a ban',
                snapshot: { isBanned: true },
                proof: {},
                expected: {
                    kind: ExceptionKind.ACCESS_DENIED,
                    audit: { action: UserAuditAction.USER_UPDATE_FAILED, reason: 'ACCOUNT_BANNED' },
                },
            },
        ])(
            'refuses a profile change after $label without partial mutation or jobs',
            ({ snapshot, proof, expected }) => {
                account = User.reconstitute({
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

                expect(() => account.assertProfileUpdateAllowed(proposed)).toThrow(expect.objectContaining(expected));
                expect(() => account.update('Changed', proposed)).toThrow(expect.objectContaining(expected));

                expect(account.toSnapshot()).toEqual(before);
                expect(account.pullJobs()).toEqual([]);
            },
        );

        it('records the avatar upload refusal facts for a banned user', () => {
            account = User.reconstitute({
                ...account.toSnapshot(),
                isBanned: true,
            });

            const before = account.toSnapshot();

            expect(() => account.assertAvatarChangeEligible()).toThrow(
                expect.objectContaining({
                    kind: ExceptionKind.ACCESS_DENIED,
                    audit: { action: UserAuditAction.USER_AVATAR_CHANGE_FAILED, reason: 'ACCOUNT_BANNED' },
                }),
            );
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it.each([
            { selectedKey: pendingKey, state: AvatarDeliveryState.PENDING, obsoleteKeys: [] },
            { selectedKey: permanentKey, state: AvatarDeliveryState.FINALIZED, obsoleteKeys: [pendingKey] },
            {
                selectedKey: buildUserPendingAvatarKey(registration.id, previousAvatarId),
                state: AvatarDeliveryState.SUPERSEDED,
                obsoleteKeys: [pendingKey, permanentKey],
            },
            {
                selectedKey: buildUserPermanentAvatarKey(registration.id, previousAvatarId),
                state: AvatarDeliveryState.SUPERSEDED,
                obsoleteKeys: [pendingKey, permanentKey],
            },
        ])('reports $state and identifies unused objects without mutation', ({ selectedKey, state, obsoleteKeys }) => {
            account = User.reconstitute({
                ...account.toSnapshot(),
                avatarKey: selectedKey,
            });

            const before = account.toSnapshot();

            expect(account.getAvatarDeliveryState(avatarId)).toBe(state);
            expect(account.getObsoleteAvatarKeys(avatarId)).toEqual(obsoleteKeys);
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it('finalizes a pending selection and queues eviction once', () => {
            account = User.reconstitute({
                ...account.toSnapshot(),
                avatarKey: pendingKey,
            });

            const before = account.toSnapshot();

            expect(account.finalizeAvatar(pendingKey, permanentKey, avatarId)).toBe(true);

            const finalized = account.toSnapshot();

            expect(finalized).toEqual({ ...before, avatarKey: permanentKey, updatedAt: new Date() });
            expect(account.pullJobs()).toEqual([
                expect.objectContaining({ aggregateId: account.id, queueName: UserJobQueue.CACHE_INVALIDATE }),
            ]);

            vi.setSystemTime(new Date('2026-09-24T10:01:00Z'));

            expect(account.finalizeAvatar(pendingKey, permanentKey, avatarId)).toBe(false);
            expect(account.toSnapshot()).toEqual(finalized);
            expect(account.pullJobs()).toEqual([]);
        });

        it.each([
            { source: 'wrong', destination: permanentKey },
            { source: pendingKey, destination: 'wrong' },
        ])('rejects a finalization key outside the expected identity (%j)', ({ source, destination }) => {
            account = User.reconstitute({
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
        function readConfirmation(): Parameters<User['confirmEmailChange']>[0] {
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
                    queueName: UserJobQueue.EMAIL_CONFIRMATION,
                    payload: { recipientName: registration.name },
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
                    queueName: UserJobQueue.EMAIL_CONFIRMATION,
                    payload: { recipientName: registration.name },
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
                address: registration.email,
                matches: true,
                inUse: true,
                expected: { kind: ExceptionKind.INVALID_INPUT },
            },
            {
                label: 'an address in use',
                address: newEmail,
                matches: true,
                inUse: true,
                expected: { kind: ExceptionKind.RESOURCE_CONFLICT },
            },
            {
                label: 'a password mismatch',
                address: newEmail,
                matches: false,
                inUse: false,
                expected: {
                    kind: ExceptionKind.INVALID_INPUT,
                    audit: {
                        action: DomainFailureAuditAction.EMAIL_CHANGE_REQUEST_FAILED,
                        reason: 'CURRENT_PASSWORD_MISMATCH',
                    },
                },
            },
        ])('rejects $label without replacing the current pending request', ({ address, matches, inUse, expected }) => {
            account.requestEmailChange('pending@example.test', true, false);
            account.pullJobs();

            const before = account.toSnapshot();

            expect(() => account.requestEmailChange(address, matches, inUse)).toThrow(
                expect.objectContaining(expected),
            );
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it('consumes proof once, revokes through the latest access version, and queues the old-address notice', () => {
            account.requestEmailChange(newEmail, true, false);

            const proof = readConfirmation();

            account = User.reconstitute({
                ...account.toSnapshot(),
                sessionVersion: 5,
            });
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

            expect(jobs).toHaveLength(3);
            expect(jobs).toContainEqual(
                expect.objectContaining({ aggregateId: account.id, queueName: UserJobQueue.CACHE_INVALIDATE }),
            );
            expect(jobs).toContainEqual(
                expect.objectContaining({ aggregateId: account.id, queueName: UserJobQueue.SESSION_RECONCILE }),
            );
            expect(jobs).toContainEqual({
                aggregateId: account.id,
                deliveryId: notificationId,
                queueName: UserJobQueue.EMAIL_CHANGE_NOTIFICATION,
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
                change: (target: User) => target.changePassword('replacement-hash', true, false),
                expected: { kind: ExceptionKind.INVALID_INPUT },
            },
            {
                label: 'a ban',
                change: (target: User) => target.ban(actor),
                expected: {
                    kind: ExceptionKind.ACCESS_DENIED,
                    audit: {
                        action: DomainFailureAuditAction.EMAIL_CHANGE_CONFIRMATION_FAILED,
                        reason: 'ACCOUNT_BANNED',
                    },
                },
            },
            {
                label: 'a full session revocation',
                change: (target: User) => target.revokeSessions(SessionRevocationReason.LOGOUT_ALL),
                expected: { kind: ExceptionKind.INVALID_INPUT },
            },
            {
                label: 'a deletion',
                change: (target: User) => target.markAsDeleted(),
                expected: { kind: ExceptionKind.SYSTEM },
            },
        ])('rejects the previous proof after $label with no further effects', ({ change, expected }) => {
            account.requestEmailChange(newEmail, true, false);

            const proof = readConfirmation();

            change(account);
            account.pullJobs();

            const before = account.toSnapshot();

            expect(() => account.confirmEmailChange(proof, notificationId)).toThrow(expect.objectContaining(expected));
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it('records the email-request refusal metadata for a banned account', () => {
            account = User.reconstitute({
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
                expect.objectContaining({ aggregateId: account.id, queueName: UserJobQueue.SESSION_RECONCILE }),
            ]);
        });

        it.each([
            {
                label: 'a password mismatch',
                matches: false,
                unchanged: false,
                isBanned: false,
                expected: {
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
                expected: { kind: ExceptionKind.INVALID_INPUT },
            },
            {
                label: 'a ban',
                matches: true,
                unchanged: false,
                isBanned: true,
                expected: {
                    kind: ExceptionKind.ACCESS_DENIED,
                    audit: { action: DomainFailureAuditAction.PASSWORD_CHANGE_FAILED, reason: 'ACCOUNT_BANNED' },
                },
            },
        ])(
            'rejects password change after $label without changing credentials or sessions',
            ({ matches, unchanged, isBanned, expected }) => {
                account = User.reconstitute({
                    ...account.toSnapshot(),
                    isBanned,
                });

                const before = account.toSnapshot();

                expect(() => account.changePassword('replacement-hash', matches, unchanged)).toThrow(
                    expect.objectContaining(expected),
                );
                expect(account.toSnapshot()).toEqual(before);
                expect(account.pullJobs()).toEqual([]);
            },
        );

        it('revokes all sessions for logout and queues reconciliation alone', () => {
            account.revokeSessions(SessionRevocationReason.LOGOUT_ALL);

            expect(account.toSnapshot()).toMatchObject({ sessionVersion: 5, revocationVersion: 5, isBanned: false });
            expect(account.pullJobs()).toEqual([
                expect.objectContaining({ aggregateId: account.id, queueName: UserJobQueue.SESSION_RECONCILE }),
            ]);
        });

        it('captures recipient facts and a distinct delivery identity on each refresh reuse revocation', () => {
            account.revokeSessions(SessionRevocationReason.REFRESH_REUSE);

            const first = account.pullJobs();

            account.update('Later name');
            account.pullJobs();
            account.revokeSessions(SessionRevocationReason.REFRESH_REUSE);

            const second = account.pullJobs();

            expect(account.toSnapshot()).toMatchObject({ sessionVersion: 6, revocationVersion: 6, isBanned: false });
            expect(first).toHaveLength(2);
            expect(second).toHaveLength(2);
            expect(first).toContainEqual(
                expect.objectContaining({ aggregateId: account.id, queueName: UserJobQueue.SESSION_RECONCILE }),
            );
            expect(second).toContainEqual(
                expect.objectContaining({ aggregateId: account.id, queueName: UserJobQueue.SESSION_RECONCILE }),
            );

            const firstNotice = first.find((job) => job.queueName === String(UserJobQueue.REFRESH_REUSE_NOTICE)),
                secondNotice = second.find((job) => job.queueName === String(UserJobQueue.REFRESH_REUSE_NOTICE));

            expect(firstNotice).toMatchObject({
                aggregateId: account.id,
                payload: { recipientEmail: registration.email, recipientName: registration.name },
            });
            expect(secondNotice).toMatchObject({
                aggregateId: account.id,
                payload: { recipientEmail: registration.email, recipientName: 'Later name' },
            });
            expect(firstNotice?.deliveryId).toEqual(expect.any(String));
            expect(secondNotice?.deliveryId).toEqual(expect.any(String));
            expect(secondNotice?.deliveryId).not.toBe(firstNotice?.deliveryId);
        });
    });

    describe('administration and deletion', () => {
        it.each([
            {
                label: 'applying permissions',
                mutate: (principal: Principal) => account.changePermissions([], principal),
            },
            { label: 'banning', mutate: (principal: Principal) => account.ban(principal) },
            { label: 'unbanning', mutate: (principal: Principal) => account.unban(principal) },
        ])('rejects a user actor when $label', ({ mutate }) => {
            const before = account.toSnapshot();

            expect(() =>
                mutate({
                    id: 'acting-user',
                    type: PrincipalType.USER,
                    permissions: [],
                }),
            ).toThrow(expect.objectContaining({ kind: ExceptionKind.SYSTEM }));
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it('rejects a permission held by admins even when it applies to user accounts', () => {
            const before = account.toSnapshot();

            expect(() => account.changePermissions([Permission.USER_ACCOUNT_BAN], actor)).toThrow(
                expect.objectContaining({ kind: ExceptionKind.INVALID_INPUT }),
            );
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it('treats an unchanged empty permission set as a no-op', () => {
            const before = account.toSnapshot();

            expect(account.changePermissions([], actor)).toBeNull();
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it('retires only access tokens when removing an assignment loaded from a stored snapshot', () => {
            account = User.reconstitute({
                ...account.toSnapshot(),
                permissions: [Permission.USER_ACCOUNT_READ],
            });

            const before = account.toSnapshot();

            expect(account.changePermissions([], actor)).toEqual({
                granted: [],
                revoked: [Permission.USER_ACCOUNT_READ],
            });
            expect(account.toSnapshot()).toEqual({
                ...before,
                permissions: [],
                sessionVersion: 5,
                updatedAt: new Date(),
            });

            const jobs = account.pullJobs();

            expect(jobs).toHaveLength(2);
            expect(jobs).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ aggregateId: account.id, queueName: UserJobQueue.CACHE_INVALIDATE }),
                    expect.objectContaining({ aggregateId: account.id, queueName: UserJobQueue.SESSION_RECONCILE }),
                ]),
            );
        });

        it('bans once, revokes both session floors, and queues cache and session reconciliation', () => {
            const before = account.toSnapshot();

            expect(account.ban(actor)).toBe(true);

            const banned = account.toSnapshot(),
                jobs = account.pullJobs();

            expect(banned).toEqual({
                ...before,
                isBanned: true,
                sessionVersion: 5,
                revocationVersion: 5,
                updatedAt: new Date(),
            });
            expect(jobs).toHaveLength(2);
            expect(jobs).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ aggregateId: account.id, queueName: UserJobQueue.CACHE_INVALIDATE }),
                    expect.objectContaining({ aggregateId: account.id, queueName: UserJobQueue.SESSION_RECONCILE }),
                ]),
            );
            vi.setSystemTime(new Date('2026-09-24T10:01:00Z'));
            expect(account.ban(actor)).toBe(false);
            expect(account.toSnapshot()).toEqual(banned);
            expect(account.pullJobs()).toEqual([]);
        });

        it('unbans once without lowering session floors or scheduling session reconciliation', () => {
            account.ban(actor);
            account.pullJobs();

            const before = account.toSnapshot();
            vi.setSystemTime(new Date('2026-09-24T10:01:00Z'));

            expect(account.unban(actor)).toBe(true);

            const unbanned = account.toSnapshot();

            expect(unbanned).toEqual({ ...before, isBanned: false, updatedAt: new Date() });
            expect(account.pullJobs()).toEqual([
                expect.objectContaining({ aggregateId: account.id, queueName: UserJobQueue.CACHE_INVALIDATE }),
            ]);
            vi.setSystemTime(new Date('2026-09-24T10:02:00Z'));
            expect(account.unban(actor)).toBe(false);
            expect(account.toSnapshot()).toEqual(unbanned);
            expect(account.pullJobs()).toEqual([]);
        });

        it('soft-deletes once, preserving the avatar and ban state while revoking sessions', () => {
            account = User.reconstitute({
                ...account.toSnapshot(),
                isBanned: true,
            });

            const before = account.toSnapshot();

            account.markAsDeleted();

            const deleted = account.toSnapshot(),
                jobs = account.pullJobs();

            expect(deleted).toEqual({
                ...before,
                deletedAt: new Date(),
                updatedAt: new Date(),
                sessionVersion: 5,
                revocationVersion: 5,
            });
            expect(jobs).toHaveLength(2);
            expect(jobs).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ aggregateId: account.id, queueName: UserJobQueue.CACHE_INVALIDATE }),
                    expect.objectContaining({ aggregateId: account.id, queueName: UserJobQueue.SESSION_RECONCILE }),
                ]),
            );
            vi.setSystemTime(new Date('2026-09-24T10:01:00Z'));

            account.markAsDeleted();

            expect(account.toSnapshot()).toEqual(deleted);
            expect(account.pullJobs()).toEqual([]);
        });
    });

    describe('account state guards', () => {
        it.each([
            { label: 'an account awaiting activation', state: { activationId: 'pending' } },
            { label: 'a deleted account', state: { deletedAt: new Date('2026-09-01T00:00:00Z') } },
        ])('rejects authenticated self-service on $label without effects', ({ state }) => {
            account = User.reconstitute({
                ...account.toSnapshot(),
                ...state,
            });

            const before = account.toSnapshot(),
                expected = expect.objectContaining({ kind: ExceptionKind.SYSTEM }) as unknown;

            expect(() => account.assertAvatarChangeEligible()).toThrow(expected);
            expect(() => account.assertProfileUpdateAllowed()).toThrow(expected);
            expect(() => account.update('Changed')).toThrow(expected);
            expect(() => account.changePassword('replacement-hash', true, false)).toThrow(expected);
            expect(() => account.requestEmailChange('new@example.test', true, false)).toThrow(expected);
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });

        it('rejects owner deletion before activation without revoking sessions or producing jobs', () => {
            const pending = User.create({
                ...registration,
                avatarKey: buildUserPendingAvatarKey(registration.id, registration.id),
            });
            pending.pullJobs();

            const before = pending.toSnapshot();

            expect(() => pending.markAsDeleted()).toThrow(expect.objectContaining({ kind: ExceptionKind.SYSTEM }));
            expect(pending.toSnapshot()).toEqual(before);
            expect(pending.pullJobs()).toEqual([]);
        });

        it('refuses background and administrative mutations when the account has been deleted', () => {
            account = User.reconstitute({
                ...account.toSnapshot(),
                deletedAt: new Date('2026-09-01T00:00:00Z'),
            });

            const before = account.toSnapshot(),
                expected = expect.objectContaining({ kind: ExceptionKind.SYSTEM }) as unknown;

            expect(() => account.resendActivation()).toThrow(expected);
            expect(() =>
                account.activate(
                    {
                        sub: account.id,
                        jti: 'activation-id',
                        exp: 1,
                        activationRevocationVersion: 2,
                    },
                    true,
                ),
            ).toThrow(expected);
            expect(() => account.finalizeAvatar('source', 'destination', previousAvatarId)).toThrow(expected);
            expect(() => account.revokeSessions(SessionRevocationReason.LOGOUT_ALL)).toThrow(expected);
            expect(() => account.changePermissions([], actor)).toThrow(expected);
            expect(() => account.ban(actor)).toThrow(expected);
            expect(() => account.unban(actor)).toThrow(expected);
            expect(account.toSnapshot()).toEqual(before);
            expect(account.pullJobs()).toEqual([]);
        });
    });
});
