/**
 * @file job-queue-operations.controller.e2e-spec.ts
 * @description Verifies dead-letter HTTP contracts, durable operator evidence, and redrive settlement.
 */

import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { PgBoss } from 'pg-boss';
import { TOKEN_DATABASE_CLIENT } from 'src/core/database';
import { ResponsePaginationDto } from 'src/core/http';
import {
    JOB_QUEUE_DEAD_LETTER,
    JOB_QUEUE_DEAD_LETTER_REDRIVE,
    TOKEN_JOB_QUEUE_DEAD_LETTER_OPERATOR_PORT,
    type IJobQueueDeadLetterOperatorPort,
} from 'src/core/job-queue';
import { TOKEN_JOB_QUEUE_CLIENT } from 'src/core/job-queue/job-queue-client.token';
import { TOKEN_AUDIT_PORT, type IAuditPort } from 'src/core/observability/audit';
import { ResponseDeadLetterJobDto } from 'src/module/job-queue-operations/presentation/dto/response-dead-letter-job.dto';
import { ResponseDeadLetterRedriveDto } from 'src/module/job-queue-operations/presentation/dto/response-dead-letter-redrive.dto';
import { JobQueueOperationsAuditAction } from 'src/module/job-queue-operations/shared/job-queue-operations-audit';
import { Permission, PrincipalType } from 'src/shared/domain/principal';
import request from 'supertest';
import { readAudit } from 'test/shared/audit-query.util';
import { expectDataArrayDto, expectDataDto } from 'test/shared/dto-assertion.util';
import { expectHttpErrorResponse, expectRateLimitedResponse } from 'test/shared/http-assertion.util';
import { openAdminSession, openUserSession } from 'test/shared/session-token.fixture';
import { TestApp } from 'test/shared/test-app';
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('Job queue operations HTTP', () => {
    const /**
         * Runs the production application with fresh data for each scenario.
         */
        testApp = TestApp.registerForSuite(),
        /**
         * Lists jobs held in the shared dead-letter queue.
         */
        jobPath = '/api/v1/job-operation/dead-letter/job',
        /**
         * Starts operations and lists their retained lifecycle states.
         */
        redrivePath = '/api/v1/job-operation/dead-letter/redrive',
        /**
         * Discards selected jobs from the shared dead-letter queue.
         */
        discardJobPath = `${jobPath}/discard`,
        /**
         * Discards selected failed redrive operations.
         */
        discardRedrivePath = `${redrivePath}/discard`,
        /**
         * Tracks temporary source queues owned by the scenario.
         */
        sourceQueues = new Set<string>();

    let /**
         * Supertest client for the scenario's listening application.
         */
        http: ReturnType<typeof request>,
        /**
         * Production client used to arrange jobs and observe their durable state.
         */
        boss: PgBoss,
        /**
         * Primary connection used to seed retained states and read committed audit records.
         */
        database: NodePgDatabase;

    /**
     * Creates a queue with no worker so redriven jobs can be observed before consumption.
     *
     * @param queue Isolated fixture queue name.
     */
    async function createSourceQueue(queue: string) {
        sourceQueues.add(queue);
        await boss.createQueue(queue, { retryLimit: 0, deadLetter: JOB_QUEUE_DEAD_LETTER });
    }

    /**
     * Uses the real failure transition to produce a DLQ copy with authentic provenance.
     *
     * @param sourceName Queue whose job fails.
     * @returns Identities shared by the source job, DLQ copy, and redriven work.
     */
    async function failSourceJob(sourceName: string): Promise<{
        readonly sourceId: string;
        readonly deliveryId: string;
        readonly aggregateId: string;
        readonly deadLetterId: string;
    }> {
        const deliveryId = randomUUID(),
            aggregateId = uuidv7(),
            sourceId = await boss.send(sourceName, { deliveryId, aggregateId, privateField: 'private-payload' });

        assert.ok(sourceId);

        await boss.fail(sourceName, sourceId, { message: 'Private failure output.' });

        const {
            rows: [deadLetterJob],
        } = await database.execute<{ readonly id: string }>(sql`
            SELECT id FROM pgboss.job WHERE name = ${JOB_QUEUE_DEAD_LETTER} AND source_id = ${sourceId}
        `);

        assert.ok(deadLetterJob);

        return { sourceId, deliveryId, aggregateId, deadLetterId: deadLetterJob.id };
    }

    /**
     * Seeds a retained redrive state without letting the worker claim the fixture.
     *
     * @param state Lifecycle state needed by the route.
     * @returns Persisted orchestration job identifier.
     */
    async function seedRedrive(state: 'created' | 'completed' | 'failed'): Promise<string> {
        const id = await boss.send(
            JOB_QUEUE_DEAD_LETTER_REDRIVE,
            { privateField: 'private-payload' },
            { startAfter: 300 },
        );
        assert.ok(id);

        await database.execute(sql`
            UPDATE pgboss.job
            SET state = ${state}::pgboss.job_state,
                completed_on = CASE WHEN ${state} = 'created' THEN NULL ELSE now() END
            WHERE name = ${JOB_QUEUE_DEAD_LETTER_REDRIVE} AND id = ${id}
        `);

        return id;
    }

    /**
     * Seeds a selectable record for one of the discard routes.
     *
     * @param queue Queue targeted by the discard.
     * @returns Persisted job identifier.
     */
    async function seedDiscardJob(queue: string): Promise<string> {
        if (queue === JOB_QUEUE_DEAD_LETTER_REDRIVE) {
            return await seedRedrive('failed');
        }

        const id = await boss.send(queue, {});
        assert.ok(id);

        return id;
    }

    beforeEach(async () => {
        http = request(await testApp.getUrl());
        boss = testApp.get(TOKEN_JOB_QUEUE_CLIENT);
        database = testApp.get(TOKEN_DATABASE_CLIENT);
    });

    afterEach(async () => {
        try {
            for (const queue of sourceQueues) {
                await boss.deleteQueue(queue);
            }
        } finally {
            sourceQueues.clear();
        }
    });

    describe('Listings', () => {
        it.each([jobPath, redrivePath])('enforces access policies and pagination on %s', async (path) => {
            await expectHttpErrorResponse(http.get(path), 401);
            await expectHttpErrorResponse(http.get(path).auth('invalid-token', { type: 'bearer' }), 401);

            await http
                .head(path)
                .expect(401)
                .expect(({ text }) => expect(text).toBeUndefined())
                .expect('Cache-Control', 'no-store');

            const deniedToken = await openAdminSession(testApp, uuidv7(), [Permission.JOB_DEAD_LETTER_DISCARD]);

            await expectHttpErrorResponse(http.get(path).auth(deniedToken, { type: 'bearer' }), 403);

            await http
                .head(path)
                .auth(deniedToken, { type: 'bearer' })
                .expect(403)
                .expect(({ text }) => expect(text).toBeUndefined())
                .expect('Cache-Control', 'no-store');

            const token = await openAdminSession(testApp, uuidv7(), [Permission.JOB_DEAD_LETTER_READ]);

            for (const query of [
                { page: 0 },
                { page: 'invalid' },
                { limit: 0 },
                { limit: 101 },
                { limit: 1.5 },
                { page: 102, limit: 100 },
                { unknown: true },
            ] as const) {
                await expectHttpErrorResponse(http.get(path).auth(token, { type: 'bearer' }).query(query), 400);
            }

            const response = await http
                .get(path)
                .auth(token, { type: 'bearer' })
                .expect(200)
                .expect('Cache-Control', 'private, no-cache')
                .expect('Content-Type', /application\/json/u);

            expect(expectDataDto(response.body, ResponsePaginationDto)).toMatchObject({
                items: [],
                total: 0,
                limit: 20,
                page: 1,
            });

            await http.get(path).auth(token, { type: 'bearer' }).query({ page: 101, limit: 100 }).expect(200);

            const etag = response.headers['etag'];
            assert.ok(etag);

            await http
                .head(path)
                .auth(token, { type: 'bearer' })
                .expect(200)
                .expect(({ text }) => expect(text).toBeUndefined())
                .expect('Cache-Control', 'private, no-cache')
                .expect('ETag', etag);
            await http
                .get(path)
                .auth(token, { type: 'bearer' })
                .set('If-None-Match', etag)
                .expect(304, '')
                .expect('ETag', etag)
                .expect('Cache-Control', 'private, no-cache');
        });

        it('paginates newest dead-letter jobs and exposes only their provenance', async () => {
            const sourceName = 'e2e-job-operations-list';

            await createSourceQueue(sourceName);

            const older = await failSourceJob(sourceName);
            await database.execute(sql`
                UPDATE pgboss.job SET created_on = '2026-01-01T00:00:00Z'
                WHERE name = ${JOB_QUEUE_DEAD_LETTER} AND id = ${older.deadLetterId}
            `);

            const token = await openAdminSession(testApp, uuidv7(), [Permission.JOB_DEAD_LETTER_READ]);

            for (const [index, job] of ([await failSourceJob(sourceName), older] as const).entries()) {
                const page = index + 1,
                    data = expectDataDto(
                        (await http.get(jobPath).auth(token, { type: 'bearer' }).query({ page, limit: 1 }).expect(200))
                            .body,
                        ResponsePaginationDto,
                    );

                expect(data).toMatchObject({ page, limit: 1, total: 2, totalPages: 2 });
                expect(expectDataArrayDto({ data: data.items }, ResponseDeadLetterJobDto)).toStrictEqual([
                    {
                        id: job.deadLetterId,
                        sourceName,
                        sourceId: job.sourceId,
                        deliveryId: job.deliveryId,
                        aggregateId: job.aggregateId,
                        sourceRetryCount: 0,
                        createdOn: expect.any(String) as unknown,
                        sourceCreatedOn: expect.any(String) as unknown,
                    },
                ]);
            }
        });

        it('masks invalid stored provenance as an internal error', async () => {
            await seedDiscardJob(JOB_QUEUE_DEAD_LETTER);

            await expectHttpErrorResponse(
                http.get(jobPath).auth(await openAdminSession(testApp, uuidv7(), [Permission.JOB_DEAD_LETTER_READ]), {
                    type: 'bearer',
                }),
                500,
            );
        });

        it('paginates retained redrives and publishes only their lifecycle summary', async () => {
            const failed = await seedRedrive('failed');
            await database.execute(sql`
                UPDATE pgboss.job SET created_on = '2026-01-01T00:00:00Z'
                WHERE name = ${JOB_QUEUE_DEAD_LETTER_REDRIVE} AND id = ${failed}
            `);

            const token = await openAdminSession(testApp, uuidv7(), [Permission.JOB_DEAD_LETTER_READ]);

            for (const { id, status, completedOn, page } of [
                { id: await seedRedrive('created'), status: 'ACCEPTED', completedOn: null, page: 1 },
                { id: failed, status: 'FAILED', completedOn: expect.any(String) as unknown, page: 2 },
            ] as const) {
                const data = expectDataDto(
                    (await http.get(redrivePath).auth(token, { type: 'bearer' }).query({ page, limit: 1 }).expect(200))
                        .body,
                    ResponsePaginationDto,
                );

                expect(data).toMatchObject({ page, limit: 1, total: 2, totalPages: 2 });
                expect(expectDataArrayDto({ data: data.items }, ResponseDeadLetterRedriveDto)).toStrictEqual([
                    { id, status, completedOn, createdOn: expect.any(String) as unknown },
                ]);
            }
        });
    });

    describe('Mutation admission', () => {
        it.each([
            { path: redrivePath, permission: Permission.JOB_DEAD_LETTER_REDRIVE },
            { path: discardJobPath, permission: Permission.JOB_DEAD_LETTER_DISCARD },
            { path: discardRedrivePath, permission: Permission.JOB_DEAD_LETTER_DISCARD },
        ] as const)('requires the matching permission and a UUID v4 key for $path', async ({ path, permission }) => {
            const payload = { ids: [randomUUID()] } as const;
            await expectHttpErrorResponse(http.post(path).set('Idempotency-Key', randomUUID()).send(payload), 401);

            const actorId = uuidv7();

            await expectHttpErrorResponse(
                http
                    .post(path)
                    .auth(await openAdminSession(testApp, actorId, [Permission.JOB_DEAD_LETTER_READ]), {
                        type: 'bearer',
                    })
                    .set('Idempotency-Key', randomUUID())
                    .send(payload),
                403,
            );
            await expectHttpErrorResponse(
                http
                    .post(path)
                    .auth(await openUserSession(testApp, uuidv7(), []), { type: 'bearer' })
                    .set('Idempotency-Key', randomUUID())
                    .send(payload),
                403,
            );

            const token = await openAdminSession(testApp, actorId, [permission]);

            await expectHttpErrorResponse(http.post(path).auth(token, { type: 'bearer' }).send(payload), 400);
            await expectHttpErrorResponse(
                http.post(path).auth(token, { type: 'bearer' }).set('Idempotency-Key', uuidv7()).send(payload),
                400,
            );

            expect(await boss.findJobs(JOB_QUEUE_DEAD_LETTER_REDRIVE)).toStrictEqual([]);

            for (const action of Object.values(JobQueueOperationsAuditAction)) {
                expect(await readAudit(database, actorId, action)).toStrictEqual([]);
            }
        });

        it('shares the principal mutation budget across redrive and discard', async () => {
            const actorId = uuidv7(),
                token = await openAdminSession(testApp, actorId, [
                    Permission.JOB_DEAD_LETTER_REDRIVE,
                    Permission.JOB_DEAD_LETTER_DISCARD,
                ]);

            for (let attempt = 0; attempt < 3; attempt++) {
                await expectHttpErrorResponse(
                    http
                        .post(discardJobPath)
                        .auth(token, { type: 'bearer' })
                        .set('Idempotency-Key', randomUUID())
                        .send({ ids: [randomUUID()] }),
                    404,
                );
            }

            await expectRateLimitedResponse(
                http.post(redrivePath).auth(token, { type: 'bearer' }).set('Idempotency-Key', randomUUID()),
                30,
            );

            expect(await boss.findJobs(JOB_QUEUE_DEAD_LETTER_REDRIVE)).toStrictEqual([]);
            expect(
                await readAudit(database, actorId, JobQueueOperationsAuditAction.JOB_DEAD_LETTER_REDRIVE_REQUESTED),
            ).toStrictEqual([]);
        });
    });

    describe.each([
        {
            path: discardJobPath,
            queue: JOB_QUEUE_DEAD_LETTER,
            action: JobQueueOperationsAuditAction.JOB_DEAD_LETTER_DISCARDED,
        },
        {
            path: discardRedrivePath,
            queue: JOB_QUEUE_DEAD_LETTER_REDRIVE,
            action: JobQueueOperationsAuditAction.JOB_DEAD_LETTER_REDRIVE_DISCARDED,
        },
    ] as const)('Discard via $path', ({ path, queue, action }) => {
        it('validates exact sets and accepts the maximum list size', async () => {
            const token = await openAdminSession(testApp, uuidv7(), [Permission.JOB_DEAD_LETTER_DISCARD]);

            await expectHttpErrorResponse(
                http.post(path).auth(token, { type: 'bearer' }).set('Idempotency-Key', randomUUID()).send({}),
                400,
            );
            await expectHttpErrorResponse(
                http.post(path).auth(token, { type: 'bearer' }).set('Idempotency-Key', randomUUID()).send({ ids: [] }),
                400,
            );
            await expectHttpErrorResponse(
                http
                    .post(path)
                    .auth(token, { type: 'bearer' })
                    .set('Idempotency-Key', randomUUID())
                    .send({ ids: ['invalid'] }),
                400,
            );

            const anotherToken = await openAdminSession(testApp, uuidv7(), [Permission.JOB_DEAD_LETTER_DISCARD]),
                duplicateId = randomUUID();

            await expectHttpErrorResponse(
                http
                    .post(path)
                    .auth(anotherToken, { type: 'bearer' })
                    .set('Idempotency-Key', randomUUID())
                    .send({ ids: [duplicateId, duplicateId] }),
                400,
            );

            const maximumIds = Array.from({ length: 100 }, () => randomUUID());

            await expectHttpErrorResponse(
                http
                    .post(path)
                    .auth(anotherToken, { type: 'bearer' })
                    .set('Idempotency-Key', randomUUID())
                    .send({ ids: [...maximumIds, randomUUID()] }),
                400,
            );
            await expectHttpErrorResponse(
                http
                    .post(path)
                    .auth(anotherToken, { type: 'bearer' })
                    .set('Idempotency-Key', randomUUID())
                    .send({ ids: maximumIds }),
                404,
            );
        });

        it('discards only the selected jobs and replays reordered IDs without a second audit', async () => {
            const firstId = await seedDiscardJob(queue),
                secondId = await seedDiscardJob(queue),
                unselectedId = await seedDiscardJob(queue),
                actorId = uuidv7(),
                token = await openAdminSession(testApp, actorId, [Permission.JOB_DEAD_LETTER_DISCARD]),
                key = randomUUID(),
                ids = [firstId, secondId] as const;

            for (const selection of [ids, [secondId, firstId]] as const) {
                await http
                    .post(path)
                    .auth(token, { type: 'bearer' })
                    .set('Idempotency-Key', key)
                    .send({ ids: selection })
                    .expect(204, '')
                    .expect('Cache-Control', 'no-store');
            }

            await expectHttpErrorResponse(
                http
                    .post(path)
                    .auth(token, { type: 'bearer' })
                    .set('Idempotency-Key', key)
                    .send({ ids: [unselectedId] }),
                409,
            );

            expect((await boss.findJobs(queue)).map(({ id }) => id)).toStrictEqual([unselectedId]);
            expect(await readAudit(database, actorId, action)).toMatchObject([
                {
                    actorType: PrincipalType.ADMIN,
                    method: 'POST',
                    route: path,
                    detail: { ids },
                },
            ]);
        });

        it('keeps the entire selection when one ID belongs to another queue', async () => {
            const selectedId = await seedDiscardJob(queue),
                otherQueue = queue === JOB_QUEUE_DEAD_LETTER ? JOB_QUEUE_DEAD_LETTER_REDRIVE : JOB_QUEUE_DEAD_LETTER,
                otherId = await seedDiscardJob(otherQueue),
                actorId = uuidv7();

            await expectHttpErrorResponse(
                http
                    .post(path)
                    .auth(await openAdminSession(testApp, actorId, [Permission.JOB_DEAD_LETTER_DISCARD]), {
                        type: 'bearer',
                    })
                    .set('Idempotency-Key', randomUUID())
                    .send({ ids: [selectedId, otherId] }),
                404,
            );

            expect(await boss.findJobs(queue, { id: selectedId })).toHaveLength(1);
            expect(await boss.findJobs(otherQueue, { id: otherId })).toHaveLength(1);
            expect(await readAudit(database, actorId, action)).toStrictEqual([]);
        });

        it('rolls back deletion if durable audit fails and allows the same key to retry', async () => {
            const id = await seedDiscardJob(queue),
                actorId = uuidv7(),
                token = await openAdminSession(testApp, actorId, [Permission.JOB_DEAD_LETTER_DISCARD]);

            vi.spyOn(testApp.get<IAuditPort>(TOKEN_AUDIT_PORT), 'record').mockRejectedValueOnce(
                new Error('Test audit failure.'),
            );

            const key = randomUUID(),
                selection = { ids: [id] } as const;

            await expectHttpErrorResponse(
                http.post(path).auth(token, { type: 'bearer' }).set('Idempotency-Key', key).send(selection),
                500,
            );

            const jobFilter = { id } as const;

            expect(await boss.findJobs(queue, jobFilter)).toHaveLength(1);
            expect(await readAudit(database, actorId, action)).toStrictEqual([]);

            await http
                .post(path)
                .auth(token, { type: 'bearer' })
                .set('Idempotency-Key', key)
                .send(selection)
                .expect(204);

            expect(await boss.findJobs(queue, jobFilter)).toStrictEqual([]);
            expect(await readAudit(database, actorId, action)).toHaveLength(1);
        });

        it('allows only one overlapping discard with different keys to commit', async () => {
            const id = await seedDiscardJob(queue),
                actorId = uuidv7(),
                token = await openAdminSession(testApp, actorId, [Permission.JOB_DEAD_LETTER_DISCARD]),
                selection = { ids: [id] } as const;

            expect(
                (
                    await Promise.allSettled([
                        http
                            .post(path)
                            .auth(token, { type: 'bearer' })
                            .set('Idempotency-Key', randomUUID())
                            .send(selection),
                        http
                            .post(path)
                            .auth(token, { type: 'bearer' })
                            .set('Idempotency-Key', randomUUID())
                            .send(selection),
                    ])
                )
                    .map((result) => (result.status === 'fulfilled' ? result.value.status : result.status))
                    .sort(),
            ).toStrictEqual([204, 404]);
            expect(await boss.findJobs(queue, { id })).toStrictEqual([]);
            expect(await readAudit(database, actorId, action)).toHaveLength(1);
        });

        it('replays an overlapping request with the same key and rejects replay by another operator', async () => {
            const id = await seedDiscardJob(queue),
                actorId = uuidv7(),
                token = await openAdminSession(testApp, actorId, [Permission.JOB_DEAD_LETTER_DISCARD]),
                key = randomUUID(),
                selection = { ids: [id] } as const,
                successfulDiscard = { status: 'fulfilled', value: { status: 204 } } as const;

            expect(
                await Promise.allSettled([
                    http.post(path).auth(token, { type: 'bearer' }).set('Idempotency-Key', key).send(selection),
                    http.post(path).auth(token, { type: 'bearer' }).set('Idempotency-Key', key).send(selection),
                ]),
            ).toMatchObject([successfulDiscard, successfulDiscard]);

            const otherActorId = uuidv7();

            await expectHttpErrorResponse(
                http
                    .post(path)
                    .auth(await openAdminSession(testApp, otherActorId, [Permission.JOB_DEAD_LETTER_DISCARD]), {
                        type: 'bearer',
                    })
                    .set('Idempotency-Key', key)
                    .send(selection),
                409,
            );

            expect(await boss.findJobs(queue, { id })).toStrictEqual([]);
            expect(await readAudit(database, actorId, action)).toHaveLength(1);
            expect(await readAudit(database, otherActorId, action)).toStrictEqual([]);
        });
    });

    describe('Redrive', () => {
        /**
         * Identifies the durable evidence written when a redrive is accepted.
         */
        const redriveRequestedAction = JobQueueOperationsAuditAction.JOB_DEAD_LETTER_REDRIVE_REQUESTED;

        it('rejects a mixed failed and non-failed redrive discard without removing either', async () => {
            const ids = [await seedRedrive('failed'), await seedRedrive('completed')] as const,
                actorId = uuidv7();

            await expectHttpErrorResponse(
                http
                    .post(discardRedrivePath)
                    .auth(await openAdminSession(testApp, actorId, [Permission.JOB_DEAD_LETTER_DISCARD]), {
                        type: 'bearer',
                    })
                    .set('Idempotency-Key', randomUUID())
                    .send({ ids }),
                409,
            );

            expect((await boss.findJobs(JOB_QUEUE_DEAD_LETTER_REDRIVE)).map(({ id }) => id).sort()).toStrictEqual(
                [...ids].sort(),
            );
            expect(
                await readAudit(database, actorId, JobQueueOperationsAuditAction.JOB_DEAD_LETTER_REDRIVE_DISCARDED),
            ).toStrictEqual([]);
        });

        it('rejects another request while a redrive is queued without recording success', async () => {
            const queuedId = await seedRedrive('created'),
                actorId = uuidv7();

            await expectHttpErrorResponse(
                http
                    .post(redrivePath)
                    .auth(await openAdminSession(testApp, actorId, [Permission.JOB_DEAD_LETTER_REDRIVE]), {
                        type: 'bearer',
                    })
                    .set('Idempotency-Key', randomUUID()),
                409,
            );

            expect((await boss.findJobs(JOB_QUEUE_DEAD_LETTER_REDRIVE)).map(({ id }) => id)).toStrictEqual([queuedId]);
            expect(await readAudit(database, actorId, redriveRequestedAction)).toStrictEqual([]);
        });

        it('rolls back the accepted job if durable audit fails', async () => {
            vi.spyOn(testApp.get<IAuditPort>(TOKEN_AUDIT_PORT), 'record').mockRejectedValueOnce(
                new Error('Test audit failure.'),
            );

            const actorId = uuidv7();

            await expectHttpErrorResponse(
                http
                    .post(redrivePath)
                    .auth(await openAdminSession(testApp, actorId, [Permission.JOB_DEAD_LETTER_REDRIVE]), {
                        type: 'bearer',
                    })
                    .set('Idempotency-Key', randomUUID()),
                500,
            );

            expect(await boss.findJobs(JOB_QUEUE_DEAD_LETTER_REDRIVE)).toStrictEqual([]);
            expect(await readAudit(database, actorId, redriveRequestedAction)).toStrictEqual([]);
        });

        it(
            'returns failed work to its source with the same delivery identity and replays the accepted request',
            { timeout: 75_000 },
            async () => {
                const missingQueue = 'e2e-job-operations-missing-source';
                await createSourceQueue(missingQueue);

                const { deadLetterId: orphanDeadLetterId } = await failSourceJob(missingQueue);

                await boss.deleteQueue(missingQueue);

                const sourceQueue = 'e2e-job-operations-redrive';
                await createSourceQueue(sourceQueue);

                const job = await failSourceJob(sourceQueue),
                    actorId = uuidv7(),
                    token = await openAdminSession(testApp, actorId, [
                        Permission.JOB_DEAD_LETTER_REDRIVE,
                        Permission.JOB_DEAD_LETTER_READ,
                    ]),
                    key = randomUUID(),
                    response = await http
                        .post(redrivePath)
                        .auth(token, { type: 'bearer' })
                        .set('Idempotency-Key', key)
                        .expect(202, '')
                        .expect('Cache-Control', 'no-store');

                expect(response.headers['content-type']).toBeUndefined();

                const records = await readAudit(database, actorId, redriveRequestedAction);

                expect(records).toMatchObject([{ actorType: PrincipalType.ADMIN, method: 'POST', route: redrivePath }]);

                const redriveId = records[0]?.detail?.['redriveId'];
                assert.ok(typeof redriveId === 'string');

                await expect
                    .poll(
                        async () => (await boss.findJobs(JOB_QUEUE_DEAD_LETTER_REDRIVE, { id: redriveId }))[0]?.state,
                        { timeout: 65_000, interval: 200 },
                    )
                    .toBe('completed');
                expect(
                    expectDataArrayDto(
                        {
                            data: expectDataDto(
                                (await http.get(redrivePath).auth(token, { type: 'bearer' }).expect(200)).body,
                                ResponsePaginationDto,
                            ).items,
                        },
                        ResponseDeadLetterRedriveDto,
                    ),
                ).toStrictEqual([
                    {
                        id: redriveId,
                        status: 'COMPLETED',
                        createdOn: expect.any(String) as unknown,
                        completedOn: expect.any(String) as unknown,
                    },
                ]);
                expect((await boss.findJobs(JOB_QUEUE_DEAD_LETTER)).map(({ id }) => id)).toStrictEqual([
                    orphanDeadLetterId,
                ]);
                expect(await boss.findJobs(sourceQueue, { id: job.sourceId })).toMatchObject([{ state: 'failed' }]);
                expect((await boss.findJobs(sourceQueue)).filter(({ id }) => id !== job.sourceId)).toMatchObject([
                    {
                        state: 'created',
                        data: { deliveryId: job.deliveryId, aggregateId: job.aggregateId },
                    },
                ]);

                const replay = await http
                    .post(redrivePath)
                    .auth(token, { type: 'bearer' })
                    .set('Idempotency-Key', key)
                    .expect(202, '')
                    .expect('Cache-Control', 'no-store');

                expect(replay.headers['content-type']).toBeUndefined();
                expect((await boss.findJobs(JOB_QUEUE_DEAD_LETTER_REDRIVE)).map(({ id }) => id)).toStrictEqual([
                    redriveId,
                ]);
                expect(await readAudit(database, actorId, redriveRequestedAction)).toHaveLength(1);
            },
        );

        it(
            'retries redrive after a committed batch without duplicating logical jobs',
            { timeout: 20_000 },
            async () => {
                const sourceQueue = 'e2e-job-operations-redrive-retry';
                await createSourceQueue(sourceQueue);

                const aggregateId = uuidv7(),
                    payloads = Array.from({ length: 101 }, () => ({ deliveryId: randomUUID(), aggregateId }) as const),
                    sourceIds = await boss.insert(
                        sourceQueue,
                        payloads.map((data) => ({ data })),
                        { returnId: true },
                    );

                assert.ok(sourceIds);

                await boss.fail(sourceQueue, sourceIds);

                expect(await boss.findJobs(JOB_QUEUE_DEAD_LETTER)).toHaveLength(payloads.length);

                const operator = testApp.get<IJobQueueDeadLetterOperatorPort>(
                        TOKEN_JOB_QUEUE_DEAD_LETTER_OPERATOR_PORT,
                    ),
                    originalRedriveBatch = operator.redriveDeadLetterJobs.bind(operator);

                // Call the implementation captured before installing the spy so the first batch commits before failure.
                vi.spyOn(operator, 'redriveDeadLetterJobs').mockImplementationOnce(async (limit) => {
                    await originalRedriveBatch(limit);
                    throw new Error('Test interruption after the first committed redrive batch.');
                });

                const actorId = uuidv7();

                await http
                    .post(redrivePath)
                    .auth(await openAdminSession(testApp, actorId, [Permission.JOB_DEAD_LETTER_REDRIVE]), {
                        type: 'bearer',
                    })
                    .set('Idempotency-Key', randomUUID())
                    .expect(202);

                const redriveId = (await readAudit(database, actorId, redriveRequestedAction))[0]?.detail?.[
                    'redriveId'
                ];
                assert.ok(typeof redriveId === 'string');

                await expect
                    .poll(
                        async () => (await boss.findJobs(JOB_QUEUE_DEAD_LETTER_REDRIVE, { id: redriveId }))[0]?.state,
                        {
                            timeout: 5_000,
                        },
                    )
                    .toBe('retry');
                expect(await boss.findJobs(JOB_QUEUE_DEAD_LETTER)).toHaveLength(1);
                // Make the persisted retry runnable now and let pg-boss notify the real worker.
                expect(
                    await boss.update({
                        name: JOB_QUEUE_DEAD_LETTER_REDRIVE,
                        options: { id: redriveId, startAfter: 0 },
                    }),
                ).toStrictEqual({ jobs: [redriveId], updated: 1 });
                await expect
                    .poll(async () => (await boss.findJobs(JOB_QUEUE_DEAD_LETTER_REDRIVE, { id: redriveId }))[0], {
                        timeout: 5_000,
                    })
                    .toMatchObject({ state: 'completed', retryCount: 1 });
                expect(
                    (await boss.findJobs<{ readonly deliveryId: string }>(sourceQueue))
                        .filter(({ state }) => state === 'created')
                        .map(({ data }) => data.deliveryId)
                        .sort(),
                ).toStrictEqual(payloads.map(({ deliveryId }) => deliveryId).sort());
                expect(await boss.findJobs(JOB_QUEUE_DEAD_LETTER)).toStrictEqual([]);
            },
        );
    });
});
