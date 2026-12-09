/**
 * @file job-queue-provisioner.ts
 * @description Applies and verifies application-owned queue settings.
 */

import { type PgBoss, type Queue, type QueueResult, type UpdateQueueOptions } from 'pg-boss';
import { JOB_QUEUE_DEAD_LETTER } from 'src/core/job-queue/dead-letter-queue.constant';
import type { JobQueueProvisionOptions } from 'src/core/job-queue/job-queue-provision-options';
import { SystemException } from 'src/shared/exception';

/**
 * Mutable defaults applied to every application-owned queue.
 */
const JOB_QUEUE_MUTABLE_DEFAULTS = {
    retryLimit: 10,
    retryDelay: 15,
    retryBackoff: true,
} as const satisfies UpdateQueueOptions;

/**
 * Creates a queue when missing and reconciles its application-owned options.
 *
 * @param boss Shared pg-boss client
 * @param name Queue name
 * @param options Expected queue topology and notification settings
 * @throws {SystemException} When the queue remains missing after creation or has incompatible immutable settings
 */
export async function provisionJobQueue(boss: PgBoss, name: string, options: JobQueueProvisionOptions) {
    const deadLetter = options.disableDeadLetter ? null : JOB_QUEUE_DEAD_LETTER;

    let queue = await boss.getQueue(name);

    if (!queue) {
        await boss.createQueue(name, {
            ...JOB_QUEUE_MUTABLE_DEFAULTS,
            notify: options.notify,
            policy: options.policy,
            partition: false,
            ...(deadLetter && { deadLetter }),
        });

        queue = await getQueue(boss, name);
    }

    assertQueueTopology(queue, name, options);

    const mutableOptions = {
        ...JOB_QUEUE_MUTABLE_DEFAULTS,
        notify: options.notify,
        deadLetter,
    };
    if (hasMutableOptionMismatch(queue, mutableOptions)) {
        await boss.updateQueue(name, mutableOptions);
    }
}

/**
 * Verifies the persisted queue without changing its definition.
 *
 * @param boss Shared pg-boss client
 * @param name Queue name
 * @param options Expected queue topology and notification settings
 * @throws {SystemException} When the queue is missing or its application-owned settings differ
 */
export async function verifyJobQueue(boss: PgBoss, name: string, options: JobQueueProvisionOptions) {
    const queue = await getQueue(boss, name);
    assertQueueTopology(queue, name, options);

    if (
        hasMutableOptionMismatch(queue, {
            ...JOB_QUEUE_MUTABLE_DEFAULTS,
            notify: options.notify,
            deadLetter: options.disableDeadLetter ? null : JOB_QUEUE_DEAD_LETTER,
        })
    ) {
        throw new SystemException(
            `Job queue "${name}" has incompatible settings. Run npm run db:migrate:init before startup.`,
            { context: { class: 'job-queue-provisioner.ts', method: verifyJobQueue.name } },
        );
    }
}

/**
 * Loads a queue when its definition is required.
 *
 * @param boss Shared pg-boss client
 * @param name Queue name
 * @returns Persisted pg-boss queue metadata
 * @throws {SystemException} When the queue is missing
 */
async function getQueue(boss: Pick<PgBoss, 'getQueue'>, name: string): Promise<QueueResult> {
    const queue = await boss.getQueue(name);
    if (queue === null) {
        throw new SystemException(`Job queue "${name}" is missing. Run npm run db:migrate:init before startup.`, {
            context: { class: 'job-queue-provisioner.ts', method: getQueue.name },
        });
    }

    return queue;
}

/**
 * Checks the topology that pg-boss cannot change after creation.
 *
 * @param queue Persisted pg-boss queue metadata
 * @param name Queue name
 * @param options Expected queue settings
 * @throws {SystemException} When the queue has incompatible immutable settings
 */
function assertQueueTopology(queue: Queue, name: string, options: JobQueueProvisionOptions) {
    if (queue.policy !== options.policy || queue.partition !== false) {
        throw new SystemException(`Job queue "${name}" has incompatible immutable settings.`, {
            context: { class: 'job-queue-provisioner.ts', method: assertQueueTopology.name },
        });
    }
}

/**
 * Determines whether persisted mutable options differ from the expected topology.
 *
 * @param queue Persisted pg-boss queue metadata
 * @param options Expected mutable options
 * @returns True when the persisted settings differ
 */
function hasMutableOptionMismatch(queue: Queue, options: UpdateQueueOptions): boolean {
    return (
        queue.retryLimit !== options.retryLimit ||
        queue.retryDelay !== options.retryDelay ||
        queue.retryBackoff !== options.retryBackoff ||
        queue.notify !== options.notify ||
        (queue.deadLetter ?? null) !== options.deadLetter
    );
}
