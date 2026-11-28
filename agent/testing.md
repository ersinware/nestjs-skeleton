# Testing Rules

## General Rules

### Test Selection & Levels

- Use the unit suite for meaningful behavior that can be verified without starting the full Nest application or external services. A single behavior may span multiple production files, a `TestingModule`, or real libraries and configuration. Test those interactions in the unit suite whenever it can preserve the guarantee.
- Use E2E tests for HTTP contracts, production request-pipeline behavior, and guarantees that require real infrastructure. Use real HTTP for API tests; when HTTP is irrelevant to the guarantee, exercise the production port or adapter directly.
- When correctness depends on distributed coordination, transactions, retries, idempotency, locking, or provider semantics, do not replace the mechanism with a mock that removes the property being tested.

### Production Fidelity

- Use the actual production class or function. Never recreate production logic in tests or substitute a test-only application for the production application.
- Any bootstrapped test application must preserve the shared production application configuration and the request-path behavior under test. Do not omit or change routing, versioning, hooks, middleware, guards, auth-policy validation, or health/readiness behavior when they can affect the result.
- Do not weaken production security rules, limits, or invariants to make tests easier to pass. Resolve test collisions with test-owned data, identities, and isolated namespaces instead.

### Isolation & Determinism

- Tests must be independent of one another and must not rely on the runner executing them serially. Isolate external state per test/run and clean up owned resources even when assertions fail.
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
- Keep executable import restrictions and the architectural guide aligned when changing test boundaries; do not bypass the existing ESLint rules.

## Unit Tests

### What to Test

- Select units by behavior and risk, not file count, size, suffix, or coverage. Test domain invariants, application decisions, security decisions, error handling, and meaningful transformations or calculations at the unit level when isolation preserves their guarantees.
- Do not write dedicated unit tests for declaration-only interfaces, types, enums, constants, barrels, data-only DTOs, trivial accessors, straightforward delegation/mapping, or wiring without independent behavior. Test simple code when it owns a meaningful contract or invariant; verify framework wiring and integration guarantees at the appropriate layer.
- Add DTO-level unit tests when the DTO owns custom transformation or other independently meaningful logic.

### Construction & Setup

- Test behavior through public contracts. Test a private method directly only when meaningful behavior cannot be verified reasonably through the public contract and extracting it into a separate unit is not justified; document the reason without widening production visibility. Instantiate directly unless Nest DI or framework-managed behavior is relevant; use `TestingModule` when needed.
- Create a fresh unit instance per test. Use `beforeEach` for shared setup and the test body for scenario-specific setup.
- Use `beforeAll` only for immutable or safely managed shared setup. Unit tests must not use live databases, Redis, networks, or external services.

### Mock Management

- Mock only dependencies outside the unit boundary. Prefer injected mocks over module replacement (`vi.mock`); use module mocking only when necessary to isolate the boundary.
- Keep mocks at the narrowest useful scope: test-specific behavior in the test, group-specific setup in its `describe`, and common dependencies in the file's setup. Do not install global mocks by default or share mutable mock instances across tests or files.
- Create fresh mutable mocks per test. Initialize shared mocks in `beforeEach` and scenario-specific mocks in the test body. Do not rely on call-history cleanup to isolate changed behavior.

### Isolation & Execution

- Use deterministic data and controlled time; avoid unseeded randomness.
- Run unit test files in parallel and test cases within each file sequentially. Do not enable in-file concurrency; tests must remain independent of execution order.

## E2E Tests

### What to Test

- Test every production HTTP endpoint across all behaviorally distinct scenarios: success, valid/invalid payloads, required/optional fields, boundary values, authentication, authorization, relevant headers, failures, and retry/concurrency behavior where applicable. Include persistence, audit, jobs, and external effects when they form part of the contract.
- Test core capabilities and cross-module workflows separately when they own independent integration guarantees: HTTP middleware/guards/pipes/filters/interceptors, sessions, rate limiting, caching, transactions, idempotency, queues, storage, audit, and observability. Use real HTTP for HTTP guarantees and production ports/adapters for non-HTTP guarantees.
- Do not mirror every source file or repeat unit-level scenarios without an additional integration guarantee. Test each distinct guarantee at the boundary that owns it; endpoint tests must still verify their own contract and wiring.

### Application & Lifecycle

- Bootstrap API tests through a shared `createTestApp` factory using production `AppModule`, Fastify adapter configuration, and the same shared `configureApplication` bootstrap as production. Preserve production modules, guards, pipes, interceptors, filters, middleware, hooks, routing, versioning, logging, and security policies. Test-specific configuration may select isolated infrastructure and external test doubles, not change the guarantee under test.
- Prefer one app per test file via `beforeAll` and close it in `afterAll`. Create fresh apps when configuration, provider overrides, application state, or multi-instance behavior requires them. Use `beforeEach` for shared scenario setup and the test body for scenario-specific setup. Infrastructure-only tests may load the relevant production modules without a full HTTP app.
- Prefer production endpoints. Test-only controllers may trigger technical/framework behavior that cannot reasonably be exercised through existing endpoints; keep them under `test/`, use applicable production policies, and never implement alternative business logic or expose test routes in production.

### HTTP & Validation

These rules also apply to contract tests that verify HTTP validation.

- Use Supertest over real HTTP to an application listening on an OS-assigned loopback port. Do not use `app.inject()` or direct controller calls for API E2E tests.
- Exercise HTTP-contract validation through the real Nest HTTP pipeline so decorators, transformation, whitelist behavior, and relevant pipe configuration are tested together; do not rely on DTO-class unit tests alone.
- Validation tests must verify which inputs are accepted or rejected, the returned HTTP status, and the error response shape. Assert exact error messages only when message generation itself is the behavior under test.
- Use the production-generated OpenAPI contract. Verify each endpoint's documented parameters, request schemas, authentication requirements, response statuses, relevant headers, and response schemas against actual HTTP behavior; automate schema validation of valid requests and actual responses, and assert rejection of invalid requests. Keep independent behavior assertions so matching documentation and implementation errors cannot pass unnoticed. Preserve existing Spectral and Schemathesis checks.

### Mock Management

- Keep production application logic, authorization/authentication, persistence, and infrastructure mechanisms real. Override only external dependencies outside the guarantee (e.g., email delivery or telemetry) or inject targeted faults. Unprovisioned dependencies must fail on unexpected use; never silently simulate success.
- Prefer typed provider overrides and targeted spies. Do not install global mocks or leak mock state between tests. Use fresh scenario-specific doubles; where an app retains a double across tests, restore its implementation and isolate its call history before each scenario. Recreate the app if isolation cannot be guaranteed.

### Infrastructure

- Use CI-provisioned real PostgreSQL, Redis, pg-boss, and S3-compatible storage for the guarantees that depend on them. Use the same test infrastructure lifecycle locally; allocate an isolated stack per run, not per scenario. Prepare schemas and infrastructure metadata before running tests.
- Exercise infrastructure through production ports/adapters. Direct database, Redis, SDK, or provider-client access is acceptable only when the test intentionally targets that adapter or needs independent observation, fault injection, setup, or cleanup.
- For storage tests, exercise the production storage contract. Local S3-compatible infrastructure validates application behavior, not AWS parity; real AWS acceptance requires an explicit isolated opt-in target.

### Test Data & Fixtures

- Build fresh scenario-owned data from fixtures or production contracts; direct persistence setup is allowed when it is not the behavior under test. Use unique identifiers, reserved test email domains, and test-only credentials. Random UUIDs are allowed for identity/namespace isolation, not unpredictable business inputs or expectations.
- Share fixture factories, not mutable scenario data. Seed required baseline data after reset; do not depend on earlier tests or development data.

### Assertions

- Verify HTTP status, response body/schema (including runtime types, nullability and absent fields where relevant), and contract-relevant headers. Verify persisted state, audit, jobs and external effects through independent observation when relevant; on rejection, assert prohibited side effects did not occur.
- Use real identities, credentials and authorization flows for the security contract under test. Do not rely on mocked authorization decisions or TypeScript casts as proof of the wire contract.

### Isolation & Cleanup

- Use one disposable, test-exclusive infrastructure stack per run. Reset relevant persistent state to a known baseline before each test through a shared cleanup mechanism; do not require per-record deletion in each scenario. Close or restore scenario-owned resources in `afterEach`, close apps/modules in `afterAll`, and remove the stack at run end even on failure. Start other suites that reuse the stack from a clean baseline.
- Centralize destructive cleaners in `test/shared/`; reuse/refactor existing cleaner logic, but remove test-only destructive providers from production wiring. Cover PostgreSQL, Redis cache/session/rate-limit stores, pg-boss jobs, and storage. Verify exclusive test ownership and target identity before destructive operations; `NODE_ENV=test` alone is insufficient. Never flush or truncate shared/non-test infrastructure.
- Quiesce in-flight requests, workers, timers, and background jobs before resetting state; restore normal production behavior before the next scenario. Preserve migration records, queue schema/metadata and required baseline configuration; reset only scenario data/jobs. Clean storage objects and incomplete uploads within test-owned buckets/prefixes. Attempt all necessary cleanup and surface failures; do not continue on a dirty baseline.
- For rate-limit tests, isolate counter state per application/test unless shared quota is specifically the behavior under test. Build tracker identities the same way production does, and when testing shared or cross-instance limits, use the real distributed counter implementation and Redis rather than mocks.

### Async Operations & Timing

- Observe real completion, retry, settlement, or TTL conditions through bounded polling or explicit synchronization; do not use arbitrary sleeps or blanket test retries to conceal failures. Use real infrastructure clocks for TTL/queue timing; fake timers must not alter the guarantee under test. Set scenario-appropriate deadlines and await or settle all started work.

### Execution & Concurrency

- Run E2E files and their test cases sequentially; keep `fileParallelism: false` and do not enable in-file concurrency. Exercise concurrent requests, workers, or application instances inside a single scenario when concurrency is the guarantee under test.

### Placement

- Mirror `src/` under `test/` by source ownership and role; place endpoint suites beside the mirrored controller path, and core or cross-module integration suites under the owning source path. Use `*.e2e-spec.ts`; do not create a parallel `test/api/` hierarchy or require a test file per source file. Keep shared test infrastructure under `test/shared/` and test-specific fixtures near their suites.
