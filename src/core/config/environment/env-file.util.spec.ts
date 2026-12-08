/**
 * @file env-file.util.spec.ts
 * @description Verifies the dotenv path selected before application configuration is validated.
 */

import { resolveEnvFilePath } from 'src/core/config/environment/env-file.util';
import { ENV } from 'src/core/config/environment/env.constant';
import { Environment } from 'src/core/config/environment/node-env.enum';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('resolveEnvFilePath', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('selects the isolated dotenv file in the test environment', () => {
        vi.stubEnv(ENV.NODE_ENV, Environment.TEST);

        expect(resolveEnvFilePath()).toBe('.env.test');
    });

    it.each([Environment.DEVELOPMENT, Environment.PRODUCTION, undefined, '', 'staging'])(
        'selects the local dotenv file when NODE_ENV is %j',
        (value) => {
            vi.stubEnv(ENV.NODE_ENV, value);

            expect(resolveEnvFilePath()).toBe('local/.env');
        },
    );
});
