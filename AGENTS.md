# NestJS Modular Monolith — Agent Guide

## Purpose

Production-ready NestJS reference skeleton: strict DDD, Hexagonal Architecture, horizontal scalability, and Lift-and-Shift microservice readiness. The project should aim for the highest practical security bar and an architecture with clear, robust boundaries and minimal structural compromise. Prioritize correctness, security, and standards over convenience. Keep the skeleton free of project-specific identity and unfinished features; design contexts for extraction without rewrites.

## Working Rules

- Explain conflicts with this guide and their impact; propose compliant alternatives. Explicitly approved rule revisions are intentional exceptions.
- Stay within the requested scope and necessary related changes; avoid unrelated refactors, features, and tests.
- Verify claims about current behavior and structure against code/configuration; distinguish implemented behavior from plans.
- When source code or configuration changes, review the tests that cover it directly or indirectly. If the contract under test changes or existing coverage would miss a regression, update the relevant tests when authorized and otherwise report the required updates.
- Write/update tests or run tests, type checks, builds, lint, or formatting only when explicitly requested. Report checks performed and skipped.

## Critical Note — Updating the Guides

When introducing a feature, rule, or engineering decision, evaluate whether `AGENTS.md` or the relevant `agent/*.md` guide needs an update.

Use this test:

> **Would not knowing this make a future human or AI agent meaningfully more likely to make the wrong engineering decision?**

If yes, document it; otherwise omit it.

- **Include:** Recurring engineering rules, security/design invariants, intentional constraints or prohibitions (what must not be added or bypassed), and contracts not yet obvious from existing code.
- **Omit:** Already-configured settings, directory layouts, or resource inventories readable from existing files; implementation narration; one-off setup procedures; history/progress notes; and tool mechanics better kept in configuration comments.
- Keep each rule concise, in its owning guide, and free of duplication.

## Reading the Guide

`AGENTS.md` and `agent/` form one guide. Topic rules apply wherever relevant, including core, modules, bootstrap, configuration, and tests. Paths mentioned in the guides are repository-root-relative; Markdown links are relative to their file.

Before changing or reviewing an area, read every applicable topic guide below. Follow relevant cross-references and expand the selection as affected behavior becomes clear. For repository-wide reviews or guide reorganization, read all topic guides.

| Area                                                                                                                                        | Required guide                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Source/test architecture, boundaries, imports, placement, DI, CQRS, object-storage ownership, cloud infrastructure                          | [Architecture](agent/architecture.md)                              |
| Code style, naming, JSDoc, types, environment/configuration, route constants, Terraform/Terragrunt conventions                              | [Coding Conventions](agent/coding-conventions.md)                  |
| Aggregates, persistence, transactions, schemas, concurrency, caching, object-storage identity/lifecycle                                     | [Data & State](agent/data-and-state.md)                            |
| Jobs, queues, cross-context mutations, reconciliation, cache invalidation                                                                   | [Jobs & Messaging](agent/jobs-and-messaging.md)                    |
| Authentication, authorization, administration, credentials, sessions, rate limiting, email HTML, protected-object access, cloud/CI identity | [Security & Sessions](agent/security-and-sessions.md)              |
| Refusals, exceptions, dependency failures, error mapping                                                                                    | [Exceptions](agent/exceptions.md)                                  |
| Endpoints, controllers, DTOs, validation, responses, Swagger, HTTP caching, BFF, health                                                     | [HTTP](agent/http.md)                                              |
| Logs, tracing, metrics, audit, telemetry, outages, health checks                                                                            | [Observability](agent/observability.md)                            |
| Test code, fixtures, configuration, support, verification, CI workflows                                                                     | [Testing](agent/testing.md) and guides for the behavior under test |

For mutation evidence and durable delivery, read both [Jobs & Messaging](agent/jobs-and-messaging.md) and [Audit](agent/observability.md#audit). For health or dependency availability, read [Health Probes](agent/http.md#health-probes), [Dependency Outages](agent/observability.md#dependency-outages), and relevant data/session failure rules.

## Commit Messages

Use Conventional Commits: `<type>(<scope>): <summary>`; add an optional body and an issue footer (`Refs #N`) when applicable. Never put issue numbers in the subject, including `(#N)`. Use `Fixes #N` or `Closes #N` only when the commit/merge actually closes the issue.

## Reference Stack

NestJS (SWC, Fastify); PostgreSQL (Drizzle, pg-boss); Redis; Vitest; Terraform & Terragrunt (AWS). Verify specific packages, tooling, and versions against `package.json` and configuration rather than treating this list as exhaustive.
