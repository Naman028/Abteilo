import { KeyboardEvent, ReactNode, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

const TONE: Record<string, string> = {
  approved: "green", done: "green", active: "green", complete: "green", indexed: "green", searchable: "green",
  submitted: "amber", proposed: "amber", blocked: "amber", pending: "amber", in_progress: "purple", planned: "purple",
  todo: "", rejected: "red", revoked: "red", cancelled: "", archived: "", failed: "red",
};
const LABEL: Record<string, string> = {
  submitted: "Pending review", proposed: "Pending approval", in_progress: "In progress", todo: "To do", done: "Done",
};

/** A status as colour **and** text, with a dot (never colour alone). */
export function StatusBadge({ status, label }: { status: string; label?: string }) {
  const tone = TONE[status] ?? "";
  const text = label ?? LABEL[status] ?? status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " ");
  return <span className={`status ${tone}`}><span className="dot" aria-hidden="true" />{text}</span>;
}

/** Side panel over the page (or, `centered`, a dialog box in the middle). Escape and the backdrop close it; focus
 * moves in (to the element marked `data-autofocus`, else the first control) and returns afterwards. Pass a stable
 * `onClose` (useCallback): a new function re-runs the focus step. */
export function Drawer({ title, sub, onClose, children, footer, wide, centered }: {
  title: ReactNode; sub?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean;
  centered?: boolean;
}) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    (ref.current?.querySelector<HTMLElement>("[data-autofocus]")
      ?? ref.current?.querySelector<HTMLElement>("button, a[href], input, select, textarea"))?.focus();
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); back?.focus?.(); };
  }, [onClose]);
  return (
    <div className={`overlay${centered ? " center" : ""}`} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section ref={ref} className={`drawer${wide ? " wide" : ""}${centered ? " dialog" : ""}`} role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined}>
        <header className="drawer-head">
          <div><h2>{title}</h2>{sub && <p className="sub">{sub}</p>}</div>
          <button type="button" className="icon-btn" aria-label="Close panel" onClick={onClose}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6" /></svg>
          </button>
        </header>
        <div className="drawer-body">{children}</div>
        {footer && <footer className="drawer-foot">{footer}</footer>}
      </section>
    </div>
  );
}

/** Client-side paging for lists that are already bounded by the API. */
export function usePager<T>(rows: T[], size = 8) {
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(page, pages);
  const start = (current - 1) * size;
  return {
    slice: rows.slice(start, start + size),
    pager: rows.length > size ? (
      <div className="pagination">
        <span className="sub">{start + 1}–{Math.min(start + size, rows.length)} of {rows.length}</span>
        <div className="row">
          <button className="small" disabled={current === 1} onClick={() => setPage(current - 1)}>Previous</button>
          {Array.from({ length: pages }, (_, i) => (
            <button key={i} className={`small${current === i + 1 ? " current" : ""}`} aria-current={current === i + 1 ? "page" : undefined}
                    aria-label={`Page ${i + 1}`} onClick={() => setPage(i + 1)}>{i + 1}</button>
          ))}
          <button className="small" disabled={current === pages} onClick={() => setPage(current + 1)}>Next</button>
        </div>
      </div>
    ) : null,
  };
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-box">
      <h2>{title}</h2>
      {children && <p className="sub">{children}</p>}
      {action}
    </div>
  );
}

/** Marks a page whose feature is planned: what it will do, and that the preview below is sample data. */
export function PlannedBanner({ children }: { children: ReactNode }) {
  return (
    <div className="planned-banner" role="note">
      <span className="status purple"><span className="dot" aria-hidden="true" />Planned</span>
      <span>{children} The preview below uses <strong>sample data</strong>; nothing here is saved or sent.</span>
    </div>
  );
}

/** Breadcrumb + title + description, the start of every routed page. */
export function PageHeader({ crumbs, title, description, meta, actions }: {
  crumbs: { label: string; to?: string }[];
  title: ReactNode;
  description?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div>
        <nav className="breadcrumb" aria-label="Breadcrumb">
          <ol>
            {crumbs.map((c, i) => (
              <li key={c.label}>
                {i === crumbs.length - 1 ? <span aria-current="page">{c.label}</span>
                  : c.to ? <Link to={c.to}>{c.label}</Link> : c.label}
              </li>
            ))}
          </ol>
        </nav>
        <h1>{title}</h1>
        {description && <div className="sub">{description}</div>}
        {meta && <div className="meta">{meta}</div>}
      </div>
      {actions && <div className="row">{actions}</div>}
    </header>
  );
}

/** ARIA tablist with roving focus: arrow keys, Home and End move between tabs. */
export function Tabs({ id, tabs, active, onChange }: {
  id: string;
  tabs: [key: string, label: string][];
  active: string;
  onChange: (key: string) => void;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: KeyboardEvent, i: number) => {
    const last = tabs.length - 1;
    const next = { ArrowRight: i === last ? 0 : i + 1, ArrowLeft: i === 0 ? last : i - 1, Home: 0, End: last }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    refs.current[next]?.focus();
    onChange(tabs[next][0]);
  };
  return (
    <div className="tabs" role="tablist">
      {tabs.map(([key, label], i) => (
        <button key={key} ref={(el) => { refs.current[i] = el; }} role="tab" id={`${id}-tab-${key}`}
                aria-selected={active === key} aria-controls={`${id}-panel`} tabIndex={active === key ? 0 : -1}
                className={active === key ? "active" : ""} onClick={() => onChange(key)} onKeyDown={(e) => onKey(e, i)}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function TabPanel({ id, active, children }: { id: string; active: string; children: ReactNode }) {
  return <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${active}`}>{children}</div>;
}

/** KPI tile: a button when it navigates, plain text otherwise. */
export function Stat({ value, label, onClick }: { value: ReactNode; label: string; onClick?: () => void }) {
  const body = (<><div className="value">{value}</div><div className="label">{label}</div></>);
  return onClick
    ? <button type="button" className="card stat" onClick={onClick}>{body}</button>
    : <div className="card stat">{body}</div>;
}

export type Decision = "approve" | "reject";

/** The Approve / Reject pair used by every approval queue. */
export function DecisionButtons({ busy, onDecide }: { busy: boolean; onDecide: (decision: Decision) => void }) {
  return (
    <div className="row">
      <button className="small primary" disabled={busy} onClick={() => onDecide("approve")}>Approve</button>
      <button className="small danger" disabled={busy} onClick={() => onDecide("reject")}>Reject</button>
    </div>
  );
}

/** Two-letter initials for an avatar. */
export const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase();

const MARKS: Record<string, string> = { engineering: "EN", finance: "FI", human_resources: "HR", it_security: "IT" };

/** Neutral two-letter monogram that identifies a department (not its status). */
export function DeptMark({ template, name }: { template: string; name: string }) {
  const mark = MARKS[template] ?? name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  return <span className="dept-mark" aria-hidden="true">{mark}</span>;
}

export const DEPARTMENT_PURPOSE: Record<string, string> = {
  engineering: "Projects, tasks and technical documents, with the relationships between them.",
  finance: "Budgets, purchase requests and approvals for this department.",
  human_resources: "Leave requests, balances and HR policies.",
  it_security: "Role changes, access requests and security policies.",
  custom: "Department documents and the department assistant.",
};
