// Planned features. Each page says what the feature will do and shows a preview on SAMPLE data that lives
// only in this browser tab: nothing is saved, sent or read from the server. "How it works today" on the
// Workflows page is the exception: it documents the rules the server enforces now.
import { FormEvent, ReactNode, useState } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../components/icons";
import { PlannedBanner, StatusBadge, Tabs, initials } from "../components/ui";

function Head({ title, sub, children }: { title: string; sub: string; children?: ReactNode }) {
  return (
    <header className="page-head">
      <div><h1>{title} <span className="status purple head-tag"><span className="dot" aria-hidden="true" />Planned</span></h1><p className="sub">{sub}</p></div>
      {children}
    </header>
  );
}

export type Node = { name: string; desc: string; icon: ReactNode; branch?: Node[] };

export function Flow({ nodes, selected, onSelect }: { nodes: Node[]; selected?: string; onSelect?: (n: string) => void }) {
  const body = (n: Node) => <><span className="node-icon">{n.icon}</span><span><b>{n.name}</b><small>{n.desc}</small></span></>;
  // A node is a button only when selecting it does something; otherwise it is plain text, not a disabled control.
  const one = (n: Node) => onSelect ? (
    <button key={n.name} type="button" className={`flow-node${selected === n.name ? " selected" : ""}`}
            onClick={() => onSelect(n.name)} aria-pressed={selected === n.name}>{body(n)}</button>
  ) : <div key={n.name} className="flow-node">{body(n)}</div>;
  return (
    <div className="flow-process">
      {nodes.map((n) => (n.branch ? <div key={n.name} className="flow-branch">{n.branch.map(one)}</div> : one(n)))}
    </div>
  );
}

// Fixed processes the API enforces today (backend modules hr, it). The purchase card on the Workflows page is
// built from the published purchase workflow instead, so it cannot drift from the configuration.
export const CURRENT: { title: string; who: string; nodes: Node[]; rules: string[] }[] = [
  {
    title: "Leave request", who: "Any employee requests · HR decides",
    nodes: [
      { name: "Leave requested", desc: "Working days counted, no overlaps", icon: Icon.bolt },
      { name: "HR decision", desc: "Specialist with hr.leave.approve", icon: Icon.people },
      { name: "Balance check", desc: "Approval must fit the yearly balance", icon: Icon.today },
      { name: "decision", desc: "", icon: null, branch: [
        { name: "Approved", desc: "Days leave the balance", icon: Icon.check },
        { name: "Rejected", desc: "Balance unchanged", icon: Icon.close },
      ] },
    ],
    rules: ["Nobody decides their own leave.", "Overlapping requests and ranges without working days are refused.",
            "Approval fails if it would exceed the employee's leave balance.", "Pending requests can be cancelled by the employee."],
  },
  {
    title: "Access change", who: "IT proposes · a security administrator approves",
    nodes: [
      { name: "Role proposed", desc: "IT admin with it.access.propose", icon: Icon.bolt },
      { name: "Security approval", desc: "Security admin with it.access.approve", icon: Icon.shield },
      { name: "decision", desc: "", icon: null, branch: [
        { name: "Role granted", desc: "Assignment created, audited", icon: Icon.check },
        { name: "Rejected", desc: "Nothing changes", icon: Icon.close },
      ] },
    ],
    rules: ["The approver is neither the proposer nor the person receiving the role.",
            "Elevated company roles need owner approval.", "Every grant and revocation is in the audit log."],
  },
];

export const TEMPLATES: [string, string, string, string][] = [
  ["Purchase review", "Request, budget check and finance decision, with a changes loop.", "3 steps", "Published"],
  ["Employee onboarding", "HR checklist, laptop from IT, access review by security.", "6 steps", "Draft"],
  ["Project follow-up", "Collect evidence on a blocked project and propose a task.", "4 steps", "Draft"],
  ["Access review", "Quarterly review of every elevated role.", "5 steps", "Published"],
  ["Document update", "Propose a revision, review the diff, publish a version.", "4 steps", "Draft"],
  ["Weekly briefing", "Compile scoped records into a reviewable briefing.", "3 steps", "Draft"],
];

type Post = { name: string; time: string; text: string };
const CHANNELS: Record<string, { about: string; posts: Post[] }> = {
  a17: { about: "Project A17 · 4 members", posts: [
    { name: "Jonas Becker", time: "10:24", text: "The test rig request is in. A17 still needs the replacement cooling module before the retest." },
    { name: "Lena Weber", time: "11:02", text: "Thanks Jonas. Sara, could you look at the purchase request today?" },
    { name: "Sara Koch", time: "15:35", text: "Checking the Q4 budget now; I'll record the decision in Approvals." },
  ] },
  engineering: { about: "Engineering team", posts: [
    { name: "Felix Wagner", time: "09:10", text: "Line 3 safety light curtains are blocked until the purchase is approved." },
    { name: "Hannah Fischer", time: "09:42", text: "Scrap rate widget for B24 is in review." },
  ] },
  onboarding: { about: "HR + IT handoffs", posts: [
    { name: "Sophie Schmidt", time: "08:30", text: "New starter checklist is ready; IT, please prepare the laptop." },
    { name: "Julia Zimmermann", time: "08:55", text: "Laptop imaged, waiting for the access approval." },
  ] },
};

export function MessagesPage() {
  const [channel, setChannel] = useState("a17");
  const [extra, setExtra] = useState<Record<string, Post[]>>({});
  const [text, setText] = useState("");
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    setExtra((x) => ({ ...x, [channel]: [...(x[channel] ?? []), { name: "You", time: "Just now", text: text.trim() }] }));
    setText("");
  };
  const posts = [...CHANNELS[channel].posts, ...(extra[channel] ?? [])];
  return (
    <div className="page">
      <Head title="Messages" sub="Conversations attached to the work they are about." />
      <PlannedBanner>Channels and threads linked to projects and requests, with mentions and notifications.</PlannedBanner>
      <div className="messaging panel">
        <aside className="channels" aria-label="Channels">
          <div className="history-label">Work channels</div>
          {Object.keys(CHANNELS).map((c) => (
            <button key={c} className={`channel${c === channel ? " active" : ""}`} aria-current={c === channel} onClick={() => setChannel(c)}># {c}</button>
          ))}
        </aside>
        <section className="thread-pane">
          <div className="thread-top"><b># {channel}</b><span className="sub"> {CHANNELS[channel].about}</span></div>
          <div className="thread-body">
            {posts.map((p, i) => (
              <article key={i} className="chat-post">
                <span className="avatar">{initials(p.name)}</span>
                <div><div className="row"><b>{p.name}</b><span className="sub small-print">{p.time}</span></div><p>{p.text}</p></div>
              </article>
            ))}
          </div>
          <form className="thread-composer" onSubmit={send}>
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder={`Reply in #${channel} (preview, not sent)…`} aria-label="Message" />
            <button className="primary" type="submit">Send</button>
          </form>
        </section>
      </div>
    </div>
  );
}

const MEMORIES = [
  ["Finance reviews purchases before ordering", "Purchasing Policy", "Company", "Policy-linked"],
  ["A17 retest needs the replacement cooling module", "A17 Thermal Validation Report", "Department", "90 days"],
  ["Prefer a short daily briefing", "Saved by you", "Personal", "Until removed"],
  ["Remote work up to two days per week", "Remote Work Policy", "Company", "Policy-linked"],
];

export function MemoryPage() {
  const [scope, setScope] = useState("Company");
  return (
    <div className="page">
      <Head title="Memory & decisions" sub="Reusable context with a source, a scope and an expiry." />
      <PlannedBanner>The assistant remembers decisions and preferences you approve, always with the source and its permissions.</PlannedBanner>
      <Tabs id="mem" tabs={[["Personal", "Personal"], ["Department", "Department"], ["Company", "Company"]]} active={scope} onChange={setScope} />
      <div className="table-wrap panel-table">
        <table>
          <thead><tr><th>Memory / decision</th><th>Source</th><th>Retention</th></tr></thead>
          <tbody>{MEMORIES.filter((m) => m[2] === scope).map(([t, s, , r]) => (
            <tr key={t}><td><b>{t}</b><span className="secondary">{scope} scope · sample</span></td><td>{s}</td><td>{r}</td></tr>
          ))}</tbody>
        </table>
      </div>
      <p className="note-line">{Icon.lock} A memory follows its source's permissions. Saving one never grants access to the source.</p>
    </div>
  );
}

const CONNECTORS: [string, string, string, boolean][] = [
  ["SharePoint", "SP", "Files and company knowledge", false], ["Google Drive", "GD", "Authorised document collections", false],
  ["Jira", "J", "Project issues and task updates", false], ["Slack", "S", "Selected team channels", false],
  ["SAP", "SAP", "Purchase and enterprise records", false], ["Custom API", "API", "Company-managed endpoint and scopes", false],
];

export function IntegrationsPage() {
  return (
    <div className="page">
      <Head title="Integrations" sub="Connectors show their scope before they ask for access." />
      <PlannedBanner>Least-privilege connectors whose records keep the source system's permissions.</PlannedBanner>
      <div className="flow-grid">
        {CONNECTORS.map(([n, ic, d]) => (
          <section key={n} className="panel flow-template">
            <div className="row"><span className="integration-icon">{ic}</span><span className="spacer" /><StatusBadge status="planned" label="Not connected" /></div>
            <h2>{n}</h2><p className="sub">{d}</p>
            <button className="small" disabled title="Arrives with integrations">Connect (planned)</button>
          </section>
        ))}
      </div>
    </div>
  );
}

export function StudioPage() {
  const original = "The replacement cooling module must be installed before the thermal validation retest starts.";
  const [draft, setDraft] = useState(`${original} Attach the retest results to project A17.`);
  return (
    <div className="page">
      <Head title="Document studio" sub="Propose a revision without overwriting the published version." />
      <PlannedBanner>Draft a change, compare it with the published text and publish a new version after review.</PlannedBanner>
      <p className="note-line">{Icon.info} Today you can already upload a new version of a document in <Link to="/knowledge">Knowledge</Link>.</p>
      <div className="studio">
        <section className="panel pad"><div className="row"><h3 className="spacer">A17 validation plan</h3><StatusBadge status="active" label="Published v2" /></div>
          <article className="doc-sheet">{original}</article></section>
        <section className="panel pad"><div className="row"><h3 className="spacer">Your proposed revision</h3><StatusBadge status="planned" label="Draft" /></div>
          <label><span className="sr-only">Draft</span><textarea rows={8} value={draft} onChange={(e) => setDraft(e.target.value)} /></label>
          <p className="sub small-print">Base v2 · publishing would create v3 after a version check. Preview only.</p></section>
      </div>
    </div>
  );
}
