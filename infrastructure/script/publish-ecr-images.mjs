#!/usr/bin/env node
/**
 * @file publish-ecr-images.mjs
 * @description Idempotently publishes ARM64 release images to AWS ECR for a Git SHA, reusing existing immutable digests and outputting machine-readable JSON.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

/**
 * Repository root resolved relative to this script (`infrastructure/script/publish-ecr-images.mjs`).
 */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Supported release image build specifications keyed by image type.
 */
const IMAGE_SPECS = {
    api: {
        context: REPO_ROOT,
        dockerfile: join(REPO_ROOT, 'Dockerfile'),
        target: 'production',
    },
    migration: {
        context: REPO_ROOT,
        dockerfile: join(REPO_ROOT, 'Dockerfile'),
        target: 'migration',
    },
    'otel-collector': {
        context: join(REPO_ROOT, 'docker', 'otel-collector'),
        dockerfile: join(REPO_ROOT, 'docker', 'otel-collector', 'Dockerfile'),
        target: null,
    },
    'fluent-bit': {
        context: join(REPO_ROOT, 'docker', 'fluent-bit'),
        dockerfile: join(REPO_ROOT, 'docker', 'fluent-bit', 'Dockerfile'),
        target: null,
    },
};

/**
 * Validation patterns for CLI arguments and ECR image digests.
 */
const REPOSITORY_NAME_REGEX = /^[a-z0-9]+([._/-][a-z0-9]+)*$/,
    REGION_REGEX = /^[a-z]{2}-[a-z-]+-[0-9]+$/,
    GIT_SHA_REGEX = /^[0-9a-f]{40}$/,
    IMAGE_DIGEST_REGEX = /^sha256:[0-9a-f]{64}$/;

/**
 * CLI usage text printed on `--help` or argument validation failure.
 */
const USAGE_TEXT = `Usage:
  publish-ecr-images.mjs \\
    --repository-name <name> \\
    --region <region> \\
    --sha <40-char-lowercase-hex-sha> \\
    --images <comma-separated-types> \\
    [--output-json <path>]

Image types:
  api, migration, otel-collector, fluent-bit

Behavior:
  - Checks AWS ECR for <type>-<sha> first and reuses its immutable digest ([REUSED]).
  - Builds and pushes only missing images for linux/arm64 without provenance/SBOM ([PUSHED]).
  - Writes status logs to stderr and machine-readable JSON to stdout (and --output-json if set).
`;

/**
 * Raised when CLI usage, argument validation, ECR queries, or Docker Buildx commands fail.
 */
class PublishImagesError extends Error {
    /**
     * Creates an image-publishing error without embedding credentials or registry tokens.
     *
     * @param message Safe diagnostic message.
     * @param showUsage Whether CLI usage text should accompany the error.
     */
    constructor(message, showUsage = false) {
        super(message);
        this.name = 'PublishImagesError';
        this.showUsage = showUsage;
    }
}

/**
 * Executes an external CLI command synchronously and returns its exit status and output streams.
 *
 * @param command Binary name to execute.
 * @param args Argument vector passed to the command.
 * @param options Optional execution configuration (stdin payload or inherited stderr streaming).
 * @returns Exit status and captured stdout/stderr text.
 * @throws {PublishImagesError} When the binary is missing or cannot be spawned.
 */
function runCommand(command, args, options = {}) {
    const spawnOptions = {
            encoding: 'utf8',
            ...(options.input && { input: options.input }),
            ...(options.streamToStderr && { stdio: ['ignore', 2, 2] }),
        },
        result = spawnSync(command, args, spawnOptions);

    if (result.error) {
        if (result.error.code === 'ENOENT') {
            throw new PublishImagesError(`required command not found: ${command}`);
        }

        throw new PublishImagesError(`failed to execute ${command}: ${result.error.message}`);
    }

    return {
        status: result.status ?? 1,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
    };
}

/**
 * Resolves the ECR repository URI for the given repository name and region.
 *
 * @param repositoryName ECR repository name.
 * @param region AWS region identifier.
 * @returns Fully qualified ECR repository URI.
 * @throws {PublishImagesError} When the repository cannot be resolved.
 */
function resolveRepositoryUrl(repositoryName, region) {
    const result = runCommand('aws', [
        'ecr',
        'describe-repositories',
        '--repository-names',
        repositoryName,
        '--region',
        region,
        '--query',
        'repositories[0].repositoryUri',
        '--output',
        'text',
    ]);

    if (result.status !== 0) {
        throw new PublishImagesError(`failed to resolve ECR repository ${repositoryName} in region ${region}`);
    }

    const repositoryUrl = result.stdout.trim();

    if (repositoryUrl.length === 0 || repositoryUrl === 'None') {
        throw new PublishImagesError(`ECR repository not found: ${repositoryName} (region: ${region})`);
    }

    return repositoryUrl;
}

/**
 * Queries AWS ECR for the immutable digest of a specific image tag.
 *
 * @param repositoryName ECR repository name.
 * @param region AWS region identifier.
 * @param tag Image tag (`<type>-<sha>`).
 * @returns Matching `sha256:...` digest, or `null` when the tag does not exist.
 * @throws {PublishImagesError} When ECR returns an unexpected digest or non-`ImageNotFoundException` error.
 */
function describeImageDigest(repositoryName, region, tag) {
    const result = runCommand('aws', [
        'ecr',
        'describe-images',
        '--repository-name',
        repositoryName,
        '--region',
        region,
        '--image-ids',
        `imageTag=${tag}`,
        '--query',
        'imageDetails[0].imageDigest',
        '--output',
        'text',
    ]);

    if (result.status === 0) {
        const digest = result.stdout.trim();

        if (!IMAGE_DIGEST_REGEX.test(digest)) {
            throw new PublishImagesError(`unexpected imageDigest returned for ${tag}: ${digest}`);
        }

        return digest;
    }

    const errorMessage = result.stderr.trim();

    if (errorMessage.includes('ImageNotFoundException')) {
        return null;
    }

    throw new PublishImagesError(`failed to inspect ECR image ${tag}: ${errorMessage}`);
}

/**
 * Verifies Docker Buildx availability and authenticates Docker to the target ECR registry once.
 *
 * @param region AWS region identifier.
 * @param registryHost ECR registry host extracted from the repository URI.
 * @throws {PublishImagesError} When Docker Buildx is unavailable or ECR authentication fails.
 */
function loginToEcr(region, registryHost) {
    const buildxCheck = runCommand('docker', ['buildx', 'version']);

    if (buildxCheck.status !== 0) {
        throw new PublishImagesError('docker buildx is required to build linux/arm64 images.');
    }

    const passwordResult = runCommand('aws', ['ecr', 'get-login-password', '--region', region]);

    if (passwordResult.status !== 0) {
        throw new PublishImagesError(`failed to retrieve ECR login password for region ${region}`);
    }

    const loginPassword = passwordResult.stdout.trim();

    if (loginPassword.length === 0) {
        throw new PublishImagesError(`empty ECR login password returned for region ${region}`);
    }

    const loginResult = runCommand('docker', ['login', '--username', 'AWS', '--password-stdin', registryHost], {
        input: `${loginPassword}\n`,
    });

    if (loginResult.status !== 0) {
        throw new PublishImagesError(`failed to authenticate Docker to ECR registry ${registryHost}`);
    }
}

/**
 * Builds and pushes a single ARM64 image without provenance/SBOM attestations.
 *
 * @param imageType Validated image type key.
 * @param repositoryUrl Target ECR repository URI.
 * @param tag Target image tag (`<type>-<sha>`).
 * @throws {PublishImagesError} When Dockerfile/context is missing or Docker Buildx fails.
 */
function buildAndPushImage(imageType, repositoryUrl, tag) {
    const spec = IMAGE_SPECS[imageType];

    try {
        if (!statSync(spec.dockerfile).isFile()) {
            throw new PublishImagesError(`Dockerfile not found for ${imageType}: ${spec.dockerfile}`);
        }
    } catch (error) {
        if (error instanceof PublishImagesError) {
            throw error;
        }

        throw new PublishImagesError(`Dockerfile not found for ${imageType}: ${spec.dockerfile}`);
    }

    try {
        if (!statSync(spec.context).isDirectory()) {
            throw new PublishImagesError(`build context directory not found for ${imageType}: ${spec.context}`);
        }
    } catch (error) {
        if (error instanceof PublishImagesError) {
            throw error;
        }

        throw new PublishImagesError(`build context directory not found for ${imageType}: ${spec.context}`);
    }

    const buildArgs = [
        'buildx',
        'build',
        '--platform',
        'linux/arm64',
        '--provenance=false',
        '--sbom=false',
        '--push',
        '-f',
        spec.dockerfile,
        '-t',
        `${repositoryUrl}:${tag}`,
    ];

    if (spec.target !== null) {
        buildArgs.push('--target', spec.target);
    }

    buildArgs.push(spec.context);

    process.stderr.write(`[BUILDING] ${imageType} (${repositoryUrl}:${tag})\n`);

    const buildResult = runCommand('docker', buildArgs, { streamToStderr: true });
    if (buildResult.status !== 0) {
        throw new PublishImagesError(`failed to build and push ${imageType} (${repositoryUrl}:${tag})`);
    }
}

/**
 * Parses and validates CLI arguments.
 *
 * @param args CLI arguments excluding node binary and script path.
 * @returns Validated configuration or a help marker.
 * @throws {PublishImagesError} When arguments are unknown, missing, or invalid.
 */
function parseCliOptions(args) {
    let parsed;

    try {
        parsed = parseArgs({
            args,
            strict: true,
            allowPositionals: false,
            options: {
                'repository-name': { type: 'string' },
                region: { type: 'string' },
                sha: { type: 'string' },
                images: { type: 'string' },
                'output-json': { type: 'string' },
                help: { type: 'boolean', short: 'h' },
            },
        });
    } catch (error) {
        throw new PublishImagesError(error instanceof Error ? error.message : String(error), true);
    }

    const { values } = parsed;
    if (values.help) {
        return { help: true };
    }

    const repositoryName = values['repository-name'] ?? '',
        region = values.region ?? '',
        sha = values.sha ?? '',
        imagesRaw = values.images ?? '',
        outputJson = values['output-json'];

    if (repositoryName.length === 0 || region.length === 0 || sha.length === 0 || imagesRaw.length === 0) {
        throw new PublishImagesError('--repository-name, --region, --sha, and --images are required.', true);
    }

    if (outputJson !== undefined && outputJson.length === 0) {
        throw new PublishImagesError('missing value for --output-json', true);
    }

    if (!REPOSITORY_NAME_REGEX.test(repositoryName)) {
        throw new PublishImagesError(`invalid --repository-name: ${repositoryName}`);
    }

    if (!REGION_REGEX.test(region)) {
        throw new PublishImagesError(`invalid --region: ${region}`);
    }

    if (!GIT_SHA_REGEX.test(sha)) {
        throw new PublishImagesError('--sha must be a 40-character lowercase hexadecimal Git commit SHA.');
    }

    if (imagesRaw.startsWith(',') || imagesRaw.endsWith(',') || imagesRaw.includes(',,')) {
        throw new PublishImagesError(`--images contains an empty entry: ${imagesRaw}`);
    }

    const requestedImages = imagesRaw.split(','),
        seenImages = new Set();

    for (const imageType of requestedImages) {
        if (!Object.hasOwn(IMAGE_SPECS, imageType)) {
            throw new PublishImagesError(
                `unsupported image type: ${imageType} (allowed: api, migration, otel-collector, fluent-bit)`,
            );
        }

        if (seenImages.has(imageType)) {
            throw new PublishImagesError(`duplicate image type in --images: ${imageType}`);
        }

        seenImages.add(imageType);
    }

    return {
        help: false,
        repositoryName,
        region,
        sha,
        requestedImages,
        outputJson: outputJson ?? null,
    };
}

/**
 * Runs the ECR image publishing CLI and returns the process exit code.
 *
 * @param args CLI arguments excluding node binary and script path.
 * @returns Exit code (`0` success, `1` error).
 */
function main(args) {
    process.umask(0o077);

    let options;

    try {
        options = parseCliOptions(args);
    } catch (error) {
        const message = error instanceof PublishImagesError ? error.message : String(error);

        process.stderr.write(`Error: ${message}\n`);

        if (error instanceof PublishImagesError && error.showUsage) {
            process.stderr.write(USAGE_TEXT);
        }

        return 1;
    }

    if (options.help) {
        process.stderr.write(USAGE_TEXT);

        return 0;
    }

    try {
        const repositoryUrl = resolveRepositoryUrl(options.repositoryName, options.region),
            registryHost = repositoryUrl.split('/')[0],
            imagesResult = {};

        let ecrLoggedIn = false;

        for (const imageType of options.requestedImages) {
            const tag = `${imageType}-${options.sha}`;
            let digest = describeImageDigest(options.repositoryName, options.region, tag),
                status;

            if (digest !== null) {
                status = 'REUSED';
                process.stderr.write(`[REUSED] ${imageType} -> ${repositoryUrl}@${digest} (tag: ${tag})\n`);
            } else {
                if (!ecrLoggedIn) {
                    loginToEcr(options.region, registryHost);
                    ecrLoggedIn = true;
                }

                buildAndPushImage(imageType, repositoryUrl, tag);
                digest = describeImageDigest(options.repositoryName, options.region, tag);

                if (digest === null) {
                    throw new PublishImagesError(`failed to verify pushed image digest in ECR for tag ${tag}`);
                }

                status = 'PUSHED';
                process.stderr.write(`[PUSHED] ${imageType} -> ${repositoryUrl}@${digest} (tag: ${tag})\n`);
            }

            imagesResult[imageType] = {
                tag,
                digest,
                image_ref: `${repositoryUrl}@${digest}`,
                status,
            };
        }

        const serialized = `${JSON.stringify(
            {
                sha: options.sha,
                repository_url: repositoryUrl,
                images: imagesResult,
            },
            null,
            2,
        )}\n`;

        if (options.outputJson !== null) {
            mkdirSync(dirname(options.outputJson), { recursive: true });
            writeFileSync(options.outputJson, serialized, 'utf8');
        }

        process.stdout.write(serialized);
    } catch (error) {
        const message = error instanceof PublishImagesError ? error.message : String(error);

        process.stderr.write(`Error: ${message}\n`);

        return 1;
    }

    return 0;
}

process.exitCode = main(process.argv.slice(2));
