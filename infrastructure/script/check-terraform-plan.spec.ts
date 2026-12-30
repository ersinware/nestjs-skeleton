/**
 * @file check-terraform-plan.spec.ts
 * @description Verifies destructive-change blocking, fail-closed validation, and secret non-leakage in check-terraform-plan.mjs.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('check-terraform-plan.mjs', () => {
    /**
     * Minimal Terraform plan resource change entry used by synthetic fixtures.
     */
    type PlanResourceChange = {
        /**
         * Terraform resource address.
         */
        readonly address: string;

        /**
         * Terraform resource type.
         */
        readonly type: string;

        /**
         * Planned action metadata and optional attribute snapshots.
         */
        readonly change: {
            /**
             * Planned Terraform actions.
             */
            readonly actions: readonly string[];

            /**
             * Optional prior attribute snapshot to verify non-leakage.
             */
            readonly before?: Readonly<Record<string, unknown>> | null;

            /**
             * Optional planned attribute snapshot to verify non-leakage.
             */
            readonly after?: Readonly<Record<string, unknown>> | null;
        };
    };

    /**
     * Captured CLI execution outcome for assertions.
     */
    type GuardRunResult = {
        /**
         * Process exit code returned by the guard script.
         */
        readonly status: number | null;

        /**
         * Captured standard output text.
         */
        readonly stdout: string;

        /**
         * Captured standard error text.
         */
        readonly stderr: string;
    };

    const /**
         * Absolute path to the executable plan-guard CLI under test.
         */
        SCRIPT_PATH = resolve(__dirname, 'check-terraform-plan.mjs'),
        /**
         * Sentinel value placed inside attribute snapshots and raw inputs to prove no leakage.
         */
        SECRET_MARKER = 'PLAN_GUARD_SECRET_SENTINEL_DO_NOT_LOG';

    /**
     * Serializes a synthetic Terraform plan JSON payload.
     *
     * @param resourceChanges Resource change entries to embed in the plan.
     * @returns Serialized Terraform plan JSON string.
     */
    function buildPlan(resourceChanges: readonly PlanResourceChange[]): string {
        return JSON.stringify({
            format_version: '1.2',
            resource_changes: resourceChanges,
        });
    }

    /**
     * Executes the guard CLI directly with optional arguments and stdin payload.
     *
     * @param args CLI arguments passed after the script path.
     * @param input Optional text piped to stdin.
     * @returns Exit status and captured stdout/stderr streams.
     */
    function runGuard(args: readonly string[], input?: string): GuardRunResult {
        const result = spawnSync(SCRIPT_PATH, args, {
            encoding: 'utf8',
            ...(input !== undefined ? { input } : {}),
        });

        return {
            status: result.status,
            stdout: result.stdout ?? '',
            stderr: result.stderr ?? '',
        };
    }

    /**
     * Writes a payload to a temporary plan file, runs the guard against it, and removes the directory.
     *
     * @param payload Raw text to write into the temporary plan file.
     * @returns Exit status and captured stdout/stderr streams.
     */
    function runGuardWithFile(payload: string): GuardRunResult {
        const tempDirectory = mkdtempSync(join(tmpdir(), 'check-terraform-plan-'));

        try {
            const planFile = join(tempDirectory, 'plan.json');

            writeFileSync(planFile, payload, 'utf8');

            return runGuard([planFile]);
        } finally {
            rmSync(tempDirectory, { recursive: true, force: true });
        }
    }

    describe('protected stateful resource blocking', () => {
        it.each([
            {
                resourceType: 'aws_rds_cluster',
                address: 'module.data.aws_rds_cluster.main',
                actions: ['delete'],
            },
            {
                resourceType: 'aws_rds_cluster_instance',
                address: 'module.data.aws_rds_cluster_instance.writer',
                actions: ['delete', 'create'],
            },
            {
                resourceType: 'aws_elasticache_replication_group',
                address: 'module.cache.aws_elasticache_replication_group.sessions',
                actions: ['create', 'delete'],
            },
            {
                resourceType: 'aws_s3_bucket',
                address: 'module.cloudtrail.aws_s3_bucket.cloudtrail',
                actions: ['delete', 'create'],
            },
        ])(
            'blocks $actions on $resourceType without printing attribute values',
            ({ resourceType, address, actions }) => {
                const result = runGuard(
                    [],
                    buildPlan([
                        {
                            address,
                            type: resourceType,
                            change: {
                                actions,
                                before: { password: SECRET_MARKER },
                                after: { password: SECRET_MARKER },
                            },
                        },
                    ]),
                );

                expect(result.status).toBe(1);
                expect(result.stdout).toBe('');
                expect(result.stderr).toContain('BLOCKED: 1 destructive action(s)');
                expect(result.stderr).toContain(address);
                expect(result.stderr).toContain(`type=${resourceType}`);
                expect(result.stderr).toContain(`actions=[${actions.join(', ')}]`);
                expect(result.stderr).not.toContain(SECRET_MARKER);
            },
        );

        it('reports every violating protected resource in a single plan', () => {
            const result = runGuard(
                [],
                buildPlan([
                    {
                        address: 'module.data.aws_rds_cluster.main',
                        type: 'aws_rds_cluster',
                        change: { actions: ['delete'] },
                    },
                    {
                        address: 'module.cloudtrail.aws_s3_bucket.cloudtrail',
                        type: 'aws_s3_bucket',
                        change: { actions: ['create', 'delete'] },
                    },
                ]),
            );

            expect(result.status).toBe(1);
            expect(result.stderr).toContain('BLOCKED: 2 destructive action(s)');
            expect(result.stderr).toContain('module.data.aws_rds_cluster.main');
            expect(result.stderr).toContain('module.cloudtrail.aws_s3_bucket.cloudtrail');
        });
    });

    describe('input modes', () => {
        const destructivePlan = buildPlan([
            {
                address: 'module.data.aws_rds_cluster.main',
                type: 'aws_rds_cluster',
                change: { actions: ['delete'] },
            },
        ]);

        it('reads plan JSON from stdin when no path argument is provided', () => {
            const result = runGuard([], destructivePlan);

            expect(result.status).toBe(1);
            expect(result.stderr).toContain('module.data.aws_rds_cluster.main');
        });

        it('reads plan JSON from stdin when "-" is passed as the path argument', () => {
            const result = runGuard(['-'], destructivePlan);

            expect(result.status).toBe(1);
            expect(result.stderr).toContain('module.data.aws_rds_cluster.main');
        });

        it('reads plan JSON from a file path argument', () => {
            const result = runGuardWithFile(destructivePlan);

            expect(result.status).toBe(1);
            expect(result.stderr).toContain('module.data.aws_rds_cluster.main');
        });
    });

    describe('allowed plan changes', () => {
        it('allows non-destructive actions on protected stateful resources', () => {
            const result = runGuardWithFile(
                buildPlan([
                    {
                        address: 'module.cloudtrail.aws_s3_bucket.cloudtrail',
                        type: 'aws_s3_bucket',
                        change: { actions: ['create'], after: { secret: SECRET_MARKER } },
                    },
                    {
                        address: 'module.data.aws_rds_cluster.main',
                        type: 'aws_rds_cluster',
                        change: {
                            actions: ['update'],
                            before: { secret: SECRET_MARKER },
                            after: { secret: SECRET_MARKER },
                        },
                    },
                    {
                        address: 'module.data.aws_rds_cluster_instance.writer',
                        type: 'aws_rds_cluster_instance',
                        change: { actions: ['no-op'] },
                    },
                    {
                        address: 'module.cache.aws_elasticache_replication_group.sessions',
                        type: 'aws_elasticache_replication_group',
                        change: { actions: ['read'] },
                    },
                ]),
            );

            expect(result.status).toBe(0);
            expect(result.stderr).toBe('');
            expect(result.stdout).toContain('OK: inspected 4 resource change(s)');
            expect(result.stdout).not.toContain(SECRET_MARKER);
        });

        it('allows delete and replacement actions on unprotected stateless resources', () => {
            const result = runGuard(
                [],
                buildPlan([
                    {
                        address: 'module.service.aws_ecs_task_definition.api',
                        type: 'aws_ecs_task_definition',
                        change: { actions: ['delete'] },
                    },
                    {
                        address: 'module.network.aws_vpc_security_group_egress_rule.ecs_api_to_https',
                        type: 'aws_vpc_security_group_egress_rule',
                        change: { actions: ['delete', 'create'] },
                    },
                ]),
            );

            expect(result.status).toBe(0);
            expect(result.stderr).toBe('');
            expect(result.stdout).toContain('OK: inspected 2 resource change(s)');
        });
    });

    describe('fail-closed input validation', () => {
        it.each([
            { label: 'malformed JSON', payload: `{"resource_changes": [broken ${SECRET_MARKER}` },
            { label: 'empty input', payload: '   \n\t  ' },
            { label: 'non-object JSON root', payload: '[]' },
            { label: 'missing resource_changes', payload: JSON.stringify({ format_version: '1.2' }) },
            { label: 'non-array resource_changes', payload: JSON.stringify({ resource_changes: {} }) },
            {
                label: 'malformed actions field',
                payload: JSON.stringify({
                    resource_changes: [
                        { address: 'aws_s3_bucket.x', type: 'aws_s3_bucket', change: { actions: 'delete' } },
                    ],
                }),
            },
        ])('exits with code 2 on $label without echoing raw input', ({ payload }) => {
            const result = runGuard([], payload);

            expect(result.status).toBe(2);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain('ERROR:');
            expect(result.stderr).not.toContain(SECRET_MARKER);
        });

        it('exits with code 2 when given malformed JSON in a file without echoing raw input', () => {
            const result = runGuardWithFile(`{"resource_changes": [broken ${SECRET_MARKER}`);

            expect(result.status).toBe(2);
            expect(result.stderr).toContain('Malformed JSON');
            expect(result.stderr).not.toContain(SECRET_MARKER);
        });

        it('exits with code 2 when the plan file cannot be read', () => {
            const result = runGuard(['/nonexistent/path/to/plan.json']);

            expect(result.status).toBe(2);
            expect(result.stderr).toContain('Failed to read plan file');
        });

        it('exits with code 2 when extra CLI arguments are provided', () => {
            const result = runGuard(['plan-a.json', 'plan-b.json']);

            expect(result.status).toBe(2);
            expect(result.stderr).toContain('Usage:');
        });
    });
});
