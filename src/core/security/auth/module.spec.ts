/**
 * @file module.spec.ts
 * @description Verifies the signing secret bound to each exported auth token port.
 */

import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { TestingModule } from '@nestjs/testing';
import { ENV } from 'src/core/config';
import { ACCESS_TOKEN_TYPE, TOKEN_AUTH_ACCESS_TOKEN_PORT } from 'src/core/security/auth/access-token';
import { AuthPolicyModule } from 'src/core/security/auth/module';
import { REFRESH_TOKEN_TYPE, TOKEN_AUTH_REFRESH_TOKEN_PORT } from 'src/core/security/auth/refresh-token';
import type { ITokenPort } from 'src/core/security/token';
import { createTestConfigModule, createTestModule } from 'test/shared/test-module';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

describe('AuthPolicyModule', () => {
    describe.each([
        { label: 'access', token: TOKEN_AUTH_ACCESS_TOKEN_PORT, type: ACCESS_TOKEN_TYPE, key: ENV.JWT_ACCESS_SECRET },
        {
            label: 'refresh',
            token: TOKEN_AUTH_REFRESH_TOKEN_PORT,
            type: REFRESH_TOKEN_TYPE,
            key: ENV.JWT_REFRESH_SECRET,
        },
    ] as const)('$label token', ({ token, type, key }) => {
        /**
         * Identifies the token port as injected into a consumer.
         */
        const consumerToken = Symbol();

        /**
         * Owns the module used to resolve the exported port.
         */
        let module: TestingModule;

        beforeEach(async () => {
            module = await createTestModule({
                imports: [createTestConfigModule(), AuthPolicyModule],
                providers: [{ provide: consumerToken, useExisting: token }],
                init: false,
            });
        });

        afterEach(async () => {
            await module?.close();
        });

        it('binds the exported port to its configured signing secret', async () => {
            await expect(
                new JwtService().verifyAsync(await module.get<ITokenPort<typeof type>>(consumerToken).sign(type, {}), {
                    secret: module.get(ConfigService).getOrThrow<string>(key),
                    algorithms: ['HS256'],
                }),
            ).resolves.toMatchObject({
                type,
            });
        });
    });
});
