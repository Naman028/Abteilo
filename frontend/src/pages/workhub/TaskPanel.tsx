// The task side panel: every field saves on change; comments come from the server.
import { useEffect, useState } from "react";
import { ApiError, api, when } from "../../api";
import type { Project, Task, TaskComment } from "../../types";
import { CLOSED, KINDS, PRI, cap, nextOf, order, statusOf, type Person } from "./shared";

export function TaskPanel({ task, projects, tasks, people, onClose, onChanged, onDeleted, onWorkflow, toast }: {
  task: Task; projects: Project[]; tasks: Task[]; people: Person[]; onClose: () => void; onChanged: (t: Task) => void;
  onDeleted: (t: Task) => void; onWorkflow: (p: Project) => void; toast: (t: string) => void;
}) {
  const p = projects.find((x) => x.id === task.project_id);
  const canWrite = !!p?.can_write && p.status !== "archived";
  const ro = !canWrite;
  const [comments, setComments] = useState<TaskComment[] | null>(null);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    setComments(null);
    api.get<TaskComment[]>(`/api/engineering/tasks/${task.id}/comments`).then((c) => alive && setComments(c), () => alive && setComments([]));
    return () => { alive = false; };
  }, [task.id]);

  const save = async (body: Record<string, unknown>, note?: (t: Task) => string) => {
    try {
      const t = await api.patch<Task>(`/api/engineering/tasks/${task.id}`, body);
      onChanged(t);
      if (note) toast(note(t));
    } catch (e) { toast(e instanceof ApiError ? e.message : "Could not save."); onChanged(task); }
  };
  const setDate = (k: "start_date" | "due_date", value: string) => {
    const body: Record<string, string | null> = { [k]: value || null };
    if (value && k === "start_date" && task.due_date && task.due_date < value) body.due_date = value;
    if (value && k === "due_date" && task.start_date && task.start_date > value) body.start_date = value;
    save(body);
  };
  const remove = async () => {
    if (!window.confirm(`Delete ${task.key} ${task.title}? This cannot be undone.`)) return;
    try { await api.del(`/api/engineering/tasks/${task.id}`); onDeleted(task); } catch (e) { toast(e instanceof ApiError ? e.message : "Could not delete."); }
  };
  const addComment = async () => {
    if (!comment.trim()) return;
    setBusy(true);
    try {
      const c = await api.post<TaskComment>(`/api/engineering/tasks/${task.id}/comments`, { body: comment });
      setComments((o) => [...(o ?? []), c]);
      setComment("");
      onChanged({ ...task, comment_count: (task.comment_count ?? 0) + 1 });
    } catch (e) { toast(e instanceof ApiError ? e.message : "Could not add the comment."); } finally { setBusy(false); }
  };
  const moveTargets = projects.filter((x) => x.id === task.project_id || (x.can_write && !CLOSED.includes(x.status)));
  const wf = p?.workflow;

  return (
    <aside className="side" aria-label={`${task.key} ${task.title}`}>
      <header><span>{task.key}, {p?.name ?? "Project"}</span>
        {canWrite && <button onClick={remove}>Delete</button>}<button onClick={onClose}>Close</button></header>
      <div className="scroll" key={task.id + task.updated_at}>
        <label>Title<input disabled={ro} defaultValue={task.title} maxLength={200}
          onBlur={(e) => { const v = e.target.value.trim(); if (v !== task.title && v.length >= 2) save({ title: v }); }} /></label>
        <div className="fields">
          <label>Status
            <select disabled={ro} value={task.status} onChange={(e) => save({ status: e.target.value })}>
              <option value={task.status}>{statusOf(p, task.status).name}</option>
              {nextOf(p, task).map((k) => <option key={k} value={k}>Move to {statusOf(p, k).name}</option>)}
            </select>
            <small className="sub">{wf?.name}. <button type="button" className="link" onClick={() => p && onWorkflow(p)}>See the workflow</button></small>
          </label>
          <label>Assignee
            <select disabled={ro} value={task.assignee_id ?? ""} onChange={(e) => save({ assignee_id: e.target.value || null })}>
              <option value="">Unassigned</option>
              {task.assignee_id && !people.some((x) => x.user_id === task.assignee_id) && <option value={task.assignee_id}>{task.assignee_name} (inactive)</option>}
              {people.map((x) => <option key={x.user_id} value={x.user_id}>{x.display_name}</option>)}
            </select>
          </label>
          <label>Priority
            <select disabled={ro} value={task.priority} onChange={(e) => save({ priority: e.target.value })}>
              {PRI.map((x) => <option key={x} value={x}>{cap(x)}</option>)}
            </select>
          </label>
          <label>Type
            <select disabled={ro} value={task.kind} onChange={(e) => save({ kind: e.target.value })}>
              {KINDS.map((x) => <option key={x} value={x}>{cap(x)}</option>)}
            </select>
          </label>
          <label>Start date<input disabled={ro} type="date" defaultValue={task.start_date ?? ""} onChange={(e) => setDate("start_date", e.target.value)} /></label>
          <label>Due date<input disabled={ro} type="date" defaultValue={task.due_date ?? ""} onChange={(e) => setDate("due_date", e.target.value)} /></label>
          <label>Project
            <select disabled={ro} value={task.project_id} onChange={(e) => save({ project_id: e.target.value }, (t) => `Moved. Its key is now ${t.key}.`)}>
              {moveTargets.map((x) => <option key={x.id} value={x.id}>{x.code} {x.name}</option>)}
            </select>
          </label>
          <label>Starts after
            <select disabled={ro} value={task.after_task_id ?? ""} onChange={(e) => save({ after_task_id: e.target.value || null })}>
              <option value="">Nothing</option>
              {tasks.filter((y) => y.id !== task.id && y.project_id === task.project_id).sort(order)
                .map((y) => <option key={y.id} value={y.id}>{y.key} {y.title}</option>)}
            </select>
          </label>
        </div>
        <label>Description<textarea disabled={ro} rows={4} defaultValue={task.description} placeholder="What needs to be done?"
          onBlur={(e) => { if (e.target.value !== task.description) save({ description: e.target.value }); }} /></label>
        <p className="sub">Reported by {task.reporter_name ?? "someone who has left"}</p>
        <h3>Comments</h3>
        {comments === null ? <p className="sub">Loading comments…</p>
          : comments.length === 0 ? <p className="sub">No comments yet.</p>
          : comments.map((c) => <p key={c.id}><b>{c.author_name}</b> <span className="sub">{when(c.created_at)}</span><br />{c.body}</p>)}
        {canWrite && (
          <div className="row">
            <input value={comment} placeholder="Add a comment" aria-label="Add a comment" maxLength={4000}
                   onChange={(e) => setComment(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addComment(); } }} />
            <button type="button" className="primary" disabled={busy || !comment.trim()} onClick={addComment}>Comment</button>
          </div>
        )}
        {!canWrite && <p className="sub">You can read this task. Changing it needs task access in its department.</p>}
      </div>
    </aside>
  );
}
