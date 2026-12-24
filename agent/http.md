# HTTP

## Mutation Retry Safety

- Design mutation endpoints to be retry-safe: either naturally idempotent or protected by request idempotency. A timeout, connection loss, or lost response does not prove failure; treat the outcome as unknown and, when retrying a protected request, reuse the same idempotency key for the same logical request.
- Require a UUID v4 `Idempotency-Key` when repeating the same logical request could apply another mutation or create another durable effect. Reuse the same key for the same logical request and use a new key for new work; reusing a key for a different semantic request must fail with a conflict.
- Build idempotency fingerprints from the canonical endpoint identity and validated semantic input, including verified actor identity when it changes the meaning of the request. Do not fingerprint raw URLs or incidental transport representation.
- Keep natural idempotency, HTTP request retry-safety, and downstream job/external-effect safety distinct. Request idempotency does not provide exactly-once downstream delivery. Keep the [idempotency and retry-safety inventory](../docs/idempotency-retry-inventory.md) current when mutation semantics change.

## Health Probes

- `/health/live` is a public, dependency-free liveness signal that returns `204 No Content`. Use it for container health checks that can trigger replacement.
- `/health/ready` is a public, bodyless traffic-eligibility signal. Gate general API traffic on memory limits, the primary database, the session store, and the rate-limit store. Readiness is neither cached nor rate-limited.
- `/health/status` is the authorized diagnostic view. Include the readiness indicators and report the read replica, cache, and object storage here only. Verify access to the configured bucket with a read-only request using the application's credentials. See [storage permissions](security-and-sessions.md#protected-object-access).
- Health failure transport follows [Exceptions](exceptions.md#http-boundary).

## Client Address

- Security, rate limiting, and audit decisions that depend on client IP must use the server's trusted, proxy-resolved address. Ingress must sanitize client-supplied forwarding headers, and proxy trust must be limited to actual trusted proxies.

## HTTP Caching

- Every GET/HEAD handler declares its cache policy at method level. Do not place cache-policy metadata on controller classes or non-GET/HEAD methods. Other methods and error responses are `no-store`.
- Identity-scoped reads use `PRIVATE_REVALIDATE`; health probes and live/sensitive reads use `NO_STORE`.
- Shared caching is origin-driven (`Cache-Control`), keyed only by URL path and query string, and allowed only on `@Public`, identity-free GET/HEAD reads:
    - `PUBLIC_REVALIDATE`: shared caches store the representation but revalidate with the application on every request, so guards, rate limiting, and `@Audited` still run.
    - `PUBLIC_FRESH`: browsers and CDN serve fresh responses without reaching the application. Use only on `@Public`, non-`@Audited`, strictly identity-free reads that do not rely on in-app rate limiting or live state, tolerate bounded staleness, and do not vary on request headers (e.g., pass locale via path or query string, not `Accept-Language`).
- ETags validate the serialized representation and may save response transfer, but they do not skip handler execution, authorization, audit, or application reads. Do not treat HTTP validation as application caching.
- `204`, `304`, and payloadless `202` responses remain bodyless.

## Request & Response Contracts

- Declare the primary success status on every controller endpoint with a method-level `@HttpCode` decorator. Use `HttpStatus` and match the OpenAPI response.
- Name body DTOs with the HTTP-method prefix (`post-`, `put-`, `patch-`, etc.); use `param-`, `query-`, `response-`, and `error-` for the corresponding transport roles. Class names mirror the file role in PascalCase.
- HTTP DTOs are transport contracts. Keep presentation types at the HTTP edge; application and domain layers must not depend on them.
- Every DTO declares `@ApiSchema({ name, description })`: the schema name is the class name without `Dto`, and the description states its purpose. Response DTOs use `@Exclude()` with field-level `@Expose()`; input DTOs use neither so unknown fields remain visible to global whitelist rejection. Do not enable `excludeExtraneousValues`. Mapped DTOs redeclare applicable class-level metadata and inherit unchanged field metadata.
- Treat omission and `null` independently. `@IsOptional()` skips both; when only omission is allowed, use `PartialType(..., { skipNullProperties: false })` or `@ValidateIf` that checks only `undefined`. OpenAPI metadata and composed validators must preserve the same distinction.
- Validate external input at the boundary and reject unknown fields rather than silently accepting client mistakes. Normalize text only when normalization is part of the field contract; preserve credentials, tokens, machine identifiers, and other values whose exact representation is meaningful.
- Response DTOs expose only intended client-safe fields. Map read models/results to response DTOs explicitly at the HTTP edge; TypeScript return annotations alone do not filter runtime data.
- Keep OpenAPI schemas aligned with runtime contracts, including required/optional/null semantics, bounds, formats, patterns, and response alternatives.
- Publish validation regex `.source` as the OpenAPI `pattern`. `script/spectral-unicode.mjs` preserves built-in Spectral example validation while adapting Unicode patterns; other regex flags require separate handling.
- Successful response bodies use the shared `{ data }` envelope; document payload schemas without manually adding that envelope. Error transport contracts are owned by [Exceptions](exceptions.md#exceptions).

## Controller Decorator Order

List method decorators in this order, skipping those the endpoint does not use.

1. HTTP method and route, such as `@Get` or `@Post`.
2. Success status with `@HttpCode`.
3. Access policy with `@Public`, `@Authenticated`, `@PrincipalOnly`, or `@Permissions`.
4. Rate limit with `@RateLimit` or `@RateLimitExempt`.
5. `@HttpCache`, then `@Audited`.
6. `@ApiBearerAuth`.
7. `@ApiOperation`.
8. OpenAPI request details in this order — `@ApiParam`, `@ApiQuery`, `@ApiHeader`, `@ApiIdempotencyKey`, then `@ApiBody`.
9. `@ApiExtraModels`.
10. OpenAPI success and error response decorators in ascending HTTP status order.

Keep shared security and response metadata at class level where it applies to the whole controller. Sort class-level response decorators by HTTP status. `@HttpCache` documents its own `304` response. Runtime guard order follows [Rate Limiting](security-and-sessions.md#rate-limiting).

## API Documentation

- Swagger text limits apply after interpolation: `@ApiOperation.summary` ≤ 80 characters and has no final period; `@ApiOperation.description` ≤ 200; all other descriptions, including DTO/schema, property, parameter, response, header, and tag descriptions, are ≤ 150. End every description except summaries with a period.
- Document the API for client decisions: required input, authentication/permissions, outcomes, retry or asynchronous behavior, and required next steps. Do not expose persistence, audit, queue, or other internal implementation mechanics.
- Keep documented success and error contracts consistent with runtime behavior. Clients should branch on status and schema, not message wording.
- Document response alternatives with `oneOf` and register referenced DTOs with `@ApiExtraModels`. Object unions declare `type: 'object'`; tagged unions require a discriminator mapping and a required, distinct literal field in each DTO. Derived envelope examples use the first alternative and never merge branches.
- Represent alternative response shapes accurately and document bodyless responses as bodyless.
