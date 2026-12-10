// Work Hub: every project the person can read, across their engineering workspaces, as a list, a board
// or a timeline of dated tasks. All data comes from the existing engineering endpoints.
import { useEffect, useMemo, useState } from "react";
import { api, day } from "../api";
import { Icon } from "../components/icons";
import { Drawer, EmptyState, StatusBadge, Tabs, usePager } from "../components/ui";
import { useLoad, useMe } from "../hooks";
import type { Member, Project, Task, Workspace } from "../types";
import { NewProject, ProjectDetail } from "./panels/Engineering";

type Row = Project & { ws: Workspace };
const COLUMNS: [string, string][] = [["planned", "Planned"], ["active", "Active"], ["blocked", "Blocked"], ["done", "Done"]];

export default function WorkHub() {
  const { me } = useMe();
  const spaces = me.workspaces.filter((w) => w.modules.includes("projects") && w.permissions.includes("engineering.project.read"));
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [tab, setTab] = useState("list");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const directory = useLoad<Member[]>("/api/directory");

  useEffect(() => {
    let alive = true;
    Promise.allSettled(spaces.map((ws) => api.get<Project[]>(`/api/engineering/${ws.department_id}/projects`)
      .then((ps) => ps.map((p) => ({ ...p, ws }))))).then((rs) => {
      if (!alive) return;
      setRows(rs.flatMap((r) => (r.status === "fulfilled" ? r.value : [])));
      setError(rs.some((r) => r.status === "rejected") ? "Some projects could not be loaded." : null);
    });
    return () => { alive = false; };
  }, [me, tick]);

  const reload = () => setTick((t) => t + 1);
  const needle = q.trim().toLowerCase();
  const visible = (rows ?? []).filter((p) => p.status !== "archived" && (status === "all" || p.status === status)
    && (!needle || `${p.code} ${p.name} ${p.description}`.toLowerCase().includes(needle)));
  const project = rows?.find((p) => p.id === open) ?? null;
  const manageable = spaces.filter((w) => w.permissions.includes("engineering.project.manage"));

  if (spaces.length === 0) {
    return (
      <div className="page">
        <Head canCreate={false} onCreate={() => undefined} />
        <EmptyState title="No project workspaces for you yet">
          Projects live in departments with the projects module. Ask an owner for access to one.
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="page">
      <Head canCreate={manageable.length > 0} onCreate={() => setCreating(true)} />
      <Tabs id="hub" tabs={[["list", "List"], ["board", "Board"], ["timeline", "Timeline"]]} active={tab} onChange={setTab} />
      <div className="toolbar">
        <label className="search-inline">{Icon.search}<span className="sr-only">Search projects</span>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search projects…" />
        </label>
        <label className="filter"><span className="sr-only">Status</span>
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="all">All statuses</option>
            {COLUMNS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
      </div>
      {error && <div className="error">{error}</div>}
      {rows === null ? <p className="sub">Loading projects…</p>
        : tab === "list" ? <ProjectTable rows={visible} onOpen={setOpen} />
        : tab === "board" ? <Board rows={visible} onOpen={setOpen} />
        : <Timeline rows={visible} onOpen={setOpen} />}

      {project && (
        <Drawer wide title={`${project.code} · ${project.name}`} sub={`${project.ws.name} · Project`} onClose={() => setOpen(null)}>
          <ProjectDetail project={project} members={directory.data ?? []}
                         canManage={project.ws.permissions.includes("engineering.project.manage")}
                         canWrite={project.ws.permissions.includes("engineering.task.write")} onChanged={reload} />
        </Drawer>
      )}
      {creating && (
        <Drawer title="New project" sub="Create a scoped work item." onClose={() => setCreating(false)}>
          {manageable.map((ws) => (
            <div key={ws.department_id} className="stack">
              {manageable.length > 1 && <h3>{ws.name}</h3>}
              <NewProject departmentId={ws.department_id} onCreated={() => { setCreating(false); reload(); }} />
            </div>
          ))}
        </Drawer>
      )}
    </div>
  );
}

function Head({ canCreate, onCreate }: { canCreate: boolean; onCreate: () => void }) {
  return (
    <header className="page-head">
      <div><h1>Work Hub</h1><p className="sub">Projects, tasks and blockers in one place.</p></div>
      {canCreate && <button className="primary with-icon" onClick={onCreate}>{Icon.plus}New project</button>}
    </header>
  );
}

function ProjectTable({ rows, onOpen }: { rows: Row[]; onOpen: (id: string) => void }) {
  const { slice, pager } = usePager(rows, 8);
  if (rows.length === 0) return <EmptyState title="Nothing matches">Try another search or status.</EmptyState>;
  return (
    <>
      <div className="table-wrap panel-table">
        <table>
          <thead><tr><th>Project</th><th>Status</th><th>Department</th><th className="num">Open tasks</th><th className="num">Blocked</th><th><span className="sr-only">Open</span></th></tr></thead>
          <tbody>
            {slice.map((p) => (
              <tr key={p.id}>
                <td><button className="cell-link" onClick={() => onOpen(p.id)}><span className="mono sub">{p.code}</span> {p.name}</button>
                  {p.description && <span className="secondary">{p.description}</span>}</td>
                <td><StatusBadge status={p.status} /></td>
                <td>{p.ws.name}</td>
                <td className="num">{p.open_tasks}</td>
                <td className="num">{p.blocked_tasks}</td>
                <td><button className="icon-btn sm" aria-label={`Open ${p.code}`} onClick={() => onOpen(p.id)}>{Icon.arrow}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pager}
    </>
  );
}

function Board({ rows, onOpen }: { rows: Row[]; onOpen: (id: string) => void }) {
  return (
    <div className="board">
      {COLUMNS.map(([key, label]) => {
        const col = rows.filter((p) => p.status === key);
        return (
          <section key={key} className="board-col" aria-label={label}>
            <div className="board-head"><StatusBadge status={key} label={label} /><span className="sub">{col.length}</span></div>
            {col.map((p) => (
              <button key={p.id} className="board-card" onClick={() => onOpen(p.id)}>
                <span className="mono sub">{p.code}</span>
                <h3>{p.name}</h3>
                <span className="sub small-print">{p.open_tasks} open · {p.blocked_tasks} blocked</span>
              </button>
            ))}
            {col.length === 0 && <p className="sub small-print">No projects.</p>}
          </section>
        );
      })}
    </div>
  );
}

/** Dated tasks across the visible projects, placed on a shared day scale. */
function Timeline({ rows, onOpen }: { rows: Row[]; onOpen: (id: string) => void }) {
  const [tasks, setTasks] = useState<(Task & { project: Row })[] | null>(null);
  const ids = rows.map((r) => r.id).join(",");
  useEffect(() => {
    let alive = true;
    Promise.allSettled(rows.map((p) => api.get<Task[]>(`/api/engineering/projects/${p.id}/tasks`)
      .then((ts) => ts.map((t) => ({ ...t, project: p }))))).then((rs) => {
      if (alive) setTasks(rs.flatMap((r) => (r.status === "fulfilled" ? r.value : [])).filter((t) => t.due_date));
    });
    return () => { alive = false; };
  }, [ids]);

  const scale = useMemo(() => {
    if (!tasks?.length) return null;
    const times = tasks.map((t) => Date.parse(t.due_date!));
    const start = Math.min(...times, Date.now()) - 3 * 864e5;
    const end = Math.max(...times) + 4 * 864e5;
    return { start, span: end - start, ticks: Array.from({ length: 6 }, (_, i) => start + ((end - start) * i) / 5) };
  }, [tasks]);

  if (tasks === null) return <p className="sub">Loading tasks…</p>;
  if (!scale) return <EmptyState title="No dated tasks">Tasks with a due date appear here.</EmptyState>;
  const pos = (t: number) => `${((t - scale.start) / scale.span) * 100}%`;
  const sorted = [...tasks].sort((a, b) => a.due_date!.localeCompare(b.due_date!));
  return (
    <div className="panel timeline-panel">
      <div className="tl-row tl-head">
        <span>Task</span>
        <div className="tl-track">{scale.ticks.map((t) => <span key={t} style={{ left: pos(t) }}>{day(new Date(t).toISOString())}</span>)}
          <span className="tl-today" style={{ left: pos(Date.now()) }} aria-label="Today" /></div>
      </div>
      {sorted.map((t) => (
        <div key={t.id} className="tl-row">
          <button className="cell-link" onClick={() => onOpen(t.project.id)}>
            <span className="mono sub">{t.project.code}</span> {t.title}
            <span className="secondary">{t.assignee_name ?? "Unassigned"}</span>
          </button>
          <div className="tl-track">
            <span className={`tl-bar ${t.status}`} style={{ left: `max(0px, calc(${pos(Date.parse(t.due_date!))} - 90px))` }}>
              <StatusBadge status={t.status} /> due {day(t.due_date)}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}
