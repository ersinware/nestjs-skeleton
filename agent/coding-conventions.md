# Coding Conventions

- Before implementing, inspect analogous code and follow established structure, naming, and style; diverge only when requirements differ.
- Always use braces for control-flow bodies.

## JSDoc

- Use multiline JSDoc. Files start with matching `@file` and `@description`. Classes, interfaces, constructors, methods, functions, and variables/fields declared outside function or method bodies (including variables declared directly inside `describe` blocks) require purpose/rationale JSDoc; omit JSDoc on variables declared inside other function, method, or test bodies.
- Separate summaries from tags with an empty ` *` line. Comments explain current rationale briefly; do not add filler, history, or code narration.
- Document every property of named interfaces/types, including nested objects and union variants. Inline parameter types and temporary local types are exempt.
- For inline object parameters, document fields with `@param name.field`, omit the parent `@param name`, and use a descriptive name for destructured parameters. Do not add field JSDoc inside inline parameter types.
- Do not add JSDoc to inline callbacks; when non-obvious callback logic needs explanation, use a brief ordinary comment.
- DI-token JSDoc links to the represented contract, behavior, or client with `{@link ...}`.
- Document expected failures with `@throws {ExceptionType}` on the contract declaration when one exists; do not repeat them in its implementations. If no contract declaration exists, document them on the implementation callable that owns the behavior. Include taxonomy exceptions, health/cleaner failures, and caller-handled library failures; omit universal unexpected errors.
- Document every parameter with `@param` without repeating TypeScript type syntax. Use `@returns` for non-`void` results, including factories; omit it for `void` / `Promise<void>`.

## Types, Signatures & Variables

- Use `interface` for behavior contracts; use `type` for data shapes and type composition.
- Data-shape properties, exposed collection views, and non-mutated local/module-level objects, arrays, and collections are `readonly` (`as const`, `readonly T[]`, `ReadonlySet`, `ReadonlyMap`) unless their owner intentionally mutates them or a consumer contract requires mutability.
- Validate external input and invariants, not guarantees already provided by TypeScript for typed internal values.
- Give class members the narrowest visibility: `private` for implementation details, `protected` only for subclass contracts, and public only for consumers/framework contracts. Constructor-only values stay plain parameters; retained dependencies are `private readonly`; retained public command/query data is `readonly`.
- Respect `exactOptionalPropertyTypes`: use `?: X`, never `?: X | undefined`; omit absent keys instead of assigning `undefined`. Check absence explicitly when falsy values are valid. For `unknown`, use an explicit boolean check before spreading. Drizzle update-set column exclusion is the intentional exception (`id: undefined`, `createdAt: undefined`).
- Explicitly type function/method returns except implementation `void` / `Promise<void>`; interface returns are always explicit.
- Use `satisfies` only when it adds a contract check that the surrounding type does not provide. Check standalone fixtures or maps, values passed to loosely typed APIs, and partial objects before a cast. A parameter type, annotation, or explicit generic that already enforces the same contract is sufficient.
- Exhaust enum/union decisions: switch defaults use a local `never` guard that throws `SystemException`; exhaustive maps use `satisfies Record<Enum, T>`. Use a ternary to branch on an enum/union member only when the discriminant type has exactly two members.
- Used once → inline; reused → named variable, unless each use requires a fresh read.
- Declare local variables close to their first use. Defer external reads and other work until prerequisite actions and checks have succeeded. Read state before an operation only when its earlier value is needed for a decision or comparison.
- Group consecutive local declarations of the same kind (`const` or `let`) into one declaration with comma-separated declarators.
- For diagnostic class names, use `this.constructor.name` for the current instance, `instance.constructor.name` for another instance, `ClassName.name` when no instance exists, and the file name (e.g. `'login.util.ts'`) for standalone functions or CLI scripts without an owning class.

## Environment & Configuration

- Numeric application duration environment values use seconds and convert at library boundaries; string TTLs require explicit `s`/`m`/`h`/`d` suffixes.
- `EnvironmentVariables` owns application environment validation and conversion. Use explicit number/boolean conversion, keep implicit conversion disabled, preserve intentional empty values, match consumer constraints, allow fractional durations where supported, and enforce technical bounds rather than arbitrary capacity caps.
- Keep application environment keys in the same order across `.env` files, `ENV`, and `EnvironmentVariables`.
- When adding, renaming, or removing an `ENV` / `EnvironmentVariables` key, update its production ECS API wiring in the owning source (non-secret `api-env.hcl`, resource-derived Terraform env, or SSM `infrastructure/ssm-parameters.json`) alongside `.env.example` and `.env.test`.
- Read application configuration through `ConfigService` + `ENV`: typed `getOrThrow` for required values and `get` for optional values. Optional environment fields use `?:` + `@IsOptional()`; when empty means unset, normalize with `@Transform(emptyToUndefined)` and account for raw `''` fallback in pre-validation readers.
- Within a provider, read configuration keys used at multiple code sites once into constructor-initialized `private readonly` fields.
- Direct `process.env` reads are limited to pre-DI instrumentation/tracing, `core/config` pre-DI helpers (env-file and trust-proxy), and standalone CLI entrypoints. Keep bootstrap reads fail-safe without duplicating boot validation; fail fast when a standalone CLI requires the value.

## Route Constants

- Keep reused route/path fragments with their owner ([Placement & Naming](architecture.md#placement--naming)).
- `core/config` owns application-wide/version/health/docs fragments needed by composition-root and core consumers. Keep route-parameter constants beside the DTO they describe. When a constant names a DTO property, bind it with `satisfies keyof <Dto>` so renaming the property fails at compile time.

## Terraform & Terragrunt

- Give constants that must change together one source at the narrowest scope covering all consumers. Ask whether changing one value alone would break another use. Keep independently changeable values separate even when equal (e.g. ECS service name and task family).
- Bind identifiers shared across application code (`src/`), infrastructure scripts (`infrastructure/script/**/*.mjs`), and Terraform/Terragrunt (`*.tf`/`*.hcl`)—such as environment variable names, database role names, schema names, and SSM paths—to one machine-readable contract; where direct import is not possible across boundaries, verify parity with an automated test so renames fail in CI instead of silently at runtime.
- Place values by ownership and scope (never hardcode or commit account IDs, account-specific ARNs, or real `.env` files; pair every gitignored `infrastructure/environments/<env>/.env` with a tracked `.env.example`):
    - `infrastructure/environments/<env>/.env` + `get_env`: environment-specific, operator-owned, and deployment-time values (account ID, region, domains, external IDs, `RELEASE_SHA`, provider tokens) sourced locally and supplied via GitHub Actions `vars`/`secrets` in CI.
    - `api-env.hcl`: static non-secret API runtime env map keyed by exact `EnvironmentVariables` names; pass as one typed `api_env` `object` variable (secrets stay in SSM, resource-derived values in Terraform) and keep all `REDIS_*_PORT` values aligned with the shared Valkey security-group port.
    - `infrastructure/config.json`: single source of truth for shared infrastructure identifiers consumed across HCL, workflows, and scripts (e.g. database role names, schema classifications, and release image types); never duplicate them across files.
    - `infrastructure/ssm-parameters.json`: single source of truth for SSM parameter keys and path suffixes; never duplicate SSM paths across HCL or scripts.
    - `infrastructure/root.hcl` (`locals`): define constants required by multiple layers once and pass them through each consuming layer’s `inputs`. Keep single-layer values out of `root.hcl`. For values shared by submodules in one layer, use layer settings or `locals` in the nearest common parent module.
    - `<layer>/terragrunt.hcl` (`inputs`): non-sensitive layer settings and wiring; pass only inputs declared by the target module.
- Reserve Terraform `variable` blocks for external inputs, caller-chosen settings, and shared values supplied by a parent scope. Omit unused variables and keep internal constants out of the module interface. Required variables omit `default` and enforce strict `validation` in the owning module (do not duplicate pass-through validations in root composition layers); only genuinely optional variables use `default = null`. Propagate `sensitive = true` throughout the module chain for sensitive inputs and outputs.
- Declare Terraform `output` blocks only when actively consumed by a parent module, Terragrunt hook, or automation script; omit speculative outputs and unused `outputs.tf` files until needed.
- Within a module, define values that must change together in `locals` at the top of the consuming file or in `locals.tf` for multi-file use. Inline single-use expressions and independent structural literals.
- Group and order Terragrunt `inputs`, `locals`, Terraform `variables.tf`, `outputs.tf`, and `module` call arguments by domain/submodule rather than by value source: place shared identity inputs first (`account`, `project`, `environment`, `aws_region`), separate logical groups with a blank line and a short `# <Group>` comment, and mirror the relative order of shared values across `infrastructure/root.hcl`, `<layer>/terragrunt.hcl`, root `variables.tf`, `main.tf` module calls, submodule `variables.tf`, and `outputs.tf`.
- Name AWS resources `<project>-<environment>-<resource>` and keep generated provider `default_tags` limited to `Project` and `Environment`.
- Omit the resource type from local Terraform identifiers (e.g., `aws_iam_role.ecs_execution`, not `ecs_execution_role`).
- Disambiguate IAM policy identifiers by role: suffix `data "aws_iam_policy_document"` trust policies with `*_trust_policy`, permission policies with `*_permissions_policy`, and inline `aws_iam_role_policy` resources with `*_permissions`.
- Define security group rules exclusively with standalone `aws_vpc_security_group_ingress_rule` and `aws_vpc_security_group_egress_rule` resources (never inline `ingress`/`egress` blocks on `aws_security_group`) so cross-layer rules do not conflict; security groups with explicit egress that resolve DNS must allow UDP/TCP `53` to the VPC DNS resolver (`cidrhost(var.vpc_cidr, 2)/32`).
- Write infrastructure automation scripts with logic, parsing, or AWS/database orchestration under `infrastructure/script/` as executable Node.js `.mjs` CLIs paired with co-located Vitest `*.spec.ts` tests (zero-dependency for host/CI hooks; existing runtime dependencies only for container-executed scripts). Reserve `.sh` scripts (`#!/usr/bin/env bash`, `set -euo pipefail`) for straightforward CI CLI glue.
