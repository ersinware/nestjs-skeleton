/**
 * @file publish-ecr-images.spec.ts
 * @description Verifies CLI validation, ECR reuse/push idempotency, Buildx arguments, JSON output, and token non-leakage in publish-ecr-images.mjs.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

    const /**
         * Deterministic 40-character lowercase Git SHA fixture.
         */
        SAMPLE_SHA = '0123456789abcdef0123456789abcdef01234567',
        /**
         * Registry host that the Docker CLI must log in to.
         */
        registryHost = '123456789012.dkr.ecr.eu-north-1.amazonaws.com',
        /**
         * Repository name passed to AWS and included in the resolved ECR URL fixture.
         */
        repositoryName = 'nestjs-skeleton-production-release',
        /**
         * Synthetic ECR repository URI fixture (reserved AWS documentation account ID).
         */
        SAMPLE_REPO_URL = `${registryHost}/${repositoryName}`,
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
        } as const,
        /**
         * Commit-specific ECR tag for the API fixture.
         */
        apiTag = `api-${SAMPLE_SHA}`,
        /**
         * Commit-specific ECR tag for the migration fixture.
         */
        migrationTag = `migration-${SAMPLE_SHA}`,
        /**
         * Release argument prefix shared by image selection scenarios.
         */
        releaseArgs = [
            '--repository-name',
            repositoryName,
            '--region',
            'eu-north-1',
            '--sha',
            SAMPLE_SHA,
            '--images',
        ] as const;

    /**
     * Builds the Node.js stub script that emulates `aws ecr` subcommands backed by a shared state file.
     *
     * @returns Executable JavaScript source for the `aws` stub binary.
     */
    function buildAwsStubSource(): string {
        return `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs'),
    args = process.argv.slice(2),
    config = JSON.parse(readFileSync(process.env.CLI_STUB_CONFIG, 'utf8'));
appendFileSync(process.env.CLI_STUB_LOG, JSON.stringify({ command: 'aws', args }) + '\\n', 'utf8');

function getFlagValue(flag) {
    const index = args.indexOf(flag);
    return index >= 0 && index + 1 < args.length ? args[index + 1] : '';
}

if (args[0] === 'ecr' && args[1] === 'describe-repositories') {
    process.stdout.write((config.repositoryUrl ?? '') + '\\n');
    process.exit(0);
}

if (args[0] === 'ecr' && args[1] === 'describe-images') {
    const tag = getFlagValue('--image-ids').replace(/^imageTag=/, '');
    if (config.failDescribeTag && config.failDescribeTag === tag) {
        process.stderr.write('An error occurred (AccessDeniedException) when calling DescribeImages\\n');
        process.stderr.write(config.describeFailureDetail ?? '');
        process.exit(254);
    }
    const state = JSON.parse(readFileSync(process.env.CLI_STUB_STATE, 'utf8'));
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
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs'),
    args = process.argv.slice(2),
    config = JSON.parse(readFileSync(process.env.CLI_STUB_CONFIG, 'utf8'));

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
    const tagFlagIndex = args.indexOf('-t'),
        fullRef = tagFlagIndex >= 0 ? args[tagFlagIndex + 1] : '',
        colonIndex = fullRef.lastIndexOf(':'),
        tag = colonIndex >= 0 ? fullRef.slice(colonIndex + 1) : '',
        state = JSON.parse(readFileSync(process.env.CLI_STUB_STATE, 'utf8'));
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
            const binDir = join(tempDirectory, 'bin');

            mkdirSync(binDir);
            writeFileSync(join(binDir, 'aws'), buildAwsStubSource(), { mode: 0o700 });
            writeFileSync(join(binDir, 'docker'), buildDockerStubSource(), { mode: 0o700 });

            const configPath = join(tempDirectory, 'stub-config.json'),
                statePath = join(tempDirectory, 'stub-state.json'),
                logPath = join(tempDirectory, 'stub-log.jsonl');

            writeFileSync(
                configPath,
                JSON.stringify({
                    repositoryUrl: SAMPLE_REPO_URL,
                    loginPassword: ECR_TOKEN_SENTINEL,
                    ...stubConfig,
                } satisfies CliStubConfig),
            );
            writeFileSync(statePath, JSON.stringify({ digests: stubConfig.initialDigests ?? {} }));
            writeFileSync(logPath, '');

            const outputJsonPath =
                    outputJsonRelativePath !== undefined ? join(tempDirectory, outputJsonRelativePath) : undefined,
                result = spawnSync(
                    resolve(__dirname, 'publish-ecr-images.mjs'),
                    outputJsonPath !== undefined ? [...args, '--output-json', outputJsonPath] : args,
                    {
                        encoding: 'utf8',
                        env: {
                            PATH: `${binDir}:${dirname(process.execPath)}`,
                            CLI_STUB_CONFIG: configPath,
                            CLI_STUB_STATE: statePath,
                            CLI_STUB_LOG: logPath,
                        },
                    },
                );

            if (result.error) {
                throw result.error;
            }

            const rawLog = readFileSync(logPath, 'utf8').trim();

            return {
                status: result.status,
                stdout: result.stdout ?? '',
                stderr: result.stderr ?? '',
                calls: rawLog.length === 0 ? [] : rawLog.split('\n').map((line) => JSON.parse(line) as RecordedCliCall),
                ...(outputJsonPath !== undefined && existsSync(outputJsonPath)
                    ? { outputJsonContent: readFileSync(outputJsonPath, 'utf8') }
                    : {}),
            };
        } finally {
            rmSync(tempDirectory, { recursive: true, force: true });
        }
    }

    describe('CLI argument validation', () => {
        const /**
             * Valid repository and region arguments used by CLI validation scenarios.
             */
            repositoryArgs = ['--repository-name', 'demo-release', '--region', 'eu-north-1'] as const,
            /**
             * Valid repository and commit arguments with no selected images yet.
             */
            commitArgs = [...repositoryArgs, '--sha', SAMPLE_SHA] as const,
            /**
             * Valid API release arguments extended by individual validation scenarios.
             */
            apiArgs = [...commitArgs, '--images', 'api'] as const;

        it.each(['--help', '-h'])('prints usage and exits 0 for %s without calling aws or docker', (flag) => {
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
                args: commitArgs,
            },
            {
                label: 'empty --output-json',
                args: [...apiArgs, '--output-json', ''],
            },
            {
                label: 'unknown flag',
                args: [...apiArgs, '--unknown'],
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
                args: [...repositoryArgs, '--sha', 'abcdef', '--images', 'api'],
            },
            {
                label: 'uppercase --sha',
                args: [...repositoryArgs, '--sha', SAMPLE_SHA.toUpperCase(), '--images', 'api'],
            },
            {
                label: 'unsupported image type',
                args: [...commitArgs, '--images', 'api,worker'],
            },
            {
                label: 'duplicate image type',
                args: [...commitArgs, '--images', 'api,api'],
            },
            {
                label: 'empty image entry',
                args: [...commitArgs, '--images', 'api,,migration'],
            },
            {
                label: 'trailing comma in --images',
                args: [...commitArgs, '--images', 'api,'],
            },
        ])('exits 1 without calling aws or docker on $label', ({ args }) => {
            const result = runScript(args);

            expect(result.status).toBe(1);
            expect(result.stdout).toBe('');
            expect(result.stderr.trim().length).toBeGreaterThan(0);
            expect(result.calls).toHaveLength(0);
        });
    });

    describe('ECR reuse and build/push workflows', () => {
        /**
         * Commit-specific ECR tag for the Fluent Bit fixture.
         */
        const fluentBitTag = `fluent-bit-${SAMPLE_SHA}`;

        it('reuses existing ECR digests without invoking docker or ECR login', () => {
            const result = runScript([...releaseArgs, 'api,fluent-bit'], {
                initialDigests: {
                    [apiTag]: DIGESTS.api,
                    [fluentBitTag]: DIGESTS['fluent-bit'],
                },
            });

            expect(result.status).toBe(0);
            expect(result.stderr).toContain(
                `Image api (${apiTag}) already exists in ECR: ${SAMPLE_REPO_URL}@${DIGESTS.api}`,
            );
            expect(result.stderr).toContain(
                `Image fluent-bit (${fluentBitTag}) already exists in ECR: ${SAMPLE_REPO_URL}@${DIGESTS['fluent-bit']}`,
            );
            expect(result.calls.filter((call) => call.command === 'docker')).toHaveLength(0);
            expect(result.calls.filter((call) => call.args[1] === 'get-login-password')).toHaveLength(0);

            expect(JSON.parse(result.stdout)).toEqual({
                sha: SAMPLE_SHA,
                repository_url: SAMPLE_REPO_URL,
                images: {
                    api: {
                        tag: apiTag,
                        digest: DIGESTS.api,
                        image_ref: `${SAMPLE_REPO_URL}@${DIGESTS.api}`,
                        status: 'EXISTING',
                    },
                    'fluent-bit': {
                        tag: fluentBitTag,
                        digest: DIGESTS['fluent-bit'],
                        image_ref: `${SAMPLE_REPO_URL}@${DIGESTS['fluent-bit']}`,
                        status: 'EXISTING',
                    },
                },
            });
        });

        it('logs in once, builds and pushes only missing ARM64 images, writes --output-json, and never leaks the ECR token', () => {
            const buildOutput = 'DOCKER_BUILDX_STDOUT_LINE',
                otelTag = `otel-collector-${SAMPLE_SHA}`,
                result = runScript(
                    [...releaseArgs, 'api,migration,otel-collector,fluent-bit'],
                    {
                        initialDigests: {
                            [apiTag]: DIGESTS.api,
                        },
                        pushedDigests: {
                            [migrationTag]: DIGESTS.migration,
                            [otelTag]: DIGESTS['otel-collector'],
                            [fluentBitTag]: DIGESTS['fluent-bit'],
                        },
                        buildStdoutNoise: buildOutput,
                    },
                    'nested/out/images.json',
                );

            expect(result.status).toBe(0);
            expect(result.stderr).toContain(`Image api (${apiTag}) already exists in ECR:`);
            expect(result.stderr).toContain(`Pushed migration image (${migrationTag}):`);
            expect(result.stderr).toContain(`Pushed otel-collector image (${otelTag}):`);
            expect(result.stderr).toContain(`Pushed fluent-bit image (${fluentBitTag}):`);
            expect(result.stderr).toContain(buildOutput);
            expect(result.stdout).not.toContain(buildOutput);
            expect(result.stdout).not.toContain(ECR_TOKEN_SENTINEL);
            expect(result.stderr).not.toContain(ECR_TOKEN_SENTINEL);
            expect(result.outputJsonContent).toBe(result.stdout);
            expect(result.outputJsonContent).not.toContain(ECR_TOKEN_SENTINEL);

            expect(
                result.calls.filter((call) => call.command === 'aws' && call.args[1] === 'get-login-password'),
            ).toHaveLength(1);

            const dockerLoginCalls = result.calls.filter(
                (call) => call.command === 'docker' && call.args[0] === 'login',
            );

            expect(dockerLoginCalls).toHaveLength(1);
            expect(dockerLoginCalls[0]?.args).toEqual(['login', '--username', 'AWS', '--password-stdin', registryHost]);
            expect(dockerLoginCalls[0]?.stdin).toBe(`${ECR_TOKEN_SENTINEL}\n`);

            const dockerBuildCalls = result.calls.filter(
                (call) => call.command === 'docker' && call.args[0] === 'buildx' && call.args[1] === 'build',
            );

            expect(dockerBuildCalls).toHaveLength(3);

            const buildFlags = [
                    'buildx',
                    'build',
                    '--platform',
                    'linux/arm64',
                    '--provenance=false',
                    '--sbom=false',
                    '--push',
                    '-f',
                ] as const,
                repoRoot = resolve(__dirname, '../../..');

            expect(dockerBuildCalls[0]?.args).toEqual([
                ...buildFlags,
                join(repoRoot, 'Dockerfile'),
                '-t',
                `${SAMPLE_REPO_URL}:${migrationTag}`,
                '--target',
                'migration',
                repoRoot,
            ]);

            const otelContext = join(repoRoot, 'docker', 'otel-collector');

            expect(dockerBuildCalls[1]?.args).toEqual([
                ...buildFlags,
                join(otelContext, 'Dockerfile'),
                '-t',
                `${SAMPLE_REPO_URL}:${otelTag}`,
                otelContext,
            ]);

            const fluentBitContext = join(repoRoot, 'docker', 'fluent-bit');

            expect(dockerBuildCalls[2]?.args).toEqual([
                ...buildFlags,
                join(fluentBitContext, 'Dockerfile'),
                '-t',
                `${SAMPLE_REPO_URL}:${fluentBitTag}`,
                fluentBitContext,
            ]);

            expect(JSON.parse(result.stdout)).toMatchObject({
                images: {
                    api: { status: 'EXISTING' },
                    migration: { status: 'PUSHED' },
                    'otel-collector': { status: 'PUSHED' },
                    'fluent-bit': { status: 'PUSHED' },
                },
            });
        });
    });

    describe('failure handling', () => {
        /**
         * Migration image arguments shared by failure scenarios.
         */
        const baseArgs = [...releaseArgs, 'migration'] as const;

        it('fails fast when ECR repository lookup returns None', () => {
            const result = runScript(baseArgs, { repositoryUrl: 'None' });

            expect(result.status).toBe(1);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain('ECR repository not found');
        });

        it('withholds the release manifest when a later image lookup fails and suppresses provider diagnostics', () => {
            const providerDetail = 'Synthetic provider-only diagnostic',
                result = runScript(
                    [...releaseArgs, 'api,migration,fluent-bit'],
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

        it.each(['None', ''])('withholds the manifest when ECR returns no digest (%j)', (digest) => {
            const result = runScript(baseArgs, {
                initialDigests: {
                    [migrationTag]: digest,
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
