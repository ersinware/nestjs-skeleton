/**
 * @file user-refresh-reuse-notice.consumer.ts
 * @description Dispatches user refresh-token reuse notice jobs to the command pipeline.
 */

import { Injectable } from '@nestjs/common';
import { CommandPipeline } from 'src/core/cqrs';
import { JobQueueWorkerProfile, type IJobConsumer, type Job } from 'src/core/job-queue';
import { SendUserRefreshReuseNoticeCommand } from 'src/module/user/application/command/send-user-refresh-reuse-notice/command';
import { UserJobQueue } from 'src/module/user/domain/job/user-job-queue.enum';
import { TerminalJobException } from 'src/shared/exception';

/**
 * Consumes durable refresh-token reuse notice jobs.
 */
@Injectable()
export class UserRefreshReuseNoticeConsumer implements IJobConsumer {
    /**
     * Queue handled by this consumer.
     */
    readonly name = UserJobQueue.REFRESH_REUSE_NOTICE;

    /**
     * Email delivery cannot participate in the queue transaction.
     */
    readonly transactional = false;

    /**
     * Allows modest notice delay and amortizes polling across deliveries.
     */
    readonly workerOptions = { profile: JobQueueWorkerProfile.LOW, localConcurrency: 1, batchSize: 5 } as const;

    /**
     * Initializes the consumer with the required pipeline.
     *
     * @param commandPipeline Pipeline used to dispatch notice commands
     */
    constructor(private readonly commandPipeline: CommandPipeline) {}

    /**
     * Dispatches a notice command for the referenced user.
     *
     * @param job Refresh-token reuse notice job
     */
    async consume(job: Job) {
        const recipientEmail = job.payload?.['recipientEmail'];
        if (typeof recipientEmail !== 'string') {
            throw new TerminalJobException('The refresh-reuse notice job has an invalid recipient address.', {
                context: { class: this.constructor.name, method: this.consume.name },
            });
        }

        const recipientName = job.payload?.['recipientName'];
        if (typeof recipientName !== 'string') {
            throw new TerminalJobException('The refresh-reuse notice job has an invalid recipient name.', {
                context: { class: this.constructor.name, method: this.consume.name },
            });
        }

        await this.commandPipeline.execute(
            new SendUserRefreshReuseNoticeCommand(job.deliveryId, this.name, recipientEmail, recipientName),
        );
    }
}
