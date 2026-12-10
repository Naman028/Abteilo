# Backend audit — November 2026

Scope: every API module under `backend/abteilo` (finance, HR, IT, engineering, documents,
workflows, admin, account, security), read for correctness under repeated and concurrent
requests, data integrity, and whether each rule makes sense for the business.

## How records stay consistent

| Area | Stored | Derived on read | Concurrency guard |
|---|---|---|---|
| Leave | allowance per person and year; each request with its status | days approved, pending, remaining | allowance row locked by submissions, approvals and allowance changes; **database exclusion constraint** against overlapping active leave |
| Budgets | budget per department and period; each purchase with its status | approved, pending, remaining | budget row locked by approvals and budget changes |
| Purchase workflow | published version (immutable), run with stage snapshot, append-only signatures | current stage, who may sign | request then run locked in fixed order; one signature per person (unique index) |
| Access changes | proposal, decision, role assignment, revocation timestamp | active roles | proposal row locked; **one open proposal per person, role and scope** (unique index) |
| Documents | immutable versions with content hash | current version | document row locked; version number unique |

Balances are never decremented or incremented. Approving, rejecting or cancelling only
changes a request's status, and every figure is recomputed from the statuses. A counter
can therefore never drift from the requests it describes.

## Flaws found and fixed

| # | Module | Problem | Fix | Test |
|---|---|---|---|---|
| 1 | HR | Two simultaneous leave requests for the same days could both be stored (check-then-insert without a lock). | Allowance row locked on submit; exclusion constraint `leave_requests_no_overlap` (migration 0011). | `test_two_simultaneous_overlapping_leave_requests_yield_one`, `test_database_refuses_overlapping_active_leave` |
| 2 | HR | A request could ask for more days than are left; it only failed later, at approval. Requests were accepted with no allowance set. | Submission refused when days exceed allowance minus approved minus pending, or when no allowance exists, with the numbers in the message. | `test_leave_must_fit_the_available_allowance` |
| 3 | HR | HR could set an allowance below the days already approved (negative remaining). | Refused; allowance row locked during the change. | `test_allowance_cannot_drop_below_approved_days` |
| 4 | HR | HR's Completed list was always empty (the queue returned pending leave only). | `scope=all` on the HR queue, HR approvers only. | `test_hr_keeps_a_record_of_decided_leave` |
| 5 | Finance | A budget could be lowered below approved spend (negative remaining). | Refused; budget row locked, the same lock approvals take. | `test_budget_cannot_drop_below_approved_spend` |
| 6 | IT | The same role change could be proposed many times, including roles already held and inactive targets. | Refused (409) with a reason; unique index `access_requests_one_open_proposal` for simultaneous duplicates. Status filter validated. | `test_access_proposals_are_not_duplicated` |
| 7 | Workflows | A lead who signed a stage lost sight of the request afterwards. | `GET /api/workflows/my-signatures`; shown under Completed. | `test_stages_apply_by_amount_and_each_waits_for_its_approver` |
| 8 | Engineering | Tasks could be added to done or archived projects, and edited in archived ones. | Refused (409) until the project is reopened. | `test_closed_projects_take_no_new_work` |
| 9 | Documents | A title of spaces passed validation and failed in the database (500). Re-uploading an identical file created an empty new version. | 422 for blank titles; 409 for identical content (content hash). | `test_documents_refuse_blank_titles_and_unchanged_versions` |
| 10 | Admin | Department roles could be given to disabled members. | Refused (409). | `test_disabled_members_get_no_new_roles` |
| 11 | Frontend | Mila's Today page lowercased names ("Decide leave for clara wolf"). | Built from the employee name. | browser check |

Migration 0011 changes no data. If existing records already break either new rule it stops
and names the problem instead of rewriting anything.

## Reviewed and sound

- Purchase approvals cannot overspend (budget row lock; existing concurrent test).
- Nobody approves their own purchase, leave or access change (application checks and database CHECKs).
- Elevated roles need the owner's approval; the last owner can never be removed or disabled.
- Sessions are server-side, http-only and same-site strict; writes need the CSRF header; login
  failures are uniform and throttled; passwords use Argon2.
- Row-level security scopes every query to the company; documents re-check visibility on every open.
- Errors return stable codes and never echo submitted values or internals.

## Descriptions

All 95 endpoints now have a description. Their text appears in the OpenAPI schema at
`/docs`, including the required permission, which is taken from the code. 268 of 437
functions are documented; the remaining ones are short private helpers whose names state
what they do.

## Not done — worth deciding

| Item | Why it matters | What it needs |
|---|---|---|
| Cancel **approved** leave before it starts | Today only pending leave can be cancelled; plans change. | Schema change: the decision CHECK ties approved/rejected to `decided_by`, so a separate `cancelled_after_approval` record is needed to keep the approver. |
| Public holidays | Working days count Monday–Friday only, so a week with a holiday deducts five days. | A holiday calendar per company or region. |
| Half-day leave | Allowances support .5 days but requests count whole days. | A half-day flag on requests. |
| Budget periods | Any `YYYY-Qn` is accepted, including far past or future. | A policy on which periods are open. |
| Rate limits beyond login | Only sign-in is throttled. | A per-user limit on write endpoints and the assistant. |
