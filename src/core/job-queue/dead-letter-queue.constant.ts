/**
 * @file dead-letter-queue.constant.ts
 * @description Defines the application-owned dead-letter queues and their topology.
 */

import type { JobQueueOptions } from 'src/core/job-queue/job-consumer.interface';
import {
    JOB_QUEUE_PROVISION_DEFAULT_OPTIONS,
    type JobQueueProvisionOptions,
} from 'src/core/job-queue/job-queue-provision-options';

/**
 * Shared queue that stores copies of jobs after their source retries are exhausted.
 */
export const JOB_QUEUE_DEAD_LETTER = 'application-dead-letter';

/**
 * Shared dead-letter queue topology; it is storage only and cannot dead-letter into itself.
 */
export const JOB_QUEUE_DEAD_LETTER_OPTIONS = {
    policy: 'standard',
    disableDeadLetter: true,
    notify: false,
} as const satisfies JobQueueProvisionOptions;

/**
 * Exclusive queue that coordinates application-wide dead-letter redrive operations.
 */
export const JOB_QUEUE_DEAD_LETTER_REDRIVE = 'application-dead-letter-redrive';

/**
 * Redrive orchestration topology; exclusivity serializes operations across replicas.
 */
export const JOB_QUEUE_DEAD_LETTER_REDRIVE_OPTIONS = {
    policy: 'exclusive',
    disableDeadLetter: true,
} as const satisfies JobQueueOptions;

/**
 * Applies the worker notification policy to the redrive queue.
 */
export const JOB_QUEUE_DEAD_LETTER_REDRIVE_PROVISION_OPTIONS = {
    ...JOB_QUEUE_DEAD_LETTER_REDRIVE_OPTIONS,
    notify: JOB_QUEUE_PROVISION_DEFAULT_OPTIONS.notify,
} as const satisfies JobQueueProvisionOptions;
