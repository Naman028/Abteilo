// Workflows: the fixed processes as they run today, and the configurable purchase-review workflow
// (draft, test, publish, version history, run history). Owners edit; everyone can read the published version.
import { FormEvent, useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, api, day, euro, when } from "../api";
import { Icon } from "../components/icons";
import { Drawer, EmptyState, PlannedBanner, StatusBadge, TabPanel, Tabs } from "../components/ui";
import { hasCompany, useAction, useLoad, useMe } from "../hooks";
import type { Approver, PurchaseWorkflow, WorkflowRun, WorkflowStage } from "../types";
import { CURRENT, Flow, Node, TEMPLATES } from "./Planned";

const APPROVERS: [Approver, string, string][] = [
  ["finance", "Finance approver", "Anyone with purchase approval in a finance department"],
  ["department_lead", "Department lead", "A lead of the department the purchase is for"],
  ["owner", "Company owner", "The company owner"],
];
const approverLabel = (a: Approver) => APPROVERS.find(([k]) => k === a)?.[1] ?? a;
const DEFAULT: WorkflowStage[] = [{ name: "Finance review", approver: "finance", min_amount_cents: null }];
const applies = (s: WorkflowStage, cents: number) => s.min_amount_cents == null || cents >= s.min_amount_cents;
/** A positive euro amount as cents, or null for blank, zero, negative or non-numeric input. */
const parseEuro = (text: string): number | null => {
  const t = text.trim().replace(",", ".");
  const v = Number(t);
  if (t === "" || !Number.isFinite(v)) return null;
  const cents = Math.round(v * 100);
  return cents >= 1 ? cents : null;
};
const stageIcon = (a: Approver) => (a === "finance" ? Icon.report : a === "owner" ? Icon.shield : Icon.people);

export default function WorkflowsPage() {
  const { me } = useMe();
  const canManage = hasCompany(me, "company.settings.manage");
  const isOwner = hasCompany(me, "role.elevated.approve");
  const [tab, setTab] = useState("purchase");
  const tabs: [string, string][] = [["purchase", "Purchase workflow"], ["today", "How it works today"],
    ...(canManage ? [["runs", "Run history"] as [string, string]] : []),
    ...(isOwner ? [["exceptions", "Signing exceptions"] as [string, string]] : []), ["templates", "More templates"]];
  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Purchase sign-off</h1><p className="sub">Who signs which purchase, configured for your company and versioned. The server enforces it on every request.</p></div>
        <Link className="btn" to="/workflows">Workflow editor</Link>
      </header>
      <Tabs id="wf" tabs={tabs} active={tab} onChange={setTab} />
      <TabPanel id="wf" active={tab}>
        {tab === "purchase" && <PurchaseWorkflowTab canManage={canManage} />}
        {tab === "today" && <HowItWorks />}
        {tab === "runs" && <RunHistory />}
        {tab === "exceptions" && <SigningExceptions />}
        {tab === "templates" && <MoreTemplates />}
      </TabPanel>
    </div>
  );
}

function stageDesc(s: WorkflowStage) {
  return `${approverLabel(s.approver)} · ${s.min_amount_cents == null ? "every request" : `from ${euro(s.min_amount_cents)}`}`;
}

function PurchaseWorkflowTab({ canManage }: { canManage: boolean }) {
  // undefined = loading; null = no workflow configured yet (the API returns null).
  const [data, setData] = useState<PurchaseWorkflow | null | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [stages, setStages] = useState<WorkflowStage[] | null>(null);
  const [notes, setNotes] = useState("");
  const [selected, setSelected] = useState(0);
  const [testEuro, setTestEuro] = useState("2500");
  const [dirty, setDirty] = useState(false);
  const [badThreshold, setBadThreshold] = useState(false);
  const { busy, error, run, setError } = useAction();
  const [saved, setSaved] = useState<string | null>(null);

  const load = useCallback(() => api.get<PurchaseWorkflow | null>("/api/workflows/purchase-review").then((d) => {
    setData(d);
    return d;
  }, (e: ApiError) => { setLoadError(e.message); return undefined; }), []);
  useEffect(() => {
    load().then((d) => {
      if (d === undefined) return;
      const base = d?.draft ?? d?.published;
      setStages((base ? base.definition.stages : DEFAULT).map((s) => ({ ...s })));
      setNotes(d?.draft?.notes ?? "");
    });
  }, [load]);

  if (loadError) return <div className="error">{loadError}</div>;
  if (!stages || data === undefined) return <p className="sub">Loading…</p>;
  const published = data?.published ?? null;
  const draft = data?.draft ?? null;
  const select = (i: number) => { setSelected(i); setBadThreshold(false); };
  const edit = (i: number, patch: Partial<WorkflowStage>) => {
    setStages(stages.map((s, j) => (j === i ? { ...s, ...patch } : s))); setDirty(true); setSaved(null);
  };
  const move = (i: number, d: number) => {
    const j = i + d; if (j < 0 || j >= stages.length) return;
    const next = [...stages]; [next[i], next[j]] = [next[j], next[i]]; setStages(next); select(j); setDirty(true);
  };
  const remove = (i: number) => { setStages(stages.filter((_, j) => j !== i)); select(Math.max(0, i - 1)); setDirty(true); };
  const add = () => {
    setStages([...stages, { name: "Lead sign-off", approver: "department_lead", min_amount_cents: 200000 }]);
    select(stages.length); setDirty(true);
  };
  const reload = (msg: string) => { setDirty(false); setSaved(msg); load(); };
  const save = async () => {
    const r = await run(() => api.put("/api/workflows/purchase-review/draft", { definition: { stages }, notes }));
    if (r) reload("Draft saved.");
  };
  const publish = async () => {
    if (await run(() => api.post("/api/workflows/purchase-review/publish"))) reload("Published. New purchase requests follow this version.");
  };
  const unpublish = async () => {
    if (await run(() => api.post("/api/workflows/purchase-review/unpublish")))
      reload("Turned off. New requests go back to a single finance decision; requests under way keep their stages.");
  };
  const testCents = parseEuro(testEuro);
  const stage = stages[selected];
  const financeEverywhere = stages.some((s) => s.approver === "finance" && s.min_amount_cents == null);

  return (
    <div className="stack">
      <div className="wf-status row">
        {published ? <StatusBadge status="active" label={`Published · version ${published.version}`} />
          : <StatusBadge status="planned" label="Not published · single finance decision" />}
        {draft && <StatusBadge status="pending" label={`Draft · version ${draft.version}`} />}
        {published && <span className="sub small-print">Published {day(published.published_at)} by {published.published_by_name}</span>}
        <span className="spacer" />
        {canManage && published && <button className="small" disabled={busy} onClick={unpublish}>Turn off</button>}
      </div>
      {!canManage && <p className="note-line">{Icon.lock} Only the company owner changes workflows. This is the version your requests follow.</p>}

      <div className="workflow-layout panel">
        <section className="flow-canvas" aria-label="Workflow stages">
          <div className="flow-process">
            <div className="flow-node start"><span className="node-icon">{Icon.bolt}</span><span><b>Request submitted</b><small>Any employee, for their department</small></span></div>
            {stages.map((s, i) => (
              <button key={i} type="button" className={`flow-node${i === selected ? " selected" : ""}${testCents != null && !applies(s, testCents) ? " skipped" : ""}`}
                      onClick={() => select(i)} aria-pressed={i === selected}
                      aria-label={`Stage ${i + 1}: ${s.name}, ${stageDesc(s)}${testCents != null && !applies(s, testCents) ? ", skipped for the test amount" : ""}`}>
                <span className="node-icon">{stageIcon(s.approver)}</span>
                <span><b>{i + 1}. {s.name}</b><small>{stageDesc(s)}</small></span>
              </button>
            ))}
            <div className="flow-node end"><span className="node-icon">{Icon.check}</span><span><b>Decision recorded</b><small>Budget checked at the final approval</small></span></div>
          </div>
          {canManage && <div className="canvas-actions"><button className="small with-icon" onClick={add} disabled={stages.length >= 10}>{Icon.plus}Add stage</button></div>}
        </section>

        <aside className="flow-inspector">
          {canManage && stage ? (
            <>
              <h3>Stage {selected + 1}</h3>
              <label>Stage name<input value={stage.name} maxLength={80} onChange={(e) => edit(selected, { name: e.target.value })} /></label>
              <label>Who signs
                <select value={stage.approver} onChange={(e) => edit(selected, { approver: e.target.value as Approver })}>
                  {APPROVERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
                <small className="sub">{APPROVERS.find(([k]) => k === stage.approver)?.[2]}</small>
              </label>
              <label>Applies to
                <select value={stage.min_amount_cents == null ? "all" : "from"}
                        onChange={(e) => { setBadThreshold(false); edit(selected, { min_amount_cents: e.target.value === "all" ? null : 200000 }); }}>
                  <option value="all">Every request</option><option value="from">Requests from an amount</option>
                </select>
              </label>
              {stage.min_amount_cents != null && (
                <ThresholdInput key={selected} cents={stage.min_amount_cents}
                                onChange={(c) => { setBadThreshold(c == null); if (c != null) edit(selected, { min_amount_cents: c }); }} />
              )}
              <div className="row">
                <button className="small" onClick={() => move(selected, -1)} disabled={selected === 0}>Move up</button>
                <button className="small" onClick={() => move(selected, 1)} disabled={selected === stages.length - 1}>Move down</button>
                <button className="small danger" onClick={() => remove(selected)} disabled={stages.length === 1}>Remove</button>
              </div>
            </>
          ) : stage ? (
            <>
              <h3>Stage {selected + 1}</h3>
              <dl className="stage-facts">
                <dt>Stage name</dt><dd>{stage.name}</dd>
                <dt>Who signs</dt><dd>{approverLabel(stage.approver)}<small className="sub">{APPROVERS.find(([k]) => k === stage.approver)?.[2]}</small></dd>
                <dt>Applies to</dt><dd>{stage.min_amount_cents == null ? "Every request" : `Requests from ${euro(stage.min_amount_cents)}`}</dd>
              </dl>
            </>
          ) : null}

          <div className="test-box">
            <h3>Test an amount</h3>
            <label><span className="sr-only">Amount in EUR</span>
              <input type="number" min={0.01} step="0.01" inputMode="decimal" value={testEuro} onChange={(e) => setTestEuro(e.target.value)}
                     aria-invalid={testCents == null} aria-describedby="wf-test-result" />
            </label>
            {testCents == null ? (
              <p id="wf-test-result" className="field-error" role="alert">Enter an amount above €0.</p>
            ) : (
              <div id="wf-test-result">
                <ol className="test-list">
                  {stages.filter((s) => applies(s, testCents)).map((s, i) => <li key={i}>{s.name} <span className="sub">· {approverLabel(s.approver)}</span></li>)}
                </ol>
                <p className="sub small-print">A {euro(testCents)} request passes these stages in order. One person signs at most one stage.</p>
              </div>
            )}
          </div>

          {canManage && (
            <>
              {!financeEverywhere && <div className="error">Keep a finance stage that applies to every request.</div>}
              <label>Version notes<textarea rows={2} value={notes} maxLength={2000} onChange={(e) => { setNotes(e.target.value); setDirty(true); }}
                                           placeholder="What changed and why" /></label>
              <div className="row">
                <button onClick={() => { setError(null); save(); }} disabled={busy || !financeEverywhere || !dirty || badThreshold}>Save draft</button>
                <button className="primary" onClick={publish} disabled={busy || dirty || !draft || badThreshold}
                        title={dirty ? "Save the draft first" : !draft ? "Nothing to publish" : undefined}>Publish{draft ? ` v${draft.version}` : ""}</button>
              </div>
              {dirty && <p className="sub small-print">Unsaved changes.</p>}
            </>
          )}
          {saved && <div className="notice ok" role="status">{saved}</div>}
          {error && <div className="error" role="alert">{error}</div>}
        </aside>
      </div>

      {(data?.history.length ?? 0) > 0 && (
        <section>
          <h2 className="group-title">Version history</h2>
          {/* A table on desktop; on phones each row is shown as a card (see .history-table in styles.css). */}
          <div className="table-wrap panel-table history-table">
            <table>
              <thead><tr><th>Version</th><th>Status</th><th>Stages</th><th>Notes</th><th>Published</th></tr></thead>
              <tbody>{data!.history.map((v) => (
                <tr key={v.id}>
                  <td className="mono" data-label="Version">v{v.version}</td>
                  <td data-label="Status"><StatusBadge status={v.status === "published" ? "active" : v.status === "draft" ? "pending" : "archived"} label={v.status} /></td>
                  <td data-label="Stages">
                    <span className="stage-count">{v.definition.stages.length} stage{v.definition.stages.length === 1 ? "" : "s"}</span>
                    {v.definition.stages.map((s) => s.name).join(" → ")}
                  </td>
                  <td className="sub" data-label="Notes">{v.notes || "–"}</td>
                  <td data-label="Published">{v.published_at ? `${day(v.published_at)} · ${v.published_by_name}` : "Not published"}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

/** The purchase process as it runs now, built from the published workflow (or the single finance decision). */
function purchaseProcess(published: PurchaseWorkflow["published"]): { who: string; nodes: Node[]; rules: string[] } {
  const stages = published?.definition.stages ?? DEFAULT;
  const nodes: Node[] = [
    { name: "Request submitted", desc: "Title, justification, amount, budget period", icon: Icon.bolt },
    ...stages.map((s, i) => ({ name: `${i + 1}. ${s.name}`, desc: stageDesc(s), icon: stageIcon(s.approver) })),
    { name: "Budget check", desc: "At the final approval: the budget must cover it", icon: Icon.report },
    { name: "decision", desc: "", icon: null, branch: [
      { name: "Approved", desc: stages.length > 1 ? "Every applicable stage signed" : "Recorded with optional note", icon: Icon.check },
      { name: "Rejected", desc: stages.length > 1 ? "Any stage can reject" : "Recorded with optional note", icon: Icon.close },
    ] },
  ];
  return {
    who: published ? `Purchase workflow v${published.version} · ${stages.length} stage${stages.length === 1 ? "" : "s"}`
                   : "No workflow published · a finance approver decides",
    nodes,
    rules: [
      "Nobody can approve their own request.",
      ...(stages.length > 1 ? ["One person signs at most one stage of a request.", "A request keeps the version it was submitted under."] : []),
      ...stages.filter((s) => s.min_amount_cents != null)
        .map((s) => `${s.name} (${approverLabel(s.approver)}) applies from ${euro(s.min_amount_cents!)}.`),
      "Approval fails if the department budget for the period would go negative.",
      "Approval records a decision; it does not order or pay anything.",
      "The requester can cancel while it is pending.",
    ],
  };
}

function HowItWorks() {
  // undefined = loading; null = no workflow configured yet.
  const [wf, setWf] = useState<PurchaseWorkflow | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api.get<PurchaseWorkflow | null>("/api/workflows/purchase-review").then(
      (d) => { if (alive) setWf(d); }, (e: ApiError) => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, []);
  const cards = wf === undefined ? CURRENT : [{ title: "Purchase request", ...purchaseProcess(wf?.published ?? null) }, ...CURRENT];
  return (
    <div className="stack">
      <p className="note-line">{Icon.shield} Leave and access changes follow fixed rules, enforced by the server. The purchase card below is the published purchase workflow, or a single finance decision when none is published.</p>
      {error && <div className="error">{error}</div>}
      {wf === undefined && !error && <p className="sub">Loading the purchase workflow…</p>}
      <div className="process-grid">
        {cards.map((p) => (
          <section key={p.title} className="panel process-card">
            <h2>{p.title}</h2><p className="sub">{p.who}</p>
            <div className="flow-canvas compact"><Flow nodes={p.nodes} /></div>
            <ul className="rules">{p.rules.map((r) => <li key={r}>{Icon.check}<span>{r}</span></li>)}</ul>
          </section>
        ))}
      </div>
    </div>
  );
}

/** Stage threshold in euros. Keeps the typed text locally and reports null while it is not a positive amount. */
function ThresholdInput({ cents, onChange }: { cents: number; onChange: (cents: number | null) => void }) {
  const [text, setText] = useState(String(cents / 100));
  const valid = parseEuro(text) != null;
  return (
    <label>From amount (EUR)
      <input type="number" min={0.01} step="0.01" inputMode="decimal" value={text} aria-invalid={!valid}
             aria-describedby={valid ? undefined : "wf-threshold-error"}
             onChange={(e) => { setText(e.target.value); onChange(parseEuro(e.target.value)); }} />
      {!valid && <small id="wf-threshold-error" className="field-error" role="alert">Enter an amount above €0.</small>}
    </label>
  );
}

const RUN_TONE: Record<string, string> = { running: "pending", approved: "approved", rejected: "rejected", cancelled: "cancelled" };

function RunHistory() {
  const runs = useLoad<WorkflowRun[]>("/api/workflows/runs");
  const [open, setOpen] = useState<WorkflowRun | null>(null);
  if (runs.error) return <div className="error">{runs.error}</div>;
  if (!runs.data) return <p className="sub">Loading…</p>;
  if (runs.data.length === 0) return <EmptyState title="No runs yet">Publish the purchase workflow; each new purchase request then starts a run.</EmptyState>;
  return (
    <>
      <div className="table-wrap panel-table">
        <table>
          <thead><tr><th>Request</th><th>Version</th><th>Stage</th><th>Status</th><th>Started</th><th><span className="sr-only">Inspect</span></th></tr></thead>
          <tbody>{runs.data.map((r) => (
            <tr key={r.id}>
              <td><button className="cell-link" onClick={() => setOpen(r)}>{r.title}</button>
                <span className="secondary">{r.department_name} · {r.requester_name} · {euro(r.amount_cents)}</span></td>
              <td className="mono">v{r.version}</td>
              <td>{r.status === "running" ? `${r.current_stage + 1}/${r.stages.length} · ${r.stages[r.current_stage].name}` : `${r.stages.length} stage${r.stages.length === 1 ? "" : "s"}`}</td>
              <td><StatusBadge status={RUN_TONE[r.status]} label={r.status === "running" ? "Waiting" : undefined} /></td>
              <td>{when(r.started_at)}</td>
              <td><button className="small" onClick={() => setOpen(r)}>Inspect</button></td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {open && (
        <Drawer title={open.title} sub={`Purchase review v${open.version} · ${euro(open.amount_cents)}`} onClose={() => setOpen(null)}>
          <ol className="run-steps">
            {open.stages.map((s, i) => {
              const ev = open.events.find((e) => e.stage === i && e.action !== "cancelled");
              return (
                <li key={i} className={ev?.action === "rejected" ? "stopped" : ev ? "done" : i === open.current_stage && open.status === "running" ? "current" : ""}>
                  <b>{s.name}</b> <span className="sub">· {approverLabel(s.approver)}</span>
                  <div className="sub small-print">{ev ? `${ev.action === "approved" ? "Signed" : "Rejected"} by ${ev.actor_name}, ${when(ev.occurred_at)}${ev.note ? ` · “${ev.note}”` : ""}`
                    : i === open.current_stage && open.status === "running" ? "Waiting" : open.status === "running" ? "Not reached yet" : "Not reached"}</div>
                </li>
              );
            })}
          </ol>
          {open.status === "cancelled" && <p className="sub">Cancelled by the requester.</p>}
          <Link to={`/approvals/purchase:${open.purchase_request_id}`}>Open the request {Icon.arrow}</Link>
        </Drawer>
      )}
    </>
  );
}

function MoreTemplates() {
  return (
    <>
      <PlannedBanner>Onboarding, access reviews and other processes become configurable after purchases.</PlannedBanner>
      <div className="flow-grid">
        {TEMPLATES.filter(([n]) => n !== "Purchase review").map(([name, desc, steps]) => (
          <section key={name} className="panel flow-template">
            <div className="row"><span className="node-icon">{Icon.flow}</span><span className="spacer" /><StatusBadge status="planned" label="Planned" /></div>
            <h2>{name}</h2><p className="sub">{desc}</p>
            <span className="sub small-print">{steps} · sample template</span>
          </section>
        ))}
      </div>
    </>
  );
}

interface SigningException {
  id: string; user_id: string; user_name: string; max_amount_cents: number; reason: string; granted_by_name: string;
  granted_at: string; expires_at: string; revoked_at: string | null; active: boolean; signatures: number;
}

/** Owner only. Lets one trusted member sign more than one stage, up to an amount, for at most 90 days. The server
 * enforces every limit; nobody ever signs their own request. */
function SigningExceptions() {
  const list = useLoad<SigningException[]>("/api/admin/signing-exceptions");
  const members = useLoad<{ user_id: string; display_name: string; status: string }[]>("/api/admin/members");
  const { busy, error, run } = useAction();
  const [user, setUser] = useState("");
  const [amount, setAmount] = useState("");
  const [days, setDays] = useState("30");
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const active = (members.data ?? []).filter((m) => m.status === "active");
  const cents = parseEuro(amount);
  const name = active.find((m) => m.user_id === user)?.display_name ?? "this person";

  // Two steps: the form, then an explicit statement of trust. The server enforces every limit either way.
  const grant = async (e: FormEvent) => {
    e.preventDefault();
    if (cents == null) return;
    if (!confirming) { setConfirming(true); return; }
    if (await run(() => api.post("/api/admin/signing-exceptions", { user_id: user, max_amount_cents: cents, days: Number(days), reason }))) {
      setUser(""); setAmount(""); setReason(""); setConfirming(false);
      list.reload();
    }
  };
  const revoke = async (id: string) => {
    if (await run(() => api.post(`/api/admin/signing-exceptions/${id}/revoke`))) list.reload();
  };

  return (
    <div className="stack">
      <div className="card">
        <h2>Grant a signing exception</h2>
        <p className="sub">For small teams: one trusted person may sign more than one stage of the same request.
          Signing one's own request stays impossible.</p>
        <form className="form" onSubmit={grant}>
          <div className="form inline">
            <label>Member
              <select value={user} onChange={(e) => setUser(e.target.value)} required>
                <option value="">Choose…</option>
                {active.map((m) => <option key={m.user_id} value={m.user_id}>{m.display_name}</option>)}
              </select>
            </label>
            <label>Up to (EUR)<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" required /></label>
            <label>Days (1–90)<input type="number" min={1} max={90} value={days} onChange={(e) => setDays(e.target.value)} required /></label>
          </div>
          <label>Reason<textarea value={reason} onChange={(e) => setReason(e.target.value)} required minLength={10} maxLength={2000} /></label>
          {confirming && cents != null ? (
            <div className="card" role="alert">
              <p><strong>I trust {name} to sign more than one stage of a purchase review, up to {euro(cents)}, for {days} days.</strong></p>
              <p className="sub">Every such signature is recorded and listed below for review. You can revoke the exception at any time.</p>
              <div className="row">
                <button className="primary" disabled={busy}>Yes, grant the exception</button>
                <button type="button" onClick={() => setConfirming(false)}>Go back</button>
              </div>
            </div>
          ) : <button className="primary" disabled={busy || cents == null}>Grant exception</button>}
          {error && <div className="error">{error}</div>}
        </form>
      </div>
      <div className="card">
        <h2>Exceptions</h2>
        {list.data?.length === 0 && <EmptyState title="No signing exceptions">Every stage is signed by a different person.</EmptyState>}
        <div className="table-wrap">
          <table>
            <thead><tr><th>Member</th><th className="num">Up to</th><th>Valid until</th><th className="num">Signatures</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {(list.data ?? []).map((x) => (
                <tr key={x.id}>
                  <td><strong>{x.user_name}</strong><div className="sub">{x.reason} · granted by {x.granted_by_name}</div></td>
                  <td className="num">{euro(x.max_amount_cents)}</td>
                  <td>{day(x.expires_at)}</td>
                  <td className="num">{x.signatures}</td>
                  <td><StatusBadge status={x.active ? "active" : "archived"} label={x.revoked_at ? "Revoked" : x.active ? "Active" : "Expired"} /></td>
                  <td>{x.active && <button className="small" disabled={busy} onClick={() => revoke(x.id)}>Revoke</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
