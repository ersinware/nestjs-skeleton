/**
 * @file job-queue-core.module.ts
 * @description Configures the shared pg-boss client, operational queues, and PostgreSQL pool.
 */

import { BeforeApplicationShutdown, Inject, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PgBoss } from 'pg-boss';
import { ENV, Environment } from 'src/core/config';
import { createDatabasePool, isDatabaseUnavailable } from 'src/core/database';
import { JobQueueDatabaseAdapter } from 'src/core/job-queue/adapter/job-queue-database.adapter';
import {
    JOB_QUEUE_DEAD_LETTER,
    JOB_QUEUE_DEAD_LETTER_OPTIONS,
    JOB_QUEUE_DEAD_LETTER_REDRIVE,
    JOB_QUEUE_DEAD_LETTER_REDRIVE_OPTIONS,
} from 'src/core/job-queue/dead-letter-queue.constant';
import { TOKEN_JOB_QUEUE_CLIENT } from 'src/core/job-queue/job-queue-client.token';
import { provisionJobQueue } from 'src/core/job-queue/job-queue-provisioner';
import {
    ErrorReporterModule,
    TOKEN_ERROR_REPORTER_PORT,
    type IErrorReporterPort,
} from 'src/core/observability/error-reporter';
import { LoggerModule, TOKEN_LOGGER_PORT, type ILoggerPort } from 'src/core/observability/logger';
import { ExceptionKind, isExceptionOfKind } from 'src/shared/exception';

/**
 * Owns the pg-boss lifecycle and dedicated database pool.
 */
@Module({
    imports: [ErrorReporterModule, LoggerModule],
    providers: [
        {
            provide: JobQueueDatabaseAdapter,
            useFactory: (configService: ConfigService, loggerPort: ILoggerPort): JobQueueDatabaseAdapter =>
                new JobQueueDatabaseAdapter(
                    createDatabasePool(
                        configService,
                        configService.getOrThrow<string>(ENV.DATABASE_URL),
                        configService.getOrThrow<number>(ENV.JOB_QUEUE_POOL_SIZE),
                    ),
                    loggerPort,
                ),
            inject: [ConfigService, TOKEN_LOGGER_PORT],
        },
        {
            provide: TOKEN_JOB_QUEUE_CLIENT,
            useFactory: async (
                jobQueueDatabaseAdapter: JobQueueDatabaseAdapter,
                configService: ConfigService,
                errorReporterPort: IErrorReporterPort,
            ): Promise<PgBoss> => {
                const boss = new PgBoss({
                    db: jobQueueDatabaseAdapter,
                    migrate: configService.getOrThrow<Environment>(ENV.NODE_ENV) !== Environment.PRODUCTION,
                    schedule: false,
                    useListenNotify: true,
                });

                boss.on('error', (error) => {
                    if (
                        !isExceptionOfKind(error, ExceptionKind.DEPENDENCY_UNAVAILABLE) &&
                        !isDatabaseUnavailable(error)
                    ) {
                        errorReporterPort.report(error, { class: JobQueueCoreModule.name, method: 'boss.on' });
                    }
                });

                try {
                    await boss.start();
                    await provisionJobQueue(boss, JOB_QUEUE_DEAD_LETTER, {
                        ...JOB_QUEUE_DEAD_LETTER_OPTIONS,
                        notify: false,
                    });
                    await provisionJobQueue(boss, JOB_QUEUE_DEAD_LETTER_REDRIVE, {
                        ...JOB_QUEUE_DEAD_LETTER_REDRIVE_OPTIONS,
                        notify: true,
                    });

                    return boss;
                } catch (error) {
                    for (const [method, clean] of [
                        ['boss.stop', () => boss.stop({ graceful: false })],
                        ['jobQueueDatabaseAdapter.close', () => jobQueueDatabaseAdapter.close()],
                    ] as const) {
                        try {
                            await clean();
                        } catch (error) {
                            try {
                                errorReporterPort.report(error, { class: JobQueueCoreModule.name, method });
                            } catch {
                                // Diagnostics must not prevent cleanup or replace the original startup error.
                            }
                        }
                    }

                    throw error;
                }
            },
            inject: [JobQueueDatabaseAdapter, ConfigService, TOKEN_ERROR_REPORTER_PORT],
        },
    ],
    exports: [TOKEN_JOB_QUEUE_CLIENT, JobQueueDatabaseAdapter],
})
export class JobQueueCoreModule implements BeforeApplicationShutdown {
    /**
     * Initializes the module with its managed queue resources.
     *
     * @param boss Shared pg-boss client
     * @param jobQueueDatabaseAdapter Owner of the dedicated queue pool
     */
    constructor(
        @Inject(TOKEN_JOB_QUEUE_CLIENT) private readonly boss: PgBoss,
        private readonly jobQueueDatabaseAdapter: JobQueueDatabaseAdapter,
    ) {}

    /**
     * Stops workers before closing the queue pool.
     */
    async beforeApplicationShutdown() {
        try {
            await this.boss.stop({ graceful: true, timeout: 30000 });
        } finally {
            await this.jobQueueDatabaseAdapter.close();
        }
    }
}
