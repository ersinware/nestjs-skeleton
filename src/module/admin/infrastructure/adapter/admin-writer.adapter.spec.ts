/**
 * @file admin-writer.adapter.spec.ts
 * @description Verifies admin persistence failures and durable job handoff.
 */

import { drizzle } from 'drizzle-orm/node-postgres';
import { randomUUID } from 'node:crypto';
import { DatabaseError, Pool, type QueryConfig, type QueryResult } from 'pg';
import type { IJobQueueWriterPort } from 'src/core/job-queue';
import { Admin } from 'src/module/admin/domain/aggregate/admin.aggregate';
import { AdminJobQueue } from 'src/module/admin/domain/job/admin-job-queue.enum';
import { AdminWriterAdapter } from 'src/module/admin/infrastructure/adapter/admin-writer.adapter';
import { DependencyUnavailableMessage, ExceptionKind, ResourceConflictMessage } from 'src/shared/exception';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

vi.mock('node:crypto', { spy: true });

describe('AdminWriterAdapter', () => {
    /**
     * Driver result passed through Drizzle for a write without a returning projection.
     */
    type WriteResult = QueryResult<Readonly<Record<string, unknown>>>;

    /**
     * Promise-based driver overload used by Drizzle for the writer statement.
     */
    type Query = (query: QueryConfig, values: unknown[]) => Promise<WriteResult>;

    const /**
         * Driver response for a write affecting one row.
         */
        writeResult: WriteResult = { command: 'INSERT', rowCount: 1, oid: 0, rows: [], fields: [] },
        /**
         * Delivery identity generated for the pending invitation.
         */
        invitationId = '01960000-0000-4000-8000-000000000012';

    let /**
         * Owns the PostgreSQL driver used for the current test.
         */
        pool: Pool,
        /**
         * Controls the PostgreSQL result while Drizzle builds and executes the write.
         */
        query: Mock<Query>,
        /**
         * Captures jobs handed off for durable delivery.
         */
        enqueue: Mock<IJobQueueWriterPort['enqueue']>,
        /**
         * Writer with a local driver and queue boundary.
         */
        adapter: AdminWriterAdapter,
        /**
         * Pending account that has raised an invitation job.
         */
        admin: Admin;

    beforeEach(() => {
        const database = drizzle({ client: new Pool() });
        pool = database.$client;

        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-10-07T08:00:00Z'));
        vi.mocked(randomUUID).mockReturnValueOnce(invitationId);
        query = vi.spyOn<{ query: Query }, 'query'>(pool, 'query').mockResolvedValue(writeResult);
        enqueue = vi.fn<IJobQueueWriterPort['enqueue']>().mockResolvedValue(undefined);
        adapter = new AdminWriterAdapter(database, { enqueue });
        admin = Admin.create({
            id: '01952f8f-972a-7000-8000-000000000001',
            email: 'admin@example.com',
            name: 'Example Admin',
        });
    });

    afterEach(async () => {
        vi.useRealTimers();

        await pool?.end();
    });

    describe('save', () => {
        it('hands off the invitation job after the database accepts the write', async () => {
            let signalWriteStarted!: () => void, completeWrite!: (result: WriteResult) => void;

            const writeStarted = new Promise<void>((resolve) => {
                    signalWriteStarted = resolve;
                }),
                write = new Promise<WriteResult>((resolve) => {
                    completeWrite = resolve;
                });

            query.mockImplementationOnce(() => {
                signalWriteStarted();
                return write;
            });

            const pending = adapter.save(admin);

            try {
                await Promise.race([writeStarted, pending]);

                expect(query).toHaveBeenCalledOnce();
                expect(enqueue).not.toHaveBeenCalled();
            } finally {
                completeWrite(writeResult);
                await pending;
            }

            expect(enqueue).toHaveBeenCalledExactlyOnceWith([
                { aggregateId: admin.id, deliveryId: invitationId, queueName: AdminJobQueue.INVITE },
            ]);
        });

        it('rejects a stale write without handing off jobs', async () => {
            query.mockResolvedValueOnce({ ...writeResult, rowCount: 0 });

            await expect(adapter.save(admin)).rejects.toMatchObject({
                kind: ExceptionKind.RESOURCE_CONFLICT,
                message: ResourceConflictMessage.CONCURRENT_MODIFICATION,
            });
            expect(enqueue).not.toHaveBeenCalled();
        });

        it('reports an email conflict with its cause and hands off no jobs', async () => {
            const error = Object.assign(new DatabaseError('Duplicate email.', 0, 'error'), {
                code: '23505',
                constraint: 'admin_email_unique',
            });
            query.mockRejectedValueOnce(error);

            await expect(adapter.save(admin)).rejects.toMatchObject({
                kind: ExceptionKind.RESOURCE_CONFLICT,
                message: ResourceConflictMessage.EMAIL_IN_USE,
                cause: { cause: error },
            });
            expect(enqueue).not.toHaveBeenCalled();
        });

        it('reports a database outage with its cause and hands off no jobs', async () => {
            const error = Object.assign(new Error('Connection refused.'), { code: 'ECONNREFUSED' });
            query.mockRejectedValueOnce(error);

            await expect(adapter.save(admin)).rejects.toMatchObject({
                kind: ExceptionKind.DEPENDENCY_UNAVAILABLE,
                message: DependencyUnavailableMessage.DEFAULT,
                cause: { cause: error },
            });
            expect(enqueue).not.toHaveBeenCalled();
        });

        it.each(['admin_root_unique_idx', 'admin_pkey', 'unrecognized_constraint', undefined])(
            'reports a generic conflict for unique violation %s and hands off no jobs',
            async (constraint) => {
                const error = Object.assign(new DatabaseError('Duplicate key.', 0, 'error'), {
                    code: '23505',
                    ...(constraint === undefined ? {} : { constraint }),
                });
                query.mockRejectedValueOnce(error);

                await expect(adapter.save(admin)).rejects.toMatchObject({
                    kind: ExceptionKind.RESOURCE_CONFLICT,
                    message: ResourceConflictMessage.DEFAULT,
                    cause: { cause: error },
                });
                expect(enqueue).not.toHaveBeenCalled();
            },
        );

        it('does not treat a non-unique email constraint violation as an account conflict', async () => {
            const error = Object.assign(new DatabaseError('Check violation.', 0, 'error'), {
                code: '23514',
                constraint: 'admin_email_unique',
            });
            query.mockRejectedValueOnce(error);

            const pending = adapter.save(admin);

            await expect(pending).rejects.not.toHaveProperty('kind');
            await expect(pending).rejects.toHaveProperty('cause', error);
            expect(enqueue).not.toHaveBeenCalled();
        });

        it('leaves an unexpected database error unclassified and hands off no jobs', async () => {
            const error = new Error('Unexpected database failure.');
            query.mockRejectedValueOnce(error);

            const pending = adapter.save(admin);

            await expect(pending).rejects.not.toHaveProperty('kind');
            await expect(pending).rejects.toHaveProperty('cause', error);
            expect(enqueue).not.toHaveBeenCalled();
        });

        it('propagates a failed job handoff to the transaction owner', async () => {
            const error = new Error('Job enqueue failed.');
            enqueue.mockRejectedValueOnce(error);

            await expect(adapter.save(admin)).rejects.toBe(error);
        });
    });
});
