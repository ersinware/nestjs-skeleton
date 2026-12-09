/**
 * @file database-url.spec.ts
 * @description Verifies database writer URL resolution for migration and provisioning commands.
 */

import { existsSync } from 'node:fs';
import { resolveDatabaseUrl } from 'src/core/config/environment/database-url';
import { ENV } from 'src/core/config/environment/env.constant';
import { Environment } from 'src/core/config/environment/node-env.enum';
import { SystemException } from 'src/shared/exception';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

vi.mock('node:fs', () => ({
    existsSync: vi.fn<typeof existsSync>(),
}));

describe('resolveDatabaseUrl', () => {
    let /**
         * Controls dotenv and container-marker presence without reading host files.
         */
        exists: ReturnType<typeof vi.mocked<typeof existsSync>>,
        /**
         * Captures dotenv loading without requiring a file on disk.
         */
        loadEnvFile: MockInstance<typeof process.loadEnvFile>;

    beforeEach(() => {
        exists = vi.mocked(existsSync).mockReturnValue(false);
        loadEnvFile = vi.spyOn(process, 'loadEnvFile').mockImplementation(() => undefined);
        vi.stubEnv(ENV.NODE_ENV, Environment.TEST);
        vi.stubEnv(ENV.DATABASE_URL, 'postgres://postgres:postgres@postgres:5432/postgres');
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('loads the selected dotenv file when no writer URL is set', () => {
        vi.stubEnv(ENV.DATABASE_URL, undefined);
        exists.mockImplementation((path) => path === '.env.test');
        loadEnvFile.mockImplementation(() => {
            vi.stubEnv(ENV.DATABASE_URL, 'postgres://postgres:postgres@127.0.0.1:5432/postgres');
        });

        expect(resolveDatabaseUrl()).toBe('postgres://postgres:postgres@127.0.0.1:5432/postgres');
        expect(loadEnvFile).toHaveBeenCalledExactlyOnceWith('.env.test');
    });

    it('uses the supplied writer URL without loading dotenv', () => {
        exists.mockImplementation((path) => path === '.env.test');

        resolveDatabaseUrl();

        expect(loadEnvFile).not.toHaveBeenCalled();
    });

    it('throws SystemException when DATABASE_URL is missing or empty', () => {
        const expectedError = {
            context: { class: 'database-url.ts', method: 'resolveDatabaseUrl' },
        };

        vi.stubEnv(ENV.DATABASE_URL, undefined);

        expect(() => resolveDatabaseUrl()).toThrow(SystemException);
        expect(() => resolveDatabaseUrl()).toThrow(expect.objectContaining(expectedError));
        expect(loadEnvFile).not.toHaveBeenCalled();

        exists.mockImplementation((path) => path === '.env.test');
        vi.stubEnv(ENV.DATABASE_URL, '');

        expect(() => resolveDatabaseUrl()).toThrow(SystemException);
        expect(() => resolveDatabaseUrl()).toThrow(expect.objectContaining(expectedError));
        expect(loadEnvFile).not.toHaveBeenCalled();
    });

    it('rewrites only the Compose postgres host for host-side commands outside a container', () => {
        exists.mockReturnValue(false);

        expect(resolveDatabaseUrl()).toBe('postgres://postgres:postgres@127.0.0.1:5432/postgres');

        vi.stubEnv(ENV.DATABASE_URL, 'postgres://app_migration:secret@rds.internal:5432/app');

        expect(resolveDatabaseUrl()).toBe('postgres://app_migration:secret@rds.internal:5432/app');
    });

    it('preserves the configured hostname when running inside a container', () => {
        exists.mockImplementation((path) => path === '/.dockerenv');

        expect(resolveDatabaseUrl()).toBe('postgres://postgres:postgres@postgres:5432/postgres');
    });
});
