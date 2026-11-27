/**
 * @file session.adapter.spec.ts
 * @description Verifies the session adapter's Redis command contracts, result handling, and failure policy.
 */

import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { ENV } from 'src/core/config';
import { SessionAdapter } from 'src/core/security/session/adapter/session.adapter';
import {
    OpenSessionOutcome,
    ReplaySessionOutcome,
    RotateSessionOutcome,
    type SessionRegistration,
} from 'src/core/security/session/port/session.port';
import { PrincipalType } from 'src/shared/domain/principal';
import { DependencyUnavailableException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('SessionAdapter', () => {
    const /**
         * Stable identity of the request used for the session operations.
         */
        request = { key: 'request-key', fingerprint: 'fingerprint' } as const,
        /**
         * Verified session identity and version passed to rotation.
         */
        identity = {
            principalType: PrincipalType.USER,
            sid: 'session-id',
            sessionVersion: 3,
            sessionExpiresAt: 2_000_000_000,
        } as const,
        /**
         * Live registration returned by Redis after a successful operation.
         */
        registration: SessionRegistration = {
            ...identity,
            refreshCredentialId: 'current-credential',
            refreshExpiresAt: 1_999_900_000,
        };

    let /**
         * Supplies responses from the session scripts.
         */
        evaluate: Mock<Redis['eval']>,
        /**
         * Controls the outcome of a session deletion.
         */
        deleteSession: Mock<Redis['hdel']>,
        /**
         * Supplies the stored version floor.
         */
        readVersion: Mock<Redis['get']>,
        /**
         * Session adapter under test.
         */
        adapter: SessionAdapter;

    beforeEach(() => {
        evaluate = vi.fn<Redis['eval']>();
        deleteSession = vi.fn<Redis['hdel']>();
        readVersion = vi.fn<Redis['get']>();
        adapter = new SessionAdapter(
            { eval: evaluate, hdel: deleteSession, get: readVersion } as unknown as Redis,
            new ConfigService({
                [ENV.SESSION_ABSOLUTE_TTL_ADMIN]: '8h',
                [ENV.SESSION_ABSOLUTE_TTL_USER]: '14d',
                [ENV.SESSION_REFRESH_TTL]: '7d',
                [ENV.SESSION_ROTATION_GRACE_TTL]: '30s',
            }),
        );
    });

    describe('opening sessions', () => {
        it.each([
            { principalType: PrincipalType.ADMIN, prefix: 'a', absoluteTtl: 28_800 },
            { principalType: PrincipalType.USER, prefix: 'u', absoluteTtl: 1_209_600 },
        ])(
            'opens a $principalType session in its own namespace with its configured lifetime',
            async ({ principalType, prefix, absoluteTtl }) => {
                const openedRegistration = { ...registration, principalType } as const;

                evaluate.mockResolvedValueOnce([OpenSessionOutcome.OPENED, JSON.stringify(openedRegistration)]);

                await expect(
                    adapter.openSession(request, 'principal-id', principalType, registration.sessionVersion),
                ).resolves.toStrictEqual({ outcome: OpenSessionOutcome.OPENED, session: openedRegistration });
                expect(evaluate).toHaveBeenCalledExactlyOnceWith(
                    expect.any(String),
                    3,
                    `${prefix}:principal-id:i:request-key`,
                    `${prefix}:principal-id:v`,
                    `${prefix}:principal-id:s`,
                    request.fingerprint,
                    principalType,
                    registration.sessionVersion,
                    expect.any(String),
                    absoluteTtl,
                    604_800,
                    120,
                );
            },
        );

        it('returns the original registration when opening replays a successful request', async () => {
            evaluate.mockResolvedValueOnce([ReplaySessionOutcome.REPLAYED, JSON.stringify(registration)]);

            await expect(adapter.openSession(request, 'principal-id', PrincipalType.USER, 3)).resolves.toStrictEqual({
                outcome: ReplaySessionOutcome.REPLAYED,
                session: registration,
            });
        });

        it.each([
            OpenSessionOutcome.VERSION_SUPERSEDED,
            ReplaySessionOutcome.CONFLICT,
            ReplaySessionOutcome.REPLAY_UNAVAILABLE,
            ReplaySessionOutcome.SESSION_UNAVAILABLE,
            ReplaySessionOutcome.VERSION_SUPERSEDED,
        ])('preserves opening refusal %s without a registration', async (outcome) => {
            evaluate.mockResolvedValueOnce([outcome, null]);

            await expect(adapter.openSession(request, 'principal-id', PrincipalType.USER, 3)).resolves.toStrictEqual({
                outcome,
                session: null,
            });
        });
    });

    describe('looking up request replay', () => {
        it('returns the live registration for the requested principal and request key', async () => {
            evaluate.mockResolvedValueOnce([ReplaySessionOutcome.REPLAYED, JSON.stringify(registration)]);

            await expect(
                adapter.findSessionRequestReplay(request, 'principal-id', PrincipalType.USER),
            ).resolves.toStrictEqual({ outcome: ReplaySessionOutcome.REPLAYED, session: registration });
            expect(evaluate).toHaveBeenCalledExactlyOnceWith(
                expect.any(String),
                3,
                'u:principal-id:i:request-key',
                'u:principal-id:v',
                'u:principal-id:s',
                request.fingerprint,
            );
        });

        it.each([
            ReplaySessionOutcome.NOT_FOUND,
            ReplaySessionOutcome.CONFLICT,
            ReplaySessionOutcome.REPLAY_UNAVAILABLE,
            ReplaySessionOutcome.SESSION_UNAVAILABLE,
            ReplaySessionOutcome.VERSION_SUPERSEDED,
        ])('preserves replay decision %s without a registration', async (outcome) => {
            evaluate.mockResolvedValueOnce([outcome, null]);

            await expect(
                adapter.findSessionRequestReplay(request, 'principal-id', PrincipalType.USER),
            ).resolves.toStrictEqual({ outcome, session: null });
        });
    });

    describe('rotating refresh credentials', () => {
        it('returns the rotated registration and scopes the grace key to the consumed credential', async () => {
            const oldCredential = 'old-credential';

            evaluate.mockResolvedValueOnce([RotateSessionOutcome.ROTATED, JSON.stringify(registration)]);

            await expect(
                adapter.rotateSession(request, 'principal-id', oldCredential, identity),
            ).resolves.toStrictEqual({ outcome: RotateSessionOutcome.ROTATED, session: registration });
            expect(evaluate).toHaveBeenCalledExactlyOnceWith(
                expect.any(String),
                4,
                'u:principal-id:i:request-key',
                'u:principal-id:v',
                'u:principal-id:s',
                `u:principal-id:r:${identity.sid}:${oldCredential}`,
                request.fingerprint,
                oldCredential,
                JSON.stringify(identity),
                expect.any(String),
                604_800,
                30,
                120,
            );
        });

        it('returns the original winning registration when rotation replays a successful request', async () => {
            evaluate.mockResolvedValueOnce([ReplaySessionOutcome.REPLAYED, JSON.stringify(registration)]);

            await expect(
                adapter.rotateSession(request, 'principal-id', 'old-credential', identity),
            ).resolves.toStrictEqual({ outcome: ReplaySessionOutcome.REPLAYED, session: registration });
        });

        it.each([
            RotateSessionOutcome.SESSION_CLOSED,
            RotateSessionOutcome.SESSION_UNAVAILABLE,
            RotateSessionOutcome.VERSION_SUPERSEDED,
            RotateSessionOutcome.CONCURRENT_REPLAY,
            RotateSessionOutcome.REUSE_DETECTED,
            ReplaySessionOutcome.CONFLICT,
            ReplaySessionOutcome.REPLAY_UNAVAILABLE,
            ReplaySessionOutcome.SESSION_UNAVAILABLE,
            ReplaySessionOutcome.VERSION_SUPERSEDED,
        ])('preserves rotation refusal %s without a registration', async (outcome) => {
            evaluate.mockResolvedValueOnce([outcome, null]);

            await expect(
                adapter.rotateSession(request, 'principal-id', 'old-credential', identity),
            ).resolves.toStrictEqual({ outcome, session: null });
        });
    });

    describe('session access and closure', () => {
        it.each([
            [1, true],
            [0, false],
            ['1', false],
        ])('maps store verdict %j to access admission %s', async (verdict, admitted) => {
            evaluate.mockResolvedValueOnce(verdict);

            await expect(adapter.isSessionActive('principal-id', PrincipalType.ADMIN, 'session-id', 3)).resolves.toBe(
                admitted,
            );
            expect(evaluate).toHaveBeenCalledExactlyOnceWith(
                expect.any(String),
                2,
                'a:principal-id:v',
                'a:principal-id:s',
                3,
                'session-id',
            );
        });

        it('deletes only the requested session from its principal namespace', async () => {
            deleteSession.mockResolvedValueOnce(1);

            await adapter.closeSession('principal-id', PrincipalType.USER, 'session-id');

            expect(deleteSession).toHaveBeenCalledExactlyOnceWith('u:principal-id:s', 'session-id');
        });
    });

    describe('version floor', () => {
        it.each([
            ['3', 3],
            [null, null],
        ])('returns stored version %j as %j', async (storedVersion, version) => {
            readVersion.mockResolvedValueOnce(storedVersion);

            await expect(adapter.getVersion('principal-id', PrincipalType.ADMIN)).resolves.toBe(version);
            expect(readVersion).toHaveBeenCalledExactlyOnceWith('a:principal-id:v');
        });

        it('passes the candidate floor and refresh lifetime to the version script', async () => {
            evaluate.mockResolvedValueOnce(1);

            await adapter.setVersion('principal-id', PrincipalType.USER, 3);

            expect(evaluate).toHaveBeenCalledExactlyOnceWith(expect.any(String), 1, 'u:principal-id:v', 3, 604_800);
        });
    });

    describe('failure handling', () => {
        it.each([
            {
                method: 'openSession',
                invoke: () => adapter.openSession(request, 'principal-id', PrincipalType.USER, 3),
            },
            {
                method: 'findSessionRequestReplay',
                invoke: () => adapter.findSessionRequestReplay(request, 'principal-id', PrincipalType.USER),
            },
            {
                method: 'rotateSession',
                invoke: () => adapter.rotateSession(request, 'principal-id', 'old-credential', identity),
            },
        ])('rejects an unknown $method outcome as a system failure', async ({ method, invoke }) => {
            const outcome = 'UNKNOWN_OUTCOME';

            evaluate.mockResolvedValueOnce([outcome, null]);

            await expect(invoke()).rejects.toMatchObject({
                kind: ExceptionKind.SYSTEM,
                context: { method, outcome },
            });
        });

        it('propagates a session-store outage instead of returning an access verdict', async () => {
            const cause = new Error('Session connection interrupted', {
                cause: Object.assign(new Error('Connection reset'), { code: 'ECONNRESET' }),
            });

            evaluate.mockRejectedValueOnce(cause);

            await expect(
                adapter.isSessionActive('principal-id', PrincipalType.USER, 'session-id', 3),
            ).rejects.toMatchObject({ kind: ExceptionKind.DEPENDENCY_UNAVAILABLE, cause });
        });

        it('propagates a version-read outage instead of returning an absent floor', async () => {
            readVersion.mockRejectedValueOnce(new Error('Connection is closed.'));

            await expect(adapter.getVersion('principal-id', PrincipalType.USER)).rejects.toMatchObject({
                kind: ExceptionKind.DEPENDENCY_UNAVAILABLE,
            });
        });

        it('propagates a deletion outage instead of reporting success', async () => {
            deleteSession.mockRejectedValueOnce(new Error('Connection is closed.'));

            await expect(adapter.closeSession('principal-id', PrincipalType.USER, 'session-id')).rejects.toMatchObject({
                kind: ExceptionKind.DEPENDENCY_UNAVAILABLE,
            });
        });

        it.each([
            ['opening', () => adapter.openSession(request, 'principal-id', PrincipalType.USER, 3)],
            ['rotation', () => adapter.rotateSession(request, 'principal-id', 'old-credential', identity)],
        ] as const)('reports an ambiguous %s timeout without resubmitting the mutation', async (_, mutate) => {
            const cause = new Error('Command timed out');

            evaluate.mockRejectedValueOnce(cause);

            await expect(mutate()).rejects.toMatchObject({ kind: ExceptionKind.DEPENDENCY_UNAVAILABLE, cause });
            expect(evaluate).toHaveBeenCalledTimes(1);
        });

        it.each([
            Object.assign(new Error('NOAUTH Authentication required'), { name: 'ReplyError' }),
            Object.assign(new Error('ERR Lua script failure'), { name: 'ReplyError' }),
            new TypeError('Unexpected Redis argument'),
            new DependencyUnavailableException('Session store unavailable'),
        ])('propagates %s unchanged', async (error) => {
            evaluate.mockRejectedValueOnce(error);

            await expect(adapter.setVersion('principal-id', PrincipalType.USER, 3)).rejects.toBe(error);
        });
    });
});
