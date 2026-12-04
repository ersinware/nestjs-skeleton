/**
 * @file user-writer.adapter.spec.ts
 * @description Verifies user persistence failures and when aggregate jobs reach the queue.
 */

import { drizzle } from 'drizzle-orm/node-postgres';
import { randomUUID } from 'node:crypto';
import { DatabaseError, Pool, type QueryConfig, type QueryResult } from 'pg';
import type { IJobQueueWriterPort } from 'src/core/job-queue';
import { User } from 'src/module/user/domain/aggregate/user.aggregate';
import { UserJobQueue } from 'src/module/user/domain/job/user-job-queue.enum';
import { buildUserPendingAvatarKey } from 'src/module/user/domain/user-avatar-key.util';
import { UserWriterAdapter } from 'src/module/user/infrastructure/adapter/user-writer.adapter';
import { DependencyUnavailableMessage, ExceptionKind, ResourceConflictMessage } from 'src/shared/exception';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

vi.mock('node:crypto', { spy: true });

describe('UserWriterAdapter', () => {
    /**
     * Driver result passed through Drizzle for a write without a returning projection.
     */
    type WriteResult = QueryResult<Readonly<Record<string, unknown>>>;

    /**
     * Promise-based driver query overload used by Drizzle.
     */
    type Query = (query: QueryConfig, values: unknown[]) => Promise<WriteResult>;

    const /**
         * Driver result for a write that affected one account row.
         */
        writtenRow: WriteResult = { command: 'INSERT', rowCount: 1, oid: 0, rows: [], fields: [] },
        /**
         * Delivery identity generated for the pending activation.
         */
        activationId = '01960000-0000-4000-8000-000000000012';

    let /**
         * Owns the PostgreSQL driver used for the current test.
         */
        pool: Pool,
        /**
         * Controls PostgreSQL results while Drizzle builds the production queries.
         */
        query: Mock<Query>,
        /**
         * Captures the aggregate jobs forwarded for durable delivery.
         */
        enqueue: Mock<IJobQueueWriterPort['enqueue']>,
        /**
         * Fresh writer for each persistence scenario.
         */
        adapter: UserWriterAdapter,
        /**
         * Newly registered user with pending activation and avatar jobs.
         */
        user: User;

    /**
     * Supplies a PostgreSQL unique-constraint failure for the driver boundary.
     *
     * @param constraint Name reported by PostgreSQL
     * @returns The driver error for the violated constraint
     */
    function createUniqueViolation(constraint: string): DatabaseError {
        return Object.assign(new DatabaseError('Duplicate key', 0, 'error'), { code: '23505', constraint });
    }

    beforeEach(() => {
        const database = drizzle({ client: new Pool() });
        pool = database.$client;

        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-10-07T08:00:00Z'));
        vi.mocked(randomUUID).mockReturnValueOnce(activationId);
        query = vi.spyOn<{ query: Query }, 'query'>(pool, 'query').mockResolvedValue(writtenRow);
        enqueue = vi.fn<IJobQueueWriterPort['enqueue']>().mockResolvedValue(undefined);
        adapter = new UserWriterAdapter(database, { enqueue });

        const id = '01960000-0000-7000-8000-000000000011';
        user = User.create({
            id,
            email: 'user@example.test',
            name: 'Example User',
            password: 'password-hash',
            avatarKey: buildUserPendingAvatarKey(id, id),
        });
    });

    afterEach(async () => {
        vi.useRealTimers();

        await pool?.end();
    });

    describe('load', () => {
        it('reports a database outage with its cause', async () => {
            const error = Object.assign(new Error('Connection refused'), { code: 'ECONNREFUSED' });
            query.mockRejectedValueOnce(error);

            await expect(adapter.load(user.id)).rejects.toMatchObject({
                kind: ExceptionKind.DEPENDENCY_UNAVAILABLE,
                cause: { cause: error },
            });
        });

        it('preserves an unexpected database failure', async () => {
            const error = new Error('Unexpected database failure');
            query.mockRejectedValueOnce(error);

            const pending = adapter.load(user.id);

            await expect(pending).rejects.not.toHaveProperty('kind');
            await expect(pending).rejects.toHaveProperty('cause', error);
        });
    });

    describe('save', () => {
        it('rejects a stale write without queueing its jobs', async () => {
            query.mockResolvedValueOnce({ ...writtenRow, rowCount: 0 });

            await expect(adapter.save(user)).rejects.toMatchObject({
                kind: ExceptionKind.RESOURCE_CONFLICT,
                message: ResourceConflictMessage.CONCURRENT_MODIFICATION,
            });
            expect(enqueue).not.toHaveBeenCalled();
        });

        it('reports an email collision and preserves the database cause', async () => {
            const error = createUniqueViolation('user_email_unique');
            query.mockRejectedValueOnce(error);

            await expect(adapter.save(user)).rejects.toMatchObject({
                kind: ExceptionKind.RESOURCE_CONFLICT,
                message: ResourceConflictMessage.EMAIL_IN_USE,
                cause: { cause: error },
            });
            expect(enqueue).not.toHaveBeenCalled();
        });

        it('propagates an unexpected write failure without queueing jobs', async () => {
            const error = new Error('Unexpected database failure');

            query.mockRejectedValueOnce(error);

            const pending = adapter.save(user);

            await expect(pending).rejects.not.toHaveProperty('kind');
            await expect(pending).rejects.toHaveProperty('cause', error);
            expect(enqueue).not.toHaveBeenCalled();
        });
    });

    describe('insert', () => {
        it.each([
            ['user_email_unique', ResourceConflictMessage.EMAIL_IN_USE],
            ['user_pkey', ResourceConflictMessage.DEFAULT],
        ])('maps a %s violation to the corresponding resource conflict', async (constraint, message) => {
            const error = createUniqueViolation(constraint);
            query.mockRejectedValueOnce(error);

            await expect(adapter.insert(user)).rejects.toMatchObject({
                kind: ExceptionKind.RESOURCE_CONFLICT,
                message,
                cause: { cause: error },
            });
            expect(enqueue).not.toHaveBeenCalled();
        });

        it('propagates a unique violation for an unrecognized constraint without queueing jobs', async () => {
            const error = createUniqueViolation('unrecognized_constraint');

            query.mockRejectedValueOnce(error);

            const pending = adapter.insert(user);

            await expect(pending).rejects.not.toHaveProperty('kind');
            await expect(pending).rejects.toHaveProperty('cause', error);
            expect(enqueue).not.toHaveBeenCalled();
        });
    });

    describe.each(['save', 'insert'] as const)('%s persistence boundary', (write) => {
        it('queues the aggregate jobs only after the database write succeeds', async () => {
            let startWrite!: () => void, completeWrite!: (result: WriteResult) => void;

            const writeStarted = new Promise<void>((resolve) => {
                    startWrite = resolve;
                }),
                writeResult = new Promise<WriteResult>((resolve) => {
                    completeWrite = resolve;
                });

            query.mockImplementationOnce(() => {
                startWrite();

                return writeResult;
            });

            const pending = adapter[write](user);

            try {
                await Promise.race([writeStarted, pending]);

                expect(query).toHaveBeenCalledOnce();
                expect(enqueue).not.toHaveBeenCalled();
            } finally {
                completeWrite(writtenRow);
                await pending;
            }

            expect(enqueue).toHaveBeenCalledExactlyOnceWith([
                { aggregateId: user.id, deliveryId: activationId, queueName: UserJobQueue.ACTIVATION },
                { aggregateId: user.id, deliveryId: user.id, queueName: UserJobQueue.AVATAR_FINALIZE },
            ]);
        });

        it('translates a database connection failure without queueing jobs', async () => {
            const error = Object.assign(new Error('Connection refused'), { code: 'ECONNREFUSED' });
            query.mockRejectedValueOnce(error);

            await expect(adapter[write](user)).rejects.toMatchObject({
                kind: ExceptionKind.DEPENDENCY_UNAVAILABLE,
                message: DependencyUnavailableMessage.DEFAULT,
                cause: { cause: error },
            });
            expect(enqueue).not.toHaveBeenCalled();
        });

        it('propagates a failure to enqueue jobs', async () => {
            const error = new Error('Queue refused the jobs');
            enqueue.mockRejectedValueOnce(error);

            await expect(adapter[write](user)).rejects.toBe(error);
        });
    });
});
