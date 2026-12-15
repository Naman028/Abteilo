// Work Hub dialogs: Create project / project details, Create task, and the status workflow editor.
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "../../api";
import type { Project, StatusCategory, Task, Workspace } from "../../types";
import {
  ACCESS, CATS, CLOSED, Field, KINDS, Lz, Modal, PRI, SPRINT, TYPES, addDays, cap, order, today, type Person,
} from "./shared";

type Errors = Record<string, string>;
const msg = (e: unknown) => (e instanceof ApiError ? e.message : "Something went wrong.");

/** Key from the name: initials of up to four words, or the first three letters, made unique. */
function suggestKey(name: string, taken: Set<string>) {
  const w = name.toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  let k = (w.length > 1 ? w.slice(0, 4).map((x) => x[0]).join("") : (w[0] || "").slice(0, 3)).replace(/^[0-9]+/, "");
  if (!k) return "";
  if (k.length < 2) k = (w[0] || "").replace(/^[0-9]+/, "").slice(0, 3);
  let out = k, i = 2;
  while (taken.has(out)) out = k + i++;
  return out.slice(0, 6);
}

export function ProjectForm({ project, projects, tasks, people, spaces, me, onClose, onSaved, onDeleted }: {
  project: Project | null; projects: Project[]; tasks: Task[]; people: Person[]; spaces: Workspace[]; me: string;
  onClose: () => void; onSaved: (p: Project, created: boolean) => void; onDeleted: (p: Project) => void;
}) {
  const edit = !!project;
  const used = edit && tasks.some((t) => t.project_id === project!.id);
  const [v, setV] = useState({
    board_type: project?.board_type ?? "scrum", name: project?.name ?? "", code: project?.code ?? "",
    lead_id: project?.lead_id ?? (people.some((p) => p.user_id === me) ? me : ""),
    department_id: project?.department_id ?? spaces[0]?.department_id ?? "", access: project?.access ?? "department",
    start_date: project?.start_date ?? (edit ? "" : today()), target_date: project?.target_date ?? "",
    description: project?.description ?? "", member_ids: project?.member_ids ?? [],
  });
  const [keyTouched, setKeyTouched] = useState(edit);
  const [err, setErr] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof v, value: unknown) => setV((o) => ({ ...o, [k]: value }));
  const taken = useMemo(() => new Set(projects.filter((p) => p.id !== project?.id).map((p) => p.code)), [projects, project]);
  // Departments the person may move it to or create it in; the current one stays listed when editing.
  const depts = spaces.some((s) => s.department_id === v.department_id) || !project
    ? spaces : [{ department_id: project.department_id, name: project.department_name ?? "Current department" } as Workspace, ...spaces];

  const submit = async () => {
    const e: Errors = {};
    const name = v.name.trim(), code = v.code.trim();
    if (name.length < 2) e.name = "Give the project a name of at least 2 characters.";
    else if (projects.some((p) => p.id !== project?.id && p.name.toLowerCase() === name.toLowerCase())) e.name = "A project with this name already exists.";
    if (!/^[A-Z][A-Z0-9]{1,5}$/.test(code) && !(edit && code === project!.code)) e.code = "Use 2 to 6 capital letters or digits, starting with a letter.";
    else if (taken.has(code)) e.code = `${code} is already used by ${projects.find((p) => p.code === code)?.name}.`;
    if (v.start_date && v.target_date && v.target_date < v.start_date) e.target_date = "The target date is before the start date.";
    if (!v.department_id) e.department_id = "Pick a department.";
    setErr(e);
    if (Object.keys(e).length) return;
    const body = {
      name, description: v.description, board_type: v.board_type, lead_id: v.lead_id || null, access: v.access,
      start_date: v.start_date || null, target_date: v.target_date || null,
      member_ids: v.access === "private" ? v.member_ids : [],
      ...(edit ? (code !== project!.code ? { code } : {}) : { code }),
      ...(edit && v.department_id !== project!.department_id ? { department_id: v.department_id } : {}),
    };
    setBusy(true);
    try {
      const saved = edit
        ? await api.patch<Project>(`/api/engineering/projects/${project!.id}`, body)
        : await api.post<Project>(`/api/engineering/${v.department_id}/projects`, body);
      onSaved(saved, !edit);
    } catch (x) {
      const m = msg(x);
      setErr(/key|used by/i.test(m) ? { code: m } : /name/i.test(m) ? { name: m } : { form: m });
    } finally { setBusy(false); }
  };

  const remove = async () => {
    const n = tasks.filter((t) => t.project_id === project!.id).length;
    if (!window.confirm(n ? `Delete ${project!.code} ${project!.name} and its ${n} tasks? This cannot be undone.` : `Delete ${project!.code} ${project!.name}?`)) return;
    try { await api.del(`/api/engineering/projects/${project!.id}`); onDeleted(project!); } catch (x) { setErr({ form: msg(x) }); }
  };

  return (
    <Modal title={edit ? `${project!.code} ${project!.name}` : "Create project"} onClose={onClose} onSubmit={submit}
           sub={edit ? "Project details" : "A project holds related tasks. It gets its own key, lead and board."}
           foot={<>{edit && <button type="button" className="danger-link" onClick={remove}>Delete project</button>}
             <span className="spacer" /><button type="button" onClick={onClose}>Cancel</button>
             <button className="primary" disabled={busy}>{edit ? "Save changes" : "Create project"}</button></>}>
      {!edit && (
        <fieldset className="hm-types wide"><legend>Board type</legend>
          {(Object.keys(TYPES) as ("scrum" | "kanban")[]).map((k) => (
            <label key={k} className="hm-type"><input type="radio" name="type" checked={v.board_type === k} onChange={() => set("board_type", k)} />
              <b>{TYPES[k][0]}</b><span className="sub">{TYPES[k][1]}</span></label>
          ))}
        </fieldset>
      )}
      <Field label="Name" wide error={err.name}>
        <input data-autofocus autoFocus maxLength={60} autoComplete="off" required value={v.name} aria-invalid={!!err.name || undefined}
               onChange={(e) => { set("name", e.target.value); if (!keyTouched) set("code", suggestKey(e.target.value, taken)); }} />
      </Field>
      <Field label="Key" error={err.code} hint={used ? "Fixed, because tasks already use it." : "Task keys start with it, like KEY-1. 2 to 6 letters or digits."}>
        <input maxLength={6} autoComplete="off" required readOnly={used} value={v.code} aria-invalid={!!err.code || undefined}
               onChange={(e) => { setKeyTouched(true); set("code", e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "")); }} />
      </Field>
      <Field label="Project lead">
        <select value={v.lead_id} onChange={(e) => set("lead_id", e.target.value)}>
          <option value="">No lead</option>
          {people.map((p) => <option key={p.user_id} value={p.user_id}>{p.display_name}</option>)}
        </select>
      </Field>
      <Field label="Department" error={err.department_id}>
        <select value={v.department_id} onChange={(e) => set("department_id", e.target.value)}>
          {depts.map((d) => <option key={d.department_id} value={d.department_id}>{d.name}</option>)}
        </select>
      </Field>
      <Field label="Who can see it">
        <select value={v.access} onChange={(e) => set("access", e.target.value)}>
          {Object.entries(ACCESS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </Field>
      {v.access === "private" ? (
        <Field label="People added" wide hint="They can see it. The lead and department managers always can.">
          <select multiple size={4} value={v.member_ids}
                  onChange={(e) => set("member_ids", [...e.target.selectedOptions].map((o) => o.value))}>
            {people.map((p) => <option key={p.user_id} value={p.user_id}>{p.display_name}</option>)}
          </select>
        </Field>
      ) : null}
      <Field label="Start date"><input type="date" value={v.start_date} onChange={(e) => set("start_date", e.target.value)} /></Field>
      <Field label="Target date" error={err.target_date}>
        <input type="date" value={v.target_date} aria-invalid={!!err.target_date || undefined} onChange={(e) => set("target_date", e.target.value)} />
      </Field>
      {edit && (
        <Field label="Board type">
          <select value={v.board_type} onChange={(e) => set("board_type", e.target.value)}>
            {Object.entries(TYPES).map(([k, [n]]) => <option key={k} value={k}>{n}</option>)}
          </select>
        </Field>
      )}
      <Field label="Description" wide>
        <textarea rows={3} placeholder="What is this project for?" value={v.description} onChange={(e) => set("description", e.target.value)} />
      </Field>
      {err.form && <p className="field-error wide">{err.form}</p>}
    </Modal>
  );
}

export function TaskForm({ pre, projects, tasks, people, meName, onClose, onCreated }: {
  pre: { project?: string; status?: string; who?: string }; projects: Project[]; tasks: Task[]; people: Person[]; meName: string;
  onClose: () => void; onCreated: (t: Task, more: boolean) => void;
}) {
  const open = projects.filter((p) => p.can_write && !CLOSED.includes(p.status));
  const [pid, setPid] = useState(open.some((p) => p.id === pre.project) ? pre.project! : open[0]?.id ?? "");
  const p = open.find((x) => x.id === pid);
  const statuses = p?.workflow?.statuses ?? [];
  const blank = () => ({
    kind: "task", title: "", description: "", status: statuses.some((s) => s.key === pre.status) ? pre.status! : statuses[0]?.key ?? "",
    priority: "medium", assignee_id: pre.who ?? "", sprint: "true", start_date: today(), due_date: addDays(today(), 4), after: "",
  });
  const [v, setV] = useState(blank);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const set = (k: keyof ReturnType<typeof blank>, value: string) => setV((o) => ({ ...o, [k]: value }));
  useEffect(() => {
    // A project's statuses differ: keep the chosen one only when the new project has it.
    setV((o) => ({ ...o, status: statuses.some((s) => s.key === o.status) ? o.status : statuses[0]?.key ?? "", after: "" }));
  }, [pid]);

  const submit = async () => {
    const e: Errors = {};
    const title = v.title.trim();
    if (title.length < 2) e.title = "Write a short summary of the task.";
    if (!v.start_date) e.start_date = "Pick a start date.";
    if (!v.due_date) e.due_date = "Pick a due date.";
    else if (v.start_date && v.due_date < v.start_date) e.due_date = "The due date is before the start date.";
    setErr(e);
    if (Object.keys(e).length || !p) return;
    setBusy(true);
    try {
      const t = await api.post<Task>(`/api/engineering/projects/${p.id}/tasks`, {
        title, description: v.description, kind: v.kind, priority: v.priority, status: v.status,
        assignee_id: v.assignee_id || null, in_sprint: p.board_type === "kanban" || v.sprint !== "false",
        start_date: v.start_date, due_date: v.due_date, after_task_id: v.after || null,
      });
      onCreated(t, more);
      if (more) { setV((o) => ({ ...o, title: "", description: "" })); titleRef.current?.focus(); }
    } catch (x) { setErr({ form: msg(x) }); } finally { setBusy(false); }
  };

  if (!p) {
    return (
      <Modal title="Create task" sub="Tasks always belong to a project." onClose={onClose} onSubmit={onClose}
             foot={<><span className="spacer" /><button className="primary">Close</button></>}>
        <p className="sub wide">There is no open project you can add tasks to. Create a project first, or ask its lead for access.</p>
      </Modal>
    );
  }
  return (
    <Modal title={`Create task in ${p.code}`} sub={`Reporter: ${meName}. Press C anywhere in Work Hub to open this.`} onClose={onClose} onSubmit={submit}
           foot={<><label className="hm-more"><input type="checkbox" checked={more} onChange={(e) => setMore(e.target.checked)} /> Create another</label>
             <span className="spacer" /><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Create</button></>}>
      <Field label="Project">
        <select value={pid} onChange={(e) => setPid(e.target.value)}>
          {open.map((x) => <option key={x.id} value={x.id}>{x.code} {x.name}</option>)}
        </select>
      </Field>
      <Field label="Type">
        <div className="seg hm-kind">
          {KINDS.map((k) => (
            <label key={k}><input type="radio" name="kind" checked={v.kind === k} onChange={() => set("kind", k)} />
              <span className={`kind ${cap(k)}`} />{cap(k)}</label>
          ))}
        </div>
      </Field>
      <Field label="Summary" wide error={err.title}>
        <input ref={titleRef} autoFocus maxLength={120} autoComplete="off" placeholder="What needs to be done?" required
               value={v.title} aria-invalid={!!err.title || undefined} onChange={(e) => set("title", e.target.value)} />
      </Field>
      <Field label="Description" wide>
        <textarea rows={3} placeholder="Details, links, acceptance criteria" value={v.description} onChange={(e) => set("description", e.target.value)} />
      </Field>
      <Field label="Status">
        <select value={v.status} onChange={(e) => set("status", e.target.value)}>
          {statuses.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
        </select>
      </Field>
      <Field label="Priority">
        <select value={v.priority} onChange={(e) => set("priority", e.target.value)}>
          {PRI.map((x) => <option key={x} value={x}>{cap(x)}</option>)}
        </select>
      </Field>
      <Field label="Assignee">
        <select value={v.assignee_id} onChange={(e) => set("assignee_id", e.target.value)}>
          <option value="">Unassigned</option>
          {people.map((x) => <option key={x.user_id} value={x.user_id}>{x.display_name}</option>)}
        </select>
      </Field>
      <Field label="Sprint">
        {p.board_type === "kanban"
          ? <select disabled><option>On the board (Kanban, no sprints)</option></select>
          : <select value={v.sprint} onChange={(e) => set("sprint", e.target.value)}>
              <option value="true">{SPRINT}</option><option value="false">Backlog</option></select>}
      </Field>
      <Field label="Start date" error={err.start_date}>
        <input type="date" value={v.start_date} aria-invalid={!!err.start_date || undefined} onChange={(e) => set("start_date", e.target.value)} />
      </Field>
      <Field label="Due date" error={err.due_date}>
        <input type="date" value={v.due_date} aria-invalid={!!err.due_date || undefined} onChange={(e) => set("due_date", e.target.value)} />
      </Field>
      <Field label="Starts after" wide hint="Shown as an arrow on the timeline.">
        <select value={v.after} onChange={(e) => set("after", e.target.value)}>
          <option value="">Nothing</option>
          {tasks.filter((t) => t.project_id === p.id).sort(order).map((t) => <option key={t.id} value={t.id}>{t.key} {t.title}</option>)}
        </select>
      </Field>
      {err.form && <p className="field-error wide">{err.form}</p>}
    </Modal>
  );
}

type Draft = { ref: string; name: string; category: StatusCategory };

const DEFAULTS: Record<"scrum" | "kanban", () => { name: string; any: boolean; statuses: Draft[]; moves: Record<string, string[]> }> = {
  scrum: () => ({ name: "Software workflow", any: false,
    statuses: [{ ref: "todo", name: "To do", category: "todo" }, { ref: "in_progress", name: "In progress", category: "progress" },
      { ref: "review", name: "In review", category: "progress" }, { ref: "blocked", name: "Blocked", category: "blocked" },
      { ref: "done", name: "Done", category: "done" }],
    moves: { todo: ["in_progress", "blocked"], in_progress: ["review", "blocked", "todo"], review: ["done", "in_progress"],
      blocked: ["in_progress", "todo"], done: ["in_progress"] } }),
  kanban: () => ({ name: "Simple workflow", any: true,
    statuses: [{ ref: "todo", name: "To do", category: "todo" }, { ref: "in_progress", name: "In progress", category: "progress" },
      { ref: "done", name: "Done", category: "done" }], moves: {} }),
};

export function WorkflowForm({ project, tasks, readOnly, onClose, onSaved, toast }: {
  project: Project; tasks: Task[]; readOnly: boolean; onClose: () => void; onSaved: (p: Project) => void; toast: (t: string) => void;
}) {
  const wf = project.workflow!;
  const [name, setName] = useState(wf.name);
  const [any, setAny] = useState(wf.any_move);
  const [S, setS] = useState<Draft[]>(wf.statuses.map((s) => ({ ref: s.key, name: s.name, category: s.category })));
  const [moves, setMoves] = useState<Record<string, string[]>>(() => JSON.parse(JSON.stringify(wf.moves)));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const count = (ref: string) => tasks.filter((t) => t.project_id === project.id && t.status === ref).length;
  const nm = (ref: string) => S.find((s) => s.ref === ref);
  const swap = (i: number, j: number) => setS((o) => { const n = [...o]; [n[i], n[j]] = [n[j], n[i]]; return n; });
  const edit = (i: number, patch: Partial<Draft>) => setS((o) => o.map((s, k) => (k === i ? { ...s, ...patch } : s)));
  const remove = (i: number) => {
    const gone = S[i].ref;
    setS((o) => o.filter((_, k) => k !== i));
    setMoves((m) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== gone).map(([k, l]) => [k, l.filter((x) => x !== gone)])));
  };
  const add = () => {
    const ref = "new_" + Date.now().toString(36);
    setS((o) => [...o.slice(0, -1), { ref, name: "New status", category: "progress" }, ...o.slice(-1)]);
  };
  const toggleAny = (on: boolean) => {
    setAny(on);
    if (!on && !Object.keys(moves).length) setMoves(Object.fromEntries(S.map((a, i) => [a.ref, S.filter((_, j) => Math.abs(i - j) === 1).map((b) => b.ref)])));
  };
  const toggleMove = (a: string, b: string, on: boolean) =>
    setMoves((m) => { const l = new Set(m[a] ?? []); if (on) l.add(b); else l.delete(b); return { ...m, [a]: [...l] }; });
  const reset = () => {
    const d = DEFAULTS[project.board_type ?? "scrum"]();
    const lost = S.filter((s) => count(s.ref) && !d.statuses.some((y) => y.ref === s.ref));
    if (lost.length) return toast(`Move the tasks in ${lost.map((x) => x.name).join(", ")} first; the default has no such status.`);
    setName(d.name); setAny(d.any); setS(d.statuses); setMoves(d.moves);
  };
  const save = async () => {
    const names = S.map((x) => x.name.trim());
    const m = !name.trim() ? "Give the workflow a name."
      : names.some((n) => !n) ? "Every status needs a name."
      : new Set(names.map((n) => n.toLowerCase())).size !== names.length ? "Two statuses have the same name."
      : !S.some((x) => x.category === "done") ? "Add at least one status in the Done category, so tasks can be finished."
      : S.every((x) => x.category === "done") ? "Add at least one status that is not Done." : "";
    if (m) return setError(m);
    setBusy(true);
    try {
      const saved = await api.put<Project>(`/api/engineering/projects/${project.id}/workflow`, {
        name: name.trim(), any_move: any, statuses: S.map((x) => ({ ref: x.ref, name: x.name.trim(), category: x.category })),
        moves: any ? [] : Object.entries(moves).flatMap(([a, l]) => l.filter((b) => nm(a) && nm(b)).map((b) => [a, b])),
      });
      onSaved(saved);
    } catch (x) { setError(msg(x)); } finally { setBusy(false); }
  };
  const targets = (a: Draft) => (any ? S.filter((b) => b.ref !== a.ref).map((b) => b.ref) : moves[a.ref] ?? []);

  return (
    <Modal wide title={`Workflow for ${project.code}`} onClose={onClose} onSubmit={readOnly ? onClose : save}
           sub={`${project.name}. Statuses become the board's columns, in this order. A task can only move along the arrows you allow.`}
           foot={readOnly ? <><span className="sub">Only people who manage this project can change its workflow.</span><span className="spacer" /><button className="primary">Close</button></>
             : <><button type="button" onClick={reset}>Reset to default</button><span className="spacer" />
               <button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Save workflow</button></>}>
      <fieldset disabled={readOnly} className="wide" style={{ display: "contents" }}>
        <Field label="Workflow name" wide><input maxLength={40} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <div className="wide"><h3 className="hm-h">Statuses</h3>
          <ol className="wfe-list">{S.map((st, i) => {
            const n = count(st.ref);
            return (
              <li key={st.ref}>
                <span className="wfe-ord">
                  <button type="button" disabled={!i} aria-label={`Move ${st.name} up`} onClick={() => swap(i, i - 1)}>&#x2191;</button>
                  <button type="button" disabled={i === S.length - 1} aria-label={`Move ${st.name} down`} onClick={() => swap(i, i + 1)}>&#x2193;</button>
                </span>
                <input value={st.name} maxLength={24} aria-label="Status name" onChange={(e) => edit(i, { name: e.target.value })} />
                <select value={st.category} aria-label={`Category of ${st.name}`} onChange={(e) => edit(i, { category: e.target.value as StatusCategory })}>
                  {Object.entries(CATS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
                <span className="sub wfe-n">{n} tasks</span>
                <button type="button" className="icon-btn" disabled={!!n || S.length <= 2} aria-label={`Remove ${st.name}`} onClick={() => remove(i)}
                        title={n ? "Move its tasks to another status first" : S.length <= 2 ? "A workflow needs at least two statuses" : "Remove"}>&#x2715;</button>
              </li>
            );
          })}</ol>
          <button type="button" onClick={add} disabled={S.length >= 12}>+ Add status</button>
          <p className="sub wfe-cats">{(Object.keys(CATS) as StatusCategory[]).map((k) => <span key={k} className={`lz ${k}`}>{CATS[k]}</span>)}
            {" "}Categories colour the status and drive the counts: Done closes a task, Blocked marks it as stuck.</p>
        </div>
        <div className="wide"><h3 className="hm-h">Allowed moves</h3>
          <label className="hm-more"><input type="checkbox" checked={any} onChange={(e) => toggleAny(e.target.checked)} /> Any status can move to any other</label>
          {!any && (
            <div className="wfe-grid" role="table" style={{ ["--n" as string]: S.length }}>
              <span role="columnheader" className="sub">From \ To</span>
              {S.map((t) => <span key={t.ref} role="columnheader">{t.name}</span>)}
              {S.map((a) => (
                <Fragment key={a.ref}>
                  <span role="rowheader">{a.name}</span>
                  {S.map((b) => (a.ref === b.ref ? <span key={b.ref} className="wfe-self">&#x2014;</span> : (
                    <label key={b.ref} className="wfe-cell"><input type="checkbox" aria-label={`${a.name} to ${b.name}`}
                      checked={(moves[a.ref] ?? []).includes(b.ref)} onChange={(e) => toggleMove(a.ref, b.ref, e.target.checked)} /></label>
                  )))}
                </Fragment>
              ))}
            </div>
          )}
          <ul className="wfe-sum">{S.map((a) => {
            const to = targets(a).map(nm).filter(Boolean) as Draft[];
            return (
              <li key={a.ref}><Lz s={{ key: a.ref, name: a.name, category: a.category }} /> <span aria-hidden="true">&#x2192;</span>{" "}
                {to.length ? to.map((b) => <Lz key={b.ref} s={{ key: b.ref, name: b.name, category: b.category }} />)
                  : <span className="sub">nowhere (a dead end)</span>}</li>
            );
          })}</ul>
        </div>
      </fieldset>
      {error && <p className="field-error wide">{error}</p>}
    </Modal>
  );
}
