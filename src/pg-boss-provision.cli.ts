/**
 * @file pg-boss-provision.cli.ts
 * @description Entry point for `pg-boss:provision`. Reconciles application queue definitions after
 * pg-boss schema migrations finish, using a dedicated client with background services disabled.
 */

import 'reflect-metadata';

import { Logger as NestLogger } from '@nestjs/common';
import { PgBoss } from 'pg-boss';
import { ENV } from 'src/core/config';
import {
    JOB_QUEUE_DEAD_LETTER,
    JOB_QUEUE_DEAD_LETTER_OPTIONS,
    JOB_QUEUE_DEAD_LETTER_REDRIVE,
    JOB_QUEUE_DEAD_LETTER_REDRIVE_PROVISION_OPTIONS,
    JOB_QUEUE_PROVISION_DEFAULT_OPTIONS,
    provisionJobQueue,
} from 'src/core/job-queue';
import type { LogPayload } from 'src/core/observability/logger';
import { AdminJobQueue } from 'src/module/admin/domain/job/admin-job-queue.enum';
import { UserJobQueue } from 'src/module/user/domain/job/user-job-queue.enum';
import { AdminSessionRevocationJobQueue } from 'src/shared/domain/admin';
import { UserSessionRevocationJobQueue } from 'src/shared/domain/user';
import { SystemException } from 'src/shared/exception';

/**
 * Labels diagnostics from the standalone provisioning process.
 */
const logger = new NestLogger('PgBossProvision');

/**
 * Reconciles queues after pg-boss migrations have finished and closes the dedicated client.
 *
 * @throws {SystemException} When DATABASE_URL is missing or an existing queue has incompatible topology
 */
async function provision() {
    const databaseUrl = process.env[ENV.DATABASE_URL];
    if (!databaseUrl) {
        throw new SystemException(`${ENV.DATABASE_URL} environment variable is not defined.`, {
            context: { class: 'pg-boss-provision.cli.ts', method: provision.name },
        });
    }

    const boss = new PgBoss({
        connectionString: databaseUrl,
        migrate: false,
        schedule: false,
        supervise: false,
        useListenNotify: false,
    });

    boss.on('error', (error) => {
        logger.error(
            createLogPayload({
                method: 'boss.on',
                message: 'pg-boss emitted an error during queue provisioning.',
                error,
            }),
        );
        process.exitCode = 1;
    });

    try {
        await boss.start();

        await provisionJobQueue(boss, JOB_QUEUE_DEAD_LETTER, JOB_QUEUE_DEAD_LETTER_OPTIONS);
        await provisionJobQueue(boss, JOB_QUEUE_DEAD_LETTER_REDRIVE, JOB_QUEUE_DEAD_LETTER_REDRIVE_PROVISION_OPTIONS);

        for (const name of [
            ...Object.values(AdminJobQueue),
            ...Object.values(AdminSessionRevocationJobQueue),
            ...Object.values(UserJobQueue),
            ...Object.values(UserSessionRevocationJobQueue),
        ]) {
            await provisionJobQueue(boss, name, JOB_QUEUE_PROVISION_DEFAULT_OPTIONS);
        }
    } finally {
        await boss.stop({ graceful: false }).catch((error: unknown) => {
            logger.error(
                createLogPayload({
                    method: 'boss.stop',
                    message: 'Failed to close the pg-boss provisioning client.',
                    error,
                }),
            );
            process.exitCode = 1;
        });
    }
}

void provision().catch((error: unknown) => {
    logger.error(
        createLogPayload({
            method: provision.name,
            message: 'pg-boss queue provisioning failed.',
            error,
        }),
    );
    process.exitCode = 1;
});

/**
 * Identifies provisioning logs by their CLI entry point.
 *
 * @param logPayload Operation, message, and diagnostic fields
 * @returns The provisioning log payload
 */
function createLogPayload(logPayload: Required<Pick<LogPayload, 'method' | 'message' | 'error'>>): LogPayload {
    return { ...logPayload, class: 'pg-boss-provision.cli.ts' };
}
