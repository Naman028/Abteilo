/* Messages, like Microsoft Teams: chats with anyone, team channels, files shared in chats,
   and a secure vault. Kept in this browser: messages in localStorage, files in IndexedDB.
   Vault files are encrypted here (AES-GCM, key from your passphrase) before they are stored,
   so only someone with the passphrase can open them. */
(() => {
  const ME = "Olivia Bina";
  const PEOPLE = {
    "Olivia Bina": ["Company owner", "available"], "Jonas Becker": ["Engineering", "available"], "Lena Weber": ["Engineering lead", "busy"],
    "Sara Koch": ["Finance analyst", "available"], "Mila Hoffmann": ["HR specialist", "away"], "Tim Schulz": ["IT administrator", "available"],
    "Eva Richter": ["Security officer", "offline"],
  };
  const TEAMS = [["Engineering", [["engineering", "General"], ["a17", "A17 Line A retrofit"], ["b04", "B04 Test bench"]]], ["Finance", [["finance", "General"], ["purchases", "Purchases"]]],
    ["Management", [["management", "General"]]], ["People", [["onboarding", "Onboarding"], ["announcements", "Announcements"]]]];
  const ICON = {
    chat: "M4 5h16v11H9l-5 4z", teams: "M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M2.5 20c.5-3.5 3.2-5.5 6.5-5.5s6 2 6.5 5.5M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5c2 .6 3.2 2.5 3.5 5.5",
    files: "M6 3h8l4 4v14H6zM14 3v4h4", vault: "M6 11h12v10H6zM8.5 11V7.5a3.5 3.5 0 0 1 7 0V11M12 15v2", new: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
    clip: "M20 11.5 12.5 19a5 5 0 0 1-7-7L13 4.5a3.3 3.3 0 0 1 4.7 4.7L10.2 16.7a1.7 1.7 0 0 1-2.4-2.4L14.5 7.6", send: "M4 12 20 4l-4 16-4-7z", x: "M6 6l12 12M18 6 6 18",
    down: "M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19h14", lock: "M6 11h12v10H6zM8.5 11V7.5a3.5 3.5 0 0 1 7 0V11", unlock: "M6 11h12v10H6zM8.5 11V7.5a3.5 3.5 0 0 1 6.8-1.2",
    trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13", eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6", back: "M15 5l-7 7 7 7",
    hash: "M5 9h14M5 15h14M10 4 8 20M16 4l-2 16", bot: "M5 8h14v11H5zM12 4v4M9 13h.01M15 13h.01M9.5 16.5h5",
  };
  const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const ini = (n) => n.split(" ").map((w) => w[0]).slice(0, 2).join("");
  const size = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
  const ext = (n) => (n.split(".").pop() || "").toLowerCase();
  const when = (t) => { const d = new Date(t), now = new Date(); return d.toDateString() === now.toDateString() ? d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }); };
  const uid = () => Math.random().toString(36).slice(2, 10);
  const LIMIT = 25 * 1048576;

  /* ---------- Database (IndexedDB) for files ---------- */
  const db = new Promise((done, fail) => {
    const r = indexedDB.open("abteilo", 1);
    r.onupgradeneeded = () => { r.result.createObjectStore("files"); r.result.createObjectStore("vault"); };
    r.onsuccess = () => done(r.result); r.onerror = () => fail(r.error);
  });
  const tx = async (store, mode, fn) => { const d = await db; return new Promise((done, fail) => { const t = d.transaction(store, mode), s = t.objectStore(store), r = fn(s); t.oncomplete = () => done(r?.result); t.onerror = () => fail(t.error); }); };
  const put = (store, key, value) => tx(store, "readwrite", (s) => s.put(value, key));
  const get = (store, key) => tx(store, "readonly", (s) => s.get(key));
  const del = (store, key) => tx(store, "readwrite", (s) => s.delete(key));
  const all = async (store) => { const d = await db; return new Promise((done) => { const out = [], c = d.transaction(store).objectStore(store).openCursor(); c.onsuccess = () => { const cur = c.result; if (!cur) return done(out); out.push({ key: cur.key, ...cur.value }); cur.continue(); }; }); };

  /* ---------- Conversations ---------- */
  const H = 3600e3, now = Date.now();
  const seed = () => {
    const ch = (id, team, name, msgs) => ({ id, kind: "channel", team, name, members: Object.keys(PEOPLE), messages: msgs, read: msgs.length ? msgs.at(-1).at : 0 });
    const m = (from, text, ago) => ({ id: uid(), from, text, at: now - ago, files: [] });
    const list = [
      { id: "dm-jonas", kind: "dm", members: [ME, "Jonas Becker"], messages: [m("Jonas Becker", "Morning Olivia, the torque rig request is in Approvals.", 5 * H), m(ME, "Thanks, I will look at it after lunch.", 4.8 * H), m("Jonas Becker", "Great. The quote is valid until Friday.", 1.2 * H)], read: now - 4 * H },
      { id: "dm-sara", kind: "dm", members: [ME, "Sara Koch"], messages: [m("Sara Koch", "The Q4 budget sheet is updated.", 26 * H)], read: now },
      { id: "grp-q4", kind: "group", name: "Q4 budget", members: [ME, "Sara Koch", "Lena Weber"], messages: [m("Lena Weber", "Can we close the Q4 numbers on Thursday?", 30 * H), m("Sara Koch", "Yes, I will send the final sheet tomorrow.", 29 * H)], read: now },
      ch("engineering", "Engineering", "General", [m("Lena Weber", "Reminder: the test bench is booked all of Wednesday.", 20 * H)]),
      ch("a17", "Engineering", "A17 Line A retrofit", [m("Jonas Becker", "The test rig request is in. A17 still needs the replacement cooling module before the retest.", 7 * H), m("Lena Weber", "Thanks Jonas. Sara, could you look at the purchase request today?", 6.4 * H), m("Sara Koch", "Checking the Q4 budget now; I will record the decision in Approvals.", 2 * H)]),
      ch("b04", "Engineering", "B04 Test bench", []), ch("finance", "Finance", "General", [m("Sara Koch", "Invoices for December are due by the 20th.", 50 * H)]),
      ch("purchases", "Finance", "Purchases", []), ch("management", "Management", "General", []), ch("onboarding", "People", "Onboarding", [m("Mila Hoffmann", "Noah Klein starts on 4 January. Laptop is ordered.", 70 * H)]),
      ch("announcements", "People", "Announcements", [m("Mila Hoffmann", "The office is closed from 24 to 26 December.", 90 * H)]),
    ];
    list.find((c) => c.id === "a17").read = now - 6.5 * H;
    return list;
  };
  let chats;
  try { chats = JSON.parse(localStorage.getItem("chat-v2")) || seed(); } catch { chats = seed(); }
  const save = () => { try { localStorage.setItem("chat-v2", JSON.stringify(chats)); } catch { /* storage full or blocked */ } };
  // Messages a workflow sent (Workflows > Send message) arrive here.
  try {
    const inbox = JSON.parse(localStorage.getItem("chat-inbox") || "[]");
    for (const n of inbox) {
      const chat = n.to.startsWith("#") ? chats.find((c) => c.id === n.to.slice(1)) : dmWith(n.to);
      chat?.messages.push({ id: uid(), from: "Abteilo Workflows", text: n.text, at: n.at || Date.now(), files: [] });
    }
    localStorage.removeItem("chat-inbox");
  } catch { /* storage blocked */ }
  save();
  function dmWith(person) {
    if (person === ME) return null;
    let c = chats.find((x) => x.kind === "dm" && x.members.includes(person));
    if (!c) { c = { id: "dm-" + uid(), kind: "dm", members: [ME, person], messages: [], read: Date.now() }; chats.push(c); }
    return c;
  }
  const title = (c) => (c.kind === "dm" ? c.members.find((p) => p !== ME) : c.kind === "channel" ? `${c.team} / ${c.name}` : c.name || c.members.filter((p) => p !== ME).join(", "));
  const unread = (c) => c.messages.filter((m) => m.at > (c.read || 0) && m.from !== ME).length;
  const avatar = (name, big) => name === "Abteilo Workflows" ? `<span class="tm-av bot${big ? " big" : ""}">${svg(ICON.bot)}</span>` : `<span class="tm-av${big ? " big" : ""}" title="${esc(name)}">${ini(name)}${PEOPLE[name] ? `<i class="pr ${PEOPLE[name][1]}"></i>` : ""}</span>`;
  const chatAv = (c) => c.kind === "dm" ? avatar(title(c)) : c.kind === "channel" ? `<span class="tm-av ch">${svg(ICON.hash)}</span>` : `<span class="tm-av grp">${c.members.filter((p) => p !== ME).slice(0, 2).map((p) => ini(p)[0]).join("")}</span>`;

  /* ---------- Shell ---------- */
  const page = document.querySelector("main .page");
  page.dataset.live = "";
  page.classList.add("tm-page");
  page.innerHTML = `<div class="tm" data-pane="list">
    <nav class="tm-rail" aria-label="Messages sections">${[["chat", "Chat"], ["teams", "Teams"], ["files", "Files"], ["vault", "Vault"]].map(([k, l]) => `<button data-sec="${k}" aria-label="${l}">${svg(ICON[k])}<span>${l}</span><b class="tm-badge" data-badge="${k}"></b></button>`).join("")}</nav>
    <aside class="tm-list"><header><h2></h2><button class="tm-icon" data-newchat title="New chat" aria-label="New chat">${svg(ICON.new)}</button></header>
      <input type="search" class="tm-search" placeholder="Search people and chats" aria-label="Search people and chats"><div class="tm-items"></div></aside>
    <section class="tm-main"></section></div>`;
  const $ = (s) => page.querySelector(s);
  let sec = "chat", current = null, pending = [], vaultKey = null, lockTimer = null;

  function badges() {
    const chatN = chats.filter((c) => c.kind !== "channel").reduce((s, c) => s + unread(c), 0), teamN = chats.filter((c) => c.kind === "channel").reduce((s, c) => s + unread(c), 0);
    $("[data-badge=chat]").textContent = chatN || ""; $("[data-badge=teams]").textContent = teamN || "";
    page.querySelectorAll("[data-sec]").forEach((b) => b.classList.toggle("on", b.dataset.sec === sec));
  }

  /* ---------- Left list ---------- */
  function listPane() {
    const q = $(".tm-search").value.trim().toLowerCase();
    $(".tm-list h2").textContent = { chat: "Chat", teams: "Teams", files: "Files", vault: "Vault" }[sec];
    $("[data-newchat]").hidden = sec !== "chat";
    $(".tm-search").hidden = sec === "vault";
    $(".tm-search").placeholder = sec === "files" ? "Search files" : "Search people and chats";
    const items = $(".tm-items");
    if (sec === "chat") {
      const list = chats.filter((c) => c.kind !== "channel" && (!q || title(c).toLowerCase().includes(q))).sort((a, b) => (b.messages.at(-1)?.at || 0) - (a.messages.at(-1)?.at || 0));
      const people = q ? Object.keys(PEOPLE).filter((p) => p !== ME && p.toLowerCase().includes(q) && !list.some((c) => c.kind === "dm" && c.members.includes(p))) : [];
      items.innerHTML = list.map(row).join("") + (people.length ? `<h4>People</h4>${people.map((p) => `<button class="tm-row" data-person="${esc(p)}">${avatar(p)}<span><b>${esc(p)}</b><small>${esc(PEOPLE[p][0])}. Start a chat</small></span></button>`).join("")}` : "") || `<p class="sub tm-empty">No chats match.</p>`;
    } else if (sec === "teams") {
      items.innerHTML = TEAMS.map(([team, chans]) => `<h4>${esc(team)}</h4>${chans.map(([id]) => chats.find((c) => c.id === id)).filter((c) => c && (!q || title(c).toLowerCase().includes(q))).map(row).join("")}`).join("");
    } else if (sec === "files") {
      items.innerHTML = `<p class="sub tm-empty">Every file shared in your chats and channels. Choose one on the right to open it.</p>`;
    } else {
      items.innerHTML = `<div class="tm-vault-side"><p>${svg(ICON.lock)}<b>Secure vault</b></p><p class="sub">For contracts, salary letters, IDs and anything confidential. Files are encrypted on your device before they are stored, with a key made from your passphrase.</p>
        <p class="sub">Only people with the passphrase can open them. If the passphrase is lost, the files cannot be recovered.</p>
        <p class="sub">Storage: company database. In this static copy, this browser's storage.</p></div>`;
    }
  }
  function row(c) {
    const last = c.messages.at(-1), n = unread(c);
    const preview = last ? `${last.from === ME ? "You: " : c.kind === "dm" ? "" : last.from.split(" ")[0] + ": "}${last.text || (last.files.length ? "Sent a file" : "")}` : c.kind === "channel" ? "No posts yet" : "No messages yet";
    return `<button class="tm-row${current === c ? " sel" : ""}${n ? " is-unread" : ""}" data-chat="${c.id}">${chatAv(c)}<span><b>${esc(c.kind === "channel" ? c.name : title(c))}</b><small>${esc(preview)}</small></span><span class="tm-meta">${last ? when(last.at) : ""}${n ? `<i>${n}</i>` : ""}</span></button>`;
  }

  /* ---------- Conversation ---------- */
  function openChat(c, tab = "chat") {
    current = c; pending = []; $(".tm-main").onclick = null;
    c.read = Date.now(); save();
    $(".tm").dataset.pane = "main";
    const other = c.kind === "dm" ? c.members.find((p) => p !== ME) : null;
    const sub = other ? `${PEOPLE[other][0]}, ${PEOPLE[other][1]}` : c.kind === "channel" ? `${c.members.length} members` : `${c.members.length} people: ${c.members.join(", ")}`;
    $(".tm-main").innerHTML = `<header class="tm-head"><button class="tm-icon tm-back" data-back aria-label="Back to the list">${svg(ICON.back)}</button>${chatAv(c)}<span class="tm-title"><b>${esc(title(c))}</b><small>${esc(sub)}</small></span>
      <nav class="tm-tabs">${["chat", "files"].map((t) => `<button data-ctab="${t}" aria-pressed="${t === tab}">${t === "chat" ? (c.kind === "channel" ? "Posts" : "Chat") : "Files"}</button>`).join("")}</nav></header>
      <div class="tm-body"></div>${tab === "chat" ? `<form class="tm-compose" data-live><div class="tm-pending"></div><div class="tm-compose-row">
        <label class="tm-icon tm-attach" title="Attach files (up to 25 MB each)">${svg(ICON.clip)}<input type="file" multiple data-plain hidden></label>
        <textarea rows="1" placeholder="Type a message${c.kind === "channel" ? " to " + esc(c.name) : ""}" aria-label="Message"></textarea>
        <button class="primary tm-send" aria-label="Send">${svg(ICON.send)}</button></div><small class="sub">Enter to send, Shift and Enter for a new line. Drop files anywhere in the chat.</small></form>` : ""}<div class="tm-drop">Drop files to share them in ${esc(title(c))}</div>`;
    tab === "chat" ? thread() : chatFiles();
    listPane(); badges();
    $(".tm-compose textarea")?.focus();
  }
  function thread() {
    const body = $(".tm-body");
    let lastDay = "", lastFrom = "", lastAt = 0;
    body.innerHTML = current.messages.map((m) => {
      const day = new Date(m.at).toDateString(), head = m.from !== lastFrom || m.at - lastAt > 10 * 60e3 || day !== lastDay;
      const sep = day !== lastDay ? `<div class="tm-day"><span>${new Date(m.at).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}</span></div>` : "";
      lastDay = day; lastFrom = m.from; lastAt = m.at;
      return `${sep}<article class="tm-msg${m.from === ME ? " me" : ""}${head ? "" : " cont"}">${head ? avatar(m.from) : `<span class="tm-av ghost"></span>`}<div>${head ? `<div class="tm-who"><b>${esc(m.from === ME ? "You" : m.from)}</b><span class="sub">${new Date(m.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</span></div>` : ""}
        ${m.text ? `<p>${esc(m.text).replace(/\n/g, "<br>")}</p>` : ""}${m.files.map(fileCard).join("")}</div></article>`;
    }).join("") || `<div class="tm-start">${chatAv(current)}<p><b>${esc(title(current))}</b></p><p class="sub">${current.kind === "channel" ? "No posts yet. Start the conversation." : "This is the start of your conversation."}</p></div>`;
    body.scrollTop = body.scrollHeight;
  }
  const kind = (n) => ({ pdf: "PDF", docx: "Word", doc: "Word", xlsx: "Excel", csv: "CSV", png: "Image", jpg: "Image", jpeg: "Image", txt: "Text", md: "Text", zip: "ZIP" }[ext(n)] || "File");
  const fileCard = (f) => `<div class="tm-file" data-file="${f.id}"><span class="ft ft-${ext(f.name)}">${esc(kind(f.name).slice(0, 4))}</span><span class="fn"><b>${esc(f.name)}</b><small>${size(f.size)}</small></span>
    <span class="tm-file-acts"><button data-fopen="${f.id}" title="Open">${svg(ICON.eye)}</button><button data-fdown="${f.id}" title="Download">${svg(ICON.down)}</button><button data-fvault="${f.id}" title="Save a copy to the vault">${svg(ICON.lock)}</button></span></div>`;
  function chatFiles() {
    const files = current.messages.flatMap((m) => m.files.map((f) => ({ ...f, from: m.from, at: m.at })));
    $(".tm-body").innerHTML = files.length ? `<table class="tm-table"><thead><tr><th>Name</th><th>Shared by</th><th>When</th><th>Size</th><th></th></tr></thead><tbody>${files.reverse().map((f) => `<tr><td><span class="ft ft-${ext(f.name)}">${esc(kind(f.name).slice(0, 4))}</span>${esc(f.name)}</td><td>${esc(f.from === ME ? "You" : f.from)}</td><td>${when(f.at)}</td><td>${size(f.size)}</td><td class="tm-file-acts"><button data-fopen="${f.id}" title="Open">${svg(ICON.eye)}</button><button data-fdown="${f.id}" title="Download">${svg(ICON.down)}</button><button data-fvault="${f.id}" title="Save a copy to the vault">${svg(ICON.lock)}</button></td></tr>`).join("")}</tbody></table>`
      : `<div class="tm-start"><p class="sub">No files shared here yet. Attach one in the chat.</p></div>`;
  }
  function pendingChips() {
    const el = $(".tm-pending");
    if (!el) return;
    el.innerHTML = pending.map((f, i) => `<span class="tm-chip${f.size > LIMIT ? " bad" : ""}"><span class="ft ft-${ext(f.name)}">${esc(kind(f.name).slice(0, 4))}</span><span class="fn"><b>${esc(f.name)}</b><small>${f.size > LIMIT ? "Larger than 25 MB" : size(f.size)}</small></span><button type="button" data-unpend="${i}" aria-label="Remove ${esc(f.name)}">${svg(ICON.x)}</button></span>`).join("");
  }
  async function send() {
    const box = $(".tm-compose textarea"), text = box.value.trim();
    if (!text && !pending.length) return;
    if (pending.some((f) => f.size > LIMIT)) return toast("Remove the files larger than 25 MB first.", true);
    const files = [];
    for (const f of pending) {
      const id = uid();
      await put("files", id, { blob: f, name: f.name, type: f.type, size: f.size, chat: current.id, by: ME, at: Date.now() });
      files.push({ id, name: f.name, size: f.size, type: f.type });
    }
    current.messages.push({ id: uid(), from: ME, text, at: Date.now(), files });
    current.read = Date.now(); pending = []; box.value = ""; box.style.height = "";
    save(); thread(); pendingChips(); listPane();
  }

  /* ---------- New chat: anyone in the company, one person or a group ---------- */
  function newChat() {
    current = null;
    $(".tm").dataset.pane = "main";
    const chosen = new Set();
    const paint = (q = "") => {
      $(".tm-main").innerHTML = `<header class="tm-head"><button class="tm-icon tm-back" data-back aria-label="Back to the list">${svg(ICON.back)}</button><span class="tm-title"><b>New chat</b><small>Choose one person, or several for a group chat</small></span></header>
        <div class="tm-new"><div class="tm-to">To: ${[...chosen].map((p) => `<span class="tm-pill">${esc(p)}<button data-unpick="${esc(p)}" aria-label="Remove ${esc(p)}">${svg(ICON.x)}</button></span>`).join("")}<input type="search" placeholder="Type a name or team" value="${esc(q)}" aria-label="Find people"></div>
        ${chosen.size > 1 ? `<label>Group name (optional)<input class="tm-gname" placeholder="${esc([...chosen].map((p) => p.split(" ")[0]).join(", "))}"></label>` : ""}
        <div class="tm-people">${Object.entries(PEOPLE).filter(([p, [role]]) => p !== ME && `${p} ${role}`.toLowerCase().includes(q.toLowerCase())).map(([p, [role, pr]]) => `<button class="tm-row${chosen.has(p) ? " sel" : ""}" data-pick="${esc(p)}">${avatar(p)}<span><b>${esc(p)}</b><small>${esc(role)}, ${pr}</small></span></button>`).join("")}</div>
        <div class="row"><span class="spacer"></span><button class="primary" data-startchat ${chosen.size ? "" : "disabled"}>Start chat</button></div></div>`;
      const input = $(".tm-to input"); input.focus(); input.setSelectionRange(q.length, q.length);
      input.addEventListener("input", () => paint(input.value));
    };
    $(".tm-main").onclick = (e) => {
      const p = e.target.closest("[data-pick]"), u = e.target.closest("[data-unpick]");
      if (p) { chosen.has(p.dataset.pick) ? chosen.delete(p.dataset.pick) : chosen.add(p.dataset.pick); paint(""); }
      if (u) { chosen.delete(u.dataset.unpick); paint(""); }
      if (e.target.closest("[data-startchat]") && chosen.size) {
        const people = [...chosen];
        let c;
        if (people.length === 1) c = dmWith(people[0]);
        else { c = { id: "grp-" + uid(), kind: "group", name: $(".tm-gname")?.value.trim() || "", members: [ME, ...people], messages: [], read: Date.now() }; chats.push(c); }
        save(); $(".tm-main").onclick = null; sec = "chat"; openChat(c);
      }
    };
    paint();
  }

  /* ---------- Files (all chats) ---------- */
  async function filesPane() {
    current = null;
    $(".tm").dataset.pane = "main";
    const files = (await all("files")).sort((a, b) => b.at - a.at);
    const q = $(".tm-search").value.trim().toLowerCase();
    const shown = files.filter((f) => !q || f.name.toLowerCase().includes(q));
    $(".tm-main").innerHTML = `<header class="tm-head"><button class="tm-icon tm-back" data-back aria-label="Back">${svg(ICON.back)}</button><span class="tm-title"><b>Files</b><small>${files.length} file${files.length === 1 ? "" : "s"} shared in chats, ${size(files.reduce((s, f) => s + f.size, 0))}</small></span></header>
      <div class="tm-body">${shown.length ? `<table class="tm-table"><thead><tr><th>Name</th><th>In</th><th>When</th><th>Size</th><th></th></tr></thead><tbody>${shown.map((f) => { const c = chats.find((x) => x.id === f.chat); return `<tr><td><span class="ft ft-${ext(f.name)}">${esc(kind(f.name).slice(0, 4))}</span>${esc(f.name)}</td><td>${c ? `<button class="link" data-chat="${c.id}">${esc(title(c))}</button>` : "Deleted chat"}</td><td>${when(f.at)}</td><td>${size(f.size)}</td><td class="tm-file-acts"><button data-fopen="${f.key}" title="Open">${svg(ICON.eye)}</button><button data-fdown="${f.key}" title="Download">${svg(ICON.down)}</button><button data-fvault="${f.key}" title="Save a copy to the vault">${svg(ICON.lock)}</button></td></tr>`; }).join("")}</tbody></table>`
        : `<div class="tm-start"><p class="sub">${files.length ? "No files match your search." : "No files yet. Attach a file in any chat and it shows up here."}</p></div>`}</div>`;
  }

  /* ---------- Vault ---------- */
  const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const meta = () => { try { return JSON.parse(localStorage.getItem("vault-meta") || "null"); } catch { return null; } };
  async function derive(pass, salt) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 250000, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  const seal = async (key, data) => { const iv = crypto.getRandomValues(new Uint8Array(12)); return { iv, data: await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data) }; };
  const touch = () => { clearTimeout(lockTimer); lockTimer = setTimeout(() => { vaultKey = null; if (sec === "vault") vaultPane(); toast("The vault locked itself after 5 minutes without use."); }, 5 * 60e3); };
  async function vaultPane(msg = "") {
    current = null;
    $(".tm").dataset.pane = "main";
    const m = meta();
    const head = `<header class="tm-head"><button class="tm-icon tm-back" data-back aria-label="Back">${svg(ICON.back)}</button><span class="tm-av ch">${svg(vaultKey ? ICON.unlock : ICON.lock)}</span><span class="tm-title"><b>Secure vault</b><small>${vaultKey ? "Unlocked. Locks after 5 minutes without use." : "Locked"}</small></span>${vaultKey ? `<button data-vlock>${svg(ICON.lock)}Lock now</button>` : ""}</header>`;
    if (!vaultKey) {
      $(".tm-main").innerHTML = `${head}<form class="tm-vault-gate" data-vgate data-live>${svg(ICON.lock)}<h3>${m ? "Unlock the vault" : "Set up your vault"}</h3>
        <p class="sub">${m ? "Enter your vault passphrase." : "Choose a passphrase of at least 12 characters. It never leaves this device and is not stored anywhere: without it, nobody can open the files, including administrators."}</p>
        <input type="password" name="pass" autocomplete="${m ? "current-password" : "new-password"}" placeholder="Vault passphrase" aria-label="Vault passphrase" required minlength="${m ? 1 : 12}">
        ${m ? "" : `<input type="password" name="again" autocomplete="new-password" placeholder="Type it again" aria-label="Type the passphrase again" required>`}
        <p class="tm-err" role="alert">${esc(msg)}</p><button class="primary">${m ? "Unlock" : "Create vault"}</button></form>`;
      $("[data-vgate] input").focus();
      return;
    }
    touch();
    const files = (await all("vault")).sort((a, b) => b.at - a.at);
    $(".tm-main").innerHTML = `${head}<div class="tm-body tm-vault">
      <form class="tm-vault-up" data-vup data-live><label class="drop-area small">${svg(ICON.lock)}<span><b>Add confidential files</b> or <u>browse</u></span><small>Encrypted before they are stored. Up to 25 MB each.</small><input type="file" multiple data-plain class="drop-input"></label>
        <label>Label<select name="label"><option>Confidential</option><option>Restricted</option><option>Personal data</option><option>Contract</option></select></label></form>
      ${files.length ? `<table class="tm-table"><thead><tr><th>Name</th><th>Label</th><th>Added</th><th>Size</th><th></th></tr></thead><tbody>${files.map((f) => `<tr><td><span class="ft ft-${ext(f.name)}">${esc(kind(f.name).slice(0, 4))}</span>${esc(f.name)}</td><td><span class="tm-label">${esc(f.label)}</span></td><td>${when(f.at)}</td><td>${size(f.size)}</td>
        <td class="tm-file-acts"><button data-vopen="${f.key}" title="Open">${svg(ICON.eye)}</button><button data-vdown="${f.key}" title="Download">${svg(ICON.down)}</button><button data-vdel="${f.key}" title="Delete">${svg(ICON.trash)}</button></td></tr>`).join("")}</tbody></table>`
        : `<div class="tm-start"><p class="sub">The vault is empty. Add files above, or use the lock button on any file in a chat.</p></div>`}</div>`;
  }
  async function toVault(name, type, bytes, label = "Confidential") {
    if (!vaultKey) { sec = "vault"; await vaultPane("Unlock the vault first, then save the file again."); badges(); listPane(); return false; }
    const { iv, data } = await seal(vaultKey, bytes);
    await put("vault", uid(), { name, type, size: bytes.byteLength, label, iv: b64(iv), data, by: ME, at: Date.now() });
    touch();
    return true;
  }
  async function openVault(key) {
    const f = await get("vault", key);
    try {
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(f.iv) }, vaultKey, f.data);
      touch();
      return new File([plain], f.name, { type: f.type });
    } catch { toast("This file could not be decrypted with the current key.", true); return null; }
  }

  /* ---------- Opening and downloading files ---------- */
  function view(file) {
    const url = URL.createObjectURL(file), e = ext(file.name);
    const el = document.createElement("div");
    el.className = "ndv";
    el.dataset.live = "";
    const inner = /^(png|jpe?g|gif|webp|svg)$/.test(e) ? `<img src="${url}" alt="${esc(file.name)}" class="tm-img">` : e === "pdf" ? `<iframe src="${url}" title="${esc(file.name)}"></iframe>`
      : /^(txt|md|csv|json)$/.test(e) ? `<pre class="json tm-text"></pre>` : `<div class="tm-start"><p class="sub">This type cannot be shown here. Download it to open it.</p></div>`;
    el.innerHTML = `<div class="ndv-box tm-viewer"><header><b>${esc(file.name)}</b><span class="sub">${size(file.size)}</span><span class="spacer"></span><a class="btn" href="${url}" download="${esc(file.name)}">Download</a><button data-ndv-x aria-label="Close">${svg(ICON.x)}</button></header><div class="tm-view-body">${inner}</div></div>`;
    document.body.append(el);
    if (/^(txt|md|csv|json)$/.test(e)) file.text().then((t) => { el.querySelector(".tm-text").textContent = t.slice(0, 200000); });
    const close = () => { el.remove(); URL.revokeObjectURL(url); };
    el.addEventListener("click", (ev) => { if (ev.target === el || ev.target.closest("[data-ndv-x]")) close(); });
  }
  function download(file) {
    const url = URL.createObjectURL(file), a = Object.assign(document.createElement("a"), { href: url, download: file.name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  async function chatFile(id) {
    const f = await get("files", id);
    if (!f) { toast("This file is no longer stored here.", true); return null; }
    return new File([f.blob], f.name, { type: f.type });
  }
  function toast(text, bad) {
    document.querySelector(".flow-note")?.remove();
    const n = Object.assign(document.createElement("div"), { className: "flow-note" + (bad ? " bad" : ""), textContent: text });
    n.setAttribute("role", "status");
    document.body.append(n);
    setTimeout(() => n.remove(), 3200);
  }

  /* ---------- Events ---------- */
  function section(s) {
    sec = s; $(".tm-search").value = "";
    listPane(); badges();
    if (s === "files") return filesPane();
    if (s === "vault") return vaultPane();
    const first = chats.filter((c) => (s === "teams") === (c.kind === "channel")).sort((a, b) => (b.messages.at(-1)?.at || 0) - (a.messages.at(-1)?.at || 0))[0];
    if (first && matchMedia("(min-width: 861px)").matches) openChat(first); else { $(".tm").dataset.pane = "list"; $(".tm-main").innerHTML = ""; }
  }
  page.addEventListener("click", async (e) => {
    const c = (s) => e.target.closest(s);
    if (c("[data-sec]")) return section(c("[data-sec]").dataset.sec);
    if (c("[data-chat]")) { const chat = chats.find((x) => x.id === c("[data-chat]").dataset.chat); if (chat.kind === "channel" && sec !== "teams") { sec = "teams"; } else if (chat.kind !== "channel") sec = "chat"; return openChat(chat); }
    if (c("[data-person]")) { const chat = dmWith(c("[data-person]").dataset.person); save(); $(".tm-search").value = ""; return openChat(chat); }
    if (c("[data-newchat]")) return newChat();
    if (c("[data-back]")) { $(".tm").dataset.pane = "list"; return; }
    if (c("[data-ctab]")) return openChat(current, c("[data-ctab]").dataset.ctab);
    if (c("[data-unpend]")) { pending.splice(Number(c("[data-unpend]").dataset.unpend), 1); return pendingChips(); }
    if (c("[data-fopen]")) { const f = await chatFile(c("[data-fopen]").dataset.fopen); return f && view(f); }
    if (c("[data-fdown]")) { const f = await chatFile(c("[data-fdown]").dataset.fdown); return f && download(f); }
    if (c("[data-fvault]")) {
      const f = await chatFile(c("[data-fvault]").dataset.fvault);
      if (f && await toVault(f.name, f.type, await f.arrayBuffer())) toast(`A copy of ${f.name} is in the vault, encrypted.`);
      return;
    }
    if (c("[data-vlock]")) { vaultKey = null; clearTimeout(lockTimer); return vaultPane(); }
    if (c("[data-vopen]")) { const f = await openVault(c("[data-vopen]").dataset.vopen); return f && view(f); }
    if (c("[data-vdown]")) { const f = await openVault(c("[data-vdown]").dataset.vdown); return f && download(f); }
    if (c("[data-vdel]")) {
      const key = c("[data-vdel]").dataset.vdel, f = await get("vault", key);
      if (!confirm(`Delete "${f.name}" from the vault? This cannot be undone.`)) return;
      await del("vault", key); toast("Deleted from the vault."); return vaultPane();
    }
  });
  page.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (e.target.matches(".tm-compose")) return send();
    if (e.target.matches("[data-vgate]")) {
      const pass = e.target.pass.value, m = meta();
      if (!m) {
        if (pass.length < 12) return vaultPane("Use at least 12 characters.");
        if (pass !== e.target.again.value) return vaultPane("The two passphrases are not the same.");
        const salt = crypto.getRandomValues(new Uint8Array(16)), key = await derive(pass, salt), check = await seal(key, new TextEncoder().encode("abteilo-vault"));
        localStorage.setItem("vault-meta", JSON.stringify({ salt: b64(salt), iv: b64(check.iv), check: b64(check.data) }));
        vaultKey = key; toast("Vault created. Keep the passphrase somewhere safe.");
      } else {
        try {
          const key = await derive(pass, unb64(m.salt));
          await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(m.iv) }, key, unb64(m.check));
          vaultKey = key;
        } catch { return vaultPane("That passphrase is not right."); }
      }
      return vaultPane();
    }
  });
  page.addEventListener("change", async (e) => {
    if (e.target.closest(".tm-attach")) { pending.push(...e.target.files); e.target.value = ""; return pendingChips(); }
    if (e.target.closest("[data-vup]") && e.target.files?.length) {
      const label = e.target.closest("form").label.value;
      for (const f of e.target.files) {
        if (f.size > LIMIT) { toast(`${f.name} is larger than 25 MB.`, true); continue; }
        await toVault(f.name, f.type, await f.arrayBuffer(), label);
      }
      toast("Encrypted and stored in the vault.");
      return vaultPane();
    }
  });
  page.addEventListener("keydown", (e) => {
    if (e.target.matches(".tm-compose textarea") && e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  });
  page.addEventListener("input", (e) => {
    if (e.target.matches(".tm-compose textarea")) { e.target.style.height = "auto"; e.target.style.height = `${Math.min(160, e.target.scrollHeight)}px`; }
    if (e.target.matches(".tm-search")) { listPane(); if (sec === "files") filesPane(); }
  });
  // Drop files anywhere in an open chat.
  page.addEventListener("dragover", (e) => { if (!current || !e.dataTransfer.types.includes("Files")) return; e.preventDefault(); $(".tm-main").classList.add("dropping"); });
  page.addEventListener("dragleave", (e) => { if (!$(".tm-main").contains(e.relatedTarget)) $(".tm-main").classList.remove("dropping"); });
  page.addEventListener("drop", (e) => {
    if (!current || !e.dataTransfer.files.length) return;
    e.preventDefault(); $(".tm-main").classList.remove("dropping");
    if (!$(".tm-compose")) openChat(current);
    pending.push(...e.dataTransfer.files); pendingChips();
  });
  addEventListener("paste", (e) => {
    if (!current || !e.target.matches?.(".tm-compose textarea") || !e.clipboardData.files.length) return;
    pending.push(...e.clipboardData.files); pendingChips();
  });

  section(location.hash === "#vault" ? "vault" : location.hash === "#files" ? "files" : "chat");
})();
