#!/usr/bin/env node
/**
 * @file check-terraform-plan.mjs
 * @description Guards saved Terraform/Terragrunt plan JSON against destructive changes on protected stateful resources.
 */
import { readFileSync } from 'node:fs';
import process from 'node:process';

/**
 * Stateful resource types whose deletion or replacement must block automated apply.
 */
const PROTECTED_RESOURCE_TYPES = new Set([
    'aws_rds_cluster',
    'aws_rds_cluster_instance',
    'aws_db_instance',
    'aws_elasticache_replication_group',
    'aws_dynamodb_table',
    'aws_s3_bucket',
    'aws_efs_file_system',
    'aws_ecr_repository',
    'aws_kms_key',
    'aws_secretsmanager_secret',
    'aws_ssm_parameter',
    'aws_cloudtrail',
]);

/**
 * Raised when CLI usage, input readability, JSON syntax, or plan structure is invalid.
 */
class CheckPlanError extends Error {
    /**
     * Creates a fail-closed plan format error.
     *
     * @param message Safe diagnostic message without raw plan content.
     */
    constructor(message) {
        super(message);
        this.name = 'CheckPlanError';
    }
}

/**
 * Runs the plan guard CLI and returns the process exit code.
 *
 * @param args CLI arguments excluding node binary and script path.
 * @returns Exit code (`0` safe, `1` blocked, `2` invalid input/format).
 */
function main(args) {
    if (args.length !== 1 || !args[0]?.trim()) {
        console.error('Expected exactly one argument: <plan.json>.');

        return 2;
    }

    let result;

    try {
        result = findProtectedDeletions(loadPlanJson(args[0]));
    } catch (error) {
        console.error(
            error instanceof CheckPlanError ? error.message : `Unexpected error (code: ${error?.code || 'UNKNOWN'})`,
        );

        return 2;
    }

    if (result.violations.length > 0) {
        console.error(`${result.violations.length} destructive action(s) detected on protected stateful resource(s):`);

        for (const { address, resourceType, actions } of result.violations) {
            console.error(`  - ${address} (type=${resourceType}, actions=[${actions.join(', ')}])`);
        }

        return 1;
    }

    console.log(
        `Inspected ${result.totalChanges} resource change(s); no destructive actions on protected stateful resources.`,
    );

    return 0;
}

/**
 * Loads and parses plan JSON from a file path.
 *
 * @param filePath Path to the saved Terraform/Terragrunt plan JSON file.
 * @returns Parsed JSON value.
 * @throws {CheckPlanError} When the file cannot be read, is empty, or contains malformed JSON.
 */
function loadPlanJson(filePath) {
    let raw;

    try {
        raw = readFileSync(filePath, 'utf8');
    } catch (error) {
        throw new CheckPlanError(`Failed to read plan file '${filePath}' (code: ${error?.code || 'UNKNOWN'})`);
    }

    if (raw.trim().length === 0) {
        throw new CheckPlanError(`Plan file '${filePath}' is empty.`);
    }

    try {
        return JSON.parse(raw);
    } catch {
        throw new CheckPlanError(`Malformed JSON in '${filePath}'.`);
    }
}

/**
 * Inspects `resource_changes` and collects destructive actions on protected stateful resources.
 * Never reads or returns `before`/`after` attribute values.
 *
 * @param plan Parsed Terraform plan JSON object.
 * @returns Total inspected resource change count and detected violations.
 * @throws {CheckPlanError} When required plan JSON fields are missing or have invalid types.
 */
function findProtectedDeletions(plan) {
    if (plan === null || typeof plan !== 'object' || Array.isArray(plan)) {
        throw new CheckPlanError('Plan JSON root must be a JSON object.');
    }

    if (!Object.hasOwn(plan, 'resource_changes')) {
        throw new CheckPlanError("Plan JSON is missing required 'resource_changes' list.");
    }

    const resourceChanges = plan.resource_changes;
    if (!Array.isArray(resourceChanges)) {
        throw new CheckPlanError("Plan JSON 'resource_changes' must be a JSON list.");
    }

    const violations = [];

    for (let index = 0; index < resourceChanges.length; index += 1) {
        const entry = resourceChanges[index];

        if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
            throw new CheckPlanError(`resource_changes[${index}] must be a JSON object.`);
        }

        const { address, type, change } = entry;

        if (typeof address !== 'string' || address.length === 0) {
            throw new CheckPlanError(`resource_changes[${index}].address must be a non-empty string.`);
        }

        if (typeof type !== 'string' || type.length === 0) {
            throw new CheckPlanError(`resource_changes[${index}].type must be a non-empty string.`);
        }

        if (change === null || typeof change !== 'object' || Array.isArray(change)) {
            throw new CheckPlanError(`resource_changes[${index}].change must be a JSON object.`);
        }

        const { actions } = change;

        if (!Array.isArray(actions) || !actions.every((action) => typeof action === 'string')) {
            throw new CheckPlanError(`resource_changes[${index}].change.actions must be a list of strings.`);
        }

        if (PROTECTED_RESOURCE_TYPES.has(type) && actions.includes('delete')) {
            violations.push({ address, resourceType: type, actions });
        }
    }

    return {
        totalChanges: resourceChanges.length,
        violations,
    };
}

process.exitCode = main(process.argv.slice(2));
