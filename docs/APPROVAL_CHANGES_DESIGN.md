# Approval changes: revoke, supersede, signing exceptions

Status: **implemented** (migration 0014; tests in `backend/tests/test_approval_changes.py`). Approved with the
proposed defaults: finance approvers revoke, exceptions last at most 90 days, only approved requests can be superseded.
The owner confirms an exception in a second in-page step (not a browser dialog).
Origin: rederive problem 4 (approvals). Builds on the purchase workflow (migration 0010) and the budget
row lock. Nothing here weakens an existing invariant without saying so.

Three features:

| # | Feature | Need |
|---|---|---|
| A | Revoke an approved purchase | An approval was a mistake, or plans changed; today only *submitted* requests can be cancelled |
| B | Superseding request | A new request covers an approved one plus more; it should replace it, not compete with it for budget |
| C | Signing exception | A small team has one trusted person who must sign more than one stage |

---

## A. Revoke an approved purchase

**Input:** `POST /api/finance/purchase-requests/{id}/revoke` with `{reason}` (10-2000 characters).
**Who:** holds `finance.purchase.approve` for the request's department. The requester can never revoke
their own request's approval.
**Output:** the request, status `revoked`.

**Invariants**
- Only `approved` → `revoked`. Every other transition is refused (409 with the current status).
- Nothing is overwritten. `decided_by`, `decided_at` and the workflow signatures stay. New columns
  `revoked_by`, `revoked_at`, `revoke_reason`; a CHECK ties them to `status = 'revoked'`.
- Budget figures already derive from statuses, so a revoked request stops counting at once. No counter
  to adjust.
- Audit event `finance.purchase_revoked` with the reason.
- The request row is locked, so two people revoking at once give one revocation and one 409.

**Limit:** Abteilo does not know whether money was already spent (no order or payment state). The reason
field must say so. A later integration with ordering or accounting can block revocation after payment.

**Migration:** extend the status CHECK with `revoked`; add the three columns. Existing rows unchanged.

## B. Superseding request

**Input:** creating a purchase request takes an optional `supersedes_id`.
**Rules at creation:** the superseded request is in the same department and period, is `approved`, and
has no other open (submitted) superseding request. A partial unique index enforces the last rule.

**At final approval of the new request** (same transaction, same lock order as today: budget row, then
request rows):
1. Lock the superseded request. If it is no longer `approved` (revoked meanwhile), refuse with 409:
   "the request it replaces is no longer approved". The approver decides again; nothing is guessed.
2. Budget check counts the superseded amount as freed: `remaining + superseded ≥ new amount`.
3. Approve the new request and revoke the old one (reason "superseded by <title>", actor = the approver).
   Both happen or neither does.

**Visibility:** both requests show the link ("replaces" / "replaced by").

**Why only approved requests can be superseded:** a submitted request can simply be cancelled by its
requester or rejected; adding a second path for it would duplicate those rules.

## C. Signing exception (separation-of-duties exception)

**Input:** `POST /api/admin/signing-exceptions` with `{user_id, max_amount_cents, expires_at, reason}`;
`POST /api/admin/signing-exceptions/{id}/revoke`.
**Who:** the owner only (`role.elevated.approve`). The console shows a confirmation ("I trust this person
to sign more than one stage up to €X until <date>"), but the server enforces the rule, not the dialog.

**Effect:** the person may sign more than one stage of the same run when, at the moment of signing, the
exception is active (not expired, not revoked) and the request amount is at most `max_amount_cents`.

**Never relaxed:** nobody signs their own request, with or without an exception.

**Invariants**
- Grants are append-only (new table `core.signing_exceptions`); revocation sets `revoked_at` once.
  `expires_at` at most 90 days after the grant.
- Every signature that relies on an exception records `exception_id` on its workflow event.
- Schema change to an existing invariant, stated openly: the unique index "one approval per person per run"
  becomes "one approval per person per run **unless the event names an exception**". The foreign key proves
  an exception existed; whether it was active and within its amount is checked in code under the run lock.
- The owner console lists every approval signed under an exception, for later review.

---

## Failure modes

| Case | Result |
|---|---|
| Revoke a submitted, rejected, cancelled or already revoked request | 409, current status named |
| Requester revokes their own approved request | 403 |
| Supersede a request in another department or period, or not approved | 422 |
| Second open request superseding the same one | 409 (unique index) |
| Superseded request revoked before the new one is approved | 409 at approval; approver decides |
| Exception expired, revoked or amount too high at signing time | normal rule: 409 "already signed a stage" |
| Exception holder signs own request | 403, as today |

## Tests (one per invariant)

- Revocation frees the budget, keeps the original approval, refuses double revocation (concurrent test).
- Supersede: approval revokes the old request atomically and the budget check counts it as freed;
  refused when the old request was revoked first.
- Exception: allows two stages within limit; refused when expired, revoked, over the amount, or on one's own
  request; signatures under an exception are flagged.
- Migration test: upgrade and downgrade keep existing requests and signatures unchanged.

## UI

Finance: "Revoke" on approved requests (reason required); "Replaces" picker on the new-request form;
link shown on both requests. Owner console: grant and revoke exceptions with the confirmation dialog;
list of exception signatures. Browser-check each.

## Open decisions for review

1. Who may revoke: finance approvers (proposed) or the owner only?
2. Exception limit: 90 days maximum (proposed), or a different ceiling?
3. Should superseding a *submitted* request be allowed after all?
