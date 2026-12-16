# PostgreSQL bootstrap and migrations

The AWS steps below describe the planned Terraform/Terragrunt and GitHub Actions deployment. Local development and CI run migrations directly against their own PostgreSQL instances.

## First AWS deployment

1. **Prepare the first release from your workstation.** Use the CI-verified `main` commit and your AWS setup profile. Apply Terragrunt/Terraform bootstrap (with S3 remote state), then apply foundation. Foundation provisions the persistent RDS database and role URLs in SSM. Terraform invokes the build step to publish the ARM64 migration and Fluent Bit images to ECR, then registers the first ECS Migration task revision with both digests.

2. **Connect to the writer.** Open [AWS CloudShell in the RDS VPC](https://docs.aws.amazon.com/cloudshell/latest/userguide/using-cshell-in-vpc.html) from the AWS console using the authorized operator security group. Use a private subnet with NAT access if you need to install the PostgreSQL client. Connect as the database owner with role creation privileges.

    ```sh
    psql -h 'writer-endpoint' -d 'application-database' -U 'rds-admin' -W
    ```

3. **Create the roles and set their passwords.** Confirm the target database and that any existing roles with the same names belong to this application. Paste the full contents of [01-before-migration.sql](01-before-migration.sql) into the `psql` prompt and confirm that the transaction commits. Enter the password from each role's SSM connection URL at the corresponding interactive prompt. On a retry, set passwords only for roles that still need one.

    ```sql
    SET password_encryption = 'scram-sha-256';
    \password app_migration
    \password app_runtime
    \password app_replica
    ```

4. **Run the Migration task.** In ECS, select the release revision under **Task definitions** and choose **Run task** in the production cluster with the private ECS subnets and Migration security group. ECS injects the writer URL for `app_migration` as `DATABASE_URL`. The container runs `npm run db:migrate:init` to apply Drizzle and pg-boss migrations and provision application queues. Wait for the task to stop and confirm that the Migration container exited with code `0`.

5. **Grant access to the migrated objects.** Return to the writer's administrative `psql` session. Paste the full contents of [02-after-migration.sql](02-after-migration.sql) and confirm that the transaction commits. This grants access to the schemas, tables, columns, and routines created by the migration and sets the default permissions for future audit tables.

6. **Verify database access.** Verify writer access as `app_runtime`, including application transactions and pg-boss operations. If a reader is configured, verify the required read-only projections as `app_replica` on the reader endpoint. The admin projection requires read access to `admin.admin.password` to evaluate `password IS NOT NULL`.

7. **Start the first API deployment from GitHub Actions.** Select **Deployment → Run workflow** on `main` and choose the first-release mode after the grants are verified. The workflow requires the same commit and a successful first Migration task. It reuses that result and the Fluent Bit digest, publishes the API and Collector images, applies the service infrastructure against the existing RDS database, and verifies ECS and ALB health.

## Subsequent releases

After the first successful API deployment, every production deployment following successful `main` CI reuses existing release image digests or publishes missing images. The workflow runs `npm run db:migrate:init` in ECS as `app_migration` on every deployment, including releases with no migration file changes. Drizzle applies pending migrations according to the database history, then pg-boss migrations and queue provisioning run. The API rollout requires migration exit code `0`. Reuse the existing roles and review grants when database objects change or pg-boss is upgraded. When a release needs new grants, the operator applies and verifies them on the writer before rollout.

If pg-boss reports failed index builds after recording the schema version, complete the SQL from the error output before retrying. Use `npm run pg-boss:doctor` from the migration image with `PGBOSS_DATABASE_URL` set to the writer to diagnose schema drift.
