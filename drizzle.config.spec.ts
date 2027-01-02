/**
 * @file drizzle.config.spec.ts
 * @description Verifies PostgreSQL schema name parity across Drizzle schemas, drizzle.config.ts,
 * infrastructure/config.json, package.json, and raw pg-boss SQL references.
 */

import infraConfig from 'infrastructure/config.json';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { idempotencySchema } from 'src/core/idempotency/idempotency.schema';
import { auditSchema } from 'src/core/observability/audit/audit.schema';
import { describe, expect, it } from 'vitest';
import drizzleConfig from './drizzle.config';
import packageJson from './package.json';

describe('PostgreSQL schema parity', () => {
    /**
     * Source root for discovering Drizzle schema declarations and pg-boss SQL references.
     */
    const srcDir = join(__dirname, 'src');

    /**
     * Recursively collects file paths under a directory matching a predicate.
     *
     * @param directory Absolute directory path to traverse.
     * @param matches Predicate evaluated against each file name.
     * @returns Sorted list of matching absolute file paths.
     */
    function collectFiles(directory: string, matches: (filename: string) => boolean): readonly string[] {
        const results: string[] = [];

        for (const entry of readdirSync(directory, { withFileTypes: true })) {
            const fullPath = join(directory, entry.name);

            if (entry.isDirectory()) {
                results.push(...collectFiles(fullPath, matches));
            } else if (entry.isFile() && matches(entry.name)) {
                results.push(fullPath);
            }
        }

        return results.sort();
    }

    /**
     * Extracts the `--schema <name>` argument from a pg-boss npm script command.
     *
     * @param scriptCommand npm script value to inspect.
     * @returns Extracted PostgreSQL schema name.
     * @throws {Error} If the command lacks a valid `--schema` argument.
     */
    function extractPgBossCliSchema(scriptCommand: string): string {
        const [, schema] = /--schema\s+([a-z_][a-z0-9_]*)\b/.exec(scriptCommand) ?? [];

        if (!schema) {
            throw new Error(`Expected "--schema <name>" in pg-boss script: ${scriptCommand}`);
        }

        return schema;
    }

    it('keeps every src/**/*.schema.ts pgSchema aligned with drizzle.config.ts schemaFilter', () => {
        const discoveredSchemas = new Set<string>();

        for (const filePath of collectFiles(srcDir, (name) => name.endsWith('.schema.ts'))) {
            for (const [, schema] of readFileSync(filePath, 'utf8').matchAll(/\bpgSchema\(\s*['"]([^'"]+)['"]\s*\)/g)) {
                if (schema) {
                    discoveredSchemas.add(schema);
                }
            }
        }

        expect(discoveredSchemas.size).toBeGreaterThan(0);

        const { schemaFilter } = drizzleConfig;

        expect([...discoveredSchemas].sort()).toEqual(
            (Array.isArray(schemaFilter) ? schemaFilter : schemaFilter ? [schemaFilter] : [])
                .filter((schema) => schema !== 'public')
                .sort(),
        );
    });

    it('keeps the append-only audit schema aligned with infrastructure/config.json', () => {
        expect(infraConfig.schemas.audit).toBe(auditSchema.schemaName);
    });

    it('keeps replica-closed schemas aligned with idempotency and pgboss', () => {
        expect(new Set(infraConfig.schemas.replica_closed)).toEqual(
            new Set([idempotencySchema.schemaName, infraConfig.schemas.pgboss]),
        );
    });

    it('keeps pg-boss CLI flags and raw SQL job table references aligned with infrastructure/config.json', () => {
        const expectedSchema = infraConfig.schemas.pgboss;

        expect(extractPgBossCliSchema(packageJson.scripts['pg-boss:migrate'])).toBe(expectedSchema);
        expect(extractPgBossCliSchema(packageJson.scripts['pg-boss:doctor'])).toBe(expectedSchema);

        const sqlSchemas = new Set<string>();

        for (const filePath of collectFiles(
            join(srcDir, 'core', 'job-queue'),
            (name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'),
        )) {
            for (const [, schema] of readFileSync(filePath, 'utf8').matchAll(/\bFROM\s+([a-z_][a-z0-9_]*)\.job\b/gi)) {
                if (schema) {
                    sqlSchemas.add(schema);
                }
            }
        }

        expect(sqlSchemas).toEqual(new Set([expectedSchema]));
    });
});
