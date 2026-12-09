/**
 * @file worker-notifications-and-polling.e2e-spec.ts
 * @description Verifies PostgreSQL worker wake-ups, fallback polling, and claims across nodes.
 */

import { ConfigService } from '@nestjs/config';
import type { TestingModule } from '@nestjs/testing';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { PgBoss } from 'pg-boss';
import { ENV } from 'src/core/config';
import { createDatabasePool } from 'src/core/database';
import { JobQueueDatabaseAdapter } from 'src/core/job-queue/adapter/job-queue-database.adapter';
import { TestCleaner } from 'test/shared/cleanup/test.cleaner';
import { createTestConfigModule, createTestModule } from 'test/shared/test-module';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

describe('Worker notifications and polling', { timeout: 15_000 }, () => {
    TestCleaner.registerForSuite();

    /**
     * Resources and controls for one worker node in a scenario.
     */
    type WorkerNode = {
        /**
         * pg-boss instance that runs workers on this node.
         */
        readonly boss: PgBoss;

        /**
         * Dedicated PostgreSQL pool used to observe or interrupt the LISTEN session.
         */
        readonly pool: Pool;

        /**
         * Production adapter that owns the pool.
         */
        readonly adapter: JobQueueDatabaseAdapter;

        /**
         * Recorded LISTEN calls for identifying the pg-boss channel.
         */
        readonly listenSpy: Mock<JobQueueDatabaseAdapter['listen']>;

        /**
         * Notifications received by the adapter, including intentionally dropped hints.
         */
        readonly notifications: Mock<(queue: string) => void>;

        /**
         * Suppresses notification wake-ups to exercise fallback polling.
         */
        readonly dropNotifications: () => void;

        /**
         * Suppresses wake-ups triggered by reconnection.
         */
        readonly dropRecoveryWakeUps: () => void;
    };

    const /**
         * Nodes to shut down before the next scenario resets shared data.
         */
        nodes: Pick<WorkerNode, 'boss' | 'adapter'>[] = [],
        /**
         * Tracks temporary queues across all worker nodes in the scenario.
         */
        queues = new Set<string>(),
        /**
         * Shortens fallback scenarios while exercising pg-boss polling on real timers.
         */
        fallbackPollingOptions = { pollingIntervalSeconds: 0.5, notifyPollingIntervalSeconds: 0.5 } as const;

    /**
     * Owns the test database configuration for the scenario.
     */
    let module: TestingModule;

    /**
     * Starts an independent node using the production database adapter.
     *
     * @param failInitialListen Whether to force a LISTEN failure while keeping pooled SQL available.
     * @returns The node, its notification observations, and its fault controls.
     */
    async function startNode(failInitialListen = false): Promise<WorkerNode> {
        let dropNotifications = false,
            dropRecoveryWakeUps = false;

        const config = module.get(ConfigService),
            pool = createDatabasePool(config, config.getOrThrow<string>(ENV.DATABASE_URL), 5),
            adapter = new JobQueueDatabaseAdapter(pool, { info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
            listen = adapter.listen.bind(adapter),
            notifications = vi.fn<(queue: string) => void>(),
            listenSpy = vi.spyOn(adapter, 'listen').mockImplementation(async (channel, notify, reconnect) => {
                if (failInitialListen) {
                    // An invalid channel triggers a real subscription failure while pooled SQL remains available.
                    return listen('invalid-channel-name', notify, reconnect);
                }

                return listen(
                    channel,
                    (queue) => {
                        notifications(queue);
                        if (!dropNotifications) {
                            notify(queue);
                        }
                    },
                    () => {
                        if (!dropRecoveryWakeUps) {
                            reconnect();
                        }
                    },
                );
            }),
            boss = new PgBoss({ db: adapter, migrate: false, schedule: false, useListenNotify: true });

        boss.on('error', () => {});
        nodes.push({ boss, adapter });
        await boss.start();

        return {
            boss,
            pool,
            adapter,
            listenSpy,
            notifications,
            dropNotifications: () => {
                dropNotifications = true;
            },
            dropRecoveryWakeUps: () => {
                dropRecoveryWakeUps = true;
            },
        };
    }

    /**
     * Creates a test-owned immediately runnable notification queue.
     *
     * @param boss Node provisioning the queue.
     * @returns Queue name.
     */
    async function createQueue(boss: PgBoss): Promise<string> {
        const queue = `test.notify.${randomUUID()}`;
        queues.add(queue);
        await boss.createQueue(queue, { notify: true });

        return queue;
    }

    /**
     * Waits for an idle fetch so notification assertions cannot pass on the initial fetch.
     *
     * @param boss Worker node.
     * @param queue Queue watched by the worker.
     */
    async function waitForIdleFetch(boss: PgBoss, queue: string) {
        await expect
            .poll(() => boss.getWipData().find((worker) => worker.name === queue)?.lastFetchedOn, {
                timeout: 2_000,
                interval: 20,
            })
            .toBeTypeOf('number');
    }

    beforeEach(async () => {
        module = await createTestModule({ imports: [createTestConfigModule()], init: false });
    });

    afterEach(async () => {
        try {
            for (const queue of queues) {
                for (const { boss } of nodes) {
                    await boss.offWork(queue);
                }

                await nodes[0]?.boss.deleteQueue(queue);
            }
        } finally {
            try {
                await Promise.all(
                    nodes.map(async ({ boss, adapter }) => {
                        try {
                            await boss.stop();
                        } finally {
                            await adapter.close();
                        }
                    }),
                );
            } finally {
                queues.clear();
                nodes.length = 0;
                await module?.close();
            }
        }
    });

    it('wakes an idle worker immediately instead of waiting for a long backstop', async () => {
        const node = await startNode(),
            queue = await createQueue(node.boss),
            received = vi.fn<(jobId?: string) => void>();

        await node.boss.work(queue, { notifyPollingIntervalSeconds: 30 }, (jobs) => {
            received(jobs[0]?.id);

            return Promise.resolve();
        });

        await waitForIdleFetch(node.boss, queue);

        const jobId = await node.boss.send(queue, {});
        assert(jobId !== null);

        await expect.poll(() => received.mock.calls, { timeout: 2_000, interval: 20 }).toEqual([[jobId]]);
    });

    it('recovers a missed notification through healthy-listener safety-net polling', async () => {
        const node = await startNode(),
            queue = await createQueue(node.boss),
            received = vi.fn<() => void>();

        await node.boss.work(queue, fallbackPollingOptions, () => {
            received();

            return Promise.resolve();
        });

        await waitForIdleFetch(node.boss, queue);

        node.dropNotifications();
        await node.boss.send(queue, {});

        expect(received).not.toHaveBeenCalled();
        await expect.poll(() => received.mock.calls.length, { timeout: 3_000, interval: 20 }).toBe(1);
    });

    it('uses notification backstop polling when LISTEN cannot be established', async () => {
        const node = await startNode(true),
            queue = await createQueue(node.boss),
            received = vi.fn<() => void>();

        await node.boss.work(queue, fallbackPollingOptions, () => {
            received();
            return Promise.resolve();
        });

        await waitForIdleFetch(node.boss, queue);

        await node.boss.send(queue, {});

        await expect.poll(() => received.mock.calls.length, { timeout: 3_000, interval: 20 }).toBe(1);
    });

    it('uses backstop polling after listener loss and recovers its session', async () => {
        const node = await startNode(),
            queue = await createQueue(node.boss),
            received = vi.fn<() => void>();

        await node.boss.work(queue, fallbackPollingOptions, () => {
            received();
            return Promise.resolve();
        });

        await waitForIdleFetch(node.boss, queue);

        const listenCall = node.listenSpy.mock.calls[0];
        assert(listenCall);

        const [channel] = listenCall,
            findListener =
                'SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND query = $1 AND state = $2',
            { rows: listenerSessions } = await node.pool.query<{ readonly pid: number }>(findListener, [
                `LISTEN ${channel}`,
                'idle',
            ]);

        expect(listenerSessions).toHaveLength(1);

        const [listenerSession] = listenerSessions;
        assert(listenerSession);

        // Suppress reconnect wake-ups so delivery must come from fallback polling.
        node.dropRecoveryWakeUps();
        await node.pool.query('SELECT pg_terminate_backend($1)', [listenerSession.pid]);
        await node.boss.send(queue, {});

        await expect.poll(() => received.mock.calls.length, { timeout: 3_000, interval: 20 }).toBe(1);
        await expect
            .poll(async () => (await node.pool.query(findListener, [`LISTEN ${channel}`, 'idle'])).rows.length, {
                timeout: 5_000,
                interval: 50,
            })
            .toBe(1);

        node.notifications.mockClear();
        await node.boss.send(queue, {});

        await expect
            .poll(() => node.notifications.mock.calls, { timeout: 1_000, interval: 20 })
            .toContainEqual([queue]);
        await expect.poll(() => received.mock.calls.length, { timeout: 1_000, interval: 20 }).toBe(2);
    });

    it('notifies two nodes but grants one successful claim', async () => {
        const [firstNode, secondNode] = await Promise.all([startNode(), startNode()]),
            queue = await createQueue(firstNode.boss),
            claims = vi.fn<(jobId?: string) => void>();

        for (const node of [firstNode, secondNode]) {
            await node.boss.work(queue, { notifyPollingIntervalSeconds: 30 }, (jobs) => {
                claims(jobs[0]?.id);
                return Promise.resolve();
            });

            await waitForIdleFetch(node.boss, queue);
        }

        const jobId = await firstNode.boss.send(queue, {});
        assert(jobId !== null);

        for (const node of [firstNode, secondNode]) {
            await expect
                .poll(() => node.notifications.mock.calls.flat(), { timeout: 2_000, interval: 20 })
                .toContain(queue);
        }

        await expect
            .poll(async () => (await firstNode.boss.findJobs(queue, { id: jobId }))[0]?.state, {
                timeout: 2_000,
                interval: 20,
            })
            .toBe('completed');

        const listenCall = firstNode.listenSpy.mock.calls[0];
        assert(listenCall);

        // Wait for the second node to receive the extra hint before counting claims.
        await firstNode.pool.query('SELECT pg_notify($1, $2)', [listenCall[0], queue]);

        await expect
            .poll(
                () => secondNode.notifications.mock.calls.filter(([notifiedQueue]) => notifiedQueue === queue).length,
                { timeout: 2_000, interval: 20 },
            )
            .toBeGreaterThan(1);
        expect(claims).toHaveBeenCalledExactlyOnceWith(jobId);
    });
});
