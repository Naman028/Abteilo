// Work Hub: projects and their tasks, as in Jira. Projects and tasks are created separately: a project has its own key
// (tasks are numbered KEY-1, KEY-2, ...), lead, department, board type and status workflow. Every list is ranked:
// highest priority first, then the order people gave inside a priority. All data comes from /api/engineering.
import { DragEvent, Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "../api";
import { useLoad, useMe } from "../hooks";
import type { Hub, Member, Project, Task } from "../types";
import { ProjectForm, TaskForm, WorkflowForm } from "./workhub/Dialogs";
import {
  Av, CLOSED, Kind, Lz, Pri, SPRINT, TYPES, canMove, date, ini, nextOf, order, statusOf, today,
} from "./workhub/shared";
import { TaskPanel } from "./workhub/TaskPanel";
import { Timeline, type Scale } from "./workhub/Timeline";

type View = "projects" | "board" | "backlog" | "list" | "timeline";
const VIEWS: [View, string][] = [["projects", "Projects"], ["board", "Board"], ["backlog", "Backlog"], ["list", "List"], ["timeline", "Timeline"]];
type Dialog = { kind: "project"; project: Project | null } | { kind: "task"; pre: { project?: string; status?: string; who?: string } }
  | { kind: "workflow"; project: Project } | null;
type Drop = { zone: string; before: string | null } | null;

export default function WorkHub() {
  const { me } = useMe();
  const [hub, setHub] = useState<Hub | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const directory = useLoad<Member[]>("/api/directory");
  const people = useMemo(() => directory.data ?? [], [directory.data]);
  const fromHash = () => { const h = location.hash.slice(1) as View; return VIEWS.some(([v]) => v === h) ? h : "board"; };
  const [view, setView] = useState<View>(fromHash);
  const [q, setQ] = useState("");
  const [projectId, setProjectId] = useState("");
  const [who, setWho] = useState("");
  const [lanes, setLanes] = useState<"none" | "who">("none");
  const [scale, setScale] = useState<Scale>("day");
  const [panel, setPanel] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [note, setNote] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop>(null);
  const dragId = useRef<string | null>(null);

  const load = useCallback(() => api.get<Hub>("/api/engineering/hub").then(
    (h) => { setHub(h); setLoadError(null); }, (e: ApiError) => setLoadError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const onHash = () => setView(fromHash());
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);
  const toast = useCallback((t: string) => setNote(t), []);
  useEffect(() => { if (!note) return; const id = setTimeout(() => setNote(null), 2800); return () => clearTimeout(id); }, [note]);

  const projects = useMemo(() => hub?.projects ?? [], [hub]);
  const tasks = useMemo(() => hub?.tasks ?? [], [hub]);
  const proj = (id: string) => projects.find((p) => p.id === id);
  const spaces = me.workspaces.filter((w) => w.modules.includes("projects") && w.permissions.includes("engineering.project.manage"));
  const canCreateTask = projects.some((p) => p.can_write && !CLOSED.includes(p.status));
  const project = projectId ? proj(projectId) : undefined;
  if (projectId && hub && !project) setProjectId("");

  const go = (v: View) => { setView(v); history.replaceState(null, "", "#" + v); };
  const replaceTask = (t: Task) => setHub((h) => h && { ...h, tasks: h.tasks.map((x) => (x.id === t.id ? t : x)) });
  const patch = async (t: Task, body: Record<string, unknown>, optimistic?: Partial<Task>) => {
    if (optimistic) replaceTask({ ...t, ...optimistic });
    try {
      replaceTask(await api.patch<Task>(`/api/engineering/tasks/${t.id}`, body));
      load();
      return true;
    } catch (e) {
      replaceTask(t);
      toast(e instanceof ApiError ? e.message : "Could not save.");
      return false;
    }
  };

  const shown = tasks.filter((t) => (!projectId || t.project_id === projectId) && (!who || t.assignee_id === who)
    && (!q || `${t.key} ${t.title} ${t.assignee_name ?? ""}`.toLowerCase().includes(q.toLowerCase()))).sort(order);
  const busyPeople = people.filter((p) => tasks.some((t) => t.assignee_id === p.user_id));

  // Board columns: the chosen project's statuses, or every status in use across the shown projects.
  const columns = useMemo(() => {
    const out: { key: string; name: string; category: string }[] = [];
    for (const p of project ? [project] : projects) for (const s of p.workflow?.statuses ?? []) if (!out.some((o) => o.key === s.key)) out.push(s);
    return out;
  }, [project, projects]);

  // "c" creates a task, Escape closes the dialog, then the panel.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { if (dialog) setDialog(null); else setPanel(null); return; }
      const t = e.target as HTMLElement;
      if (e.key === "c" && !e.ctrlKey && !e.metaKey && !e.altKey && !t.closest("input, textarea, select, [contenteditable]") && !dialog && !panel && canCreateTask) {
        e.preventDefault();
        setDialog({ kind: "task", pre: { project: projectId } });
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [dialog, panel, projectId, canCreateTask]);
  useEffect(() => { if (!flash) return; const id = setTimeout(() => setFlash(null), 1700); return () => clearTimeout(id); }, [flash]);

  /* Drag and drop: the drop line shows where the card lands. Its priority becomes the priority of the card it lands
     next to, and its place inside that priority is kept. */
  const onDragStart = (e: DragEvent, t: Task) => { dragId.current = t.id; e.dataTransfer.setData("text", t.id); e.dataTransfer.effectAllowed = "move"; };
  const onDragEnd = () => { dragId.current = null; setDrop(null); };
  const onDragOver = (e: DragEvent, zone: string, list: Task[]) => {
    e.preventDefault();
    const cards = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("[data-id]")].filter((c) => c.dataset.id !== dragId.current);
    const before = cards.find((c) => { const r = c.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; })?.dataset.id ?? null;
    if (drop?.zone !== zone || drop.before !== before) setDrop({ zone, before: list.some((t) => t.id === before) ? before : null });
  };
  const onDrop = async (e: DragEvent, zone: string, list: Task[]) => {
    e.preventDefault();
    const t = tasks.find((x) => x.id === (e.dataTransfer.getData("text") || dragId.current));
    const before = drop?.before ?? null;
    setDrop(null);
    if (!t) return;
    const p = proj(t.project_id);
    const [field, value] = zone.split(":");
    if (!p?.can_write) return toast(`You can read ${t.key}, but not change it.`);
    if (field === "status" && !canMove(p, t, value)) {
      if (!p.workflow?.statuses.some((s) => s.key === value)) return toast(`${t.key} cannot go there: ${p.code}'s workflow has no "${columns.find((c) => c.key === value)?.name}" status.`);
      const allowed = nextOf(p, t).map((k) => statusOf(p, k).name).join(", ") || "nothing";
      return toast(`${t.key} cannot move from ${statusOf(p, t.status).name} to ${statusOf(p, value).name}. ${p.workflow?.name} allows: ${allowed}.`);
    }
    if (field === "sprint" && value === "false" && p.board_type === "kanban") return toast(`${p.code} is a Kanban project: its tasks are always on the board.`);
    const cards = list.filter((x) => x.id !== t.id);
    const next = before ? cards.find((x) => x.id === before) : undefined;
    const prev = next ? cards[cards.indexOf(next) - 1] : cards[cards.length - 1];
    const body: Record<string, unknown> = field === "status" ? (value === t.status ? {} : { status: value }) : { in_sprint: value === "true" };
    let priority = t.priority ?? "medium", rank = t.rank ?? 0;
    if (next || prev) {
      priority = (prev ? prev.priority : next!.priority) ?? "medium";
      const lo = prev && prev.priority === priority ? prev.rank ?? 0 : (next!.rank ?? 0) - 2;
      const hi = next && next.priority === priority ? next.rank ?? 0 : lo + 2;
      rank = (lo + hi) / 2;
      Object.assign(body, { priority, rank });
    }
    if (!Object.keys(body).length) return;
    const ok = await patch(t, body, { ...(body.status ? { status: value, status_name: statusOf(p, value).name, status_category: statusOf(p, value).category } : {}),
      ...(field === "sprint" ? { in_sprint: value === "true" } : {}), priority, rank });
    if (ok && priority !== t.priority) toast(`${t.key} is now ${priority[0].toUpperCase() + priority.slice(1)} priority, to match where you placed it.`);
  };
  const dropLine = (zone: string, id: string | null) => (drop?.zone === zone && drop.before === id ? <div className="drop-line" /> : null);

  const ticket = (t: Task) => {
    const cat = statusOf(proj(t.project_id), t.status).category;
    return (
      <div key={t.id} className={`ticket${flash === t.id ? " flash" : ""}`} draggable tabIndex={0} data-id={t.id}
           onDragStart={(e) => onDragStart(e, t)} onDragEnd={onDragEnd} onClick={() => setPanel(t.id)}
           onKeyDown={(e) => { if (e.key === "Enter") setPanel(t.id); }}>
        <p>{t.title}</p>
        <footer><Kind k={t.kind} />{t.key}<Pri p={t.priority ?? "medium"} />
          <span className={cat !== "done" && t.due_date && t.due_date < today() ? "late" : ""}>{date(t.due_date)}</span><Av name={t.assignee_name} /></footer>
      </div>
    );
  };
  const line = (t: Task) => (
    <div key={t.id} className={`line${flash === t.id ? " flash" : ""}`} draggable tabIndex={0} data-id={t.id}
         onDragStart={(e) => onDragStart(e, t)} onDragEnd={onDragEnd} onClick={() => setPanel(t.id)}
         onKeyDown={(e) => { if (e.key === "Enter") setPanel(t.id); }}>
      <Kind k={t.kind} /><span className="sub">{t.key}</span><span>{t.title}</span>
      <Lz s={statusOf(proj(t.project_id), t.status)} /><Pri p={t.priority ?? "medium"} /><Av name={t.assignee_name} />
    </div>
  );
  const lanesOf = (list: Task[], group: string) => (
    <div className="kanban" style={{ ["--cols" as string]: columns.length }}>
      {columns.map((c) => {
        const zone = `status:${c.key}`, key = `${group}|${zone}`, l = list.filter((t) => t.status === c.key);
        const dragged = tasks.find((t) => t.id === dragId.current);
        const nope = drop && dragged && !canMove(proj(dragged.project_id), dragged, c.key);
        return (
          <section key={c.key} className={`lane ${c.category}${drop?.zone === key ? " over" : ""}${nope ? " nope" : ""}`}
                   onDragOver={(e) => onDragOver(e, key, l)} onDrop={(e) => onDrop(e, zone, l)}
                   onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(null); }}>
            <h3><i className={`lz-dot ${c.category}`} />{c.name}<span>{l.length}</span></h3>
            <div className="lane-body">{l.map((t) => [dropLine(key, t.id), ticket(t)])}{dropLine(key, null)}</div>
            {canCreateTask && <button className="quick" onClick={() => setDialog({ kind: "task", pre: { project: projectId, status: c.key, who } })}>+ Add task</button>}
          </section>
        );
      })}
    </div>
  );

  const board = () => {
    const list = shown.filter((t) => t.in_sprint);
    if (project && !tasks.some((t) => t.project_id === project.id)) {
      return (
        <div className="hub-empty"><h3>{project.name} has no tasks yet</h3>
          <p className="sub">Add the first piece of work. Its key will be {project.code}-1.</p>
          {project.can_write && <button className="primary" onClick={() => setDialog({ kind: "task", pre: { project: project.id } })}>Create task</button>}</div>
      );
    }
    if (lanes !== "who") return lanesOf(list, "all");
    const groups = [...people.filter((p) => list.some((t) => t.assignee_id === p.user_id)).map((p) => [p.user_id, p.display_name] as const),
      ...(list.some((t) => !t.assignee_id || !people.some((p) => p.user_id === t.assignee_id)) ? [["", "Unassigned"] as const] : [])];
    return (
      <div className="swim">{groups.map(([id, name]) => {
        const l = list.filter((t) => (id ? t.assignee_id === id : !t.assignee_id || !people.some((p) => p.user_id === t.assignee_id)));
        return <section key={id || "none"} className="swim-row"><h3><Av name={id ? name : null} />{name}<span className="sub">{l.length} tasks</span></h3>{lanesOf(l, id || "none")}</section>;
      })}</div>
    );
  };
  const backlog = () => ([[SPRINT, true], ["Backlog", false]] as const).map(([name, s]) => {
    const l = shown.filter((t) => !!t.in_sprint === s), zone = `sprint:${s}`;
    return (
      <section key={name} className={`sprint${drop?.zone === zone ? " over" : ""}`} onDragOver={(e) => onDragOver(e, zone, l)} onDrop={(e) => onDrop(e, zone, l)}>
        <h3>{name} <span className="sub">{l.length} tasks</span></h3>
        {l.map((t) => [dropLine(zone, t.id), line(t)])}{dropLine(zone, null)}
        {!l.length && <p className="sub" style={{ padding: "12px 14px" }}>Drag tasks here.</p>}
      </section>
    );
  });
  const list = () => (
    <section className="sprint"><div className="line head"><span /><span>Key</span><span>Task</span><span>Status</span><span>Priority</span><span /></div>
      {shown.map(line)}{!shown.length && <p className="sub" style={{ padding: "12px 14px" }}>No task matches.</p>}</section>
  );
  const directoryView = () => {
    const needle = q.toLowerCase();
    if (!projects.length) {
      return (
        <div className="hub-empty"><h3>No projects yet</h3><p className="sub">A project holds related tasks, with its own key, lead and board.</p>
          {spaces.length > 0 && <button className="primary" onClick={() => setDialog({ kind: "project", project: null })}>Create project</button>}</div>
      );
    }
    const rows = projects.filter((p) => !needle || `${p.code} ${p.name} ${p.lead_name ?? ""} ${p.department_name ?? ""}`.toLowerCase().includes(needle));
    return (
      <div className="table-wrap panel-table"><table className="pj-table">
        <thead><tr><th>Project</th><th>Lead</th><th>Status</th><th>Progress</th><th className="num">Open</th><th className="num">Blocked</th><th>Target</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>
          {rows.map((p) => {
            const n = p.task_count ?? 0, done = p.done_tasks ?? 0, pct = n ? Math.round((done / n) * 100) : 0;
            const st = !n ? ["Not started", ""] : done === n ? ["Done", "green"] : p.blocked_tasks ? ["Blocked", "amber"] : ["On track", "green"];
            return (
              <tr key={p.id}>
                <td><button className="cell-link pj-name" onClick={() => { setProjectId(p.id); go("board"); }}><span className="pj-key">{p.code}</span>
                  <span><b>{p.name}</b><small>{TYPES[p.board_type ?? "scrum"][0]} project, {p.department_name}</small></span></button></td>
                <td><Av name={p.lead_name} /> <span className="pj-lead">{p.lead_name ?? "No lead"}</span></td>
                <td><span className={`status ${st[1]}`}><span className="dot" aria-hidden="true" />{st[0]}</span></td>
                <td><span className="pj-progress" title={`${done} of ${n} done`}><i style={{ width: `${pct}%` }} /></span><span className="sub">{done}/{n}</span></td>
                <td className="num">{p.open_tasks}</td><td className="num">{p.blocked_tasks}</td>
                <td className="sub">{p.target_date ? date(p.target_date) : "No date"}</td>
                <td className="pj-acts">
                  {p.can_write && !CLOSED.includes(p.status) && <button title={`Create a task in ${p.code}`} onClick={() => setDialog({ kind: "task", pre: { project: p.id } })}>Add task</button>}
                  <button title="Statuses and allowed moves" onClick={() => setDialog({ kind: "workflow", project: p })}>Workflow</button>
                  {p.can_manage && <button data-editproj onClick={() => setDialog({ kind: "project", project: p })}>Details</button>}
                </td>
              </tr>
            );
          })}
          {!rows.length && <tr><td colSpan={8} className="sub">No project matches "{q}".</td></tr>}
        </tbody>
      </table></div>
    );
  };

  const onDates = (t: Task, start: string, due: string) => { patch(t, { start_date: start, due_date: due }, { start_date: start, due_date: due }); };
  const panelTask = panel ? tasks.find((t) => t.id === panel) : undefined;
  const wf = project?.workflow;
  const pv = view === "projects";

  return (
    <div className="page hub">
      <header className="page-head"><div><h1>Work Hub</h1><p className="sub">Projects and their tasks. Highest priority first.</p></div>
        <div className="row hub-actions">
          {spaces.length > 0 && <button onClick={() => setDialog({ kind: "project", project: null })}>Create project</button>}
          {canCreateTask && <button className="primary" onClick={() => setDialog({ kind: "task", pre: { project: projectId } })}>Create task</button>}
        </div></header>
      <div className="tabs" role="tablist">{VIEWS.map(([v, l]) => (
        <button key={v} role="tab" className={view === v ? "active" : ""} aria-selected={view === v} onClick={() => go(v)}>{l}</button>
      ))}</div>
      <div className="hub-bar">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search tasks"
               placeholder={pv ? "Search projects, keys or leads" : "Search tasks or people"} />
        {!pv && <select aria-label="Project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          <option value="">All projects</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}</select>}
        {!pv && <div className="assignees">{busyPeople.map((p) => (
          <button key={p.user_id} title={p.display_name} aria-pressed={who === p.user_id} onClick={() => setWho(who === p.user_id ? "" : p.user_id)}>{ini(p.display_name)}</button>
        ))}</div>}
        {view === "board" && <label className="inline-select">Group by<select aria-label="Group the board by" value={lanes}
          onChange={(e) => setLanes(e.target.value as "none" | "who")}><option value="none">Nothing</option><option value="who">Assignee</option></select></label>}
      </div>
      {loadError && <div className="error">{loadError}</div>}
      {hub && !hub.complete && <p className="sub">Showing the first projects and tasks only; narrow the view with a project.</p>}
      {project && wf && ["board", "backlog", "list"].includes(view) && (
        <p className="wf-chip sub">{project.name} uses <b>{wf.name}</b>: {wf.statuses.map((s, i) => <Fragment key={s.key}>{i ? <span aria-hidden="true">&#x2192;</span> : null}<Lz s={s} /></Fragment>)}
          <button className="link" onClick={() => setDialog({ kind: "workflow", project })}>{project.can_manage ? "Edit workflow" : "See workflow"}</button></p>
      )}
      {!hub ? (!loadError && <p className="sub">Loading Work Hub…</p>)
        : view === "projects" ? directoryView()
        : view === "board" ? board()
        : view === "backlog" ? backlog()
        : view === "list" ? list()
        : <Timeline tasks={shown} projects={project ? [project] : projects} scale={scale} setScale={setScale} onOpen={setPanel} onDates={onDates} />}

      {panelTask && (
        <TaskPanel task={panelTask} projects={projects} tasks={tasks} people={people} toast={toast} onClose={() => setPanel(null)}
                   onChanged={(t) => { replaceTask(t); load(); }} onDeleted={(t) => { setPanel(null); toast(`${t.key} deleted.`); load(); }}
                   onWorkflow={(p) => setDialog({ kind: "workflow", project: p })} />
      )}
      {dialog?.kind === "project" && (
        <ProjectForm project={dialog.project} projects={projects} tasks={tasks} people={people} spaces={spaces} me={me.user_id}
                     onClose={() => setDialog(null)}
                     onSaved={(p, created) => {
                       setDialog(null);
                       setHub((h) => h && { ...h, projects: created ? [...h.projects, p] : h.projects.map((x) => (x.id === p.id ? p : x)) });
                       load();
                       if (created) { setProjectId(p.id); setQ(""); go("board"); toast(`Project ${p.code} created. Add its first task.`); }
                       else toast(`${p.code} saved.`);
                     }}
                     onDeleted={(p) => { setDialog(null); load(); toast(`${p.code} deleted.`); }} />
      )}
      {dialog?.kind === "task" && (
        <TaskForm pre={dialog.pre} projects={projects} tasks={tasks} people={people} meName={me.display_name} onClose={() => setDialog(null)}
                  onCreated={(t, more) => {
                    load();
                    if (projectId && projectId !== t.project_id) setProjectId(t.project_id);
                    if (view === "projects" && !more) { setProjectId(t.project_id); go("board"); }
                    toast(`${t.key} created${t.in_sprint ? "" : " in the backlog"}.`);
                    if (!more) { setDialog(null); setFlash(t.id); }
                  }} />
      )}
      {dialog?.kind === "workflow" && (
        <WorkflowForm project={dialog.project} tasks={tasks} readOnly={!dialog.project.can_manage} toast={toast} onClose={() => setDialog(null)}
                      onSaved={(p) => { setDialog(null); load(); toast(`${p.code} now uses ${p.workflow?.name}.`); }} />
      )}
      {note && <div className="flow-note" role="status">{note}</div>}
    </div>
  );
}

