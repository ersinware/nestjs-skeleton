/**
 * @file env.validation.spec.ts
 * @description Verifies application-specific rules for converting and validating the boot environment.
 */

import 'reflect-metadata';
import { validateConfig, type EnvironmentVariables } from 'src/core/config/environment/env.validation';
import { Environment } from 'src/core/config/environment/node-env.enum';
import { ExceptionTrackerEnvironment } from 'src/core/observability/exception-tracker';
import { describe, expect, it, vi } from 'vitest';

describe('validateConfig', () => {
    /**
     * Valid baseline boot configuration with optional settings omitted.
     */
    const validConfig = {
        PORT: 3000,
        NODE_ENV: Environment.DEVELOPMENT,
        TRUST_PROXY: 'false',
        SERVICE_NAME: 'api-test',
        API_PUBLIC_URL: 'http://localhost:3000',

        DATABASE_URL: 'postgres://localhost:5432/db',
        DATABASE_POOL_SIZE: 15,
        DATABASE_CONNECT_TIMEOUT: 2,
        DATABASE_STATEMENT_TIMEOUT: 4,
        DATABASE_QUERY_TIMEOUT: 5,
        DATABASE_IDLE_TIMEOUT: 10,
        DATABASE_MAX_LIFETIME: 30,

        JOB_QUEUE_POOL_SIZE: 20,
        JOB_QUEUE_DLQ_MONITOR_ENABLED: true,

        REDIS_CACHE_HOST: 'localhost',
        REDIS_CACHE_PORT: 6379,
        REDIS_CACHE_CONNECT_TIMEOUT: 1,
        REDIS_CACHE_MAX_RETRIES_PER_REQUEST: 0,
        REDIS_CACHE_COMMAND_TIMEOUT: 0.1,
        REDIS_CACHE_KEEP_ALIVE: 10,
        REDIS_SESSION_HOST: 'localhost',
        REDIS_SESSION_PORT: 6380,
        REDIS_SESSION_CONNECT_TIMEOUT: 1,
        REDIS_SESSION_MAX_RETRIES_PER_REQUEST: 1,
        REDIS_SESSION_COMMAND_TIMEOUT: 0.5,
        REDIS_SESSION_KEEP_ALIVE: 20,
        REDIS_RATE_LIMIT_HOST: 'localhost',
        REDIS_RATE_LIMIT_PORT: 6381,
        REDIS_RATE_LIMIT_CONNECT_TIMEOUT: 1,
        REDIS_RATE_LIMIT_COMMAND_TIMEOUT: 1,
        REDIS_RATE_LIMIT_KEEP_ALIVE: 30,

        HASHING_KEY: 'test-only-hashing-key-not-for-production',

        SESSION_ABSOLUTE_TTL_ADMIN: '8h',
        SESSION_ABSOLUTE_TTL_USER: '7d',
        SESSION_REFRESH_TTL: '7d',
        SESSION_ROTATION_GRACE_TTL: '30s',
        JWT_ACCESS_SECRET: 'access-secret-at-least-32-bytes!',
        JWT_ACCESS_TTL: '15m',
        JWT_REFRESH_SECRET: 'refresh-secret-at-least-32-bytes',
        JWT_INVITE_SECRET: 'invite-secret-at-least-32-bytes!',
        ADMIN_INVITE_URL: 'http://localhost:3001/admin/activate',
        INITIAL_ROOT_EMAIL: 'root@example.test',
        INITIAL_ROOT_NAME: 'Initial Admin',
        JWT_ACTIVATION_SECRET: 'activation-secret-at-least-32-bytes',
        USER_ACTIVATION_URL: 'http://localhost:3001/user/activate',
        JWT_UPLOAD_SECRET: 'upload-proof-secret-at-least-32-bytes',

        JWT_EMAIL_CONFIRM_SECRET: 'email-confirm-secret-at-least-32-bytes',
        ADMIN_EMAIL_CONFIRM_URL: 'http://localhost:3001/admin/email/confirm',
        USER_EMAIL_CONFIRM_URL: 'http://localhost:3001/user/email/confirm',

        HEALTH_HEAP_LIMIT_MB: 200,
        HEALTH_RSS_LIMIT_MB: 200,

        STORAGE_BUCKET: 'storage-test',
        STORAGE_REGION: 'us-east-1',
        STORAGE_CONNECT_TIMEOUT: 2,
        STORAGE_REQUEST_TIMEOUT: 10,

        EMAIL_FROM_NAME: 'Test Sender',
        EMAIL_FROM_ADDRESS: 'sender@example.com',
        EMAIL_API_KEY: 'email-api-key',

        SENTRY_DSN: 'https://publickey@sentry.example/1',
        SENTRY_ENVIRONMENT: ExceptionTrackerEnvironment.TEST,

        OTEL_SDK_DISABLED: true,
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'http://localhost:4318/v1/traces',
        OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: 'http://localhost:4318/v1/metrics',
        OTEL_SERVICE_NAME: 'nestjs-skeleton',
        OTEL_RESOURCE_ATTRIBUTES: 'service.namespace=nestjs-skeleton,deployment.environment.name=test',
        OTEL_NODE_RESOURCE_DETECTORS: 'env,host,process,serviceinstance',
        OTEL_SEMCONV_STABILITY_OPT_IN: 'http',
    } as const satisfies EnvironmentVariables;

    describe('environment value conversion', () => {
        it('converts raw environment strings to the application configuration', () => {
            expect(
                validateConfig(
                    Object.fromEntries(
                        Object.entries(validConfig).map(([key, value]) => [key, String(value)] as const),
                    ),
                ),
            ).toEqual(validConfig);
        });

        it.each([
            ['DATABASE_CONNECT_TIMEOUT', '1.25e-1', 0.125],
            ['DATABASE_REPLICA_POOL_SIZE', '3', 3],
        ] as const)('converts %s from %j to %d', (key, value, expected) => {
            expect(validateConfig({ ...validConfig, [key]: value })[key]).toBe(expected);
        });

        it.each([
            ['DATABASE_IDLE_TIMEOUT', ''],
            ['DATABASE_POOL_SIZE', '0x10'],
            ['PORT', true],
            ['JOB_QUEUE_DLQ_MONITOR_ENABLED', '1'],
        ] as const)('rejects implicit coercion of %s=%j', (key, value) => {
            expect(() => validateConfig({ ...validConfig, [key]: value })).toThrow(`property ${key} has failed`);
        });

        it('rejects a fractional connection pool size', () => {
            expect(() => validateConfig({ ...validConfig, DATABASE_POOL_SIZE: '1.5' })).toThrow(
                'property DATABASE_POOL_SIZE has failed',
            );
        });
    });

    describe('database query timer limits', () => {
        it.each([0.001, 2_147_483.647])('accepts %d seconds at the database query timer limits', (value) => {
            expect(validateConfig({ ...validConfig, DATABASE_QUERY_TIMEOUT: value }).DATABASE_QUERY_TIMEOUT).toBe(
                value,
            );
        });

        it.each([0.000_999, 2_147_483.648])('rejects %d seconds outside the database query timer limits', (value) => {
            expect(() => validateConfig({ ...validConfig, DATABASE_QUERY_TIMEOUT: value })).toThrow(
                'property DATABASE_QUERY_TIMEOUT has failed',
            );
        });
    });

    describe('empty and omitted settings', () => {
        it('treats an empty storage endpoint as unset', () => {
            expect(validateConfig({ ...validConfig, STORAGE_ENDPOINT: '' }).STORAGE_ENDPOINT).toBeUndefined();
        });

        it('preserves an explicitly configured storage endpoint', () => {
            expect(validateConfig({ ...validConfig, STORAGE_ENDPOINT: 'http://127.0.0.1:8333' }).STORAGE_ENDPOINT).toBe(
                'http://127.0.0.1:8333',
            );
        });

        it('rejects a blank replica pool size when it is configured', () => {
            expect(() => validateConfig({ ...validConfig, DATABASE_REPLICA_POOL_SIZE: '' })).toThrow(
                'property DATABASE_REPLICA_POOL_SIZE has failed',
            );
        });
    });

    describe('trusted proxy configuration', () => {
        it.each([
            '192.0.2.1',
            '192.0.2.1/32, 2001:db8::1/128',
            '192.0.2.0/1, 2001:db8::/1',
            'loopback, linklocal, uniquelocal',
        ])('accepts the proxy list %j', (value) => {
            expect(validateConfig({ ...validConfig, TRUST_PROXY: value }).TRUST_PROXY).toBe(value);
        });

        it.each([
            'true',
            '2',
            '0.0.0.0/0',
            '::/0',
            'loopback, 192.0.2.0/00',
            '192.0.2.1/33',
            '2001:db8::/129',
            'loopback, 999.1.1.1',
            'false,loopback',
        ])('rejects the proxy configuration %j at startup', (value) => {
            expect(() => validateConfig({ ...validConfig, TRUST_PROXY: value })).toThrow(
                'property TRUST_PROXY has failed',
            );
        });
    });

    describe('Redis host configuration', () => {
        it.each(['redis_cache', '192.0.2.1', '2001:db8::1'])('accepts the host %j', (value) => {
            expect(validateConfig({ ...validConfig, REDIS_CACHE_HOST: value }).REDIS_CACHE_HOST).toBe(value);
        });

        it.each(['http://redis-cache', 'redis-cache:6379', '999.999.999.999'])('rejects the host %j', (value) => {
            expect(() => validateConfig({ ...validConfig, REDIS_CACHE_HOST: value })).toThrow(
                'property REDIS_CACHE_HOST has failed',
            );
        });
    });

    describe('API public URL', () => {
        it.each(['http://localhost:3000', 'https://api.example.test', 'https://api.example.test/v1'])(
            'accepts the valid API public URL %j',
            (value) => {
                expect(validateConfig({ ...validConfig, API_PUBLIC_URL: value }).API_PUBLIC_URL).toBe(value);
            },
        );

        it.each([
            undefined,
            null,
            '',
            123,
            '/api',
            'ftp://api.example.test',
            'https://api.example.test/',
            'https://api.example.test?foo=1',
            'https://api.example.test#section',
            ' https://api.example.test ',
        ])('rejects the invalid API public URL %j', (value) => {
            expect(() => validateConfig({ ...validConfig, API_PUBLIC_URL: value })).toThrow(
                'property API_PUBLIC_URL has failed',
            );
        });
    });

    describe('email sender name', () => {
        it.each([undefined, null, 123, '', ' ', ' Sender', 'Sender ', 'A\rB', 'A\nB', 'Sender\n', 'A<B', 'A>B', 'A"B'])(
            'rejects an invalid header name %j',
            (value) => {
                expect(() => validateConfig({ ...validConfig, EMAIL_FROM_NAME: value })).toThrow(
                    'property EMAIL_FROM_NAME has failed',
                );
            },
        );
    });

    describe('initial root name', () => {
        it.each(['Li', 'É'.repeat(100), "İpek O’Neil-S. D'Arcy", 'Jose\u0301'])(
            'preserves the valid name %j',
            (value) => {
                expect(validateConfig({ ...validConfig, INITIAL_ROOT_NAME: value }).INITIAL_ROOT_NAME).toBe(value);
            },
        );

        it.each([
            undefined,
            null,
            123,
            '',
            'A',
            'A'.repeat(101),
            ' Admin',
            'Admin ',
            'Admin\n',
            '-Admin',
            'Admin1',
            'A\tB',
        ])('rejects an invalid name %j', (value) => {
            expect(() => validateConfig({ ...validConfig, INITIAL_ROOT_NAME: value })).toThrow(
                'property INITIAL_ROOT_NAME has failed',
            );
        });
    });

    describe('credential and activation settings', () => {
        it('accepts a configured initial root email', () => {
            expect(validateConfig(validConfig).INITIAL_ROOT_EMAIL).toBe('root@example.test');
        });

        it.each([undefined, null, '', ' ', 123, 'not-an-address', ' root@example.test '])(
            'rejects an invalid initial root email %j',
            (value) => {
                expect(() => validateConfig({ ...validConfig, INITIAL_ROOT_EMAIL: value })).toThrow(
                    'property INITIAL_ROOT_EMAIL has failed',
                );
            },
        );

        it('accepts a signing secret with exactly 32 UTF-8 bytes', () => {
            const secret = 'é'.repeat(16);

            expect(validateConfig({ ...validConfig, JWT_ACCESS_SECRET: secret }).JWT_ACCESS_SECRET).toBe(secret);
        });

        it.each([
            { reason: 'one byte below the minimum', secret: 'a'.repeat(31) },
            { reason: 'whitespace only', secret: ' '.repeat(32) },
        ])('rejects a signing secret that is $reason', ({ secret }) => {
            expect(() => validateConfig({ ...validConfig, JWT_ACCESS_SECRET: secret })).toThrow(
                'property JWT_ACCESS_SECRET has failed',
            );
        });

        it.each(['/activate', 'ftp://localhost/activate'])('rejects the activation link base %j', (value) => {
            expect(() => validateConfig({ ...validConfig, USER_ACTIVATION_URL: value })).toThrow(
                'property USER_ACTIVATION_URL has failed',
            );
        });
    });

    describe('session and JWT lifetimes', () => {
        it.each(['0s', '1.5h', '15'])('rejects an invalid access lifetime of %j', (value) => {
            expect(() => validateConfig({ ...validConfig, JWT_ACCESS_TTL: value })).toThrow(
                'property JWT_ACCESS_TTL has failed',
            );
        });

        it('accepts the last whole-second expiry that fits safely in milliseconds', () => {
            vi.spyOn(Date, 'now').mockReturnValue(Date.parse('1970-01-02T00:00:00.000Z'));

            expect(validateConfig({ ...validConfig, SESSION_REFRESH_TTL: '9007199168340s' }).SESSION_REFRESH_TTL).toBe(
                '9007199168340s',
            );
        });

        it('rejects an expiry one second beyond the safe millisecond range', () => {
            vi.spyOn(Date, 'now').mockReturnValue(Date.parse('1970-01-02T00:00:00.000Z'));

            expect(() => validateConfig({ ...validConfig, SESSION_REFRESH_TTL: '9007199168341s' })).toThrow(
                'property SESSION_REFRESH_TTL has failed',
            );
        });

        it('accepts an equal access and refresh lifetime expressed in different units', () => {
            expect(
                validateConfig({ ...validConfig, JWT_ACCESS_TTL: '15m', SESSION_REFRESH_TTL: '900s' })
                    .SESSION_REFRESH_TTL,
            ).toBe('900s');
        });

        it('rejects a refresh lifetime shorter than the access lifetime', () => {
            expect(() =>
                validateConfig({ ...validConfig, JWT_ACCESS_TTL: '15m', SESSION_REFRESH_TTL: '899s' }),
            ).toThrow('SESSION_REFRESH_TTL must be greater than or equal to JWT_ACCESS_TTL');
        });

        it.each(['1s', '60s', '1m'])('accepts rotation grace %j within the configured range', (value) => {
            expect(
                validateConfig({ ...validConfig, SESSION_ROTATION_GRACE_TTL: value }).SESSION_ROTATION_GRACE_TTL,
            ).toBe(value);
        });

        it.each(['0s', '61s', '2m', '0.5s'])('rejects invalid rotation grace %j', (value) => {
            expect(() => validateConfig({ ...validConfig, SESSION_ROTATION_GRACE_TTL: value })).toThrow(
                'property SESSION_ROTATION_GRACE_TTL has failed',
            );
        });
    });

    describe('observability settings', () => {
        it('preserves an empty Sentry DSN to disable exception tracking', () => {
            expect(validateConfig({ ...validConfig, SENTRY_DSN: '' }).SENTRY_DSN).toBe('');
        });

        it('rejects a missing Sentry DSN', () => {
            const config: Record<string, unknown> = { ...validConfig };
            delete config['SENTRY_DSN'];

            expect(() => validateConfig(config)).toThrow('property SENTRY_DSN has failed');
        });

        it.each(['https://sentry.example/1', 'https://publickey@sentry.example/project'])(
            'rejects the DSN %j without a public key or numeric project ID',
            (value) => {
                expect(() => validateConfig({ ...validConfig, SENTRY_DSN: value })).toThrow(
                    'property SENTRY_DSN has failed',
                );
            },
        );

        it.each(['env,host,process', 'serviceinstance,env,host,process'])(
            'rejects resource detectors %j that cannot preserve the instance identity',
            (value) => {
                expect(() => validateConfig({ ...validConfig, OTEL_NODE_RESOURCE_DETECTORS: value })).toThrow(
                    'property OTEL_NODE_RESOURCE_DETECTORS has failed',
                );
            },
        );
    });
});
