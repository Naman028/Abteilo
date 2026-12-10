"""Human resources: yearly leave allowances and leave requests.

Model
-----
- ``core.leave_balances`` stores one allowance per person and year (``days_total``).
- ``core.leave_requests`` stores each request with its working-day count and status:
  ``submitted -> approved | rejected`` (HR) and ``submitted -> cancelled`` (the employee).
- Days taken and days remaining are never stored. They are derived from the requests'
  statuses every time, so approving, rejecting or cancelling a request can never leave a
  counter out of step with the requests themselves.

Rules
-----
- Employees see and cancel only their own leave; HR approvers (``hr.leave.approve``) decide.
- Nobody decides their own leave (also a database CHECK).
- A request may not overlap another active request of the same person. The database enforces
  this with an exclusion constraint, so two simultaneous submissions cannot both succeed.
- A request may not ask for more days than are still available in its year (allowance minus
  approved minus pending), and an approval re-checks the allowance. Both lock the person's
  allowance row, so concurrent submissions and approvals are serialised per person and year.
- HR cannot lower an allowance below the days already approved for that year.
- Working days are Monday to Friday; public holidays are not deducted yet.
"""

from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import Connection, text
from sqlalchemy.exc import IntegrityError

from abteilo import audit
from abteilo.authz import Principal
from abteilo.deps import current_principal, load_department, tx
from abteilo.errors import Conflict, Forbidden, Invalid, NotFound

router = APIRouter(prefix="/api/hr", tags=["hr"])

LeaveStatus = Literal["submitted", "approved", "rejected", "cancelled"]
MAX_LEAVE_SPAN_DAYS = 90


class LeaveRequestView(BaseModel):
    """One leave request as shown to the employee or to HR."""

    id: UUID
    user_id: UUID
    employee_name: str
    employee_active: bool = True        # live membership of the employee
    start_date: date
    end_date: date
    days: Decimal                       # working days in the range
    status: LeaveStatus
    created_at: datetime
    decided_at: datetime | None


class LeaveSummary(BaseModel):
    """A person's leave for one year. Every figure is derived from the requests."""

    year: int
    days_total: Decimal                 # allowance set by HR (0 when none is set)
    days_approved: Decimal
    days_pending: Decimal
    days_remaining: Decimal             # allowance minus approved days
    requests: list[LeaveRequestView]


class CreateLeaveRequest(BaseModel):
    """An inclusive date range within one calendar year and at most 90 days long."""

    start_date: date
    end_date: date

    @model_validator(mode="after")
    def _span(self):
        if self.end_date < self.start_date:
            raise ValueError("end_date before start_date")
        if (self.end_date - self.start_date).days > MAX_LEAVE_SPAN_DAYS or self.start_date.year != self.end_date.year:
            raise ValueError("leave must stay within one year and 90 days")
        return self


class LeaveDecision(BaseModel):
    decision: Literal["approve", "reject"]


class SetBalance(BaseModel):
    """The yearly allowance HR sets for one person, in days (half days allowed)."""

    user_id: UUID
    year: int = Field(ge=2000, le=2100)
    days_total: Decimal = Field(ge=0, le=100, decimal_places=1)


def _days(value: Decimal | int) -> str:
    """Day count for messages: 30 instead of 30.0, 2.5 stays 2.5."""
    return f"{Decimal(value).normalize():f}"


def business_days(start: date, end: date) -> int:
    """Number of Monday-to-Friday days in the inclusive range ``start``..``end``."""
    return sum(1 for i in range((end - start).days + 1) if (start + timedelta(days=i)).weekday() < 5)


_LR_SQL = """
SELECT lr.id, lr.user_id, u.display_name AS employee_name,
       EXISTS (SELECT 1 FROM core.memberships am JOIN core.users au ON au.id = am.user_id
               WHERE am.company_id = core.current_company_id() AND am.user_id = lr.user_id
                 AND am.status = 'active' AND au.status = 'active') AS employee_active,
       lr.start_date, lr.end_date, lr.days, lr.status, lr.created_at, lr.decided_at
FROM core.leave_requests lr JOIN core.users u ON u.id = lr.user_id
WHERE {where} ORDER BY lr.start_date DESC LIMIT 200
"""


def _view(conn: Connection, request_id: UUID) -> LeaveRequestView:
    return LeaveRequestView(**conn.execute(text(_LR_SQL.format(where="lr.id = :id")), {"id": request_id}).mappings().one())


def leave_summary(conn: Connection, user_id: UUID, year: int) -> LeaveSummary:
    """Allowance, approved, pending and remaining days of one person for one year.

    A request belongs to the year of its start date (requests never span two years)."""
    total = conn.execute(
        text("SELECT days_total FROM core.leave_balances WHERE user_id = :u AND year = :y"), {"u": user_id, "y": year}
    ).scalar() or Decimal(0)
    requests = [
        LeaveRequestView(**r)
        for r in conn.execute(
            text(_LR_SQL.format(where="lr.user_id = :u AND extract(year FROM lr.start_date) = :y")), {"u": user_id, "y": year}
        ).mappings()
    ]
    approved = sum((r.days for r in requests if r.status == "approved"), Decimal(0))
    pending = sum((r.days for r in requests if r.status == "submitted"), Decimal(0))
    return LeaveSummary(year=year, days_total=total, days_approved=approved, days_pending=pending,
                        days_remaining=total - approved, requests=requests)


def _lock_allowance(conn: Connection, user_id: UUID, year: int) -> Decimal | None:
    """Locks the person's allowance row for the year and returns it (None when HR has not set one).

    Every operation that adds days for a person and year takes this lock first, so they run one
    after another and each sees the others' committed result."""
    return conn.execute(
        text("SELECT days_total FROM core.leave_balances WHERE user_id = :u AND year = :y FOR UPDATE"),
        {"u": user_id, "y": year},
    ).scalar()


def pending_leave(conn: Connection, p: Principal, hr_department_id: UUID) -> list[LeaveRequestView]:
    """Requests waiting for an HR decision, company-wide. Requires ``hr.leave.approve``."""
    p.require("hr.leave.approve", hr_department_id)
    rows = conn.execute(text(_LR_SQL.format(where="lr.status = 'submitted'"))).mappings()
    return [LeaveRequestView(**r) for r in rows]


@router.get("/me/leave", response_model=LeaveSummary)
def api_my_leave(year: int | None = Query(None, ge=2000, le=2100), p: Principal = Depends(current_principal)):
    """Your own allowance and requests for a year (default: the current year)."""
    with tx(p) as conn:
        return leave_summary(conn, p.user_id, year or date.today().year)


@router.post("/leave-requests", response_model=LeaveRequestView, status_code=201)
def api_request_leave(body: CreateLeaveRequest, p: Principal = Depends(current_principal)):
    """Request leave for yourself.

    Refused (409) when no allowance is set for the year, when the range overlaps another active
    request, or when it needs more working days than are still available (allowance minus
    approved minus pending days). 422 when the range has no working days."""
    p.require("leave.request.create")
    days = business_days(body.start_date, body.end_date)
    if days == 0:
        raise Invalid("The selected range has no working days.")
    year = body.start_date.year
    with tx(p) as conn:
        if _lock_allowance(conn, p.user_id, year) is None:
            raise Conflict(f"No leave allowance is set for {year} yet. Ask HR to set it.")
        overlap = conn.execute(
            text("SELECT 1 FROM core.leave_requests WHERE user_id = :u AND status IN ('submitted', 'approved')"
                 " AND start_date <= :e AND end_date >= :s"),
            {"u": p.user_id, "s": body.start_date, "e": body.end_date},
        ).first()
        if overlap:
            raise Conflict("This overlaps an existing leave request.")
        summary = leave_summary(conn, p.user_id, year)
        available = summary.days_remaining - summary.days_pending
        if days > available:
            raise Conflict(f"This needs {days} working days, but only {_days(available)} are still available for {year}"
                           " (including requests waiting for a decision).")
        request_id = uuid4()
        try:
            conn.execute(
                text("INSERT INTO core.leave_requests (id, company_id, user_id, start_date, end_date, days)"
                     " VALUES (:id, core.current_company_id(), :u, :s, :e, :d)"),
                {"id": request_id, "u": p.user_id, "s": body.start_date, "e": body.end_date, "d": days},
            )
        except IntegrityError as exc:   # the exclusion constraint: an overlap committed concurrently
            if getattr(exc.orig.diag, "constraint_name", None) == "leave_requests_no_overlap":
                raise Conflict("This overlaps an existing leave request.") from exc
            raise
        audit.record(conn, p.company_id, p.user_id, "hr.leave_submitted", "leave_request", request_id, {"days": days})
        return _view(conn, request_id)


@router.post("/leave-requests/{request_id}/cancel", response_model=LeaveRequestView)
def api_cancel_leave(request_id: UUID, p: Principal = Depends(current_principal)):
    """Cancel one of your own requests while it still waits for a decision. Its days become available again."""
    with tx(p) as conn:
        if conn.execute(
            text("UPDATE core.leave_requests SET status = 'cancelled' WHERE id = :id AND user_id = :u"
                 " AND status = 'submitted' RETURNING id"),
            {"id": request_id, "u": p.user_id},
        ).first() is None:
            raise Conflict("Only your own submitted requests can be cancelled.")
        audit.record(conn, p.company_id, p.user_id, "hr.leave_cancelled", "leave_request", request_id)
        return _view(conn, request_id)


@router.get("/{department_id}/leave-requests", response_model=list[LeaveRequestView])
def api_pending_leave(department_id: UUID, scope: Literal["pending", "all"] = Query("pending"),
                      p: Principal = Depends(current_principal)):
    """The HR leave queue. ``scope=all`` adds decided and cancelled requests, so an approver keeps a
    record of what was decided. Both require ``hr.leave.approve`` in this HR department."""
    with tx(p) as conn:
        load_department(conn, department_id, "hr")
        if scope == "pending":
            return pending_leave(conn, p, department_id)
        p.require("hr.leave.approve", department_id)
        return [LeaveRequestView(**r) for r in conn.execute(text(_LR_SQL.format(where="TRUE"))).mappings()]


@router.post("/{department_id}/leave-requests/{request_id}/decision", response_model=LeaveRequestView)
def api_decide_leave(department_id: UUID, request_id: UUID, body: LeaveDecision, p: Principal = Depends(current_principal)):
    """Approve or reject a submitted request (HR). An approval must fit the employee's remaining allowance.

    Locks the request, then the allowance row. Submissions lock only the allowance row and insert
    new rows, so the order cannot deadlock, and two approvals for the same person cannot both pass
    the allowance check."""
    with tx(p) as conn:
        load_department(conn, department_id, "hr")
        p.require("hr.leave.approve", department_id)
        lr = conn.execute(
            text("SELECT user_id, start_date, days, status FROM core.leave_requests WHERE id = :id FOR UPDATE"),
            {"id": request_id},
        ).first()
        if lr is None:
            raise NotFound()
        if lr.user_id == p.user_id:
            raise Forbidden("You cannot decide your own leave.")
        if lr.status != "submitted":
            raise Conflict("This request has already been decided.")
        if body.decision == "approve":
            _lock_allowance(conn, lr.user_id, lr.start_date.year)
            if leave_summary(conn, lr.user_id, lr.start_date.year).days_remaining < lr.days:
                raise Conflict("Approving this request would exceed the employee's leave balance.")
        new_status = "approved" if body.decision == "approve" else "rejected"
        conn.execute(
            text("UPDATE core.leave_requests SET status = :s, decided_by = :u, decided_at = now() WHERE id = :id"),
            {"s": new_status, "u": p.user_id, "id": request_id},
        )
        audit.record(conn, p.company_id, p.user_id, f"hr.leave_{new_status}", "leave_request", request_id)
        return _view(conn, request_id)


@router.put("/{department_id}/leave-balances", response_model=LeaveSummary)
def api_set_balance(department_id: UUID, body: SetBalance, p: Principal = Depends(current_principal)):
    """Set a person's yearly allowance (HR). Refused when it would fall below the days already approved."""
    with tx(p) as conn:
        load_department(conn, department_id, "hr")
        p.require("hr.employee.read", department_id)
        p.require("hr.leave.approve", department_id)
        if not conn.execute(
            text("SELECT 1 FROM core.memberships WHERE company_id = core.current_company_id() AND user_id = :u"),
            {"u": body.user_id},
        ).first():
            raise NotFound()
        _lock_allowance(conn, body.user_id, body.year)
        approved = leave_summary(conn, body.user_id, body.year).days_approved
        if body.days_total < approved:
            raise Conflict(f"{_days(approved)} days are already approved for {body.year}; the allowance cannot be lower.")
        conn.execute(
            text("INSERT INTO core.leave_balances (company_id, user_id, year, days_total)"
                 " VALUES (core.current_company_id(), :u, :y, :d)"
                 " ON CONFLICT (company_id, user_id, year) DO UPDATE SET days_total = EXCLUDED.days_total"),
            {"u": body.user_id, "y": body.year, "d": body.days_total},
        )
        audit.record(conn, p.company_id, p.user_id, "hr.balance_set", "user", body.user_id,
                     {"year": body.year, "days_total": str(body.days_total)})
        return leave_summary(conn, body.user_id, body.year)
