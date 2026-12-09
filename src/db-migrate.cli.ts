/**
 * @file db-migrate.cli.ts
 * @description Entry point for `db:migrate:init`. Resolves the writer URL before starting the migration
 * script so Drizzle, the pg-boss CLI, and queue provisioning use the same database and credentials.
 */

import 'reflect-metadata';

import { Logger as NestLogger } from '@nestjs/common';
import { spawnSync } from 'node:child_process';
import { resolveDatabaseUrl } from 'src/core/config';
import type { LogPayload } from 'src/core/observability/logger';
import { SystemException } from 'src/shared/exception';

/**
 * Maps the resolved URL to the environment variable names expected by both migration tools.
 *
 * @returns Exit status of the migration script
 * @throws {SystemException} When the script cannot be started or is interrupted
 */
function migrate(): number {
    const databaseUrl = resolveDatabaseUrl(),
        env = { ...process.env, DATABASE_URL: databaseUrl, PGBOSS_DATABASE_URL: databaseUrl },
        result = spawnSync('npm', ['run', 'db:migrate:apply'], { env, stdio: 'inherit' });

    if (result.status === null) {
        throw new SystemException('Database migration did not complete.', {
            cause: result.error,
            context: { class: 'db-migrate.cli.ts', method: migrate.name },
        });
    }

    return result.status;
}

try {
    process.exitCode = migrate();
} catch (error) {
    new NestLogger('DatabaseMigration').error(
        createLogPayload({
            message: 'Database migration failed.',
            error,
        }),
    );

    process.exitCode = 1;
}

/**
 * Identifies database migration logs by their CLI entry point.
 *
 * @param logPayload Message and diagnostic fields
 * @returns The migration log payload
 */
function createLogPayload(logPayload: Required<Pick<LogPayload, 'message' | 'error'>>): LogPayload {
    return { ...logPayload, class: 'db-migrate.cli.ts', method: migrate.name };
}
