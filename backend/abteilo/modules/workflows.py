"""Purchase-review workflows: configurable, versioned approval stages for purchase requests.

Input: a definition = ordered stages, each {name, approver, min_amount_cents}. approver is one of
  finance          - anyone holding finance.purchase.approve (any finance workspace)
  department_lead  - holds purchase.signoff in the request's department
  owner            - holds role.elevated.approve company-wide (the company owner)
A stage with min_amount_cents applies only to requests of at least that amount.

Invariants (also enforced by the schema where possible):
- Every definition has a finance stage that applies to every amount: a workflow can add sign-offs, never
  remove finance review. Published versions are immutable; at most one published and one draft version.
- A request submitted while a version is published gets a run pinned to that version, holding the stages
  that apply to its amount. Later edits or publications never change a run under way.
- Stages are decided in order. Nobody decides their own request, and one person signs at most one stage of
  a run, unless the owner granted them an active signing exception covering the amount (the signature then
  names it). Any stage may reject, which ends the run and rejects the request.
- The budget check happens at the final approval, under the same budget-row lock as the original flow.
Without a published version, requests follow the original single finance decision.
"""

from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, StringConstraints, model_validator
from sqlalchemy import Connection, bindparam, text
from sqlalchemy.types import JSON

from abteilo import audit
from abteilo.authz import Principal
from abteilo.deps import current_principal, tx
from abteilo.errors import Conflict, Forbidden, NotFound

router = APIRouter(prefix="/api", tags=["workflows"])

Approver = Literal["finance", "department_lead", "owner"]
MANAGE = "company.settings.manage"
APPROVER_LABEL = {"finance": "Finance approver", "department_lead": "Department lead", "owner": "Company owner"}


class Stage(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=80)]
    approver: Approver
    min_amount_cents: int | None = Field(default=None, ge=1, le=100_000_000_000)


class Definition(BaseModel):
    stages: list[Stage] = Field(min_length=1, max_length=10)

    @model_validator(mode="after")
    def finance_always_reviews(self) -> "Definition":
        if not any(s.approver == "finance" and s.min_amount_cents is None for s in self.stages):
            raise ValueError("A purchase workflow needs a finance stage that applies to every amount.")
        return self


def applicable(stages: list[dict], amount_cents: int) -> list[dict]:
    """The stages a request of this amount passes through, in order."""
    return [s for s in stages if s.get("min_amount_cents") is None or amount_cents >= s["min_amount_cents"]]


def can_act(p: Principal, approver: str, request_department_id: UUID) -> bool:
    """Whether the person may sign a stage with this approver type for the request's department."""
    if approver == "finance":
        return bool(p.departments_with("finance.purchase.approve"))
    if approver == "department_lead":
        return p.can("purchase.signoff", request_department_id)
    if approver == "owner":
        return p.has_company_wide("role.elevated.approve")
    return False


def start_run(conn: Connection, company_id: UUID, actor: UUID, request_id: UUID, amount_cents: int) -> UUID | None:
    """Called when a purchase request is created. Pins the request to the published version, if any."""
    version = conn.execute(text(
        "SELECT v.id, v.definition FROM core.workflow_versions v JOIN core.workflows w ON w.id = v.workflow_id"
        " WHERE w.kind = 'purchase_review' AND v.status = 'published'")).first()
    if version is None:
        return None
    stages = applicable(version.definition["stages"], amount_cents)
    run_id = uuid4()
    conn.execute(
        text("INSERT INTO core.workflow_runs (id, company_id, version_id, purchase_request_id, stages)"
             " VALUES (:id, :c, :v, :r, :s)").bindparams(_json("s")),
        {"id": run_id, "c": company_id, "v": version.id, "r": request_id, "s": stages},
    )
    audit.record(conn, company_id, actor, "workflow.run_started", "workflow_run", run_id,
                 {"purchase_request_id": str(request_id), "stages": len(stages)})
    return run_id


def _json(name: str):
    return bindparam(name, type_=JSON)


def check_budget(conn: Connection, department_id: UUID, period: str, amount_cents: int, freed_cents: int = 0) -> None:
    """Refuses an approval that would overspend. Locks the budget row, so concurrent approvals serialise.
    ``freed_cents``: the amount of an approved request this approval replaces (it is revoked in the same step)."""
    budget = conn.execute(
        text("SELECT amount_cents FROM core.budgets WHERE department_id = :d AND period = :per FOR UPDATE"),
        {"d": department_id, "per": period},
    ).scalar()
    approved = conn.execute(
        text("SELECT coalesce(sum(amount_cents), 0) FROM core.purchase_requests"
             " WHERE department_id = :d AND period = :per AND status = 'approved'"),
        {"d": department_id, "per": period},
    ).scalar_one()
    if budget is None or approved - freed_cents + amount_cents > budget:
        raise Conflict("Approving this request would exceed the department budget for the period.")


def revoke_request(conn: Connection, company_id: UUID, actor: UUID, request_id: UUID, reason: str) -> None:
    """approved -> revoked. The original decision stays; the caller has locked the request row."""
    conn.execute(text("UPDATE core.purchase_requests SET status = 'revoked', revoked_by = :u, revoked_at = now(),"
                      " revoke_reason = :r WHERE id = :id"), {"u": actor, "r": reason, "id": request_id})
    audit.record(conn, company_id, actor, "finance.purchase_revoked", "purchase_request", request_id, {"reason": reason})


def lock_superseded(conn: Connection, request_id: UUID, approver: UUID):
    """The approved request this one replaces, locked (after the request itself, before the budget row), or None."""
    old = conn.execute(text(
        "SELECT s.id, s.amount_cents, s.status, s.requested_by FROM core.purchase_requests r"
        " JOIN core.purchase_requests s ON s.company_id = r.company_id AND s.id = r.supersedes_id"
        " WHERE r.id = :id FOR UPDATE OF s"), {"id": request_id}).first()
    if old is None:
        return None
    if old.status != "approved":
        raise Conflict("The request this one replaces is no longer approved. Review the request again before approving.",
                       code="SUPERSEDED_NOT_APPROVED")
    if old.requested_by == approver:
        raise Forbidden("You requested the purchase this one replaces; another approver must approve it.")
    return old


def approve_final(conn: Connection, p: Principal, request_id: UUID, department_id: UUID, period: str,
                  amount_cents: int, note: str | None) -> None:
    """The final approval of a request: replaces its superseded request, checks the budget, records the decision."""
    old = lock_superseded(conn, request_id, p.user_id)
    check_budget(conn, department_id, period, amount_cents, old.amount_cents if old else 0)
    conn.execute(text("UPDATE core.purchase_requests SET status = 'approved', decided_by = :u, decided_at = now(),"
                      " decision_note = :n WHERE id = :id"), {"u": p.user_id, "n": note, "id": request_id})
    if old is not None:
        revoke_request(conn, p.company_id, p.user_id, old.id, f"Superseded by purchase request {request_id}")


def active_exception(conn: Connection, user_id: UUID, amount_cents: int) -> UUID | None:
    """An owner-granted signing exception of this person that covers the amount now. Held with FOR SHARE until
    commit, so a revocation running at the same moment waits instead of slipping in between check and use."""
    return conn.execute(text(
        "SELECT id FROM core.signing_exceptions WHERE user_id = :u AND revoked_at IS NULL AND expires_at > now()"
        " AND max_amount_cents >= :a ORDER BY expires_at DESC LIMIT 1 FOR SHARE"),
        {"u": user_id, "a": amount_cents}).scalar()


def run_for(conn: Connection, request_id: UUID, lock: bool = False):
    """The workflow run of a purchase request, or None. ``lock=True`` locks the run row."""
    return conn.execute(text(
        "SELECT id, stages, current_stage, status FROM core.workflow_runs WHERE purchase_request_id = :r"
        + (" FOR UPDATE" if lock else "")), {"r": request_id}).first()


def decide_stage(conn: Connection, p: Principal, request_id: UUID, decision: str, note: str | None) -> None:
    """Records one stage decision. The caller has locked nothing; this locks request, then run (fixed order)."""
    pr = conn.execute(
        text("SELECT department_id, period, amount_cents, status, requested_by FROM core.purchase_requests"
             " WHERE id = :id FOR UPDATE"), {"id": request_id}).first()
    if pr is None:
        raise NotFound()
    run = run_for(conn, request_id, lock=True)
    if run is None:
        raise NotFound()
    if pr.requested_by == p.user_id:
        raise Forbidden("You cannot decide your own request.")
    if pr.status != "submitted" or run.status != "running":
        raise Conflict("This request has already been decided.")
    stage = run.stages[run.current_stage]
    if not can_act(p, stage["approver"], pr.department_id):
        raise Forbidden(f"This request is waiting for {stage['name']} ({APPROVER_LABEL[stage['approver']]}).",
                        code="WORKFLOW_NOT_YOUR_STAGE")
    exception_id = None
    if decision == "approve" and conn.execute(
            text("SELECT 1 FROM core.workflow_run_events WHERE run_id = :r AND actor_id = :u AND action = 'approved'"),
            {"r": run.id, "u": p.user_id}).first():
        exception_id = active_exception(conn, p.user_id, pr.amount_cents)
        if exception_id is None:
            raise Forbidden("You already signed an earlier stage of this request; a different person must sign this one.",
                            code="WORKFLOW_SECOND_SIGNATURE")

    last = run.current_stage == len(run.stages) - 1
    action = "approved" if decision == "approve" else "rejected"
    if decision == "approve" and last:
        approve_final(conn, p, request_id, pr.department_id, pr.period, pr.amount_cents, note)
    conn.execute(text("INSERT INTO core.workflow_run_events (id, company_id, run_id, stage, action, actor_id, note,"
                      " exception_id) VALUES (:id, core.current_company_id(), :r, :s, :a, :u, :n, :x)"),
                 {"id": uuid4(), "r": run.id, "s": run.current_stage, "a": action, "u": p.user_id, "n": note,
                  "x": exception_id})
    if exception_id is not None:
        audit.record(conn, p.company_id, p.user_id, "workflow.signed_under_exception", "purchase_request", request_id,
                     {"stage": run.current_stage, "exception_id": str(exception_id)})
    if decision == "approve" and not last:
        conn.execute(text("UPDATE core.workflow_runs SET current_stage = current_stage + 1 WHERE id = :r"), {"r": run.id})
        audit.record(conn, p.company_id, p.user_id, "workflow.stage_approved", "purchase_request", request_id,
                     {"stage": run.current_stage})
        return
    final = "approved" if decision == "approve" else "rejected"
    conn.execute(text("UPDATE core.workflow_runs SET status = :s, finished_at = now() WHERE id = :r"),
                 {"s": final, "r": run.id})
    if final == "rejected":
        conn.execute(text("UPDATE core.purchase_requests SET status = 'rejected', decided_by = :u, decided_at = now(),"
                          " decision_note = :n WHERE id = :id"), {"u": p.user_id, "n": note, "id": request_id})
    audit.record(conn, p.company_id, p.user_id, f"finance.purchase_{final}", "purchase_request", request_id,
                 {"workflow_stage": run.current_stage})


def cancel_run(conn: Connection, p: Principal, request_id: UUID) -> None:
    """Cancel the run of a request its requester cancelled, recording the event."""
    run = run_for(conn, request_id, lock=True)
    if run is None or run.status != "running":
        return
    conn.execute(text("UPDATE core.workflow_runs SET status = 'cancelled', finished_at = now() WHERE id = :r"), {"r": run.id})
    conn.execute(text("INSERT INTO core.workflow_run_events (id, company_id, run_id, stage, action, actor_id)"
                      " VALUES (:id, core.current_company_id(), :r, :s, 'cancelled', :u)"),
                 {"id": uuid4(), "r": run.id, "s": run.current_stage, "u": p.user_id})


# --- configuration API ---------------------------------------------------------------------------------

class VersionView(BaseModel):
    id: UUID
    version: int
    status: str
    definition: Definition
    notes: str
    created_at: datetime
    published_at: datetime | None
    published_by_name: str | None


class WorkflowView(BaseModel):
    name: str
    published: VersionView | None
    draft: VersionView | None
    history: list[VersionView]


class SaveDraft(BaseModel):
    definition: Definition
    notes: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] = ""


def _workflow(conn: Connection) -> WorkflowView | None:
    w = conn.execute(text("SELECT id, name FROM core.workflows WHERE kind = 'purchase_review'")).first()
    if w is None:
        return None
    rows = conn.execute(text(
        "SELECT v.id, v.version, v.status, v.definition, v.notes, v.created_at, v.published_at,"
        " u.display_name AS published_by_name FROM core.workflow_versions v"
        " LEFT JOIN core.users u ON u.id = v.published_by WHERE v.workflow_id = :w ORDER BY v.version DESC"),
        {"w": w.id}).mappings().all()
    versions = [VersionView(**r) for r in rows]
    return WorkflowView(name=w.name, published=next((v for v in versions if v.status == "published"), None),
                        draft=next((v for v in versions if v.status == "draft"), None), history=versions)


@router.get("/workflows/purchase-review", response_model=WorkflowView | None)
def api_get_workflow(p: Principal = Depends(current_principal)):
    """Readable by every member: people should know which sign-offs their requests will need."""
    with tx(p) as conn:
        return _workflow(conn)


@router.put("/workflows/purchase-review/draft", response_model=WorkflowView)
def api_save_draft(body: SaveDraft, p: Principal = Depends(current_principal)):
    """Save the purchase-review workflow as a draft (owner). Validation requires a finance stage that applies to
    every amount."""
    p.require(MANAGE)
    with tx(p) as conn:
        conn.execute(text("INSERT INTO core.workflows (id, company_id, kind, name, created_by)"
                          " VALUES (:id, core.current_company_id(), 'purchase_review', 'Purchase review', :u)"
                          " ON CONFLICT (company_id, kind) DO NOTHING"), {"id": uuid4(), "u": p.user_id})
        wid = conn.execute(text("SELECT id FROM core.workflows WHERE kind = 'purchase_review' FOR UPDATE")).scalar_one()
        definition = body.definition.model_dump()
        updated = conn.execute(
            text("UPDATE core.workflow_versions SET definition = :d, notes = :n WHERE workflow_id = :w AND status = 'draft'"
                 " RETURNING id").bindparams(_json("d")), {"d": definition, "n": body.notes, "w": wid}).first()
        if updated is None:
            conn.execute(
                text("INSERT INTO core.workflow_versions (id, company_id, workflow_id, version, status, definition, notes,"
                     " created_by) SELECT :id, core.current_company_id(), :w, coalesce(max(version), 0) + 1, 'draft', :d, :n, :u"
                     " FROM core.workflow_versions WHERE workflow_id = :w").bindparams(_json("d")),
                {"id": uuid4(), "w": wid, "d": definition, "n": body.notes, "u": p.user_id})
        audit.record(conn, p.company_id, p.user_id, "workflow.draft_saved", "workflow", wid, {"stages": len(body.definition.stages)})
        return _workflow(conn)


@router.post("/workflows/purchase-review/publish", response_model=WorkflowView)
def api_publish(p: Principal = Depends(current_principal)):
    """The draft becomes the published version; the previous one retires. Runs under way keep their version."""
    p.require(MANAGE)
    with tx(p) as conn:
        wid = conn.execute(text("SELECT id FROM core.workflows WHERE kind = 'purchase_review' FOR UPDATE")).scalar()
        draft = wid and conn.execute(text("SELECT id, version FROM core.workflow_versions"
                                          " WHERE workflow_id = :w AND status = 'draft'"), {"w": wid}).first()
        if not draft:
            raise Conflict("There is no draft to publish.")
        conn.execute(text("UPDATE core.workflow_versions SET status = 'retired' WHERE workflow_id = :w AND status = 'published'"),
                     {"w": wid})
        conn.execute(text("UPDATE core.workflow_versions SET status = 'published', published_at = now(), published_by = :u"
                          " WHERE id = :v"), {"u": p.user_id, "v": draft.id})
        audit.record(conn, p.company_id, p.user_id, "workflow.published", "workflow", wid, {"version": draft.version})
        return _workflow(conn)


@router.post("/workflows/purchase-review/unpublish", response_model=WorkflowView)
def api_unpublish(p: Principal = Depends(current_principal)):
    """Turns the workflow off: new requests go back to the single finance decision. Runs under way continue."""
    p.require(MANAGE)
    with tx(p) as conn:
        wid = conn.execute(text("SELECT id FROM core.workflows WHERE kind = 'purchase_review' FOR UPDATE")).scalar()
        done = wid and conn.execute(text("UPDATE core.workflow_versions SET status = 'retired'"
                                         " WHERE workflow_id = :w AND status = 'published' RETURNING version"), {"w": wid}).first()
        if not done:
            raise Conflict("No version is published.")
        audit.record(conn, p.company_id, p.user_id, "workflow.unpublished", "workflow", wid, {"version": done.version})
        return _workflow(conn)


# --- runs ----------------------------------------------------------------------------------------------

class RunEvent(BaseModel):
    stage: int
    action: str
    actor_name: str
    note: str | None
    occurred_at: datetime


class RunView(BaseModel):
    id: UUID
    purchase_request_id: UUID
    title: str
    amount_cents: int
    department_name: str
    requester_name: str
    version: int
    stages: list[Stage]
    current_stage: int
    status: str
    started_at: datetime
    finished_at: datetime | None
    events: list[RunEvent] = []


_RUN_SQL = """
SELECT r.id, r.purchase_request_id, pr.title, pr.amount_cents, d.name AS department_name, u.display_name AS requester_name,
       v.version, r.stages, r.current_stage, r.status, r.started_at, r.finished_at, pr.requested_by, pr.department_id
FROM core.workflow_runs r
JOIN core.workflow_versions v ON v.id = r.version_id
JOIN core.purchase_requests pr ON pr.id = r.purchase_request_id
JOIN core.departments d ON d.id = pr.department_id
JOIN core.users u ON u.id = pr.requested_by
WHERE {where} ORDER BY r.started_at DESC LIMIT 200
"""


def _events(conn: Connection, run_id: UUID) -> list[RunEvent]:
    rows = conn.execute(text("SELECT e.stage, e.action, u.display_name AS actor_name, e.note, e.occurred_at"
                             " FROM core.workflow_run_events e JOIN core.users u ON u.id = e.actor_id"
                             " WHERE e.run_id = :r ORDER BY e.occurred_at"), {"r": run_id}).mappings()
    return [RunEvent(**r) for r in rows]


def _view(row) -> RunView:
    return RunView(**{k: v for k, v in row.items() if k not in ("requested_by", "department_id")})


@router.get("/workflows/runs", response_model=list[RunView])
def api_runs(p: Principal = Depends(current_principal)):
    """Run history for the company. Owners only: it spans every department's purchases."""
    p.require(MANAGE)
    with tx(p) as conn:
        rows = conn.execute(text(_RUN_SQL.format(where="true"))).mappings().all()
        return [_view(r).model_copy(update={"events": _events(conn, r["id"])}) for r in rows]


@router.get("/purchase-requests/{request_id}/workflow", response_model=RunView | None)
def api_request_workflow(request_id: UUID, p: Principal = Depends(current_principal)):
    """The run behind one request, for the people involved: requester, finance readers, the owner,
    anyone who can decide one of its stages, and anyone who already did."""
    with tx(p) as conn:
        row = conn.execute(text(_RUN_SQL.format(where="r.purchase_request_id = :r")), {"r": request_id}).mappings().first()
        if row is None:
            if conn.execute(text("SELECT 1 FROM core.purchase_requests WHERE id = :r"), {"r": request_id}).first() is None:
                raise NotFound()
            return None
        events = _events(conn, row["id"])
        acted = conn.execute(text("SELECT 1 FROM core.workflow_run_events WHERE run_id = :r AND actor_id = :u"),
                             {"r": row["id"], "u": p.user_id}).first() is not None
        allowed = (row["requested_by"] == p.user_id or acted or p.has_company_wide(MANAGE)
                   or bool(p.departments_with("finance.budget.read"))
                   or any(can_act(p, s["approver"], row["department_id"]) for s in row["stages"]))
        if not allowed:
            raise NotFound()
        return _view(row).model_copy(update={"events": events})


@router.get("/workflows/my-decisions")
def api_my_decisions(p: Principal = Depends(current_principal)) -> list[dict]:
    """Requests whose current stage this person may decide (excluding their own and stages they cannot sign),
    each with the request itself: a department lead need not hold finance read access to review it."""
    from abteilo.modules.finance import _one   # finance imports this module; resolve at call time

    with tx(p) as conn:
        rows = conn.execute(text(_RUN_SQL.format(where="r.status = 'running' AND pr.requested_by <> :u")),
                            {"u": p.user_id}).mappings().all()
        signed = {r[0] for r in conn.execute(text(
            "SELECT run_id FROM core.workflow_run_events WHERE actor_id = :u AND action = 'approved'"), {"u": p.user_id})}
        mine = [r for r in rows if r["id"] not in signed
                and can_act(p, r["stages"][r["current_stage"]]["approver"], r["department_id"])]
        return [{"run": _view(r).model_copy(update={"events": _events(conn, r["id"])}).model_dump(mode="json"),
                 "request": _one(conn, r["purchase_request_id"]).model_dump(mode="json")} for r in mine]


@router.get("/workflows/my-signatures")
def api_my_signatures(p: Principal = Depends(current_principal)) -> list[dict]:
    """Requests where this person signed or rejected a stage, so a department lead keeps a record of
    what they decided even without finance read access. Same shape as my-decisions."""
    from abteilo.modules.finance import _one   # finance imports this module; resolve at call time

    with tx(p) as conn:
        rows = conn.execute(text(_RUN_SQL.format(
            where="r.id IN (SELECT run_id FROM core.workflow_run_events"
                  " WHERE actor_id = :u AND action IN ('approved', 'rejected'))")),
            {"u": p.user_id}).mappings().all()
        return [{"run": _view(r).model_copy(update={"events": _events(conn, r["id"])}).model_dump(mode="json"),
                 "request": _one(conn, r["purchase_request_id"]).model_dump(mode="json")} for r in rows]


class StageDecision(BaseModel):
    decision: Literal["approve", "reject"]
    note: Annotated[str, StringConstraints(max_length=2000)] | None = None


@router.post("/purchase-requests/{request_id}/stage-decision", response_model=RunView)
def api_stage_decision(request_id: UUID, body: StageDecision, p: Principal = Depends(current_principal)):
    """Decide the current stage of a request's workflow (any stage type)."""
    with tx(p) as conn:
        decide_stage(conn, p, request_id, body.decision, body.note)
        row = conn.execute(text(_RUN_SQL.format(where="r.purchase_request_id = :r")), {"r": request_id}).mappings().first()
        return _view(row).model_copy(update={"events": _events(conn, row["id"])})


# --- signing exceptions (owner) ------------------------------------------------------------------------

OWNER_PERMISSION = "role.elevated.approve"
MAX_EXCEPTION_DAYS = 90


class GrantException(BaseModel):
    user_id: UUID
    max_amount_cents: int = Field(gt=0, le=100_000_000_000)
    days: int = Field(ge=1, le=MAX_EXCEPTION_DAYS)
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=10, max_length=2000)]


class ExceptionView(BaseModel):
    id: UUID
    user_id: UUID
    user_name: str
    max_amount_cents: int
    reason: str
    granted_by_name: str
    granted_at: datetime
    expires_at: datetime
    revoked_at: datetime | None
    active: bool
    signatures: int          # workflow signatures that relied on this exception


def _require_owner(p: Principal) -> None:
    if not p.has_company_wide(OWNER_PERMISSION):
        raise Forbidden("Only the company owner can manage signing exceptions.")


def _exceptions(conn: Connection) -> list[ExceptionView]:
    rows = conn.execute(text(
        "SELECT e.id, e.user_id, u.display_name AS user_name, e.max_amount_cents, e.reason, g.display_name AS granted_by_name,"
        " e.granted_at, e.expires_at, e.revoked_at, (e.revoked_at IS NULL AND e.expires_at > now()) AS active,"
        " (SELECT count(*) FROM core.workflow_run_events ev WHERE ev.exception_id = e.id) AS signatures"
        " FROM core.signing_exceptions e JOIN core.users u ON u.id = e.user_id JOIN core.users g ON g.id = e.granted_by"
        " ORDER BY e.granted_at DESC LIMIT 200")).mappings()
    return [ExceptionView(**r) for r in rows]


@router.get("/admin/signing-exceptions", response_model=list[ExceptionView])
def api_signing_exceptions(p: Principal = Depends(current_principal)):
    """Signing exceptions with how many signatures used each (owner only), for later review."""
    _require_owner(p)
    with tx(p) as conn:
        return _exceptions(conn)


@router.post("/admin/signing-exceptions", response_model=list[ExceptionView], status_code=201)
def api_grant_signing_exception(body: GrantException, p: Principal = Depends(current_principal)):
    """Let one trusted member sign more than one stage of a purchase review, up to an amount, for at most 90 days.
    Nobody ever signs their own request, exception or not."""
    _require_owner(p)
    if body.user_id == p.user_id:
        raise Forbidden("An exception needs a second person to vouch for it; you cannot grant one to yourself.")
    with tx(p) as conn:
        member = conn.execute(text("SELECT status FROM core.memberships WHERE user_id = :u"), {"u": body.user_id}).scalar()
        if member != "active":
            raise Conflict("Signing exceptions are only for active members.")
        expires = datetime.now(UTC) + timedelta(days=body.days)
        exception_id = uuid4()
        conn.execute(text(
            "INSERT INTO core.signing_exceptions (id, company_id, user_id, max_amount_cents, reason, granted_by, expires_at)"
            " VALUES (:id, core.current_company_id(), :u, :a, :r, :g, :x)"),
            {"id": exception_id, "u": body.user_id, "a": body.max_amount_cents, "r": body.reason, "g": p.user_id,
             "x": expires})
        audit.record(conn, p.company_id, p.user_id, "workflow.exception_granted", "signing_exception", exception_id,
                     {"user_id": str(body.user_id), "max_amount_cents": body.max_amount_cents, "days": body.days})
        return _exceptions(conn)


@router.post("/admin/signing-exceptions/{exception_id}/revoke", response_model=list[ExceptionView])
def api_revoke_signing_exception(exception_id: UUID, p: Principal = Depends(current_principal)):
    """End a signing exception now. Signatures already made under it stay as they are, flagged."""
    _require_owner(p)
    with tx(p) as conn:
        row = conn.execute(text("SELECT revoked_at FROM core.signing_exceptions WHERE id = :id FOR UPDATE"),
                           {"id": exception_id}).first()
        if row is None:
            raise NotFound()
        if row.revoked_at is not None:
            raise Conflict("This exception is already revoked.")
        conn.execute(text("UPDATE core.signing_exceptions SET revoked_by = :u, revoked_at = now() WHERE id = :id"),
                     {"u": p.user_id, "id": exception_id})
        audit.record(conn, p.company_id, p.user_id, "workflow.exception_revoked", "signing_exception", exception_id)
        return _exceptions(conn)
