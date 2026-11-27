/**
 * @file module.spec.ts
 * @description Verifies the signing secret bound to each exported auth token port.
 */

import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { ENV } from 'src/core/config';
import { ACCESS_TOKEN_TYPE, TOKEN_AUTH_ACCESS_TOKEN_PORT } from 'src/core/security/auth/access-token';
import { AuthPolicyModule } from 'src/core/security/auth/module';
import { REFRESH_TOKEN_TYPE, TOKEN_AUTH_REFRESH_TOKEN_PORT } from 'src/core/security/auth/refresh-token';
import type { ITokenPort } from 'src/core/security/token';
import { describe, expect, it } from 'vitest';

describe('AuthPolicyModule', () => {
    /**
     * Assigns different test keys so a swapped or shared binding fails independent verification.
     */
    const config = {
        [ENV.JWT_ACCESS_SECRET]: 'access-test-key-'.repeat(3),
        [ENV.JWT_REFRESH_SECRET]: 'refresh-test-key-'.repeat(3),
        [ENV.JWT_ACCESS_TTL]: '15m',
    } as const;

    it.each([
        { label: 'access', token: TOKEN_AUTH_ACCESS_TOKEN_PORT, type: ACCESS_TOKEN_TYPE, key: ENV.JWT_ACCESS_SECRET },
        {
            label: 'refresh',
            token: TOKEN_AUTH_REFRESH_TOKEN_PORT,
            type: REFRESH_TOKEN_TYPE,
            key: ENV.JWT_REFRESH_SECRET,
        },
    ] as const)('binds the $label token port to its configured signing secret', async ({ token, type, key }) => {
        const consumerToken = Symbol(),
            module = await Test.createTestingModule({
                imports: [
                    ConfigModule.forRoot({
                        isGlobal: true,
                        ignoreEnvFile: true,
                        skipProcessEnv: true,
                        validatePredefined: false,
                        load: [() => config],
                    }),
                    AuthPolicyModule,
                ],
                providers: [{ provide: consumerToken, useExisting: token }],
            }).compile();

        try {
            const jwt = await module.get<ITokenPort<typeof type>>(consumerToken).sign(type, {});

            await expect(
                new JwtService().verifyAsync(jwt, { secret: config[key], algorithms: ['HS256'] }),
            ).resolves.toMatchObject({ type });
        } finally {
            await module.close();
        }
    });
});
