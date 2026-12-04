/**
 * @file session.adapter.e2e-spec.ts
 * @description Verifies the atomic session lifecycle and access admission through the production port and real Redis.
 */

import type { TestingModule } from '@nestjs/testing';
import type Redis from 'ioredis';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { ENV, parseTtlToSeconds, validateConfig } from 'src/core/config';
import {
    OpenSessionOutcome,
    ReplaySessionOutcome,
    RotateSessionOutcome,
    SessionModule,
    TOKEN_SESSION_PORT,
    type ISessionPort,
    type SessionRegistration,
    type SessionRequestIdentity,
} from 'src/core/security/session';
import { TOKEN_SESSION_CONNECTION } from 'src/core/security/session/session-connection.token';
import { PrincipalType } from 'src/shared/domain/principal';
import { ExceptionKind } from 'src/shared/exception';
import { TestCleaner } from 'test/shared/cleanup/test.cleaner';
import { createTestModule } from 'test/shared/test-module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('Redis session lifecycle', () => {
    TestCleaner.registerForSuite();

    let /**
         * Owns the production session client for the current scenario.
         */
        module: TestingModule,
        /**
         * Production session operations.
         */
        sessionPort: ISessionPort,
        /**
         * The Redis connection used for observing state and injecting faults.
         */
        sessionRedisClient: Redis;

    /**
     * Opens the production session module and waits for its own Redis client.
     *
     * @returns The initialized module, owned by the caller.
     * @throws {Error} If module initialization or Redis readiness fails.
     */
    async function startSessionModule(): Promise<TestingModule> {
        const module = await createTestModule({ imports: [SessionModule] });

        try {
            const client = module.get<Redis>(TOKEN_SESSION_CONNECTION);

            if (client.status !== 'ready') {
                await once(client, 'ready', { signal: AbortSignal.timeout(5000) });
            }

            return module;
        } catch (error) {
            await module.close();

            throw error;
        }
    }

    /**
     * Formats the short Redis prefix for a principal context.
     *
     * @param principalType Owning context.
     * @param id Principal identifier.
     * @returns Principal-scoped Redis key prefix.
     */
    function principalPrefix(principalType: PrincipalType, id: string): string {
        return `${principalType === PrincipalType.ADMIN ? 'a' : 'u'}:${id}`;
    }

    /**
     * Supplies a new identity for each logical session operation.
     *
     * @returns Request identity for one independent fixture mutation.
     */
    function request(): SessionRequestIdentity {
        const key = randomUUID();

        return { key, fingerprint: 'session-fixture' };
    }

    /**
     * Opens fixture state through the production session port.
     *
     * @param id Shared principal identifier.
     * @param principalType Owning context.
     * @param version Initial access floor.
     * @param input Logical request identity to retain for replay.
     * @returns The registration selected by the atomic session operation.
     */
    async function openSession(
        id: string,
        principalType: PrincipalType,
        version: number,
        input = request(),
    ): Promise<SessionRegistration> {
        const { outcome, session } = await sessionPort.openSession(input, id, principalType, version);

        assert(outcome === OpenSessionOutcome.OPENED);

        return session;
    }

    it.each([
        [PrincipalType.USER, PrincipalType.ADMIN],
        [PrincipalType.ADMIN, PrincipalType.USER],
    ])('isolates %s version synchronization and revocation from %s with the same id', async (type, otherType) => {
        const id = randomUUID(),
            session = await openSession(id, type, 8),
            other = await openSession(id, otherType, 1);

        expect(await sessionPort.getVersion(id, type)).toBe(8);
        expect(await sessionPort.getVersion(id, otherType)).toBe(1);
        expect(await sessionPort.isSessionActive(id, otherType, other.sid, 1)).toBe(true);

        await sessionPort.setVersion(id, type, 9);
        await sessionPort.setVersion(id, type, 2);

        expect(await sessionPort.getVersion(id, type)).toBe(9);
        expect(await sessionPort.isSessionActive(id, type, session.sid, 8)).toBe(false);
        expect(await sessionPort.rotateSession(request(), id, session.refreshCredentialId, session)).toMatchObject({
            outcome: RotateSessionOutcome.VERSION_SUPERSEDED,
        });
        expect(
            await sessionPort.openSession(request(), id, session.principalType, session.sessionVersion),
        ).toMatchObject({
            outcome: OpenSessionOutcome.VERSION_SUPERSEDED,
            session: null,
        });
        expect(await sessionPort.getVersion(id, otherType)).toBe(1);
        expect(await sessionPort.isSessionActive(id, otherType, other.sid, 1)).toBe(true);
        expect(await sessionPort.rotateSession(request(), id, other.refreshCredentialId, other)).toMatchObject({
            outcome: RotateSessionOutcome.ROTATED,
        });
    });

    beforeEach(async () => {
        module = await startSessionModule();
        sessionPort = module.get(TOKEN_SESSION_PORT);
        sessionRedisClient = module.get(TOKEN_SESSION_CONNECTION);
    });

    afterEach(async () => {
        await module?.close();
    });

    it.each([
        [PrincipalType.USER, PrincipalType.ADMIN],
        [PrincipalType.ADMIN, PrincipalType.USER],
    ])('isolates %s rotation markers, reuse closure, and logout from %s', async (type, otherType) => {
        const id = randomUUID(),
            session = await openSession(id, type, 1),
            other = await openSession(id, otherType, 1),
            replacement = session;

        expect(await sessionPort.rotateSession(request(), id, session.refreshCredentialId, replacement)).toMatchObject({
            outcome: RotateSessionOutcome.ROTATED,
        });
        expect(await sessionPort.rotateSession(request(), id, session.refreshCredentialId, replacement)).toMatchObject({
            outcome: RotateSessionOutcome.CONCURRENT_REPLAY,
        });
        expect(
            await sessionRedisClient.exists(
                `${principalPrefix(otherType, id)}:r:${session.sid}:${session.refreshCredentialId}`,
            ),
        ).toBe(0);
        expect(await sessionPort.rotateSession(request(), id, other.refreshCredentialId, other)).toMatchObject({
            outcome: RotateSessionOutcome.ROTATED,
        });

        // Expire only this principal's grace marker to exercise reuse outside grace without a timed wait.
        await sessionRedisClient.expire(
            `${principalPrefix(type, id)}:r:${session.sid}:${session.refreshCredentialId}`,
            0,
        );

        expect(await sessionPort.rotateSession(request(), id, session.refreshCredentialId, replacement)).toMatchObject({
            outcome: RotateSessionOutcome.REUSE_DETECTED,
        });
        expect(await sessionPort.isSessionActive(id, type, session.sid, 1)).toBe(false);
        expect(await sessionPort.isSessionActive(id, otherType, other.sid, 1)).toBe(true);
        expect(await sessionPort.getVersion(id, type)).toBe(1);

        await sessionPort.closeSession(id, type, session.sid);

        expect(await sessionPort.isSessionActive(id, otherType, other.sid, 1)).toBe(true);

        await sessionPort.closeSession(id, otherType, other.sid);

        expect(await sessionPort.isSessionActive(id, otherType, other.sid, 1)).toBe(false);
        expect(await sessionPort.rotateSession(request(), id, other.refreshCredentialId, other)).toMatchObject({
            outcome: RotateSessionOutcome.SESSION_CLOSED,
        });
    });

    it('logs out only the named session, leaving another session of the same principal active', async () => {
        const type = PrincipalType.USER,
            id = randomUUID(),
            session = await openSession(id, type, 1),
            other = await openSession(id, type, 1);

        await sessionPort.closeSession(id, type, session.sid);

        expect(await sessionPort.isSessionActive(id, type, session.sid, 1)).toBe(false);
        expect(await sessionPort.rotateSession(request(), id, session.refreshCredentialId, session)).toMatchObject({
            outcome: RotateSessionOutcome.SESSION_CLOSED,
        });
        expect(await sessionPort.isSessionActive(id, type, other.sid, 1)).toBe(true);
        expect(await sessionPort.rotateSession(request(), id, other.refreshCredentialId, other)).toMatchObject({
            outcome: RotateSessionOutcome.ROTATED,
        });
    });

    it('denies a missing principal version even when the other kind has a live session', async () => {
        const id = randomUUID(),
            session = await openSession(id, PrincipalType.ADMIN, 1);

        expect(await sessionPort.getVersion(id, PrincipalType.USER)).toBeNull();
        expect(await sessionPort.isSessionActive(id, PrincipalType.USER, session.sid, 1)).toBe(false);

        await sessionRedisClient.del(`${principalPrefix(PrincipalType.ADMIN, id)}:v`);

        expect(await sessionPort.isSessionActive(id, PrincipalType.ADMIN, session.sid, 1)).toBe(false);
    });

    it.each([
        [PrincipalType.ADMIN, ENV.SESSION_ABSOLUTE_TTL_ADMIN],
        [PrincipalType.USER, ENV.SESSION_ABSOLUTE_TTL_USER],
    ])('keeps the absolute %s deadline through refresh rotation', async (type, ttlKey) => {
        const config = validateConfig(process.env),
            absoluteTtl = parseTtlToSeconds(config[ttlKey]),
            id = randomUUID(),
            [beforeOpen] = await sessionRedisClient.time(),
            session = await openSession(id, type, 1),
            [afterOpen] = await sessionRedisClient.time();

        expect(session.sessionExpiresAt).toBeGreaterThanOrEqual(Number(beforeOpen) + absoluteTtl);
        expect(session.sessionExpiresAt).toBeLessThanOrEqual(Number(afterOpen) + absoluteTtl);
        expect(session.refreshExpiresAt).toBe(
            session.sessionExpiresAt -
                absoluteTtl +
                Math.min(absoluteTtl, parseTtlToSeconds(config.SESSION_REFRESH_TTL)),
        );

        const rotated = await sessionPort.rotateSession(request(), id, session.refreshCredentialId, session);

        assert(rotated.outcome === RotateSessionOutcome.ROTATED);

        expect(rotated.session.sid).toBe(session.sid);
        expect(rotated.session.sessionExpiresAt).toBe(session.sessionExpiresAt);
        expect(rotated.session.refreshCredentialId).not.toBe(session.refreshCredentialId);
        expect(rotated.session.refreshExpiresAt).toBeLessThanOrEqual(session.sessionExpiresAt);
        expect(
            await sessionRedisClient.call('HEXPIRETIME', `${principalPrefix(type, id)}:s`, 'FIELDS', 1, session.sid),
        ).toEqual([rotated.session.refreshExpiresAt]);
    });

    it('rotates a refresh credential only once across independent clients with different request keys', async () => {
        const secondSessionModule = await startSessionModule();

        try {
            const secondSessionPort = secondSessionModule.get<ISessionPort>(TOKEN_SESSION_PORT),
                id = randomUUID(),
                type = PrincipalType.USER,
                session = await openSession(id, type, 1),
                attempts = [
                    { port: sessionPort, input: request() },
                    { port: secondSessionPort, input: request() },
                ],
                results = await Promise.allSettled(
                    attempts.map(({ port, input }) =>
                        port.rotateSession(input, id, session.refreshCredentialId, session),
                    ),
                );

            expect(results.filter((result) => result.status === 'rejected')).toHaveLength(0);

            const winnerIndex = results.findIndex(
                    (result) => result.status === 'fulfilled' && result.value.outcome === RotateSessionOutcome.ROTATED,
                ),
                winner = results[winnerIndex],
                otherIndex = 1 - winnerIndex,
                other = attempts[otherIndex];

            assert(winner?.status === 'fulfilled' && winner.value.session && other);

            expect(results[otherIndex]).toStrictEqual({
                status: 'fulfilled',
                value: { outcome: RotateSessionOutcome.CONCURRENT_REPLAY, session: null },
            });
            expect(await other.port.findSessionRequestReplay(other.input, id, type)).toStrictEqual({
                outcome: ReplaySessionOutcome.NOT_FOUND,
                session: null,
            });
            expect(await secondSessionPort.isSessionActive(id, type, winner.value.session.sid, 1)).toBe(true);
        } finally {
            await secondSessionModule.close();
        }
    });
    describe.each(Object.values(PrincipalType))('%s request coordination', (type) => {
        it.each(['open', 'rotate'] as const)(
            'applies %s once under concurrent retry and rejects changed semantics',
            async (operation) => {
                const id = randomUUID(),
                    original = await openSession(id, type, 1),
                    input = request(),
                    prefix = principalPrefix(type, id),
                    mutate = (value = input) =>
                        operation === 'open'
                            ? sessionPort.openSession(value, id, type, 1)
                            : sessionPort.rotateSession(value, id, original.refreshCredentialId, original),
                    results = await Promise.allSettled([mutate(), mutate(), mutate()]),
                    fulfilled = results.filter((result) => result.status === 'fulfilled').map((result) => result.value),
                    winner = fulfilled.find(
                        (result) =>
                            result.outcome ===
                            (operation === 'open' ? OpenSessionOutcome.OPENED : RotateSessionOutcome.ROTATED),
                    );

                expect(fulfilled).toHaveLength(3);

                assert(winner?.session);

                expect(fulfilled.filter((result) => result.outcome === ReplaySessionOutcome.REPLAYED)).toHaveLength(2);

                for (const result of fulfilled) {
                    expect(result.session).toEqual(winner.session);
                }

                expect(await sessionRedisClient.hlen(`${prefix}:s`)).toBe(operation === 'open' ? 2 : 1);

                const before = await sessionRedisClient.hgetall(`${prefix}:s`);

                expect(await mutate({ ...input, fingerprint: 'different semantics' })).toMatchObject({
                    outcome: ReplaySessionOutcome.CONFLICT,
                    session: null,
                });
                expect(await sessionRedisClient.hgetall(`${prefix}:s`)).toEqual(before);

                // Even outside rotation grace, retained success must win over reuse remediation.
                await sessionRedisClient.expire(`${prefix}:r:${original.sid}:${original.refreshCredentialId}`, 0);

                expect(await mutate()).toMatchObject({
                    outcome: ReplaySessionOutcome.REPLAYED,
                    session: winner.session,
                });
                expect(await sessionPort.isSessionActive(id, type, winner.session.sid, 1)).toBe(true);
            },
        );

        it.each(['open', 'rotate'] as const)(
            'does not renew request, field, or version deadlines on %s replay',
            async (operation) => {
                const id = randomUUID(),
                    original = await openSession(id, type, 1),
                    input = request(),
                    prefix = principalPrefix(type, id),
                    requestKey = `${prefix}:i:${input.key}`,
                    mutate = () =>
                        operation === 'open'
                            ? sessionPort.openSession(input, id, type, 1)
                            : sessionPort.rotateSession(input, id, original.refreshCredentialId, original),
                    first = await mutate();

                assert(first.session);

                expect(await sessionRedisClient.ttl(requestKey)).toBeGreaterThanOrEqual(119);
                expect(await sessionRedisClient.ttl(requestKey)).toBeLessThanOrEqual(120);

                // A shorter remaining window makes an accidental 120-second renewal observable without waiting.
                await sessionRedisClient.pexpire(requestKey, 60_000);

                const { sid, refreshExpiresAt } = first.session,
                    deadlines = async () => [
                        await sessionRedisClient.pexpiretime(requestKey),
                        await sessionRedisClient.pexpiretime(`${prefix}:v`),
                        await sessionRedisClient.call('HPEXPIRETIME', `${prefix}:s`, 'FIELDS', 1, sid),
                    ],
                    before = await deadlines();

                expect(await sessionPort.findSessionRequestReplay(input, id, type)).toMatchObject({
                    outcome: ReplaySessionOutcome.REPLAYED,
                    session: first.session,
                });
                expect(await mutate()).toMatchObject({
                    outcome: ReplaySessionOutcome.REPLAYED,
                    session: first.session,
                });
                expect(await deadlines()).toEqual(before);
                expect(await sessionRedisClient.call('HEXPIRETIME', `${prefix}:s`, 'FIELDS', 1, sid)).toEqual([
                    refreshExpiresAt,
                ]);

                await sessionRedisClient.expire(requestKey, 0);

                expect(await sessionPort.findSessionRequestReplay(input, id, type)).toMatchObject({
                    outcome: ReplaySessionOutcome.NOT_FOUND,
                    session: null,
                });
                expect(await sessionPort.isSessionActive(id, type, sid, 1)).toBe(true);
            },
        );

        it.each(['open', 'rotate'] as const)(
            'recovers an ambiguous %s result through same-key retry without a second mutation',
            async (operation) => {
                const id = randomUUID(),
                    original = await openSession(id, type, 1),
                    input = request(),
                    prefix = principalPrefix(type, id),
                    evalCommand = sessionRedisClient.eval.bind(sessionRedisClient),
                    evaluate = vi
                        .spyOn(sessionRedisClient, 'eval')
                        .mockImplementationOnce(async (...args: Parameters<Redis['eval']>) => {
                            await evalCommand(...args);
                            throw new Error('Command timed out');
                        }),
                    mutate = () =>
                        operation === 'open'
                            ? sessionPort.openSession(input, id, type, 1)
                            : sessionPort.rotateSession(input, id, original.refreshCredentialId, original);

                await expect(mutate()).rejects.toMatchObject({ kind: ExceptionKind.DEPENDENCY_UNAVAILABLE });
                expect(evaluate).toHaveBeenCalledTimes(1);

                const before = await sessionRedisClient.hgetall(`${prefix}:s`),
                    replay = await mutate();

                expect(replay.outcome).toBe(ReplaySessionOutcome.REPLAYED);
                expect(await sessionRedisClient.hgetall(`${prefix}:s`)).toEqual(before);
                expect(Object.keys(before)).toHaveLength(operation === 'open' ? 2 : 1);
            },
        );

        it('expires SID fields independently and never revives a closed retained session', async () => {
            const id = randomUUID(),
                first = await openSession(id, type, 1),
                input = request(),
                second = await sessionPort.openSession(input, id, type, 1);

            assert(second.outcome === OpenSessionOutcome.OPENED);

            const { sid } = second.session,
                hash = `${principalPrefix(type, id)}:s`;

            await sessionRedisClient.call('HEXPIRE', hash, 0, 'FIELDS', 1, first.sid);

            expect(await sessionPort.isSessionActive(id, type, first.sid, 1)).toBe(false);
            expect(await sessionPort.isSessionActive(id, type, sid, 1)).toBe(true);

            await sessionPort.closeSession(id, type, sid);
            await sessionPort.closeSession(id, type, sid);

            expect(await sessionPort.openSession(input, id, type, 1)).toMatchObject({
                outcome: ReplaySessionOutcome.REPLAY_UNAVAILABLE,
                session: null,
            });
            expect(await sessionRedisClient.hlen(hash)).toBe(0);
        });

        it.each(['open', 'rotate'] as const)(
            'retains no successful request after %s version rejection and permits a corrected attempt',
            async (operation) => {
                const id = randomUUID(),
                    original = await openSession(id, type, 1),
                    input = request(),
                    prefix = principalPrefix(type, id);

                await sessionPort.setVersion(id, type, 2);

                const rejected =
                    operation === 'open'
                        ? await sessionPort.openSession(input, id, type, 1)
                        : await sessionPort.rotateSession(input, id, original.refreshCredentialId, original);

                expect(rejected).toMatchObject({
                    outcome:
                        operation === 'open'
                            ? OpenSessionOutcome.VERSION_SUPERSEDED
                            : RotateSessionOutcome.VERSION_SUPERSEDED,
                    session: null,
                });
                expect(await sessionRedisClient.exists(`${prefix}:i:${input.key}`)).toBe(0);

                const accepted =
                    operation === 'open'
                        ? await sessionPort.openSession(input, id, type, 2)
                        : await sessionPort.rotateSession(input, id, original.refreshCredentialId, {
                              ...original,
                              sessionVersion: 2,
                          });

                expect(accepted.outcome).toBe(
                    operation === 'open' ? OpenSessionOutcome.OPENED : RotateSessionOutcome.ROTATED,
                );
            },
        );

        it.each(['closed', 'missing-version', 'within-grace', 'reuse'] as const)(
            'preserves rotation %s refusal without retaining successful request metadata',
            async (scenario) => {
                const id = randomUUID(),
                    original = await openSession(id, type, 1),
                    input = request(),
                    prefix = principalPrefix(type, id);

                let expected: RotateSessionOutcome;

                switch (scenario) {
                    case 'closed':
                        await sessionPort.closeSession(id, type, original.sid);
                        expected = RotateSessionOutcome.SESSION_CLOSED;

                        break;
                    case 'missing-version':
                        await sessionRedisClient.del(`${prefix}:v`);
                        expected = RotateSessionOutcome.SESSION_UNAVAILABLE;

                        break;
                    case 'within-grace':
                    case 'reuse':
                        await sessionPort.rotateSession(request(), id, original.refreshCredentialId, original);

                        if (scenario === 'reuse') {
                            await sessionRedisClient.expire(
                                `${prefix}:r:${original.sid}:${original.refreshCredentialId}`,
                                0,
                            );
                        }

                        expected =
                            scenario === 'reuse'
                                ? RotateSessionOutcome.REUSE_DETECTED
                                : RotateSessionOutcome.CONCURRENT_REPLAY;

                        break;
                }

                expect(await sessionPort.rotateSession(input, id, original.refreshCredentialId, original)).toEqual({
                    outcome: expected,
                    session: null,
                });
                expect(await sessionRedisClient.exists(`${prefix}:i:${input.key}`)).toBe(0);
                expect(await sessionPort.isSessionActive(id, type, original.sid, 1)).toBe(scenario === 'within-grace');
            },
        );

        it.each(['revoked', 'missing-version', 'rotated'] as const)(
            'refuses retained opening after the registration is %s without recreating it',
            async (scenario) => {
                const id = randomUUID();

                await openSession(id, type, 1);

                const input = request(),
                    first = await openSession(id, type, 1, input),
                    prefix = principalPrefix(type, id);

                if (scenario === 'revoked') {
                    await sessionPort.setVersion(id, type, 2);
                } else if (scenario === 'missing-version') {
                    await sessionRedisClient.del(`${prefix}:v`);
                } else {
                    const rotationInput = request(),
                        rotated = await sessionPort.rotateSession(rotationInput, id, first.refreshCredentialId, first);

                    expect(rotated.outcome).toBe(RotateSessionOutcome.ROTATED);
                }

                const before = await sessionRedisClient.hgetall(`${prefix}:s`),
                    expected =
                        scenario === 'revoked'
                            ? ReplaySessionOutcome.VERSION_SUPERSEDED
                            : scenario === 'missing-version'
                              ? ReplaySessionOutcome.SESSION_UNAVAILABLE
                              : ReplaySessionOutcome.REPLAY_UNAVAILABLE;

                expect(await sessionPort.findSessionRequestReplay(input, id, type)).toEqual({
                    outcome: expected,
                    session: null,
                });
                expect(await sessionPort.openSession(input, id, type, 1)).toEqual({ outcome: expected, session: null });
                expect(await sessionRedisClient.hgetall(`${prefix}:s`)).toEqual(before);
            },
        );

        it('keeps version updates monotonic without shortening existing retention on repeated or older writes', async () => {
            const id = randomUUID();

            await openSession(id, type, 1);

            const key = `${principalPrefix(type, id)}:v`;

            await sessionRedisClient.expire(key, 2_000_000);

            const deadline = await sessionRedisClient.pexpiretime(key),
                updates = await Promise.allSettled([
                    sessionPort.setVersion(id, type, 9),
                    sessionPort.setVersion(id, type, 2),
                    sessionPort.setVersion(id, type, 9),
                ]);

            expect(updates.map((update) => update.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
            expect(await sessionPort.getVersion(id, type)).toBe(9);
            expect(await sessionRedisClient.pexpiretime(key)).toBeGreaterThanOrEqual(deadline - 1000);
        });
    });
});
