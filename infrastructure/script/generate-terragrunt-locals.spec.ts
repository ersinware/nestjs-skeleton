/**
 * @file generate-terragrunt-locals.spec.ts
 * @description Verifies HCL generation, fail-closed validation, and value non-leakage in generate-terragrunt-locals.mjs.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('generate-terragrunt-locals.mjs', () => {
    /**
     * Captured CLI execution outcome for assertions.
     */
    type ScriptRunResult = {
        /**
         * Process exit code returned by the generator script.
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
    };

    const /**
         * Absolute path to the executable generator CLI under test.
         */
        SCRIPT_PATH = resolve(__dirname, 'generate-terragrunt-locals.mjs'),
        /**
         * Sentinel string used to verify malformed inputs are never echoed to stderr.
         */
        SECRET_MARKER = 'TERRAGRUNT_LOCALS_SENTINEL_DO_NOT_LOG',
        /**
         * Complete valid set of required environment variables for synthetic runs.
         */
        VALID_ENV = {
            AWS_ACCOUNT_ID: '123456789012',
            AWS_REGION: 'eu-north-1',
            ASSET_CORS_ALLOWED_ORIGINS: '["https://app.example.com","https://admin.example.com"]',
            CLOUDFLARE_ZONE_ID: '00000000000000000000000000000000',
            API_DOMAIN: 'api.example.com',
            ASSETS_DOMAIN: 'assets.example.com',
            ADMIN_INVITE_URL: 'https://app.example.com/admin/activate',
            INITIAL_ROOT_EMAIL: 'root@example.com',
            INITIAL_ROOT_NAME: 'Root "Admin"',
            USER_ACTIVATION_URL: 'https://app.example.com/user/activate',
            ADMIN_EMAIL_CONFIRM_URL: 'https://app.example.com/admin/email/confirm',
            USER_EMAIL_CONFIRM_URL: 'https://app.example.com/user/email/confirm',
            EMAIL_FROM_NAME: 'Example App',
            EMAIL_FROM_ADDRESS: 'noreply@example.com',
        } as const satisfies Record<string, string>,
        /**
         * Each missing input must prevent generation of both files.
         */
        REQUIRED_ENV_KEYS = Object.keys(VALID_ENV);

    /**
     * Executes the generator CLI with isolated environment variables, optional arguments, and working directory.
     *
     * @param args CLI arguments passed after the script path.
     * @param env Environment variable overrides for the subprocess.
     * @param cwd Optional working directory for the subprocess.
     * @returns Exit status and captured stdout/stderr streams.
     */
    function runScript(
        args: readonly string[],
        env: Readonly<Record<string, string | undefined>>,
        cwd?: string,
    ): ScriptRunResult {
        const result = spawnSync(SCRIPT_PATH, args, {
            encoding: 'utf8',
            ...(cwd !== undefined ? { cwd } : {}),
            env: {
                PATH: process.env['PATH'] ?? '',
                ...env,
            },
        });

        if (result.error) {
            throw result.error;
        }

        return {
            status: result.status,
            stdout: result.stdout ?? '',
            stderr: result.stderr ?? '',
        };
    }

    /**
     * Runs the generator inside an isolated temporary directory and invokes assertions before cleanup.
     *
     * @param env Environment variables passed to the generator subprocess.
     * @param assertFn Callback inspecting the run result and target directory contents.
     */
    function withTempTargetDir(
        env: Readonly<Record<string, string | undefined>>,
        assertFn: (result: ScriptRunResult, targetDir: string) => void,
    ): void {
        const targetDir = mkdtempSync(join(tmpdir(), 'generate-terragrunt-locals-'));

        try {
            const result = runScript([targetDir], env);

            assertFn(result, targetDir);
        } finally {
            rmSync(targetDir, { recursive: true, force: true });
        }
    }

    describe('valid generation', () => {
        it('writes env.local.hcl and service/local.hcl matching the expected HCL structure', () => {
            withTempTargetDir(
                {
                    ...VALID_ENV,
                    AWS_REGION: '  eu-north-1  ',
                },
                (result, targetDir) => {
                    const envLocalPath = join(targetDir, 'env.local.hcl'),
                        serviceLocalPath = join(targetDir, 'service', 'local.hcl');

                    expect(result.status).toBe(0);
                    expect(result.stderr).toBe('');
                    expect(result.stdout).toContain(`Generated ${envLocalPath} and ${serviceLocalPath}.`);
                    expect(readFileSync(envLocalPath, 'utf8')).toBe(
                        [
                            'locals {',
                            '  aws_account_id = "123456789012"',
                            '  aws_region     = "eu-north-1"',
                            '}',
                            '',
                        ].join('\n'),
                    );
                    expect(readFileSync(serviceLocalPath, 'utf8')).toBe(
                        [
                            'locals {',
                            '  # Storage',
                            '  asset_cors_allowed_origins = ["https://app.example.com","https://admin.example.com"]',
                            '',
                            '  # Certificates & CDN',
                            '  cloudflare_zone_id = "00000000000000000000000000000000"',
                            '  api_domain         = "api.example.com"',
                            '  assets_domain      = "assets.example.com"',
                            '',
                            '  # API',
                            '  api_env = {',
                            '    ADMIN_INVITE_URL        = "https://app.example.com/admin/activate"',
                            '    INITIAL_ROOT_EMAIL      = "root@example.com"',
                            '    INITIAL_ROOT_NAME       = "Root \\"Admin\\""',
                            '    USER_ACTIVATION_URL     = "https://app.example.com/user/activate"',
                            '    ADMIN_EMAIL_CONFIRM_URL = "https://app.example.com/admin/email/confirm"',
                            '    USER_EMAIL_CONFIRM_URL  = "https://app.example.com/user/email/confirm"',
                            '    EMAIL_FROM_NAME         = "Example App"',
                            '    EMAIL_FROM_ADDRESS      = "noreply@example.com"',
                            '  }',
                            '}',
                            '',
                        ].join('\n'),
                    );
                },
            );
        });

        it('keeps HCL template markers literal in both strings and array elements', () => {
            withTempTargetDir(
                {
                    ...VALID_ENV,
                    ASSET_CORS_ALLOWED_ORIGINS: JSON.stringify(['https://example.test/${1 + 1}/%{demo}']),
                    EMAIL_FROM_NAME: 'Team ${1 + 1} %{demo}',
                },
                (result, targetDir) => {
                    expect(result.status).toBe(0);

                    const serviceHcl = readFileSync(join(targetDir, 'service', 'local.hcl'), 'utf8');

                    expect(serviceHcl.split('\n').map((line) => line.trim())).toEqual(
                        expect.arrayContaining([
                            'asset_cors_allowed_origins = ["https://example.test/$${1 + 1}/%%{demo}"]',
                            'EMAIL_FROM_NAME         = "Team $${1 + 1} %%{demo}"',
                        ]),
                    );
                },
            );
        });

        it('replaces both local files when rerun with updated configuration', () => {
            withTempTargetDir(VALID_ENV, (initialResult, targetDir) => {
                expect(initialResult.status).toBe(0);

                const result = runScript([targetDir], {
                    ...VALID_ENV,
                    AWS_REGION: 'eu-west-1',
                    API_DOMAIN: 'next.example.com',
                });

                expect(result.status).toBe(0);
                expect(result.stderr).toBe('');

                const envHcl = readFileSync(join(targetDir, 'env.local.hcl'), 'utf8'),
                    serviceHcl = readFileSync(join(targetDir, 'service', 'local.hcl'), 'utf8');

                expect(envHcl).toContain('"eu-west-1"');
                expect(envHcl).not.toContain(VALID_ENV.AWS_REGION);
                expect(serviceHcl).toContain('"next.example.com"');
                expect(serviceHcl).not.toContain(VALID_ENV.API_DOMAIN);
            });
        });

        it('uses infrastructure/environments/production relative to cwd when no target directory argument is provided', () => {
            const tempCwd = mkdtempSync(join(tmpdir(), 'generate-terragrunt-locals-cwd-'));

            try {
                const result = runScript([], VALID_ENV, tempCwd),
                    envLocalPath = join('infrastructure', 'environments', 'production', 'env.local.hcl'),
                    serviceLocalPath = join('infrastructure', 'environments', 'production', 'service', 'local.hcl');

                expect(result.status).toBe(0);
                expect(result.stderr).toBe('');
                expect(result.stdout).toContain(`Generated ${envLocalPath} and ${serviceLocalPath}.`);
                expect(existsSync(join(tempCwd, envLocalPath))).toBe(true);
                expect(existsSync(join(tempCwd, serviceLocalPath))).toBe(true);
            } finally {
                rmSync(tempCwd, { recursive: true, force: true });
            }
        });
    });

    describe('fail-closed validation', () => {
        it('preserves both generated files when a subsequent run has an invalid service input', () => {
            withTempTargetDir(VALID_ENV, (initialResult, targetDir) => {
                expect(initialResult.status).toBe(0);

                const envLocalPath = join(targetDir, 'env.local.hcl'),
                    serviceLocalPath = join(targetDir, 'service', 'local.hcl'),
                    originalEnv = readFileSync(envLocalPath, 'utf8'),
                    originalService = readFileSync(serviceLocalPath, 'utf8'),
                    result = runScript([targetDir], {
                        ...VALID_ENV,
                        AWS_REGION: 'eu-west-1',
                        API_DOMAIN: 'next.example.com',
                        EMAIL_FROM_ADDRESS: '',
                    });

                expect(result.status).toBe(2);
                expect(result.stdout).toBe('');
                expect(result.stderr).toContain('Missing required environment variable: EMAIL_FROM_ADDRESS');
                expect(readFileSync(envLocalPath, 'utf8')).toBe(originalEnv);
                expect(readFileSync(serviceLocalPath, 'utf8')).toBe(originalService);
            });
        });

        it.each(REQUIRED_ENV_KEYS)('exits with code 2 when %s is missing without writing files', (missingKey) => {
            const envWithoutKey = Object.fromEntries(Object.entries(VALID_ENV).filter(([key]) => key !== missingKey));

            withTempTargetDir(envWithoutKey, (result, targetDir) => {
                expect(result.status).toBe(2);
                expect(result.stdout).toBe('');
                expect(result.stderr).toContain(`Missing required environment variable: ${missingKey}`);
                expect(existsSync(join(targetDir, 'env.local.hcl'))).toBe(false);
                expect(existsSync(join(targetDir, 'service', 'local.hcl'))).toBe(false);
            });
        });

        it('exits with code 2 when a required environment variable is blank whitespace', () => {
            withTempTargetDir({ ...VALID_ENV, API_DOMAIN: '   \t  ' }, (result, targetDir) => {
                expect(result.status).toBe(2);
                expect(result.stderr).toContain('Missing required environment variable: API_DOMAIN');
                expect(existsSync(join(targetDir, 'env.local.hcl'))).toBe(false);
            });
        });

        it.each([
            { label: 'malformed JSON', value: `[broken ${SECRET_MARKER}` },
            { label: 'non-array JSON', value: `{"origin":"${SECRET_MARKER}"}` },
            { label: 'empty JSON array', value: '[]' },
            { label: 'non-string array item', value: '[123]' },
            { label: 'blank string array item', value: '["   "]' },
            { label: 'invalid trailing origin', value: JSON.stringify([SECRET_MARKER, null]) },
        ])('exits with code 2 on $label in ASSET_CORS_ALLOWED_ORIGINS without echoing raw input', ({ value }) => {
            withTempTargetDir({ ...VALID_ENV, ASSET_CORS_ALLOWED_ORIGINS: value }, (result, targetDir) => {
                expect(result.status).toBe(2);
                expect(result.stdout).toBe('');
                expect(result.stderr).toContain('ASSET_CORS_ALLOWED_ORIGINS');
                expect(result.stderr).not.toContain(SECRET_MARKER);
                expect(existsSync(join(targetDir, 'env.local.hcl'))).toBe(false);
                expect(existsSync(join(targetDir, 'service', 'local.hcl'))).toBe(false);
            });
        });

        it('exits with code 2 when extra CLI arguments are provided', () => {
            const result = runScript(['dir-a', 'dir-b'], VALID_ENV);

            expect(result.status).toBe(2);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain('Usage:');
        });

        it('exits with code 2 when target directory argument is blank', () => {
            const result = runScript(['   '], VALID_ENV);

            expect(result.status).toBe(2);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain('Target directory argument must be a non-empty path.');
        });

        it('exits with code 2 when the target directory path points to an existing file', () => {
            const tempDir = mkdtempSync(join(tmpdir(), 'generate-terragrunt-locals-fs-')),
                blockingFile = join(tempDir, 'not-a-directory');

            try {
                writeFileSync(blockingFile, 'occupied', 'utf8');

                const result = runScript([blockingFile], VALID_ENV);

                expect(result.status).toBe(2);
                expect(result.stdout).toBe('');
                expect(result.stderr).toContain('ERROR:');
                expect(result.stderr).toMatch(/EEXIST|ENOTDIR/);
            } finally {
                rmSync(tempDir, { recursive: true, force: true });
            }
        });
    });
});
