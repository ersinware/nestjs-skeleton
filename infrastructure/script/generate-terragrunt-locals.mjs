#!/usr/bin/env node
/**
 * @file generate-terragrunt-locals.mjs
 * @description Generates Terragrunt local `.hcl` files from required environment variables using a declarative file map.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';

/**
 * Target directory relative to the current working directory.
 */
const TARGET_DIR = 'infrastructure/environments/production';

/**
 * Declarative output file map (`relativePath -> HCL layout`).
 * Plain string field entries read required trimmed strings; `{ env, type: 'string[]' }` reads JSON string arrays.
 * Section objects (`{ comment?, block?, values }`) group related fields under an optional comment or HCL block.
 */
const LOCAL_HCL_CONFIG = {
    'env.local.hcl': {
        aws_account_id: 'AWS_ACCOUNT_ID',
        aws_region: 'AWS_REGION',
    },
    'service/local.hcl': {
        storage: {
            comment: '# Storage',
            values: {
                asset_cors_allowed_origins: { env: 'ASSET_CORS_ALLOWED_ORIGINS', type: 'string[]' },
            },
        },
        cdn: {
            comment: '# Certificates & CDN',
            values: {
                cloudflare_zone_id: 'CLOUDFLARE_ZONE_ID',
                api_domain: 'API_DOMAIN',
                assets_domain: 'ASSETS_DOMAIN',
            },
        },
        api: {
            comment: '# API',
            block: 'api_env',
            values: {
                ADMIN_INVITE_URL: 'ADMIN_INVITE_URL',
                INITIAL_ROOT_EMAIL: 'INITIAL_ROOT_EMAIL',
                INITIAL_ROOT_NAME: 'INITIAL_ROOT_NAME',
                USER_ACTIVATION_URL: 'USER_ACTIVATION_URL',
                ADMIN_EMAIL_CONFIRM_URL: 'ADMIN_EMAIL_CONFIRM_URL',
                USER_EMAIL_CONFIRM_URL: 'USER_EMAIL_CONFIRM_URL',
                EMAIL_FROM_NAME: 'EMAIL_FROM_NAME',
                EMAIL_FROM_ADDRESS: 'EMAIL_FROM_ADDRESS',
            },
        },
    },
};

/**
 * Reads a required non-empty environment variable and trims surrounding whitespace.
 *
 * @param name Environment variable name to read.
 * @returns Trimmed non-empty string value.
 * @throws {Error} When the variable is unset or blank.
 */
function readRequiredString(name) {
    const value = process.env[name];

    if (typeof value !== 'string' || value.trim().length === 0) {
        throw new Error(`Missing required environment variable: ${name}`);
    }

    return value.trim();
}

/**
 * Reads and validates a non-empty JSON array of non-empty strings from the given environment variable.
 *
 * @param name Environment variable name to read.
 * @returns Parsed list of non-empty strings.
 * @throws {Error} When the value is missing, malformed JSON, or contains invalid items.
 */
function readStringArray(name) {
    const raw = readRequiredString(name);

    let parsed;

    try {
        parsed = JSON.parse(raw);
    } catch {
        throw new Error(`${name} must be a valid JSON string array.`);
    }

    if (
        !Array.isArray(parsed) ||
        parsed.length === 0 ||
        !parsed.every((item) => typeof item === 'string' && item.trim().length > 0)
    ) {
        throw new Error(`${name} must be a non-empty JSON array of non-empty strings.`);
    }

    return parsed;
}

/**
 * Resolves a single field specification from `LOCAL_HCL_CONFIG` against `process.env`.
 *
 * @param spec Plain environment variable name or typed field specification object.
 * @returns Validated string or string-array value ready for HCL serialization.
 * @throws {Error} When the referenced environment variable is missing or invalid.
 */
function resolveFieldValue(spec) {
    if (typeof spec === 'string') {
        return readRequiredString(spec);
    }

    if (spec.type === 'string[]') {
        return readStringArray(spec.env);
    }

    throw new Error(`Unsupported field type for ${spec.env}: ${String(spec.type)}`);
}

/**
 * Escapes HCL template interpolation (`${`) and directive (`%{`) markers so values remain literal.
 *
 * @param value Raw string value to escape.
 * @returns String with HCL template markers doubled.
 */
function escapeHclTemplateMarkers(value) {
    // A replacement string would collapse `$$` to `$` before HCL reads it.
    return value.replaceAll('${', () => '$${').replaceAll('%{', '%%{');
}

/**
 * Serializes a string or string-array value as an HCL literal with template markers escaped.
 *
 * @param value Validated string or string-array value.
 * @returns JSON-encoded HCL literal string.
 */
function formatHclValue(value) {
    return Array.isArray(value)
        ? JSON.stringify(value.map(escapeHclTemplateMarkers))
        : JSON.stringify(escapeHclTemplateMarkers(value));
}

/**
 * Formats a flat mapping of HCL keys to field specs as aligned assignment lines.
 *
 * @param values Mapping of HCL keys to field specifications.
 * @param indent Leading indentation string applied to each line.
 * @returns Formatted HCL assignment lines.
 * @throws {Error} When any required environment variable is missing or invalid.
 */
function renderAssignments(values, indent) {
    const entries = Object.entries(values),
        maxKeyLength = Math.max(...entries.map(([key]) => key.length));

    return entries.map(
        ([key, spec]) => `${indent}${key.padEnd(maxKeyLength)} = ${formatHclValue(resolveFieldValue(spec))}`,
    );
}

/**
 * Determines whether an entry in a file configuration represents a grouped section object.
 *
 * @param value Entry value from `LOCAL_HCL_CONFIG[relativePath]`.
 * @returns `true` when the entry defines a `values` map.
 */
function isSectionConfig(value) {
    return value !== null && typeof value === 'object' && Object.hasOwn(value, 'values');
}

/**
 * Renders a complete `locals { ... }` HCL document from a `LOCAL_HCL_CONFIG` file entry.
 *
 * @param fileConfig Flat field mapping or named section mapping for a target `.hcl` file.
 * @returns Serialized HCL file contents ending with a trailing newline.
 * @throws {Error} When any required environment variable is missing or invalid.
 */
function renderLocalHcl(fileConfig) {
    const entries = Object.entries(fileConfig),
        hasSections = entries.length > 0 && isSectionConfig(entries[0][1]),
        lines = ['locals {'];

    if (!hasSections) {
        lines.push(...renderAssignments(fileConfig, '  '));
    } else {
        for (let index = 0; index < entries.length; index += 1) {
            const [, section] = entries[index];

            if (index > 0) {
                lines.push('');
            }

            if (section.comment) {
                lines.push(`  ${section.comment}`);
            }

            if (section.block) {
                lines.push(`  ${section.block} = {`, ...renderAssignments(section.values, '    '), '  }');
            } else {
                lines.push(...renderAssignments(section.values, '  '));
            }
        }
    }

    lines.push('}', '');

    return lines.join('\n');
}

/**
 * Resolves the target environment directory from CLI arguments.
 *
 * @param args CLI arguments excluding node binary and script path.
 * @returns Resolved target directory path.
 * @throws {Error} When more than one positional argument or an empty path is provided.
 */
function resolveTargetDir(args) {
    if (args.length > 1) {
        throw new Error('Usage: generate-terragrunt-locals.mjs [target-dir]');
    }

    if (args.length === 0) {
        return TARGET_DIR;
    }

    if (args[0].trim().length === 0) {
        throw new Error('Target directory argument must be a non-empty path.');
    }

    return args[0];
}

/**
 * Runs the Terragrunt local-configuration generator CLI and returns the process exit code.
 *
 * @param args CLI arguments excluding node binary and script path.
 * @returns Exit code (`0` generated, `2` invalid arguments, environment, or write failure).
 */
function main(args) {
    try {
        const targetDir = resolveTargetDir(args),
            files = Object.entries(LOCAL_HCL_CONFIG).map(([relativePath, fileConfig]) => ({
                outputPath: join(targetDir, relativePath),
                content: renderLocalHcl(fileConfig),
            }));

        for (const { outputPath, content } of files) {
            mkdirSync(dirname(outputPath), { recursive: true });
            writeFileSync(outputPath, content, 'utf8');
        }

        process.stdout.write(`Generated ${files.map(({ outputPath }) => outputPath).join(' and ')}.\n`);

        return 0;
    } catch (error) {
        const message = error instanceof Error ? error.code || error.message : String(error);

        process.stderr.write(`ERROR: ${message}\n`);

        return 2;
    }
}

process.exitCode = main(process.argv.slice(2));
