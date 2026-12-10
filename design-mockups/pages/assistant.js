/* Assistant, laid out like a chat app: chats on the left (pinned first, then recent; each can be
   pinned, renamed, moved to a project or deleted), the conversation in the middle where only the
   messages scroll and the message box stays at the bottom, and the context on the right.
   Projects group chats and give them shared context: instructions, files, and the documents
   that Knowledge keeps for the linked Work Hub project. Answers here are sample answers built from
   this browser's sample data; nothing is sent anywhere. */
(() => {
  const host = document.querySelector(".assistant-page");
  if (!host) return;

  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const keep = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
  const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const uid = () => Math.random().toString(36).slice(2, 9);
  const size = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
  const kindOf = (name) => ({ pdf: "PDF", docx: "Word", doc: "Word", md: "Markdown", txt: "Text", csv: "CSV", xlsx: "Excel", png: "Image", jpg: "Image", jpeg: "Image" }[(name.split(".").pop() || "").toLowerCase()] || "File");
  const day = (t) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const I = {
    plus: "M12 5v14M5 12h14", search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4", dots: "M5 12h.01M12 12h.01M19 12h.01",
    pin: "M9 4h6l-1 6 4 3v2H6v-2l4-3-1-6zM12 15v5", clip: "M20 11.5 12.5 19a5 5 0 0 1-7-7L13 4.5a3.3 3.3 0 0 1 4.7 4.7L10.2 16.7a1.7 1.7 0 0 1-2.4-2.4L14.5 7.6",
    book: "M5 4h10a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4zM5 17a3 3 0 0 1 3-3h10", folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z",
    send: "M12 19V5M6 11l6-6 6 6", x: "M6 6l12 12M18 6 6 18", trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3", pen: "M4 20h4L19 9l-4-4L4 16v4z",
    chat: "M4 5h16v11H8l-4 4V5z", panel: "M4 5h16v14H4zM15 5v14", menu: "M4 7h16M4 12h16M4 17h16", file: "M7 3h7l5 5v13H7zM14 3v5h5",
  };
  const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  const ME = "Olivia Bina";

  /* ---------- Data ---------- */
  const kb = () => (load("kb-docs", null) || window.KB_SEED || []).filter((d) => !d.archived);
  const hubProjects = () => load("hub-projects", null) || [{ key: "A17", name: "Line A retrofit" }, { key: "B04", name: "Test bench automation" }, { key: "C09", name: "Supplier portal" }];
  const now = Date.now(), H = 36e5;
  const A17_REPLY = {
    summary: "Project A17 is blocked. One task is waiting for a supplier test certificate.",
    claims: [{ t: "Project A17 is blocked.", k: "verified", ev: "E1" }, { t: "The load test cannot start before the supplier test certificate arrives.", k: "cited", ev: "E2" }],
    sources: [{ id: "E1", title: "Project A17", kind: "live record", date: "10.12.2026" }, { id: "E2", title: "A17 validation plan", kind: "document", date: "6.12.2026" }],
    meta: "general_local | get_project, search_documents | 4.2 s",
  };
  let projects = load("ai-projects", null) || [
    { id: "p1", name: "Line A retrofit", desc: "Everything about the A17 retrofit: validation, suppliers, the retest.", hub: "A17", instructions: "Answer as a short status note for the plant manager. Name the task key (like A17-3) for every task you mention.", files: [{ id: "f1", name: "Retest checklist.md", size: 2300, kind: "Markdown", added: now - 50 * H, text: "Retest checklist: install the cooling module, calibrate the clamp sensor, book the climate chamber, collect the supplier certificate." }], created: now - 200 * H },
  ];
  let chats = load("ai-chats", null) || [
    { id: "c1", title: "Status of project A17", pinned: true, project: "", updated: now - 3 * H, msgs: [{ role: "user", text: "What is the status of project A17?" }, { role: "ai", reply: A17_REPLY }] },
    { id: "c2", title: "Which tasks are blocked?", pinned: false, project: "", updated: now - 26 * H, msgs: [{ role: "user", text: "Which tasks are blocked?" }, { role: "ai", reply: { summary: "One task is blocked: A17-1 Validate the new clamp design.", claims: [{ t: "A17-1 is blocked and assigned to Jonas Becker.", k: "verified", ev: "E1" }], sources: [{ id: "E1", title: "Work Hub task A17-1", kind: "live record", date: "9.12.2026" }], meta: "general_local | list_tasks | 2.1 s" } }] },
    { id: "c3", title: "Supplier certificate follow-up", pinned: false, project: "p1", updated: now - 52 * H, msgs: [{ role: "user", text: "What do we still need from the supplier before the retest?" }, { role: "ai", reply: { summary: "The supplier test certificate is still missing; the retest checklist lists it as the last open item.", claims: [{ t: "The load test needs a supplier test certificate before it can start.", k: "cited", ev: "E1" }, { t: "The retest checklist ends with collecting the supplier certificate.", k: "cited", ev: "E2" }], sources: [{ id: "E1", title: "A17 validation plan", kind: "Knowledge, A17", date: "6.12.2026" }, { id: "E2", title: "Retest checklist.md", kind: "project file", date: day(now - 50 * H) }], meta: "general_local | project files, search_documents | 3.0 s" } }] },
  ];
  const save = () => { keep("ai-projects", projects); if (!keep("ai-chats", chats)) toast("This browser's storage is full. Remove some files or chats."); };
  save();

  // What the page shows: a chat, a project, or the start screen.
  const S = { chat: null, project: null, q: "", attach: [], ctx: innerWidth > 1180, side: innerWidth > 860, busy: false };
  const start = new URLSearchParams(location.search);
  if (/assistant--chat/.test(location.pathname)) S.chat = chats.find((c) => c.id === "c1")?.id || null;
  if (start.get("chat") && chats.some((c) => c.id === start.get("chat"))) S.chat = start.get("chat");
  if (start.get("project") && projects.some((p) => p.id === start.get("project"))) S.project = start.get("project");
  const chat = () => chats.find((c) => c.id === S.chat);
  const projectOf = (id) => projects.find((p) => p.id === id);

  /* ---------- Shell ---------- */
  host.dataset.live = "";
  host.innerHTML = `<div class="ai">
    <nav class="ai-side" aria-label="Chats"></nav>
    <section class="ai-main" aria-label="Assistant"></section>
    <aside class="ai-ctx" aria-label="Context"></aside>
  </div>`;
  const root = host.querySelector(".ai"), side = root.querySelector(".ai-side"), main = root.querySelector(".ai-main"), ctx = root.querySelector(".ai-ctx");
  // The assistant fills the window below the top bar; only its lists and messages scroll.
  function fitHeight() {
    const top = host.getBoundingClientRect().top + (document.querySelector(".frame")?.scrollTop || 0);
    let h = Math.max(420, innerHeight - top - 12);
    root.style.height = `${h}px`;
    // Whatever padding the page adds below, take it off so the page itself never scrolls.
    const frame = document.querySelector(".frame"), extra = frame ? frame.scrollHeight - frame.clientHeight : 0;
    if (extra > 0) { h = Math.max(420, h - extra); root.style.height = `${h}px`; }
  }
  addEventListener("resize", () => { fitHeight(); });

  /* ---------- Sidebar ---------- */
  const row = (c) => `<li class="ai-row${c.id === S.chat ? " on" : ""}" data-chat="${c.id}"><button class="ai-row-btn" data-open="${c.id}" title="${esc(c.title)}">${c.pinned ? svg(I.pin) : ""}<span>${esc(c.title)}</span></button><button class="ai-dots" data-menu="${c.id}" aria-label="More for ${esc(c.title)}" aria-haspopup="menu">${svg(I.dots)}</button></li>`;
  function drawSide() {
    const q = S.q.toLowerCase();
    const list = chats.filter((c) => !q || c.title.toLowerCase().includes(q)).sort((a, b) => b.updated - a.updated);
    const pinned = list.filter((c) => c.pinned), recent = list.filter((c) => !c.pinned);
    side.innerHTML = `<div class="ai-side-head"><h1 class="serif">Assistant</h1><button class="icon-btn ai-hide" data-side aria-label="Hide the chat list">${svg(I.panel)}</button></div>
      <button class="new-chat" data-new>${svg(I.plus)} New chat</button>
      <label class="ai-search">${svg(I.search)}<span class="sr-only">Search chats</span><input type="search" placeholder="Search chats" value="${esc(S.q)}" data-q></label>
      <div class="ai-scroll">
        <div class="history-label ai-label">Projects <button class="link" data-newproject title="New project">${svg(I.plus)}</button></div>
        <ul class="ai-list">${projects.map((p) => `<li class="ai-row${S.project === p.id && !S.chat ? " on" : ""}"><button class="ai-row-btn" data-project="${p.id}">${svg(I.folder)}<span>${esc(p.name)}</span><small>${chats.filter((c) => c.project === p.id).length}</small></button></li>`).join("") || `<li class="sub ai-none">Group chats and give them shared files and instructions.</li>`}</ul>
        ${pinned.length ? `<div class="history-label ai-label">Pinned</div><ul class="ai-list">${pinned.map(row).join("")}</ul>` : ""}
        <div class="history-label ai-label">Recent</div>
        <ul class="ai-list">${recent.map(row).join("") || `<li class="sub ai-none">${q ? "No chat matches." : "No chats yet."}</li>`}</ul>
      </div>`;
  }

  /* ---------- Middle: start screen, project page or chat ---------- */
  const SUGGEST = ["What needs my attention today?", "Which projects are blocked and which departments are close to budget?", "Make me a PDF report of the current progress"];
  const composer = (placeholder) => `<form class="composer ai-composer" data-send>
      <div class="composer-box">
        ${S.attach.length ? `<ul class="ai-attach">${S.attach.map((a, i) => `<li>${svg(a.kb ? I.book : I.file)}<span><b>${esc(a.name)}</b><small>${a.kb ? `Knowledge, ${esc(a.project)}` : `${a.kind}, ${size(a.size)}`}</small></span><button type="button" data-unattach="${i}" aria-label="Remove ${esc(a.name)}">${svg(I.x)}</button></li>`).join("")}</ul>` : ""}
        <textarea rows="1" maxlength="4000" aria-label="Message" placeholder="${placeholder}"></textarea>
        <div class="composer-row">
          <button type="button" class="chip ai-ic" data-attach title="Attach files to this message">${svg(I.clip)}<span>Attach</span></button>
          <button type="button" class="chip ai-ic" data-fromkb title="Add documents from Knowledge">${svg(I.book)}<span>From Knowledge</span></button>
          <label class="scope-select chip-select"><span class="sr-only">Scope</span><select data-scope>${["Whole company", "Engineering", "Finance", "Human Resources", "IT & Security"].map((s) => `<option>${s}</option>`).join("")}</select></label>
          <span class="spacer"></span>
          <button class="send" aria-label="Send message" title="Send (Enter)" ${S.busy ? "disabled" : ""}>${svg(I.send)}</button>
        </div>
      </div>
      <input type="file" multiple hidden data-file accept=".txt,.md,.csv,.pdf,.docx,.xlsx,.png,.jpg,.jpeg">
      <div class="composer-hint">&#x2713; checked against company data | ~ cited, not proven | ? not supported</div>
    </form>`;
  const replyHtml = (r) => `<div class="reply"><p class="summary">${esc(r.summary)}</p>
      ${r.claims?.length ? `<ul class="claims">${r.claims.map((c) => `<li class="${c.k}"><span class="mark ${c.k}" title="${{ verified: "Checked against company data", cited: "Taken from the cited source; not machine-checked", none: "Not supported by company data you may open" }[c.k]}">${{ verified: "&#x2713;", cited: "~", none: "?" }[c.k]}</span><span class="text spacer">${esc(c.t)}</span>${c.ev ? `<span class="ev-chip">${c.ev}</span>` : ""}</li>`).join("")}</ul>` : ""}
      ${r.sources?.length ? `<div class="evidence"><div class="row"><span class="evidence-title">Sources</span>${r.sources.map((s) => `<span class="ev-chip">${s.id} | ${esc(s.title)} <span class="sub">(${esc(s.kind)}, ${esc(s.date)})</span></span>`).join("")}</div></div>` : ""}
      ${r.link ? `<p><a href="${r.link[0]}">${esc(r.link[1])}</a></p>` : ""}
      <div class="meta"><span>${esc(r.meta || "")}</span><span class="sub">Sample answer in this design</span></div></div>`;
  const msgHtml = (m) => m.role === "user"
    ? `<div class="bubble-user">${m.files?.length ? `<span class="ai-msg-files">${m.files.map((f) => `<span>${svg(f.kb ? I.book : I.file)}${esc(f.name)}</span>`).join("")}</span>` : ""}${esc(m.text)}</div>`
    : m.pending ? `<div class="reply" aria-busy="true"><p class="stage">${esc(m.pending)}</p></div>` : replyHtml(m.reply);

  function drawMain() {
    const c = chat(), p = projectOf(S.project);
    const top = (title, extra = "") => `<header class="ai-top">${S.side ? "" : `<button class="icon-btn" data-side aria-label="Show the chat list">${svg(I.menu)}</button>`}${title}<span class="spacer"></span>${extra}<button class="icon-btn" data-ctx aria-label="${S.ctx ? "Hide" : "Show"} the context" aria-pressed="${S.ctx}" title="Context">${svg(I.panel)}</button></header>`;
    if (c) {
      const pr = projectOf(c.project);
      main.innerHTML = `${top(`<div class="ai-title">${pr ? `<button class="link ai-crumb" data-project="${pr.id}">${svg(I.folder)}${esc(pr.name)}</button><span class="sub">/</span>` : ""}<h2 data-rename-top title="Rename">${esc(c.title)}</h2></div>`, `<button class="icon-btn" data-menu="${c.id}" aria-label="More for this chat" aria-haspopup="menu">${svg(I.dots)}</button>`)}
        <div class="messages ai-msgs"><div class="thread">${c.msgs.map(msgHtml).join("")}</div></div>
        ${composer(pr ? `Reply. ${esc(pr.name)}'s files and instructions are used.` : "Reply, or ask for a report...")}`;
      const box = main.querySelector(".ai-msgs");
      box.scrollTop = box.scrollHeight;
    } else if (p) {
      const list = chats.filter((x) => x.project === p.id).sort((a, b) => b.updated - a.updated);
      main.innerHTML = `${top(`<div class="ai-title"><h2>${svg(I.folder)} ${esc(p.name)}</h2></div>`, `<button data-editproject="${p.id}">Edit project</button>`)}
        <div class="messages ai-msgs"><div class="ai-project">
          <p class="sub">${esc(p.desc || "No description yet.")}</p>
          <h3 class="ai-h">Chats in this project</h3>
          <ul class="ai-plist">${list.map((x) => `<li><button data-open="${x.id}"><b>${esc(x.title)}</b><small>Last message ${day(x.updated)}</small></button><button class="ai-dots" data-menu="${x.id}" aria-label="More for ${esc(x.title)}">${svg(I.dots)}</button></li>`).join("") || `<li class="sub ai-none">No chats yet. Ask something below and it is saved here.</li>`}</ul>
        </div></div>
        ${composer(`Start a chat in ${esc(p.name)}...`)}`;
    } else {
      main.innerHTML = `${top(`<div class="ai-title"><h2>New chat</h2></div>`)}
        <div class="messages ai-msgs"><div class="ai-hello"><h2 class="display">The answer, with the context.</h2>
          <p class="lede">Answers use only company data you may open, and every statement is checked before it appears. Attach files or add documents from Knowledge to give more context.</p>
          <div class="ai-suggest">${SUGGEST.map((s) => `<button data-suggest>${esc(s)}</button>`).join("")}</div></div></div>
        ${composer("Ask anything about your work, or ask for a report...")}`;
    }
    const ta = main.querySelector("textarea");
    ta.addEventListener("input", () => { ta.style.height = "auto"; ta.style.height = `${Math.min(200, ta.scrollHeight)}px`; });
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); main.querySelector("[data-send]").requestSubmit(); } });
  }

  /* ---------- Right: context ---------- */
  function drawCtx() {
    root.classList.toggle("no-ctx", !S.ctx);
    root.classList.toggle("no-side", !S.side);
    const c = chat(), p = projectOf(c ? c.project : S.project);
    const docs = p?.hub ? kb().filter((d) => d.project === p.hub) : [];
    const used = c ? [...new Map(c.msgs.flatMap((m) => m.files || []).map((f) => [f.name, f])).values()] : [];
    ctx.innerHTML = `<div class="ai-ctx-in">
      <div class="ai-ctx-head"><h2 class="serif section-title">${p && !c ? "Project knowledge" : "Context used"}</h2><button class="icon-btn ai-ctx-x" data-ctx aria-label="Close the context">${svg(I.x)}</button></div>
      <dl class="context-facts"><div><dt>Scope</dt><dd>${esc(main.querySelector("[data-scope]")?.value || "Whole company")}</dd></div><div><dt>Your access</dt><dd>Company executive read</dd></div></dl>
      ${p ? `<section class="ai-card"><header><b>${svg(I.folder)} ${esc(p.name)}</b><button class="link" data-editproject="${p.id}">Edit</button></header>
          <h4>Instructions</h4><p class="ai-instr">${p.instructions ? esc(p.instructions) : `<span class="sub">None. Add how answers in this project should be written.</span>`}</p>
          <h4>Files <span class="sub">${p.files.length}</span></h4>
          <ul class="ai-files">${p.files.map((f) => `<li>${svg(I.file)}<span><b>${esc(f.name)}</b><small>${f.kind}, ${size(f.size)}</small></span><button class="icon-btn" data-rmfile="${f.id}" aria-label="Remove ${esc(f.name)}">${svg(I.x)}</button></li>`).join("") || `<li class="sub">No files yet.</li>`}</ul>
          <button data-addfile>${svg(I.plus)} Add files</button><input type="file" multiple hidden data-pfile accept=".txt,.md,.csv,.pdf,.docx,.xlsx">
          <h4>From Knowledge${p.hub ? `, ${esc(p.hub)}` : ""}</h4>
          ${p.hub ? `<ul class="ai-files">${docs.map((d) => `<li>${svg(I.book)}<span><b>${esc(d.title)}</b><small>${d.kind}, v${d.version}, ${esc(d.vis)}</small></span></li>`).join("") || `<li class="sub">No documents for ${esc(p.hub)} yet.</li>`}</ul><a class="ai-more" href="knowledge.html#projects=${encodeURIComponent(p.hub)}">Add documents in Knowledge</a>`
            : `<p class="sub">Link a Work Hub project to use its Knowledge documents. <button class="link" data-editproject="${p.id}">Link one</button></p>`}
        </section>` : ""}
      ${c ? `<section class="ai-card"><header><b>In this chat</b></header>
          <ul class="ai-files">${used.map((f) => `<li>${svg(f.kb ? I.book : I.file)}<span><b>${esc(f.name)}</b><small>${f.kb ? `Knowledge, ${esc(f.project)}` : `${f.kind}, ${size(f.size || 0)}`}</small></span></li>`).join("") || `<li class="sub">No files attached. Use Attach or From Knowledge below the message box.</li>`}</ul>
          ${!p ? `<button data-moveto="${c.id}">${svg(I.folder)} Add to a project</button>` : ""}</section>` : ""}
      ${c ? `<h4 class="ai-h">Sources in the last answer</h4><ol class="timeline sources">${(c.msgs.filter((m) => m.reply).at(-1)?.reply.sources || []).map((s) => `<li><span class="src-head"><strong>${esc(s.title)}</strong><span class="sub"> | ${esc(s.kind)}</span></span><span class="sub">[${s.id}] | as of ${esc(s.date)}</span></li>`).join("") || `<li class="sub">None yet.</li>`}</ol>` : ""}
      ${!c && !p ? `<p class="sub">Sources appear here as the answer is checked. Only data you may open is used.</p>` : ""}
    </div>`;
  }
  const draw = () => { drawSide(); drawMain(); drawCtx(); };

  /* ---------- Answers (sample) ---------- */
  function answer(text, c, files) {
    const t = text.toLowerCase(), p = projectOf(c.project);
    const tasks = load("board3", null), hub = load("hub-projects", null);
    const docs = [...(p?.hub ? kb().filter((d) => d.project === p.hub) : []), ...files.filter((f) => f.kb).map((f) => kb().find((d) => d.id === f.id)).filter(Boolean)];
    const pfiles = [...(p?.files || []), ...files.filter((f) => !f.kb)];
    const sources = [], claims = [];
    const src = (title, kind, date) => { const id = `E${sources.length + 1}`; sources.push({ id, title, kind, date }); return id; };
    const stName = (x) => hub?.find((h) => h.key === x.project)?.wf?.statuses.find((s) => s.id === x.status) || { name: x.status, cat: x.status === "done" ? "done" : x.status === "blocked" ? "blocked" : "todo" };
    let summary;
    if (/report|pdf|word/.test(t)) {
      return { summary: "Your report is written from the current records and saved in Reports, where you can view it and download it as PDF or Word.", claims: [{ t: "Reports are private to you and expire after 30 days.", k: "verified", ev: src("Reports policy", "live record", "10.12.2026") }], sources, link: ["reports.html", "Open Reports"], meta: "general_local | create_report | 5.8 s" };
    }
    if (/block|stuck/.test(t) && tasks) {
      const b = tasks.filter((x) => stName(x).cat === "blocked" && (!p?.hub || x.project === p.hub));
      summary = b.length ? `${b.length} task${b.length > 1 ? "s are" : " is"} blocked: ${b.map((x) => `${x.project}-${x.num ?? x.id} ${x.title}`).join("; ")}.` : "No task is blocked right now.";
      b.forEach((x) => claims.push({ t: `${x.project}-${x.num ?? x.id} is blocked${x.who ? ` and assigned to ${x.who}` : ", with nobody assigned"}.`, k: "verified", ev: src(`Work Hub task ${x.project}-${x.num ?? x.id}`, "live record", "today") }));
    } else if (/status|progress|how is|where/.test(t) && tasks) {
      const keys = (hub || []).map((h) => h.key).filter((k) => t.includes(k.toLowerCase()));
      const k = keys[0] || p?.hub;
      if (k) {
        const l = tasks.filter((x) => x.project === k), done = l.filter((x) => stName(x).cat === "done").length, bl = l.filter((x) => stName(x).cat === "blocked");
        summary = `${k} has ${l.length} tasks: ${done} done, ${l.length - done} open${bl.length ? `, ${bl.length} blocked` : ""}.`;
        claims.push({ t: `${done} of ${l.length} tasks in ${k} are done.`, k: "verified", ev: src(`Project ${k}`, "live record", "today") });
        bl.forEach((x) => claims.push({ t: `${x.project}-${x.num ?? x.id} ${x.title} is blocked.`, k: "verified", ev: src(`Work Hub task ${x.project}-${x.num ?? x.id}`, "live record", "today") }));
      }
    } else if (/attention|today|decision/.test(t)) {
      summary = "4 decisions are waiting on you: the torque calibration rig purchase, Jonas Becker's leave, and two access changes.";
      claims.push({ t: "Jonas Becker's request for the torque calibration rig (6.400,00 EUR) waits for your review.", k: "verified", ev: src("Approval queue", "live record", "today") });
    }
    // Words from the question found in the files and documents in context.
    const words = t.split(/[^a-z0-9]+/).filter((w) => w.length > 3);
    for (const d of [...docs.map((d) => ({ name: d.title, text: d.text, kind: `Knowledge, ${d.project}`, date: day(d.updated + "T12:00") })), ...pfiles.map((f) => ({ name: f.name, text: f.text, kind: "project file", date: day(f.added || Date.now()) }))]) {
      if (!d.text) continue;
      const sentence = d.text.split(/(?<=\.)\s+/).find((s) => words.some((w) => s.toLowerCase().includes(w)));
      if (sentence && claims.length < 5) claims.push({ t: sentence, k: "cited", ev: src(d.name, d.kind, d.date) });
    }
    if (!summary) summary = claims.length ? `Here is what the ${p ? "project's files and documents" : "documents you added"} say about this.` : "I could not find this in company data you may open, or in the files given to this chat.";
    if (!claims.length) claims.push({ t: "No record or document you may open answers this.", k: "none" });
    const style = p?.instructions ? " | project instructions applied" : "";
    return { summary, claims, sources, meta: `general_local | ${docs.length + pfiles.length} files in context${style} | ${(1.5 + Math.random() * 3).toFixed(1)} s` };
  }
  function send(text) {
    text = text.trim();
    if (!text || S.busy) return;
    let c = chat();
    if (!c) {
      c = { id: uid(), title: text.length > 48 ? `${text.slice(0, 46).trim()}...` : text, pinned: false, project: S.project || "", updated: Date.now(), msgs: [] };
      chats.push(c); S.chat = c.id;
    }
    const files = S.attach.map((a) => ({ ...a }));
    S.attach = [];
    c.msgs.push({ role: "user", text, files });
    const n = (projectOf(c.project)?.files.length || 0) + files.length;
    const pending = { role: "ai", pending: n ? `Reading ${n} file${n > 1 ? "s" : ""} and checking each statement...` : "Checking each statement against company data..." };
    c.msgs.push(pending); c.updated = Date.now(); S.busy = true;
    save(); draw();
    setTimeout(() => {
      const i = c.msgs.indexOf(pending);
      c.msgs[i] = { role: "ai", reply: answer(text, c, files) };
      S.busy = false; c.updated = Date.now(); save();
      if (S.chat === c.id) draw(); else drawSide();
    }, 900);
  }

  /* ---------- Menus and dialogs ---------- */
  function menu(btn, c) {
    closeMenu();
    const m = document.createElement("div");
    m.className = "ai-menu"; m.dataset.live = ""; m.setAttribute("role", "menu");
    m.innerHTML = `<button role="menuitem" data-m="pin">${svg(I.pin)}${c.pinned ? "Unpin" : "Pin"}</button>
      <button role="menuitem" data-m="rename">${svg(I.pen)}Rename</button>
      <button role="menuitem" data-m="move">${svg(I.folder)}${c.project ? "Change project" : "Add to project"}</button>
      <hr><button role="menuitem" class="danger" data-m="delete">${svg(I.trash)}Delete</button>`;
    document.body.append(m);
    const r = btn.getBoundingClientRect();
    m.style.top = `${Math.min(r.bottom + 4, innerHeight - m.offsetHeight - 8)}px`;
    m.style.left = `${Math.max(8, Math.min(r.right - m.offsetWidth, innerWidth - m.offsetWidth - 8))}px`;
    m.querySelector("button").focus();
    m.addEventListener("click", (e) => {
      const a = e.target.closest("[data-m]")?.dataset.m;
      if (!a) return;
      closeMenu();
      if (a === "pin") { c.pinned = !c.pinned; save(); draw(); toast(c.pinned ? "Pinned. It stays at the top of the list." : "Unpinned."); }
      if (a === "rename") rename(c);
      if (a === "move") moveTo(c);
      if (a === "delete") confirmBox(`Delete chat?`, `"${esc(c.title)}" and its messages are deleted for good. This cannot be undone.`, "Delete", () => {
        chats = chats.filter((x) => x !== c); if (S.chat === c.id) S.chat = null; save(); draw(); toast("Chat deleted.");
      });
    });
    m.addEventListener("keydown", (e) => {
      const items = [...m.querySelectorAll("button")], i = items.indexOf(document.activeElement);
      if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
      if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
      if (e.key === "Escape") { closeMenu(); btn.focus(); }
    });
  }
  function closeMenu() { document.querySelector(".ai-menu")?.remove(); }
  function rename(c) {
    const li = side.querySelector(`[data-chat="${c.id}"]`);
    const target = li || main.querySelector("[data-rename-top]");
    if (!target) return;
    const input = Object.assign(document.createElement("input"), { value: c.title, className: "ai-rename", maxLength: 80 });
    input.setAttribute("aria-label", "Chat name");
    if (li) li.replaceChildren(input); else target.replaceWith(input);
    input.focus(); input.select();
    let done = false;
    const finish = (ok) => { if (done) return; done = true; if (ok && input.value.trim()) { c.title = input.value.trim(); save(); } draw(); };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") finish(true); if (e.key === "Escape") finish(false); });
    input.addEventListener("blur", () => finish(true));
  }
  function dialog(title, body, foot) {
    document.querySelector(".hm")?.remove();
    const el = document.createElement("div");
    el.className = "hm"; el.dataset.live = "";
    el.innerHTML = `<form class="hm-box" role="dialog" aria-modal="true" aria-label="${esc(title)}" novalidate><header><div><h2>${esc(title)}</h2></div><button type="button" class="icon-btn" data-hm-x aria-label="Close">&#x2715;</button></header><div class="hm-body">${body}</div><footer>${foot}</footer></form>`;
    document.body.append(el);
    el.addEventListener("click", (e) => { if (e.target === el || e.target.closest("[data-hm-x]")) el.remove(); });
    return el;
  }
  function confirmBox(title, text, verb, yes) {
    const el = dialog(title, `<p class="wide">${text}</p>`, `<span class="spacer"></span><button type="button" data-hm-x>Cancel</button><button class="danger-btn">${verb}</button>`);
    el.querySelector(".hm-box").classList.add("small");
    el.querySelector("form").addEventListener("submit", (e) => { e.preventDefault(); el.remove(); yes(); });
    el.querySelector(".danger-btn").focus();
  }
  function moveTo(c) {
    const el = dialog(c.project ? "Change project" : "Add to project", `<label class="hm-f wide"><span>Project</span><select name="p"><option value="">No project</option>${projects.map((p) => `<option value="${p.id}"${p.id === c.project ? " selected" : ""}>${esc(p.name)}</option>`).join("")}</select><small class="sub">The chat then uses that project's instructions, files and Knowledge documents.</small></label>`,
      `<button type="button" class="link" data-newp>New project</button><span class="spacer"></span><button type="button" data-hm-x>Cancel</button><button class="primary">Move</button>`);
    el.querySelector(".hm-box").classList.add("small");
    el.querySelector("[data-newp]").addEventListener("click", () => projectForm(null, c));
    el.querySelector("form").addEventListener("submit", (e) => { e.preventDefault(); c.project = e.target.p.value; save(); el.remove(); draw(); toast(c.project ? `Moved to ${projectOf(c.project).name}.` : "Removed from the project."); });
  }
  function projectForm(p, chatToMove) {
    const edit = !!p;
    p = p || { name: "", desc: "", instructions: "", hub: "", files: [] };
    const el = dialog(edit ? "Edit project" : "New project",
      `<label class="hm-f wide"><span>Name</span><input name="name" maxlength="60" value="${esc(p.name)}" required></label>
       <label class="hm-f wide"><span>What is it for?</span><input name="desc" maxlength="160" value="${esc(p.desc)}" placeholder="One line, shown on the project page"></label>
       <label class="hm-f wide"><span>Instructions</span><textarea name="instructions" rows="4" maxlength="2000" placeholder="How answers in this project should be written, what to focus on">${esc(p.instructions)}</textarea><small class="sub">Used in every chat of this project.</small></label>
       <label class="hm-f wide"><span>Work Hub project</span><select name="hub"><option value="">None</option>${hubProjects().map((h) => `<option value="${h.key}"${h.key === p.hub ? " selected" : ""}>${h.key} ${esc(h.name)}</option>`).join("")}</select><small class="sub">Its tasks and its Knowledge documents become context for these chats.</small></label>
       <small class="field-error wide" hidden></small>`,
      `${edit ? `<button type="button" class="danger-link" data-delp>Delete project</button>` : ""}<span class="spacer"></span><button type="button" data-hm-x>Cancel</button><button class="primary">${edit ? "Save" : "Create project"}</button>`);
    const form = el.querySelector("form");
    form.elements.name.focus();
    el.querySelector("[data-delp]")?.addEventListener("click", () => {
      const n = chats.filter((c) => c.project === p.id).length;
      confirmBox("Delete project?", `"${esc(p.name)}", its instructions and its ${p.files.length} files are deleted.${n ? ` Its ${n} chats are kept and move to Recent.` : ""}`, "Delete project", () => {
        projects = projects.filter((x) => x !== p); chats.forEach((c) => { if (c.project === p.id) c.project = ""; }); if (S.project === p.id) S.project = null; save(); draw(); toast("Project deleted.");
      });
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const v = Object.fromEntries(new FormData(form)), err = form.querySelector(".field-error");
      v.name = v.name.trim();
      if (v.name.length < 2) { err.hidden = false; err.textContent = "Give the project a name."; return form.elements.name.focus(); }
      if (projects.some((x) => x !== p && x.name.toLowerCase() === v.name.toLowerCase())) { err.hidden = false; err.textContent = "A project with this name exists."; return form.elements.name.focus(); }
      if (edit) Object.assign(p, v);
      else { p = { id: uid(), ...v, files: [], created: Date.now() }; projects.push(p); }
      if (chatToMove) chatToMove.project = p.id;
      else if (!edit) { S.project = p.id; S.chat = null; }
      save(); el.remove(); draw(); toast(edit ? "Project saved." : `Project "${p.name}" created. Add files and start a chat.`);
    });
  }
  function kbPicker() {
    const docs = kb(), groups = [...new Set(docs.map((d) => d.project))];
    const el = dialog("Add from Knowledge", `<div class="wide ai-kb">${groups.map((g) => `<fieldset><legend>${esc(g)} ${esc(hubProjects().find((h) => h.key === g)?.name || "")}</legend>${docs.filter((d) => d.project === g).map((d) => `<label class="hm-more"><input type="checkbox" value="${d.id}"${S.attach.some((a) => a.id === d.id) ? " checked" : ""}> <span><b>${esc(d.title)}</b> <small class="sub">${d.kind}, v${d.version}</small></span></label>`).join("")}</fieldset>`).join("") || `<p class="sub">No project documents yet. Add them in Knowledge.</p>`}</div>`,
      `<a href="knowledge.html#projects" class="ai-more">Open Knowledge</a><span class="spacer"></span><button type="button" data-hm-x>Cancel</button><button class="primary">Add to message</button>`);
    el.querySelector("form").addEventListener("submit", (e) => {
      e.preventDefault();
      const ids = [...el.querySelectorAll("input:checked")].map((i) => i.value);
      S.attach = S.attach.filter((a) => !a.kb);
      docs.filter((d) => ids.includes(d.id)).forEach((d) => S.attach.push({ id: d.id, kb: true, name: d.title, project: d.project, kind: d.kind }));
      el.remove(); drawMain(); main.querySelector("textarea").focus();
    });
  }
  // Text files are read so answers can quote them; other files keep their name, type and size here.
  async function readFiles(list) {
    const out = [];
    for (const f of list) {
      if (f.size > 10485760) { toast(`${f.name} is over 10 MB and was not added.`); continue; }
      const text = /\.(txt|md|csv)$/i.test(f.name) ? (await f.text()).slice(0, 100000) : "";
      out.push({ id: uid(), name: f.name, size: f.size, kind: kindOf(f.name), text, added: Date.now() });
    }
    return out;
  }
  function toast(text) {
    document.querySelector(".flow-note")?.remove();
    const n = Object.assign(document.createElement("div"), { className: "flow-note", textContent: text });
    n.setAttribute("role", "status");
    document.body.append(n);
    setTimeout(() => n.remove(), 2800);
  }

  /* ---------- Events ---------- */
  root.addEventListener("click", (e) => {
    const c = (s) => e.target.closest(s);
    if (c("[data-menu]")) { e.stopPropagation(); return menu(c("[data-menu]"), chats.find((x) => x.id === c("[data-menu]").dataset.menu)); }
    if (c("[data-open]")) { S.chat = c("[data-open]").dataset.open; S.attach = []; if (innerWidth <= 860) S.side = false; return draw(); }
    if (c("[data-project]")) { S.project = c("[data-project]").dataset.project; S.chat = null; S.attach = []; if (innerWidth <= 860) S.side = false; return draw(); }
    if (c("[data-new]")) { S.chat = null; S.project = null; S.attach = []; draw(); return main.querySelector("textarea").focus(); }
    if (c("[data-newproject]")) return projectForm();
    if (c("[data-editproject]")) return projectForm(projectOf(c("[data-editproject]").dataset.editproject));
    if (c("[data-moveto]")) return moveTo(chats.find((x) => x.id === c("[data-moveto]").dataset.moveto));
    if (c("[data-ctx]")) { S.ctx = !S.ctx; return draw(); }
    if (c("[data-side]")) { S.side = !S.side; return draw(); }
    if (c("[data-suggest]")) return send(c("[data-suggest]").textContent);
    if (c("[data-rename-top]")) return rename(chat());
    if (c("[data-attach]")) return main.querySelector("[data-file]").click();
    if (c("[data-fromkb]")) return kbPicker();
    if (c("[data-unattach]")) { S.attach.splice(Number(c("[data-unattach]").dataset.unattach), 1); return drawMain(); }
    if (c("[data-addfile]")) return ctx.querySelector("[data-pfile]").click();
    if (c("[data-rmfile]")) {
      const p = projectOf(chat()?.project || S.project), f = p.files.find((x) => x.id === c("[data-rmfile]").dataset.rmfile);
      return confirmBox("Remove file?", `"${esc(f.name)}" is removed from ${esc(p.name)}. Chats already answered keep their sources.`, "Remove", () => { p.files = p.files.filter((x) => x !== f); save(); drawCtx(); });
    }
  });
  root.addEventListener("submit", (e) => {
    if (!e.target.matches("[data-send]")) return;
    e.preventDefault();
    send(e.target.querySelector("textarea").value);
  });
  root.addEventListener("input", (e) => { if (e.target.matches("[data-q]")) { S.q = e.target.value; drawSide(); const i = side.querySelector("[data-q]"); i.focus(); i.setSelectionRange(S.q.length, S.q.length); } });
  root.addEventListener("change", async (e) => {
    if (e.target.matches("[data-scope]")) return drawCtx();
    if (e.target.matches("[data-file]")) {
      const text = main.querySelector("textarea").value;
      S.attach.push(...(await readFiles(e.target.files)));
      drawMain(); const ta = main.querySelector("textarea"); ta.value = text; ta.focus();
    }
    if (e.target.matches("[data-pfile]")) {
      const p = projectOf(chat()?.project || S.project);
      const add = await readFiles(e.target.files);
      p.files.push(...add); save(); drawCtx(); drawSide();
      toast(`${add.length} file${add.length === 1 ? "" : "s"} added to ${p.name}.`);
    }
  });
  // Drop files anywhere on the conversation to attach them.
  main.addEventListener("dragover", (e) => { if ([...e.dataTransfer.types].includes("Files")) { e.preventDefault(); main.classList.add("drop-on"); } });
  main.addEventListener("dragleave", (e) => { if (!main.contains(e.relatedTarget)) main.classList.remove("drop-on"); });
  main.addEventListener("drop", async (e) => {
    e.preventDefault(); main.classList.remove("drop-on");
    if (!e.dataTransfer.files.length) return;
    S.attach.push(...(await readFiles(e.dataTransfer.files)));
    drawMain();
  });
  document.addEventListener("click", (e) => { if (!e.target.closest(".ai-menu, [data-menu]")) closeMenu(); });
  addEventListener("keydown", (e) => {
    if (e.key === "Escape") { closeMenu(); document.querySelector(".hm")?.remove(); }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "o") { e.preventDefault(); root.querySelector("[data-new]").click(); }
  });

  draw();
  fitHeight();
  requestAnimationFrame(fitHeight);
})();
