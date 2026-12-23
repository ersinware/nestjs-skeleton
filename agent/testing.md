# Testing Rules

## General Rules

### Test Selection & Levels

- Use the unit suite for meaningful behavior that can be verified without starting the full Nest application or external services. A single behavior may span multiple production files, a `TestingModule`, or real libraries and configuration. Test those interactions in the unit suite whenever it can preserve the guarantee.
- Use E2E tests for HTTP contracts, production request-pipeline behavior, and guarantees that require real infrastructure. Use real HTTP for API tests; when HTTP is irrelevant to the guarantee, exercise the production port or adapter directly.
- When correctness depends on distributed coordination, transactions, retries, idempotency, locking, or provider semantics, do not replace the mechanism with a mock that removes the property being tested.

### Production Fidelity

- Use the actual production class or function. Never recreate production logic in tests or substitute a test-only application for the production application.
- Contract tests load the compiled application. Ensure test support resolves application imports to that same build so provider and module identities match.
- Any bootstrapped test application must preserve the shared production application configuration and the request-path behavior under test. Do not omit or change routing, versioning, hooks, middleware, guards, auth-policy validation, or health/readiness behavior when they can affect the result.
- `NODE_ENV=test` skips initial root provisioning; provisioning scenarios override `NODE_ENV` and supply a scenario-owned `INITIAL_ROOT_EMAIL` per test instance.
- Do not weaken production security rules, limits, or invariants to make tests easier to pass. Resolve test collisions with test-owned data, identities, and isolated namespaces instead.

### Isolation & Determinism

- Test outcomes must be independent of execution order. Isolate external state per test or run and clean up owned resources even when assertions fail.
- Use `createTestModule` for Nest setup. Import `createTestConfigModule` when an isolated module needs application configuration. Reuse the validated test environment defaults and override only values the scenario needs to change.
- When tests share module setup, create a fresh module in `beforeEach` and close it in `afterEach`, even if later setup fails. Use `finally` to close resources opened in a test body.
- Never depend on development data, shared non-test infrastructure, or another test's leftovers. Tests that verify shared state across multiple application instances must intentionally use the same isolated test namespace; unrelated tests must use separate namespaces.
- Use Vitest. Unit and E2E configs enable `restoreMocks` and `clearMocks`; do not duplicate automatic cleanup. `clearMocks` clears call history, not implementations; use targeted reset/restoration when needed. Do not enable blanket `resetMocks`.
- Await asynchronous work explicitly; avoid arbitrary sleeps and real credentials. Restore environment changes, fake timers, spies, and other resources not covered by automatic cleanup, even on failure.

### Type Safety & Code Quality

- Follow [Coding Conventions](coding-conventions.md#coding-conventions), including naming, JSDoc, types, and return signatures. Keep test code subject to type checking and applicable lint/import rules.
- Declare test-only type aliases in the narrowest scope that contains their uses. Keep aliases used by one test group in its `describe` block.
- Type mocks against production contracts and method signatures. Apply the [`satisfies` rule](coding-conventions.md#types-signatures--variables) to mocks and fixtures. Avoid `any` and unsafe casts; allow the smallest necessary cast at framework boundaries that cannot be represented accurately by a partial mock.

### Test Data & Helpers

- Use existing semantic constants and enums instead of unexplained magic values. Keep clear scenario-local literals inline; name reused values when they represent the same test concept. Do not introduce global constants merely to remove literals. Keep expected contract values independent of the implementation when sharing a production constant would conceal a regression.
- Keep helpers and fixtures local until genuine reuse justifies shared test support. Factories must return fresh instances, with valid defaults and explicit overrides where useful. Do not duplicate production logic or hide important assertions in helpers.
- Register test-owned Nest providers explicitly. Override only providers already registered in the module graph.

### Assertions

- Test observable behavior and contract-relevant effects. Assert internal calls, argument details, counts, or ordering only when correctness depends on them.
- On failure paths, assert the important effects that must not occur, especially persistence, audit, delivery, external effects, and downstream command execution.
- Assert values, response shape, and relevant side effects. Use `toBe` for primitive/reference equality, structural matchers for data, and partial matching only when omitted fields are irrelevant. Prefer explicit assertions over broad snapshots or permissive matchers that hide relevant regressions.
- Do not add definition-only tests or runtime type checks merely to repeat TypeScript guarantees. Assert runtime identity/type when it is observable contract behavior.

### Test Structure

- Group tests by the unit, endpoint, workflow, or integration guarantee and meaningful behavior using `describe` and `it`. Write English, behavior-oriented test names. Use Arrange–Act–Assert, separated by whitespace where useful; phase comments are optional.
- Verify one coherent behavior per test, with as many assertions as its contract requires. Use `it.each` for equivalent scenarios with varying inputs or expectations. Avoid conditional assertions and unnecessary loops or nesting.

### Placement & Architectural Boundaries

- Keep unit-suite `*.spec.ts` files next to the code or configuration they test. Reserve `test/` for the E2E suite, contract tests, and shared test-support code.
- Follow the import conventions in [Architecture](architecture.md#layer-isolation). Test code may reach concrete implementations, internal ports/writers, schemas, or infrastructure clients only to test the targeted contract or for setup, independent observation, fault injection, or cleanup. Do not bypass the architectural boundary whose behavior is being verified; production code must not import test code.
- Specs are entry points and must not be imported.

## Unit Tests

### What to Test

- Select units by behavior and risk, not file count, size, suffix, or coverage. Test domain invariants, application decisions, security decisions, error handling, and meaningful transformations or calculations at the unit level when isolation preserves their guarantees.
- Do not write dedicated unit tests for declaration-only interfaces, types, enums, constants, barrels, data-only DTOs, trivial accessors, straightforward delegation/mapping, or wiring without independent behavior. Test simple code when it owns a meaningful contract or invariant; verify framework wiring and integration guarantees at the appropriate layer.
- Add DTO-level unit tests when the DTO owns custom transformation or other independently meaningful logic.

### Construction & Setup

- Test behavior through public contracts. Test a private method directly only when meaningful behavior cannot be verified reasonably through the public contract and extracting it into a separate unit is not justified. Document the reason without widening production visibility. Instantiate directly unless Nest DI or framework-managed behavior is relevant.
- Create a fresh unit instance per test. Use `beforeEach` for shared setup and the test body for scenario-specific setup.
- Use `beforeAll` only for immutable or safely managed shared setup. Unit tests must not use live databases, Redis, networks, or external services.

### Mock Management

- Mock only dependencies outside the unit boundary. Prefer injected mocks over module replacement (`vi.mock`); use module mocking only when necessary to isolate the boundary.
- Keep mocks at the narrowest useful scope: test-specific behavior in the test, group-specific setup in its `describe`, and common dependencies in the file's setup. Do not install global mocks by default or share mutable mock instances across tests or files.
- Create fresh mutable mocks per test. Initialize shared mocks in `beforeEach` and scenario-specific mocks in the test body. Do not rely on call-history cleanup to isolate changed behavior.

### Isolation & Execution

- Use deterministic data and controlled time; avoid unseeded randomness.
- Run unit test files in parallel and test cases within each file sequentially.

## E2E Tests

### What to Test

- Test every production HTTP endpoint across all behaviorally distinct scenarios: success, valid/invalid payloads, required/optional fields, boundary values, authentication, authorization, relevant headers, failures, and retry/concurrency behavior where applicable. Include persistence, audit, jobs, and external effects when they form part of the contract.
- Test core capabilities and cross-module workflows separately when they own independent integration guarantees.
- Do not mirror every source file or repeat unit-level scenarios without an additional integration guarantee. Test each distinct guarantee at the boundary that owns it; endpoint tests must still verify their own contract and wiring.

### Application & Lifecycle

- Call `TestApp.registerForSuite()` once per E2E file that starts the full application. It resets shared state before each scenario, opens a fresh app, and closes it after the scenario hooks even if the test fails.
- Use the production `AppModule`, Fastify adapter, and shared application bootstrap for HTTP E2E tests.
- Use `TestApp.startSecondApp()` only while the primary app is running.
- Prefer production endpoints. Test-only controllers may trigger technical/framework behavior that cannot reasonably be exercised through existing endpoints; keep them under `test/`, use applicable production policies, and never implement alternative business logic or expose test routes in production.

### HTTP & Validation

These rules also apply to contract tests that verify HTTP validation.

- Send Vitest API E2E requests with `supertest(await testApp.getUrl())`. Resolve the URL once per scenario after the app starts on an OS-assigned loopback port. Do not use `app.inject()` or direct controller calls.
- Exercise HTTP-contract validation through the real Nest HTTP pipeline so decorators, transformation, whitelist behavior, and relevant pipe configuration are tested together; do not rely on DTO-class unit tests alone.
- Validation tests must verify which inputs are accepted or rejected, the returned HTTP status, and the error response shape. Assert exact error messages only when message generation itself is the behavior under test.
- Verify response JSON against the generated OpenAPI document with the shared Vitest assertions. Pass the response DTO class for its component schema and specify the endpoint's API version when it differs from `DEFAULT_API_VERSION`. For paginated responses, validate the pagination DTO and the items separately using their respective DTO classes. Keep independent scenario assertions, invalid-request coverage, and the separate Spectral and Schemathesis checks.

### Mock Management

- Keep production application logic, authorization/authentication, persistence, and infrastructure mechanisms real. Override only external dependencies outside the guarantee (e.g., email delivery or telemetry) or inject targeted faults. Unprovisioned dependencies must fail on unexpected use; never silently simulate success.
- Prefer typed provider overrides and targeted spies. Set up spies in the scenario or in `beforeEach` when multiple scenarios share the setup.

### Infrastructure

- Use one disposable PostgreSQL, Valkey, and S3-compatible stack dedicated to each run. Vitest and Schemathesis share it. Run `npm run db:migrate:init` and prepare the test bucket before running either suite. Remove CI infrastructure even on failure.
- Use the disposable PostgreSQL service account for local and CI E2E setup, application connections, and cleanup. Verify production role grants separately when they are the behavior under test.
- Run the [E2E workflow](../.github/workflows/e2e-test.yml) locally with `npm run ci:local`, or run `npm run test:e2e` against an equivalent stack using `.env.test`. Stop development services that share the configured ports and verify the endpoints and bucket belong to the test stack before a manual run.
- Verify AWS-specific behavior against an explicitly selected, isolated AWS target.

### Test Data & Fixtures

- Build fresh scenario-owned data from fixtures or production contracts; direct persistence setup is allowed when it is not the behavior under test. Use unique identifiers, reserved test email domains, and test-only credentials. Random UUIDs are allowed for identity/namespace isolation, not unpredictable business inputs or expectations.
- Share fixture factories, not mutable scenario data. Seed required baseline data after reset; do not depend on earlier tests or development data.

### Assertions

- Verify HTTP status, response body/schema (including runtime types, nullability and absent fields where relevant), and contract-relevant headers. Verify persisted state, audit, jobs and external effects through independent observation when relevant; on rejection, assert prohibited side effects did not occur.
- Use real identities, credentials and authorization flows for the security contract under test. Do not rely on mocked authorization decisions or TypeScript casts as proof of the wire contract.

### Isolation & Cleanup

- In suites that exercise production modules directly, call `TestCleaner.registerForSuite()` before registering per-scenario module setup hooks.
- Reset shared data while all scenario apps are closed. Reuse cleaner connections within each file and close them in `afterAll`. Each app or fixture owns and closes its clients. Let Nest's production shutdown hooks stop pg-boss.
- Keep destructive cleaners in `test/shared/cleanup/`. Clear application rows, pg-boss jobs, Redis cache/session/rate-limit stores, and test-bucket objects and incomplete uploads. Preserve migration records, queue schemas and definitions, and required baseline configuration.
- Create and remove temporary queues and tables in the suites that own them.
- Fail the run if shutdown or reset fails or a write outcome remains uncertain.
- For rate-limit tests, use production tracker identities, counter keys, and the real Redis-backed counter. Applications using the same Redis store within a scenario share quotas for matching counter keys.

### Async Operations & Timing

- Observe real completion, retry, settlement, or TTL conditions through bounded polling or explicit synchronization; do not use arbitrary sleeps or blanket test retries to conceal failures. Use real infrastructure clocks for TTL/queue timing; fake timers must not alter the guarantee under test. Set scenario-appropriate deadlines and await or settle all started work.

### Execution & Concurrency

- Run E2E files and their test cases sequentially; keep `fileParallelism: false` and do not enable in-file concurrency. Exercise concurrent requests, workers, or application instances inside a single scenario when concurrency is the guarantee under test.

### Placement

- Mirror source ownership and roles under `test/`. Place endpoint suites at the mirrored controller path and core or cross-module suites under their owning source path. Keep shared infrastructure and cross-owner fixtures in `test/shared/` and suite-local fixtures near their suites.
- Use `<source-file-name>.e2e-spec.ts` for suites targeting a source file, keeping its role suffix. Use descriptive kebab-case names ending in `.e2e-spec.ts` for workflows and independent integration guarantees.

## CI Workflows

- Run prerequisite checks as early as their dependencies allow, before unrelated setup, expensive work, or publishing. Define step-specific values and restore caches or provision dependencies immediately before their first use. Keep cleanup effective on failure.
- Pin every external `uses:` action to a full 40-character commit SHA, and declare explicit minimum `permissions:` on every workflow or job, including reusable `workflow_call` workflows (`permissions: {}` when `GITHUB_TOKEN` is unused).
- Validate infrastructure in CI with example inputs only, without cloud credentials or remote state access.
- Deploy only the exact commit that passed CI on `main` (including manual dispatches), and never trigger production deployment from PRs, non-`main` branches, or docs-only changes.
- Serialize all production-mutating workflows in the shared `production` concurrency group with `cancel-in-progress: false`; never cancel an active deployment to start a newer one.
