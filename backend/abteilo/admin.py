"""Owner / admin console: company settings, departments, members, models,
usage tracking, data inventory, retention and audit.

The owner manages the company but this console never exposes chat content or
individual employees' business records. Usage is reported per department and
model, not per person (BetrVG / BDSG: no covert performance monitoring).
"""

import re
import time
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, EmailStr, Field, SecretStr, StringConstraints
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from abteilo import audit, company, retention, security
from abteilo.ai import credentials, discovery, gateway
from abteilo.ai.embeddings import get_embedder
from abteilo.ai.providers import EXTERNAL_PROVIDERS, ChatMessage, ProviderError
from abteilo.authz import Principal
from abteilo.config import get_settings
from abteilo.db import set_clause
from abteilo.deps import current_principal, load_department, tx
from abteilo.indexer import retry_failed
from abteilo.errors import Conflict, Forbidden, Invalid, NotFound
from abteilo.modules.it import revoke_assignment
from abteilo.security import hash_password, revoke_user_sessions
from abteilo.templates import DEPARTMENT_TEMPLATES, ROLE_TEMPLATES

router = APIRouter(prefix="/api/admin", tags=["admin"])

Code = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{1,40}$")]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=80)]


# --- settings -----------------------------------------------------------------------
class SettingsView(BaseModel):
    company_name: str
    timezone: str
    chat_retention_days: Literal[30, 60] | None
    external_ai_enabled: bool
    external_ai_confirmed_at: datetime | None
    require_mfa: bool = False


class UpdateSettings(BaseModel):
    chat_retention_days: Literal[30, 60] | None
    external_ai_enabled: bool
    require_mfa: bool | None = None   # unchanged when omitted
    # Required to enable external AI: the owner confirms a data processing agreement
    # (Art. 28 GDPR) and transfer assessment exist for the configured provider.
    confirm_processing_agreement: bool = False


def _settings(conn) -> SettingsView:
    row = conn.execute(text(
        "SELECT c.name AS company_name, c.timezone, s.chat_retention_days, s.external_ai_enabled, s.external_ai_confirmed_at,"
        " s.require_mfa"
        " FROM core.company_settings s JOIN core.companies c ON c.id = s.company_id"
    )).mappings().one()
    return SettingsView(**row)


@router.get("/settings", response_model=SettingsView)
def api_get_settings(p: Principal = Depends(current_principal)):
    """Company settings: external AI, data-processing agreement and chat retention. Requires
    ``company.settings.manage``."""
    p.require("company.settings.manage")
    with tx(p) as conn:
        return _settings(conn)


@router.put("/settings", response_model=SettingsView)
def api_update_settings(body: UpdateSettings, p: Principal = Depends(current_principal)):
    """Change company settings. Enabling external AI providers requires confirming the data-processing agreement
    first (422 otherwise). Requires ``company.settings.manage``."""
    p.require("company.settings.manage")
    if body.external_ai_enabled and not body.confirm_processing_agreement:
        raise Invalid("Confirm the data processing agreement before enabling external AI providers.")
    with tx(p) as conn:
        before = _settings(conn)
        conn.execute(
            text("UPDATE core.company_settings SET chat_retention_days = :r, external_ai_enabled = :e,"
                 " external_ai_confirmed_by = CASE WHEN :e THEN coalesce(CASE WHEN external_ai_enabled THEN external_ai_confirmed_by END, :u) END,"
                 " external_ai_confirmed_at = CASE WHEN :e THEN coalesce(CASE WHEN external_ai_enabled THEN external_ai_confirmed_at END, now()) END,"
                 " updated_at = now()"),
            {"r": body.chat_retention_days, "e": body.external_ai_enabled, "u": p.user_id},
        )
        if body.require_mfa is not None:
            conn.execute(text("UPDATE core.company_settings SET require_mfa = :m"), {"m": body.require_mfa})
        audit.record(conn, p.company_id, p.user_id, "company.settings_changed", "company", p.company_id, {
            "chat_retention_days": [before.chat_retention_days, body.chat_retention_days],
            "external_ai_enabled": [before.external_ai_enabled, body.external_ai_enabled],
            "require_mfa": [before.require_mfa, before.require_mfa if body.require_mfa is None else body.require_mfa],
        })
        return _settings(conn)


# --- backups -------------------------------------------------------------------------
# The application never runs a backup itself (its database role deliberately cannot read everything). It records
# the owner's choices; the backup runner (scripts/backup.sh watch) acts on them and reports back.

RUNNER_STALE_SECONDS = 120


class BackupRun(BaseModel):
    started_at: datetime
    finished_at: datetime
    trigger: Literal["automatic", "manual", "pre_migration"]
    status: Literal["ok", "failed"]
    file_name: str | None
    size_bytes: int | None
    verified_at: datetime | None


class BackupStatus(BaseModel):
    mode: Literal["automatic", "manual"]
    runner_last_seen_at: datetime | None
    runner_active: bool
    open_request: Literal["pending", "running"] | None
    open_requested_at: datetime | None
    runs: list[BackupRun]


class SetBackupMode(BaseModel):
    mode: Literal["automatic", "manual"]


def _backups(conn) -> BackupStatus:
    mode = conn.execute(text("SELECT backup_mode FROM core.company_settings")).scalar_one()
    seen = conn.execute(text("SELECT last_seen_at, last_seen_at > now() - make_interval(secs => :s) FROM core.backup_runner"),
                        {"s": RUNNER_STALE_SECONDS}).first()
    req = conn.execute(text("SELECT status, requested_at FROM core.backup_requests WHERE status IN ('pending', 'running')")).first()
    runs = conn.execute(text("SELECT started_at, finished_at, trigger, status, file_name, size_bytes, verified_at"
                             " FROM core.backup_runs ORDER BY finished_at DESC LIMIT 15")).mappings()
    return BackupStatus(mode=mode, runner_last_seen_at=seen[0] if seen else None, runner_active=bool(seen and seen[1]),
                        open_request=req.status if req else None, open_requested_at=req.requested_at if req else None,
                        runs=[BackupRun(**r) for r in runs])


@router.get("/backups", response_model=BackupStatus)
def api_backups(p: Principal = Depends(current_principal)):
    """Backup mode, whether the backup runner is running, an open "Back up now" request and the latest backups.
    Requires ``company.settings.manage``."""
    p.require("company.settings.manage")
    with tx(p) as conn:
        return _backups(conn)


@router.put("/backups/mode", response_model=BackupStatus)
def api_set_backup_mode(body: SetBackupMode, p: Principal = Depends(current_principal)):
    """Automatic: one encrypted backup a day. Manual: only when someone presses "Back up now". A backup before a
    schema migration is always taken. Requires ``company.settings.manage``."""
    p.require("company.settings.manage")
    with tx(p) as conn:
        before = conn.execute(text("SELECT backup_mode FROM core.company_settings")).scalar_one()
        conn.execute(text("UPDATE core.company_settings SET backup_mode = :m, updated_at = now()"), {"m": body.mode})
        audit.record(conn, p.company_id, p.user_id, "backup.mode_changed", "company", p.company_id,
                     {"backup_mode": [before, body.mode]})
        return _backups(conn)


@router.post("/backups/run", response_model=BackupStatus, status_code=202)
def api_request_backup(p: Principal = Depends(current_principal)):
    """Ask the backup runner for a backup now (accepted, done within about a minute while the runner runs). 409
    while one is already waiting or running. Requires ``company.settings.manage``."""
    p.require("company.settings.manage")
    try:
        with tx(p) as conn:
            conn.execute(text("INSERT INTO core.backup_requests (id, company_id, requested_by)"
                              " VALUES (gen_random_uuid(), core.current_company_id(), :u)"), {"u": p.user_id})
            audit.record(conn, p.company_id, p.user_id, "backup.requested", "company", p.company_id)
            return _backups(conn)
    except IntegrityError as exc:
        raise Conflict("A backup is already waiting or running.") from exc


class CompanyProfile(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=160)]
    timezone: Annotated[str, StringConstraints(pattern=r"^[A-Za-z_]+(/[A-Za-z_+-]+){0,2}$")]


@router.put("/company", response_model=CompanyProfile)
def api_update_company(body: CompanyProfile, p: Principal = Depends(current_principal)):
    """Change the company's name and timezone. Requires ``company.settings.manage``."""
    p.require("company.settings.manage")
    with tx(p) as conn:
        conn.execute(text("UPDATE core.companies SET name = :n, timezone = :tz WHERE id = core.current_company_id()"),
                     {"n": body.name, "tz": body.timezone})
        audit.record(conn, p.company_id, p.user_id, "company.profile_changed", "company", p.company_id)
        return body


# --- departments --------------------------------------------------------------------
class DepartmentAdminView(BaseModel):
    id: UUID
    code: str
    name: str
    template: str
    status: Literal["active", "archived"]
    modules: list[str]
    members: int
    created_at: datetime


class CreateDepartment(BaseModel):
    code: Code
    name: Name
    template: str = "custom"


class UpdateDepartment(BaseModel):
    name: Name | None = None
    status: Literal["active", "archived"] | None = None


class TemplateView(BaseModel):
    code: str
    name: str
    modules: list[str]
    tools: list[str]


_DEPT_SQL = """
SELECT d.id, d.code, d.name, d.template, d.status, d.created_at,
  coalesce((SELECT array_agg(m.module_code ORDER BY m.module_code) FROM core.department_modules m
            WHERE m.company_id = d.company_id AND m.department_id = d.id), '{{}}') AS modules,
  (SELECT count(DISTINCT ra.user_id) FROM core.role_assignments ra
    WHERE ra.department_id = d.id AND ra.revoked_at IS NULL) AS members
FROM core.departments d WHERE {where} ORDER BY d.status, d.name
"""


@router.get("/department-templates", response_model=list[TemplateView])
def api_templates(p: Principal = Depends(current_principal)):
    """Department templates the owner can create departments from, with the modules each supports. Requires
    ``department.manage``."""
    p.require("department.manage")
    return [TemplateView(code=t.code, name=t.name, modules=list(t.modules), tools=list(t.tools))
            for t in DEPARTMENT_TEMPLATES.values()]


@router.get("/departments", response_model=list[DepartmentAdminView])
def api_departments(p: Principal = Depends(current_principal)):
    """All departments with template, status, modules and member counts, for the owner console. Managing a
    department does not grant access to its records. Requires ``department.manage``."""
    p.require("department.manage")
    with tx(p) as conn:
        return [DepartmentAdminView(**r) for r in conn.execute(text(_DEPT_SQL.format(where="true"))).mappings()]


@router.post("/departments", response_model=DepartmentAdminView, status_code=201)
def api_create_department(body: CreateDepartment, p: Principal = Depends(current_principal)):
    """Create a department from a template; its default modules are switched on. Requires ``department.manage``."""
    p.require("department.manage")
    with tx(p) as conn:
        dept_id = company.add_department(conn, p.company_id, p.user_id, body.code, body.name, body.template)
        return DepartmentAdminView(**conn.execute(text(_DEPT_SQL.format(where="d.id = :id")), {"id": dept_id}).mappings().one())


@router.patch("/departments/{department_id}", response_model=DepartmentAdminView)
def api_update_department(department_id: UUID, body: UpdateDepartment, p: Principal = Depends(current_principal)):
    """Rename a department, or archive or reactivate it. 404 when it does not exist. Requires ``department.manage``."""
    p.require("department.manage")
    with tx(p) as conn:
        changes = body.model_dump(exclude_unset=True, exclude_none=True)
        if changes:
            if conn.execute(text(f"UPDATE core.departments SET {set_clause(changes)} WHERE id = :id RETURNING id"),
                            {**changes, "id": department_id}).first() is None:
                raise NotFound()
            # Archiving hides a department; its records stay untouched (DATA-01).
            audit.record(conn, p.company_id, p.user_id, "department.updated", "department", department_id, changes)
        row = conn.execute(text(_DEPT_SQL.format(where="d.id = :id")), {"id": department_id}).mappings().first()
        if row is None:
            raise NotFound()
        return DepartmentAdminView(**row)


class SetModules(BaseModel):
    modules: list[Annotated[str, StringConstraints(pattern=r"^[a-z_]{2,30}$")]] = Field(max_length=10)


class DepartmentMember(BaseModel):
    user_id: UUID
    display_name: str
    title: str | None
    roles: list[str]


@router.put("/departments/{department_id}/modules", response_model=DepartmentAdminView)
def api_set_modules(department_id: UUID, body: SetModules, p: Principal = Depends(current_principal)):
    """Switch a department's modules on or off, within what its template supports."""
    p.require("department.manage")
    with tx(p) as conn:
        template = conn.execute(text("SELECT template FROM core.departments WHERE id = :d"), {"d": department_id}).scalar()
        if template is None:
            raise NotFound()
        wanted, supported = set(body.modules), set(DEPARTMENT_TEMPLATES[template].modules)
        if not wanted <= supported:
            raise Invalid(f"This department supports: {', '.join(sorted(supported))}.")
        conn.execute(text("DELETE FROM core.department_modules WHERE department_id = :d AND NOT (module_code = ANY(:m))"),
                     {"d": department_id, "m": list(wanted)})
        for module in wanted:
            conn.execute(text("INSERT INTO core.department_modules (company_id, department_id, module_code)"
                              " VALUES (core.current_company_id(), :d, :m) ON CONFLICT DO NOTHING"),
                         {"d": department_id, "m": module})
        audit.record(conn, p.company_id, p.user_id, "department.modules_set", "department", department_id,
                     {"modules": sorted(wanted)})
        return DepartmentAdminView(**conn.execute(text(_DEPT_SQL.format(where="d.id = :id")), {"id": department_id}).mappings().one())


@router.get("/departments/{department_id}/members", response_model=list[DepartmentMember])
def api_department_members(department_id: UUID, p: Principal = Depends(current_principal)):
    """Members holding a role in the department, with their roles. Requires ``department.manage``."""
    p.require("department.manage")
    with tx(p) as conn:
        rows = conn.execute(text(
            "SELECT ra.user_id, u.display_name, m.title, array_agg(ra.role_code ORDER BY ra.role_code) AS roles"
            " FROM core.role_assignments ra JOIN core.users u ON u.id = ra.user_id"
            " JOIN core.memberships m ON m.company_id = ra.company_id AND m.user_id = ra.user_id"
            " WHERE ra.department_id = :d AND ra.revoked_at IS NULL GROUP BY ra.user_id, u.display_name, m.title"
            " ORDER BY u.display_name"
        ), {"d": department_id}).mappings()
        return [DepartmentMember(**r) for r in rows]


# --- members ------------------------------------------------------------------------
class MemberRole(BaseModel):
    assignment_id: UUID
    role_code: str
    department_id: UUID | None
    department_name: str | None


class MemberAdminView(BaseModel):
    user_id: UUID
    email: str
    display_name: str
    title: str | None
    status: Literal["active", "disabled"]
    last_login_at: datetime | None
    roles: list[MemberRole]


class CreateMember(BaseModel):
    email: EmailStr
    display_name: Name
    title: Annotated[str, StringConstraints(max_length=80)] | None = None
    initial_password: Annotated[str, StringConstraints(min_length=12, max_length=256)]
    department_id: UUID | None = None
    department_role: Code | None = None


class UpdateMember(BaseModel):
    display_name: Name | None = None
    title: Annotated[str, StringConstraints(max_length=80)] | None = None
    status: Literal["active", "disabled"] | None = None


class ResetPassword(BaseModel):
    new_password: Annotated[str, StringConstraints(min_length=12, max_length=256)]


class AssignDepartmentRole(BaseModel):
    department_id: UUID
    role_code: Code


def _members(conn, user_id: UUID | None = None) -> list[MemberAdminView]:
    rows = conn.execute(text(
        "SELECT m.user_id, u.email, u.display_name, m.title, m.status, u.last_login_at FROM core.memberships m"
        " JOIN core.users u ON u.id = m.user_id WHERE m.company_id = core.current_company_id()"
        " AND (CAST(:u AS uuid) IS NULL OR m.user_id = :u) ORDER BY u.display_name LIMIT 1000"
    ), {"u": user_id}).mappings().all()
    roles = conn.execute(text(
        "SELECT ra.user_id, ra.id AS assignment_id, ra.role_code, ra.department_id, d.name AS department_name"
        " FROM core.role_assignments ra LEFT JOIN core.departments d ON d.company_id = ra.company_id AND d.id = ra.department_id"
        " WHERE ra.revoked_at IS NULL ORDER BY ra.role_code"
    )).mappings().all()
    by_user: dict[UUID, list[MemberRole]] = {}
    for r in roles:
        by_user.setdefault(r["user_id"], []).append(MemberRole(**{k: v for k, v in r.items() if k != "user_id"}))
    return [MemberAdminView(**r, roles=by_user.get(r["user_id"], [])) for r in rows]


_DEPARTMENT_ROLES = {r.code for r in ROLE_TEMPLATES if r.scope == "department"}


@router.get("/members", response_model=list[MemberAdminView])
def api_members(p: Principal = Depends(current_principal)):
    """All company members with status, title and role assignments. Requires ``member.manage``."""
    p.require("member.manage")
    with tx(p) as conn:
        return _members(conn)


@router.post("/members", response_model=MemberAdminView, status_code=201)
def api_create_member(body: CreateMember, p: Principal = Depends(current_principal)):
    """Adds an account with a department role. Company-wide roles are granted only
    through the IT access-request workflow (proposal + independent approval)."""
    p.require("member.manage")
    if (body.department_id is None) != (body.department_role is None):
        raise Invalid("Provide both a department and a department role, or neither.")
    if body.department_role is not None and body.department_role not in _DEPARTMENT_ROLES:
        raise Invalid("Unknown department role.")
    try:
        with tx(p) as conn:
            if body.department_id is not None:
                load_department(conn, body.department_id)
            user_id = company.add_member(conn, p.company_id, p.user_id, email=body.email, display_name=body.display_name,
                                         password=body.initial_password, title=body.title)
            if body.department_id is not None:
                company.assign_role(conn, p.company_id, user_id, body.department_role, body.department_id, p.user_id)
                audit.record(conn, p.company_id, p.user_id, "member.role_assigned", "user", user_id,
                             {"role": body.department_role, "department_id": str(body.department_id)})
            return _members(conn, user_id)[0]
    except IntegrityError as exc:
        raise Conflict("An account with this email already exists.") from exc


def _require_member(conn, user_id: UUID) -> None:
    if conn.execute(text("SELECT 1 FROM core.memberships WHERE company_id = core.current_company_id() AND user_id = :u"),
                    {"u": user_id}).first() is None:
        raise NotFound()


@router.patch("/members/{user_id}", response_model=MemberAdminView)
def api_update_member(user_id: UUID, body: UpdateMember, p: Principal = Depends(current_principal)):
    """Change a member's display name, title or status. Nobody changes their own status; disabling signs the person
    out everywhere and can never remove the last owner. Requires ``member.manage``."""
    p.require("member.manage")
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    if "status" in changes and user_id == p.user_id:
        raise Forbidden("You cannot change your own account status.")
    with tx(p) as conn:
        _require_member(conn, user_id)
        if "display_name" in changes:
            conn.execute(text("UPDATE core.users SET display_name = :n WHERE id = :u"), {"n": changes["display_name"], "u": user_id})
        if "title" in changes:
            conn.execute(text("UPDATE core.memberships SET title = :t WHERE company_id = core.current_company_id() AND user_id = :u"),
                         {"t": changes["title"], "u": user_id})
        if "status" in changes:
            set_member_status(conn, user_id, changes["status"])
        if changes:
            audit.record(conn, p.company_id, p.user_id, "member.updated", "user", user_id, {"fields": sorted(changes)})
        return _members(conn, user_id)[0]


def set_member_status(conn, user_id: UUID, status: str) -> None:
    """Owner-safe status change: lock the company row, change, re-check OWN-01."""
    company.lock_company(conn)
    conn.execute(text("UPDATE core.memberships SET status = :s WHERE company_id = core.current_company_id() AND user_id = :u"),
                 {"s": status, "u": user_id})
    # Keep the stored graph in step with the membership in the same transaction (the read-time guard is authoritative).
    conn.execute(text(
        "UPDATE core.graph_entities e SET active = (:s = 'active' AND u.status = 'active'), status = :s, projected_at = now()"
        " FROM core.users u WHERE u.id = e.ref_id AND e.kind = 'person' AND e.ref_id = :u AND e.quarantine_reason IS NULL"
        " AND (e.active, e.status) IS DISTINCT FROM (:s = 'active' AND u.status = 'active', :s)"), {"s": status, "u": user_id})
    if status == "disabled":
        company.ensure_active_owner(conn)
        revoke_user_sessions(conn, user_id)


@router.post("/members/{user_id}/mfa/reset", status_code=204)
def api_reset_mfa(user_id: UUID, p: Principal = Depends(current_principal)):
    """Lost phone: remove a member's two-step sign-in and sign them out everywhere. They set it up again at their next
    sign-in when the company requires it. Requires ``member.manage``."""
    p.require("member.manage")
    if user_id == p.user_id:
        raise Forbidden("Another administrator must reset your two-step sign-in.")
    with tx(p) as conn:
        _require_member(conn, user_id)
        security.clear_mfa(conn, user_id)
        revoke_user_sessions(conn, user_id)
        audit.record(conn, p.company_id, p.user_id, "member.mfa_reset", "user", user_id)


@router.post("/members/{user_id}/password", status_code=204)
def api_reset_password(user_id: UUID, body: ResetPassword, p: Principal = Depends(current_principal)):
    """Sets a new initial password and signs the person out everywhere."""
    p.require("member.manage")
    if user_id == p.user_id:
        raise Forbidden("Change your own password from your account, not the console.")
    with tx(p) as conn:
        _require_member(conn, user_id)
        conn.execute(text("UPDATE core.users SET password_hash = :h WHERE id = :u"),
                     {"h": hash_password(body.new_password), "u": user_id})
        revoke_user_sessions(conn, user_id)
        audit.record(conn, p.company_id, p.user_id, "member.password_reset", "user", user_id)


@router.post("/members/{user_id}/roles", response_model=MemberAdminView, status_code=201)
def api_assign_department_role(user_id: UUID, body: AssignDepartmentRole, p: Principal = Depends(current_principal)):
    """Direct assignment is limited to department-scoped roles. Company-wide and
    elevated roles go through the access-request workflow."""
    p.require("member.manage")
    if body.role_code not in _DEPARTMENT_ROLES:
        raise Invalid("Only department roles can be assigned here; use an access request for company roles.")
    with tx(p) as conn:
        _require_member(conn, user_id)
        if conn.execute(text("SELECT status FROM core.memberships WHERE company_id = core.current_company_id()"
                             " AND user_id = :u"), {"u": user_id}).scalar() != "active":
            raise Conflict("Roles can only be given to active members. Reactivate the account first.")
        load_department(conn, body.department_id)
        company.assign_role(conn, p.company_id, user_id, body.role_code, body.department_id, p.user_id)
        audit.record(conn, p.company_id, p.user_id, "member.role_assigned", "user", user_id,
                     {"role": body.role_code, "department_id": str(body.department_id)})
        return _members(conn, user_id)[0]


@router.delete("/members/{user_id}/roles/{assignment_id}", response_model=MemberAdminView)
def api_revoke_role(user_id: UUID, assignment_id: UUID, p: Principal = Depends(current_principal)):
    """Revoke one of a member's role assignments (same rules as IT revocation: nobody revokes their own roles,
    elevated roles need owner approval, the last owner stays)."""
    with tx(p) as conn:
        if conn.execute(text("SELECT 1 FROM core.role_assignments WHERE id = :a AND user_id = :u"),
                        {"a": assignment_id, "u": user_id}).first() is None:
            raise NotFound()
        revoke_assignment(conn, p, assignment_id)
        return _members(conn, user_id)[0]


# --- models and routing ----------------------------------------------------------------
# No model name is built in: a profile's model is picked from what the provider offers (discovery) or typed by an
# admin. Routing, fallbacks and the Assistant point at the profile's code, which never changes.
Provider = Literal["ollama", "vllm", "openai_compatible", "anthropic"]
ModelName = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[A-Za-z0-9._:/@-]{1,120}$")]
MaxTokens = Annotated[int, Field(ge=64, le=32000)]
Purpose = Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)]
LOCAL_PROVIDERS = ("ollama", "vllm")
STATUS_PROBE_SECONDS = 3.0


class ModelProfileView(BaseModel):
    code: str
    display_name: str
    provider: str
    model_name: str
    purpose: str
    max_output_tokens: int
    temperature: Decimal
    enabled: bool
    external: bool
    fallback_code: str | None = None
    # False: the provider's latest list (checked at models_checked_at) does not name this model. None: not known.
    model_listed: bool | None = None
    models_checked_at: datetime | None = None
    removable: bool = False             # added by an admin in the console (seeded profiles stay)


class CreateModelProfile(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: Code | None = None            # made from the name when omitted; it never changes afterwards
    display_name: Name
    provider: Provider
    model_name: ModelName
    purpose: Purpose = ""
    max_output_tokens: MaxTokens = 1500
    temperature: Decimal = Field(Decimal("0.2"), ge=0, le=1)
    enabled: bool = True


class UpdateModelProfile(BaseModel):
    # No `code` and no `provider`: a request naming either is refused (422), it is never silently ignored.
    model_config = ConfigDict(extra="forbid")
    display_name: Name | None = None
    model_name: ModelName | None = None
    purpose: Purpose | None = None
    max_output_tokens: MaxTokens | None = None
    temperature: Decimal | None = Field(None, ge=0, le=1)
    enabled: bool | None = None


class RouteView(BaseModel):
    department_id: UUID | None
    department_name: str | None
    task_class: Literal["general", "heavy"]
    profile_code: str


class SetRoute(BaseModel):
    department_id: UUID | None = None
    task_class: Literal["general", "heavy"]
    profile_code: Code


class SavedKeyView(BaseModel):
    last4: str
    base_url: str | None
    set_by: str
    set_at: datetime


class ProviderStatus(BaseModel):
    provider: str
    local: bool
    configured: bool
    reachable: bool | None              # local providers are asked live; external ones only on request
    key_source: Literal["saved", "environment"] | None = None
    key: SavedKeyView | None = None     # a key saved in the console: never the key, only its last 4 characters
    models: list[str]
    checked_at: datetime | None


class DiscoveredModels(BaseModel):
    provider: str
    models: list[str]
    checked_at: datetime | None
    error_code: str | None              # set when this check failed; models are then the last known list


class SetProviderKey(BaseModel):
    model_config = ConfigDict(extra="forbid")
    api_key: SecretStr                  # write-only: checked here, encrypted, never returned or logged
    base_url: Annotated[str, StringConstraints(max_length=300)] | None = None


class ModelTestResult(BaseModel):
    ok: bool
    error_code: str | None
    latency_ms: int | None = None


_PROFILE_COLUMNS = ("SELECT code, display_name, provider, model_name, purpose, max_output_tokens, temperature, enabled,"
                    " fallback_code, created_by IS NOT NULL AS removable FROM core.model_profiles WHERE removed_at IS NULL")


def _profiles(conn) -> list[ModelProfileView]:
    found = discovery.cached(conn)
    out = []
    for r in conn.execute(text(_PROFILE_COLUMNS + " ORDER BY code")).mappings():
        listed = found.get(r["provider"])
        out.append(ModelProfileView(
            **r, external=r["provider"] in EXTERNAL_PROVIDERS,
            # An empty list says nothing about one model (e.g. a server that is still starting): no flag then.
            model_listed=(r["model_name"] in listed.models) if listed and listed.models else None,
            models_checked_at=listed.checked_at if listed else None))
    return out


def _profile(conn, code: str) -> ModelProfileView:
    profile = next((m for m in _profiles(conn) if m.code == code), None)
    if profile is None:
        raise NotFound()
    return profile


def _routes(conn) -> list[RouteView]:
    rows = conn.execute(text(
        "SELECT r.department_id, d.name AS department_name, r.task_class, r.profile_code FROM core.model_routes r"
        " LEFT JOIN core.departments d ON d.company_id = r.company_id AND d.id = r.department_id"
        " ORDER BY r.department_id IS NOT NULL, d.name, r.task_class"
    )).mappings()
    return [RouteView(**r) for r in rows]


def _name_free(conn, display_name: str, except_code: str | None = None) -> None:
    if conn.execute(text("SELECT 1 FROM core.model_profiles WHERE removed_at IS NULL AND lower(display_name) = lower(:n)"
                         " AND code IS DISTINCT FROM :c"), {"n": display_name, "c": except_code}).first():
        raise Conflict("There is already a model profile with this name.", code="MODEL_PROFILE_NAME_TAKEN")


def code_for(display_name: str, taken: set[str]) -> str:
    """A code made from the name: lower-case letters, digits and _, a letter first, unique among all codes ever
    used in the company (removed profiles keep theirs)."""
    ascii_name = unicodedata.normalize("NFKD", display_name).encode("ascii", "ignore").decode().lower()
    base = re.sub(r"[^a-z0-9]+", "_", ascii_name).strip("_")[:36].rstrip("_")
    if base[:1].isdigit():
        base = f"m_{base}"
    if len(base) < 2:
        base = "profile"
    code, n = base, 2
    while code in taken:
        code, n = f"{base}_{n}", n + 1
    return code


@router.get("/models", response_model=list[ModelProfileView])
def api_models(p: Principal = Depends(current_principal)):
    """Configured AI model profiles, each flagged when its model is missing from the provider's latest list.
    Requires ``model.manage``."""
    p.require("model.manage")
    with tx(p) as conn:
        return _profiles(conn)


@router.post("/models", response_model=ModelProfileView, status_code=201)
def api_create_model(body: CreateModelProfile, p: Principal = Depends(current_principal)):
    """Add an AI model profile. The code is made from the name unless given; 409 when the code or the name is
    already used. Requires ``model.manage``."""
    p.require("model.manage")
    try:
        with tx(p) as conn:
            _name_free(conn, body.display_name)
            code = body.code or code_for(body.display_name, set(conn.execute(
                text("SELECT code FROM core.model_profiles")).scalars()))
            conn.execute(text(
                "INSERT INTO core.model_profiles (company_id, code, display_name, provider, model_name, purpose,"
                " max_output_tokens, temperature, enabled, created_by) VALUES (core.current_company_id(), :code,"
                " :display_name, :provider, :model_name, :purpose, :max_output_tokens, :temperature, :enabled, :u)"
            ), {**body.model_dump(), "code": code, "u": p.user_id})
            audit.record(conn, p.company_id, p.user_id, "model.profile_created", "model_profile", code,
                         {"provider": body.provider, "model_name": body.model_name})
            return _profile(conn, code)
    except IntegrityError as exc:
        raise Conflict("A model profile with this code already exists.") from exc


@router.patch("/models/{code}", response_model=ModelProfileView)
def api_update_model(code: Code, body: UpdateModelProfile, p: Principal = Depends(current_principal)):
    """Change a model profile (name, model, purpose, answer length, temperature, enabled); only the fields sent.
    The code and the provider never change (422 when sent). 404 when it does not exist. Requires ``model.manage``."""
    p.require("model.manage")
    with tx(p) as conn:
        changes = body.model_dump(exclude_unset=True, exclude_none=True)
        if "display_name" in changes:
            _name_free(conn, changes["display_name"], code)
        if changes:
            if conn.execute(text(f"UPDATE core.model_profiles SET {set_clause(changes)}, updated_at = now()"
                                 " WHERE code = :code AND removed_at IS NULL RETURNING code"),
                            {**changes, "code": code}).first() is None:
                raise NotFound()
            audit.record(conn, p.company_id, p.user_id, "model.profile_updated", "model_profile", code,
                         {k: str(v) for k, v in changes.items()})
        return _profile(conn, code)


@router.delete("/models/{code}", response_model=list[ModelProfileView])
def api_remove_model(code: Code, p: Principal = Depends(current_principal)):
    """Remove a profile an admin added (seeded profiles stay: 409 MODEL_PROFILE_BUILT_IN). Departments routed to it
    use the company default again and profiles falling back to it get no fallback; refused while it is the company
    default (409 MODEL_PROFILE_IS_DEFAULT). The profile is kept, disabled, so its code is never reused and usage
    history stays truthful. Requires ``model.manage``."""
    p.require("model.manage")
    with tx(p) as conn:
        row = conn.execute(text("SELECT created_by FROM core.model_profiles WHERE code = :c AND removed_at IS NULL"
                                " FOR UPDATE"), {"c": code}).first()
        if row is None:
            raise NotFound()
        if row.created_by is None:
            raise Conflict("Profiles that came with Abteilo can be disabled, not removed.", code="MODEL_PROFILE_BUILT_IN")
        if conn.execute(text("SELECT 1 FROM core.model_routes WHERE profile_code = :c AND department_id IS NULL"),
                        {"c": code}).first():
            raise Conflict("This profile is the company default. Route the company default to another profile first.",
                           code="MODEL_PROFILE_IS_DEFAULT")
        routes = conn.execute(text("DELETE FROM core.model_routes WHERE profile_code = :c RETURNING department_id,"
                                   " task_class"), {"c": code}).all()
        fallbacks = conn.execute(text("UPDATE core.model_profiles SET fallback_code = NULL, updated_at = now()"
                                      " WHERE fallback_code = :c RETURNING code"), {"c": code}).scalars().all()
        conn.execute(text("UPDATE core.model_profiles SET removed_at = now(), enabled = false, fallback_code = NULL,"
                          " updated_at = now() WHERE code = :c"), {"c": code})
        audit.record(conn, p.company_id, p.user_id, "model.profile_removed", "model_profile", code, {
            "routes_reset": [{"department_id": str(r.department_id), "task_class": r.task_class} for r in routes],
            "fallbacks_cleared": list(fallbacks)})
        return _profiles(conn)


class SetFallback(BaseModel):
    fallback_code: Code | None = None


@router.put("/models/{code}/fallback", response_model=ModelProfileView)
def api_set_fallback(code: Code, body: SetFallback, p: Principal = Depends(current_principal)):
    """Choose the model to use while this one is unavailable (null: none). Refused when it would point to itself,
    make a loop or a chain longer than 3. Requires ``model.manage``."""
    p.require("model.manage")
    with tx(p) as conn:
        fallbacks = dict(conn.execute(text("SELECT code, fallback_code FROM core.model_profiles WHERE removed_at IS NULL"
                                           " FOR UPDATE")).all())
        if code not in fallbacks or (body.fallback_code is not None and body.fallback_code not in fallbacks):
            raise NotFound()
        fallbacks[code] = body.fallback_code
        chain, cur = [code], body.fallback_code
        while cur is not None:
            if cur in chain:
                raise Invalid("This fallback would make a loop.", code="MODEL_FALLBACK_LOOP")
            chain.append(cur)
            cur = fallbacks[cur]
        # Every chain that runs through this profile must stay within the gateway's limit.
        for start in fallbacks:
            length, cur = 0, start
            while cur is not None and length <= gateway.MAX_CHAIN:
                length, cur = length + 1, fallbacks[cur]
            if length > gateway.MAX_CHAIN:
                raise Invalid(f"A fallback chain can hold at most {gateway.MAX_CHAIN} models.", code="MODEL_FALLBACK_TOO_LONG")
        conn.execute(text("UPDATE core.model_profiles SET fallback_code = :f, updated_at = now() WHERE code = :c"),
                     {"f": body.fallback_code, "c": code})
        audit.record(conn, p.company_id, p.user_id, "model.fallback_set", "model_profile", code,
                     {"fallback_code": body.fallback_code})
        return _profile(conn, code)


@router.get("/model-routes", response_model=list[RouteView])
def api_routes(p: Principal = Depends(current_principal)):
    """Which model profile answers which department and task class. Requires ``model.manage``."""
    p.require("model.manage")
    with tx(p) as conn:
        return _routes(conn)


@router.put("/model-routes", response_model=list[RouteView])
def api_set_route(body: SetRoute, p: Principal = Depends(current_principal)):
    """Route a department's task class (general or heavy) to a model profile. Requires ``model.manage``."""
    p.require("model.manage")
    with tx(p) as conn:
        if body.department_id is not None:
            load_department(conn, body.department_id)
        if conn.execute(text("SELECT 1 FROM core.model_profiles WHERE code = :c AND removed_at IS NULL"),
                        {"c": body.profile_code}).first() is None:
            raise NotFound()
        conn.execute(text(
            "INSERT INTO core.model_routes (id, company_id, department_id, task_class, profile_code)"
            " VALUES (gen_random_uuid(), core.current_company_id(), :d, :t, :p)"
            " ON CONFLICT (company_id, coalesce(department_id, '00000000-0000-0000-0000-000000000000'::uuid), task_class)"
            " DO UPDATE SET profile_code = EXCLUDED.profile_code, updated_at = now()"
        ), {"d": body.department_id, "t": body.task_class, "p": body.profile_code})
        audit.record(conn, p.company_id, p.user_id, "model.route_set", "model_route", body.task_class,
                     {"department_id": str(body.department_id) if body.department_id else None, "profile": body.profile_code})
        return _routes(conn)


@router.delete("/model-routes", response_model=list[RouteView])
def api_reset_route(department_id: UUID, task_class: Literal["general", "heavy"], p: Principal = Depends(current_principal)):
    """Remove a department override so the company default applies again."""
    p.require("model.manage")
    with tx(p) as conn:
        conn.execute(text("DELETE FROM core.model_routes WHERE department_id = :d AND task_class = :t"),
                     {"d": department_id, "t": task_class})
        audit.record(conn, p.company_id, p.user_id, "model.route_reset", "model_route", task_class,
                     {"department_id": str(department_id)})
        return _routes(conn)


def _external_ai_enabled(conn) -> bool:
    return bool(conn.execute(text("SELECT external_ai_enabled FROM core.company_settings")).scalar())


def _key_status(conn, provider: str) -> ProviderStatus:
    saved = credentials.saved_keys(conn).get(provider)
    source = "saved" if saved else "environment" if credentials.environment_has(provider) else None
    cache = discovery.cached(conn).get(provider)
    return ProviderStatus(
        provider=provider, local=False, configured=source is not None, reachable=None, key_source=source,
        key=SavedKeyView(last4=saved.last4, base_url=saved.base_url, set_by=saved.set_by, set_at=saved.set_at)
        if saved else None,
        models=cache.models if cache else [], checked_at=cache.checked_at if cache else None)


@router.get("/model-providers", response_model=list[ProviderStatus])
def api_providers(p: Principal = Depends(current_principal)):
    """Each AI provider: configured or not, the saved key's last 4 characters (never the key), and the models it
    offered when last checked. Local providers (Ollama, vLLM) are asked live; external ones only through
    ``GET /model-providers/{provider}/models``. Requires ``model.manage``."""
    p.require("model.manage")
    settings = get_settings()
    def probe(provider: str) -> list[str] | None:
        try:
            return discovery.list_models(provider, timeout=STATUS_PROBE_SECONDS)
        except ProviderError:
            return None

    # Both local servers at once and outside any transaction: a server that is down costs one short wait, and
    # holds no database connection meanwhile.
    asked = [x for x in LOCAL_PROVIDERS if x == "ollama" or settings.vllm_url]
    with ThreadPoolExecutor(max_workers=len(asked)) as pool:
        live = dict(zip(asked, pool.map(probe, asked)))
    with tx(p) as conn:
        for provider, models in live.items():
            if models is not None:
                discovery.store(conn, provider, models)
        found = discovery.cached(conn)
        external = [_key_status(conn, provider) for provider in credentials.KEY_PROVIDERS]
    local = []
    for provider in LOCAL_PROVIDERS:
        cache, configured = found.get(provider), provider == "ollama" or bool(settings.vllm_url)
        local.append(ProviderStatus(provider=provider, local=True, configured=configured,
                                    reachable=(live.get(provider) is not None) if configured else None,
                                    models=cache.models if cache else [], checked_at=cache.checked_at if cache else None))
    return local + external


@router.get("/model-providers/{provider}/models", response_model=DiscoveredModels)
def api_discover_models(provider: Provider, p: Principal = Depends(current_principal)):
    """Ask the provider which models it offers now and keep the list with the time checked. On failure
    ``error_code`` is set (EXTERNAL_AI_DISABLED, PROVIDER_NOT_CONFIGURED, PROVIDER_AUTH_FAILED, PROVIDER_TIMEOUT,
    ...) and the last known list is returned. External providers are only asked while external AI is enabled.
    Requires ``model.manage``."""
    p.require("model.manage")
    error, creds = None, None
    with tx(p) as conn:
        if provider in EXTERNAL_PROVIDERS:
            if not _external_ai_enabled(conn):
                error = "EXTERNAL_AI_DISABLED"
            else:
                try:
                    creds = credentials.resolve(conn, provider)
                except ProviderError as exc:
                    error = exc.code
                error = error or (None if creds else "PROVIDER_NOT_CONFIGURED")
    models: list[str] = []
    if error is None:                             # the call itself runs outside any transaction
        try:
            models = discovery.list_models(provider, creds)
        except ProviderError as exc:
            error = exc.code
    with tx(p) as conn:
        if error is None:
            discovery.store(conn, provider, models)
        cache = discovery.cached(conn).get(provider)
    return DiscoveredModels(provider=provider, models=cache.models if cache else [],
                            checked_at=cache.checked_at if cache else None, error_code=error)


@router.put("/model-providers/{provider}/key", response_model=ProviderStatus)
def api_set_provider_key(provider: credentials.KeyProvider, body: SetProviderKey,
                         p: Principal = Depends(current_principal)):
    """Save or replace the company's API key for Anthropic or an OpenAI-compatible service (with its https base
    URL). Write-only: the key is encrypted with ABTEILO_SECRETS_KEY (409 SECRETS_KEY_NOT_CONFIGURED without it) and
    only its last 4 characters are ever shown again. Takes precedence over the environment's key. The cached model
    list is dropped; ask the provider again. Requires ``model.manage``."""
    p.require("model.manage")
    key = credentials.check_key(provider, body.api_key)
    if provider == "openai_compatible":
        base_url = credentials.check_base_url(body.base_url or "")
    elif body.base_url:
        raise Invalid("Only an OpenAI-compatible service takes a base URL.", code="PROVIDER_URL_INVALID")
    else:
        base_url = None
    with tx(p) as conn:
        replaced = credentials.save(conn, p.company_id, p.user_id, provider, key, base_url)
        discovery.forget(conn, provider)
        audit.record(conn, p.company_id, p.user_id, "model.provider_key_replaced" if replaced else "model.provider_key_set",
                     "model_provider", provider, {"last4": key[-4:], "base_url": base_url})
        return _key_status(conn, provider)


@router.delete("/model-providers/{provider}/key", response_model=ProviderStatus)
def api_remove_provider_key(provider: credentials.KeyProvider, p: Principal = Depends(current_principal)):
    """Remove the company's saved key; the environment's key (if any) applies again. Profiles using this provider
    then fail over to their fallback. 404 when no key is saved. Requires ``model.manage``."""
    p.require("model.manage")
    with tx(p) as conn:
        before = credentials.remove(conn, provider)
        if before is None:
            raise NotFound()
        discovery.forget(conn, provider)
        audit.record(conn, p.company_id, p.user_id, "model.provider_key_removed", "model_provider", provider,
                     {"last4": before.last4, "base_url": before.base_url})
        return _key_status(conn, provider)


class _Ping(BaseModel):
    ok: bool


@router.post("/models/{code}/test", response_model=ModelTestResult)
def api_test_model(code: Code, p: Principal = Depends(current_principal)):
    """Send a short test prompt to a model profile and report the time taken or a safe error code (e.g.
    MODEL_NOT_FOUND when the provider does not accept the model, EXTERNAL_AI_DISABLED). Requires ``model.manage``."""
    p.require("model.manage")
    with tx(p) as conn:
        row = conn.execute(text("SELECT code, display_name, provider, model_name, temperature, external_ai_enabled"
                                " FROM core.model_profiles, core.company_settings WHERE code = :c AND removed_at IS NULL"),
                           {"c": code}).first()
    if row is None:
        raise NotFound()
    if row.provider in EXTERNAL_PROVIDERS and not row.external_ai_enabled:
        return ModelTestResult(ok=False, error_code="EXTERNAL_AI_DISABLED")
    profile = gateway.Profile(row.code, row.display_name, row.provider, row.model_name, 64, float(row.temperature))
    start = time.monotonic()
    try:
        gateway.complete(p, profile, output_model=_Ping, system="Reply with the JSON object {\"ok\": true}.",
                         messages=[ChatMessage("user", "ping")], stage="answer", task_class="general",
                         department_id=None, conversation_id=None, max_tokens=64)
        return ModelTestResult(ok=True, error_code=None, latency_ms=int((time.monotonic() - start) * 1000))
    except gateway.ModelUnavailable as exc:
        cause = exc.__cause__
        code_ = cause.code if isinstance(cause, ProviderError) else "MODEL_INVALID_OUTPUT" if isinstance(cause, ValueError) else exc.code
        return ModelTestResult(ok=False, error_code=code_)


# --- usage tracking -----------------------------------------------------------------
class UsageRow(BaseModel):
    day: datetime
    department_name: str | None
    profile_code: str
    runs: int
    errors: int
    input_tokens: int
    output_tokens: int
    avg_latency_ms: int


@router.get("/usage", response_model=list[UsageRow])
def api_usage(days: int = Query(7, ge=1, le=90), p: Principal = Depends(current_principal)):
    """AI calls per day, department and profile for the last ``days`` days (1-90): runs, errors, tokens and average
    latency. No message content. Requires ``ai.usage.read``."""
    p.require("ai.usage.read")
    with tx(p) as conn:
        rows = conn.execute(text(
            "SELECT date_trunc('day', r.created_at) AS day, d.name AS department_name, r.profile_code,"
            " count(*) AS runs, count(*) FILTER (WHERE r.status <> 'ok') AS errors,"
            " sum(r.input_tokens) AS input_tokens, sum(r.output_tokens) AS output_tokens,"
            " coalesce(avg(r.latency_ms) FILTER (WHERE r.status = 'ok'), 0)::int AS avg_latency_ms"
            " FROM core.ai_runs r LEFT JOIN core.departments d ON d.company_id = r.company_id AND d.id = r.department_id"
            " WHERE r.created_at > now() - make_interval(days => :days)"
            " GROUP BY 1, 2, 3 ORDER BY 1 DESC, 2 NULLS FIRST, 3 LIMIT 2000"
        ), {"days": days}).mappings()
        return [UsageRow(**r) for r in rows]


# --- data inventory and retention ---------------------------------------------------------
class DepartmentData(BaseModel):
    department_id: UUID
    department_name: str
    status: str
    documents: int
    projects: int
    tasks: int
    purchase_requests: int
    index_pending: int
    index_indexed: int
    index_failed: int


class DataInventory(BaseModel):
    departments: list[DepartmentData]
    leave_requests: int
    access_requests: int
    audit_events: int
    ai_runs: int
    conversations_note: str
    chat_retention_days: int | None
    last_purge_at: datetime | None
    embedding_model: str | None
    index_errors: dict[str, int]   # safe error code -> number of current versions that failed with it


class PurgeView(BaseModel):
    retention_days: int | None
    conversations_deleted: int
    runs_pseudonymised: int


@router.get("/data", response_model=DataInventory)
def api_data(p: Principal = Depends(current_principal)):
    """Data inventory per department: documents, projects, tasks, purchase requests and document indexing status.
    Requires ``company.settings.manage``."""
    p.require("company.settings.manage")
    with tx(p) as conn:
        depts = conn.execute(text(
            "SELECT d.id AS department_id, d.name AS department_name, d.status,"
            " (SELECT count(*) FROM core.documents x WHERE x.department_id = d.id) AS documents,"
            " (SELECT count(*) FROM core.projects x WHERE x.department_id = d.id AND x.deleted_at IS NULL) AS projects,"
            " (SELECT count(*) FROM core.tasks t JOIN core.projects x ON x.id = t.project_id WHERE x.department_id = d.id"
            "  AND t.deleted_at IS NULL AND x.deleted_at IS NULL) AS tasks,"
            " (SELECT count(*) FROM core.purchase_requests x WHERE x.department_id = d.id) AS purchase_requests,"
            " count(v.id) FILTER (WHERE v.index_status = 'pending') AS index_pending,"
            " count(v.id) FILTER (WHERE v.index_status = 'indexed') AS index_indexed,"
            " count(v.id) FILTER (WHERE v.index_status = 'failed') AS index_failed"
            " FROM core.departments d"
            " LEFT JOIN core.documents doc ON doc.company_id = d.company_id AND doc.department_id = d.id AND doc.status = 'active'"
            " LEFT JOIN core.document_versions v ON v.document_id = doc.id AND v.version = doc.current_version"
            " GROUP BY d.id ORDER BY d.name"
        )).mappings()
        counts = conn.execute(text(
            "SELECT (SELECT count(*) FROM core.leave_requests) AS leave_requests,"
            " (SELECT count(*) FROM core.access_requests) AS access_requests,"
            " (SELECT count(*) FROM core.audit_events) AS audit_events,"
            " (SELECT count(*) FROM core.ai_runs) AS ai_runs,"
            " (SELECT chat_retention_days FROM core.company_settings) AS chat_retention_days,"
            " (SELECT max(occurred_at) FROM core.audit_events WHERE action = 'retention.chats_purged') AS last_purge_at"
        )).mappings().one()
        errors = dict(conn.execute(text(
            "SELECT v.index_error_code, count(*) FROM core.document_versions v JOIN core.documents d"
            " ON d.id = v.document_id AND d.current_version = v.version"
            " WHERE v.index_error_code IS NOT NULL GROUP BY 1"
        )).all())
        embedder = get_embedder()
        return DataInventory(
            departments=[DepartmentData(**d) for d in depts],
            conversations_note="Chats are private to each employee and are not visible in this console.",
            embedding_model=embedder.model if embedder else None,
            index_errors=errors,
            **counts,
        )


class RetryView(BaseModel):
    requeued: int


@router.post("/index/retry", response_model=RetryView)
def api_retry_index(p: Principal = Depends(current_principal)):
    """Put failed document versions back in the indexing queue."""
    p.require("company.settings.manage")
    with tx(p) as conn:
        requeued = retry_failed(conn)
        audit.record(conn, p.company_id, p.user_id, "documents.index_retried", "company", p.company_id,
                     {"requeued": requeued})
        return RetryView(requeued=requeued)


@router.post("/retention/run", response_model=PurgeView)
def api_run_retention(p: Principal = Depends(current_principal)):
    """Run the retention purge now (expired chats, reports and logs) and report what was deleted. Requires
    ``company.settings.manage``."""
    p.require("company.settings.manage")
    result = retention.purge_company(p.company_id, p.user_id)
    return PurgeView(retention_days=result.retention_days, conversations_deleted=result.conversations_deleted,
                     runs_pseudonymised=result.runs_pseudonymised)


# --- audit -------------------------------------------------------------------------
class AuditView(BaseModel):
    id: int
    occurred_at: datetime
    actor_name: str | None
    action: str
    resource_type: str
    resource_id: str | None
    details: dict


@router.get("/audit", response_model=list[AuditView])
def api_audit(
    before_id: int | None = Query(None, ge=1),
    action_prefix: Annotated[str, StringConstraints(pattern=r"^[a-z_.]{1,60}$")] | None = None,
    limit: int = Query(100, ge=1, le=500),
    p: Principal = Depends(current_principal),
):
    """Audit events, newest first, optionally by action prefix; page with ``before_id`` (up to 500 per page).
    Requires ``audit.read``."""
    p.require("audit.read")
    with tx(p) as conn:
        rows = conn.execute(text(
            "SELECT a.id, a.occurred_at, u.display_name AS actor_name, a.action, a.resource_type, a.resource_id, a.details"
            " FROM core.audit_events a LEFT JOIN core.users u ON u.id = a.actor_user_id"
            " WHERE (CAST(:b AS bigint) IS NULL OR a.id < :b) AND (CAST(:pre AS text) IS NULL OR a.action LIKE :pre || '%')"
            " ORDER BY a.id DESC LIMIT :lim"
        ), {"b": before_id, "pre": action_prefix, "lim": limit}).mappings()
        return [AuditView(**r) for r in rows]


class GraphReadView(BaseModel):
    occurred_at: datetime
    actor_name: str | None
    operation: str
    root_kind: str | None
    root_ref_id: UUID | None
    target_ref_id: UUID | None
    depth: int
    outcome: str
    node_count: int
    request_id: str | None


@router.get("/graph-read-log", response_model=list[GraphReadView])
def api_graph_read_log(
    since: datetime,
    until: datetime,
    root_ref_id: UUID | None = None,
    limit: int = Query(500, ge=1, le=2000),
    p: Principal = Depends(current_principal),
):
    """Incident export (INT-09): who read which graph resource in a time window. Metadata only; no per-person
    statistics are offered anywhere. Every export is itself audited."""
    p.require("audit.read")
    if until <= since:
        raise Invalid("The end of the window must be after its start.")
    with tx(p) as conn:
        rows = conn.execute(text(
            "SELECT g.occurred_at, u.display_name AS actor_name, g.operation, g.root_kind, g.root_ref_id, g.target_ref_id,"
            " g.depth, g.outcome, g.node_count, g.request_id"
            " FROM core.graph_read_log g LEFT JOIN core.users u ON u.id = g.actor_user_id"
            " WHERE g.occurred_at >= :s AND g.occurred_at < :e"
            " AND (CAST(:r AS uuid) IS NULL OR g.root_ref_id = :r OR g.target_ref_id = :r)"
            " ORDER BY g.occurred_at, g.id LIMIT :lim"), {"s": since, "e": until, "r": root_ref_id, "lim": limit}).mappings()
        result = [GraphReadView(**r) for r in rows]
        audit.record(conn, p.company_id, p.user_id, "audit.graph_reads_exported", "company", p.company_id,
                     {"since": since.isoformat(), "until": until.isoformat(), "rows": len(result),
                      "root_ref_id": str(root_ref_id) if root_ref_id else None})
        return result
