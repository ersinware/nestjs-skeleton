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
 * Shared SSM parameter relative path suffixes loaded from `infrastructure/ssm-parameters.json`.
 */
const SSM_PARAMETERS = JSON.parse(readFileSync(new URL('../ssm-parameters.json', import.meta.url), 'utf8'));

/**
 * Application-level SSM parameter suffixes provisioned in `pre-rds` mode as 32-byte hex secrets.
 */
const APP_SECRET_NAMES = [
    SSM_PARAMETERS.app_hashing_key,
    SSM_PARAMETERS.app_jwt_access_secret,
    SSM_PARAMETERS.app_jwt_refresh_secret,
    SSM_PARAMETERS.app_jwt_invite_secret,
    SSM_PARAMETERS.app_jwt_activation_secret,
    SSM_PARAMETERS.app_jwt_upload_secret,
    SSM_PARAMETERS.app_jwt_email_confirm_secret,
];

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

/**
 * Generates a secret value for the specified provisioning generator kind.
 *
 * @param spec Secret generator descriptor.
 * @returns Generated secret string.
 */
function generateSecretValue(spec) {
    switch (spec.kind) {
        case 'rds_master_password': {
            return generateFromAlphabet(RDS_MASTER_PASSWORD_ALPHABET, PASSWORD_LENGTH);
        }
        case 'hex_32': {
            return randomBytes(HEX_SECRET_BYTES).toString('hex');
        }
        case 'db_url': {
            const rolePassword = generateFromAlphabet(URI_SAFE_PASSWORD_ALPHABET, PASSWORD_LENGTH);

            return `postgres://${spec.dbRole}:${rolePassword}@${spec.dbEndpoint}:${spec.dbPort}/${spec.dbName}`;
        }
        default: {
            throw new ProvisionSecretsError(`unknown secret generator: ${spec.kind}`);
        }
    }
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
            throw new ProvisionSecretsError('required command not found: aws');
        }

        throw new ProvisionSecretsError(`failed to execute aws CLI: ${result.error.message}`);
    }

    return {
        status: result.status ?? 1,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
    };
}

/**
 * Ensures an SSM `SecureString` parameter exists without overwriting an existing value or printing its secret.
 *
 * @param options Parameter path, AWS metadata, and secret generator descriptor.
 * @throws {ProvisionSecretsError} When inspecting or creating the SSM parameter fails.
 */
function ensureSsmSecureString({ path, region, project, environment, spec }) {
    const inspectResult = runAwsCli(['ssm', 'get-parameter', '--name', path, '--region', region]);

    if (inspectResult.status === 0) {
        process.stdout.write(`[SKIP] ${path} (already exists)\n`);

        return;
    }

    const inspectError = inspectResult.stderr.trim();
    if (!inspectError.includes('ParameterNotFound')) {
        throw new ProvisionSecretsError(`failed to inspect SSM parameter ${path}: ${inspectError}`);
    }

    const secretValue = generateSecretValue(spec),
        putResult = runAwsCli([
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
            secretValue,
        ]);

    if (putResult.status !== 0) {
        throw new ProvisionSecretsError(`failed to create SSM parameter ${path}: ${putResult.stderr.trim()}`);
    }

    process.stdout.write(`[CREATED] ${path}\n`);
}

/**
 * Parses and validates CLI arguments.
 *
 * @param args CLI arguments excluding node binary and script path.
 * @returns Validated configuration or a help marker.
 * @throws {ProvisionSecretsError} When arguments are unknown, missing, or invalid.
 */
function parseCliOptions(args) {
    let parsed;

    try {
        parsed = parseArgs({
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
        });
    } catch (error) {
        throw new ProvisionSecretsError(error instanceof Error ? error.message : String(error), true);
    }

    const { values } = parsed;
    if (values.help) {
        return { help: true };
    }

    const mode = values.mode ?? '',
        project = values.project ?? '',
        environment = values.environment ?? '',
        region = values.region ?? '',
        writerEndpoint = values['writer-endpoint'] ?? '',
        readerEndpoint = values['reader-endpoint'] ?? '',
        dbName = values['db-name'] ?? '',
        portRaw = values.port ?? '5432';

    if (mode.length === 0 || project.length === 0 || environment.length === 0 || region.length === 0) {
        throw new ProvisionSecretsError('--mode, --project, --environment, and --region are required.', true);
    }

    if (mode !== 'pre-rds' && mode !== 'post-rds') {
        throw new ProvisionSecretsError('--mode must be "pre-rds" or "post-rds".', true);
    }

    if (mode === 'post-rds') {
        if (writerEndpoint.length === 0 || readerEndpoint.length === 0 || dbName.length === 0) {
            throw new ProvisionSecretsError(
                '--writer-endpoint, --reader-endpoint, and --db-name are required for --mode post-rds.',
                true,
            );
        }

        const portNumber = Number(portRaw);
        if (!/^[0-9]+$/.test(portRaw) || portNumber < 1 || portNumber > 65535) {
            throw new ProvisionSecretsError('--port must be a valid TCP port (1-65535).');
        }
    }

    return {
        help: false,
        mode,
        project,
        environment,
        region,
        writerEndpoint,
        readerEndpoint,
        dbName,
        port: portRaw,
    };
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
        process.stderr.write(`Error: ${error instanceof ProvisionSecretsError ? error.message : String(error)}\n`);

        if (error instanceof ProvisionSecretsError && error.showUsage) {
            process.stderr.write(USAGE_TEXT);
        }

        return 1;
    }

    if (options.help) {
        process.stderr.write(USAGE_TEXT);

        return 0;
    }

    const prefix = `/${options.project}/${options.environment}`;

    try {
        if (options.mode === 'pre-rds') {
            ensureSsmSecureString({
                path: `${prefix}/${SSM_PARAMETERS.db_master_password}`,
                region: options.region,
                project: options.project,
                environment: options.environment,
                spec: { kind: 'rds_master_password' },
            });

            for (const name of APP_SECRET_NAMES) {
                ensureSsmSecureString({
                    path: `${prefix}/${name}`,
                    region: options.region,
                    project: options.project,
                    environment: options.environment,
                    spec: { kind: 'hex_32' },
                });
            }
        } else {
            const dbTargets = [
                {
                    suffix: SSM_PARAMETERS.db_migration_url,
                    dbRole: 'app_migration',
                    dbEndpoint: options.writerEndpoint,
                },
                {
                    suffix: SSM_PARAMETERS.db_runtime_url,
                    dbRole: 'app_runtime',
                    dbEndpoint: options.writerEndpoint,
                },
                {
                    suffix: SSM_PARAMETERS.db_replica_url,
                    dbRole: 'app_replica',
                    dbEndpoint: options.readerEndpoint,
                },
            ];

            for (const target of dbTargets) {
                ensureSsmSecureString({
                    path: `${prefix}/${target.suffix}`,
                    region: options.region,
                    project: options.project,
                    environment: options.environment,
                    spec: {
                        kind: 'db_url',
                        dbRole: target.dbRole,
                        dbEndpoint: target.dbEndpoint,
                        dbPort: options.port,
                        dbName: options.dbName,
                    },
                });
            }
        }
    } catch (error) {
        process.stderr.write(`Error: ${error instanceof ProvisionSecretsError ? error.message : String(error)}\n`);

        return 1;
    }

    return 0;
}

process.exitCode = main(process.argv.slice(2));
