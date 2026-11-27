/**
 * @file module.spec.ts
 * @description Verifies the dedicated signing secret of the exported email confirmation token port.
 */

import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { ENV } from 'src/core/config';
import {
    EMAIL_CONFIRMATION_TOKEN_TYPE,
    TOKEN_EMAIL_CONFIRMATION_TOKEN_PORT,
} from 'src/core/security/email-change/email-confirmation-token';
import { EmailChangeModule } from 'src/core/security/email-change/module';
import type { ITokenPort } from 'src/core/security/token';
import { describe, expect, it } from 'vitest';

describe('EmailChangeModule', () => {
    it('exports an email confirmation port that signs with the configured email confirmation secret', async () => {
        const emailConfirmationSecret = 'email-confirmation-test-key-'.repeat(2),
            consumerToken = Symbol(),
            module = await Test.createTestingModule({
                imports: [
                    ConfigModule.forRoot({
                        isGlobal: true,
                        ignoreEnvFile: true,
                        skipProcessEnv: true,
                        validatePredefined: false,
                        load: [
                            () => ({
                                [ENV.JWT_EMAIL_CONFIRM_SECRET]: emailConfirmationSecret,
                                [ENV.JWT_ACTIVATION_SECRET]: 'activation-test-key-'.repeat(2),
                            }),
                        ],
                    }),
                    EmailChangeModule,
                ],
                providers: [{ provide: consumerToken, useExisting: TOKEN_EMAIL_CONFIRMATION_TOKEN_PORT }],
            }).compile();

        try {
            await expect(
                new JwtService().verifyAsync(
                    await module
                        .get<ITokenPort<typeof EMAIL_CONFIRMATION_TOKEN_TYPE>>(consumerToken)
                        .sign(EMAIL_CONFIRMATION_TOKEN_TYPE, {}),
                    { secret: emailConfirmationSecret, algorithms: ['HS256'] },
                ),
            ).resolves.toMatchObject({ type: EMAIL_CONFIRMATION_TOKEN_TYPE });
        } finally {
            await module.close();
        }
    });
});
