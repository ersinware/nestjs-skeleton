/**
 * @file module.spec.ts
 * @description Verifies environment-specific delivery through the exported emailer port.
 */

import type { TestingModule } from '@nestjs/testing';
import { ENV, Environment } from 'src/core/config';
import { EmailModule } from 'src/core/email/module';
import { TOKEN_EMAILER_PORT, type IEmailerPort } from 'src/core/email/port/emailer.port';
import { createTestConfigModule, createTestModule } from 'test/shared/test-module';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

describe('EmailModule', () => {
    const /**
         * Identifies the port as injected into an importing module.
         */
        consumerToken = Symbol(),
        /**
         * Uses the same email regardless of the selected environment.
         */
        email = { to: 'recipient@example.com', subject: 'Account notification', body: '<p>Hello</p>' } as const,
        /**
         * Identifies the logical delivery behind that email.
         */
        delivery = { queueName: 'user-activation', deliveryId: '01960000-0000-7000-8000-000000000011' } as const;

    let /**
         * Intercepts the provider request without an external connection.
         */
        fetchRequest: MockInstance<typeof fetch>;

    /**
     * Compiles the production module with an importing consumer and fixture-owned settings.
     *
     * @param overrides.NODE_ENV Selects a non-test adapter through the module's production factory.
     * @param overrides.EMAIL_API_KEY Supplies an empty key for the no-credential scenario.
     * @returns The module exposing the injected emailer port.
     */
    function createModule(overrides: {
        readonly [ENV.NODE_ENV]?: Environment;
        readonly [ENV.EMAIL_API_KEY]?: string;
    }): Promise<TestingModule> {
        return createTestModule({
            imports: [createTestConfigModule({ values: overrides }), EmailModule],
            providers: [{ provide: consumerToken, useExisting: TOKEN_EMAILER_PORT }],
            init: false,
        });
    }

    beforeEach(() => {
        fetchRequest = vi
            .spyOn(globalThis, 'fetch')
            .mockImplementation(() => Promise.resolve(Response.json({ id: 'email-id' })));
        vi.stubEnv('RESEND_BASE_URL', 'https://resend.example.test');
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    describe('test delivery', () => {
        /**
         * Owns the email module configured without a provider credential.
         */
        let module: TestingModule;

        beforeEach(async () => {
            module = await createModule({ [ENV.EMAIL_API_KEY]: '' });
        });

        afterEach(async () => {
            await module?.close();
        });

        it('discards test deliveries without a provider credential or request', async () => {
            await expect(module.get<IEmailerPort>(consumerToken).sendEmail(email, delivery)).resolves.toBeUndefined();

            expect(fetchRequest).not.toHaveBeenCalled();
        });
    });

    describe.each([Environment.DEVELOPMENT, Environment.PRODUCTION])('%s delivery', (environment) => {
        /**
         * Owns the email module configured for provider delivery.
         */
        let module: TestingModule;

        beforeEach(async () => {
            module = await createModule({ [ENV.NODE_ENV]: environment });
        });

        afterEach(async () => {
            await module?.close();
        });

        it('sends through the provider', async () => {
            await expect(module.get<IEmailerPort>(consumerToken).sendEmail(email, delivery)).resolves.toBeUndefined();

            expect(
                fetchRequest.mock.calls.map(([input, options]) => {
                    const { url, method } = new Request(input, options);

                    return { url, method };
                }),
            ).toStrictEqual([{ url: 'https://resend.example.test/emails', method: 'POST' }]);
        });
    });
});
