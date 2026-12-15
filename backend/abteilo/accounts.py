"""Company settings, Sign-in and security: the company's mail domains and the people's accounts.

- Mail domains: the domains people sign in with. Each is proved with a DNS TXT record (`abteilo-verify=...`) before
  an account can be made on it. A domain is removed by status, never deleted, and not while people still use it.
- Accounts: an administrator adds a person with a work email on a verified domain. Abteilo makes a temporary password
  that is shown once; it works once, for 72 hours. At the first sign-in the person sets their own password and two-step
  verification. "New temporary password" starts that over (the old password and two-step setup stop working).

Everything here requires ``member.manage``.
"""

import re
import secrets
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID, uuid4

import dns.exception
import dns.resolver
from fastapi import APIRouter, Depends
from pydantic import BaseModel, EmailStr, StringConstraints
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from abteilo import audit, company, security
from abteilo.authz import Principal
from abteilo.config import get_settings
from abteilo.deps import current_principal, load_department, tx
from abteilo.errors import Conflict, Forbidden, Invalid, NotFound

router = APIRouter(prefix="/api/admin", tags=["admin"])

Provider = Literal["Microsoft 365", "Google Workspace", "Another mail server"]
DOMAIN_PATTERN = r"^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$"
DNS_SECONDS = 4.0
RESERVED_TLDS = {"example", "test", "localhost", "invalid"}


def lookup_txt(domain: str) -> list[str]:
    """The TXT records of `domain`, or [] when there are none or DNS does not answer in time. Tests replace this."""
    try:
        answer = dns.resolver.resolve(domain, "TXT", lifetime=DNS_SECONDS)
    except (dns.exception.DNSException, OSError):
        return []
    return [b"".join(r.strings).decode("utf-8", "replace") for r in answer]


class MailDomainView(BaseModel):
    id: UUID
    domain: str
    provider: Provider
    status: Literal["pending", "verified"]
    verify_token: str
    people: int


class AccountView(BaseModel):
    user_id: UUID
    display_name: str
    email: str
    department: str | None
    state: Literal["active", "waiting", "expired", "used", "setup", "disabled"]
    two_step: bool
    temporary_until: datetime | None


class SignInRules(BaseModel):
    temporary_hours: int
    max_failures: int
    window_minutes: int


class SignInSettings(BaseModel):
    domains: list[MailDomainView]
    accounts: list[AccountView]
    departments: list[dict]
    rules: SignInRules


class NewDomain(BaseModel):
    domain: Annotated[str, StringConstraints(strip_whitespace=True, to_lower=True, min_length=4, max_length=253)]
    provider: Provider


class NewAccount(BaseModel):
    display_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=120)]
    email: EmailStr
    department_id: UUID


class TemporaryPassword(BaseModel):
    account: AccountView
    temporary_password: str
    expires_at: datetime


def _domains(conn) -> list[MailDomainView]:
    rows = conn.execute(text(
        "SELECT d.id, d.domain, d.provider, d.status, d.verify_token,"
        " (SELECT count(*) FROM core.memberships m JOIN core.users u ON u.id = m.user_id"
        "   WHERE m.company_id = d.company_id AND m.status = 'active' AND split_part(u.email, '@', 2) = d.domain) AS people"
        " FROM core.company_mail_domains d WHERE d.status <> 'removed' ORDER BY d.created_at")).mappings().all()
    return [MailDomainView(**r) for r in rows]


def _accounts(conn, user_id: UUID | None = None) -> list[AccountView]:
    rows = conn.execute(text(
        "SELECT u.id AS user_id, u.display_name, u.email, m.status AS member_status, u.temporary_password_until,"
        " u.temporary_password_used_at, u.setup_pending, (f.confirmed_at IS NOT NULL) AS two_step,"
        " (SELECT d.name FROM core.role_assignments ra JOIN core.departments d"
        "   ON d.company_id = ra.company_id AND d.id = ra.department_id"
        "   WHERE ra.user_id = u.id AND ra.revoked_at IS NULL ORDER BY ra.granted_at LIMIT 1) AS department,"
        " u.temporary_password_until <= now() AS expired"
        " FROM core.memberships m JOIN core.users u ON u.id = m.user_id"
        " LEFT JOIN core.user_mfa f ON f.user_id = u.id"
        " WHERE m.company_id = core.current_company_id() AND (CAST(:u AS uuid) IS NULL OR u.id = :u)"
        " ORDER BY u.display_name LIMIT 1000"), {"u": user_id}).mappings().all()
    out = []
    for r in rows:
        if r["member_status"] != "active":
            state = "disabled"
        elif r["temporary_password_until"] is not None:
            state = "used" if r["temporary_password_used_at"] else "expired" if r["expired"] else "waiting"
        elif r["setup_pending"]:
            state = "setup"
        else:
            state = "active"
        out.append(AccountView(user_id=r["user_id"], display_name=r["display_name"], email=r["email"],
                               department=r["department"], state=state, two_step=r["two_step"],
                               temporary_until=r["temporary_password_until"] if state in ("waiting", "expired") else None))
    return out


def _domain(conn, domain_id: UUID):
    row = conn.execute(text("SELECT id, domain, status FROM core.company_mail_domains WHERE id = :i AND status <> 'removed'"
                            " FOR UPDATE"), {"i": domain_id}).first()
    if row is None:
        raise NotFound()
    return row


@router.get("/sign-in", response_model=SignInSettings)
def api_sign_in(p: Principal = Depends(current_principal)):
    """Mail domains, accounts and the sign-in rules in force."""
    p.require("member.manage")
    settings = get_settings()
    with tx(p) as conn:
        departments = conn.execute(text("SELECT id, name FROM core.departments WHERE status = 'active' ORDER BY name")).all()
        return SignInSettings(
            domains=_domains(conn), accounts=_accounts(conn),
            departments=[{"id": str(d.id), "name": d.name} for d in departments],
            rules=SignInRules(temporary_hours=security.TEMPORARY_PASSWORD_HOURS, max_failures=settings.login_max_failures,
                              window_minutes=settings.login_window_minutes))


@router.post("/mail-domains", response_model=MailDomainView, status_code=201)
def api_add_domain(body: NewDomain, p: Principal = Depends(current_principal)):
    """Add a domain; it waits for its DNS record before accounts can be made on it."""
    p.require("member.manage")
    if not re.fullmatch(DOMAIN_PATTERN, body.domain):
        raise Invalid("That is not a domain, for example bina.example.", "DOMAIN_INVALID")
    try:
        with tx(p) as conn:
            domain_id = uuid4()
            conn.execute(text(
                "INSERT INTO core.company_mail_domains (id, company_id, domain, provider, verify_token, created_by)"
                " VALUES (:i, :c, :d, :p, :t, :u)"),
                {"i": domain_id, "c": p.company_id, "d": body.domain, "p": body.provider,
                 "t": "abteilo-verify=" + secrets.token_hex(12), "u": p.user_id})
            audit.record(conn, p.company_id, p.user_id, "mail_domain.added", "mail_domain", domain_id, {"domain": body.domain})
            return next(d for d in _domains(conn) if d.id == domain_id)
    except IntegrityError as exc:
        raise Conflict(f"{body.domain} is already on the list.", "DOMAIN_TAKEN") from exc


@router.post("/mail-domains/{domain_id}/check", response_model=MailDomainView)
def api_check_domain(domain_id: UUID, p: Principal = Depends(current_principal)):
    """Look up the domain's TXT records; the domain is verified when one of them is its token."""
    p.require("member.manage")
    with tx(p) as conn:
        row = conn.execute(text("SELECT domain, verify_token, status FROM core.company_mail_domains"
                                " WHERE id = :i AND status <> 'removed'"), {"i": domain_id}).first()
    if row is None:
        raise NotFound()
    if row.status == "pending":
        # Reserved test domains (RFC 2606/6761) can never have DNS records; outside production they count as proved,
        # so a demo or development company can add people. The lookup runs outside any transaction: DNS can be slow.
        reserved = get_settings().environment != "production" and row.domain.rsplit(".", 1)[-1] in RESERVED_TLDS
        if not reserved and row.verify_token not in lookup_txt(row.domain):
            raise Conflict(f"No TXT record {row.verify_token} on {row.domain} yet. DNS changes can take up to an hour.",
                           "DOMAIN_NOT_VERIFIED")
        with tx(p) as conn:
            conn.execute(text("UPDATE core.company_mail_domains SET status = 'verified', verified_at = now()"
                              " WHERE id = :i AND status = 'pending'"), {"i": domain_id})
            audit.record(conn, p.company_id, p.user_id, "mail_domain.verified", "mail_domain", domain_id)
    with tx(p) as conn:
        return next(d for d in _domains(conn) if d.id == domain_id)


@router.post("/mail-domains/{domain_id}/remove", status_code=204)
def api_remove_domain(domain_id: UUID, p: Principal = Depends(current_principal)):
    """Take a domain off the list; refused while active people sign in with it."""
    p.require("member.manage")
    with tx(p) as conn:
        row = _domain(conn, domain_id)
        if next(d for d in _domains(conn) if d.id == domain_id).people:
            raise Conflict(f"People still sign in with {row.domain}. Move them first.", "DOMAIN_IN_USE")
        conn.execute(text("UPDATE core.company_mail_domains SET status = 'removed', removed_at = now(), verified_at = NULL"
                          " WHERE id = :i"), {"i": domain_id})
        audit.record(conn, p.company_id, p.user_id, "mail_domain.removed", "mail_domain", domain_id)


@router.post("/accounts", response_model=TemporaryPassword, status_code=201)
def api_add_account(body: NewAccount, p: Principal = Depends(current_principal)):
    """Add a person on a verified domain, as a member of one department, with a temporary password shown once."""
    p.require("member.manage")
    email = body.email.strip().lower()
    try:
        with tx(p) as conn:
            verified = conn.execute(text("SELECT domain FROM core.company_mail_domains WHERE status = 'verified'"
                                         " ORDER BY domain")).scalars().all()
            if email.split("@")[1] not in verified:
                raise Invalid(f"{email} is not on a verified company domain ({', '.join(verified) or 'none yet'}).",
                              "DOMAIN_NOT_VERIFIED")
            load_department(conn, body.department_id)
            user_id = company.add_member(conn, p.company_id, p.user_id, email=email, display_name=body.display_name,
                                         password=security.new_temporary_password(), title=None)
            company.assign_role(conn, p.company_id, user_id, "department_member", body.department_id, p.user_id)
            password, until = security.set_temporary_password(conn, user_id)
            audit.record(conn, p.company_id, p.user_id, "member.temporary_password", "user", user_id)
            return TemporaryPassword(account=_accounts(conn, user_id)[0], temporary_password=password, expires_at=until)
    except IntegrityError as exc:
        raise Conflict(f"There is already an account for {email}.", "ACCOUNT_TAKEN") from exc


@router.post("/members/{user_id}/temporary-password", response_model=TemporaryPassword)
def api_new_temporary_password(user_id: UUID, p: Principal = Depends(current_principal)):
    """A new temporary password: the current password and two-step setup stop working, every session ends, and the
    person sets both up again at the next sign-in."""
    p.require("member.manage")
    if user_id == p.user_id:
        raise Forbidden("Change your own password from your account, not the console.")
    with tx(p) as conn:
        if conn.execute(text("SELECT 1 FROM core.memberships WHERE company_id = core.current_company_id()"
                             " AND user_id = :u AND status = 'active'"), {"u": user_id}).first() is None:
            raise NotFound()
        password, until = security.set_temporary_password(conn, user_id)
        security.clear_mfa(conn, user_id)
        security.revoke_user_sessions(conn, user_id)
        audit.record(conn, p.company_id, p.user_id, "member.temporary_password", "user", user_id)
        return TemporaryPassword(account=_accounts(conn, user_id)[0], temporary_password=password, expires_at=until)
