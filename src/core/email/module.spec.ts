/**
 * @file module.spec.ts
 * @description Verifies environment-specific delivery through the exported emailer port.
 */

import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { ENV, Environment } from 'src/core/config';
import { EmailModule } from 'src/core/email/module';
import { TOKEN_EMAILER_PORT, type IEmailerPort } from 'src/core/email/port/emailer.port';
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
        fetchRequest: MockInstance<typeof fetch>,
        /**
         * Owns the fixture providers until shutdown.
         */
        fixture: TestingModule | undefined;

    /**
     * Resolves the production port from an importing Nest module using fixture-owned settings.
     *
     * @param environment Selects the adapter through the module's production factory.
     * @param providerConfig.EMAIL_API_KEY The optional test credential for provider delivery.
     * @param providerConfig.EMAIL_FROM_ADDRESS The optional test sender for provider delivery.
     * @returns The injected emailer port.
     */
    async function resolveEmailer(
        environment: Environment,
        providerConfig: { readonly [ENV.EMAIL_API_KEY]?: string; readonly [ENV.EMAIL_FROM_ADDRESS]?: string } = {},
    ): Promise<IEmailerPort> {
        fixture = await Test.createTestingModule({
            imports: [
                ConfigModule.forRoot({
                    isGlobal: true,
                    ignoreEnvFile: true,
                    skipProcessEnv: true,
                    validatePredefined: false,
                    load: [() => ({ [ENV.NODE_ENV]: environment, ...providerConfig })],
                }),
                EmailModule,
            ],
            providers: [{ provide: consumerToken, useExisting: TOKEN_EMAILER_PORT }],
        }).compile();

        return fixture.get<IEmailerPort>(consumerToken);
    }

    beforeEach(() => {
        fetchRequest = vi
            .spyOn(globalThis, 'fetch')
            .mockImplementation(() => Promise.resolve(Response.json({ id: 'email-id' })));
        fixture = undefined;
        vi.stubEnv('RESEND_BASE_URL', 'https://resend.example.test');
    });

    afterEach(async () => {
        vi.unstubAllEnvs();
        await fixture?.close();
    });

    it('discards test deliveries without a provider credential or request', async () => {
        const emailer = await resolveEmailer(Environment.TEST);

        await expect(emailer.sendEmail(email, delivery)).resolves.toBeUndefined();

        expect(fetchRequest).not.toHaveBeenCalled();
    });

    it.each([Environment.DEVELOPMENT, Environment.PRODUCTION])(
        'sends through the provider in %s',
        async (environment) => {
            const emailer = await resolveEmailer(environment, {
                [ENV.EMAIL_API_KEY]: 're_fixture_key',
                [ENV.EMAIL_FROM_ADDRESS]: 'sender@example.com',
            });

            await expect(emailer.sendEmail(email, delivery)).resolves.toBeUndefined();

            expect(
                fetchRequest.mock.calls.map(([input, options]) => {
                    const { url, method } = new Request(input, options);

                    return { url, method };
                }),
            ).toStrictEqual([{ url: 'https://resend.example.test/emails', method: 'POST' }]);
        },
    );
});
