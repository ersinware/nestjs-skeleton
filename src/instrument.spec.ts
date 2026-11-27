/**
 * @file instrument.spec.ts
 * @description Verifies the Sentry initialization decision before application bootstrap.
 */

import type { init as initSentry } from '@sentry/nestjs';
import 'reflect-metadata';
import { ENV } from 'src/core/config';
import { ExceptionTrackerEnvironment } from 'src/core/observability/exception-tracker';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('Sentry instrumentation', () => {
    /**
     * Test-only DSN used to observe initialization without a Sentry project.
     */
    const dsn = 'https://test-key@sentry.example.test/1';

    /**
     * Captures the initialization options without starting the SDK.
     */
    let init: Mock<typeof initSentry>;

    beforeEach(() => {
        vi.resetModules();
        init = vi.fn<typeof initSentry>();
        vi.doMock('@sentry/nestjs', () => ({ init }));
        vi.stubEnv(ENV.SENTRY_DSN, dsn);
        vi.stubEnv(ENV.SENTRY_ENVIRONMENT, ExceptionTrackerEnvironment.PRODUCTION);
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.doUnmock('@sentry/nestjs');
    });

    it('initializes exception tracking without registering the Sentry tracing provider', async () => {
        await import('src/instrument.js');

        expect(init).toHaveBeenCalledExactlyOnceWith({
            dsn,
            environment: ExceptionTrackerEnvironment.PRODUCTION,
            skipOpenTelemetrySetup: true,
        });
    });

    it.each([undefined, ''])('skips initialization when the DSN is %j', async (value) => {
        vi.stubEnv(ENV.SENTRY_DSN, value);

        await import('src/instrument.js');

        expect(init).not.toHaveBeenCalled();
    });

    it.each([undefined, '', 'unrecognized'])('skips initialization when the environment is %j', async (value) => {
        vi.stubEnv(ENV.SENTRY_ENVIRONMENT, value);

        await import('src/instrument.js');

        expect(init).not.toHaveBeenCalled();
    });
});
