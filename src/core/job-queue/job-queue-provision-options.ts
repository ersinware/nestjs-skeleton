/**
 * @file job-queue-provision-options.ts
 * @description Defines queue settings shared by runtime and standalone provisioning.
 */

import type { JobQueueOptions } from 'src/core/job-queue/job-consumer.interface';

/**
 * Combines delivery topology with the queue's worker notification policy.
 */
export type JobQueueProvisionOptions = JobQueueOptions & {
    /**
     * Whether immediately runnable inserts emit worker wake-up notifications.
     */
    readonly notify: boolean;
};

/**
 * Provisioning defaults for queues with a worker.
 */
export const JOB_QUEUE_PROVISION_DEFAULT_OPTIONS = {
    policy: 'standard',
    disableDeadLetter: false,
    notify: true,
} as const satisfies JobQueueProvisionOptions;
