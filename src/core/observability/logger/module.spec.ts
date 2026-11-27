/**
 * @file module.spec.ts
 * @description Verifies that the configured HTTP log serializers omit sensitive data.
 */

import { HttpStatus } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PARAMS_PROVIDER_TOKEN, type Params } from 'nestjs-pino';
import type { Options } from 'pino-http';
import { ENV, Environment } from 'src/core/config';
import { LoggerModule } from 'src/core/observability/logger/module';
import { beforeEach, describe, expect, it } from 'vitest';

describe('LoggerModule', () => {
    /**
     * The request and response serializers registered with Pino's Nest module.
     */
    let serializers: NonNullable<Options['serializers']>;

    beforeEach(async ({ onTestFinished }) => {
        const module = await Test.createTestingModule({
            imports: [
                ConfigModule.forRoot({
                    isGlobal: true,
                    ignoreEnvFile: true,
                    skipProcessEnv: true,
                    validatePredefined: false,
                    load: [() => ({ [ENV.NODE_ENV]: Environment.TEST })],
                }),
                LoggerModule,
            ],
        }).compile();

        onTestFinished(() => module.close());

        const { pinoHttp } = module.get<Params>(PARAMS_PROVIDER_TOKEN);
        if (!pinoHttp || !('serializers' in pinoHttp) || !pinoHttp.serializers) {
            throw new Error('Expected configured HTTP log serializers.');
        }

        serializers = pinoHttp.serializers;
    });

    it('keeps diagnostic request fields and omits query parameters, body and sensitive headers', () => {
        expect(
            serializers['req']?.({
                id: 'request-42',
                method: 'POST',
                url: '/api/v1/sessions?token=fixture-token',
                remoteAddress: '192.0.2.42',
                headers: {
                    'user-agent': 'example-client',
                    authorization: 'Bearer fixture-access-token',
                    cookie: 'session=fixture-session',
                },
                body: { password: 'fixture-password' },
            }),
        ).toStrictEqual({
            id: 'request-42',
            method: 'POST',
            url: '/api/v1/sessions',
            remoteAddress: '192.0.2.42',
            userAgent: 'example-client',
        });
    });

    it('keeps only the response status and omits cookie headers', () => {
        expect(
            serializers['res']?.({
                statusCode: HttpStatus.CREATED,
                headers: { 'set-cookie': 'session=fixture-session' },
            }),
        ).toStrictEqual({ statusCode: HttpStatus.CREATED });
    });
});
