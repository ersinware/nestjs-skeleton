#!/usr/bin/env node
/**
 * @file publish-ecr-images.mjs
 * @description Idempotently publishes ARM64 release images to AWS ECR for a Git SHA, reusing existing immutable digests and outputting machine-readable JSON.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

/**
 * Directory containing this script (`infrastructure/script/deploy`).
 */
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

/**
 * Repository root resolved relative to this script (`infrastructure/script/deploy/publish-ecr-images.mjs`).
 */
const REPO_ROOT = resolve(SCRIPT_DIR, '../../..');

/**
 * Shared release image type names loaded from `infrastructure/config.json`.
 */
const { images: IMAGES } = JSON.parse(readFileSync(resolve(SCRIPT_DIR, '../../config.json'), 'utf8'));

/**
 * Supported release image build specifications keyed by image type.
 */
const IMAGE_SPECS = {
    [IMAGES.api]: {
        context: REPO_ROOT,
        dockerfile: join(REPO_ROOT, 'Dockerfile'),
        target: 'production',
    },
    [IMAGES.migration]: {
        context: REPO_ROOT,
        dockerfile: join(REPO_ROOT, 'Dockerfile'),
        target: 'migration',
    },
    [IMAGES.otel_collector]: {
        context: join(REPO_ROOT, 'docker', 'otel-collector'),
        dockerfile: join(REPO_ROOT, 'docker', 'otel-collector', 'Dockerfile'),
        target: null,
    },
    [IMAGES.fluent_bit]: {
        context: join(REPO_ROOT, 'docker', 'fluent-bit'),
        dockerfile: join(REPO_ROOT, 'docker', 'fluent-bit', 'Dockerfile'),
        target: null,
    },
};

/**
 * Validation patterns for CLI arguments.
 */
const REPOSITORY_NAME_REGEX = /^[a-z0-9]+([._/-][a-z0-9]+)*$/,
    REGION_REGEX = /^[a-z]{2}-[a-z-]+-[0-9]+$/,
    GIT_SHA_REGEX = /^[0-9a-f]{40}$/;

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
  - Checks AWS ECR for <type>-<sha> first and keeps its immutable digest if it already exists.
  - Builds and pushes only missing images for linux/arm64 without provenance or SBOM attestations.
  - Writes status logs to stderr and machine-readable JSON to stdout (and --output-json if set).`;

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
        console.error(
            error instanceof PublishImagesError
                ? error.message
                : `Unexpected error (code: ${error?.code || 'UNKNOWN'})`,
        );

        if (error instanceof PublishImagesError && error.showUsage) {
            console.error(USAGE_TEXT);
        }

        return 1;
    }

    if (options.help) {
        console.error(USAGE_TEXT);

        return 0;
    }

    try {
        const repositoryUrl = resolveRepositoryUrl(options.repositoryName, options.region),
            imagesResult = {};

        let loggedIn = false;

        for (const image of options.images) {
            const tag = `${image}-${options.sha}`;

            let digest = describeImageDigest(options.repositoryName, options.region, tag),
                status;

            if (digest === null) {
                if (!loggedIn) {
                    loginToEcr(options.region, repositoryUrl.split('/')[0]);
                    loggedIn = true;
                }

                buildAndPushImage(image, repositoryUrl, tag);
                digest = describeImageDigest(options.repositoryName, options.region, tag);

                if (digest === null) {
                    throw new PublishImagesError(`failed to verify pushed image digest in ECR for tag ${tag}`);
                }

                status = 'PUSHED';
                console.error(`Pushed ${image} image (${tag}): ${repositoryUrl}@${digest}`);
            } else {
                status = 'EXISTING';
                console.error(`Image ${image} (${tag}) already exists in ECR: ${repositoryUrl}@${digest}`);
            }

            imagesResult[image] = {
                tag,
                digest,
                image_ref: `${repositoryUrl}@${digest}`,
                status,
            };
        }

        const output = JSON.stringify(
            {
                sha: options.sha,
                repository_url: repositoryUrl,
                images: imagesResult,
            },
            null,
            2,
        );

        if (options.outputJson) {
            mkdirSync(dirname(options.outputJson), { recursive: true });
            writeFileSync(options.outputJson, `${output}\n`, 'utf8');
        }

        console.log(output);
    } catch (error) {
        console.error(
            error instanceof PublishImagesError
                ? error.message
                : `Unexpected error (code: ${error?.code || 'UNKNOWN'})`,
        );

        return 1;
    }

    return 0;
}

/**
 * Parses and validates CLI arguments.
 *
 * @param args CLI arguments excluding node binary and script path.
 * @returns Validated configuration or a help marker.
 * @throws {PublishImagesError} When arguments are unknown, missing, or invalid.
 */
function parseCliOptions(args) {
    let values;

    try {
        ({ values } = parseArgs({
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
        }));
    } catch (error) {
        throw new PublishImagesError(error instanceof Error ? error.message : String(error), true);
    }

    if (values.help) {
        return { help: true };
    }

    if (
        !values['repository-name'] ||
        !values.region ||
        !values.sha ||
        !values.images ||
        (values['output-json'] !== undefined && !values['output-json'])
    ) {
        throw new PublishImagesError(
            '--repository-name, --region, --sha, and --images are required; --output-json cannot be empty.',
            true,
        );
    }

    if (!REPOSITORY_NAME_REGEX.test(values['repository-name'])) {
        throw new PublishImagesError(`invalid --repository-name: ${values['repository-name']}`);
    }

    if (!REGION_REGEX.test(values.region)) {
        throw new PublishImagesError(`invalid --region: ${values.region}`);
    }

    if (!GIT_SHA_REGEX.test(values.sha)) {
        throw new PublishImagesError('--sha must be a 40-character lowercase hexadecimal Git commit SHA.');
    }

    const images = values.images.split(','),
        seenImages = new Set();

    for (const image of images) {
        if (!Object.hasOwn(IMAGE_SPECS, image)) {
            throw new PublishImagesError(
                `unsupported image type: ${image} (allowed: ${Object.keys(IMAGE_SPECS).join(', ')})`,
            );
        }

        if (seenImages.has(image)) {
            throw new PublishImagesError(`duplicate image type in --images: ${image}`);
        }

        seenImages.add(image);
    }

    if (values['output-json']) {
        return {
            repositoryName: values['repository-name'],
            region: values.region,
            sha: values.sha,
            images,
            outputJson: values['output-json'],
        };
    }

    return {
        repositoryName: values['repository-name'],
        region: values.region,
        sha: values.sha,
        images,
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

    if (result.status !== 0) {
        if (result.stderr.includes('ImageNotFoundException')) {
            return null;
        }

        throw new PublishImagesError(`failed to inspect ECR image ${tag}`);
    }

    const digest = result.stdout.trim();
    if (digest.length === 0 || digest === 'None') {
        throw new PublishImagesError(`unexpected imageDigest returned for ${tag}: ${digest}`);
    }

    return digest;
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
 * @param image Validated image type key.
 * @param repositoryUrl Target ECR repository URI.
 * @param tag Target image tag (`<type>-<sha>`).
 * @throws {PublishImagesError} When Dockerfile/context is missing or Docker Buildx fails.
 */
function buildAndPushImage(image, repositoryUrl, tag) {
    const spec = IMAGE_SPECS[image];

    try {
        if (!statSync(spec.dockerfile).isFile()) {
            throw new PublishImagesError(`Dockerfile not found for ${image}: ${spec.dockerfile}`);
        }
    } catch (error) {
        if (error instanceof PublishImagesError) {
            throw error;
        }

        throw new PublishImagesError(`Dockerfile not found for ${image}: ${spec.dockerfile}`);
    }

    try {
        if (!statSync(spec.context).isDirectory()) {
            throw new PublishImagesError(`build context directory not found for ${image}: ${spec.context}`);
        }
    } catch (error) {
        if (error instanceof PublishImagesError) {
            throw error;
        }

        throw new PublishImagesError(`build context directory not found for ${image}: ${spec.context}`);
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

    console.error(`Building and pushing ${image} image (${repositoryUrl}:${tag})`);

    const buildResult = runCommand('docker', buildArgs, { streamToStderr: true });
    if (buildResult.status !== 0) {
        throw new PublishImagesError(`failed to build and push ${image} (${repositoryUrl}:${tag})`);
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

        throw new PublishImagesError(`failed to execute ${command} (code: ${result.error.code || 'UNKNOWN'})`);
    }

    return {
        status: result.status ?? 1,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
    };
}

process.exitCode = main(process.argv.slice(2));
