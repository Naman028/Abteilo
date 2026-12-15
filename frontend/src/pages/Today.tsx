import { FormEvent, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, euro, when } from "../api";
import { Icon } from "../components/icons";
import { hasCompany, useLoad, useMe } from "../hooks";
import type { Conversation, LeaveSummary, Project } from "../types";
import { initials } from "../components/ui";
import { type WorkItem, useWork } from "../work";

const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
};

type Blocked = Project & { departmentName: string };

const STATUS_LABEL: Record<string, string> = {
  submitted: "Awaiting review", proposed: "Awaiting approval", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled", revoked: "Revoked",
};

/** The department scopes the assistant may answer in for this person (null = company briefing, owners only). */
export function useAssistantScopes() {
  const { me } = useMe();
  const scopes: { id: string | null; name: string }[] = me.workspaces
    .filter((w) => w.modules.includes("assistant")).map((w) => ({ id: w.department_id, name: w.name }));
  if (hasCompany(me, "report.executive.read")) scopes.unshift({ id: null, name: "Whole company" });
  return scopes;
}

export default function Today() {
  const { me } = useMe();
  const { items, loading } = useWork();
  const leave = useLoad<LeaveSummary>("/api/hr/me/leave");
  const conversations = useLoad<Conversation[]>("/api/conversations");
  const blocked = useBlockedProjects();
  const navigate = useNavigate();
  const scopes = useAssistantScopes();
  const [ask, setAsk] = useState("");
  const [scope, setScope] = useState<string>(scopes[0]?.id ?? "");

  const decisions = items.filter((i) => i.needsMe);
  const myOpen = items.filter((i) => i.mine && (i.status === "submitted" || i.status === "proposed"));
  const first = me.display_name.split(" ")[0];

  const submitAsk = (e: FormEvent) => {
    e.preventDefault();
    if (ask.trim()) navigate("/assistant", { state: { ask: ask.trim(), scope: scope || null } });
  };

  const lead = decisions[0];
  const leadProject = !lead ? blocked[0] : undefined;
  const priorities: WorkItem[] = [...decisions, ...myOpen].slice(0, 5);

  return (
    <div className="today">
      <div className="today-main">
        <p className="eyebrow serif">{greeting()}, {first}.</p>
        <h1 className="display">A little clarity for your day.</h1>
        <svg className="swash" viewBox="0 0 200 12" aria-hidden="true"><path d="M2 9c40-7 120-9 196-4" /></svg>
        <p className="lede">
          {loading ? "Gathering your work…" : (
            <>{decisions.length} decision{decisions.length === 1 ? "" : "s"} waiting · {myOpen.length} open request{myOpen.length === 1 ? "" : "s"}
              {blocked.length > 0 && <> · {blocked.length} blocked project{blocked.length === 1 ? "" : "s"}</>}</>
          )}
        </p>

        {(lead || leadProject) && (
          <section className="start-here" aria-labelledby="start-here">
            <h2 id="start-here" className="serif section-title">Start here</h2>
            <blockquote className="focus">
              {lead ? (
                <>
                  <p className="focus-title serif">{leadSentence(lead)}</p>
                  <p>{leadDetail(lead)} <Link to={`/approvals/${lead.key}`}>Open the review</Link>.</p>
                </>
              ) : leadProject && (
                <>
                  <p className="focus-title serif">{leadProject.code} {leadProject.name} is blocked.</p>
                  <p>{leadProject.blocked_tasks} blocked task{leadProject.blocked_tasks === 1 ? "" : "s"} of {leadProject.open_tasks} open in {leadProject.departmentName}.{" "}
                    <Link to={`/w/${leadProject.department_id}`}>Open the project</Link> or{" "}
                    <Link to="/assistant" state={{ ask: `What is holding up ${leadProject.code}?`, scope: leadProject.department_id }}>ask what is holding it up</Link>.</p>
                </>
              )}
            </blockquote>
          </section>
        )}

        <section aria-label="Priorities">
          <ul className="priority-list">
            {priorities.map((i) => (
              <li key={i.key}>
                <Link to={`/approvals/${i.key}`} className="priority">
                  <span className="avatar lg" aria-hidden="true">{initials(personOf(i))}</span>
                  <span className="spacer">
                    <span className="p-title">{i.needsMe ? reviewTitle(i) : i.title}</span>
                    <span className="p-meta">{metaOf(i)}</span>
                  </span>
                  <span className={`pill ${i.needsMe ? "warn" : i.status}`}>{i.needsMe ? "Needs you" : STATUS_LABEL[i.status] ?? i.status}</span>
                  <span className="go">{Icon.arrow}</span>
                </Link>
              </li>
            ))}
            {blocked.slice(lead ? 0 : 1, 3).map((p) => (
              <li key={p.id}>
                <Link to={`/w/${p.department_id}`} className="priority">
                  <span className="avatar lg mono-mark" aria-hidden="true">{p.code.slice(0, 3)}</span>
                  <span className="spacer">
                    <span className="p-title">{p.name}</span>
                    <span className="p-meta">{p.departmentName} · {p.blocked_tasks} blocked task{p.blocked_tasks === 1 ? "" : "s"}</span>
                  </span>
                  <span className="pill bad">Blocked</span>
                  <span className="go">{Icon.arrow}</span>
                </Link>
              </li>
            ))}
            {!loading && priorities.length === 0 && blocked.length === 0 && (
              <li className="empty">Nothing is waiting on you. New decisions and requests appear here.</li>
            )}
          </ul>
        </section>
      </div>

      <aside className="today-side" aria-label="Context">
        <section>
          <h2 className="serif section-title">Your time off</h2>
          {leave.data ? (
            <div className="side-stat">
              <span className="big serif">{Number(leave.data.days_remaining)}</span>
              <span className="sub">days left in {leave.data.year}{Number(leave.data.days_pending) > 0 && ` · ${Number(leave.data.days_pending)} pending`}</span>
            </div>
          ) : <p className="sub">{leave.error ? "Not available." : "Loading…"}</p>}
          <Link to="/requests" className="quiet-link">Request leave or a purchase {Icon.arrow}</Link>
        </section>
        <section>
          <h2 className="serif section-title">Recent conversations</h2>
          <ol className="timeline">
            {(conversations.data ?? []).slice(0, 4).map((c) => (
              <li key={c.id}>
                <Link to="/assistant" state={{ open: c.id, scope: c.department_id }}>{c.title}</Link>
                <span className="sub">{c.department_id ? me.workspaces.find((w) => w.department_id === c.department_id)?.name ?? "Department" : "Company"} · {when(c.last_message_at)}</span>
              </li>
            ))}
            {conversations.data?.length === 0 && <li className="sub">No conversations yet.</li>}
          </ol>
        </section>
      </aside>

      {scopes.length > 0 && (
        <div className="ask-dock">
        <form className="ask-bar" onSubmit={submitAsk}>
          <span className="spark">{Icon.assistant}</span>
          <input value={ask} onChange={(e) => setAsk(e.target.value)} aria-label="Ask Abteilo" maxLength={4000}
                 placeholder="Ask Abteilo, or describe what you need…" />
          <label className="scope-select">
            <span className="sr-only">Scope</span>
            {Icon.layers}
            <select value={scope} onChange={(e) => setScope(e.target.value)}>
              {scopes.map((s) => <option key={s.id ?? "company"} value={s.id ?? ""}>{s.name}</option>)}
            </select>
          </label>
          <button className="send" aria-label="Ask" disabled={!ask.trim()}>{Icon.arrow}</button>
        </form>
        </div>
      )}
    </div>
  );
}

function useBlockedProjects(): Blocked[] {
  const { me } = useMe();
  const [rows, setRows] = useState<Blocked[]>([]);
  useEffect(() => {
    let alive = true;
    const engineering = me.workspaces.filter((w) => w.modules.includes("projects") && w.permissions.includes("engineering.project.read"));
    Promise.allSettled(engineering.map((w) => api.get<Project[]>(`/api/engineering/${w.department_id}/projects`)
      .then((ps) => ps.map((p) => ({ ...p, departmentName: w.name })))))
      .then((rs) => {
        if (!alive) return;
        const all = rs.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
        setRows(all.filter((p) => p.status === "blocked" || (p.blocked_tasks > 0 && p.status !== "done" && p.status !== "archived"))
          .sort((a, b) => b.blocked_tasks - a.blocked_tasks));
      });
    return () => { alive = false; };
  }, [me]);
  return rows;
}

const personOf = (i: WorkItem) =>
  i.purchase?.requester_name ?? i.leave?.employee_name ?? i.access?.target_name ?? i.title;

const reviewTitle = (i: WorkItem) =>
  i.kind === "purchase" ? `Review: ${i.title}` : i.kind === "leave" ? `Decide leave for ${i.leave?.employee_name ?? "an employee"}` : `Approve access: ${i.title}`;

function metaOf(i: WorkItem): string {
  const parts = [i.queueName ?? i.purchase?.department_name, i.detail.split(" · ").pop()];
  if (i.purchase) parts.push(euro(i.purchase.amount_cents));
  return [...new Set(parts.filter(Boolean))].join(" · ");
}

function leadSentence(i: WorkItem): string {
  if (i.purchase) return `${i.purchase.requester_name}’s request for ${i.title} is waiting on your decision.`;
  if (i.leave) return `${i.leave.employee_name}’s leave request is waiting on your decision.`;
  return `An access change for ${i.access?.target_name} is waiting on your approval.`;
}

function leadDetail(i: WorkItem): string {
  if (i.purchase) return `${euro(i.purchase.amount_cents)} for ${i.purchase.department_name} in ${i.purchase.period}. The request and its budget impact are ready.`;
  if (i.leave) return `${Number(i.leave.days)} day${Number(i.leave.days) === 1 ? "" : "s"} requested.`;
  return i.access?.justification ?? "";
}
