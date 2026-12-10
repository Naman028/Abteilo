import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, day, euro, when } from "../api";
import { Icon } from "../components/icons";
import { StatusBadge, initials } from "../components/ui";
import { useAction, useLoad, useMe } from "../hooks";
import type { BudgetLine, WorkflowRun } from "../types";
import { type WorkItem, useWork } from "../work";

type View = "needs" | "done" | "mine" | "all";
const VIEWS: [View, string][] = [["needs", "Pending"], ["done", "Completed"], ["mine", "Mine"], ["all", "All"]];
const DECIDED = new Set(["approved", "rejected", "cancelled", "revoked"]);
const APPROVER: Record<string, string> = { finance: "Finance approver", department_lead: "Department lead", owner: "Company owner" };

const STATUS_LABEL: Record<string, string> = {
  submitted: "Awaiting review", proposed: "Awaiting approval", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled", revoked: "Revoked",
};

export default function WorkPage() {
  const { itemKey } = useParams();
  const { items, loading, error } = useWork();
  const navigate = useNavigate();
  const [view, setView] = useState<View>("needs");
  const visible = items.filter((i) => (view === "needs" ? i.needsMe : view === "done" ? !i.mine && (DECIDED.has(i.status) || !!i.signedByMe)
    : view === "mine" ? i.mine : true));
  const selected = items.find((i) => i.key === itemKey) ?? null;

  // Open the first item of the list when nothing is selected, on wide screens only (phones show the list first).
  useEffect(() => {
    if (!itemKey && visible[0] && window.innerWidth > 1100) navigate(`/approvals/${visible[0].key}`, { replace: true });
  }, [itemKey, visible, navigate]);

  return (
    <div className={`work${selected ? " has-detail" : ""}`}>
      <nav className="work-list" aria-label="Work items">
        <h1 className="list-title">Approvals</h1>
        <p className="sub small-print">Each decision shows its scope, evidence and impact.</p>
        <div className="seg" role="tablist" aria-label="Filter">
          {VIEWS.map(([key, label]) => (
            <button key={key} role="tab" aria-selected={view === key} className={view === key ? "active" : ""} onClick={() => setView(key)}>
              {label}
            </button>
          ))}
        </div>
        {error && <div className="error">{error}</div>}
        <ul>
          {visible.map((i) => (
            <li key={i.key}>
              <Link to={`/approvals/${i.key}`} className={`work-row${i.key === itemKey ? " active" : ""}`} aria-current={i.key === itemKey ? "page" : undefined}>
                <span className="spacer">
                  <span className="w-title">{i.needsMe && <span className="unread" aria-hidden="true" />}{i.title}</span>
                  <span className="w-meta">{kindLabel(i)} · {i.purchase ? euro(i.purchase.amount_cents) : i.detail.split(" · ")[0]}
                    {!i.needsMe && <> · <StatusBadge status={i.status} /></>}</span>
                </span>
                <span className="w-date">{day(i.createdAt).replace(/ \d{4}$/, "")}</span>
              </Link>
            </li>
          ))}
          {!loading && visible.length === 0 && (
            <li className="empty">{view === "needs" ? "No decisions are waiting on you." : "Nothing here yet."}</li>
          )}
          {loading && <li className="empty">Loading…</li>}
        </ul>
        <Link to="/requests" className="quiet-link">New request {Icon.arrow}</Link>
      </nav>

      <section className="work-detail" aria-live="polite">
        {selected ? <Detail key={selected.key} item={selected} />
          : <div className="empty-state">
              <p className="display small">{loading ? "Loading your work…" : "Choose an item to review."}</p>
              <p className="sub">Decisions you may record and your own requests appear in the list.</p>
            </div>}
      </section>
    </div>
  );
}

const kindLabel = (i: WorkItem) => (i.kind === "purchase" ? "Purchase" : i.kind === "leave" ? "Leave" : "Access");

function Detail({ item }: { item: WorkItem }) {
  if (item.kind === "purchase") return <PurchaseReview item={item} />;
  if (item.kind === "leave") return <LeaveReview item={item} />;
  return <AccessReview item={item} />;
}

/** Requested → review → decision. Ordering and delivery are not tracked by Abteilo, so they are not shown. */
function Steps({ steps }: { steps: { label: string; sub: string; state: "done" | "current" | "todo" | "stopped" }[] }) {
  return (
    <ol className="steps">
      {steps.map((s) => (
        <li key={s.label} className={s.state}>
          <span className="node" aria-hidden="true">{s.state === "done" && Icon.check}</span>
          <span className="s-label">{s.label}</span>
          <span className="s-sub">{s.sub}</span>
          <span className="sr-only">({s.state === "current" ? "current step" : s.state})</span>
        </li>
      ))}
    </ol>
  );
}

function decisionStep(status: string, decidedAt: string | null | undefined, pending: string) {
  if (status === "approved") return { label: "Approved", sub: day(decidedAt), state: "done" as const };
  if (status === "rejected") return { label: "Rejected", sub: day(decidedAt), state: "stopped" as const };
  if (status === "cancelled") return { label: "Cancelled", sub: "By the requester", state: "stopped" as const };
  if (status === "revoked") return { label: "Revoked", sub: "Approved, then revoked by finance", state: "stopped" as const };
  return { label: "Decision", sub: pending, state: "todo" as const };
}

function DecisionBar({ item, label, onDecide, busy, allowNote }: {
  item: WorkItem; label: string; busy: boolean; allowNote?: boolean;
  onDecide: (decision: "approve" | "reject", note: string) => void;
}) {
  const [note, setNote] = useState("");
  if (!item.needsMe) return null;
  return (
    <div className="decision-bar">
      <span className="info">{Icon.info}</span>
      <span className="spacer sub">Approval records the decision. {item.kind === "purchase" ? "Ordering and delivery follow separately." : "The server re-checks your authority."}</span>
      {allowNote && (
        <input className="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000}
               placeholder="Decision note (optional)" aria-label="Decision note" />
      )}
      <button type="button" disabled={busy} onClick={() => onDecide("reject", note)}>Reject</button>
      <button type="button" className="primary" disabled={busy} onClick={() => onDecide("approve", note)}>{label}</button>
    </div>
  );
}

function useDecide(item: WorkItem, path: string) {
  const { reload } = useWork();
  const navigate = useNavigate();
  const { busy, error, run } = useAction();
  const [done, setDone] = useState<string | null>(null);
  const decide = async (decision: "approve" | "reject", note: string) => {
    const body = item.kind === "purchase" && note.trim() ? { decision, note: note.trim() } : { decision };
    if (await run(() => api.post(path, body)) !== undefined) {
      setDone(decision === "approve" ? "Approved. The decision is recorded." : "Rejected. The decision is recorded.");
      reload();
      setTimeout(() => navigate("/approvals"), 1200);
    }
  };
  return { busy, error, decide, done };
}

function PurchaseReview({ item }: { item: WorkItem }) {
  const { me } = useMe();
  const pr = item.purchase!;
  const queue = item.queueId;
  const budgets = useLoad<BudgetLine[]>(queue ? `/api/finance/${queue}/budgets?period=${pr.period}` : null);
  const line = budgets.data?.find((b) => b.department_id === pr.department_id);
  const inWorkflow = pr.stage_count != null;
  const run = useLoad<WorkflowRun | null>(inWorkflow ? `/api/purchase-requests/${pr.id}/workflow` : null).data;
  // A workflow request is decided stage by stage; otherwise finance records the single decision.
  const { busy, error, decide, done } = useDecide(item, inWorkflow ? `/api/purchase-requests/${pr.id}/stage-decision`
    : `/api/finance/${queue}/purchase-requests/${pr.id}/decision`);
  const status = pr.status;

  return (
    <article className="review">
      <nav className="breadcrumb" aria-label="Breadcrumb"><ol><li><Link to="/approvals">Approvals</Link></li><li>{pr.department_name}</li><li aria-current="page">Purchase review</li></ol></nav>
      <span className="tag">Purchase request · {pr.period}</span>
      <h1 className="display">{pr.title}</h1>
      <p className="amount serif">{euro(pr.amount_cents)}</p>
      <p className="lede">{pr.justification}</p>
      <div className="requester">
        <span className="avatar lg">{initials(pr.requester_name)}</span>
        <span>Request from <strong>{pr.requester_name}</strong><span className="sub block">{pr.department_name} · {when(pr.created_at)}</span></span>
      </div>

      <Steps steps={run ? [
        { label: "Requested", sub: day(pr.created_at), state: "done" },
        ...run.stages.map((stage, i) => {
          const event = run.events.find((e) => e.stage === i && e.action !== "cancelled");
          const state: "done" | "current" | "todo" | "stopped" = event?.action === "rejected" ? "stopped"
            : event ? "done" : i === run.current_stage && run.status === "running" ? "current" : "todo";
          return { label: stage.name, state,
                   sub: event ? `${event.action === "approved" ? "Signed" : "Rejected"} by ${event.actor_name}`
                     : state === "current" ? (item.needsMe ? "Your decision" : `Waiting · ${APPROVER[stage.approver]}`) : APPROVER[stage.approver] };
        }),
        decisionStep(status, pr.decided_at, "After the last stage"),
      ] : [
        { label: "Requested", sub: day(pr.created_at), state: "done" },
        { label: "Finance review", sub: item.needsMe ? "Your approval" : status === "submitted" ? "Waiting" : "Reviewed",
          state: status === "submitted" ? "current" : "done" },
        decisionStep(status, pr.decided_at, "After review"),
      ]} />
      {run && <p className="sub small-print">Purchase review workflow, version {run.version}. Stages were fixed when the request was submitted.</p>}

      <div className="review-grid">
        {queue ? (
          <section className="budget" aria-labelledby="budget-h">
            <h2 id="budget-h" className="serif section-title">Budget ({pr.department_name}, {pr.period})</h2>
            {line ? (
              <dl>
                <div><dt>Allocation</dt><dd>{euro(line.budget_cents)}</dd></div>
                <div><dt>Already approved</dt><dd>− {euro(line.approved_cents)}</dd></div>
                <div><dt>Other pending</dt><dd>{euro(Math.max(0, line.pending_cents - (status === "submitted" ? pr.amount_cents : 0)))}</dd></div>
                {status === "submitted" && <div><dt>This purchase</dt><dd>− {euro(pr.amount_cents)}</dd></div>}
                <div className="total"><dt>Remaining after approval</dt>
                  <dd className={line.remaining_cents - (status === "submitted" ? pr.amount_cents : 0) < 0 ? "neg" : ""}>
                    {euro(line.remaining_cents - (status === "submitted" ? pr.amount_cents : 0))}</dd></div>
              </dl>
            ) : <p className="sub">{budgets.data ? `No budget is set for ${pr.department_name} in ${pr.period}; approval will be refused until one exists.` : budgets.error ?? "Loading budget…"}</p>}
          </section>
        ) : (
          <section className="budget"><h2 className="serif section-title">Status</h2>
            <p><span className={`pill ${status}`}>{STATUS_LABEL[status] ?? status}</span></p>
            {pr.decision_note && <p className="sub">Note from the approver: {pr.decision_note}</p>}
          </section>
        )}
        <aside className="why" aria-labelledby="why-h">
          <h2 id="why-h" className="serif section-title">{item.needsMe ? "Why this needs you" : "Where it stands"}</h2>
          {item.needsMe ? (
            <>
              <p>{inWorkflow
                ? <>This request is at <strong>{pr.stage_name}</strong> (stage {(pr.stage_index ?? 0) + 1} of {pr.stage_count}), which you may sign as {APPROVER[pr.stage_approver ?? "finance"].toLowerCase()}.</>
                : <>You hold purchase approval in <strong>{item.queueName}</strong>.</>} This purchase draws on the {pr.department_name} budget for {pr.period}.</p>
              <div className="requester small"><span className="avatar">{initials(me.display_name)}</span>
                <span><strong>You are the approver</strong><span className="sub block">{me.display_name}</span></span></div>
            </>
          ) : <p className="sub">{status !== "submitted" ? "The decision is recorded."
              : inWorkflow ? `Waiting at ${pr.stage_name} (${APPROVER[pr.stage_approver ?? "finance"].toLowerCase()}). You can cancel it under My requests.`
              : "Waiting for a Finance approver. You can cancel it under My requests."}</p>}
        </aside>
      </div>
      {done && <div className="notice ok" role="status">{done}</div>}
      {error && <div className="error" role="alert">{error}</div>}
      <DecisionBar item={item} label={`Approve ${euro(pr.amount_cents)}`} busy={busy || !!done} onDecide={decide} allowNote />
    </article>
  );
}

function LeaveReview({ item }: { item: WorkItem }) {
  const r = item.leave!;
  const { busy, error, decide, done } = useDecide(item, `/api/hr/${item.queueId}/leave-requests/${r.id}/decision`);
  return (
    <article className="review">
      <nav className="breadcrumb" aria-label="Breadcrumb"><ol><li><Link to="/approvals">Approvals</Link></li><li aria-current="page">Leave request</li></ol></nav>
      <span className="tag">Leave request</span>
      <h1 className="display">{item.mine && !item.needsMe ? "Your time off." : `Time off for ${r.employee_name}.`}</h1>
      <p className="amount serif">{Number(r.days)} day{Number(r.days) === 1 ? "" : "s"}</p>
      <p className="lede">{day(r.start_date)} – {day(r.end_date)}</p>
      <Steps steps={[
        { label: "Requested", sub: day(r.created_at), state: "done" },
        { label: "HR review", sub: item.needsMe ? "Your decision" : r.status === "submitted" ? "Waiting" : "Reviewed", state: r.status === "submitted" ? "current" : "done" },
        decisionStep(r.status, null, "After review"),
      ]} />
      {item.needsMe && <p className="sub">You hold leave approval in <strong>{item.queueName}</strong>.</p>}
      {done && <div className="notice ok" role="status">{done}</div>}
      {error && <div className="error" role="alert">{error}</div>}
      <DecisionBar item={item} label="Approve leave" busy={busy || !!done} onDecide={decide} />
    </article>
  );
}

function AccessReview({ item }: { item: WorkItem }) {
  const r = item.access!;
  const { busy, error, decide, done } = useDecide(item, `/api/it/access-requests/${r.id}/decision`);
  return (
    <article className="review">
      <nav className="breadcrumb" aria-label="Breadcrumb"><ol><li><Link to="/approvals">Approvals</Link></li><li aria-current="page">Access change</li></ol></nav>
      <span className="tag">Role change · {r.department_name ?? "Company"}</span>
      <h1 className="display">{r.target_name} → <span className="mono-inline">{r.role_code}</span></h1>
      <p className="lede">{r.justification}</p>
      <div className="requester">
        <span className="avatar lg">{initials(r.proposer_name)}</span>
        <span>Proposed by <strong>{r.proposer_name}</strong><span className="sub block">{when(r.created_at)}</span></span>
      </div>
      {r.elevated && <div className="notice warn">This role is elevated. Only the company owner can approve it.</div>}
      <Steps steps={[
        { label: "Proposed", sub: day(r.created_at), state: "done" },
        { label: "Security approval", sub: item.needsMe ? "Your approval" : "Waiting", state: r.status === "proposed" ? "current" : "done" },
        decisionStep(r.status, null, "After approval"),
      ]} />
      {!item.needsMe && <p className="sub">IT proposes, a security administrator approves. Nobody approves their own proposal or their own access.</p>}
      {done && <div className="notice ok" role="status">{done}</div>}
      {error && <div className="error" role="alert">{error}</div>}
      <DecisionBar item={item} label="Approve access" busy={busy || !!done} onDecide={decide} />
    </article>
  );
}
