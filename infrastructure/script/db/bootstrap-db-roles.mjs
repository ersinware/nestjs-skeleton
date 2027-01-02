#!/usr/bin/env node
/**
 * @file bootstrap-db-roles.mjs
 * @description Idempotently creates PostgreSQL application roles, syncs SCRAM-SHA-256 passwords from SSM URLs, and locks down PUBLIC privileges.
 */
import { readFileSync } from 'node:fs';
import process from 'node:process';
import pg from 'pg';

/**
 * PostgreSQL client constructor and SQL identifier/literal escaping helpers from `pg`.
 */
const { Client, escapeIdentifier, escapeLiteral } = pg;

/**
 * Shared PostgreSQL role and schema configuration loaded from `infrastructure/config.json`.
 */
const { roles } = JSON.parse(readFileSync(new URL('../../config.json', import.meta.url), 'utf8'));

/**
 * Raised when bootstrap environment variables or PostgreSQL role URLs are invalid.
 */
class BootstrapRolesError extends Error {
    /**
     * Creates a safe bootstrap validation error without embedding secret values.
     *
     * @param message Safe diagnostic message.
     */
    constructor(message) {
        super(message);
        this.name = 'BootstrapRolesError';
    }
}

/**
 * Runs the idempotent PostgreSQL role bootstrap workflow.
 *
 * @returns Exit code (`0` on success, `1` on validation or database error).
 */
async function bootstrap() {
    let client;

    try {
        const config = loadConfig(process.env);
        client = new Client(config.connection);

        await client.connect();
        await client.query(buildSql(config.connection.database, config.passwords));

        console.log('Database roles bootstrapped.');

        return 0;
    } catch (error) {
        console.error(
            error instanceof BootstrapRolesError
                ? error.message
                : `Database role bootstrap failed (code: ${error?.code || 'UNKNOWN'})`,
        );

        if (client) {
            try {
                await client.query('ROLLBACK');
            } catch (error) {
                console.error(`Failed to roll back transaction (code: ${error?.code || 'UNKNOWN'})`);
            }
        }

        return 1;
    } finally {
        if (client) {
            try {
                await client.end();
            } catch (error) {
                console.error(`Failed to close database connection (code: ${error?.code || 'UNKNOWN'})`);
            }
        }
    }
}

/**
 * Parses and validates all bootstrap environment variables.
 *
 * @param env Environment variable map.
 * @returns Validated writer connection config and role passwords.
 * @throws {BootstrapRolesError} When any required environment variable or role URL is invalid.
 */
function loadConfig(env) {
    const port = requireEnv(env, 'DB_PORT'),
        portNumber = Number(port);

    if (!/^[0-9]+$/.test(port) || portNumber < 1 || portNumber > 65535) {
        throw new BootstrapRolesError('Environment variable "DB_PORT" must be a valid TCP port (1-65535).');
    }

    return {
        connection: {
            host: requireEnv(env, 'DB_HOST'),
            port: portNumber,
            database: requireEnv(env, 'DB_NAME'),
            user: requireEnv(env, 'DB_MASTER_USERNAME'),
            password: requireEnv(env, 'DB_MASTER_PASSWORD'),
        },
        passwords: {
            migration: extractPassword(requireEnv(env, 'DB_MIGRATION_URL'), roles.migration),
            runtime: extractPassword(requireEnv(env, 'DATABASE_URL'), roles.runtime),
            replica: extractPassword(requireEnv(env, 'DATABASE_REPLICA_URL'), roles.replica),
        },
    };
}

/**
 * Reads a required non-empty environment variable without echoing its value on failure.
 *
 * @param env Environment variable map.
 * @param key Environment variable name.
 * @returns Trimmed non-empty value.
 * @throws {BootstrapRolesError} When the variable is missing or blank.
 */
function requireEnv(env, key) {
    const raw = env[key]?.trim();

    if (!raw) {
        throw new BootstrapRolesError(`Environment variable "${key}" is required.`);
    }

    return raw;
}

/**
 * Extracts and validates the expected role username and password from a PostgreSQL connection URL.
 *
 * @param url PostgreSQL connection URL.
 * @param expectedUsername Expected PostgreSQL role username.
 * @returns Decoded non-empty role password.
 * @throws {BootstrapRolesError} When the URL, scheme, username, or password is invalid.
 */
function extractPassword(url, expectedUsername) {
    let parsed;

    try {
        parsed = new URL(url);
    } catch {
        throw new BootstrapRolesError(`Connection URL for role "${expectedUsername}" must be a valid PostgreSQL URL.`);
    }

    if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
        throw new BootstrapRolesError(
            `Connection URL for role "${expectedUsername}" must use the postgres:// or postgresql:// scheme.`,
        );
    }

    let username, password;

    try {
        username = decodeURIComponent(parsed.username);
        password = decodeURIComponent(parsed.password);
    } catch {
        throw new BootstrapRolesError(
            `Connection URL for role "${expectedUsername}" contains malformed percent-encoding.`,
        );
    }

    if (username !== expectedUsername) {
        throw new BootstrapRolesError(`Connection URL username must be "${expectedUsername}".`);
    }

    if (!password) {
        throw new BootstrapRolesError(
            `Connection URL for role "${expectedUsername}" must include a non-empty password.`,
        );
    }

    return password;
}

/**
 * Builds the single transactional SQL batch that bootstraps roles, passwords, and PUBLIC lockdowns.
 *
 * @param database Target PostgreSQL database name.
 * @param passwords Decoded passwords for the migration, runtime, and replica roles.
 * @param passwords.migration Decoded migration role password.
 * @param passwords.runtime Decoded runtime role password.
 * @param passwords.replica Decoded replica role password.
 * @returns Transactional SQL script safe against SQL injection.
 */
function buildSql(database, passwords) {
    const _database = escapeIdentifier(database);

    return `
BEGIN;

SET LOCAL password_encryption = 'scram-sha-256';

DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${roles.migration}') THEN CREATE ROLE ${roles.migration} LOGIN; END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${roles.runtime}') THEN CREATE ROLE ${roles.runtime} LOGIN; END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${roles.replica}') THEN CREATE ROLE ${roles.replica} LOGIN; END IF;
END
$$;

ALTER ROLE ${roles.migration} WITH LOGIN PASSWORD ${escapeLiteral(passwords.migration)};
ALTER ROLE ${roles.runtime} WITH LOGIN PASSWORD ${escapeLiteral(passwords.runtime)};
ALTER ROLE ${roles.replica} WITH LOGIN PASSWORD ${escapeLiteral(passwords.replica)};

REVOKE ALL ON DATABASE ${_database} FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT CONNECT, CREATE ON DATABASE ${_database} TO ${roles.migration};
GRANT CONNECT ON DATABASE ${_database} TO ${roles.runtime}, ${roles.replica};

GRANT ${roles.migration} TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
SET LOCAL ROLE ${roles.migration};
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON ROUTINES FROM PUBLIC;

COMMIT;
`.trim();
}

process.exitCode = await bootstrap();
