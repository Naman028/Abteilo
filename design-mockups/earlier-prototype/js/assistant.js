/* Assistant chat, Knowledge (documents, search, relationships), Reports. */
const CHATS = [
  { id: "c1", title: "Status of project A17", messages: [{ role: "user", text: "What is the status of project A17?" }, null] },
  { id: "c2", title: "Which tasks are blocked?", messages: [] },
  { id: "c3", title: "Expense policy limits", messages: [] },
];
const MARKS = { verified: "Checked against the record", cited: "Cited from a source", unsupported: "Not supported, left out of reports" };

/* Scripted replies stand in for POST /api/assistant/messages/stream. */
function replyFor(q) {
  const s = q.toLowerCase();
  if (/salar|pay band/.test(s)) return { outcome: "insufficient", text: "I cannot determine this from the company data available to you.", claims: [], evidence: [], missing: ["No document or record you may read contains salary bands."] };
  const blocked = DB.tasks.filter((t) => t.status === "blocked");
  const plan = DB.documents[0];
  return {
    outcome: "answered", report: /report|pdf|word/.test(s),
    text: blocked.length ? `Project A17 is blocked. ${blocked.length} task is waiting.` : "No task is currently blocked.",
    claims: [
      { status: "verified", text: `Project A17 is ${DB.projects[0].status}.`, ev: [0] },
      ...blocked.map((t) => ({ status: "verified", text: `${taskKey(t)} "${t.title}" is blocked, assigned to ${t.assignee ?? "nobody"}.`, ev: [1] })),
      { status: "cited", text: "The load test cannot start before the supplier test certificate arrives.", ev: [2] },
    ],
    evidence: [
      { title: "Project A17", kind: "Live record", body: `Status: ${DB.projects[0].status}` },
      { title: blocked[0] ? taskKey(blocked[0]) : "Tasks", kind: "Live record", body: blocked[0]?.title ?? "None blocked" },
      { title: `${plan.title}, v${plan.version}`, kind: "Document", body: plan.text, doc: plan.id },
    ],
  };
}
CHATS[0].messages[1] = replyFor(CHATS[0].messages[0].text);
let streaming = null, activeEvidence = null;
const chat = () => CHATS.find((c) => c.id === UI.chat) ?? CHATS[0];

function answer(m, i) {
  if (m.pending) return `<div class="msg bot"><div class="thinking" aria-label="Working">${esc(m.pending)}<i></i><i></i><i></i></div></div>`;
  return `<div class="msg bot"><p class="lead">${esc(m.text)}</p>
    ${m.claims.length ? `<ul class="claims">${m.claims.map((c) => `<li class="${c.status}"><span>${esc(c.text)} ${c.ev.map((n) => `<button class="cite" data-act="cite" data-m="${i}" data-n="${n}" aria-label="Show source ${n + 1}">${n + 1}</button>`).join("")}</span>${status(c.status)}</li>`).join("")}</ul>` : ""}
    ${(m.missing ?? []).map((x) => `<div class="note warn">${esc(x)}</div>`).join("")}
    ${m.report ? `<div class="report-ready">${icon("report")}<span class="grow"><b>Report ready</b><span class="small muted">Only checked and cited statements are included</span></span><button class="btn sm" data-act="download" data-type="PDF">PDF</button><button class="btn sm" data-act="download" data-type="Word">Word</button></div>` : ""}
    ${m.outcome === "answered" ? `<div class="row small muted"><span class="grow">Answered by qwen2.5:7b on this server</span><button class="btn quiet sm" data-act="copy">Copy</button><button class="btn quiet sm" data-act="download" data-type="PDF">Save as PDF</button><button class="btn quiet sm" data-act="download" data-type="Word">Save as Word</button></div>` : ""}
  </div>`;
}
SCREENS.assistant = () => {
  const c = chat();
  const sources = c.messages.filter((m) => m?.evidence?.length).at(-1)?.evidence ?? [];
  return `<div class="chat">
    <aside class="panel chat-list" aria-label="Chats"><header><h2 class="grow">Chats</h2><button class="btn sm" data-act="newChat">${icon("plus")} New</button></header>
      ${CHATS.map((x) => `<div class="chat-item" aria-current="${x === c}"><button class="grow clip" data-act="openChat" data-id="${x.id}">${esc(x.title)}</button><button class="btn quiet sm del" data-act="deleteChat" data-id="${x.id}" aria-label="Delete ${esc(x.title)}">${icon("x")}</button></div>`).join("")}</aside>
    <section class="panel chat-main">
      <header><h2 class="grow clip">${esc(c.title)}</h2><select data-act="scope" aria-label="Workspace">${options(["All my departments", ...DB.departments.map((d) => d.name)], UI.scope)}</select><select data-act="model" aria-label="Model">${options(["General", "Heavy"], UI.model)}</select></header>
      <div class="messages" id="messages" data-scroll="messages">${c.messages.map((m, i) => m.role === "user" ? `<div class="msg user">${esc(m.text)}</div>` : answer(m, i)).join("") ||
        `<div class="empty"><p>Answers come only from data you are allowed to see.</p><div class="row center">${["What is the status of project A17?", "Which tasks are blocked?", "Make a PDF report of all projects", "What are the salary bands?"].map((q) => `<button class="btn" data-act="suggest">${q}</button>`).join("")}</div></div>`}</div>
      <form class="composer" data-submit="send"><textarea name="q" id="composer" rows="1" aria-label="Message" placeholder="Ask about your work, or ask for a report"></textarea>
        ${streaming ? `<button type="button" class="btn" data-act="stop">${icon("stop")} Stop</button>` : `<button class="btn primary">${icon("send")} Send</button>`}</form>
    </section>
    <aside class="panel sources" aria-label="Context used"><header><h2>Sources</h2></header><div class="body stack">${sources.map((e, n) => `<div class="source${activeEvidence === n ? " hit" : ""}"><b>${n + 1}. ${esc(e.title)}</b><span class="small muted">${e.kind}</span><p class="small">${esc(e.body)}</p>${e.doc ? `<button class="btn sm" data-act="openDoc" data-id="${e.doc}">Open document</button>` : ""}</div>`).join("") || `<p class="muted">The sources of an answer appear here.</p>`}
      ${sources.length ? `<dl class="legend small muted">${Object.entries(MARKS).map(([k, v]) => `<dt>${status(k)}</dt><dd>${v}</dd>`).join("")}</dl>` : ""}</div></aside></div>`;
};
AFTER.assistant = () => {
  const box = $("#composer");
  box.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); box.form.requestSubmit(); } });
  const list = $("#messages"); list.scrollTop = list.scrollHeight;
  if (UI.pendingAsk) { const q = UI.pendingAsk; UI.pendingAsk = null; newChat(); send(q); }
};
function newChat() { const c = { id: "c" + Date.now(), title: "New chat", messages: [] }; CHATS.unshift(c); UI.chat = c.id; }
function send(q) {
  if (streaming) return;
  const c = chat();
  if (!c.messages.length) c.title = q.slice(0, 48);
  const slot = { pending: "Reading permitted records" };
  c.messages.push({ role: "user", text: q }, slot);
  const full = replyFor(q);
  const finish = () => { clearInterval(streaming); streaming = null; };
  let step = 0;
  /* Reveal in the order the server streams: status, summary, then one checked claim at a time. */
  streaming = setInterval(() => {
    step++;
    if (step === 1) slot.pending = "Checking each statement";
    else {
      const m = { ...full, claims: full.claims.slice(0, step - 2), report: false, outcome: "streaming" };
      if (step - 2 >= full.claims.length) { Object.assign(m, full); finish(); if (full.report) DB.reports.unshift({ title: c.title, type: "PDF", created: "2026-12-10", expires: "2027-01-09", status: "Complete" }); }
      c.messages[c.messages.indexOf(c.messages.find((x) => x === slot || x.slot === slot))] = Object.assign(m, { slot });
    }
    if (location.hash === "#/assistant") { const draft = $("#composer").value; paint(); $("#composer").value = draft; }
  }, 450);
  UI.stop = () => { finish(); const i = c.messages.findIndex((x) => x === slot || x.slot === slot); c.messages[i] = { text: "Stopped before the answer was finished.", claims: [], evidence: [], outcome: "stopped" }; paint(); };
  paint();
}
ACT.send = (form) => { const q = form.q.value.trim(); if (q) { form.q.value = ""; send(q); } };
ACT.stop = () => UI.stop();
ACT.suggest = (el) => send(el.textContent);
ACT.newChat = () => { newChat(); paint(); $("#composer").focus(); };
ACT.openChat = (el) => { UI.chat = el.dataset.id; activeEvidence = null; if (location.hash !== "#/assistant") go("assistant"); else paint(); };
ACT.deleteChat = (el) => confirmThen("Delete this chat?", "The messages are removed for good.", "Delete", () => {
  if (CHATS.length === 1) newChat();
  CHATS.splice(CHATS.findIndex((c) => c.id === el.dataset.id), 1); UI.chat = null; paint(); toast("Chat deleted");
});
ACT.cite = (el) => { activeEvidence = Number(el.dataset.n); paint(); $(".source.hit")?.scrollIntoView({ block: "nearest" }); };
ACT.scope = (el) => { UI.scope = el.value; };
ACT.model = (el) => { UI.model = el.value; };
ACT.copy = (el) => { navigator.clipboard?.writeText(el.closest(".msg").querySelector(".lead").textContent); toast("Copied"); };
ACT.download = (el) => { log("assistant.report_exported", chat().title); toast(`${el.dataset.type} download started (mockup, no file)`); };

/* ---------- Knowledge ---------- */
const docRows = () => {
  const q = (UI.docq ?? "").toLowerCase(), dept = UI.docdept ?? "";
  const hits = DB.documents.filter((d) => (!dept || d.dept === dept) && (!q || `${d.title} ${d.text}`.toLowerCase().includes(q)));
  return table(["Title", "Department", "Visibility", "Version", "Search index", "Updated"], hits.map((d) => `<tr tabindex="0" data-act="openDoc" data-id="${d.id}"><td>${esc(d.title)}${q ? `<div class="small muted">${esc(d.text.slice(0, 90))}</div>` : ""}</td><td>${esc(d.dept)}</td><td>${esc(d.visibility)}</td><td class="num">v${d.version}</td><td>${status(d.index)}</td><td class="num">${day(d.updated)}</td></tr>`), "No document matches. Try another word or department.");
};
SCREENS.knowledge = () => {
  const t = UI.ktab ?? "docs";
  return `<div class="pagehead"><h1 class="grow">Knowledge</h1><button class="btn primary" data-act="upload">${icon("plus")} Upload document</button></div>
  ${tabs("ktab", [["docs", "Documents"], ["links", `Suggested relationships (${DB.candidates.length})`]], t)}
  ${t === "docs" ? `<div class="row filters"><label class="search">${icon("search")}<input id="docq" value="${esc(UI.docq)}" placeholder="Search by words or meaning" aria-label="Search documents"></label>
      <select data-act="searchMode" aria-label="Search mode">${options(["Hybrid", "Keyword only", "Semantic only"], UI.mode)}</select>
      <select data-act="filter" data-key="docdept" aria-label="Department">${options([["", "All departments"], ...DB.departments.map((d) => d.name)], UI.docdept)}</select></div>
    ${panel("Documents", `<div id="docs">${docRows()}</div>`)}`
  : panel("Found in documents, waiting for review", table(["Relationship", "Quote", "Source", ""], DB.candidates.map((c, i) => `<tr><td><span class="tag">${esc(c.source)}</span> ${c.kind} <span class="tag">${c.target}</span></td><td>"${esc(c.quote)}"</td><td>${esc(c.doc)}</td><td class="r"><button class="btn sm" data-act="candidate" data-i="${i}" data-ok="1">Accept</button> <button class="btn sm danger" data-act="candidate" data-i="${i}">Reject</button></td></tr>`), "No suggestions to review."))}`;
};
AFTER.knowledge = () => $("#docq")?.addEventListener("input", (e) => { UI.docq = e.target.value; $("#docs").innerHTML = docRows(); });
ACT.searchMode = (el) => { UI.mode = el.value; toast(`Search mode: ${el.value}`); };
ACT.candidate = (el) => { DB.candidates.splice(Number(el.dataset.i), 1); paint(); toast(el.dataset.ok ? "Relationship accepted" : "Suggestion rejected"); };
ACT.openDoc = (el) => {
  const d = DB.documents.find((x) => x.id === el.dataset.id);
  openOverlay("drawer", d.title, `<dl class="facts"><dt>Department</dt><dd>${esc(d.dept)}</dd><dt>Visibility</dt><dd>${esc(d.visibility)}</dd><dt>Version</dt><dd>v${d.version}</dd><dt>Search index</dt><dd>${status(d.index)}</dd></dl>
    <div class="doc-text">${esc(d.text)}</div>
    <div class="row">${d.file ? `<button class="btn" data-act="download" data-type="Original">Download ${esc(d.file)}</button>` : ""}<button class="btn" data-act="newVersion" data-id="${d.id}">Upload new version</button><button class="btn danger" data-act="archiveDoc" data-id="${d.id}">Archive</button></div>`);
};
const VISIBILITY = ["Department members", "Company, every employee", "Confidential, department leads"];
ACT.upload = () => ask("Upload document", [
  { name: "file", label: "PDF, Word or text file", type: "file", optional: true }, { name: "title", label: "Title" },
  { name: "dept", label: "Department", type: "select", options: DB.departments.map((d) => d.name) }, { name: "visibility", label: "Visibility", type: "select", options: VISIBILITY },
  { name: "text", label: "Or paste the text", type: "textarea", optional: true },
], "Upload", (v) => {
  const doc = { id: "d" + Date.now(), title: v.title, dept: v.dept, visibility: v.visibility, version: 1, updated: "2026-12-10", index: "pending", file: v.file?.name || null, text: v.text || "File content" };
  DB.documents.unshift(doc); log("document.created", v.title); go("knowledge"); paint(); toast("Uploaded, indexing started");
  setTimeout(() => { doc.index = "indexed"; if (location.hash === "#/knowledge") paint(); }, 1800);
});
ACT.newVersion = (el) => ask("Upload new version", [{ name: "file", label: "File", type: "file", optional: true }, { name: "text", label: "Or paste the text", type: "textarea", optional: true }], "Upload new version", (v) => {
  const d = DB.documents.find((x) => x.id === el.dataset.id); d.version++; if (v.text) d.text = v.text; d.updated = "2026-12-10"; paint(); toast(`Version ${d.version} saved`);
});
ACT.archiveDoc = (el) => confirmThen("Archive this document?", "It disappears from search and answers. The versions stay on record.", "Archive", () => {
  DB.documents.splice(DB.documents.findIndex((d) => d.id === el.dataset.id), 1); paint(); toast("Document archived");
});

SCREENS.reports = () => `<div class="pagehead"><h1 class="grow">Reports</h1><button class="btn primary" data-act="askReport">Ask for a report</button></div>
  ${panel("Your reports, visible only to you", table(["Report", "Type", "Status", "Created", "Expires", ""], DB.reports.map((r) => `<tr><td>${esc(r.title)}</td><td>${r.type}</td><td>${status("done", r.status)}</td><td>${day(r.created)}</td><td>${day(r.expires)}</td><td class="r"><button class="btn sm" data-act="download" data-type="${r.type}">Download</button></td></tr>`), "No reports yet. Ask the assistant for one."))}`;
ACT.askReport = () => { UI.pendingAsk = "Make a PDF report of the progress of all projects"; go("assistant"); };
