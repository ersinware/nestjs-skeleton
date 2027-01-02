# PostgreSQL bootstrap and migrations

Local development and CI run `npm run db:migrate` directly against their own PostgreSQL instances. Production AWS separates one-time role bootstrap (`db-bootstrap`) from per-release migrations and schema-level grants (`migration`).

## First AWS deployment

1. **Apply `bootstrap` and `foundation` from your workstation.** Use the CI-verified `main` commit and your AWS operator profile. `bootstrap` provisions the isolated `ecs-db-bootstrap-execution` IAM role (excluded from GitHub Actions `iam:PassRole` and `ecs:RunTask`). `foundation` provisions the RDS Multi-AZ PostgreSQL cluster, SSM connection URLs, ECR `migration` and `fluent-bit` images, and both the `nestjs-skeleton-production-db-bootstrap` and `nestjs-skeleton-production-migration` ECS task definitions.

2. **Run the `db-bootstrap` ECS task (operator-only, idempotent).** Start `nestjs-skeleton-production-db-bootstrap` in the production ECS cluster using the private ECS subnets, the `ecs-migration-sg` security group, and `assignPublicIp=DISABLED`. The task reuses the `migration` ECR image with `command = ["npm", "run", "db:bootstrap"]` (`infrastructure/script/db/bootstrap-db-roles.mjs`). ECS injects the master password and role URLs directly from SSM; the script creates or updates `app_migration`, `app_runtime`, and `app_replica` with `scram-sha-256` passwords, revokes `PUBLIC` database/schema privileges, and restricts default routine privileges on `app_migration`. Wait for the task to stop and confirm `exitCode = 0`.

3. **Run the `migration` ECS task (or trigger `deploy.yml`).** The `migration` container runs `npm run db:migrate && npm run db:grants:apply`:
    - `npm run db:migrate` runs Drizzle migrations, pg-boss migrations, and queue provisioning as `app_migration`.
    - `npm run db:grants:apply` (`infrastructure/script/db/apply-db-grants.mjs`) verifies that `app_runtime` and `app_replica` exist (failing closed with exit code `1` if either is missing) and applies schema-level `REVOKE`/`GRANT` rules in a single transaction across all non-system schemas owned by `app_migration`:
        - **System / internal schemas (`public`, `drizzle`, `pg_*`, `information_schema`):** no runtime or replica grants.
        - **Application schemas (`admin`, `user`, and any future app schema):** `app_runtime` receives `USAGE`, DML (`SELECT, INSERT, UPDATE, DELETE`), and sequence `USAGE, SELECT`; `app_replica` receives `USAGE` and `SELECT`.
        - **`audit` schema (append-only):** `app_runtime` receives `USAGE`, `SELECT, INSERT`, and sequence `USAGE, SELECT` (`UPDATE`, `DELETE`, `TRUNCATE` are explicitly revoked); `app_replica` receives `USAGE` and `SELECT`.
        - **`pgboss` and `idempotency` schemas:** `app_runtime` receives `USAGE`, DML, sequence `USAGE, SELECT`, and `EXECUTE` on `pgboss` routines; `app_replica` privileges are explicitly revoked.

4. **Deploy the API service via GitHub Actions.** Running `.github/workflows/deploy.yml` on `main` applies `service`, runs the `migration` ECS task (`exitCode = 0` required), rolls out the API service, and verifies ECS and ALB health.

## Subsequent releases

Every production release following successful `main` CI runs the `migration` ECS task serially as `app_migration` (after verifying no previous migration task is still running). Drizzle applies pending migrations, pg-boss applies schema migrations and queue provisioning, and `npm run db:grants:apply` idempotently reconciles schema-level grants before the API rollout starts. Because grants are managed at schema level rather than per table or column, adding new tables, columns, or application schemas requires no manual SQL grant maintenance.

## Break-glass DBA access

AWS CloudShell in the RDS VPC (`cloudshell-operator-sg`) is retained exclusively for emergency diagnostics and recovery (not routine deployments). If pg-boss reports failed index builds after recording the schema version, complete the SQL from the error output under `app_migration` before retrying. Use `npm run pg-boss:doctor` from the migration image with `PGBOSS_DATABASE_URL` set to the writer to diagnose schema drift.
