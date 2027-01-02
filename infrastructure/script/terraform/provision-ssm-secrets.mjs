#!/usr/bin/env node
/**
 * @file provision-ssm-secrets.mjs
 * @description Idempotently provisions AWS SSM Parameter Store SecureString secrets without overwriting existing values or printing secrets.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { parseArgs } from 'node:util';

/**
 * Shared SSM parameter relative path suffixes loaded from `infrastructure/ssm-parameters.json`.
 */
const SSM_PARAMETERS = JSON.parse(readFileSync(new URL('../../ssm-parameters.json', import.meta.url), 'utf8'));

/**
 * Shared PostgreSQL role names loaded from `infrastructure/config.json`.
 */
const { roles: DB_ROLES } = JSON.parse(readFileSync(new URL('../../config.json', import.meta.url), 'utf8'));

/**
 * Secret specifications provisioned per CLI mode.
 * Each entry maps an `infrastructure/ssm-parameters.json` suffix to its secret value generator.
 */
const PROVISIONING_MODES = Object.freeze({
    'pre-rds': Object.freeze([
        { suffix: SSM_PARAMETERS.db_master_password, generate: generateRdsMasterPassword },
        { suffix: SSM_PARAMETERS.app_hashing_key, generate: generateHexSecret },
        { suffix: SSM_PARAMETERS.app_jwt_access_secret, generate: generateHexSecret },
        { suffix: SSM_PARAMETERS.app_jwt_refresh_secret, generate: generateHexSecret },
        { suffix: SSM_PARAMETERS.app_jwt_invite_secret, generate: generateHexSecret },
        { suffix: SSM_PARAMETERS.app_jwt_activation_secret, generate: generateHexSecret },
        { suffix: SSM_PARAMETERS.app_jwt_upload_secret, generate: generateHexSecret },
        { suffix: SSM_PARAMETERS.app_jwt_email_confirm_secret, generate: generateHexSecret },
    ]),
    'post-rds': Object.freeze([
        {
            suffix: SSM_PARAMETERS.db_migration_url,
            generate: createDbUrlGenerator(DB_ROLES.migration, 'writerEndpoint'),
        },
        { suffix: SSM_PARAMETERS.db_runtime_url, generate: createDbUrlGenerator(DB_ROLES.runtime, 'writerEndpoint') },
        { suffix: SSM_PARAMETERS.db_replica_url, generate: createDbUrlGenerator(DB_ROLES.replica, 'readerEndpoint') },
    ]),
});

/**
 * RDS-safe alphabet excluding characters rejected by RDS master password validation (`/`, `@`, `"`, `'`, `\`, space).
 */
const RDS_MASTER_PASSWORD_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#$%^&*()-_=+';

/**
 * RFC 3986 unreserved characters safe to embed directly in PostgreSQL connection URIs without percent-encoding.
 */
const URI_SAFE_PASSWORD_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._~-';

/**
 * Character length for generated database passwords.
 */
const PASSWORD_LENGTH = 32;

/**
 * Byte length for generated hex-encoded application secrets (produces 64 lowercase hex characters).
 */
const HEX_SECRET_BYTES = 32;

/**
 * CLI usage text printed on `--help` or argument validation failure.
 */
const USAGE_TEXT = `Usage:
  provision-ssm-secrets.mjs --mode pre-rds \\
    --project <project> \\
    --environment <env> \\
    --region <region>

  provision-ssm-secrets.mjs --mode post-rds \\
    --project <project> \\
    --environment <env> \\
    --region <region> \\
    --writer-endpoint <host> \\
    --reader-endpoint <host> \\
    --db-name <name> \\
    [--port <port>]
`;

/**
 * Raised when CLI usage, argument validation, or AWS SSM execution fails.
 */
class ProvisionSecretsError extends Error {
    /**
     * Creates a secret-provisioning error without embedding secret values.
     *
     * @param message Safe diagnostic message.
     * @param showUsage Whether CLI usage text should accompany the error.
     */
    constructor(message, showUsage = false) {
        super(message);
        this.name = 'ProvisionSecretsError';
        this.showUsage = showUsage;
    }
}

/**
 * Runs the SSM secret provisioning CLI and returns the process exit code.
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
            error instanceof ProvisionSecretsError
                ? error.message
                : `Unexpected error (code: ${error?.code || 'UNKNOWN'})`,
        );

        if (error instanceof ProvisionSecretsError && error.showUsage) {
            console.error(USAGE_TEXT.trimEnd());
        }

        return 1;
    }

    if (options.help) {
        console.error(USAGE_TEXT.trimEnd());

        return 0;
    }

    const prefix = `/${options.project}/${options.environment}`;

    try {
        for (const { suffix, generate } of PROVISIONING_MODES[options.mode]) {
            ensureSsmSecureString({
                path: `${prefix}/${suffix}`,
                region: options.region,
                project: options.project,
                environment: options.environment,
                generateValue: () => generate(options),
            });
        }
    } catch (error) {
        console.error(
            error instanceof ProvisionSecretsError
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
 * @throws {ProvisionSecretsError} When arguments are unknown, missing, or invalid.
 */
function parseCliOptions(args) {
    let values;

    try {
        ({ values } = parseArgs({
            args,
            strict: true,
            allowPositionals: false,
            options: {
                mode: { type: 'string' },
                project: { type: 'string' },
                environment: { type: 'string' },
                region: { type: 'string' },
                'writer-endpoint': { type: 'string' },
                'reader-endpoint': { type: 'string' },
                'db-name': { type: 'string' },
                port: { type: 'string' },
                help: { type: 'boolean', short: 'h' },
            },
        }));
    } catch (error) {
        throw new ProvisionSecretsError(error instanceof Error ? error.message : String(error), true);
    }

    if (values.help) {
        return { help: true };
    }

    if (!values.mode || !values.project || !values.environment || !values.region) {
        throw new ProvisionSecretsError('--mode, --project, --environment, and --region are required.', true);
    }

    if (!Object.hasOwn(PROVISIONING_MODES, values.mode)) {
        const supportedModes = Object.keys(PROVISIONING_MODES)
            .map((name) => `"${name}"`)
            .join(' or ');

        throw new ProvisionSecretsError(`--mode must be ${supportedModes}.`, true);
    }

    if (values.mode === 'post-rds') {
        if (!values['writer-endpoint'] || !values['reader-endpoint'] || !values['db-name']) {
            throw new ProvisionSecretsError(
                '--writer-endpoint, --reader-endpoint, and --db-name are required for --mode post-rds.',
                true,
            );
        }

        const port = values.port ?? '5432',
            portNumber = Number(port);

        if (!/^[0-9]+$/.test(port) || portNumber < 1 || portNumber > 65535) {
            throw new ProvisionSecretsError('--port must be a valid TCP port (1-65535).');
        }

        return {
            mode: values.mode,
            project: values.project,
            environment: values.environment,
            region: values.region,
            writerEndpoint: values['writer-endpoint'],
            readerEndpoint: values['reader-endpoint'],
            dbName: values['db-name'],
            port,
        };
    }

    return {
        mode: values.mode,
        project: values.project,
        environment: values.environment,
        region: values.region,
    };
}

/**
 * Ensures an SSM `SecureString` parameter exists without overwriting an existing value or printing its secret.
 *
 * @param params.path Full SSM parameter path.
 * @param params.region Target AWS region.
 * @param params.project Project tag value.
 * @param params.environment Environment tag value.
 * @param params.generateValue Callback producing the secret value only when creation is needed.
 * @throws {ProvisionSecretsError} When inspecting or creating the SSM parameter fails.
 */
function ensureSsmSecureString({ path, region, project, environment, generateValue }) {
    const inspectResult = runAwsCli(['ssm', 'get-parameter', '--name', path, '--region', region]);
    if (inspectResult.status === 0) {
        console.log(`[SKIP] ${path} (already exists)`);

        return;
    }

    if (!inspectResult.stderr.includes('ParameterNotFound')) {
        throw new ProvisionSecretsError(`Failed to inspect SSM parameter ${path}`);
    }

    const putResult = runAwsCli([
        'ssm',
        'put-parameter',
        '--name',
        path,
        '--region',
        region,
        '--type',
        'SecureString',
        '--tier',
        'Standard',
        '--no-overwrite',
        '--tags',
        `Key=Project,Value=${project}`,
        `Key=Environment,Value=${environment}`,
        '--value',
        generateValue(),
    ]);

    if (putResult.status !== 0) {
        throw new ProvisionSecretsError(`Failed to create SSM parameter ${path}`);
    }

    console.log(`[CREATED] ${path}`);
}

/**
 * Executes an AWS CLI command synchronously and returns its exit status and output streams.
 *
 * @param args Arguments passed to the `aws` binary.
 * @returns Exit status and captured stdout/stderr text.
 * @throws {ProvisionSecretsError} When the `aws` binary cannot be executed.
 */
function runAwsCli(args) {
    const result = spawnSync('aws', args, { encoding: 'utf8' });

    if (result.error) {
        if (result.error.code === 'ENOENT') {
            throw new ProvisionSecretsError('Required command not found: aws');
        }

        throw new ProvisionSecretsError(`Failed to execute aws CLI (code: ${result.error.code || 'UNKNOWN'})`);
    }

    return {
        status: result.status ?? 1,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
    };
}

/**
 * Generates an RDS-compatible master password.
 *
 * @returns Generated master password string.
 */
function generateRdsMasterPassword() {
    return generateFromAlphabet(RDS_MASTER_PASSWORD_ALPHABET, PASSWORD_LENGTH);
}

/**
 * Generates a 32-byte lowercase hexadecimal application secret.
 *
 * @returns Generated 64-character hex secret string.
 */
function generateHexSecret() {
    return randomBytes(HEX_SECRET_BYTES).toString('hex');
}

/**
 * Creates a generator that builds a PostgreSQL connection URI for the given role and endpoint option key.
 *
 * @param dbRole PostgreSQL role name embedded in the URI.
 * @param endpointKey CLI option key supplying the target host (`writerEndpoint` or `readerEndpoint`).
 * @returns Generator function accepting validated CLI options and returning a connection URI.
 */
function createDbUrlGenerator(dbRole, endpointKey) {
    return (options) => {
        const rolePassword = generateFromAlphabet(URI_SAFE_PASSWORD_ALPHABET, PASSWORD_LENGTH);

        return `postgres://${dbRole}:${rolePassword}@${options[endpointKey]}:${options.port}/${options.dbName}`;
    };
}

/**
 * Generates a cryptographically random string of the requested length from the given alphabet.
 *
 * @param alphabet Allowed characters to sample uniformly from.
 * @param length Number of characters to generate.
 * @returns Generated secret string.
 */
function generateFromAlphabet(alphabet, length) {
    let result = '';

    for (let index = 0; index < length; index += 1) {
        result += alphabet[randomInt(0, alphabet.length)];
    }

    return result;
}

process.exitCode = main(process.argv.slice(2));
