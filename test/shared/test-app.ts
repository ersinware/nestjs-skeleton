/**
 * @file test-app.ts
 * @description Manages the Nest application and shared data cleanup for HTTP E2E tests.
 */

import type { Type } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { once } from 'node:events';
import type { RedisClientType } from 'redis';
import { AppModule } from 'src/app.module';
import { configureApplication, createApplicationAdapter } from 'src/core/bootstrap';
import { TOKEN_EMAILER_PORT, type IEmailerPort } from 'src/core/email';
import { TOKEN_RATE_LIMIT_CONNECTION } from 'src/core/security/rate-limiting/rate-limit-connection.token';
import { TestCleaner } from 'test/shared/cleanup/test.cleaner';
import { afterAll, aroundEach, beforeAll } from 'vitest';

/**
 * Options for starting an HTTP E2E application with production wiring.
 */
type TestAppOptions = {
    /**
     * Controllers that expose test-only routes through the production HTTP pipeline.
     */
    readonly extraControllers?: readonly Type<unknown>[];

    /**
     * Provider replacements for external test doubles or targeted fault injection.
     */
    readonly overrides?: readonly {
        /**
         * Injection token for the provider to replace.
         */
        readonly provide: string | symbol;

        /**
         * Replacement value for the provider.
         */
        readonly useValue: unknown;
    }[];
};

/**
 * Manages an HTTP E2E application for the lifetime of a test.
 */
export class TestApp {
    /**
     * Cleaner shared by the tests in the registered suite.
     */
    private cleaner?: TestCleaner;

    /**
     * Nest application instance used by the current test.
     */
    private nestApp?: NestFastifyApplication;

    /**
     * Restricts creation to suite registration or startup of a second application.
     */
    private constructor() {}

    /**
     * Registers hooks that clean shared data and run each test with a fresh application.
     *
     * @param options Application options used for the suite.
     * @returns The suite's test application handle.
     */
    static registerForSuite(options: TestAppOptions = {}): TestApp {
        const testApp = new TestApp();

        beforeAll(() => {
            testApp.cleaner = TestCleaner.create();
        });
        aroundEach((fn) => testApp.runTestWithFreshApp(fn, options));
        afterAll(() => testApp.cleaner?.close());

        return testApp;
    }

    /**
     * Opens the second application in a multi-instance scenario.
     *
     * @remarks **Warning:** Use this only for a second application after the primary application
     * started through {@link TestApp.registerForSuite} is running. Call {@link TestApp.close}
     * in the caller's `finally` block.
     *
     * @param appOptions Options specific to the second application.
     * @returns The second application's handle.
     * @throws {Error} If the application fails to start.
     * @throws {AggregateError} If startup and the subsequent cleanup both fail.
     */
    static async startSecondApp(appOptions: TestAppOptions = {}): Promise<TestApp> {
        const testApp = new TestApp();
        await testApp.open(appOptions);

        return testApp;
    }

    /**
     * Cleans shared data, runs the test with a fresh application, and closes it afterward.
     *
     * @param fn Runs the test and its `beforeEach` and `afterEach` hooks.
     * @param appOptions Options for the application used by this test.
     * @throws {Error} If the suite cleaner was not initialized or cleanup fails.
     */
    private async runTestWithFreshApp(fn: () => Promise<void>, appOptions: TestAppOptions) {
        if (!this.cleaner) {
            throw new Error('The test cleaner has not been initialized.');
        }

        await this.cleaner.clean();
        await this.open(appOptions);

        try {
            await fn();
        } finally {
            await this.close();
        }
    }

    /**
     * Starts the application with production bootstrap settings on an OS-assigned loopback port.
     *
     * @param options.extraControllers Test-only controllers to register.
     * @param options.overrides Provider overrides for this application instance.
     * @throws {Error} If the application fails to start.
     * @throws {AggregateError} If startup and the subsequent cleanup both fail.
     */
    private async open({ extraControllers = [], overrides = [] }: TestAppOptions) {
        const builder = Test.createTestingModule({
            imports: [AppModule],
            controllers: [...extraControllers],
        });

        builder.overrideProvider(TOKEN_EMAILER_PORT).useValue({
            sendEmail: () => Promise.reject(new Error('No email delivery test double was configured.')),
        } satisfies IEmailerPort);

        for (const { provide, useValue } of overrides) {
            builder.overrideProvider(provide).useValue(useValue);
        }

        const module = await builder.compile();
        try {
            const app = module.createNestApplication<NestFastifyApplication>(createApplicationAdapter(), {
                bufferLogs: true,
            });
            this.nestApp = app;

            configureApplication(app);
            await app.init();

            // Rate-limit Redis connects in the background, so app.init() can finish before it is ready.
            const rateLimitRedis = app.get<RedisClientType>(TOKEN_RATE_LIMIT_CONNECTION);
            if (!rateLimitRedis.isReady) {
                await once(rateLimitRedis, 'ready');
            }

            await app.listen(0, '127.0.0.1');
        } catch (error) {
            try {
                if (this.nestApp) {
                    await this.close();
                } else {
                    await module.close();
                }
            } catch (closeError) {
                throw new AggregateError([error, closeError], 'Test application startup and cleanup both failed.');
            }

            throw error;
        }
    }

    /**
     * Closes the application through its production lifecycle hooks.
     *
     * @throws {Error} If Nest fails to close the application.
     */
    async close() {
        const nestApp = this.nestApp;

        delete this.nestApp;

        await nestApp?.close();
    }

    /**
     * Resolves a running application's provider for test setup, observation, or fault injection.
     *
     * @param token Registered Nest injection token.
     * @returns The production provider or its scenario-specific replacement.
     * @throws {Error} If the test application is not running.
     */
    get<T>(token: Type<T> | string | symbol): T {
        if (!this.nestApp) {
            throw new Error('The test application is not running.');
        }

        return this.nestApp.get<T>(token);
    }

    /**
     * Gets the URL of the application running for the current test.
     *
     * @returns The application's HTTP URL.
     * @throws {Error} If the test application is not running.
     */
    async getUrl(): Promise<string> {
        if (!this.nestApp) {
            throw new Error('The test application is not running.');
        }

        return this.nestApp.getUrl();
    }
}
