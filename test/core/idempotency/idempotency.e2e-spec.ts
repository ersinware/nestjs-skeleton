/**
 * @file idempotency.e2e-spec.ts
 * @description Exercises real request claims, mutation evidence, jobs, and rollback through production ports.
 */

import type { TestingModule } from '@nestjs/testing';
import { eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { PgBoss } from 'pg-boss';
import { TOKEN_DATABASE_CLIENT } from 'src/core/database';
import {
    IdempotencyModule,
    TOKEN_IDEMPOTENCY_PORT,
    type IdempotencyRequest,
    type IIdempotencyPort,
} from 'src/core/idempotency';
import { idempotency } from 'src/core/idempotency/idempotency.schema';
import { JobQueueModule } from 'src/core/job-queue';
import { TOKEN_JOB_QUEUE_CLIENT } from 'src/core/job-queue/job-queue-client.token';
import { TOKEN_JOB_QUEUE_WRITER_PORT, type IJobQueueWriterPort } from 'src/core/job-queue/port/job-queue-writer.port';
import { audit, AuditModule, TOKEN_AUDIT_PORT, type IAuditPort } from 'src/core/observability/audit';
import { TOKEN_HASHING_PORT, type IHashingPort } from 'src/core/security/hashing';
import { defineAuditAction } from 'src/shared/domain/audit';
import { ExceptionKind, ResourceConflictMessage } from 'src/shared/exception';
import { TestCleaner } from 'test/shared/cleanup/test.cleaner';
import { createTestConfigModule, createTestModule } from 'test/shared/test-module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('PostgreSQL request idempotency', () => {
    TestCleaner.registerForSuite();

    const /**
         * Test-owned queue without a consumer so committed jobs remain observable.
         */
        queueName = `test.idempotency.${randomUUID()}`,
        /**
         * Distinguishes test mutation evidence from production audit actions.
         */
        auditAction = defineAuditAction('TEST_IDEMPOTENCY_COMMITTED');

    let /**
         * Production modules and connections opened for the current scenario.
         */
        module: TestingModule,
        /**
         * Primary client used for transactional writes and independent reads after settlement.
         */
        database: NodePgDatabase,
        /**
         * Request claim and replay contract under test.
         */
        port: IIdempotencyPort,
        /**
         * Real delivery writer participating in the current transaction.
         */
        jobs: IJobQueueWriterPort,
        /**
         * Real evidence writer participating in the current transaction.
         */
        auditPort: IAuditPort;

    /**
     * Allocates an isolated logical request with deliberately sensitive semantic input.
     *
     * @returns A fresh key and its canonical input.
     */
    function createIdempotencyRequest(): IdempotencyRequest {
        return {
            key: randomUUID(),
            canonicalValue: JSON.stringify([
                'POST',
                '/probe',
                'password-secret',
                'token-secret',
                { payload: 'private' },
            ]),
        };
    }

    /**
     * Writes a business row, delivery, and evidence through the same ambient transaction.
     *
     * @param key Logical operation identifier used to observe test-owned effects.
     * @returns Stable replay identity.
     */
    async function writeMutationEffects(key: string): Promise<{ readonly replayResultId: string }> {
        await database.execute(sql`INSERT INTO public.idempotency_probe (id) VALUES (${key})`);
        await jobs.enqueue([{ deliveryId: randomUUID(), aggregateId: key, queueName }]);
        await auditPort.record({ action: auditAction, targetId: key });

        return { replayResultId: key };
    }

    /**
     * Observes all durable effects independently of the adapter result.
     *
     * @param key Test-owned request key.
     * @param count Expected number of records for each durable effect.
     */
    async function expectPersistedEffects(key: string, count: number) {
        const { rows: mutations } = await database.execute(
            sql`SELECT id FROM public.idempotency_probe WHERE id = ${key}`,
        );

        expect(mutations).toHaveLength(count);
        expect(await database.select().from(audit).where(eq(audit.targetId, key))).toHaveLength(count);

        const { rows: deliveries } = await database.execute(
            sql`SELECT id FROM pgboss.job WHERE name = ${queueName} AND data ->> 'aggregateId' = ${key}`,
        );

        expect(deliveries).toHaveLength(count);
        expect(await database.select().from(idempotency).where(eq(idempotency.key, key))).toHaveLength(count);
    }

    beforeEach(async () => {
        module = await createTestModule({
            imports: [createTestConfigModule(), IdempotencyModule, JobQueueModule, AuditModule],
        });

        database = module.get(TOKEN_DATABASE_CLIENT);
        port = module.get(TOKEN_IDEMPOTENCY_PORT);
        jobs = module.get(TOKEN_JOB_QUEUE_WRITER_PORT);
        auditPort = module.get(TOKEN_AUDIT_PORT);

        await module
            .get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT)
            .createQueue(queueName, { policy: 'standard', partition: false });
        await database.execute(
            sql`CREATE TABLE public.idempotency_probe (id uuid PRIMARY KEY DEFERRABLE INITIALLY DEFERRED)`,
        );
    });

    afterEach(async () => {
        try {
            try {
                await module?.get<PgBoss>(TOKEN_JOB_QUEUE_CLIENT).deleteQueue(queueName);
            } finally {
                await database?.execute(sql`DROP TABLE IF EXISTS public.idempotency_probe`);
            }
        } finally {
            await module?.close();
        }
    });

    it.each([
        { resultKind: 'a replay identity', retainIdentity: true },
        { resultKind: 'no replay identity', retainIdentity: false },
    ])('replays committed work with $resultKind without repeating durable effects', async ({ retainIdentity }) => {
        const input = createIdempotencyRequest(),
            result = { replayResultId: retainIdentity ? input.key : null };

        await expect(
            port.execute(input, async () => {
                await writeMutationEffects(input.key);
                return result;
            }),
        ).resolves.toStrictEqual(result);

        const work = vi.fn(() => writeMutationEffects(input.key));

        await expect(port.execute(input, work)).resolves.toStrictEqual(result);
        expect(work).not.toHaveBeenCalled();
        await expectPersistedEffects(input.key, 1);
    });

    it('rejects a different fingerprint without executing its mutation', async () => {
        const input = createIdempotencyRequest();
        await port.execute(input, () => writeMutationEffects(input.key));

        const work = vi.fn(() => writeMutationEffects(input.key));

        await expect(port.execute({ ...input, canonicalValue: 'changed' }, work)).rejects.toMatchObject({
            kind: ExceptionKind.RESOURCE_CONFLICT,
            message: ResourceConflictMessage.IDEMPOTENCY_KEY_CONFLICT,
        });
        expect(work).not.toHaveBeenCalled();
        await expectPersistedEffects(input.key, 1);
    });

    it('rolls back all durable effects when a deferred constraint fails at commit', async () => {
        const input = createIdempotencyRequest(),
            work = vi.fn(async () => {
                const result = await writeMutationEffects(input.key);
                await database.execute(sql`INSERT INTO public.idempotency_probe (id) VALUES (${input.key})`);
                return result;
            });

        await expect(port.execute(input, work)).rejects.toMatchObject({
            cause: { code: '23505', constraint: 'idempotency_probe_pkey' },
        });
        await expect(work.mock.results[0]?.value).resolves.toStrictEqual({ replayResultId: input.key });

        await expectPersistedEffects(input.key, 0);

        await expect(port.execute(input, () => writeMutationEffects(input.key))).resolves.toStrictEqual({
            replayResultId: input.key,
        });
        await expectPersistedEffects(input.key, 1);
    });

    it('persists the purpose-separated digest and minimal replay identity', async () => {
        const input = createIdempotencyRequest();
        await port.execute(input, () => writeMutationEffects(input.key));

        const [retained] = await database.select().from(idempotency).where(eq(idempotency.key, input.key));
        assert(retained);

        const { createdAt, ...claim } = retained;

        expect(claim).toStrictEqual({
            key: input.key,
            fingerprint: module
                .get<IHashingPort>(TOKEN_HASHING_PORT)
                .hmacSha256('postgres:idempotency-fingerprint', input.canonicalValue),
            replayResultId: input.key,
        });
        expect(createdAt).toBeInstanceOf(Date);
    });

    it('replays prepared success before expired proofs or external reads and rejects changed input first', async () => {
        const input = createIdempotencyRequest();

        await port.executePrepared(
            input,
            () => Promise.resolve('proof'),
            () => writeMutationEffects(input.key),
        );

        const prepare = vi.fn(() => Promise.reject(new Error('Expired proof.'))),
            work = vi.fn(() => writeMutationEffects(input.key));

        await expect(port.executePrepared(input, prepare, work)).resolves.toStrictEqual({ replayResultId: input.key });
        await expect(
            port.executePrepared({ ...input, canonicalValue: 'different' }, prepare, work),
        ).rejects.toMatchObject({ kind: ExceptionKind.RESOURCE_CONFLICT });
        expect(prepare).not.toHaveBeenCalled();
        expect(work).not.toHaveBeenCalled();

        await expectPersistedEffects(input.key, 1);
    });

    it('does not retain a failed preparation and allows a later successful attempt with the same key', async () => {
        const input = createIdempotencyRequest(),
            error = new Error('Unavailable proof.'),
            work = vi.fn(() => writeMutationEffects(input.key));

        await expect(port.executePrepared(input, () => Promise.reject(error), work)).rejects.toBe(error);
        expect(work).not.toHaveBeenCalled();

        await expectPersistedEffects(input.key, 0);

        await port.executePrepared(input, () => Promise.resolve('valid'), work);

        await expectPersistedEffects(input.key, 1);
    });

    describe('concurrent claims', () => {
        /**
         * Holds the first transaction until PostgreSQL reports that the competing claim is blocked.
         *
         * @param input Request shared by the competing claims.
         * @param firstWork Work in the transaction that holds the claim first.
         * @param compete Starts the second claim outside the first transaction.
         * @returns The settled outcomes of both attempts.
         */
        async function settleCompetingClaims(
            input: IdempotencyRequest,
            firstWork: () => Promise<{ readonly replayResultId: string }>,
            compete: () => ReturnType<IIdempotencyPort['execute']>,
        ): Promise<readonly PromiseSettledResult<Awaited<ReturnType<IIdempotencyPort['execute']>>>[]> {
            let markStarted!: (pid: number) => void, release!: () => void;

            const transactionStarted = new Promise<number>((resolve) => {
                    markStarted = resolve;
                }),
                gate = new Promise<void>((resolve) => {
                    release = resolve;
                }),
                first = port.execute(input, async () => {
                    const {
                        rows: [backend],
                    } = await database.execute<{ readonly pid: number }>(sql`SELECT pg_backend_pid() AS pid`);

                    assert(backend);
                    markStarted(backend.pid);
                    await gate;

                    return firstWork();
                });

            let outcomes: ReturnType<typeof settleCompetingClaims> = Promise.allSettled([first]);

            try {
                const pid = await Promise.race([
                    transactionStarted,
                    first.then(() => {
                        throw new Error('The first claim completed before the competing claim.');
                    }),
                ]);
                outcomes = Promise.allSettled([first, compete()]);

                await expect
                    .poll(async () => {
                        const {
                            rows: [observation],
                        } = await database.execute<{ readonly blocked: boolean }>(sql`
                        SELECT EXISTS (
                            SELECT 1 FROM pg_stat_activity
                            WHERE pid <> pg_backend_pid()
                                AND datname = current_database()
                                AND ${pid} = ANY(pg_blocking_pids(pid))
                        ) AS blocked
                    `);

                        return observation?.blocked;
                    })
                    .toBe(true);
            } finally {
                release();
                await outcomes;
            }

            return await outcomes;
        }

        it('executes the mutation once and returns the committed result to the waiting claim', async () => {
            const input = createIdempotencyRequest(),
                work = vi.fn(() => writeMutationEffects(input.key)),
                outcomes = await settleCompetingClaims(input, work, () => port.execute(input, work)),
                result = { replayResultId: input.key };

            expect(outcomes).toStrictEqual([
                { status: 'fulfilled', value: result },
                { status: 'fulfilled', value: result },
            ]);
            expect(work).toHaveBeenCalledOnce();

            await expectPersistedEffects(input.key, 1);
        });

        it('lets the waiting claim commit after the first transaction rolls back', async () => {
            const input = createIdempotencyRequest(),
                error = new Error('Intentional rollback.'),
                work = vi.fn(() => writeMutationEffects(input.key)),
                outcomes = await settleCompetingClaims(
                    input,
                    async () => {
                        await writeMutationEffects(input.key);

                        throw error;
                    },
                    () => port.execute(input, work),
                );

            expect(outcomes).toStrictEqual([
                { status: 'rejected', reason: error },
                { status: 'fulfilled', value: { replayResultId: input.key } },
            ]);
            expect(work).toHaveBeenCalledOnce();

            await expectPersistedEffects(input.key, 1);
        });

        it('returns the committed result to a waiting prepared claim whose preparation failed', async () => {
            const input = createIdempotencyRequest(),
                prepare = vi.fn(() => Promise.reject(new Error('Proof expired.'))),
                work = vi.fn(() => writeMutationEffects(input.key)),
                outcomes = await settleCompetingClaims(
                    input,
                    () => writeMutationEffects(input.key),
                    () => port.executePrepared(input, prepare, work),
                ),
                result = { replayResultId: input.key };

            expect(outcomes).toStrictEqual([
                { status: 'fulfilled', value: result },
                { status: 'fulfilled', value: result },
            ]);
            expect(prepare).toHaveBeenCalledOnce();
            expect(work).not.toHaveBeenCalled();

            await expectPersistedEffects(input.key, 1);
        });
    });
});
