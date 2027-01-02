#!/usr/bin/env node
/**
 * @file apply-db-grants.mjs
 * @description Applies idempotent schema-level PostgreSQL grants for app_runtime and app_replica after migrations.
 */
import { readFileSync } from 'node:fs';
import process from 'node:process';
import pg from 'pg';

/**
 * PostgreSQL client constructor and SQL identifier escaping helper from `pg`.
 */
const { Client, escapeIdentifier } = pg;

/**
 * Shared PostgreSQL role and schema configuration loaded from `infrastructure/config.json`.
 */
const { roles, schemas } = JSON.parse(readFileSync(new URL('../../config.json', import.meta.url), 'utf8'));

/**
 * Application roles managed by schema-level post-migration grants.
 */
const APPLICATION_ROLES = Object.freeze([roles.runtime, roles.replica]);

/**
 * Runs the idempotent post-migration schema-level grant workflow.
 *
 * @returns Exit code (`0` on success, `1` on validation or database error).
 */
async function applyGrants() {
    const databaseUrl = process.env['DATABASE_URL']?.trim();
    if (!databaseUrl) {
        console.error('Environment variable "DATABASE_URL" is required.');

        return 1;
    }

    const client = new Client({ connectionString: databaseUrl });

    try {
        await client.connect();

        const rolesResult = await client.query('SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[])', [
                APPLICATION_ROLES,
            ]),
            existingRoles = new Set(rolesResult.rows.map((row) => row.rolname)),
            missingRoles = APPLICATION_ROLES.filter((role) => !existingRoles.has(role));

        if (missingRoles.length > 0) {
            console.error(`Missing required database role(s): ${missingRoles.join(', ')}.`);

            return 1;
        }

        const schemasResult = await client.query(
                `SELECT nspname
                 FROM pg_namespace
                 WHERE nspowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
                   AND NOT (nspname = ANY($1::text[]))
                   AND nspname NOT LIKE 'pg\\_%' ESCAPE '\\'
                 ORDER BY nspname ASC`,
                [schemas.excluded],
            ),
            schemaNames = schemasResult.rows.map((row) => row.nspname);

        if (schemaNames.length > 0) {
            await client.query(buildSql(schemaNames));
        }

        console.log(`Applied schema-level grants for ${schemaNames.length} schema(s) ([${schemaNames.join(', ')}]).`);

        return 0;
    } catch (error) {
        console.error(`Database grant application failed (code: ${error?.code || 'UNKNOWN'})`);

        try {
            await client.query('ROLLBACK');
        } catch (error) {
            console.error(`Failed to roll back transaction (code: ${error?.code || 'UNKNOWN'})`);
        }

        return 1;
    } finally {
        try {
            await client.end();
        } catch (error) {
            console.error(`Failed to close database connection (code: ${error?.code || 'UNKNOWN'})`);
        }
    }
}

/**
 * Builds the single transactional SQL batch for all migration-owned schemas.
 *
 * @param schemaNames Unescaped PostgreSQL schema names owned by `current_user`.
 * @returns Transactional SQL script enforcing the schema access policy.
 */
function buildSql(schemaNames) {
    const blocks = schemaNames.map((schemaName) => buildSchemaGrants(schemaName)).join('\n\n');

    return `BEGIN;\n\n${blocks}\n\nCOMMIT;`;
}

/**
 * Builds the schema-level REVOKE/GRANT SQL block for a single migration-owned schema.
 *
 * @param schema Unescaped PostgreSQL schema name owned by `current_user`.
 * @returns SQL statements enforcing the schema access policy.
 */
function buildSchemaGrants(schema) {
    const _schema = escapeIdentifier(schema),
        revokePublicRoutines = `REVOKE EXECUTE ON ALL ROUTINES IN SCHEMA ${_schema} FROM PUBLIC;`;

    if (schema === schemas.audit) {
        // Exception 1: append-only audit trail for runtime role; read-only for replica role.
        return `
${revokePublicRoutines}
REVOKE ALL ON SCHEMA ${_schema} FROM ${roles.runtime};
GRANT USAGE ON SCHEMA ${_schema} TO ${roles.runtime};
REVOKE ALL ON ALL TABLES IN SCHEMA ${_schema} FROM ${roles.runtime};
GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA ${_schema} TO ${roles.runtime};
REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${_schema} FROM ${roles.runtime};
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${_schema} TO ${roles.runtime};
ALTER DEFAULT PRIVILEGES IN SCHEMA ${_schema} REVOKE ALL ON TABLES FROM ${roles.runtime};
ALTER DEFAULT PRIVILEGES IN SCHEMA ${_schema} GRANT SELECT, INSERT ON TABLES TO ${roles.runtime};
ALTER DEFAULT PRIVILEGES IN SCHEMA ${_schema} REVOKE ALL ON SEQUENCES FROM ${roles.runtime};
ALTER DEFAULT PRIVILEGES IN SCHEMA ${_schema} GRANT USAGE, SELECT ON SEQUENCES TO ${roles.runtime};
REVOKE ALL ON SCHEMA ${_schema} FROM ${roles.replica};
GRANT USAGE ON SCHEMA ${_schema} TO ${roles.replica};
REVOKE ALL ON ALL TABLES IN SCHEMA ${_schema} FROM ${roles.replica};
GRANT SELECT ON ALL TABLES IN SCHEMA ${_schema} TO ${roles.replica};
REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${_schema} FROM ${roles.replica};`.trim();
    }

    if (schemas.replica_closed.includes(schema)) {
        // Exception 2: internal job-queue and idempotency schemas stay closed to replica role.
        const grantRoutineExec =
            schema === schemas.pgboss
                ? `\nGRANT EXECUTE ON ALL ROUTINES IN SCHEMA ${_schema} TO ${roles.runtime};`
                : '';

        return `
${revokePublicRoutines}
REVOKE ALL ON SCHEMA ${_schema} FROM ${roles.runtime};
GRANT USAGE ON SCHEMA ${_schema} TO ${roles.runtime};
REVOKE ALL ON ALL TABLES IN SCHEMA ${_schema} FROM ${roles.runtime};
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${_schema} TO ${roles.runtime};
REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${_schema} FROM ${roles.runtime};
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${_schema} TO ${roles.runtime};${grantRoutineExec}
REVOKE ALL ON ALL TABLES IN SCHEMA ${_schema} FROM ${roles.replica};
REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${_schema} FROM ${roles.replica};
REVOKE ALL ON ALL ROUTINES IN SCHEMA ${_schema} FROM ${roles.replica};
REVOKE ALL ON SCHEMA ${_schema} FROM ${roles.replica};`.trim();
    }

    // Standard application schemas: full DML for runtime role, read-only SELECT for replica role, no DDL.
    return `
${revokePublicRoutines}
REVOKE ALL ON SCHEMA ${_schema} FROM ${roles.runtime};
GRANT USAGE ON SCHEMA ${_schema} TO ${roles.runtime};
REVOKE ALL ON ALL TABLES IN SCHEMA ${_schema} FROM ${roles.runtime};
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${_schema} TO ${roles.runtime};
REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${_schema} FROM ${roles.runtime};
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${_schema} TO ${roles.runtime};
REVOKE ALL ON SCHEMA ${_schema} FROM ${roles.replica};
GRANT USAGE ON SCHEMA ${_schema} TO ${roles.replica};
REVOKE ALL ON ALL TABLES IN SCHEMA ${_schema} FROM ${roles.replica};
GRANT SELECT ON ALL TABLES IN SCHEMA ${_schema} TO ${roles.replica};
REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${_schema} FROM ${roles.replica};`.trim();
}

process.exitCode = await applyGrants();
