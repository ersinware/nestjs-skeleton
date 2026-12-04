/**
 * @file module.spec.ts
 * @description Verifies the dedicated signing secret of the exported email confirmation token port.
 */

import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { TestingModule } from '@nestjs/testing';
import { ENV } from 'src/core/config';
import {
    EMAIL_CONFIRMATION_TOKEN_TYPE,
    TOKEN_EMAIL_CONFIRMATION_TOKEN_PORT,
} from 'src/core/security/email-change/email-confirmation-token';
import { EmailChangeModule } from 'src/core/security/email-change/module';
import type { ITokenPort } from 'src/core/security/token';
import { createTestConfigModule, createTestModule } from 'test/shared/test-module';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

describe('EmailChangeModule', () => {
    /**
     * Resolves the exported port through an importing consumer.
     */
    const consumerToken = Symbol();

    /**
     * Owns the module used to resolve the exported port.
     */
    let module: TestingModule;

    beforeEach(async () => {
        module = await createTestModule({
            imports: [createTestConfigModule(), EmailChangeModule],
            providers: [{ provide: consumerToken, useExisting: TOKEN_EMAIL_CONFIRMATION_TOKEN_PORT }],
            init: false,
        });
    });

    afterEach(async () => {
        await module?.close();
    });

    it('exports an email confirmation port that signs with the configured email confirmation secret', async () => {
        await expect(
            new JwtService().verifyAsync(
                await module
                    .get<ITokenPort<typeof EMAIL_CONFIRMATION_TOKEN_TYPE>>(consumerToken)
                    .sign(EMAIL_CONFIRMATION_TOKEN_TYPE, {}),
                {
                    secret: module.get(ConfigService).getOrThrow<string>(ENV.JWT_EMAIL_CONFIRM_SECRET),
                    algorithms: ['HS256'],
                },
            ),
        ).resolves.toMatchObject({ type: EMAIL_CONFIRMATION_TOKEN_TYPE });
    });
});
