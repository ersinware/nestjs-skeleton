/**
 * @file database.cleaner.ts
 * @description Resets application and pg-boss job data on the run-owned PostgreSQL instance.
 */

import type { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import { PgBoss } from 'pg-boss';
import { ENV } from 'src/core/config';

/**
 * Matches the production queue client's default schema.
 */
const JOB_QUEUE_SCHEMA = 'pgboss';

/**
 * Owns the PostgreSQL connection used to clear suite data.
 */
export class DatabaseCleaner {
    /**
     * Reuses one connection across scenario resets.
     */
    private readonly pool: Pool;

    /**
     * Retains an idle connection failure so the next reset stops the suite.
     */
    private error?: Error;

    /**
     * Configures the suite-owned pool.
     *
     * @param config Validated configuration for the test stack.
     */
    constructor(config: ConfigService) {
        this.pool = new Pool({
            connectionString: config.getOrThrow<string>(ENV.DATABASE_URL),
            idleTimeoutMillis: 0,
        });

        this.pool.on('error', (_error) => {
            this.error = _error;
        });
    }

    /**
     * Clears application and job data atomically while scenario applications are stopped.
     *
     * @throws {Error} If the pool is unavailable or the cleanup transaction fails.
     */
    async clean() {
        if (this.error) {
            throw this.error;
        }

        const client = await this.pool.connect();
        try {
            const boss = new PgBoss({
                schema: JOB_QUEUE_SCHEMA,
                db: { executeSql: (sql, values) => client.query(sql, values) },
            });

            await client.query('BEGIN');

            // The first queue-enabled app installs pg-boss after its scenario reset.
            if (await boss.isInstalled()) {
                await boss.deleteAllJobs();
            }

            await client.query(`
                DO $reset$ DECLARE
                    tables text;
                BEGIN
                    SELECT string_agg(format('%I.%I', namespace.nspname, relation.relname), ', ')
                    INTO tables
                    FROM pg_catalog.pg_class AS relation
                    JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
                    WHERE namespace.nspname NOT IN ('information_schema', 'drizzle', '${JOB_QUEUE_SCHEMA}')
                      AND namespace.nspname !~ '^pg_'
                      AND relation.relkind IN ('r', 'p')
                      AND NOT relation.relispartition
                      AND relation.relname <> '__drizzle_migrations';
                    IF tables IS NOT NULL THEN
                        EXECUTE 'TRUNCATE TABLE ' || tables;
                    END IF;
                END $reset$;
            `);
            await client.query('COMMIT');
        } catch (error) {
            // Discard the connection because a transaction may still be open.
            client.release(true);

            throw error;
        }

        client.release();
    }

    /**
     * Closes the connection pool at suite teardown.
     */
    async close() {
        return this.pool.end();
    }
}
