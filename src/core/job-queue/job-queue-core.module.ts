/**
 * @file job-queue-core.module.ts
 * @description Configures the shared pg-boss client, operational queues, and PostgreSQL pool.
 */

import { BeforeApplicationShutdown, Inject, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PgBoss } from 'pg-boss';
import { ENV } from 'src/core/config';
import { createDatabasePool, isDatabaseUnavailable } from 'src/core/database';
import { JobQueueDatabaseAdapter } from 'src/core/job-queue/adapter/job-queue-database.adapter';
import { JOB_QUEUE_DEAD_LETTER, JOB_QUEUE_DEAD_LETTER_OPTIONS } from 'src/core/job-queue/dead-letter-queue.constant';
import { TOKEN_JOB_QUEUE_CLIENT } from 'src/core/job-queue/job-queue-client.token';
import { verifyJobQueue } from 'src/core/job-queue/job-queue-provisioner';
import {
    ErrorReporterModule,
    TOKEN_ERROR_REPORTER_PORT,
    type IErrorReporterPort,
} from 'src/core/observability/error-reporter';
import { LoggerModule, TOKEN_LOGGER_PORT, type ILoggerPort } from 'src/core/observability/logger';

/**
 * Result of normalizing a value emitted by pg-boss's `error` event.
 */
type NormalizedPgBossError = {
    /**
     * Real Error instance reconstructed from pg-boss's plain object, or the original value when unchanged.
     */
    readonly error: unknown;

    /**
     * Operational queue and worker identifiers stripped from the emitted payload.
     */
    readonly data?: Readonly<Record<string, string>>;
};

/**
 * Shape of plain objects emitted by pg-boss's `error` event.
 */
type PgBossErrorLike = {
    /**
     * Error message, optionally carrying pg-boss's `(Queue: ..., Worker: ...)` suffix.
     */
    readonly message?: unknown;

    /**
     * Original error name when present.
     */
    readonly name?: unknown;

    /**
     * Original stack trace when present.
     */
    readonly stack?: unknown;

    /**
     * Driver or PostgreSQL error code when present.
     */
    readonly code?: unknown;

    /**
     * Underlying error cause when present.
     */
    readonly cause?: unknown;

    /**
     * Queue identifier attached by pg-boss workers.
     */
    readonly queue?: unknown;

    /**
     * Worker identifier attached by pg-boss workers.
     */
    readonly worker?: unknown;
};

/**
 * Returns `value` when it is a non-empty string, otherwise `undefined`.
 *
 * @param value Candidate field read from an untyped error object
 * @returns The non-empty string or `undefined`
 */
function asNonEmptyString(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Reconstructs a real `Error` from plain objects emitted by pg-boss while stripping its worker
 * suffix from `message` so outage classification and error reporting match the original failure.
 *
 * @param error The value emitted by pg-boss's `error` event
 * @returns The normalized error and any extracted queue/worker metadata
 */
function normalizePgBossError(error: unknown): NormalizedPgBossError {
    if (error instanceof Error || typeof error !== 'object' || error === null) {
        return { error };
    }

    const _error = error as PgBossErrorLike,
        queue = asNonEmptyString(_error.queue),
        worker = asNonEmptyString(_error.worker),
        data = (queue || worker) && { ...(queue && { queue }), ...(worker && { worker }) };

    if (typeof _error.message !== 'string') {
        return { error, ...(data && { data }) };
    }

    const suffix = queue && worker ? ` (Queue: ${queue}, Worker: ${worker})` : '',
        message = suffix && _error.message.endsWith(suffix) ? _error.message.slice(0, -suffix.length) : _error.message,
        normalized = _error.cause !== undefined ? new Error(message, { cause: _error.cause }) : new Error(message),
        name = asNonEmptyString(_error.name),
        stack = asNonEmptyString(_error.stack),
        code = asNonEmptyString(_error.code);

    if (name) {
        normalized.name = name;
    }

    if (stack) {
        normalized.stack = stack;
    }

    if (code) {
        Object.assign(normalized, { code });
    }

    return { error: normalized, ...(data && { data }) };
}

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
                errorReporterPort: IErrorReporterPort,
            ): Promise<PgBoss> => {
                const boss = new PgBoss({
                    db: jobQueueDatabaseAdapter,
                    migrate: false,
                    schedule: false,
                    useListenNotify: true,
                });

                boss.on('error', (error: unknown) => {
                    const { error: _error, data } = normalizePgBossError(error);
                    if (!isDatabaseUnavailable(_error)) {
                        errorReporterPort.report(_error, {
                            class: JobQueueCoreModule.name,
                            method: 'boss.on',
                            ...(data && { data }),
                        });
                    }
                });

                try {
                    await boss.start();
                    await verifyJobQueue(boss, JOB_QUEUE_DEAD_LETTER, JOB_QUEUE_DEAD_LETTER_OPTIONS);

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
            inject: [JobQueueDatabaseAdapter, TOKEN_ERROR_REPORTER_PORT],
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
