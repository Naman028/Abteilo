"""Finance: budgets and the purchase-request approval workflow.

State machine: submitted -> approved | rejected (finance), submitted -> cancelled (requester),
approved -> revoked (a finance approver other than the requester, with a reason; the original decision stays).
A request may supersede one approved request of the same department and period: its final approval revokes the
old one in the same transaction, and the budget check counts the old amount as freed.
An approval is refused when it would exceed the department's remaining budget for
the period. The budget row is locked so concurrent approvals cannot overspend.
When the company has published a purchase-review workflow, a new request runs through its stages
instead (see modules/workflows.py); the finance decision below then decides the finance stage.
"""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import Connection, text
from sqlalchemy.exc import IntegrityError

from abteilo import audit
from abteilo.authz import Principal
from abteilo.deps import current_principal, load_department, tx
from abteilo.errors import Conflict, Forbidden, Invalid, NotFound
from abteilo.modules import workflows

router = APIRouter(prefix="/api", tags=["finance"])

Period = Annotated[str, StringConstraints(pattern=r"^[0-9]{4}-Q[1-4]$")]
RequestStatus = Literal["submitted", "approved", "rejected", "cancelled", "revoked"]


class BudgetLine(BaseModel):
    department_id: UUID
    department_name: str
    period: str
    budget_cents: int
    approved_cents: int
    pending_cents: int
    remaining_cents: int


class PurchaseRequestView(BaseModel):
    id: UUID
    department_id: UUID
    department_name: str
    project_id: UUID | None
    title: str
    justification: str
    amount_cents: int
    period: str
    status: RequestStatus
    requested_by: UUID
    requester_name: str
    requester_active: bool = True       # live membership of the requester
    decided_by: UUID | None
    decision_note: str | None
    created_at: datetime
    decided_at: datetime | None
    revoked_by_name: str | None = None
    revoked_at: datetime | None = None
    revoke_reason: str | None = None
    supersedes_id: UUID | None = None
    supersedes_title: str | None = None
    superseded_by_id: UUID | None = None
    # Workflow stage the request is waiting at (None without a workflow run)
    workflow_status: str | None = None
    stage_name: str | None = None
    stage_approver: str | None = None
    stage_index: int | None = None
    stage_count: int | None = None


class CreatePurchaseRequest(BaseModel):
    department_id: UUID
    project_id: UUID | None = None
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=200)]
    justification: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
    amount_cents: int = Field(gt=0, le=100_000_000_000)
    period: Period
    supersedes_id: UUID | None = None


class Revoke(BaseModel):
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=10, max_length=2000)]


class Decision(BaseModel):
    decision: Literal["approve", "reject"]
    note: Annotated[str, StringConstraints(max_length=2000)] | None = None


class SetBudget(BaseModel):
    department_id: UUID
    period: Period
    amount_cents: int = Field(ge=0, le=100_000_000_000)


def budget_summary(conn: Connection, p: Principal, finance_department_id: UUID, period: str | None) -> list[BudgetLine]:
    """Budget, approved, pending and remaining amounts per department and period. Remaining is budget minus
    approved; pending requests are shown, not deducted."""
    p.require("finance.budget.read", finance_department_id)
    rows = conn.execute(
        text(
            """
            SELECT b.department_id, d.name AS department_name, b.period, b.amount_cents AS budget_cents,
                   coalesce(sum(pr.amount_cents) FILTER (WHERE pr.status = 'approved'), 0) AS approved_cents,
                   coalesce(sum(pr.amount_cents) FILTER (WHERE pr.status = 'submitted'), 0) AS pending_cents
            FROM core.budgets b
            JOIN core.departments d ON d.company_id = b.company_id AND d.id = b.department_id
            LEFT JOIN core.purchase_requests pr
              ON pr.company_id = b.company_id AND pr.department_id = b.department_id AND pr.period = b.period
            WHERE (CAST(:period AS text) IS NULL OR b.period = :period)
            GROUP BY b.department_id, d.name, b.period, b.amount_cents
            ORDER BY b.period DESC, d.name LIMIT 200
            """
        ),
        {"period": period},
    ).mappings()
    return [BudgetLine(**r, remaining_cents=r["budget_cents"] - r["approved_cents"]) for r in rows]


_PR_SQL = """
SELECT pr.id, pr.department_id, d.name AS department_name, pr.project_id, pr.title, pr.justification,
       pr.amount_cents, pr.period, pr.status, pr.requested_by, u.display_name AS requester_name,
       EXISTS (SELECT 1 FROM core.memberships am JOIN core.users au ON au.id = am.user_id WHERE am.company_id = core.current_company_id() AND am.user_id = pr.requested_by AND am.status = 'active' AND au.status = 'active') AS requester_active,
       pr.decided_by, pr.decision_note, pr.created_at, pr.decided_at,
       ru.display_name AS revoked_by_name, pr.revoked_at, pr.revoke_reason, pr.supersedes_id, sp.title AS supersedes_title,
       (SELECT n.id FROM core.purchase_requests n WHERE n.company_id = pr.company_id AND n.supersedes_id = pr.id
        AND n.status IN ('submitted', 'approved') ORDER BY n.created_at DESC LIMIT 1) AS superseded_by_id,
       wr.status AS workflow_status, wr.stages -> wr.current_stage ->> 'name' AS stage_name,
       wr.stages -> wr.current_stage ->> 'approver' AS stage_approver, wr.current_stage AS stage_index,
       jsonb_array_length(wr.stages) AS stage_count
FROM core.purchase_requests pr
JOIN core.departments d ON d.company_id = pr.company_id AND d.id = pr.department_id
JOIN core.users u ON u.id = pr.requested_by
LEFT JOIN core.users ru ON ru.id = pr.revoked_by
LEFT JOIN core.purchase_requests sp ON sp.company_id = pr.company_id AND sp.id = pr.supersedes_id
LEFT JOIN core.workflow_runs wr ON wr.company_id = pr.company_id AND wr.purchase_request_id = pr.id
WHERE {where} ORDER BY pr.created_at DESC LIMIT 200
"""


def list_purchase_requests(
    conn: Connection, p: Principal, finance_department_id: UUID, status: RequestStatus | None
) -> list[PurchaseRequestView]:
    """All purchase requests visible to finance, optionally filtered by status."""
    p.require("finance.budget.read", finance_department_id)
    rows = conn.execute(
        text(_PR_SQL.format(where="(CAST(:s AS text) IS NULL OR pr.status = :s)")), {"s": status}
    ).mappings()
    return [PurchaseRequestView(**r) for r in rows]


def _one(conn: Connection, request_id: UUID) -> PurchaseRequestView:
    row = conn.execute(text(_PR_SQL.format(where="pr.id = :id")), {"id": request_id}).mappings().first()
    if row is None:
        raise NotFound()
    return PurchaseRequestView(**row)


@router.post("/purchase-requests", response_model=PurchaseRequestView, status_code=201)
def api_create_purchase_request(body: CreatePurchaseRequest, p: Principal = Depends(current_principal)):
    """Request a purchase for a department you belong to. When a purchase-review workflow is published, the request
    starts a run under that version. Requires ``purchase.request.create``."""
    p.require("purchase.request.create")
    if body.department_id not in p.member_departments:
        raise Forbidden("You can only request purchases for a department you belong to.")
    with tx(p) as conn:
        load_department(conn, body.department_id)
        if body.project_id is not None:
            project_dept = conn.execute(
                text("SELECT department_id FROM core.projects WHERE id = :p AND deleted_at IS NULL"), {"p": body.project_id}
            ).scalar()
            if project_dept != body.department_id:
                raise NotFound()
        if body.supersedes_id is not None:
            old = conn.execute(text("SELECT department_id, period, status FROM core.purchase_requests WHERE id = :id"),
                               {"id": body.supersedes_id}).first()
            if old is None:
                raise NotFound()
            if old.department_id != body.department_id or old.period != body.period or old.status != "approved":
                raise Invalid("A request can only replace an approved request of the same department and period.",
                              code="SUPERSEDE_INVALID")
            if conn.execute(text("SELECT 1 FROM core.purchase_requests WHERE supersedes_id = :id AND status = 'submitted'"),
                            {"id": body.supersedes_id}).first():
                raise Conflict("Another open request already replaces that request.", code="SUPERSEDE_TAKEN")
        request_id = uuid4()
        try:
            conn.execute(
                text(
                    "INSERT INTO core.purchase_requests (id, company_id, department_id, project_id, title, justification,"
                    " amount_cents, period, requested_by, supersedes_id)"
                    " VALUES (:id, core.current_company_id(), :d, :proj, :t, :j, :a, :per, :u, :sup)"
                ),
                {"id": request_id, "d": body.department_id, "proj": body.project_id, "t": body.title,
                 "j": body.justification, "a": body.amount_cents, "per": body.period, "u": p.user_id,
                 "sup": body.supersedes_id},
            )
        except IntegrityError as exc:   # a simultaneous replacement of the same request won the unique index
            if getattr(exc.orig.diag, "constraint_name", None) == "purchase_requests_one_open_superseder":
                raise Conflict("Another open request already replaces that request.", code="SUPERSEDE_TAKEN") from exc
            raise
        audit.record(conn, p.company_id, p.user_id, "finance.purchase_submitted", "purchase_request", request_id,
                     {"amount_cents": body.amount_cents,
                      **({"supersedes_id": str(body.supersedes_id)} if body.supersedes_id else {})})
        workflows.start_run(conn, p.company_id, p.user_id, request_id, body.amount_cents)
        return _one(conn, request_id)


@router.get("/purchase-requests/mine", response_model=list[PurchaseRequestView])
def api_my_purchase_requests(p: Principal = Depends(current_principal)):
    """Your own purchase requests with their workflow stage."""
    with tx(p) as conn:
        rows = conn.execute(text(_PR_SQL.format(where="pr.requested_by = :u")), {"u": p.user_id}).mappings()
        return [PurchaseRequestView(**r) for r in rows]


@router.post("/purchase-requests/{request_id}/cancel", response_model=PurchaseRequestView)
def api_cancel_purchase_request(request_id: UUID, p: Principal = Depends(current_principal)):
    """Cancel your own request while it is still submitted; a workflow run is cancelled too."""
    with tx(p) as conn:
        updated = conn.execute(
            text(
                "UPDATE core.purchase_requests SET status = 'cancelled'"
                " WHERE id = :id AND requested_by = :u AND status = 'submitted' RETURNING id"
            ),
            {"id": request_id, "u": p.user_id},
        ).first()
        if updated is None:
            raise Conflict("Only your own submitted requests can be cancelled.")
        workflows.cancel_run(conn, p, request_id)
        audit.record(conn, p.company_id, p.user_id, "finance.purchase_cancelled", "purchase_request", request_id)
        return _one(conn, request_id)


@router.get("/finance/{department_id}/budgets", response_model=list[BudgetLine])
def api_budgets(department_id: UUID, period: Period | None = None, p: Principal = Depends(current_principal)):
    """Budget lines, optionally for one period."""
    with tx(p) as conn:
        load_department(conn, department_id, "finance")
        return budget_summary(conn, p, department_id, period)


@router.put("/finance/{department_id}/budgets", response_model=list[BudgetLine])
def api_set_budget(department_id: UUID, body: SetBudget, p: Principal = Depends(current_principal)):
    """Create or change a department's budget for a period (``finance.budget.manage``).

    Refused when the new amount is below what is already approved for that period. The budget row is
    locked first, the same lock approvals take, so an approval cannot slip in between check and update."""
    with tx(p) as conn:
        load_department(conn, department_id, "finance")
        p.require("finance.budget.manage", department_id)
        load_department(conn, body.department_id)
        conn.execute(text("SELECT 1 FROM core.budgets WHERE department_id = :d AND period = :per FOR UPDATE"),
                     {"d": body.department_id, "per": body.period})
        approved = conn.execute(
            text("SELECT coalesce(sum(amount_cents), 0) FROM core.purchase_requests"
                 " WHERE department_id = :d AND period = :per AND status = 'approved'"),
            {"d": body.department_id, "per": body.period},
        ).scalar_one()
        if body.amount_cents < approved:
            raise Conflict(f"{approved / 100:,.2f} EUR is already approved for {body.period};"
                           " the budget cannot be lower.")
        conn.execute(
            text(
                "INSERT INTO core.budgets (id, company_id, department_id, period, amount_cents)"
                " VALUES (:id, core.current_company_id(), :d, :per, :a)"
                " ON CONFLICT (company_id, department_id, period) DO UPDATE SET amount_cents = EXCLUDED.amount_cents"
            ),
            {"id": uuid4(), "d": body.department_id, "per": body.period, "a": body.amount_cents},
        )
        audit.record(conn, p.company_id, p.user_id, "finance.budget_set", "department", body.department_id,
                     {"period": body.period, "amount_cents": body.amount_cents})
        return budget_summary(conn, p, department_id, body.period)


@router.get("/finance/{department_id}/purchase-requests", response_model=list[PurchaseRequestView])
def api_list_purchase_requests(
    department_id: UUID, status: RequestStatus | None = Query(None), p: Principal = Depends(current_principal)
):
    """Purchase requests for the finance queue, optionally filtered by status."""
    with tx(p) as conn:
        load_department(conn, department_id, "finance")
        return list_purchase_requests(conn, p, department_id, status)


@router.post("/finance/{department_id}/purchase-requests/{request_id}/decision", response_model=PurchaseRequestView)
def api_decide_purchase_request(
    department_id: UUID, request_id: UUID, body: Decision, p: Principal = Depends(current_principal)
):
    """Approve or reject a purchase (finance). With a workflow run, this decides the finance stage. An approval must
    fit the remaining budget; the budget row is locked so concurrent approvals cannot overspend. Requires
    ``finance.purchase.approve``."""
    with tx(p) as conn:
        load_department(conn, department_id, "finance")
        p.require("finance.purchase.approve", department_id)
        if workflows.run_for(conn, request_id) is not None:   # the request follows a workflow: decide its stage
            workflows.decide_stage(conn, p, request_id, body.decision, body.note)
            return _one(conn, request_id)
        pr = conn.execute(
            text("SELECT department_id, period, amount_cents, status, requested_by FROM core.purchase_requests"
                 " WHERE id = :id FOR UPDATE"),
            {"id": request_id},
        ).first()
        if pr is None:
            raise NotFound()
        if pr.requested_by == p.user_id:
            raise Forbidden("You cannot decide your own request.")
        if pr.status != "submitted":
            raise Conflict("This request has already been decided.")
        new_status = "approved" if body.decision == "approve" else "rejected"
        if body.decision == "approve":
            workflows.approve_final(conn, p, request_id, pr.department_id, pr.period, pr.amount_cents, body.note)
        else:
            conn.execute(
                text("UPDATE core.purchase_requests SET status = 'rejected', decided_by = :u, decided_at = now(),"
                     " decision_note = :n WHERE id = :id"),
                {"u": p.user_id, "n": body.note, "id": request_id},
            )
        audit.record(conn, p.company_id, p.user_id, f"finance.purchase_{new_status}", "purchase_request", request_id)
        return _one(conn, request_id)


@router.post("/finance/{department_id}/purchase-requests/{request_id}/revoke", response_model=PurchaseRequestView)
def api_revoke_purchase_request(
    department_id: UUID, request_id: UUID, body: Revoke, p: Principal = Depends(current_principal)
):
    """Revoke an approved purchase (``finance.purchase.approve``), with a reason. The original approval stays in the
    record and the amount stops counting against the budget. Abteilo does not know whether money was spent: say so in
    the reason. The requester cannot revoke their own request."""
    with tx(p) as conn:
        load_department(conn, department_id, "finance")
        p.require("finance.purchase.approve", department_id)
        pr = conn.execute(text("SELECT status, requested_by FROM core.purchase_requests WHERE id = :id FOR UPDATE"),
                          {"id": request_id}).first()
        if pr is None:
            raise NotFound()
        if pr.requested_by == p.user_id:
            raise Forbidden("You cannot revoke your own request.")
        if pr.status != "approved":
            raise Conflict(f"Only approved requests can be revoked; this one is {pr.status}.")
        workflows.revoke_request(conn, p.company_id, p.user_id, request_id, body.reason)
        return _one(conn, request_id)
