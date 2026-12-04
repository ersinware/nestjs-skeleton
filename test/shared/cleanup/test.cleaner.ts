/**
 * @file test.cleaner.ts
 * @description Owns the connections used to clean the shared E2E stack.
 */

import { ConfigService } from '@nestjs/config';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { ENV, Environment, resolveEnvFilePath, validateConfig } from 'src/core/config';
import { DatabaseCleaner } from 'test/shared/cleanup/database.cleaner';
import { RedisCleaner } from 'test/shared/cleanup/redis.cleaner';
import { StorageCleaner } from 'test/shared/cleanup/storage.cleaner';
import { afterAll, beforeAll, beforeEach } from 'vitest';

/**
 * Reuses test-only connections to clean data while scenario applications are stopped.
 */
export class TestCleaner {
    /**
     * Collects the cleaners used before each test in the suite.
     *
     * @param databaseCleaner PostgreSQL and job data cleaner.
     * @param redisCleaner Redis store cleaner.
     * @param storageCleaner Bucket cleaner that owns the S3 client.
     */
    private constructor(
        private readonly databaseCleaner: DatabaseCleaner,
        private readonly redisCleaner: RedisCleaner,
        private readonly storageCleaner: StorageCleaner,
    ) {}

    /**
     * Creates the cleaners for the provisioned test stack.
     *
     * @returns The owner of the cleanup and shutdown operations.
     * @throws {Error} If the test configuration is invalid or the storage endpoint is missing.
     */
    static create(): TestCleaner {
        if (process.env[ENV.NODE_ENV] !== Environment.TEST) {
            throw new Error('Test cleanup requires the test environment.');
        }

        const envFile = resolveEnvFilePath();
        if (existsSync(envFile)) {
            // The AWS SDK reads credentials from the process environment outside Nest DI.
            loadEnvFile(envFile);
        }

        const config = new ConfigService(validateConfig(process.env));

        return new TestCleaner(new DatabaseCleaner(config), new RedisCleaner(config), new StorageCleaner(config));
    }

    /**
     * Cleans shared data before the setup hooks of a suite that exercises production modules directly.
     */
    static registerForSuite() {
        let cleaner: TestCleaner;

        beforeAll(() => {
            cleaner = TestCleaner.create();
        });

        beforeEach(async () => {
            await cleaner.clean();
        });

        afterAll(async () => {
            await cleaner?.close();
        });
    }

    /**
     * Clears application data while retaining migrations and queue definitions.
     *
     * @throws {AggregateError} If one or more cleaners fail to clear their stores.
     */
    async clean() {
        const results = await Promise.allSettled([
                this.databaseCleaner.clean(),
                this.redisCleaner.clean(),
                this.storageCleaner.clean(),
            ]),
            errors = results.filter((result) => result.status === 'rejected').map((result) => result.reason as unknown);

        if (errors.length > 0) {
            throw new AggregateError(errors, 'Test cleanup failed.');
        }
    }

    /**
     * Attempts to close every cleaner connection.
     *
     * @throws {AggregateError} If one or more cleaner connections fail to close.
     */
    async close() {
        const results = await Promise.allSettled([
                this.databaseCleaner.close(),
                this.redisCleaner.close(),
                this.storageCleaner.close(),
            ]),
            errors = results.filter((result) => result.status === 'rejected').map((result) => result.reason as unknown);

        if (errors.length > 0) {
            throw new AggregateError(errors, 'Test cleaner shutdown failed.');
        }
    }
}
