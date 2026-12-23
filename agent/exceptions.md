# Exceptions

## Taxonomy & Translation

- Project-thrown failures use the transport-neutral taxonomy in `src/shared/exception`, never Nest HTTP exceptions. Framework-raised HTTP errors remain supported; health passthrough follows [Health Probes](http.md#health-probes).
- Use shared PostgreSQL, Redis, and S3 error translators at adapter boundaries. Required operations surface recognized outages as `DependencyUnavailableException`. Preserve the original `cause` and let unexpected errors propagate. Health probes use raw failures. Request-path cache follows its [degradation policy](data-and-state.md#adapters).
- Handle calls with the same failure policy in one catch per operation. Reuse a local wrapper for identical translation across operations in the same adapter. Keep operation-specific handling explicit and preserve the original failure if best-effort cleanup also fails.
- Classify taxonomy failures structurally: use `isExceptionOfKind` for a category and `isAppException` for the taxonomy; never use `instanceof`. Native/framework/driver errors without `kind` may use `instanceof`.
- Dependency-availability classifiers walk `cause` chains and match only known availability failures. Keep caller cancellation, authentication, configuration, protocol, programming, and unknown failures outside outage classification.
- Both Redis drivers share one classifier. Classify Redis server replies using explicit availability signals. Reserve transport-message matching for driver errors.
- Classify external, driver, and CLI failures using structured error types, error codes, HTTP statuses, or exit codes rather than regex-parsing human-readable messages; use minimal substring matching only when no structured signal exists.
- Fail closed on unexpected errors, missing required inputs, or empty/invalid external responses instead of continuing with silent defaults.
- Treat S3 provider throttling, including HTTP 429, as dependency unavailability. The HTTP boundary maps it to 503 so it remains distinct from application rate limiting.
- Expected business refusals use the appropriate taxonomy kind; broken/impossible internal paths use diagnostic `SystemException`. Business-rule ownership: [Data & State](data-and-state.md#data--state).
- Keep generic message enums beside their exception classes and free of module-specific vocabulary. Inline single-use messages; shared use-case messages belong in `command.ts`/`query.ts`; other messages follow [Placement & Naming](architecture.md#placement--naming).

## Metadata & Refusal Audit

- `context` follows `ExceptionContext`, is only for system/unexpected-fault diagnostics, and stays separate from logger/audit vocabulary; `SystemException` and `TerminalJobException` require `context` (and omit `audit`). `AppException.audit` carries optional refusal action/reason independently of `kind` and `context`; neither metadata surface reaches clients.
- Handlers wrap every aggregate call, including factories, validation, and finalization, in refusal-audit handling even when it currently emits no audit metadata. If `isExceptionWithAudit(error)` matches, await the audit with `{ markExceptionAsAudited: error }`, then rethrow the same error; audit failure propagates. Durability: [Audit](observability.md#audit).
- Throwers do not log; reporting belongs to the handling boundary ([Observability](observability.md#observability)).

## HTTP Boundary

- `GlobalExceptionFilter` alone maps taxonomy failures to HTTP. `KIND_TO_STATUS` is exhaustive; unknown failures become 500. Mask 404 and 5xx messages with shared client-safe defaults; preserve documented health-probe passthrough.
- The filter does not report 503 per request; dependency outage reporting is handled separately ([Dependency Outages](observability.md#dependency-outages)). Other 5xx failures go to the error reporter. Unaudited 403 responses record `ACCESS_DENIED`; audit failure is reported without replacing the original 403 response.
