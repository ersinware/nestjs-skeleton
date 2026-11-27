# Testing Rules

## General Rules

### Test Selection & Levels

- Use the unit suite for meaningful behavior that can be verified without starting the full Nest application or external services. A single behavior may span multiple production files, a `TestingModule`, or real libraries and configuration. Test those interactions in the unit suite whenever it can preserve the guarantee.
- Use E2E tests for behavior that depends on the production Nest request pipeline or real infrastructure such as PostgreSQL, Redis, queues, or storage. Exercise the HTTP pipeline with requests such as `app.inject()`. When HTTP is irrelevant to the guarantee, exercise the infrastructure through the production port or adapter.
- When correctness depends on distributed coordination, transactions, retries, idempotency, locking, or provider semantics, do not replace the mechanism with a mock that removes the property being tested.

### Production Fidelity

- Use the actual production class or function. Never recreate production logic in tests or substitute a test-only application for the production application.
- Any bootstrapped test application must preserve the shared production application configuration and the request-path behavior under test. Do not omit or change routing, versioning, hooks, middleware, guards, auth-policy validation, or health/readiness behavior when they can affect the result.
- Do not weaken production security rules, limits, or invariants to make tests easier to pass. Resolve test collisions with test-owned data, identities, and isolated namespaces instead.

### Isolation & Determinism

- Tests must be independent of one another and must not rely on the runner executing them serially. Isolate external state per test/run and clean up owned resources even when assertions fail.
- Never depend on development data, shared non-test infrastructure, or another test's leftovers. Tests that verify shared state across multiple application instances must intentionally use the same isolated test namespace; unrelated tests must use separate namespaces.
- Unit and E2E Vitest configs enable `restoreMocks` and `clearMocks`; do not duplicate automatic cleanup. Use targeted reset/restoration only when a scenario requires it.

### Assertions

- Test observable behavior and contract-relevant effects. Assert internal calls, argument details, counts, or ordering only when correctness depends on them.
- On failure paths, assert the important effects that must not occur, especially persistence, audit, delivery, external effects, and downstream command execution.

### Placement & Architectural Boundaries

- `test/` architectural boundaries remain TODO; direct writer imports remain allowed. Until boundaries are defined, follow the existing source import restrictions where applicable and do not infer stricter `test/` isolation than the repository currently enforces.
- Keep unit-suite `*.spec.ts` files next to the code or configuration they test. Reserve `test/` for the E2E suite, contract tests, and shared test-support code.
- Test code may reach concrete implementations when the test intentionally targets them or needs setup/observation/fault injection/cleanup; do not bypass an architectural boundary when claiming to verify the higher-level contract.

## Unit Tests

### What to Test

- Select units by behavior and risk, not file count, size, suffix, or coverage. Test domain invariants, application decisions, security decisions, error handling, and meaningful transformations or calculations at the unit level when isolation preserves their guarantees.
- Do not write dedicated unit tests for declaration-only interfaces, types, enums, constants, barrels, data-only DTOs, trivial accessors, straightforward delegation/mapping, or wiring without independent behavior. Test simple code when it owns a meaningful contract or invariant; verify framework wiring and integration guarantees at the appropriate layer.
- Add DTO-level unit tests when the DTO owns custom transformation or other independently meaningful logic.

### Construction & Setup

- Use Vitest. Test behavior through public contracts. Test a private method directly only when meaningful behavior cannot be verified reasonably through the public contract and extracting it into a separate unit is not justified; document the reason without widening production visibility. Instantiate directly unless Nest DI or framework-managed behavior is relevant; use `TestingModule` when needed.
- Create a fresh unit instance per test. Use `beforeEach` for shared setup and the test body for scenario-specific setup.
- Use `beforeAll` only for immutable or safely managed shared setup. Unit tests must not use live databases, Redis, networks, or external services.

### Mock Management

- Mock only dependencies outside the unit boundary. Prefer injected mocks over module replacement (`vi.mock`); use module mocking only when necessary to isolate the boundary.
- Keep mocks at the narrowest useful scope: test-specific behavior in the test, group-specific setup in its `describe`, and common dependencies in the file's setup. Do not install global mocks by default or share mutable mock instances across tests or files.
- Create fresh mutable mocks per test. Initialize shared mocks in `beforeEach` and scenario-specific mocks in the test body. `clearMocks` clears call history, not implementations; do not rely on it to isolate changed behavior. Do not enable blanket `resetMocks`.

### Type Safety & Code Quality

- Follow [Coding Conventions](coding-conventions.md#coding-conventions), including naming, JSDoc, types, and return signatures. Keep test code subject to type checking and applicable lint/import rules.
- Declare test-only type aliases in the narrowest scope that contains their uses. Keep aliases used by one test group in its `describe` block.
- Type mocks against production contracts and method signatures. Apply the [`satisfies` rule](coding-conventions.md#types-signatures--variables) to mocks and fixtures. Avoid `any` and unsafe casts; allow the smallest necessary cast at framework boundaries that cannot be represented accurately by a partial mock.

### Test Data & Helpers

- Use existing semantic constants and enums instead of unexplained magic values. Keep clear scenario-local literals inline; name reused values when they represent the same test concept. Do not introduce global constants merely to remove literals. Keep expected contract values independent of the implementation when sharing a production constant would conceal a regression.
- Keep helpers and fixtures local until genuine reuse justifies shared test support. Factories must return fresh instances, with valid defaults and explicit overrides where useful. Do not duplicate production logic or hide important assertions in helpers.

### Assertions

- In unit tests, assert values, response shape, and relevant side effects. Use `toBe` for primitive/reference equality, structural matchers for data, and partial matching only when omitted fields are irrelevant.
- Do not add definition-only tests or runtime type checks merely to repeat TypeScript guarantees. Assert runtime identity/type only when it is observable contract behavior. Prefer explicit assertions over broad snapshots or permissive matchers that hide relevant regressions.

### Test Structure

- Group tests by unit and meaningful behavior using `describe` and `it`. Write English, behavior-oriented test names. Use Arrange–Act–Assert, separated by whitespace where useful; phase comments are optional.
- Verify one coherent behavior per test, with as many assertions as its contract requires. Use `it.each` for equivalent scenarios with varying inputs or expectations. Avoid conditional assertions and unnecessary loops or nesting.

### Isolation & Cleanup

- Use deterministic data and controlled time; avoid unseeded randomness, real credentials, and arbitrary sleeps. Await asynchronous work explicitly.
- Restore environment changes, fake timers, spies, and other resources not covered by automatic cleanup, even on failure.

## E2E Tests

### Production Fidelity

- Higher-level tests must use the production modules, guards, pipes, interceptors, filters, and request-path wiring that affect the behavior under test. Test-only overrides may isolate external dependencies or inject faults, but must not bypass the behavior being verified.

### HTTP & Validation

These rules also apply to contract tests that verify HTTP validation.

- Exercise HTTP-contract validation through the real Nest HTTP pipeline so decorators, transformation, whitelist behavior, and relevant pipe configuration are tested together; do not rely on DTO-class unit tests alone.
- Validation tests must verify which inputs are accepted or rejected, the returned HTTP status, and the error response shape. Assert exact error messages only when message generation itself is the behavior under test.

### Infrastructure

These rules apply to infrastructure tests in the E2E suite, including tests that exercise production ports or adapters directly.

- Exercise infrastructure through production ports/adapters. Direct database, Redis, SDK, or provider-client access is acceptable only when the test intentionally targets that adapter or needs independent observation, fault injection, setup, or cleanup.
- For storage tests, exercise the production storage contract. Local S3-compatible infrastructure validates application behavior, not AWS parity; real AWS acceptance requires an explicit isolated opt-in target.

### Isolation

- For rate-limit tests, isolate counter state per application/test unless shared quota is specifically the behavior under test. Build tracker identities the same way production does, and when testing shared or cross-instance limits, use the real distributed counter implementation and Redis rather than mocks.
