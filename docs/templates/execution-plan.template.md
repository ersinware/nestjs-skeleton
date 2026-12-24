# Execution Plan — \<Subsection ID and Name>

> **Maintenance and Lifecycle:** This file is a temporary execution plan (`temp-<id>-<short-name>.md`). While working on the plan, completed headings/steps (`[x]`), changed decisions, **Completed**, and **Remaining** are recorded in real time; the plan must always reflect the current state. It is removed after all steps are completed and results are transferred to the Master Plan; it is not deleted without user approval.

## Master Plan Reference

[\<Master Plan Name>](relative-path) → `<Section / Subsection>`

## Scope

\<Concrete deliverables to be implemented in this working file.>

## Out of Scope

\<Topics intentionally excluded from this work that belong to other subsections.>

## Prerequisites

\<Dependencies or preparations that must be completed before starting this execution plan.>

---

## Design and Contract Tables

| Parameter / Component | Value / Rule | Note                |
| --------------------- | ------------ | ------------------- |
| `<Item>`              | `<Value>`    | `<Brief rationale>` |

---

## [ ] Phase 1 — \<Phase Name>

> _Note: The number and order of phases are determined by the work. Steps are numbered in actual execution order. The order is not fixed; the same context tag (`[Project]`, `[Local]`, `[Cloud / External]`, `[CI]`, etc.) may appear in different orders and multiple times as needed (e.g., `Project → Local → Project → Cloud → Local`). In each step, **Completed** is added after the work is finished; **Remaining** is optional and deleted if not applicable._

- [ ] **1. [Project]** \<Task to be done.>
    - **Verification:** \<Expected check or result.>
    - **Completed:** _(Added after the work is finished.)_
    - **Remaining _(optional)_:** _(Added if there is any incomplete or deferred part; otherwise delete this line.)_

- [ ] **2. [Local]** \<Task to be done.>
    - **Verification:** \<Expected check or result.>
    - **Completed:** _(Added after the work is finished.)_
    - **Remaining _(optional)_:** _(Added if there is any incomplete or deferred part; otherwise delete this line.)_

## [ ] Phase 2 — \<Phase Name>

- [ ] **1. [Cloud / External]** \<Task to be done.>
    - **Verification:** \<Expected check or result.>
    - **Completed:** _(Added after the work is finished.)_
    - **Remaining _(optional)_:** _(Added if there is any incomplete or deferred part; otherwise delete this line.)_

## [ ] Phase N — Closeout

- [ ] **1. [Project]** Mark the relevant subsection as `[x]` in the Master Plan; update the **Completed** and (if any) **Remaining** sections.
    - **Verification:** The Master Plan must reflect the current state.
    - **Completed:** _(Added after the work is finished.)_

- [ ] **2. [Project]** Evaluate whether `AGENTS.md` / `agent/*.md` needs an update; delete this temporary file after receiving user approval.
    - **Verification:** The temporary working plan must be removed.
    - **Completed:** _(Added after the work is finished.)_

---

## Completed Phase Example

> _The block below shows how completed steps are updated with **Completed** and (if needed) **Remaining**. You can delete this example section when copying the template._

### [x] Phase 2 — Live Verification

- [x] **1. [Cloud / External]** Create the initial resources with `terraform apply`.
    - **Verification:** All resources must be recorded in the remote backend in `terraform state list`.
    - **Completed:** 18 resources were created, state was migrated to the S3 backend, and verified.

- [x] **2. [Local]** Enable External Access Analyzer.
    - **Verification:** An active analyzer must be created in the `eu-north-1` region.
    - **Completed:** Ran the CLI command and checked account permissions.
    - **Remaining:** Creating External Access Analyzer was blocked by the Free Plan SCP; it will be enabled if `Activate advanced features` is turned on later.
