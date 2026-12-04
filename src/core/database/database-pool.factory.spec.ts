/**
 * @file database-pool.factory.spec.ts
 * @description Verifies pool configuration and idle-client error handling.
 */

import { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import { ENV } from 'src/core/config';
import { createDatabasePool } from 'src/core/database/database-pool.factory';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

describe('createDatabasePool', () => {
    let /**
         * Identifies the database endpoint without opening a connection.
         */
        connectionString: string,
        /**
         * Holds the effective pool options and idle-client error listener.
         */
        pool: Pool;

    beforeEach(() => {
        connectionString = 'postgres://localhost/test';
        pool = createDatabasePool(
            new ConfigService({
                [ENV.DATABASE_CONNECT_TIMEOUT]: 1.5,
                [ENV.DATABASE_STATEMENT_TIMEOUT]: 4,
                [ENV.DATABASE_QUERY_TIMEOUT]: 5,
                [ENV.DATABASE_IDLE_TIMEOUT]: 12,
                [ENV.DATABASE_MAX_LIFETIME]: 90,
            }),
            connectionString,
            3,
        );
    });

    afterEach(async () => {
        await pool?.end();
    });

    it('applies the requested endpoint and limit, converts timeouts, and configures UTC sessions', () => {
        expect(pool.options).toMatchObject({
            connectionString,
            max: 3,
            connectionTimeoutMillis: 1500,
            statement_timeout: 4000,
            query_timeout: 5000,
            idleTimeoutMillis: 12000,
            maxLifetimeSeconds: 90,
            options: '-c TimeZone=UTC',
        });
    });

    it('handles an idle-client error without throwing it out of the pool', () => {
        expect(pool.emit('error', new Error('Idle client disconnected'))).toBe(true);
    });
});
