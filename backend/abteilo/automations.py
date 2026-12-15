"""The workflow editor's storage: your automations (a canvas of nodes and connections), their saved versions, their
runs, and your custom nodes. Everything here is private to the person who made it (row policy ``owner_only``),
because Code and custom nodes run in that person's browser.

Nodes run in the browser; their effects go through the normal API with the person's own permissions (posting a
message, adding a Work Hub task), so a workflow can never do more than its author could do by hand.
"""

import json
import re
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, StringConstraints, field_validator
from sqlalchemy import text

from abteilo.authz import Principal
from abteilo.deps import current_principal, tx
from abteilo.errors import Conflict, Invalid, NotFound

router = APIRouter(prefix="/api/automations", tags=["automations"])

VERSIONS_SHOWN = 20
RUNS_SHOWN = 15
Short = Annotated[str, StringConstraints(max_length=80)]
Value = Annotated[str, StringConstraints(max_length=20000)]


class GraphNode(BaseModel):
    id: Annotated[int, Field(ge=1, le=100000)]
    type: Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9-]{0,63}$")]
    x: Annotated[float, Field(ge=-100000, le=100000)]
    y: Annotated[float, Field(ge=-100000, le=100000)]
    name: Annotated[str, StringConstraints(min_length=1, max_length=80)]
    p: dict[Annotated[str, StringConstraints(pattern=r"^[A-Za-z_][A-Za-z0-9_]{0,39}$")], Value] = {}

    @field_validator("p")
    @classmethod
    def _few_params(cls, v: dict) -> dict:
        if len(v) > 40:
            raise ValueError("at most 40 parameters per node")
        return v


Edge = tuple[Annotated[int, Field(ge=1)], Annotated[str, StringConstraints(min_length=1, max_length=40)], Annotated[int, Field(ge=1)]]


class Graph(BaseModel):
    nodes: Annotated[list[GraphNode], Field(max_length=200)]
    edges: Annotated[list[Edge], Field(max_length=400)]

    @field_validator("edges")
    @classmethod
    def _edges_join_nodes(cls, edges: list, info) -> list:
        ids = {n.id for n in info.data.get("nodes", [])}
        if any(a not in ids or b not in ids for a, _, b in edges):
            raise ValueError("every connection must join two nodes of the workflow")
        return edges


class AutomationIn(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    active: bool = False
    graph: Graph


class Automation(BaseModel):
    id: UUID
    name: str
    active: bool
    graph: Graph
    updated_at: datetime
    last_run: Literal["success", "error"] | None


class Version(BaseModel):
    id: UUID
    name: str
    graph: Graph
    saved_at: datetime


class RunNode(BaseModel):
    id: int
    name: Annotated[str, StringConstraints(max_length=80)] | None = None
    status: Literal["ok", "err", "now"]
    ms: Annotated[int, Field(ge=0, le=86400000)] | None = None
    error: Annotated[str, StringConstraints(max_length=2000)] | None = None
    logs: Annotated[list[Annotated[str, StringConstraints(max_length=2000)]], Field(max_length=100)] = []
    input: list[dict] | None = None
    output: dict[str, list[dict]] | None = None


class RunIn(BaseModel):
    mode: Literal["Test", "Schedule"]
    status: Literal["success", "error"]
    started_at: datetime
    ms: Annotated[int, Field(ge=0, le=86400000)]
    nodes: Annotated[list[RunNode], Field(max_length=200)]


class Run(RunIn):
    id: UUID


class CustomField(BaseModel):
    key: Annotated[str, StringConstraints(pattern=r"^[A-Za-z_][A-Za-z0-9_]{0,39}$")]
    label: Annotated[str, StringConstraints(max_length=80)]
    type: Literal["text", "number", "textarea", "select", "json"]
    default: Value = Field("", alias="def")
    options: Annotated[str, StringConstraints(max_length=2000)] = ""

    model_config = {"populate_by_name": True}


class CustomNode(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
    desc: Annotated[str, StringConstraints(max_length=60)] = ""
    icon: Annotated[str, StringConstraints(pattern=r"^[a-z]{1,20}$")] = "star"
    # Your own symbol: a PNG or SVG as a data address, shown only in an <img> (where an SVG cannot run code).
    image: Annotated[str, StringConstraints(max_length=140000, pattern=r"^(|data:image/(png|svg\+xml);base64,[A-Za-z0-9+/=]+)$")] = ""
    color: Annotated[str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$")] = "#d6457a"
    outputs: Annotated[list[Annotated[str, StringConstraints(min_length=1, max_length=30)]], Field(max_length=6)] = []
    fields: Annotated[list[CustomField], Field(max_length=20)] = []
    code: Annotated[str, StringConstraints(max_length=20000)] = ""

    @field_validator("fields")
    @classmethod
    def _unique_keys(cls, v: list[CustomField]) -> list[CustomField]:
        if len({f.key for f in v}) != len(v):
            raise ValueError("two fields have the same key")
        return v


class CustomNodeView(CustomNode):
    id: UUID


class Library(BaseModel):
    flows: list[Automation]
    custom_nodes: list[CustomNodeView]


def _used_custom_types(graph: Graph) -> set[str]:
    return {n.type for n in graph.nodes if n.type.startswith("c-")}


def _check_custom_nodes(conn, graph: Graph) -> None:
    """A custom node in a graph must be one of your own, not deleted."""
    wanted = {t[2:] for t in _used_custom_types(graph)}
    if not wanted:
        return
    if any(not re.fullmatch(r"[0-9a-f-]{36}", w) for w in wanted):
        raise Invalid("The workflow uses a custom node that does not exist.", "CUSTOM_NODE_MISSING")
    found = set(conn.execute(text("SELECT id::text FROM core.automation_nodes WHERE deleted_at IS NULL"
                                  " AND id = ANY(CAST(:i AS uuid[]))"), {"i": list(wanted)}).scalars())
    if found != wanted:
        raise Invalid("The workflow uses a custom node that does not exist.", "CUSTOM_NODE_MISSING")


def _flows(conn, only: UUID | None = None) -> list[Automation]:
    rows = conn.execute(text(
        "SELECT a.id, a.name, a.active, a.graph, a.updated_at,"
        " (SELECT r.status FROM core.automation_runs r WHERE r.automation_id = a.id ORDER BY r.created_at DESC LIMIT 1) AS last_run"
        " FROM core.automations a WHERE a.deleted_at IS NULL AND (CAST(:only AS uuid) IS NULL OR a.id = :only)"
        " ORDER BY a.updated_at DESC LIMIT 500"), {"only": only}).mappings()
    return [Automation(**r) for r in rows]


def _flow(conn, automation_id: UUID) -> Automation:
    found = _flows(conn, automation_id)
    if not found:
        raise NotFound()
    return found[0]


def _custom_nodes(conn) -> list[CustomNodeView]:
    return [CustomNodeView(id=r.id, **r.definition) for r in conn.execute(text(
        "SELECT id, definition FROM core.automation_nodes WHERE deleted_at IS NULL ORDER BY updated_at LIMIT 200"))]


@router.get("", response_model=Library)
def api_library(p: Principal = Depends(current_principal)):
    """Your workflows and your custom nodes."""
    with tx(p) as conn:
        return Library(flows=_flows(conn), custom_nodes=_custom_nodes(conn))


def _save_version(conn, p: Principal, automation_id: UUID, body: AutomationIn) -> None:
    conn.execute(text("INSERT INTO core.automation_versions (id, company_id, automation_id, owner_id, name, graph)"
                      " VALUES (:i, :c, :a, :u, :n, CAST(:g AS jsonb))"),
                 {"i": uuid4(), "c": p.company_id, "a": automation_id, "u": p.user_id, "n": body.name,
                  "g": body.graph.model_dump_json()})


@router.post("", response_model=Automation, status_code=201)
def api_create(body: AutomationIn, p: Principal = Depends(current_principal)):
    """Save a new workflow. Every save is also kept as a version."""
    with tx(p) as conn:
        _check_custom_nodes(conn, body.graph)
        automation_id = uuid4()
        conn.execute(text("INSERT INTO core.automations (id, company_id, owner_id, name, active, graph)"
                          " VALUES (:i, :c, :u, :n, :a, CAST(:g AS jsonb))"),
                     {"i": automation_id, "c": p.company_id, "u": p.user_id, "n": body.name, "a": body.active,
                      "g": body.graph.model_dump_json()})
        _save_version(conn, p, automation_id, body)
        return _flow(conn, automation_id)


@router.put("/{automation_id}", response_model=Automation)
def api_save(automation_id: UUID, body: AutomationIn, p: Principal = Depends(current_principal)):
    """Save a workflow over its last version (the earlier versions stay in its history)."""
    with tx(p) as conn:
        _check_custom_nodes(conn, body.graph)
        done = conn.execute(text("UPDATE core.automations SET name = :n, active = :a, graph = CAST(:g AS jsonb), updated_at = now()"
                                 " WHERE id = :i AND deleted_at IS NULL RETURNING 1"),
                            {"i": automation_id, "n": body.name, "a": body.active, "g": body.graph.model_dump_json()}).first()
        if done is None:
            raise NotFound()
        _save_version(conn, p, automation_id, body)
        return _flow(conn, automation_id)


class ActiveIn(BaseModel):
    active: bool


@router.post("/{automation_id}/active", response_model=Automation)
def api_active(automation_id: UUID, body: ActiveIn, p: Principal = Depends(current_principal)):
    """Switch a saved workflow on or off without saving its canvas."""
    with tx(p) as conn:
        if conn.execute(text("UPDATE core.automations SET active = :a WHERE id = :i AND deleted_at IS NULL RETURNING 1"),
                        {"i": automation_id, "a": body.active}).first() is None:
            raise NotFound()
        return _flow(conn, automation_id)


@router.post("/{automation_id}/delete", status_code=204)
def api_delete(automation_id: UUID, p: Principal = Depends(current_principal)):
    """Delete a workflow: it leaves your list; its versions and runs stay as history."""
    with tx(p) as conn:
        if conn.execute(text("UPDATE core.automations SET deleted_at = now(), active = false WHERE id = :i"
                             " AND deleted_at IS NULL RETURNING 1"), {"i": automation_id}).first() is None:
            raise NotFound()


@router.get("/{automation_id}/versions", response_model=list[Version])
def api_versions(automation_id: UUID, p: Principal = Depends(current_principal)):
    """The last saved versions of a workflow, newest first."""
    with tx(p) as conn:
        _flow(conn, automation_id)
        return [Version(**r) for r in conn.execute(text(
            "SELECT id, name, graph, saved_at FROM core.automation_versions WHERE automation_id = :a"
            " ORDER BY saved_at DESC LIMIT :n"), {"a": automation_id, "n": VERSIONS_SHOWN}).mappings()]


@router.get("/{automation_id}/runs", response_model=list[Run])
def api_runs(automation_id: UUID, p: Principal = Depends(current_principal)):
    """The last runs of a workflow, with what each step received and returned."""
    with tx(p) as conn:
        _flow(conn, automation_id)
        return [Run(**r) for r in conn.execute(text(
            "SELECT id, mode, status, started_at, ms, nodes FROM core.automation_runs WHERE automation_id = :a"
            " ORDER BY created_at DESC LIMIT :n"), {"a": automation_id, "n": RUNS_SHOWN}).mappings()]


@router.post("/{automation_id}/runs", response_model=Run, status_code=201)
def api_record_run(automation_id: UUID, body: RunIn, p: Principal = Depends(current_principal)):
    """Keep the record of a run made in the editor."""
    nodes = json.dumps([n.model_dump(mode="json") for n in body.nodes])
    if len(nodes) > 500000:
        raise Invalid("This run's data is too large to keep. Run it with fewer items.", "RUN_TOO_LARGE")
    with tx(p) as conn:
        _flow(conn, automation_id)
        run_id = uuid4()
        conn.execute(text("INSERT INTO core.automation_runs (id, company_id, automation_id, owner_id, mode, status, started_at, ms, nodes)"
                          " VALUES (:i, :c, :a, :u, :m, :s, :t, :ms, CAST(:n AS jsonb))"),
                     {"i": run_id, "c": p.company_id, "a": automation_id, "u": p.user_id, "m": body.mode, "s": body.status,
                      "t": body.started_at, "ms": body.ms, "n": nodes})
        return Run(id=run_id, **body.model_dump())


@router.post("/custom-nodes", response_model=CustomNodeView, status_code=201)
def api_create_node(body: CustomNode, p: Principal = Depends(current_principal)):
    """Save a new custom node: your own symbol, fields and code."""
    with tx(p) as conn:
        node_id = uuid4()
        conn.execute(text("INSERT INTO core.automation_nodes (id, company_id, owner_id, definition) VALUES (:i, :c, :u, CAST(:d AS jsonb))"),
                     {"i": node_id, "c": p.company_id, "u": p.user_id, "d": body.model_dump_json(by_alias=True)})
        return CustomNodeView(id=node_id, **body.model_dump(by_alias=True))


@router.put("/custom-nodes/{node_id}", response_model=CustomNodeView)
def api_save_node(node_id: UUID, body: CustomNode, p: Principal = Depends(current_principal)):
    with tx(p) as conn:
        if conn.execute(text("UPDATE core.automation_nodes SET definition = CAST(:d AS jsonb), updated_at = now()"
                             " WHERE id = :i AND deleted_at IS NULL RETURNING 1"),
                        {"i": node_id, "d": body.model_dump_json(by_alias=True)}).first() is None:
            raise NotFound()
        return CustomNodeView(id=node_id, **body.model_dump(by_alias=True))


@router.post("/custom-nodes/{node_id}/delete", status_code=204)
def api_delete_node(node_id: UUID, p: Principal = Depends(current_principal)):
    """Delete a custom node. Refused while one of your workflows uses it."""
    with tx(p) as conn:
        if conn.execute(text("SELECT 1 FROM core.automations WHERE deleted_at IS NULL AND graph->'nodes' @> CAST(:t AS jsonb)"),
                        {"t": f'[{{"type": "c-{node_id}"}}]'}).first():
            raise Conflict("This node is used in a workflow. Remove it there first.", "CUSTOM_NODE_IN_USE")
        if conn.execute(text("UPDATE core.automation_nodes SET deleted_at = now() WHERE id = :i AND deleted_at IS NULL RETURNING 1"),
                        {"i": node_id}).first() is None:
            raise NotFound()
