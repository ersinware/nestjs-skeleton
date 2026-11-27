/**
 * @file jwt-token.adapter.spec.ts
 * @description Verifies the JWT token adapter's HS256 signing, type discrimination, expiration policy, and failure translation.
 */

import { JsonWebTokenError, JwtService, NotBeforeError, TokenExpiredError } from '@nestjs/jwt';
import { JwtTokenAdapter } from 'src/core/security/token/adapter/jwt-token.adapter';
import type { TokenPayload } from 'src/core/security/token/port/token.port';
import { ExceptionKind, UnauthenticatedMessage } from 'src/shared/exception';
import { nowEpochSeconds } from 'src/shared/time';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('JwtTokenAdapter', () => {
    /**
     * Token claims used to exercise the generic port contract across two discriminators.
     */
    type SamplePayload = TokenPayload<'sample' | 'other'> & {
        /**
         * Subject identifier carried by the signed token.
         */
        readonly sub: string;

        /**
         * Expiration timestamp in Unix epoch seconds.
         */
        readonly exp: number;
    };

    /**
     * Complete decoded JWT envelope inspected on the wire format.
     */
    type DecodedToken = {
        /**
         * Protected JOSE header decoded from the first JWT segment.
         */
        readonly header: {
            /**
             * Signing algorithm declared by the token header.
             */
            readonly alg: string;

            /**
             * Media type declared by the token header.
             */
            readonly typ: string;
        };

        /**
         * Claims decoded from the second JWT segment.
         */
        readonly payload: Readonly<Record<string, unknown>>;

        /**
         * Base64url signature segment from the compact JWT.
         */
        readonly signature: string;
    };

    const /**
         * Dedicated 32-byte signing secret bound to the primary adapter under test.
         */
        secret = 'a'.repeat(32),
        /**
         * Distinct 32-byte signing secret used to verify cross-instance secret isolation.
         */
        otherSecret = 'b'.repeat(32);

    let /**
         * Fresh JWT service backing the adapter in each test.
         */
        jwtService: JwtService,
        /**
         * Adapter instance bound to {@link secret} for each test.
         */
        adapter: JwtTokenAdapter<'sample' | 'other'>;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-09-13T00:00:00.000Z'));
        jwtService = new JwtService();
        adapter = new JwtTokenAdapter(jwtService, secret);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe('signing and round-trip verification', () => {
        it('signs caller claims with pinned HS256 and verifies the matching type payload', async () => {
            const exp = nowEpochSeconds() + 60,
                token = await adapter.sign<SamplePayload>('sample', { sub: 'principal-1', exp });

            expect(jwtService.decode<DecodedToken>(token, { complete: true })).toStrictEqual({
                header: { alg: 'HS256', typ: 'JWT' },
                payload: { sub: 'principal-1', exp, type: 'sample' },
                signature: expect.any(String) as string,
            });
            await expect(adapter.verify<SamplePayload>(token, 'sample')).resolves.toStrictEqual({
                sub: 'principal-1',
                exp,
                type: 'sample',
            });
        });

        it('omits automatic issued-at timestamps so identical claims produce the same token across time', async () => {
            const claims = { sub: 'principal-1', exp: nowEpochSeconds() + 60 } as const,
                first = await adapter.sign<SamplePayload>('sample', claims);

            vi.advanceTimersByTime(30_000);

            const second = await adapter.sign<SamplePayload>('sample', claims);

            expect(second).toBe(first);
            expect(jwtService.decode<Readonly<Record<string, unknown>>>(second)).not.toHaveProperty('iat');
        });

        it('stamps the explicit type discriminator over a conflicting runtime payload property', async () => {
            const exp = nowEpochSeconds() + 60,
                token = await adapter.sign<SamplePayload>('sample', { sub: 'principal-1', exp, type: 'other' } as Omit<
                    SamplePayload,
                    'type'
                >);

            await expect(adapter.verify<SamplePayload>(token, 'sample')).resolves.toStrictEqual({
                sub: 'principal-1',
                exp,
                type: 'sample',
            });
            await expect(adapter.verify<SamplePayload>(token, 'other')).rejects.toMatchObject({
                kind: ExceptionKind.UNAUTHENTICATED,
                message: UnauthenticatedMessage.DEFAULT,
            });
        });
    });

    describe('type discrimination', () => {
        it('rejects a valid token whose type claim does not match the expected type without attaching a cause', async () => {
            const rejected: unknown = await adapter
                .verify<SamplePayload>(
                    await adapter.sign<SamplePayload>('sample', {
                        sub: 'principal-1',
                        exp: nowEpochSeconds() + 60,
                    }),
                    'other',
                )
                .catch((error: unknown) => error);

            expect(rejected).toMatchObject({
                kind: ExceptionKind.UNAUTHENTICATED,
                message: UnauthenticatedMessage.DEFAULT,
            });
            expect(rejected).not.toHaveProperty('cause');
        });

        it.each<readonly [string, () => Promise<string>]>([
            [
                'an HS256 object payload without a type claim',
                () =>
                    jwtService.signAsync(
                        { sub: 'principal-1', exp: nowEpochSeconds() + 60 },
                        { secret, algorithm: 'HS256' },
                    ),
            ],
            ['a signed raw string payload', () => jwtService.signAsync('raw-payload', { secret })],
            [
                'a nullish verified payload',
                async () => {
                    vi.spyOn(jwtService, 'verifyAsync').mockResolvedValueOnce(null as unknown as SamplePayload);
                    return Promise.resolve('placeholder-token');
                },
            ],
        ])('rejects %s as unauthenticated', async (_, prepareToken) => {
            const rejected: unknown = await adapter
                .verify<SamplePayload>(await prepareToken(), 'sample')
                .catch((error: unknown) => error);

            expect(rejected).toMatchObject({
                kind: ExceptionKind.UNAUTHENTICATED,
                message: UnauthenticatedMessage.DEFAULT,
            });
            expect(rejected).not.toHaveProperty('cause');
        });
    });

    describe('expiration policy', () => {
        it.each<readonly [string, (token: string) => Promise<SamplePayload>]>([
            ['verify options are omitted', (token) => adapter.verify<SamplePayload>(token, 'sample')],
            ['ignoreExpiration is omitted from options', (token) => adapter.verify<SamplePayload>(token, 'sample', {})],
            [
                'ignoreExpiration is false',
                (token) => adapter.verify<SamplePayload>(token, 'sample', { ignoreExpiration: false }),
            ],
        ])('rejects an expired token when %s', async (_, verifyToken) => {
            const exp = nowEpochSeconds() + 60,
                token = await adapter.sign<SamplePayload>('sample', { sub: 'principal-1', exp });

            vi.setSystemTime(exp * 1_000);

            await expect(verifyToken(token)).rejects.toMatchObject({
                kind: ExceptionKind.UNAUTHENTICATED,
                message: UnauthenticatedMessage.DEFAULT,
                cause: expect.any(TokenExpiredError) as TokenExpiredError,
            });
        });

        it('returns the verified payload for an expired token when ignoreExpiration is true', async () => {
            const exp = nowEpochSeconds() + 60,
                token = await adapter.sign<SamplePayload>('sample', { sub: 'principal-1', exp });

            vi.setSystemTime((exp + 300) * 1_000);

            await expect(
                adapter.verify<SamplePayload>(token, 'sample', { ignoreExpiration: true }),
            ).resolves.toStrictEqual({
                sub: 'principal-1',
                exp,
                type: 'sample',
            });
        });

        it.each<readonly [string, () => Promise<string>]>([
            [
                'signed with another secret',
                () =>
                    new JwtTokenAdapter<'sample' | 'other'>(jwtService, otherSecret).sign<SamplePayload>('sample', {
                        sub: 'principal-1',
                        exp: nowEpochSeconds() + 60,
                    }),
            ],
            [
                'signed with HS384',
                () =>
                    jwtService.signAsync(
                        { sub: 'principal-1', exp: nowEpochSeconds() + 60, type: 'sample' },
                        { secret, algorithm: 'HS384' },
                    ),
            ],
        ])('still rejects an expired token %s when ignoreExpiration is true', async (_, createToken) => {
            const exp = nowEpochSeconds() + 60,
                token = await createToken();

            vi.setSystemTime((exp + 300) * 1_000);

            await expect(
                adapter.verify<SamplePayload>(token, 'sample', { ignoreExpiration: true }),
            ).rejects.toMatchObject({
                kind: ExceptionKind.UNAUTHENTICATED,
                message: UnauthenticatedMessage.DEFAULT,
                cause: expect.any(JsonWebTokenError) as JsonWebTokenError,
            });
        });

        it('still rejects an expired token with an unexpected type when ignoreExpiration is true', async () => {
            const exp = nowEpochSeconds() + 60,
                token = await adapter.sign<SamplePayload>('other', { sub: 'principal-1', exp });

            vi.setSystemTime((exp + 300) * 1_000);

            const rejected: unknown = await adapter
                .verify<SamplePayload>(token, 'sample', { ignoreExpiration: true })
                .catch((error: unknown) => error);

            expect(rejected).toMatchObject({
                kind: ExceptionKind.UNAUTHENTICATED,
                message: UnauthenticatedMessage.DEFAULT,
            });
            expect(rejected).not.toHaveProperty('cause');
        });
    });

    describe('JWT verification failures', () => {
        it.each<readonly [string, () => Promise<string>, typeof JsonWebTokenError | typeof NotBeforeError]>([
            [
                'a token signed with a different secret',
                () =>
                    new JwtTokenAdapter<'sample' | 'other'>(jwtService, otherSecret).sign<SamplePayload>('sample', {
                        sub: 'principal-1',
                        exp: nowEpochSeconds() + 60,
                    }),
                JsonWebTokenError,
            ],
            [
                'a token signed with HS384',
                () =>
                    jwtService.signAsync(
                        { sub: 'principal-1', exp: nowEpochSeconds() + 60, type: 'sample' },
                        { secret, algorithm: 'HS384' },
                    ),
                JsonWebTokenError,
            ],
            [
                'an unsigned alg:none token',
                () => {
                    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url'),
                        payload = Buffer.from(
                            JSON.stringify({ sub: 'principal-1', exp: nowEpochSeconds() + 60, type: 'sample' }),
                        ).toString('base64url');

                    return Promise.resolve(`${header}.${payload}.`);
                },
                JsonWebTokenError,
            ],
            [
                'a token with a tampered payload',
                async () => {
                    const [header, , signature] = (
                        await adapter.sign<SamplePayload>('sample', {
                            sub: 'principal-1',
                            exp: nowEpochSeconds() + 60,
                        })
                    ).split('.');

                    if (!header || !signature) {
                        throw new Error('Expected the signed token to contain a header and signature.');
                    }

                    const tamperedPayload = Buffer.from(
                        JSON.stringify({ sub: 'principal-2', exp: nowEpochSeconds() + 60, type: 'sample' }),
                    ).toString('base64url');

                    return `${header}.${tamperedPayload}.${signature}`;
                },
                JsonWebTokenError,
            ],
            [
                'a token before its not-before time',
                () => {
                    const now = nowEpochSeconds();

                    return jwtService.signAsync(
                        { sub: 'principal-1', nbf: now + 30, exp: now + 60, type: 'sample' },
                        { secret, algorithm: 'HS256' },
                    );
                },
                NotBeforeError,
            ],
            ['a malformed token', () => Promise.resolve('not-a-jwt'), JsonWebTokenError],
            ['an empty token', () => Promise.resolve(''), JsonWebTokenError],
        ])('translates %s into UnauthenticatedException with cause', async (_, createToken, ExpectedCause) => {
            await expect(adapter.verify<SamplePayload>(await createToken(), 'sample')).rejects.toMatchObject({
                kind: ExceptionKind.UNAUTHENTICATED,
                message: UnauthenticatedMessage.DEFAULT,
                cause: expect.any(ExpectedCause) as JsonWebTokenError,
            });
        });
    });

    describe('unexpected dependency failures', () => {
        it('propagates non-JWT failures from signAsync unchanged', async () => {
            const error = new Error('Unexpected signer failure.');
            vi.spyOn(jwtService, 'signAsync').mockRejectedValueOnce(error);

            await expect(
                adapter.sign<SamplePayload>('sample', { sub: 'principal-1', exp: nowEpochSeconds() + 60 }),
            ).rejects.toBe(error);
        });

        it.each([new Error('Unexpected verifier failure.'), new TypeError('Invalid verifier state.')])(
            'propagates %s from verifyAsync unchanged',
            async (error) => {
                vi.spyOn(jwtService, 'verifyAsync').mockRejectedValueOnce(error);

                await expect(adapter.verify<SamplePayload>('token', 'sample')).rejects.toBe(error);
            },
        );
    });
});
