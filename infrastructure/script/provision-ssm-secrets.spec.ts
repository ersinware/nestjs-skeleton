/**
 * @file provision-ssm-secrets.spec.ts
 * @description Verifies CLI validation, idempotent SSM SecureString provisioning, secret format rules, and non-leakage in provision-ssm-secrets.mjs.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { describe, expect, it } from 'vitest';

describe('provision-ssm-secrets.mjs', () => {
    /**
     * Recorded `aws` CLI invocation captured by the test stub.
     */
    type RecordedAwsCall = {
        /**
         * Raw argument vector passed to the stubbed `aws` binary.
         */
        readonly args: readonly string[];
    };

    /**
     * Configuration for the stubbed `aws` CLI behavior during a single test run.
     */
    type AwsStubConfig = {
        /**
         * Existing parameter paths mapped to sentinel values returned by `ssm get-parameter`.
         */
        readonly existingParameters?: Readonly<Record<string, string>>;

        /**
         * Parameter path that triggers a non-`ParameterNotFound` error on `ssm get-parameter`.
         */
        readonly failInspectPath?: string;

        /**
         * Raw provider diagnostic appended to a failed parameter lookup.
         */
        readonly inspectFailureDetail?: string;

        /**
         * Parameter path that triggers a failure on `ssm put-parameter`.
         */
        readonly failPutPath?: string;

        /**
         * Whether the provider error includes the attempted value in its diagnostics.
         */
        readonly echoRejectedValue?: boolean;
    };

    /**
     * Captured CLI execution outcome along with recorded `aws` invocations.
     */
    type ProvisionRunResult = {
        /**
         * Process exit code returned by the provisioning script.
         */
        readonly status: number | null;

        /**
         * Captured standard output text.
         */
        readonly stdout: string;

        /**
         * Captured standard error text.
         */
        readonly stderr: string;

        /**
         * Chronological list of `aws` CLI invocations performed by the script.
         */
        readonly awsCalls: readonly RecordedAwsCall[];
    };

    const /**
         * Absolute path to the executable SSM provisioning CLI under test.
         */
        SCRIPT_PATH = resolve(__dirname, 'provision-ssm-secrets.mjs'),
        /**
         * Directory containing the active `node` binary so isolated `PATH` runs can still invoke `#!/usr/bin/env node`.
         */
        NODE_BIN_DIR = dirname(process.execPath),
        /**
         * Allowed RDS master password character class.
         */
        RDS_MASTER_PASSWORD_REGEX = /^[A-Za-z0-9!#$%^&*()\-_=+]{32}$/,
        /**
         * Allowed RFC 3986 unreserved password character class for PostgreSQL URIs.
         */
        URI_SAFE_PASSWORD_PATTERN = '[A-Za-z0-9._~-]{32}',
        /**
         * Expected 64-character lowercase hexadecimal format for 32-byte application secrets.
         */
        HEX_32_REGEX = /^[0-9a-f]{64}$/;

    /**
     * Builds the Node.js stub script that emulates `aws ssm get-parameter` and `aws ssm put-parameter`.
     *
     * @returns Executable JavaScript source for the `aws` stub binary.
     */
    function buildAwsStubSource(): string {
        return `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const args = process.argv.slice(2);
const config = JSON.parse(readFileSync(process.env.AWS_STUB_CONFIG, 'utf8'));
appendFileSync(process.env.AWS_STUB_LOG, JSON.stringify({ args }) + '\\n', 'utf8');

function getFlagValue(flag) {
    const index = args.indexOf(flag);
    return index >= 0 && index + 1 < args.length ? args[index + 1] : '';
}

if (args[0] === 'ssm' && args[1] === 'get-parameter') {
    const name = getFlagValue('--name');
    if (config.failInspectPath && config.failInspectPath === name) {
        process.stderr.write('An error occurred (AccessDeniedException) when calling the GetParameter operation: denied\\n');
        process.stderr.write(config.inspectFailureDetail ?? '');
        process.exit(254);
    }
    if (config.existingParameters && Object.hasOwn(config.existingParameters, name)) {
        process.stdout.write(JSON.stringify({ Parameter: { Name: name, Value: config.existingParameters[name] } }) + '\\n');
        process.exit(0);
    }
    process.stderr.write('An error occurred (ParameterNotFound) when calling the GetParameter operation\\n');
    process.exit(254);
}

if (args[0] === 'ssm' && args[1] === 'put-parameter') {
    const name = getFlagValue('--name');
    if (config.failPutPath && config.failPutPath === name) {
        if (config.echoRejectedValue) {
            process.stderr.write('Rejected parameter value: ' + getFlagValue('--value') + '\\n');
        }
        process.stderr.write('An error occurred (ParameterAlreadyExists) when calling the PutParameter operation\\n');
        process.exit(254);
    }
    process.stdout.write(JSON.stringify({ Version: 1, Tier: 'Standard' }) + '\\n');
    process.exit(0);
}

process.stderr.write('Unexpected aws invocation: ' + args.join(' ') + '\\n');
process.exit(1);
`;
    }

    /**
     * Executes `provision-ssm-secrets.mjs` with an isolated stubbed `aws` CLI on `PATH`.
     *
     * @param args CLI arguments passed to the script.
     * @param stubConfig Optional behavior overrides for the stubbed `aws` binary.
     * @returns Exit status, captured streams, and recorded `aws` invocations.
     */
    function runScript(args: readonly string[], stubConfig: AwsStubConfig = {}): ProvisionRunResult {
        const tempDirectory = mkdtempSync(join(tmpdir(), 'provision-ssm-secrets-'));

        try {
            const binDir = join(tempDirectory, 'bin'),
                awsStubPath = join(binDir, 'aws'),
                configPath = join(tempDirectory, 'stub-config.json'),
                logPath = join(tempDirectory, 'stub-log.jsonl');

            writeFileSync(configPath, JSON.stringify(stubConfig), 'utf8');
            writeFileSync(logPath, '', 'utf8');
            mkdirSync(binDir, { recursive: true });
            writeFileSync(awsStubPath, buildAwsStubSource(), 'utf8');
            chmodSync(awsStubPath, 0o755);

            const result = spawnSync(SCRIPT_PATH, args, {
                encoding: 'utf8',
                env: {
                    PATH: `${binDir}:${NODE_BIN_DIR}`,
                    AWS_STUB_CONFIG: configPath,
                    AWS_STUB_LOG: logPath,
                },
            });

            if (result.error) {
                throw result.error;
            }

            const rawLog = readFileSync(logPath, 'utf8').trim(),
                awsCalls: RecordedAwsCall[] =
                    rawLog.length === 0 ? [] : rawLog.split('\n').map((line) => JSON.parse(line) as RecordedAwsCall);

            return {
                status: result.status,
                stdout: result.stdout ?? '',
                stderr: result.stderr ?? '',
                awsCalls,
            };
        } finally {
            rmSync(tempDirectory, { recursive: true, force: true });
        }
    }

    /**
     * Reads the value immediately following a CLI flag in a recorded `aws` argument vector.
     *
     * @param args Recorded argument vector.
     * @param flag Flag name to locate.
     * @returns Flag value or `undefined` when absent.
     */
    function readFlagValue(args: readonly string[], flag: string): string | undefined {
        const index = args.indexOf(flag);

        return index >= 0 ? args[index + 1] : undefined;
    }

    describe('CLI argument validation', () => {
        it.each([['--help'], ['-h']])('prints usage and exits 0 for %s without calling aws', (flag) => {
            const result = runScript([flag]);

            expect(result.status).toBe(0);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain('Usage:');
            expect(result.stderr).toContain('provision-ssm-secrets.mjs --mode pre-rds');
            expect(result.awsCalls).toHaveLength(0);
        });

        it.each(['constructor', '__proto__', 'toString'])(
            'rejects inherited mode name %s before contacting SSM',
            (mode) => {
                const result = runScript([
                    '--mode',
                    mode,
                    '--project',
                    'demo',
                    '--environment',
                    'prod',
                    '--region',
                    'eu-north-1',
                ]);

                expect(result.status).toBe(1);
                expect(result.stderr).toContain('--mode must be "pre-rds" or "post-rds"');
                expect(result.awsCalls).toHaveLength(0);
            },
        );

        it.each([
            { label: 'no arguments', args: [] },
            { label: 'missing --region', args: ['--mode', 'pre-rds', '--project', 'demo', '--environment', 'prod'] },
            {
                label: 'empty --project',
                args: ['--mode', 'pre-rds', '--project', '', '--environment', 'prod', '--region', 'eu-north-1'],
            },
            {
                label: 'invalid --mode',
                args: ['--mode', 'invalid', '--project', 'demo', '--environment', 'prod', '--region', 'eu-north-1'],
            },
            {
                label: 'unknown argument',
                args: [
                    '--mode',
                    'pre-rds',
                    '--project',
                    'demo',
                    '--environment',
                    'prod',
                    '--region',
                    'eu-north-1',
                    '--unknown',
                ],
            },
            {
                label: 'positional argument',
                args: [
                    '--mode',
                    'pre-rds',
                    '--project',
                    'demo',
                    '--environment',
                    'prod',
                    '--region',
                    'eu-north-1',
                    'x',
                ],
            },
            {
                label: 'post-rds missing endpoints and db-name',
                args: ['--mode', 'post-rds', '--project', 'demo', '--environment', 'prod', '--region', 'eu-north-1'],
            },
            {
                label: 'post-rds port 0',
                args: [
                    '--mode',
                    'post-rds',
                    '--project',
                    'demo',
                    '--environment',
                    'prod',
                    '--region',
                    'eu-north-1',
                    '--writer-endpoint',
                    'writer.internal',
                    '--reader-endpoint',
                    'reader.internal',
                    '--db-name',
                    'app',
                    '--port',
                    '0',
                ],
            },
            {
                label: 'post-rds port above 65535',
                args: [
                    '--mode',
                    'post-rds',
                    '--project',
                    'demo',
                    '--environment',
                    'prod',
                    '--region',
                    'eu-north-1',
                    '--writer-endpoint',
                    'writer.internal',
                    '--reader-endpoint',
                    'reader.internal',
                    '--db-name',
                    'app',
                    '--port',
                    '70000',
                ],
            },
            {
                label: 'post-rds non-numeric port',
                args: [
                    '--mode',
                    'post-rds',
                    '--project',
                    'demo',
                    '--environment',
                    'prod',
                    '--region',
                    'eu-north-1',
                    '--writer-endpoint',
                    'writer.internal',
                    '--reader-endpoint',
                    'reader.internal',
                    '--db-name',
                    'app',
                    '--port',
                    'abc',
                ],
            },
        ])('exits 1 without calling aws on $label', ({ args }) => {
            const result = runScript(args);

            expect(result.status).toBe(1);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain('Error:');
            expect(result.awsCalls).toHaveLength(0);
        });
    });

    describe('pre-rds mode', () => {
        const baseArgs = [
            '--mode',
            'pre-rds',
            '--project',
            'nestjs-skeleton',
            '--environment',
            'production',
            '--region',
            'eu-north-1',
        ] as const;

        it('creates all 8 pre-rds SecureString parameters with Standard tier, --no-overwrite, and no secret leakage', () => {
            const result = runScript(baseArgs);

            expect(result.status).toBe(0);
            expect(result.stderr).toBe('');

            const putCalls = result.awsCalls.filter((call) => call.args[1] === 'put-parameter');

            expect(putCalls).toHaveLength(8);

            const createdByPath = new Map<string, string>();

            for (const call of putCalls) {
                const path = readFlagValue(call.args, '--name'),
                    value = readFlagValue(call.args, '--value');

                expect(path).toBeDefined();
                expect(value).toBeDefined();
                expect(readFlagValue(call.args, '--region')).toBe('eu-north-1');
                expect(readFlagValue(call.args, '--type')).toBe('SecureString');
                expect(readFlagValue(call.args, '--tier')).toBe('Standard');
                expect(call.args).toContain('--no-overwrite');
                expect(call.args).toContain('Key=Project,Value=nestjs-skeleton');
                expect(call.args).toContain('Key=Environment,Value=production');

                createdByPath.set(path!, value!);
                expect(result.stdout).toContain(`[CREATED] ${path}`);
                expect(result.stdout).not.toContain(value!);
                expect(result.stderr).not.toContain(value!);
            }

            expect(new Set(createdByPath.values()).size).toBe(8);
            expect(createdByPath.get('/nestjs-skeleton/production/db/master-password')).toMatch(
                RDS_MASTER_PASSWORD_REGEX,
            );

            for (const appSecret of [
                'app/hashing-key',
                'app/jwt-access-secret',
                'app/jwt-refresh-secret',
                'app/jwt-invite-secret',
                'app/jwt-activation-secret',
                'app/jwt-upload-secret',
                'app/jwt-email-confirm-secret',
            ]) {
                expect(createdByPath.get(`/nestjs-skeleton/production/${appSecret}`)).toMatch(HEX_32_REGEX);
            }
        });

        it('skips existing parameters without calling put-parameter or leaking existing secret values', () => {
            const existingSecretSentinel = 'EXISTING_SSM_SECRET_SENTINEL_VALUE',
                result = runScript(baseArgs, {
                    existingParameters: {
                        '/nestjs-skeleton/production/db/master-password': existingSecretSentinel,
                        '/nestjs-skeleton/production/app/hashing-key': existingSecretSentinel,
                    },
                });

            expect(result.status).toBe(0);
            expect(result.stderr).toBe('');
            expect(result.stdout).toContain('[SKIP] /nestjs-skeleton/production/db/master-password (already exists)');
            expect(result.stdout).toContain('[SKIP] /nestjs-skeleton/production/app/hashing-key (already exists)');
            expect(result.stdout).not.toContain(existingSecretSentinel);
            expect(result.stderr).not.toContain(existingSecretSentinel);

            const putPaths = result.awsCalls
                .filter((call) => call.args[1] === 'put-parameter')
                .map((call) => readFlagValue(call.args, '--name'));

            expect(putPaths).toHaveLength(6);
            expect(putPaths).not.toContain('/nestjs-skeleton/production/db/master-password');
            expect(putPaths).not.toContain('/nestjs-skeleton/production/app/hashing-key');
        });
    });

    describe('post-rds mode', () => {
        const postRdsArgs = [
            '--mode',
            'post-rds',
            '--project',
            'nestjs-skeleton',
            '--environment',
            'production',
            '--region',
            'eu-north-1',
            '--writer-endpoint',
            'writer.cluster.eu-north-1.rds.amazonaws.com',
            '--reader-endpoint',
            'reader.cluster.eu-north-1.rds.amazonaws.com',
            '--db-name',
            'app',
            '--port',
            '5433',
        ] as const;

        it('creates role-specific PostgreSQL URLs with URI-safe passwords and no secret leakage', () => {
            const result = runScript(postRdsArgs);

            expect(result.status).toBe(0);
            expect(result.stderr).toBe('');

            const putCalls = result.awsCalls.filter((call) => call.args[1] === 'put-parameter');

            expect(putCalls).toHaveLength(3);

            const urlsByPath = new Map<string, string>();

            for (const call of putCalls) {
                const path = readFlagValue(call.args, '--name'),
                    value = readFlagValue(call.args, '--value');

                expect(path).toBeDefined();
                expect(value).toBeDefined();
                expect(readFlagValue(call.args, '--region')).toBe('eu-north-1');
                expect(readFlagValue(call.args, '--type')).toBe('SecureString');
                expect(readFlagValue(call.args, '--tier')).toBe('Standard');
                expect(call.args).toContain('--no-overwrite');
                expect(call.args).toContain('Key=Project,Value=nestjs-skeleton');
                expect(call.args).toContain('Key=Environment,Value=production');
                urlsByPath.set(path!, value!);
                expect(result.stdout).toContain(`[CREATED] ${path}`);
                expect(result.stdout).not.toContain(value!);
                expect(result.stderr).not.toContain(value!);
            }

            expect(new Set(Array.from(urlsByPath.values(), (url) => new URL(url).password)).size).toBe(3);
            expect(urlsByPath.get('/nestjs-skeleton/production/db/migration-url')).toMatch(
                new RegExp(
                    `^postgres://app_migration:${URI_SAFE_PASSWORD_PATTERN}@writer\\.cluster\\.eu-north-1\\.rds\\.amazonaws\\.com:5433/app$`,
                ),
            );
            expect(urlsByPath.get('/nestjs-skeleton/production/db/runtime-url')).toMatch(
                new RegExp(
                    `^postgres://app_runtime:${URI_SAFE_PASSWORD_PATTERN}@writer\\.cluster\\.eu-north-1\\.rds\\.amazonaws\\.com:5433/app$`,
                ),
            );
            expect(urlsByPath.get('/nestjs-skeleton/production/db/replica-url')).toMatch(
                new RegExp(
                    `^postgres://app_replica:${URI_SAFE_PASSWORD_PATTERN}@reader\\.cluster\\.eu-north-1\\.rds\\.amazonaws\\.com:5433/app$`,
                ),
            );
        });

        it('defaults --port to 5432 when omitted', () => {
            const result = runScript(postRdsArgs.slice(0, -2));

            expect(result.status).toBe(0);

            const putValues = result.awsCalls
                .filter((call) => call.args[1] === 'put-parameter')
                .map((call) => readFlagValue(call.args, '--value'));

            expect(putValues).toHaveLength(3);

            for (const url of putValues) {
                expect(url).toContain(':5432/app');
            }
        });

        it('skips existing database URL parameters without overwriting or leaking their values', () => {
            const existingUrlSentinel = 'postgres://app_runtime:EXISTING_DB_PASSWORD@writer.internal:5432/app',
                result = runScript(postRdsArgs, {
                    existingParameters: {
                        '/nestjs-skeleton/production/db/runtime-url': existingUrlSentinel,
                    },
                });

            expect(result.status).toBe(0);
            expect(result.stderr).toBe('');
            expect(result.stdout).toContain('[SKIP] /nestjs-skeleton/production/db/runtime-url (already exists)');
            expect(result.stdout).not.toContain(existingUrlSentinel);
            expect(result.stderr).not.toContain(existingUrlSentinel);

            const putPaths = result.awsCalls
                .filter((call) => call.args[1] === 'put-parameter')
                .map((call) => readFlagValue(call.args, '--name'));

            expect(putPaths).toEqual([
                '/nestjs-skeleton/production/db/migration-url',
                '/nestjs-skeleton/production/db/replica-url',
            ]);
        });
    });

    describe('AWS CLI failure handling', () => {
        const baseArgs = [
            '--mode',
            'pre-rds',
            '--project',
            'nestjs-skeleton',
            '--environment',
            'production',
            '--region',
            'eu-north-1',
        ] as const;

        it('stops provisioning without writing or forwarding provider diagnostics when inspection fails', () => {
            const path = '/nestjs-skeleton/production/db/master-password',
                providerDetail = 'Synthetic provider-only diagnostic',
                result = runScript(baseArgs, {
                    failInspectPath: path,
                    inspectFailureDetail: providerDetail,
                });

            expect(result.status).toBe(1);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain(`failed to inspect SSM parameter ${path}`);
            expect(result.stderr).not.toContain('AccessDeniedException');
            expect(result.stderr).not.toContain(providerDetail);
            expect(result.awsCalls.map(({ args }) => [args[1], readFlagValue(args, '--name')])).toStrictEqual([
                ['get-parameter', path],
            ]);
        });

        it('fails fast without echoing the generated secret when put-parameter fails', () => {
            const result = runScript(baseArgs, {
                failPutPath: '/nestjs-skeleton/production/db/master-password',
            });

            expect(result.status).toBe(1);
            expect(result.stderr).toContain('failed to create SSM parameter');
            expect(result.stderr).toContain('/nestjs-skeleton/production/db/master-password');
            expect(result.stderr).not.toContain('ParameterAlreadyExists');

            const attemptedPut = result.awsCalls.find((call) => call.args[1] === 'put-parameter'),
                attemptedSecret = attemptedPut ? readFlagValue(attemptedPut.args, '--value') : undefined;

            expect(result.awsCalls.map(({ args }) => args[1])).toEqual(['get-parameter', 'put-parameter']);
            expect(attemptedSecret).toBeDefined();
            expect(result.stdout).not.toContain(attemptedSecret!);
            expect(result.stderr).not.toContain(attemptedSecret!);
        });

        it('fails fast when aws binary is missing from PATH', () => {
            const result = spawnSync(SCRIPT_PATH, baseArgs, {
                encoding: 'utf8',
                env: {
                    PATH: NODE_BIN_DIR,
                },
            });

            if (result.error) {
                throw result.error;
            }

            expect(result.status).toBe(1);
            expect(result.stderr).toContain('required command not found: aws');
        });

        it('keeps the rejected secret out of CLI output when AWS diagnostics contain it', () => {
            const result = runScript(baseArgs, {
                    failPutPath: '/nestjs-skeleton/production/db/master-password',
                    echoRejectedValue: true,
                }),
                attemptedPut = result.awsCalls.find(({ args }) => args[1] === 'put-parameter'),
                recordedArgs = attemptedPut?.args ?? [],
                attemptedSecret = readFlagValue(recordedArgs, '--value') ?? '';

            expect(result.status).toBe(1);
            expect(attemptedSecret).toMatch(RDS_MASTER_PASSWORD_REGEX);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain('failed to create SSM parameter');
            expect(result.stderr).not.toContain(attemptedSecret);
        });
    });
});
