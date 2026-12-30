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
    'aws_elasticache_replication_group',
    'aws_s3_bucket',
]);

/**
 * Raised when CLI usage, input readability, JSON syntax, or plan structure is invalid.
 */
class PlanFormatError extends Error {
    /**
     * Creates a fail-closed plan format error.
     *
     * @param message Safe diagnostic message without raw plan content.
     */
    constructor(message) {
        super(message);
        this.name = 'PlanFormatError';
    }
}

/**
 * Loads and parses plan JSON from an optional file path argument (or `-` / omitted for stdin).
 *
 * @param args CLI arguments excluding node binary and script path.
 * @returns Parsed JSON value.
 * @throws {PlanFormatError} When arguments are invalid, input cannot be read, or JSON is malformed.
 */
function loadPlanJson(args) {
    if (args.length > 1) {
        throw new PlanFormatError('Usage: check-terraform-plan.mjs [plan.json | -]');
    }

    let raw, source;

    if (args.length === 0 || args[0] === '-') {
        source = 'stdin';

        try {
            raw = readFileSync(0, 'utf8');
        } catch (error) {
            throw new PlanFormatError(
                `Failed to read plan input from stdin: ${error instanceof Error ? error.code || error.message : String(error)}`,
            );
        }
    } else {
        source = args[0];

        try {
            raw = readFileSync(source, 'utf8');
        } catch (error) {
            throw new PlanFormatError(
                `Failed to read plan file '${source}': ${error instanceof Error ? error.code || error.message : String(error)}`,
            );
        }
    }

    if (raw.trim().length === 0) {
        throw new PlanFormatError(`Plan input from ${source} is empty.`);
    }

    try {
        return JSON.parse(raw);
    } catch {
        throw new PlanFormatError(`Malformed JSON in ${source}.`);
    }
}

/**
 * Inspects `resource_changes` and collects destructive actions on protected stateful resources.
 * Never reads or returns `before`/`after` attribute values.
 *
 * @param plan Parsed Terraform plan JSON object.
 * @returns Total inspected resource change count and detected violations.
 * @throws {PlanFormatError} When required plan JSON fields are missing or have invalid types.
 */
function findProtectedDeletions(plan) {
    if (plan === null || typeof plan !== 'object' || Array.isArray(plan)) {
        throw new PlanFormatError('Plan JSON root must be a JSON object.');
    }

    if (!Object.hasOwn(plan, 'resource_changes')) {
        throw new PlanFormatError("Plan JSON is missing required 'resource_changes' list.");
    }

    const resourceChanges = plan.resource_changes;

    if (!Array.isArray(resourceChanges)) {
        throw new PlanFormatError("Plan JSON 'resource_changes' must be a JSON list.");
    }

    const violations = [];

    for (let index = 0; index < resourceChanges.length; index += 1) {
        const entry = resourceChanges[index];

        if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
            throw new PlanFormatError(`resource_changes[${index}] must be a JSON object.`);
        }

        const { address, type: resourceType, change } = entry;

        if (typeof address !== 'string' || address.length === 0) {
            throw new PlanFormatError(`resource_changes[${index}].address must be a non-empty string.`);
        }

        if (typeof resourceType !== 'string' || resourceType.length === 0) {
            throw new PlanFormatError(`resource_changes[${index}].type must be a non-empty string.`);
        }

        if (change === null || typeof change !== 'object' || Array.isArray(change)) {
            throw new PlanFormatError(`resource_changes[${index}].change must be a JSON object.`);
        }

        const { actions } = change;

        if (!Array.isArray(actions) || !actions.every((action) => typeof action === 'string')) {
            throw new PlanFormatError(`resource_changes[${index}].change.actions must be a list of strings.`);
        }

        if (PROTECTED_RESOURCE_TYPES.has(resourceType) && actions.includes('delete')) {
            violations.push({ address, resourceType, actions });
        }
    }

    return {
        totalChanges: resourceChanges.length,
        violations,
    };
}

/**
 * Runs the plan guard CLI and returns the process exit code.
 *
 * @param args CLI arguments excluding node binary and script path.
 * @returns Exit code (`0` safe, `1` blocked, `2` invalid input/format).
 */
function main(args) {
    let result;

    try {
        const plan = loadPlanJson(args);

        result = findProtectedDeletions(plan);
    } catch (error) {
        const message = error instanceof PlanFormatError ? error.message : 'Unexpected error while inspecting plan.';

        process.stderr.write(`ERROR: ${message}\n`);

        return 2;
    }

    if (result.violations.length > 0) {
        process.stderr.write(
            `BLOCKED: ${result.violations.length} destructive action(s) detected on protected stateful resource(s):\n`,
        );

        for (const { address, resourceType, actions } of result.violations) {
            process.stderr.write(`  - ${address} (type=${resourceType}, actions=[${actions.join(', ')}])\n`);
        }

        return 1;
    }

    process.stdout.write(
        `OK: inspected ${result.totalChanges} resource change(s); no destructive actions on protected stateful resources.\n`,
    );

    return 0;
}

process.exitCode = main(process.argv.slice(2));
