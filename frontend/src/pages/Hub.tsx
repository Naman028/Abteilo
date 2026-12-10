// Smaller pages built on existing data: departments overview, notifications and the person's reports.
import { Link } from "react-router-dom";
import { day, euro, when } from "../api";
import { Icon } from "../components/icons";
import { DEPARTMENT_PURPOSE, DeptMark, EmptyState, StatusBadge, usePager } from "../components/ui";
import { hasCompany, useLoad, useMe } from "../hooks";
import { useWork } from "../work";

interface DeptAdmin { id: string; name: string; template: string; status: string; modules: string[]; members: number }

export function DepartmentsPage() {
  const { me } = useMe();
  const isOwner = hasCompany(me, "department.manage");
  // Owners manage every department but are members of none by default; show the company's departments to them.
  const all = useLoad<DeptAdmin[]>(isOwner ? "/api/admin/departments" : null);
  const mine = new Set(me.workspaces.map((w) => w.department_id));
  const others = (all.data ?? []).filter((d) => !mine.has(d.id) && d.status === "active");
  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Departments</h1><p className="sub">Workspaces share a platform, not unrestricted access.</p></div>
        {isOwner && <Link className="btn primary-link with-icon" to="/owner/settings">{Icon.plus}Add department</Link>}
      </header>
      {others.length > 0 && (
        <>
          <h2 className="group-title">Company departments you manage</h2>
          <div className="department-grid">
            {others.map((d) => (
              <Link key={d.id} to="/owner/settings" className="panel dept-card">
                <div className="row"><DeptMark template={d.template} name={d.name} /><span className="spacer" /><span className="sub small-print">Manage</span></div>
                <h2>{d.name}</h2>
                <p className="sub">{DEPARTMENT_PURPOSE[d.template] ?? DEPARTMENT_PURPOSE.custom}</p>
                <div className="row chips"><span className="status">{d.members} member{d.members === 1 ? "" : "s"}</span>
                  {d.modules.map((m) => <span key={m} className="status">{m}</span>)}</div>
              </Link>
            ))}
          </div>
          <p className="note-line">{Icon.lock} Managing a department does not open its records. To work inside one, add yourself as a member in People &amp; roles.</p>
          {me.workspaces.length > 0 && <h2 className="group-title">Your departments</h2>}
        </>
      )}
      {me.workspaces.length === 0 ? (others.length === 0 && <EmptyState title="You are not in a department yet">An owner adds you to one.</EmptyState>) : (
        <div className="department-grid">
          {me.workspaces.map((w) => (
            <Link key={w.department_id} to={`/w/${w.department_id}`} className="panel dept-card">
              <div className="row"><DeptMark template={w.template} name={w.name} /><span className="spacer" />{Icon.arrow}</div>
              <h2>{w.name}</h2>
              <p className="sub">{DEPARTMENT_PURPOSE[w.template] ?? DEPARTMENT_PURPOSE.custom}</p>
              <div className="row chips">{w.modules.map((m) => <span key={m} className="status">{m}</span>)}</div>
            </Link>
          ))}
        </div>
      )}
      <p className="note-line">{Icon.info} Custom departments start with documents and an assistant. Other modules need their own implementation.</p>
    </div>
  );
}

const DECIDED = new Set(["approved", "rejected"]);

/** Derived from live work: decisions waiting on you, and your own requests that were decided. */
export function NotificationsPage() {
  const { items, loading } = useWork();
  const waiting = items.filter((i) => i.needsMe);
  const decided = items.filter((i) => i.mine && DECIDED.has(i.status));
  return (
    <div className="page narrow">
      <header className="page-head"><div><h1>Notifications</h1><p className="sub">Decisions waiting on you and updates to your requests.</p></div></header>
      {loading && <p className="sub">Loading…</p>}
      {!loading && waiting.length + decided.length === 0 && <EmptyState title="All caught up">Nothing needs your attention.</EmptyState>}
      {waiting.length > 0 && <h2 className="group-title">Needs your decision</h2>}
      {waiting.map((i) => (
        <Link key={i.key} to={`/approvals/${i.key}`} className="note-row">
          <span className="note-icon">{Icon.approve}</span>
          <span className="spacer"><b>{i.title}</b><span className="secondary">{i.detail}{i.purchase ? ` · ${euro(i.purchase.amount_cents)}` : ""} · {when(i.createdAt)}</span></span>
          <StatusBadge status={i.status} />
        </Link>
      ))}
      {decided.length > 0 && <h2 className="group-title">Your requests</h2>}
      {decided.map((i) => (
        <Link key={i.key} to={`/approvals/${i.key}`} className="note-row">
          <span className="note-icon">{Icon.inbox}</span>
          <span className="spacer"><b>{i.title}</b><span className="secondary">{i.detail}</span></span>
          <StatusBadge status={i.status} />
        </Link>
      ))}
      <p className="note-line">{Icon.info} Mentions, workflow failures and e-mail delivery arrive with Messages and Workflows (planned).</p>
    </div>
  );
}

interface ReportItem { id: string; title: string; kind: string; complete: boolean; created_at: string; expires_at: string }
const KIND: Record<string, string> = {
  engineering_progress: "Engineering progress", finance_status: "Finance status", hr_leave: "Leave overview",
  it_access: "Access overview", company_status: "Company status",
};

export function ReportsPage() {
  const reports = useLoad<ReportItem[]>("/api/reports");
  const { slice, pager } = usePager(reports.data ?? [], 8);
  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Reports</h1><p className="sub">Private, source-linked documents with an explicit lifetime.</p></div>
        <Link className="btn primary-link with-icon" to="/assistant" state={{ ask: "Create a progress report" }}>{Icon.plus}Create report</Link>
      </header>
      <p className="note-line">{Icon.lock} Only you can see your reports. Opening one re-checks your access to every source; a report expires after 30 days.</p>
      {reports.error && <div className="error">{reports.error}</div>}
      {reports.data && reports.data.length === 0 && (
        <EmptyState title="No reports yet" action={<Link to="/assistant" state={{ ask: "Create a progress report" }}>Ask the assistant for one {Icon.arrow}</Link>}>
          Ask the assistant to “create a progress report”; it appears here.
        </EmptyState>
      )}
      {slice.length > 0 && (
        <div className="table-wrap panel-table">
          <table>
            <thead><tr><th>Report</th><th>Type</th><th>Status</th><th>Created</th><th>Expires</th><th>Download</th></tr></thead>
            <tbody>
              {slice.map((r) => (
                <tr key={r.id}>
                  <td><b>{r.title}</b><span className="secondary">Private to you</span></td>
                  <td>{KIND[r.kind] ?? r.kind}</td>
                  <td><StatusBadge status={r.complete ? "complete" : "pending"} label={r.complete ? "Complete" : "Partial"} /></td>
                  <td>{day(r.created_at)}</td>
                  <td>{day(r.expires_at)}</td>
                  <td className="row"><a href={`/api/reports/${r.id}?format=pdf`}>PDF</a><a href={`/api/reports/${r.id}?format=docx`}>Word</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pager}
    </div>
  );
}
