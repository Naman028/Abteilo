// Work Hub helpers shared by the views, the dialogs and the task panel.
import type { ReactNode } from "react";
import type { Priority, Project, StatusCategory, Task, TaskKind, WorkflowStatus } from "../../types";

export const PRI: Priority[] = ["highest", "high", "medium", "low", "lowest"];
export const KINDS: TaskKind[] = ["task", "story", "bug"];
export const CATS: Record<StatusCategory, string> = { todo: "To do", progress: "In progress", blocked: "Blocked", done: "Done" };
export const TYPES: Record<"scrum" | "kanban", [string, string]> = {
  scrum: ["Scrum", "Plan work in sprints from a backlog. For teams that deliver in cycles."],
  kanban: ["Kanban", "Work flows across the board continuously. No sprints."],
};
export const ACCESS: Record<"department" | "company" | "private", string> = {
  department: "Department members", company: "Everyone in the company", private: "Only people you add",
};
export const SPRINT = "Current sprint";
export const CLOSED = ["done", "archived"];

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const ini = (n?: string | null) => (n ? n.split(" ").map((w) => w[0]).join("").slice(0, 3) : "?");
export const date = (d?: string | null) =>
  d ? new Date(d + "T12:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "No date";

export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export function addDays(s: string, n: number) {
  const d = new Date(s + "T00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const dayNo = (s: string) => Math.round(Date.parse(s + "T00:00Z") / 864e5);
export const fromNo = (n: number) => new Date(n * 864e5).toISOString().slice(0, 10);

/** Highest priority first, then the order people gave inside a priority. */
export const order = (a: Task, b: Task) =>
  PRI.indexOf(a.priority ?? "medium") - PRI.indexOf(b.priority ?? "medium") || (a.rank ?? 0) - (b.rank ?? 0)
  || (a.num ?? 0) - (b.num ?? 0);

export const statusOf = (p: Project | undefined, key: string): WorkflowStatus =>
  p?.workflow?.statuses.find((s) => s.key === key) ?? { key, name: key, category: "todo" };

/** Statuses a task may move to from its current one. */
export function nextOf(p: Project | undefined, t: Task): string[] {
  const w = p?.workflow;
  if (!w) return [];
  // In board order, like the columns.
  const allowed = w.any_move ? null : new Set(w.moves[t.status] ?? []);
  return w.statuses.filter((s) => s.key !== t.status && (!allowed || allowed.has(s.key))).map((s) => s.key);
}
export const canMove = (p: Project | undefined, t: Task, to: string) => to === t.status || nextOf(p, t).includes(to);

const ARROW: Record<Priority, string> = {
  highest: "M6 13l6-6 6 6M6 19l6-6 6 6", high: "M6 15l6-6 6 6", medium: "M6 10h12M6 15h12",
  low: "M6 9l6 6 6-6", lowest: "M6 5l6 6 6-6M6 11l6 6 6-6",
};

export function Pri({ p }: { p: Priority }) {
  return (
    <span className={`pri ${cap(p)}`} title={`${cap(p)} priority`}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ARROW[p]} /></svg>{cap(p)}
    </span>
  );
}

export function Av({ name }: { name?: string | null }) {
  return <span className={`avatar${name ? "" : " none"}`} title={name || "Unassigned"}>{ini(name)}</span>;
}

export const Lz = ({ s }: { s: WorkflowStatus }) => <span className={`lz ${s.category}`}>{s.name}</span>;
export const Kind = ({ k }: { k?: TaskKind }) => <span className={`kind ${cap(k ?? "task")}`} title={cap(k ?? "task")} />;

/** A labelled field in a dialog, with an optional hint and its error. */
export function Field({ label, hint, error, wide, children }: {
  label: string; hint?: ReactNode; error?: string | null; wide?: boolean; children: ReactNode;
}) {
  return (
    <label className={`hm-f${wide ? " wide" : ""}`}>
      <span>{label}</span>{children}
      {hint && <small className="sub">{hint}</small>}
      {error && <small className="field-error">{error}</small>}
    </label>
  );
}

/** The dialog box used by Create project, Create task and the workflow editor. */
export function Modal({ title, sub, wide, onClose, onSubmit, children, foot }: {
  title: string; sub: ReactNode; wide?: boolean; onClose: () => void; onSubmit: () => void; children: ReactNode; foot: ReactNode;
}) {
  return (
    <div className="hm" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className={`hm-box${wide ? " wide" : ""}`} role="dialog" aria-modal="true" aria-label={title} noValidate
            onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
        <header><div><h2>{title}</h2><p className="sub">{sub}</p></div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>&#x2715;</button></header>
        <div className="hm-body">{children}</div>
        <footer>{foot}</footer>
      </form>
    </div>
  );
}

export interface Person { user_id: string; display_name: string }
