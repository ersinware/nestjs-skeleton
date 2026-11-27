/**
 * @file idempotency.adapter.spec.ts
 * @description Verifies request fingerprinting, replay decisions, and preparation failure handling.
 */

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { IdempotencyAdapter } from 'src/core/idempotency/adapter/idempotency.adapter';
import type { idempotency } from 'src/core/idempotency/idempotency.schema';
import type { IdempotencyRequest, IdempotencyResult } from 'src/core/idempotency/port/idempotency.port';
import type { IHashingPort } from 'src/core/security/hashing';
import { ExceptionKind, ResourceConflictMessage } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('IdempotencyAdapter', () => {
    /**
     * Fields the adapter reads to make replay decisions.
     */
    type RetainedClaim = Readonly<Pick<typeof idempotency.$inferSelect, 'fingerprint' | 'replayResultId'>>;

    const /**
         * One logical request shared by the claim and replay scenarios.
         */
        request = {
            key: '00c7a6cd-5bcc-4ac6-9a7c-7a50fe34c48e',
            canonicalValue: '["POST","/probe","credential"]',
        } as const satisfies IdempotencyRequest,
        /**
         * Digest returned by the shared hashing port for this request.
         */
        fingerprint = 'opaque-digest',
        /**
         * Stable identity returned when a prior success is replayed.
         */
        replayResultId = '3bb5a78c-2caf-4115-a601-1231e8faec88';

    let /**
         * Records when the transaction owner is invoked.
         */
        start: Mock<() => void>,
        /**
         * Captures the purpose and canonical input passed to the hashing port.
         */
        hmacSha256: Mock<IHashingPort['hmacSha256']>,
        /**
         * Supplies the retained result of a request lookup.
         */
        read: Mock<() => Promise<readonly RetainedClaim[]>>,
        /**
         * Supplies the result of the claim attempt.
         */
        returning: Mock<() => Promise<readonly Pick<IdempotencyRequest, 'key'>[]>>,
        /**
         * Captures which request fields are persisted with a new claim.
         */
        values: Mock<(claim: Readonly<Pick<typeof idempotency.$inferInsert, 'key' | 'fingerprint'>>) => object>,
        /**
         * Detects attempts to persist replay metadata when no update is expected.
         */
        update: Mock<NodePgDatabase['update']>,
        /**
         * Adapter with fresh dependencies for each test.
         */
        adapter: IdempotencyAdapter;

    beforeEach(() => {
        start = vi.fn<() => void>();
        hmacSha256 = vi.fn<IHashingPort['hmacSha256']>().mockReturnValue(fingerprint);
        read = vi.fn<() => Promise<readonly RetainedClaim[]>>().mockResolvedValue([]);
        returning = vi
            .fn<() => Promise<readonly Pick<IdempotencyRequest, 'key'>[]>>()
            .mockResolvedValue([{ key: request.key }]);
        values = vi.fn<(claim: Readonly<Pick<typeof idempotency.$inferInsert, 'key' | 'fingerprint'>>) => object>();
        values.mockReturnValue({ onConflictDoNothing: () => ({ returning }) });
        update = vi.fn<NodePgDatabase['update']>();
        adapter = new IdempotencyAdapter(
            {
                select: () => ({ from: () => ({ where: read }) }),
                insert: () => ({ values }),
                update,
            } as unknown as NodePgDatabase,
            {
                start: <T>(run: () => Promise<T>): Promise<T> => {
                    start();
                    return run();
                },
                join: <T>(): Promise<T> => Promise.reject(new Error('Expected a new transaction.')),
            },
            {
                hashPassword: vi.fn<IHashingPort['hashPassword']>(),
                verifyPassword: vi.fn<IHashingPort['verifyPassword']>(),
                simulatePasswordVerify: vi.fn<IHashingPort['simulatePasswordVerify']>(),
                hmacSha256,
                verifyHmacSha256: vi.fn<IHashingPort['verifyHmacSha256']>(),
            },
        );
    });

    describe('execute', () => {
        it('claims with a purpose-separated digest and skips the metadata write when there is no replay identity', async () => {
            await expect(adapter.execute(request, () => Promise.resolve({ replayResultId: null }))).resolves.toEqual({
                replayResultId: null,
            });

            expect(hmacSha256).toHaveBeenCalledExactlyOnceWith(
                'postgres:idempotency-fingerprint',
                request.canonicalValue,
            );
            expect(values).toHaveBeenCalledExactlyOnceWith({ key: request.key, fingerprint });
            expect(update).not.toHaveBeenCalled();
        });

        it('returns the retained result without mutating when the claim is already taken by the same request', async () => {
            returning.mockResolvedValue([]);
            read.mockResolvedValue([{ fingerprint, replayResultId: null }]);

            const work = vi.fn<() => Promise<IdempotencyResult>>();

            await expect(adapter.execute(request, work)).resolves.toEqual({ replayResultId: null });

            expect(work).not.toHaveBeenCalled();
        });

        it('rejects an existing claim tied to a different request before mutating', async () => {
            returning.mockResolvedValue([]);
            read.mockResolvedValue([{ fingerprint: 'different-digest', replayResultId }]);

            const work = vi.fn<() => Promise<IdempotencyResult>>();

            await expect(adapter.execute(request, work)).rejects.toMatchObject({
                kind: ExceptionKind.RESOURCE_CONFLICT,
                message: ResourceConflictMessage.IDEMPOTENCY_KEY_CONFLICT,
            });

            expect(work).not.toHaveBeenCalled();
        });

        it('reports a system fault when a conflicting claim has no retained record', async () => {
            returning.mockResolvedValue([]);

            const work = vi.fn<() => Promise<IdempotencyResult>>();

            await expect(adapter.execute(request, work)).rejects.toMatchObject({ kind: ExceptionKind.SYSTEM });

            expect(work).not.toHaveBeenCalled();
        });
    });

    describe('executePrepared', () => {
        it('returns an already retained success without preparing, claiming, or mutating', async () => {
            read.mockResolvedValue([{ fingerprint, replayResultId }]);
            const prepare = vi.fn<() => Promise<string>>(),
                work = vi.fn<(proof: string) => Promise<IdempotencyResult>>();

            await expect(adapter.executePrepared(request, prepare, work)).resolves.toEqual({ replayResultId });

            expect(hmacSha256).toHaveBeenCalledExactlyOnceWith(
                'postgres:idempotency-fingerprint',
                request.canonicalValue,
            );
            expect(prepare).not.toHaveBeenCalled();
            expect(start).not.toHaveBeenCalled();
            expect(work).not.toHaveBeenCalled();
        });

        it('rejects a different retained fingerprint before preparing or mutating', async () => {
            read.mockResolvedValue([{ fingerprint: 'different-digest', replayResultId }]);
            const prepare = vi.fn<() => Promise<string>>(),
                work = vi.fn<(proof: string) => Promise<IdempotencyResult>>();

            await expect(adapter.executePrepared(request, prepare, work)).rejects.toMatchObject({
                kind: ExceptionKind.RESOURCE_CONFLICT,
                message: ResourceConflictMessage.IDEMPOTENCY_KEY_CONFLICT,
            });

            expect(prepare).not.toHaveBeenCalled();
            expect(start).not.toHaveBeenCalled();
            expect(work).not.toHaveBeenCalled();
        });

        it('prepares outside the transaction and passes the prepared value to the mutation', async () => {
            const prepare = vi.fn<() => Promise<string>>().mockResolvedValue('verified-proof'),
                work = vi
                    .fn<(proof: string) => Promise<IdempotencyResult>>()
                    .mockResolvedValue({ replayResultId: null });

            await expect(adapter.executePrepared(request, prepare, work)).resolves.toEqual({ replayResultId: null });

            expect(prepare).toHaveBeenCalledBefore(start);
            expect(returning).toHaveBeenCalledBefore(work);
            expect(work).toHaveBeenCalledExactlyOnceWith('verified-proof');
        });

        it('propagates the preparation failure when the final claim succeeds', async () => {
            const error = new Error('Proof expired.'),
                work = vi.fn<(proof: string) => Promise<IdempotencyResult>>();

            await expect(adapter.executePrepared(request, () => Promise.reject<string>(error), work)).rejects.toBe(
                error,
            );

            expect(returning).toHaveBeenCalledOnce();
            expect(work).not.toHaveBeenCalled();
        });

        it('returns retained success when the final claim finds it after preparation fails', async () => {
            returning.mockResolvedValue([]);
            read.mockResolvedValueOnce([]).mockResolvedValueOnce([{ fingerprint, replayResultId }]);

            const work = vi.fn<(proof: string) => Promise<IdempotencyResult>>();

            await expect(
                adapter.executePrepared(request, () => Promise.reject<string>(new Error('Proof expired.')), work),
            ).resolves.toEqual({ replayResultId });

            expect(work).not.toHaveBeenCalled();
        });

        it('translates an initial connection failure and skips preparation and mutation', async () => {
            const error = Object.assign(new Error('Connection refused.'), { code: 'ECONNREFUSED' }),
                prepare = vi.fn<() => Promise<string>>(),
                work = vi.fn<(proof: string) => Promise<IdempotencyResult>>();

            read.mockRejectedValueOnce(error);

            await expect(adapter.executePrepared(request, prepare, work)).rejects.toMatchObject({
                kind: ExceptionKind.DEPENDENCY_UNAVAILABLE,
                cause: error,
            });

            expect(prepare).not.toHaveBeenCalled();
            expect(start).not.toHaveBeenCalled();
            expect(work).not.toHaveBeenCalled();
        });

        it('propagates an unexpected initial read failure and skips preparation and mutation', async () => {
            const error = new Error('Query error.'),
                prepare = vi.fn<() => Promise<string>>(),
                work = vi.fn<(proof: string) => Promise<IdempotencyResult>>();

            read.mockRejectedValueOnce(error);

            await expect(adapter.executePrepared(request, prepare, work)).rejects.toBe(error);

            expect(prepare).not.toHaveBeenCalled();
            expect(start).not.toHaveBeenCalled();
            expect(work).not.toHaveBeenCalled();
        });
    });
});
