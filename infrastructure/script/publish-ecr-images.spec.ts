/**
 * @file publish-ecr-images.spec.ts
 * @description Verifies CLI validation, ECR reuse/push idempotency, Buildx arguments, JSON output, and token non-leakage in publish-ecr-images.mjs.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { describe, expect, it } from 'vitest';

describe('publish-ecr-images.mjs', () => {
    /**
     * Recorded external CLI invocation captured by the `aws` or `docker` test stub.
     */
    type RecordedCliCall = {
        /**
         * Invoked binary name (`aws` or `docker`).
         */
        readonly command: 'aws' | 'docker';

        /**
         * Raw argument vector passed to the stubbed binary.
         */
        readonly args: readonly string[];

        /**
         * Optional standard input received by the stubbed binary.
         */
        readonly stdin?: string;
    };

    /**
     * Configuration for the stubbed `aws` and `docker` CLIs during a single test run.
     */
    type CliStubConfig = {
        /**
         * URI returned by `aws ecr describe-repositories`.
         */
        readonly repositoryUrl?: string;

        /**
         * Exit code for `aws ecr describe-repositories`.
         */
        readonly describeRepositoriesStatus?: number;

        /**
         * Initial ECR tag-to-digest map present before the run begins.
         */
        readonly initialDigests?: Readonly<Record<string, string>>;

        /**
         * Digest map populated when `docker buildx build --push` pushes a tag.
         */
        readonly pushedDigests?: Readonly<Record<string, string>>;

        /**
         * Tag that triggers a non-`ImageNotFoundException` error on `aws ecr describe-images`.
         */
        readonly failDescribeTag?: string;

        /**
         * Raw provider diagnostic appended to a failed image lookup.
         */
        readonly describeFailureDetail?: string;

        /**
         * Sentinel token returned by `aws ecr get-login-password`.
         */
        readonly loginPassword?: string;

        /**
         * Forces `docker buildx version` to exit non-zero.
         */
        readonly failBuildxVersion?: boolean;

        /**
         * Forces `docker login` to exit non-zero.
         */
        readonly failDockerLogin?: boolean;

        /**
         * Forces `docker buildx build` to exit non-zero.
         */
        readonly failDockerBuild?: boolean;

        /**
         * Emulates stdout noise emitted by `docker buildx build` to verify it is redirected to `stderr`.
         */
        readonly buildStdoutNoise?: string;
    };

    /**
     * Captured CLI execution outcome along with recorded `aws` and `docker` invocations.
     */
    type PublishRunResult = {
        /**
         * Process exit code returned by the publish script.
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
         * Chronological list of `aws` and `docker` invocations performed by the script.
         */
        readonly calls: readonly RecordedCliCall[];

        /**
         * Contents of `--output-json` when requested and created.
         */
        readonly outputJsonContent?: string;
    };

    /**
     * Expected machine-readable JSON schema emitted by `publish-ecr-images.mjs`.
     */
    type PublishJsonOutput = {
        /**
         * Git commit SHA published or reused.
         */
        readonly sha: string;

        /**
         * Resolved ECR repository URI.
         */
        readonly repository_url: string;

        /**
         * Per-image metadata keyed by requested image type.
         */
        readonly images: Readonly<
            Record<
                string,
                {
                    /**
                     * Full ECR image tag (`<type>-<sha>`).
                     */
                    readonly tag: string;

                    /**
                     * Verified immutable `sha256:...` digest.
                     */
                    readonly digest: string;

                    /**
                     * Immutable digest-pinned image reference (`<repository_url>@<digest>`).
                     */
                    readonly image_ref: string;

                    /**
                     * Reuse or push status reported for the image.
                     */
                    readonly status: 'REUSED' | 'PUSHED';
                }
            >
        >;
    };

    const /**
         * Absolute path to the executable ECR publish CLI under test.
         */
        SCRIPT_PATH = resolve(__dirname, 'publish-ecr-images.mjs'),
        /**
         * Repository root expected in Docker Buildx context and Dockerfile paths.
         */
        REPO_ROOT = resolve(__dirname, '../..'),
        /**
         * Directory containing the active `node` binary so isolated `PATH` runs can still invoke `#!/usr/bin/env node`.
         */
        NODE_BIN_DIR = dirname(process.execPath),
        /**
         * Deterministic 40-character lowercase Git SHA fixture.
         */
        SAMPLE_SHA = '0123456789abcdef0123456789abcdef01234567',
        /**
         * Synthetic ECR repository URI fixture (reserved AWS documentation account ID).
         */
        SAMPLE_REPO_URL = '123456789012.dkr.ecr.eu-north-1.amazonaws.com/nestjs-skeleton-production-release',
        /**
         * Sentinel ECR login token used to prove zero token leakage across all streams and files.
         */
        ECR_TOKEN_SENTINEL = 'ECR_LOGIN_TOKEN_SENTINEL_DO_NOT_LEAK',
        /**
         * Deterministic `sha256:...` digest fixtures per image type.
         */
        DIGESTS = {
            api: `sha256:${'a'.repeat(64)}`,
            migration: `sha256:${'b'.repeat(64)}`,
            'otel-collector': `sha256:${'c'.repeat(64)}`,
            'fluent-bit': `sha256:${'d'.repeat(64)}`,
        } as const;

    /**
     * Builds the Node.js stub script that emulates `aws ecr` subcommands backed by a shared state file.
     *
     * @returns Executable JavaScript source for the `aws` stub binary.
     */
    function buildAwsStubSource(): string {
        return `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const args = process.argv.slice(2);
const config = JSON.parse(readFileSync(process.env.CLI_STUB_CONFIG, 'utf8'));
const state = JSON.parse(readFileSync(process.env.CLI_STUB_STATE, 'utf8'));
appendFileSync(process.env.CLI_STUB_LOG, JSON.stringify({ command: 'aws', args }) + '\\n', 'utf8');

function getFlagValue(flag) {
    const index = args.indexOf(flag);
    return index >= 0 && index + 1 < args.length ? args[index + 1] : '';
}

if (args[0] === 'ecr' && args[1] === 'describe-repositories') {
    if (config.describeRepositoriesStatus && config.describeRepositoriesStatus !== 0) {
        process.stderr.write('An error occurred (RepositoryNotFoundException)\\n');
        process.exit(config.describeRepositoriesStatus);
    }
    process.stdout.write((config.repositoryUrl ?? '') + '\\n');
    process.exit(0);
}

if (args[0] === 'ecr' && args[1] === 'describe-images') {
    const imageIds = getFlagValue('--image-ids');
    const tag = imageIds.replace(/^imageTag=/, '');
    if (config.failDescribeTag && config.failDescribeTag === tag) {
        process.stderr.write('An error occurred (AccessDeniedException) when calling DescribeImages\\n');
        process.stderr.write(config.describeFailureDetail ?? '');
        process.exit(254);
    }
    if (Object.hasOwn(state.digests, tag)) {
        process.stdout.write(state.digests[tag] + '\\n');
        process.exit(0);
    }
    process.stderr.write('An error occurred (ImageNotFoundException) when calling DescribeImages\\n');
    process.exit(254);
}

if (args[0] === 'ecr' && args[1] === 'get-login-password') {
    process.stdout.write((config.loginPassword ?? '') + '\\n');
    process.exit(0);
}

process.stderr.write('Unexpected aws invocation: ' + args.join(' ') + '\\n');
process.exit(1);
`;
    }

    /**
     * Builds the Node.js stub script that emulates `docker buildx version`, `docker login`, and `docker buildx build`.
     *
     * @returns Executable JavaScript source for the `docker` stub binary.
     */
    function buildDockerStubSource(): string {
        return `#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
const config = JSON.parse(readFileSync(process.env.CLI_STUB_CONFIG, 'utf8'));

if (args[0] === 'buildx' && args[1] === 'version') {
    appendFileSync(process.env.CLI_STUB_LOG, JSON.stringify({ command: 'docker', args }) + '\\n', 'utf8');
    if (config.failBuildxVersion) {
        process.stderr.write('docker: buildx is not installed\\n');
        process.exit(1);
    }
    process.stdout.write('github.com/docker/buildx v0.20.0\\n');
    process.exit(0);
}

if (args[0] === 'login') {
    const stdin = readFileSync(0, 'utf8');
    appendFileSync(process.env.CLI_STUB_LOG, JSON.stringify({ command: 'docker', args, stdin }) + '\\n', 'utf8');
    if (config.failDockerLogin) {
        process.stderr.write('Error response from daemon: unauthorized\\n');
        process.exit(1);
    }
    process.stdout.write('Login Succeeded\\n');
    process.exit(0);
}

if (args[0] === 'buildx' && args[1] === 'build') {
    appendFileSync(process.env.CLI_STUB_LOG, JSON.stringify({ command: 'docker', args }) + '\\n', 'utf8');
    if (config.buildStdoutNoise) {
        process.stdout.write(config.buildStdoutNoise + '\\n');
    }
    if (config.failDockerBuild) {
        process.stderr.write('ERROR: failed to solve\\n');
        process.exit(1);
    }
    const tagFlagIndex = args.indexOf('-t');
    const fullRef = tagFlagIndex >= 0 ? args[tagFlagIndex + 1] : '';
    const colonIndex = fullRef.lastIndexOf(':');
    const tag = colonIndex >= 0 ? fullRef.slice(colonIndex + 1) : '';
    const state = JSON.parse(readFileSync(process.env.CLI_STUB_STATE, 'utf8'));
    if (config.pushedDigests && Object.hasOwn(config.pushedDigests, tag)) {
        state.digests[tag] = config.pushedDigests[tag];
        writeFileSync(process.env.CLI_STUB_STATE, JSON.stringify(state), 'utf8');
    }
    process.exit(0);
}

appendFileSync(process.env.CLI_STUB_LOG, JSON.stringify({ command: 'docker', args }) + '\\n', 'utf8');
process.stderr.write('Unexpected docker invocation: ' + args.join(' ') + '\\n');
process.exit(1);
`;
    }

    /**
     * Executes `publish-ecr-images.mjs` with isolated stubbed `aws` and `docker` CLIs on `PATH`.
     *
     * @param args CLI arguments passed to the script.
     * @param stubConfig Optional behavior overrides for the stubbed CLIs.
     * @param outputJsonRelativePath Optional relative path inside the temp directory to pass as `--output-json`.
     * @returns Exit status, captured streams, recorded calls, and optional output JSON content.
     */
    function runScript(
        args: readonly string[],
        stubConfig: CliStubConfig = {},
        outputJsonRelativePath?: string,
    ): PublishRunResult {
        const tempDirectory = mkdtempSync(join(tmpdir(), 'publish-ecr-images-'));

        try {
            const binDir = join(tempDirectory, 'bin'),
                awsStubPath = join(binDir, 'aws'),
                dockerStubPath = join(binDir, 'docker'),
                configPath = join(tempDirectory, 'stub-config.json'),
                statePath = join(tempDirectory, 'stub-state.json'),
                logPath = join(tempDirectory, 'stub-log.jsonl'),
                resolvedConfig: CliStubConfig = {
                    repositoryUrl: SAMPLE_REPO_URL,
                    loginPassword: ECR_TOKEN_SENTINEL,
                    ...stubConfig,
                },
                outputJsonPath =
                    outputJsonRelativePath !== undefined ? join(tempDirectory, outputJsonRelativePath) : undefined,
                finalArgs = outputJsonPath !== undefined ? [...args, '--output-json', outputJsonPath] : [...args];

            mkdirSync(binDir, { recursive: true });
            writeFileSync(configPath, JSON.stringify(resolvedConfig), 'utf8');
            writeFileSync(statePath, JSON.stringify({ digests: { ...(stubConfig.initialDigests ?? {}) } }), 'utf8');
            writeFileSync(logPath, '', 'utf8');
            writeFileSync(awsStubPath, buildAwsStubSource(), 'utf8');
            writeFileSync(dockerStubPath, buildDockerStubSource(), 'utf8');
            chmodSync(awsStubPath, 0o755);
            chmodSync(dockerStubPath, 0o755);

            const result = spawnSync(SCRIPT_PATH, finalArgs, {
                    encoding: 'utf8',
                    env: {
                        ...process.env,
                        PATH: `${binDir}:${NODE_BIN_DIR}:${process.env['PATH'] ?? ''}`,
                        CLI_STUB_CONFIG: configPath,
                        CLI_STUB_STATE: statePath,
                        CLI_STUB_LOG: logPath,
                    },
                }),
                rawLog = readFileSync(logPath, 'utf8').trim(),
                calls: RecordedCliCall[] =
                    rawLog.length === 0 ? [] : rawLog.split('\n').map((line) => JSON.parse(line) as RecordedCliCall);

            let outputJsonContent: string | undefined;

            if (outputJsonPath !== undefined) {
                try {
                    outputJsonContent = readFileSync(outputJsonPath, 'utf8');
                } catch {
                    outputJsonContent = undefined;
                }
            }

            return {
                status: result.status,
                stdout: result.stdout ?? '',
                stderr: result.stderr ?? '',
                calls,
                ...(outputJsonContent !== undefined ? { outputJsonContent } : {}),
            };
        } finally {
            rmSync(tempDirectory, { recursive: true, force: true });
        }
    }

    describe('CLI argument validation', () => {
        it.each([['--help'], ['-h']])('prints usage and exits 0 for %s without calling aws or docker', (flag) => {
            const result = runScript([flag]);

            expect(result.status).toBe(0);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain('Usage:');
            expect(result.stderr).toContain('publish-ecr-images.mjs');
            expect(result.calls).toHaveLength(0);
        });

        it.each([
            { label: 'no arguments', args: [] },
            {
                label: 'missing --images',
                args: ['--repository-name', 'demo-release', '--region', 'eu-north-1', '--sha', SAMPLE_SHA],
            },
            {
                label: 'empty --output-json',
                args: [
                    '--repository-name',
                    'demo-release',
                    '--region',
                    'eu-north-1',
                    '--sha',
                    SAMPLE_SHA,
                    '--images',
                    'api',
                    '--output-json',
                    '',
                ],
            },
            {
                label: 'unknown flag',
                args: [
                    '--repository-name',
                    'demo-release',
                    '--region',
                    'eu-north-1',
                    '--sha',
                    SAMPLE_SHA,
                    '--images',
                    'api',
                    '--unknown',
                ],
            },
            {
                label: 'invalid --repository-name',
                args: [
                    '--repository-name',
                    'Invalid_Repo',
                    '--region',
                    'eu-north-1',
                    '--sha',
                    SAMPLE_SHA,
                    '--images',
                    'api',
                ],
            },
            {
                label: 'invalid --region',
                args: [
                    '--repository-name',
                    'demo-release',
                    '--region',
                    'not-a-region',
                    '--sha',
                    SAMPLE_SHA,
                    '--images',
                    'api',
                ],
            },
            {
                label: 'short --sha',
                args: [
                    '--repository-name',
                    'demo-release',
                    '--region',
                    'eu-north-1',
                    '--sha',
                    'abcdef',
                    '--images',
                    'api',
                ],
            },
            {
                label: 'uppercase --sha',
                args: [
                    '--repository-name',
                    'demo-release',
                    '--region',
                    'eu-north-1',
                    '--sha',
                    SAMPLE_SHA.toUpperCase(),
                    '--images',
                    'api',
                ],
            },
            {
                label: 'unsupported image type',
                args: [
                    '--repository-name',
                    'demo-release',
                    '--region',
                    'eu-north-1',
                    '--sha',
                    SAMPLE_SHA,
                    '--images',
                    'api,worker',
                ],
            },
            {
                label: 'duplicate image type',
                args: [
                    '--repository-name',
                    'demo-release',
                    '--region',
                    'eu-north-1',
                    '--sha',
                    SAMPLE_SHA,
                    '--images',
                    'api,api',
                ],
            },
            {
                label: 'empty image entry',
                args: [
                    '--repository-name',
                    'demo-release',
                    '--region',
                    'eu-north-1',
                    '--sha',
                    SAMPLE_SHA,
                    '--images',
                    'api,,migration',
                ],
            },
            {
                label: 'trailing comma in --images',
                args: [
                    '--repository-name',
                    'demo-release',
                    '--region',
                    'eu-north-1',
                    '--sha',
                    SAMPLE_SHA,
                    '--images',
                    'api,',
                ],
            },
        ])('exits 1 without calling aws or docker on $label', ({ args }) => {
            const result = runScript(args);

            expect(result.status).toBe(1);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain('Error:');
            expect(result.calls).toHaveLength(0);
        });
    });

    describe('ECR reuse and build/push workflows', () => {
        it('reuses existing ECR digests without invoking docker or ECR login', () => {
            const result = runScript(
                [
                    '--repository-name',
                    'nestjs-skeleton-production-release',
                    '--region',
                    'eu-north-1',
                    '--sha',
                    SAMPLE_SHA,
                    '--images',
                    'api,fluent-bit',
                ],
                {
                    initialDigests: {
                        [`api-${SAMPLE_SHA}`]: DIGESTS.api,
                        [`fluent-bit-${SAMPLE_SHA}`]: DIGESTS['fluent-bit'],
                    },
                },
            );

            expect(result.status).toBe(0);
            expect(result.stderr).toContain(`[REUSED] api -> ${SAMPLE_REPO_URL}@${DIGESTS.api}`);
            expect(result.stderr).toContain(`[REUSED] fluent-bit -> ${SAMPLE_REPO_URL}@${DIGESTS['fluent-bit']}`);
            expect(result.calls.filter((call) => call.command === 'docker')).toHaveLength(0);
            expect(result.calls.filter((call) => call.args[1] === 'get-login-password')).toHaveLength(0);

            const parsed = JSON.parse(result.stdout) as PublishJsonOutput;

            expect(parsed).toEqual({
                sha: SAMPLE_SHA,
                repository_url: SAMPLE_REPO_URL,
                images: {
                    api: {
                        tag: `api-${SAMPLE_SHA}`,
                        digest: DIGESTS.api,
                        image_ref: `${SAMPLE_REPO_URL}@${DIGESTS.api}`,
                        status: 'REUSED',
                    },
                    'fluent-bit': {
                        tag: `fluent-bit-${SAMPLE_SHA}`,
                        digest: DIGESTS['fluent-bit'],
                        image_ref: `${SAMPLE_REPO_URL}@${DIGESTS['fluent-bit']}`,
                        status: 'REUSED',
                    },
                },
            });
        });

        it('logs in once, builds and pushes only missing ARM64 images, writes --output-json, and never leaks the ECR token', () => {
            const result = runScript(
                [
                    '--repository-name',
                    'nestjs-skeleton-production-release',
                    '--region',
                    'eu-north-1',
                    '--sha',
                    SAMPLE_SHA,
                    '--images',
                    'api,migration,otel-collector,fluent-bit',
                ],
                {
                    initialDigests: {
                        [`api-${SAMPLE_SHA}`]: DIGESTS.api,
                    },
                    pushedDigests: {
                        [`migration-${SAMPLE_SHA}`]: DIGESTS.migration,
                        [`otel-collector-${SAMPLE_SHA}`]: DIGESTS['otel-collector'],
                        [`fluent-bit-${SAMPLE_SHA}`]: DIGESTS['fluent-bit'],
                    },
                    buildStdoutNoise: 'DOCKER_BUILDX_STDOUT_LINE',
                },
                'nested/out/images.json',
            );

            expect(result.status).toBe(0);
            expect(result.stderr).toContain('[REUSED] api');
            expect(result.stderr).toContain('[PUSHED] migration');
            expect(result.stderr).toContain('[PUSHED] otel-collector');
            expect(result.stderr).toContain('[PUSHED] fluent-bit');
            expect(result.stderr).toContain('DOCKER_BUILDX_STDOUT_LINE');
            expect(result.stdout).not.toContain('DOCKER_BUILDX_STDOUT_LINE');
            expect(result.stdout).not.toContain(ECR_TOKEN_SENTINEL);
            expect(result.stderr).not.toContain(ECR_TOKEN_SENTINEL);
            expect(result.outputJsonContent).toBe(result.stdout);
            expect(result.outputJsonContent).not.toContain(ECR_TOKEN_SENTINEL);

            const loginPasswordCalls = result.calls.filter(
                    (call) => call.command === 'aws' && call.args[1] === 'get-login-password',
                ),
                dockerLoginCalls = result.calls.filter((call) => call.command === 'docker' && call.args[0] === 'login'),
                dockerBuildCalls = result.calls.filter(
                    (call) => call.command === 'docker' && call.args[0] === 'buildx' && call.args[1] === 'build',
                );

            expect(loginPasswordCalls).toHaveLength(1);
            expect(dockerLoginCalls).toHaveLength(1);
            expect(dockerLoginCalls[0]?.args).toEqual([
                'login',
                '--username',
                'AWS',
                '--password-stdin',
                '123456789012.dkr.ecr.eu-north-1.amazonaws.com',
            ]);
            expect(dockerLoginCalls[0]?.stdin).toBe(`${ECR_TOKEN_SENTINEL}\n`);
            expect(dockerBuildCalls).toHaveLength(3);
            expect(dockerBuildCalls[0]?.args).toEqual([
                'buildx',
                'build',
                '--platform',
                'linux/arm64',
                '--provenance=false',
                '--sbom=false',
                '--push',
                '-f',
                join(REPO_ROOT, 'Dockerfile'),
                '-t',
                `${SAMPLE_REPO_URL}:migration-${SAMPLE_SHA}`,
                '--target',
                'migration',
                REPO_ROOT,
            ]);
            expect(dockerBuildCalls[1]?.args).toEqual([
                'buildx',
                'build',
                '--platform',
                'linux/arm64',
                '--provenance=false',
                '--sbom=false',
                '--push',
                '-f',
                join(REPO_ROOT, 'docker', 'otel-collector', 'Dockerfile'),
                '-t',
                `${SAMPLE_REPO_URL}:otel-collector-${SAMPLE_SHA}`,
                join(REPO_ROOT, 'docker', 'otel-collector'),
            ]);
            expect(dockerBuildCalls[2]?.args).toEqual([
                'buildx',
                'build',
                '--platform',
                'linux/arm64',
                '--provenance=false',
                '--sbom=false',
                '--push',
                '-f',
                join(REPO_ROOT, 'docker', 'fluent-bit', 'Dockerfile'),
                '-t',
                `${SAMPLE_REPO_URL}:fluent-bit-${SAMPLE_SHA}`,
                join(REPO_ROOT, 'docker', 'fluent-bit'),
            ]);

            const parsed = JSON.parse(result.stdout) as PublishJsonOutput;

            expect(parsed.images['api']?.status).toBe('REUSED');
            expect(parsed.images['migration']?.status).toBe('PUSHED');
            expect(parsed.images['otel-collector']?.status).toBe('PUSHED');
            expect(parsed.images['fluent-bit']?.status).toBe('PUSHED');
        });
    });

    describe('failure handling', () => {
        const baseArgs = [
            '--repository-name',
            'nestjs-skeleton-production-release',
            '--region',
            'eu-north-1',
            '--sha',
            SAMPLE_SHA,
            '--images',
            'migration',
        ];

        it('fails fast when ECR repository lookup returns None', () => {
            const result = runScript(baseArgs, { repositoryUrl: 'None' });

            expect(result.status).toBe(1);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain('ECR repository not found');
        });

        it('withholds the release manifest when a later image lookup fails and suppresses provider diagnostics', () => {
            const apiTag = `api-${SAMPLE_SHA}`,
                migrationTag = `migration-${SAMPLE_SHA}`,
                providerDetail = 'Synthetic provider-only diagnostic',
                result = runScript(
                    [...baseArgs.slice(0, -1), 'api,migration,fluent-bit'],
                    {
                        initialDigests: { [apiTag]: DIGESTS.api },
                        failDescribeTag: migrationTag,
                        describeFailureDetail: providerDetail,
                    },
                    'release/images.json',
                );

            expect(result.status).toBe(1);
            expect(result.stdout).toBe('');
            expect(result.outputJsonContent).toBeUndefined();
            expect(result.stderr).toContain(`failed to inspect ECR image ${migrationTag}`);
            expect(result.stderr).not.toContain('AccessDeniedException');
            expect(result.stderr).not.toContain(providerDetail);
            expect(result.calls.map(({ command, args }) => [command, args[1]])).toStrictEqual([
                ['aws', 'describe-repositories'],
                ['aws', 'describe-images'],
                ['aws', 'describe-images'],
            ]);
        });

        it('fails fast when describe-images returns a malformed digest', () => {
            const result = runScript(baseArgs, {
                initialDigests: {
                    [`migration-${SAMPLE_SHA}`]: 'None',
                },
            });

            expect(result.status).toBe(1);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain('unexpected imageDigest');
        });

        it('fails fast when docker buildx is unavailable', () => {
            const result = runScript(baseArgs, { failBuildxVersion: true });

            expect(result.status).toBe(1);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain('docker buildx is required');
            expect(result.calls.filter((call) => call.args[1] === 'get-login-password')).toHaveLength(0);
        });

        it('fails fast when docker login fails without leaking the ECR token', () => {
            const result = runScript(baseArgs, { failDockerLogin: true });

            expect(result.status).toBe(1);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain('failed to authenticate Docker to ECR registry');
            expect(result.stderr).not.toContain(ECR_TOKEN_SENTINEL);
            expect(result.stdout).not.toContain(ECR_TOKEN_SENTINEL);
        });

        it('fails fast when post-push digest verification does not find the pushed tag in ECR', () => {
            const result = runScript(baseArgs, { pushedDigests: {} });

            expect(result.status).toBe(1);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain('failed to verify pushed image digest in ECR');
        });
    });
});
