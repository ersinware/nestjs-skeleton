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
         * Synthetic secret that must stay out of the guard's output.
         */
        SECRET_MARKER = 'PLAN_GUARD_SECRET_SENTINEL_DO_NOT_LOG',
        /**
         * Protected RDS cluster address reused across plan fixtures.
         */
        clusterAddress = 'module.data.aws_rds_cluster.main',
        /**
         * Protected S3 bucket address reused across plan fixtures.
         */
        bucketAddress = 'module.cloudtrail.aws_s3_bucket.cloudtrail';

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
     * Executes the guard CLI directly with optional arguments.
     *
     * @param args CLI arguments passed after the script path.
     * @returns Exit status and captured stdout/stderr streams.
     */
    function runGuard(args: readonly string[]): GuardRunResult {
        const result = spawnSync(resolve(__dirname, 'check-terraform-plan.mjs'), args, {
            env: { PATH: process.env['PATH'] },
            encoding: 'utf8',
        });

        if (result.error) {
            throw result.error;
        }

        return result;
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
                address: clusterAddress,
                actions: ['delete'],
            },
            {
                resourceType: 'aws_rds_cluster_instance',
                address: 'module.data.aws_rds_cluster_instance.writer',
                actions: ['delete', 'create'],
            },
            {
                resourceType: 'aws_db_instance',
                address: 'module.data.aws_db_instance.legacy',
                actions: ['delete'],
            },
            {
                resourceType: 'aws_elasticache_replication_group',
                address: 'module.cache.aws_elasticache_replication_group.sessions',
                actions: ['create', 'delete'],
            },
            {
                resourceType: 'aws_dynamodb_table',
                address: 'module.state.aws_dynamodb_table.locks',
                actions: ['delete'],
            },
            {
                resourceType: 'aws_s3_bucket',
                address: bucketAddress,
                actions: ['delete', 'create'],
            },
            {
                resourceType: 'aws_efs_file_system',
                address: 'module.storage.aws_efs_file_system.shared',
                actions: ['delete'],
            },
            {
                resourceType: 'aws_ecr_repository',
                address: 'module.ecr.aws_ecr_repository.release',
                actions: ['delete'],
            },
            {
                resourceType: 'aws_kms_key',
                address: 'module.security.aws_kms_key.primary',
                actions: ['delete'],
            },
            {
                resourceType: 'aws_secretsmanager_secret',
                address: 'module.secrets.aws_secretsmanager_secret.api',
                actions: ['delete'],
            },
            {
                resourceType: 'aws_ssm_parameter',
                address: 'module.secrets.aws_ssm_parameter.db_url',
                actions: ['delete', 'create'],
            },
            {
                resourceType: 'aws_cloudtrail',
                address: 'module.cloudtrail.aws_cloudtrail.main',
                actions: ['delete'],
            },
        ])(
            'blocks $actions on $resourceType without printing attribute values',
            ({ resourceType, address, actions }) => {
                const result = runGuardWithFile(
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
                expect(result.stderr).toContain('1 destructive action(s) detected on protected stateful resource(s):');
                expect(result.stderr).toContain(address);
                expect(result.stderr).toContain(`type=${resourceType}`);
                expect(result.stderr).toContain(`actions=[${actions.join(', ')}]`);
                expect(result.stderr).not.toContain(SECRET_MARKER);
            },
        );

        it('reports every violating protected resource in a single plan', () => {
            const result = runGuardWithFile(
                buildPlan([
                    {
                        address: clusterAddress,
                        type: 'aws_rds_cluster',
                        change: { actions: ['delete'] },
                    },
                    {
                        address: bucketAddress,
                        type: 'aws_s3_bucket',
                        change: { actions: ['create', 'delete'] },
                    },
                ]),
            );

            expect(result.status).toBe(1);
            expect(result.stderr).toContain('2 destructive action(s) detected on protected stateful resource(s):');
            expect(result.stderr).toContain(clusterAddress);
            expect(result.stderr).toContain(bucketAddress);
        });
    });

    describe('allowed plan changes', () => {
        it('allows non-destructive actions on protected stateful resources', () => {
            const result = runGuardWithFile(
                buildPlan([
                    {
                        address: bucketAddress,
                        type: 'aws_s3_bucket',
                        change: { actions: ['create'], after: { secret: SECRET_MARKER } },
                    },
                    {
                        address: clusterAddress,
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
            expect(result.stdout).toContain('Inspected 4 resource change(s)');
            expect(result.stdout).not.toContain(SECRET_MARKER);
        });

        it('allows delete and replacement actions on unprotected stateless resources', () => {
            const result = runGuardWithFile(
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
            expect(result.stdout).toContain('Inspected 2 resource change(s)');
        });
    });

    describe('fail-closed input validation', () => {
        it.each([
            {
                label: 'malformed JSON',
                payload: `{"resource_changes": [broken ${SECRET_MARKER}`,
                expectedMessage: 'Malformed JSON',
            },
            {
                label: 'empty input',
                payload: '   \n\t  ',
                expectedMessage: 'is empty.',
            },
            {
                label: 'non-object JSON root',
                payload: '[]',
                expectedMessage: 'Plan JSON root must be a JSON object.',
            },
            {
                label: 'missing resource_changes',
                payload: JSON.stringify({ format_version: '1.2' }),
                expectedMessage: "missing required 'resource_changes' list.",
            },
            {
                label: 'non-array resource_changes',
                payload: JSON.stringify({ resource_changes: {} }),
                expectedMessage: "'resource_changes' must be a JSON list.",
            },
            {
                label: 'malformed actions field',
                payload: JSON.stringify({
                    resource_changes: [
                        { address: 'aws_s3_bucket.x', type: 'aws_s3_bucket', change: { actions: 'delete' } },
                    ],
                }),
                expectedMessage: 'change.actions must be a list of strings.',
            },
        ])('exits with code 2 on $label without echoing raw input', ({ payload, expectedMessage }) => {
            const result = runGuardWithFile(payload);

            expect(result.status).toBe(2);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain(expectedMessage);
            expect(result.stderr).not.toContain(SECRET_MARKER);
        });

        it('exits with code 2 when the plan file cannot be read', () => {
            const result = runGuard(['/nonexistent/path/to/plan.json']);

            expect(result.status).toBe(2);
            expect(result.stderr).toContain('Failed to read plan file');
        });

        it.each([
            { label: 'no arguments', args: [] },
            { label: 'blank path argument', args: ['   '] },
            { label: 'extra CLI arguments', args: ['plan-a.json', 'plan-b.json'] },
        ])('exits with code 2 when given $label', ({ args }) => {
            const result = runGuard(args);

            expect(result.status).toBe(2);
            expect(result.stderr).toContain('Expected exactly one argument: <plan.json>.');
        });
    });
});
