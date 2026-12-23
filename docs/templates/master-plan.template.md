# \<Plan Name>

> **Maintenance and Lifecycle:** This file is a permanent master plan. While working on the plan, completed headings/steps (`[x]`), changed decisions, **Completed**, and **Remaining** are recorded in real time; the plan must always reflect the current state. It is not deleted without user approval.

## Scope

\<The main work area and target deliverable covered by this plan.>

## Out of Scope

\<Topics intentionally excluded from this plan that belong to another phase/plan.>

## General Prerequisites

\<Dependencies or preparations that must be completed before starting the plan.>

---

## [ ] 1. \<Section Name>

### [ ] 1.1. \<Subsection Name>

#### Prerequisites

\<Previous subsection or preparation that must be completed to start this subsection.>

#### Summary

\<A single sentence describing what is done in this subsection.>

#### Purpose

\<The problem this work solves or the protection/improvement it provides.>

#### Outcome

\<Concrete output or guarantee achieved upon completion.>

#### Technical Decisions

| Parameter     | Value     |
| ------------- | --------- |
| `<Parameter>` | `<Value>` |

- \<Binding architectural decision, security/performance rule, or intentional constraint.>
- \<What not to do (anti-pattern / scope boundary).>

#### Action Plan

> _Note: Steps are numbered in actual execution order. The order is not fixed; the same context tag (`[Project]`, `[Local]`, `[Cloud / External]`, `[CI]`, etc.) may appear in different orders and multiple times as needed (e.g., `Project → Local → Project → Cloud → Local`). In each step, **Completed** is added after the work is finished; **Remaining** is optional and deleted if not applicable._

- [ ] **1. [Project]** \<Task to be done.>
    - **Verification:** \<Expected check or result.>
    - **Completed:** _(Added after the work is finished.)_
    - **Remaining _(optional)_:** _(Added if there is any incomplete or deferred part; otherwise delete this line.)_

- [ ] **2. [Local]** \<Task to be done.>
    - **Verification:** \<Expected check or result.>
    - **Completed:** _(Added after the work is finished.)_
    - **Remaining _(optional)_:** _(Added if there is any incomplete or deferred part; otherwise delete this line.)_

- [ ] **3. [Project]** \<Task to be done.>
    - **Verification:** \<Expected check or result.>
    - **Completed:** _(Added after the work is finished.)_
    - **Remaining _(optional)_:** _(Added if there is any incomplete or deferred part; otherwise delete this line.)_

- [ ] **4. [Cloud / External]** \<Task to be done.>
    - **Verification:** \<Expected check or result.>
    - **Completed:** _(Added after the work is finished.)_
    - **Remaining _(optional)_:** _(Added if there is any incomplete or deferred part; otherwise delete this line.)_

---

## Completed Action Plan Example

> _The block below shows how completed steps are updated with **Completed** and (if needed) **Remaining**. You can delete this example section when copying the template._

- [x] **1. [Project]** Create the Terraform bootstrap configuration and S3 state bucket definition.
    - **Verification:** `terraform fmt -check` and `validate` must pass without errors.
    - **Completed:** S3 backend bucket, OIDC, and separated IAM roles were defined; `fmt` and `validate` passed.

- [x] **2. [Cloud / External]** Enable account security and External Access Analyzer checks.
    - **Verification:** Verify that the IAM user/static key count is 0 and the analyzer is active.
    - **Completed:** Verified `Users: 0` and `AccountAccessKeysPresent: 0` via `aws iam get-account-summary`.
    - **Remaining:** Creating External Access Analyzer was blocked by the Free Plan SCP; it will be enabled if `Activate advanced features` is turned on later.
