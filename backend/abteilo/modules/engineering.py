"""Engineering: projects, their status workflows, tasks and comments (the Work Hub).

Who sees a project depends on its access setting:
- ``department``: people with ``engineering.project.read`` in the project's department;
- ``company``: every member of the company (reading only);
- ``private``: its lead, its creator, the people added to it, and people who manage projects in its department.

Changes need permissions in the project's department: ``engineering.project.manage`` to create, edit or delete a
project and to edit its workflow, ``engineering.task.write`` to create, change, delete or comment on tasks. A task
moved to another project needs it in both. Assignees and leads must be active members.

A project marked ``done`` or ``archived`` takes no new tasks; tasks of an archived project can no longer be changed.

Deleting a project or a task moves it to the recycle bin (``deleted_at``): it disappears everywhere, but the row stays,
because the application role cannot delete business data (DATA-01). Its key is never given out again.

Each project has its own statuses (each in a category: to do, in progress, blocked, done) and the moves allowed
between them. The database holds a task to one of its project's statuses and a dependency to a task of the same
project; this module checks the moves, the workflow's shape and that dependencies never loop.
"""

import re
from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field, StringConstraints, model_validator
from sqlalchemy import Connection, text

from abteilo import audit
from abteilo.authz import Principal
from abteilo.db import set_clause
from abteilo.deps import current_principal, load_department, tx
from abteilo.errors import Conflict, Forbidden, Invalid, NotFound

router = APIRouter(prefix="/api/engineering", tags=["engineering"])

ProjectStatus = Literal["planned", "active", "blocked", "done", "archived"]
Category = Literal["todo", "progress", "blocked", "done"]
BoardType = Literal["scrum", "kanban"]
Access = Literal["department", "company", "private"]
Kind = Literal["task", "story", "bug"]
Priority = Literal["highest", "high", "medium", "low", "lowest"]
StatusKey = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{0,31}$")]

MAX_PROJECTS, MAX_TASKS, MAX_COMMENTS = 300, 3000, 200
CLOSED_FOR_NEW_TASKS = ("done", "archived")


class StatusView(BaseModel):
    key: str
    name: str
    category: Category


class WorkflowView(BaseModel):
    name: str
    any_move: bool
    statuses: list[StatusView]
    moves: dict[str, list[str]]


class ProjectView(BaseModel):
    id: UUID
    department_id: UUID
    department_name: str | None = None
    code: str
    name: str
    description: str
    status: ProjectStatus
    board_type: BoardType = "scrum"
    lead_id: UUID | None = None
    lead_name: str | None = None
    access: Access = "department"
    start_date: date | None = None
    target_date: date | None = None
    created_by: UUID | None = None
    member_ids: list[UUID] = []
    task_count: int = 0
    done_tasks: int = 0
    open_tasks: int
    blocked_tasks: int
    can_manage: bool = False
    can_write: bool = False
    workflow: WorkflowView | None = None
    updated_at: datetime


class TaskView(BaseModel):
    id: UUID
    project_id: UUID
    num: int = 0
    key: str = ""
    title: str
    description: str = ""
    kind: Kind = "task"
    priority: Priority = "medium"
    rank: float = 0
    in_sprint: bool = True
    status: str
    status_name: str = ""
    status_category: Category = "todo"
    assignee_id: UUID | None
    assignee_name: str | None
    assignee_active: bool | None = None   # live membership; None when unassigned
    reporter_name: str | None = None
    start_date: date | None = None
    due_date: date | None
    after_task_id: UUID | None = None
    comment_count: int = 0
    updated_at: datetime


class HubView(BaseModel):
    projects: list[ProjectView]
    tasks: list[TaskView]
    complete: bool


class CommentView(BaseModel):
    id: UUID
    author_name: str
    body: str
    created_at: datetime


Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=60)]
NewCode = Annotated[str, StringConstraints(pattern=r"^[A-Z][A-Z0-9]{1,5}$")]


class _Dates(BaseModel):
    @model_validator(mode="after")
    def _ordered(self):
        start, end = getattr(self, "start_date", None), getattr(self, "target_date", None) or getattr(self, "due_date", None)
        if start and end and end < start:
            raise ValueError("The end date is before the start date.")
        return self


class CreateProject(_Dates):
    code: NewCode
    name: Name
    description: Annotated[str, StringConstraints(max_length=4000)] = ""
    board_type: BoardType = "scrum"
    lead_id: UUID | None = None
    access: Access = "department"
    start_date: date | None = None
    target_date: date | None = None
    member_ids: list[UUID] = Field(default_factory=list, max_length=200)


class UpdateProject(_Dates):
    """Only the fields sent change. The key changes only while the project has no tasks."""
    status: ProjectStatus | None = None
    code: NewCode | None = None
    name: Name | None = None
    description: Annotated[str, StringConstraints(max_length=4000)] | None = None
    department_id: UUID | None = None
    board_type: BoardType | None = None
    lead_id: UUID | None = None
    access: Access | None = None
    start_date: date | None = None
    target_date: date | None = None
    member_ids: list[UUID] | None = Field(default=None, max_length=200)


class StatusIn(BaseModel):
    ref: Annotated[str, StringConstraints(min_length=1, max_length=40)]   # an existing key, or any id for a new status
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=24)]
    category: Category


class SetWorkflow(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
    any_move: bool
    statuses: list[StatusIn] = Field(min_length=2, max_length=12)
    moves: list[tuple[str, str]] = Field(default_factory=list, max_length=144)


class CreateTask(_Dates):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=200)]
    description: Annotated[str, StringConstraints(max_length=8000)] = ""
    kind: Kind = "task"
    priority: Priority = "medium"
    status: StatusKey | None = None   # None: the workflow's first status
    assignee_id: UUID | None = None
    in_sprint: bool = True
    start_date: date | None = None
    due_date: date | None = None
    after_task_id: UUID | None = None


class UpdateTask(_Dates):
    """Only the fields sent change."""
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=200)] | None = None
    description: Annotated[str, StringConstraints(max_length=8000)] | None = None
    kind: Kind | None = None
    priority: Priority | None = None
    rank: float | None = Field(default=None, allow_inf_nan=False)
    status: StatusKey | None = None
    assignee_id: UUID | None = None
    in_sprint: bool | None = None
    start_date: date | None = None
    due_date: date | None = None
    after_task_id: UUID | None = None
    project_id: UUID | None = None


class AddComment(BaseModel):
    body: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]


# --- Who may read a project -------------------------------------------------------------------------------------

def visible_projects(p: Principal, alias: str = "p", prefix: str = "") -> tuple[str, dict]:
    """SQL condition (on project alias ``p``) for the projects the person may read, with its parameters. ``prefix``
    names the parameters apart when the condition is embedded in another query with its own."""
    a, k = alias, prefix
    sql = (
        f"({a}.access = 'company'"
        f" OR ({a}.access = 'department' AND (:{k}read_all OR {a}.department_id = ANY(CAST(:{k}read_d AS uuid[]))))"
        f" OR ({a}.access = 'private' AND ((:{k}manage_all OR {a}.department_id = ANY(CAST(:{k}manage_d AS uuid[])))"
        f"     OR {a}.lead_id = :{k}me OR {a}.created_by = :{k}me OR EXISTS (SELECT 1 FROM core.project_members {a}m"
        f"        WHERE {a}m.company_id = {a}.company_id AND {a}m.project_id = {a}.id AND {a}m.user_id = :{k}me))))"
    )
    return sql, {
        f"{k}read_all": p.has_company_wide("engineering.project.read"),
        f"{k}read_d": [str(d) for d in p.departments_with("engineering.project.read")],
        f"{k}manage_all": p.has_company_wide("engineering.project.manage"),
        f"{k}manage_d": [str(d) for d in p.departments_with("engineering.project.manage")],
        f"{k}me": p.user_id,
    }


_PROJECT_SQL = """
SELECT p.id, p.department_id, d.name AS department_name, p.code, p.name, p.description, p.status, p.board_type,
       p.lead_id, lu.display_name AS lead_name, p.access, p.start_date, p.target_date, p.created_by, p.updated_at,
       p.workflow_name, p.any_move,
       coalesce((SELECT array_agg(pm.user_id ORDER BY pm.user_id) FROM core.project_members pm
                 WHERE pm.company_id = p.company_id AND pm.project_id = p.id), '{{}}') AS member_ids,
       count(t.id) AS task_count,
       count(t.id) FILTER (WHERE s.category = 'done') AS done_tasks,
       count(t.id) FILTER (WHERE s.category <> 'done') AS open_tasks,
       count(t.id) FILTER (WHERE s.category = 'blocked') AS blocked_tasks
FROM core.projects p
JOIN core.departments d ON d.company_id = p.company_id AND d.id = p.department_id
LEFT JOIN core.users lu ON lu.id = p.lead_id
LEFT JOIN core.tasks t ON t.company_id = p.company_id AND t.project_id = p.id AND t.deleted_at IS NULL
LEFT JOIN core.project_statuses s ON s.company_id = t.company_id AND s.project_id = t.project_id AND s.key = t.status
WHERE p.deleted_at IS NULL AND {where}
GROUP BY p.id, d.name, lu.display_name ORDER BY p.code LIMIT {limit}
"""

_TASK_SQL = """
SELECT t.id, t.project_id, t.num, p.code || '-' || t.num AS key, t.title, t.description, t.kind, t.priority, t.rank,
       t.in_sprint, t.status, s.name AS status_name, s.category AS status_category, t.assignee_id,
       u.display_name AS assignee_name,
       CASE WHEN t.assignee_id IS NULL THEN NULL ELSE EXISTS (SELECT 1 FROM core.memberships am
            JOIN core.users au ON au.id = am.user_id WHERE am.company_id = t.company_id AND am.user_id = t.assignee_id
            AND am.status = 'active' AND au.status = 'active') END AS assignee_active,
       r.display_name AS reporter_name, t.start_date, t.due_date, t.after_task_id,
       (SELECT count(*) FROM core.task_comments c WHERE c.company_id = t.company_id AND c.task_id = t.id) AS comment_count,
       t.updated_at
FROM core.tasks t
JOIN core.projects p ON p.company_id = t.company_id AND p.id = t.project_id
JOIN core.project_statuses s ON s.company_id = t.company_id AND s.project_id = t.project_id AND s.key = t.status
LEFT JOIN core.users u ON u.id = t.assignee_id
LEFT JOIN core.users r ON r.id = t.created_by
WHERE t.deleted_at IS NULL AND {where}
ORDER BY array_position(ARRAY['highest','high','medium','low','lowest'], t.priority), t.rank, t.created_at
LIMIT {limit}
"""


def _workflows(conn: Connection, project_ids: list[UUID]) -> dict[UUID, tuple[list[StatusView], dict[str, list[str]]]]:
    out: dict[UUID, tuple[list[StatusView], dict[str, list[str]]]] = {pid: ([], {}) for pid in project_ids}
    if not project_ids:
        return out
    for r in conn.execute(text("SELECT project_id, key, name, category FROM core.project_statuses"
                               " WHERE project_id = ANY(:ids) ORDER BY project_id, position"), {"ids": project_ids}):
        out[r.project_id][0].append(StatusView(key=r.key, name=r.name, category=r.category))
    for r in conn.execute(text("SELECT project_id, from_key, to_key FROM core.project_status_moves"
                               " WHERE project_id = ANY(:ids) ORDER BY project_id, from_key, to_key"), {"ids": project_ids}):
        out[r.project_id][1].setdefault(r.from_key, []).append(r.to_key)
    return out


def _views(conn: Connection, p: Principal, rows) -> list[ProjectView]:
    rows = list(rows)
    flows = _workflows(conn, [r["id"] for r in rows])
    views = []
    for r in rows:
        statuses, moves = flows[r["id"]]
        views.append(ProjectView(
            **{k: v for k, v in r.items() if k not in ("workflow_name", "any_move")},
            can_manage=p.can("engineering.project.manage", r["department_id"]),
            can_write=p.can("engineering.task.write", r["department_id"]),
            workflow=WorkflowView(name=r["workflow_name"], any_move=r["any_move"], statuses=statuses, moves=moves)))
    return views


def list_projects(conn: Connection, p: Principal, department_id: UUID) -> list[ProjectView]:
    """The department's projects the person may read, with task counts by category."""
    p.require("engineering.project.read", department_id)
    visible, params = visible_projects(p)
    rows = conn.execute(text(_PROJECT_SQL.format(where=f"p.department_id = :d AND {visible}", limit=200)),
                        {**params, "d": department_id}).mappings()
    return _views(conn, p, rows)


def get_project(conn: Connection, p: Principal, project_ref: str | UUID) -> tuple[ProjectView, list[TaskView]]:
    """Look up by id or by code; 404 unless the person may read it."""
    visible, params = visible_projects(p)
    where, ref = ("p.id = :ref", project_ref) if isinstance(project_ref, UUID) else ("p.code = :ref", project_ref.upper())
    row = conn.execute(text(_PROJECT_SQL.format(where=f"{where} AND {visible}", limit=1)), {**params, "ref": ref}).mappings().first()
    if row is None:
        raise NotFound()
    project = _views(conn, p, [row])[0]
    tasks = conn.execute(text(_TASK_SQL.format(where="t.project_id = :p", limit=500)), {"p": project.id}).mappings()
    return project, [TaskView(**t) for t in tasks]


def hub(conn: Connection, p: Principal) -> HubView:
    """Every project the person may read in an active department with the projects module, and their tasks."""
    visible, params = visible_projects(p)
    where = (f"d.status = 'active' AND p.status <> 'archived' AND EXISTS (SELECT 1 FROM core.department_modules m"
             f" WHERE m.company_id = d.company_id AND m.department_id = d.id AND m.module_code = 'projects') AND {visible}")
    projects = _views(conn, p, conn.execute(text(_PROJECT_SQL.format(where=where, limit=MAX_PROJECTS + 1)), params).mappings())
    ids = [x.id for x in projects[:MAX_PROJECTS]]
    tasks = [TaskView(**t) for t in conn.execute(
        text(_TASK_SQL.format(where="t.project_id = ANY(:ids)", limit=MAX_TASKS + 1)), {"ids": ids}).mappings()]
    return HubView(projects=projects[:MAX_PROJECTS], tasks=tasks[:MAX_TASKS],
                   complete=len(projects) <= MAX_PROJECTS and len(tasks) <= MAX_TASKS)


# --- Helpers ----------------------------------------------------------------------------------------------------

def _project_row(conn: Connection, p: Principal, project_id: UUID):
    """The project as the person may read it, or 404."""
    visible, params = visible_projects(p)
    row = conn.execute(text(f"SELECT p.id, p.code, p.name, p.department_id, p.status, p.board_type, p.any_move, p.task_counter"
                            f" FROM core.projects p WHERE p.id = :pid AND p.deleted_at IS NULL AND {visible}"), {**params, "pid": project_id}).first()
    if row is None:
        raise NotFound()
    return row


def _project_department(conn: Connection, project_id: UUID) -> UUID:
    row = conn.execute(text("SELECT department_id FROM core.projects WHERE id = :p"), {"p": project_id}).first()
    if row is None:
        raise NotFound()
    return row.department_id


def _require_member(conn: Connection, user_id: UUID | None, what: str = "Assignee") -> None:
    """Refuses (422) someone who is not an active member of the company; None means nobody."""
    if user_id is not None and not conn.execute(
        text("SELECT 1 FROM core.memberships m JOIN core.users u ON u.id = m.user_id"
             " WHERE m.company_id = core.current_company_id() AND m.user_id = :u AND m.status = 'active' AND u.status = 'active'"),
        {"u": user_id},
    ).first():
        raise Invalid(f"{what} is not an active member.")


def _projects_department(conn: Connection, department_id: UUID) -> None:
    load_department(conn, department_id, "projects")


def _check_name(conn: Connection, name: str, project_id: UUID | None) -> None:
    if conn.execute(text("SELECT 1 FROM core.projects WHERE lower(name) = lower(:n) AND id IS DISTINCT FROM :p AND deleted_at IS NULL"),
                    {"n": name, "p": project_id}).first():
        raise Invalid("A project with this name already exists.", code="PROJECT_NAME_TAKEN")


def _check_code(conn: Connection, code: str, project_id: UUID | None) -> None:
    taken = conn.execute(text("SELECT name FROM core.projects WHERE code = :c AND id IS DISTINCT FROM :p"),
                         {"c": code, "p": project_id}).scalar()
    if taken is not None:
        raise Invalid(f"{code} is already used by another project.", code="PROJECT_KEY_TAKEN")


def _set_members(conn: Connection, project_id: UUID, member_ids: list[UUID]) -> None:
    for uid in set(member_ids):
        _require_member(conn, uid, "A person added")
    conn.execute(text("DELETE FROM core.project_members WHERE project_id = :p AND NOT (user_id = ANY(:keep))"),
                 {"p": project_id, "keep": list(set(member_ids))})
    for uid in set(member_ids):
        conn.execute(text("INSERT INTO core.project_members (company_id, project_id, user_id)"
                          " VALUES (core.current_company_id(), :p, :u) ON CONFLICT DO NOTHING"), {"p": project_id, "u": uid})


def _next_rank(conn: Connection) -> float:
    return float(conn.execute(text("SELECT coalesce(max(rank), 0) + 1 FROM core.tasks")).scalar())


def _check_after(conn: Connection, task_id: UUID | None, project_id: UUID, after_id: UUID | None) -> None:
    """The task it starts after must be in the same project and must not (indirectly) wait for this task."""
    if after_id is None:
        return
    if after_id == task_id:
        raise Invalid("A task cannot start after itself.", code="TASK_DEPENDENCY_INVALID")
    if not conn.execute(text("SELECT 1 FROM core.tasks WHERE id = :a AND project_id = :p AND deleted_at IS NULL"), {"a": after_id, "p": project_id}).first():
        raise Invalid("A task can only start after a task of the same project.", code="TASK_DEPENDENCY_INVALID")
    if task_id is not None and conn.execute(text("""
        WITH RECURSIVE chain(id, depth) AS (
            SELECT after_task_id, 1 FROM core.tasks WHERE id = :a
            UNION ALL SELECT t.after_task_id, c.depth + 1 FROM core.tasks t JOIN chain c ON t.id = c.id
            WHERE c.id IS NOT NULL AND c.depth < 1000)
        SELECT 1 FROM chain WHERE id = :t LIMIT 1"""), {"a": after_id, "t": task_id}).first():
        raise Invalid("That would make the two tasks wait for each other.", code="TASK_DEPENDENCY_LOOP")


def _status_names(conn: Connection, project_id: UUID) -> dict[str, str]:
    return dict(conn.execute(text("SELECT key, name FROM core.project_statuses WHERE project_id = :p ORDER BY position"),
                             {"p": project_id}).all())


def _check_move(conn: Connection, project, current: str, to: str) -> None:
    names = _status_names(conn, project.id)
    if to not in names:
        raise Invalid(f"{project.code}'s workflow has no such status.", code="TASK_STATUS_UNKNOWN")
    if to == current or project.any_move:
        return
    allowed = conn.execute(text("SELECT to_key FROM core.project_status_moves WHERE project_id = :p AND from_key = :f"),
                           {"p": project.id, "f": current}).scalars().all()
    if to not in allowed:
        options = ", ".join(names[k] for k in names if k in allowed) or "nothing"
        raise Conflict(f"A task cannot move from {names.get(current, current)} to {names[to]}. The workflow allows: {options}.",
                       code="TASK_MOVE_NOT_ALLOWED")


def _one_task(conn: Connection, task_id: UUID) -> TaskView:
    row = conn.execute(text(_TASK_SQL.format(where="t.id = :t", limit=1)), {"t": task_id}).mappings().first()
    if row is None:
        raise NotFound()
    return TaskView(**row)


def _touch(conn: Connection, *project_ids: UUID) -> None:
    conn.execute(text("UPDATE core.projects SET updated_at = now() WHERE id = ANY(:p)"), {"p": list(project_ids)})


# --- Projects ---------------------------------------------------------------------------------------------------

@router.get("/hub", response_model=HubView)
def api_hub(p: Principal = Depends(current_principal)):
    """Everything the Work Hub shows: readable projects with their workflows, and their tasks."""
    with tx(p) as conn:
        return hub(conn, p)


@router.get("/{department_id}/projects", response_model=list[ProjectView])
def api_list_projects(department_id: UUID, p: Principal = Depends(current_principal)):
    """Projects of an engineering department."""
    with tx(p) as conn:
        load_department(conn, department_id, "projects")
        return list_projects(conn, p, department_id)


@router.post("/{department_id}/projects", response_model=ProjectView, status_code=201)
def api_create_project(department_id: UUID, body: CreateProject, p: Principal = Depends(current_principal)):
    """Create a project with its default workflow. 422 when the key or the name is already used."""
    with tx(p) as conn:
        _projects_department(conn, department_id)
        p.require("engineering.project.manage", department_id)
        _check_code(conn, body.code, None)
        _check_name(conn, body.name, None)
        _require_member(conn, body.lead_id, "The project lead")
        project_id = uuid4()
        conn.execute(
            text(
                "INSERT INTO core.projects (id, company_id, department_id, code, name, description, board_type, lead_id,"
                " access, start_date, target_date, workflow_name, created_by)"
                " VALUES (:id, core.current_company_id(), :d, :code, :n, :desc, :bt, :lead, :acc, :sd, :td, :wf, :u)"
            ),
            {"id": project_id, "d": department_id, "code": body.code, "n": body.name, "desc": body.description,
             "bt": body.board_type, "lead": body.lead_id, "acc": body.access, "sd": body.start_date,
             "td": body.target_date, "wf": "Simple workflow" if body.board_type == "kanban" else "Software workflow",
             "u": p.user_id},
        )
        if body.board_type == "kanban":
            conn.execute(text("UPDATE core.projects SET any_move = true WHERE id = :id"), {"id": project_id})
        _set_members(conn, project_id, body.member_ids)
        audit.record(conn, p.company_id, p.user_id, "engineering.project_created", "project", project_id, {"code": body.code})
        return get_project(conn, p, project_id)[0]


@router.patch("/projects/{project_id}", response_model=ProjectView)
def api_update_project(project_id: UUID, body: UpdateProject, p: Principal = Depends(current_principal)):
    """Change a project's details or status (only the fields sent)."""
    with tx(p) as conn:
        project = _project_row(conn, p, project_id)
        p.require("engineering.project.manage", project.department_id)
        changes = body.model_dump(exclude_unset=True)
        members = changes.pop("member_ids", None)
        if changes.get("code") and changes["code"] != project.code:
            if conn.execute(text("SELECT 1 FROM core.tasks WHERE project_id = :p LIMIT 1"), {"p": project_id}).first():
                raise Conflict("The key is fixed, because tasks already use it.", code="PROJECT_KEY_FIXED")
            _check_code(conn, changes["code"], project_id)
        if changes.get("name"):
            _check_name(conn, changes["name"], project_id)
        if changes.get("department_id") and changes["department_id"] != project.department_id:
            _projects_department(conn, changes["department_id"])
            p.require("engineering.project.manage", changes["department_id"])
        if "lead_id" in changes:
            _require_member(conn, changes["lead_id"], "The project lead")
        if {"start_date", "target_date"} & changes.keys():
            dates = conn.execute(text("SELECT start_date, target_date FROM core.projects WHERE id = :p"), {"p": project_id}).one()
            start, target = changes.get("start_date", dates.start_date), changes.get("target_date", dates.target_date)
            if start and target and target < start:
                raise Invalid("The target date is before the start date.")
        for required in ("status", "code", "name", "department_id", "board_type", "access", "description"):
            if required in changes and changes[required] is None:
                raise Invalid(f"{required} cannot be empty.")
        if changes:
            conn.execute(text(f"UPDATE core.projects SET {set_clause(changes)}, updated_at = now() WHERE id = :pid"),
                         {**changes, "pid": project_id})
        if changes.get("board_type") == "kanban":
            # Kanban has no sprints: everything is on the board.
            conn.execute(text("UPDATE core.tasks SET in_sprint = true WHERE project_id = :p AND NOT in_sprint"), {"p": project_id})
        if members is not None:
            _set_members(conn, project_id, members)
        if changes or members is not None:
            fields = sorted(changes) + (["member_ids"] if members is not None else [])
            action = "engineering.project_status_changed" if fields == ["status"] else "engineering.project_updated"
            audit.record(conn, p.company_id, p.user_id, action, "project", project_id,
                         {"status": changes["status"]} if fields == ["status"] else {"fields": fields})
        return get_project(conn, p, project_id)[0]


@router.delete("/projects/{project_id}", status_code=204, response_class=Response)
def api_delete_project(project_id: UUID, p: Principal = Depends(current_principal)):
    """Move a project and its tasks to the recycle bin. 409 while a purchase request names it."""
    with tx(p) as conn:
        project = _project_row(conn, p, project_id)
        p.require("engineering.project.manage", project.department_id)
        if conn.execute(text("SELECT 1 FROM core.purchase_requests WHERE project_id = :p LIMIT 1"), {"p": project_id}).first():
            raise Conflict("Purchase requests name this project, so it is kept. Archive it instead.", code="PROJECT_IN_USE")
        tasks = conn.execute(text("UPDATE core.tasks SET deleted_at = now(), deleted_by = :u, updated_at = now()"
                                  " WHERE project_id = :p AND deleted_at IS NULL"), {"p": project_id, "u": p.user_id}).rowcount
        conn.execute(text("UPDATE core.projects SET deleted_at = now(), deleted_by = :u, updated_at = now() WHERE id = :p"),
                     {"p": project_id, "u": p.user_id})
        audit.record(conn, p.company_id, p.user_id, "engineering.project_deleted", "project", project_id,
                     {"code": project.code, "tasks": tasks})


def _slug(name: str, taken: set[str]) -> str:
    base = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")[:28] or "status"
    if not base[0].isalpha():
        base = "s_" + base[:26]
    key, n = base, 2
    while key in taken:
        key, n = f"{base}_{n}", n + 1
    return key


@router.put("/projects/{project_id}/workflow", response_model=ProjectView)
def api_set_workflow(project_id: UUID, body: SetWorkflow, p: Principal = Depends(current_principal)):
    """Replace a project's statuses (in board order) and allowed moves. 409 when a removed status still has tasks."""
    with tx(p) as conn:
        project = _project_row(conn, p, project_id)
        p.require("engineering.project.manage", project.department_id)
        names = [s.name for s in body.statuses]
        if len({n.lower() for n in names}) != len(names):
            raise Invalid("Two statuses have the same name.", code="WORKFLOW_INVALID")
        if not any(s.category == "done" for s in body.statuses):
            raise Invalid("Add at least one status in the Done category, so tasks can be finished.", code="WORKFLOW_INVALID")
        if all(s.category == "done" for s in body.statuses):
            raise Invalid("Add at least one status that is not Done.", code="WORKFLOW_INVALID")
        refs = [s.ref for s in body.statuses]
        if len(set(refs)) != len(refs):
            raise Invalid("Each status needs its own reference.", code="WORKFLOW_INVALID")
        existing = _status_names(conn, project_id)
        keys: dict[str, str] = {}
        taken = set(existing)
        for s in body.statuses:
            keys[s.ref] = s.ref if s.ref in existing else _slug(s.name, taken)
            taken.add(keys[s.ref])
        removed = [k for k in existing if k not in keys.values()]
        if removed:
            busy = conn.execute(text("SELECT DISTINCT status FROM core.tasks WHERE project_id = :p AND status = ANY(:r)"
                                     " AND deleted_at IS NULL"), {"p": project_id, "r": removed}).scalars().all()
            if busy:
                raise Conflict(f"Move the tasks in {', '.join(existing[k] for k in busy)} first.", code="WORKFLOW_STATUS_IN_USE")
        moves = set()
        for a, b in body.moves:
            if a not in keys or b not in keys:
                raise Invalid("A move names a status that is not in the workflow.", code="WORKFLOW_INVALID")
            if a != b:
                moves.add((keys[a], keys[b]))
        conn.execute(text("DELETE FROM core.project_status_moves WHERE project_id = :p"), {"p": project_id})
        for position, s in enumerate(body.statuses, start=1):
            conn.execute(text(
                "INSERT INTO core.project_statuses (company_id, project_id, key, name, category, position)"
                " VALUES (core.current_company_id(), :p, :k, :n, :c, :pos)"
                " ON CONFLICT (company_id, project_id, key) DO UPDATE SET name = :n, category = :c, position = :pos"),
                {"p": project_id, "k": keys[s.ref], "n": s.name, "c": s.category, "pos": position})
        if removed:
            # Tasks in the recycle bin still name their status: they wait in the workflow's first status.
            conn.execute(text("UPDATE core.tasks SET status = :k WHERE project_id = :p AND status = ANY(:r) AND deleted_at IS NOT NULL"),
                         {"p": project_id, "r": removed, "k": keys[body.statuses[0].ref]})
            conn.execute(text("DELETE FROM core.project_statuses WHERE project_id = :p AND key = ANY(:r)"),
                         {"p": project_id, "r": removed})
        if not body.any_move:
            for a, b in sorted(moves):
                conn.execute(text("INSERT INTO core.project_status_moves (company_id, project_id, from_key, to_key)"
                                  " VALUES (core.current_company_id(), :p, :a, :b)"), {"p": project_id, "a": a, "b": b})
        conn.execute(text("UPDATE core.projects SET workflow_name = :n, any_move = :any, updated_at = now() WHERE id = :p"),
                     {"n": body.name, "any": body.any_move, "p": project_id})
        audit.record(conn, p.company_id, p.user_id, "engineering.workflow_changed", "project", project_id,
                     {"statuses": len(body.statuses), "removed": len(removed)})
        return get_project(conn, p, project_id)[0]


# --- Tasks ------------------------------------------------------------------------------------------------------

@router.get("/projects/{project_id}/tasks", response_model=list[TaskView])
def api_list_tasks(project_id: UUID, p: Principal = Depends(current_principal)):
    """Tasks of a project, highest priority first."""
    with tx(p) as conn:
        return get_project(conn, p, project_id)[1]


@router.post("/projects/{project_id}/tasks", response_model=TaskView, status_code=201)
def api_create_task(project_id: UUID, body: CreateTask, p: Principal = Depends(current_principal)):
    """Add a task (numbered KEY-n). 409 when the project is done or archived; 422 for an unknown status, an assignee
    who is not an active member, or a dependency outside the project."""
    with tx(p) as conn:
        project = _project_row(conn, p, project_id)
        p.require("engineering.task.write", project.department_id)
        if project.status in CLOSED_FOR_NEW_TASKS:
            raise Conflict(f"This project is {project.status}; reopen it before adding tasks.")
        names = _status_names(conn, project_id)
        status = body.status or next(iter(names))
        if status not in names:
            raise Invalid(f"{project.code}'s workflow has no such status.", code="TASK_STATUS_UNKNOWN")
        _require_member(conn, body.assignee_id)
        _check_after(conn, None, project_id, body.after_task_id)
        task_id = uuid4()
        conn.execute(
            text(
                "INSERT INTO core.tasks (id, company_id, project_id, title, description, kind, priority, rank, in_sprint,"
                " status, assignee_id, start_date, due_date, after_task_id, created_by)"
                " VALUES (:id, core.current_company_id(), :p, :t, :desc, :kind, :pri, :rank, :sprint, :s, :a, :sd, :due,"
                " :after, :u)"
            ),
            {"id": task_id, "p": project_id, "t": body.title, "desc": body.description, "kind": body.kind,
             "pri": body.priority, "rank": _next_rank(conn), "sprint": body.in_sprint or project.board_type == "kanban",
             "s": status, "a": body.assignee_id, "sd": body.start_date, "due": body.due_date, "after": body.after_task_id,
             "u": p.user_id},
        )
        _touch(conn, project_id)
        audit.record(conn, p.company_id, p.user_id, "engineering.task_created", "task", task_id)
        return _one_task(conn, task_id)


@router.patch("/tasks/{task_id}", response_model=TaskView)
def api_update_task(task_id: UUID, body: UpdateTask, p: Principal = Depends(current_principal)):
    """Change a task (only the fields sent). A status change must be a move the workflow allows (409). Moving it to
    another project gives it that project's next key, clears its dependencies, and keeps its status only when the new
    workflow has it. 409 for tasks of an archived project."""
    with tx(p) as conn:
        task = conn.execute(text("SELECT project_id, status, start_date, due_date FROM core.tasks WHERE id = :t AND deleted_at IS NULL"),
                            {"t": task_id}).first()
        if task is None:
            raise NotFound()
        project = _project_row(conn, p, task.project_id)
        p.require("engineering.task.write", project.department_id)
        if project.status == "archived":
            raise Conflict("This project is archived; reopen it before changing its tasks.")
        changes = body.model_dump(exclude_unset=True)
        for required in ("title", "description", "kind", "priority", "rank", "status", "in_sprint", "project_id"):
            if required in changes and changes[required] is None:
                raise Invalid(f"{required} cannot be empty.")
        target = project
        if changes.get("project_id") and changes["project_id"] != task.project_id:
            target = _project_row(conn, p, changes["project_id"])
            p.require("engineering.task.write", target.department_id)
            if target.status in CLOSED_FOR_NEW_TASKS:
                raise Conflict(f"{target.code} is {target.status}; reopen it before adding tasks.")
            conn.execute(text("UPDATE core.tasks SET after_task_id = NULL WHERE after_task_id = :t"), {"t": task_id})
            changes["after_task_id"] = changes.get("after_task_id")
            if "status" not in changes and task.status not in _status_names(conn, target.id):
                changes["status"] = next(iter(_status_names(conn, target.id)))
            if target.board_type == "kanban":
                changes["in_sprint"] = True
        else:
            changes.pop("project_id", None)
        if "status" in changes:
            if target is project:
                _check_move(conn, project, task.status, changes["status"])
            elif changes["status"] not in _status_names(conn, target.id):
                raise Invalid(f"{target.code}'s workflow has no such status.", code="TASK_STATUS_UNKNOWN")
        if "assignee_id" in changes:
            _require_member(conn, changes["assignee_id"])
        if "after_task_id" in changes:
            _check_after(conn, task_id, target.id, changes["after_task_id"])
        start, due = changes.get("start_date", task.start_date), changes.get("due_date", task.due_date)
        if start and due and due < start:
            raise Invalid("The due date is before the start date.")
        if "priority" in changes and "rank" not in changes:
            changes["rank"] = _next_rank(conn)
        if changes.get("in_sprint") is False and target.board_type == "kanban":
            raise Invalid("Kanban projects have no backlog; their tasks are always on the board.")
        if changes:
            conn.execute(text(f"UPDATE core.tasks SET {set_clause(changes)}, updated_at = now() WHERE id = :tid"),
                         {**changes, "tid": task_id})
            _touch(conn, task.project_id, target.id)
            audit.record(conn, p.company_id, p.user_id, "engineering.task_updated", "task", task_id, {"fields": sorted(changes)})
        return _one_task(conn, task_id)


@router.delete("/tasks/{task_id}", status_code=204, response_class=Response)
def api_delete_task(task_id: UUID, p: Principal = Depends(current_principal)):
    """Move a task to the recycle bin. Tasks that started after it no longer wait for anything."""
    with tx(p) as conn:
        task = conn.execute(text("SELECT project_id, num FROM core.tasks WHERE id = :t AND deleted_at IS NULL"), {"t": task_id}).first()
        if task is None:
            raise NotFound()
        project = _project_row(conn, p, task.project_id)
        p.require("engineering.task.write", project.department_id)
        if project.status == "archived":
            raise Conflict("This project is archived; reopen it before changing its tasks.")
        conn.execute(text("UPDATE core.tasks SET after_task_id = NULL, updated_at = now() WHERE after_task_id = :t"), {"t": task_id})
        conn.execute(text("UPDATE core.tasks SET deleted_at = now(), deleted_by = :u, updated_at = now() WHERE id = :t"),
                     {"t": task_id, "u": p.user_id})
        _touch(conn, task.project_id)
        audit.record(conn, p.company_id, p.user_id, "engineering.task_deleted", "task", task_id,
                     {"key": f"{project.code}-{task.num}"})


def _readable_task(conn: Connection, p: Principal, task_id: UUID):
    project_id = conn.execute(text("SELECT project_id FROM core.tasks WHERE id = :t AND deleted_at IS NULL"), {"t": task_id}).scalar()
    if project_id is None:
        raise NotFound()
    return _project_row(conn, p, project_id)


@router.get("/tasks/{task_id}/comments", response_model=list[CommentView])
def api_comments(task_id: UUID, p: Principal = Depends(current_principal)):
    """A task's comments, oldest first."""
    with tx(p) as conn:
        _readable_task(conn, p, task_id)
        rows = conn.execute(text(
            "SELECT c.id, u.display_name AS author_name, c.body, c.created_at FROM core.task_comments c"
            " JOIN core.users u ON u.id = c.author_id WHERE c.task_id = :t ORDER BY c.created_at, c.id LIMIT :n"),
            {"t": task_id, "n": MAX_COMMENTS}).mappings()
        return [CommentView(**r) for r in rows]


@router.post("/tasks/{task_id}/comments", response_model=CommentView, status_code=201)
def api_add_comment(task_id: UUID, body: AddComment, p: Principal = Depends(current_principal)):
    """Comment on a task. Needs ``engineering.task.write`` in the project's department."""
    with tx(p) as conn:
        project = _readable_task(conn, p, task_id)
        if not p.can("engineering.task.write", project.department_id):
            raise Forbidden()
        if project.status == "archived":
            raise Conflict("This project is archived; reopen it before changing its tasks.")
        if conn.execute(text("SELECT count(*) FROM core.task_comments WHERE task_id = :t"), {"t": task_id}).scalar() >= MAX_COMMENTS:
            raise Conflict("This task has reached its comment limit.")
        comment_id = uuid4()
        conn.execute(text("INSERT INTO core.task_comments (id, company_id, task_id, author_id, body)"
                          " VALUES (:id, core.current_company_id(), :t, :u, :b)"),
                     {"id": comment_id, "t": task_id, "u": p.user_id, "b": body.body})
        audit.record(conn, p.company_id, p.user_id, "engineering.task_commented", "task", task_id)
        return CommentView(id=comment_id, author_name=p.display_name, body=body.body,
                           created_at=conn.execute(text("SELECT now()")).scalar())
