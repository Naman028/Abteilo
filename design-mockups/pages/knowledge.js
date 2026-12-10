/* Knowledge: a library per Work Hub project, next to the department libraries.
   Documents added here are what Assistant projects linked to that Work Hub project read.
   Kept in this browser ("kb-docs"); text files are read so answers can quote them. Archived
   documents are kept, never deleted, as in the department libraries. */
(() => {
  const tabs = document.querySelector(".seg[aria-label='Department library']");
  const content = tabs?.nextElementSibling;
  if (!tabs || !content) return;

  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const size = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
  const KIND = { pdf: "PDF", docx: "Word", md: "Markdown", txt: "Text", csv: "CSV", xlsx: "Excel" };
  const ext = (n) => (n.split(".").pop() || "").toLowerCase();
  const VIS = { project: "Project members", department: "Department members", company: "Company: every employee", confidential: "Confidential: department leads" };
  const today = () => new Date().toISOString().slice(0, 10);
  const day = (d) => new Date(d + "T12:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const projects = () => load("hub-projects", null) || [{ key: "A17", name: "Line A retrofit", lead: "Jonas Becker" }, { key: "B04", name: "Test bench automation", lead: "Lena Weber" }, { key: "C09", name: "Supplier portal", lead: "Tim Schulz" }];
  let docs = load("kb-docs", null) || (window.KB_SEED || []).map((d) => ({ ...d }));
  const save = () => { try { localStorage.setItem("kb-docs", JSON.stringify(docs)); return true; } catch { return false; } };

  const S = { on: false, key: "", q: "", archived: false, open: "", file: null };
  const btn = document.createElement("button");
  btn.setAttribute("role", "tab"); btn.dataset.kproj = ""; btn.dataset.live = "";
  btn.innerHTML = `<span class="dept-mark" aria-hidden="true">PR</span>Projects`;
  tabs.append(btn);
  const original = content.innerHTML;

  function activate(key) {
    S.on = true; S.key = key || S.key || projects()[0]?.key || "";
    tabs.querySelectorAll("[role=tab]").forEach((t) => { const on = t === btn; t.classList.toggle("active", on); t.setAttribute("aria-selected", on); });
    history.replaceState(null, "", `#projects=${encodeURIComponent(S.key)}`);
    content.dataset.live = "";
    draw();
  }

  function draw() {
    const ps = projects(), p = ps.find((x) => x.key === S.key);
    const mine = docs.filter((d) => d.project === S.key);
    const shown = mine.filter((d) => !!d.archived === S.archived && (!S.q || d.title.toLowerCase().includes(S.q.toLowerCase())));
    const linked = load("ai-projects", []).filter((a) => a.hub === S.key);
    const open = docs.find((d) => d.id === S.open);
    content.innerHTML = `<div class="kp">
      <nav class="card kp-list" aria-label="Project libraries"><h2>Projects</h2><p class="sub">Every Work Hub project has its own library.</p>
        <ul>${ps.map((x) => `<li><button data-key="${x.key}" class="${x.key === S.key ? "on" : ""}" aria-current="${x.key === S.key}"><span class="pj-key">${esc(x.key)}</span><span><b>${esc(x.name)}</b><small>${docs.filter((d) => d.project === x.key && !d.archived).length} documents</small></span></button></li>`).join("")}</ul>
        <a class="sub" href="work-hub.html#projects">Create a project in Work Hub</a></nav>
      ${p ? `<div class="kp-main">
        <section class="card"><header class="kp-head"><div><h2>${esc(p.key)} ${esc(p.name)}</h2><p class="sub">${p.lead ? `Lead: ${esc(p.lead)}. ` : ""}${linked.length ? `Used by the Assistant in ${linked.map((a) => `<a href="assistant.html?project=${a.id}">${esc(a.name)}</a>`).join(", ")}.` : `No Assistant project uses these yet. <a href="assistant.html">Link one in the Assistant</a>.`}</p></div></header>
          <div class="row kp-tools"><input type="search" placeholder="Filter documents" value="${esc(S.q)}" data-q aria-label="Filter documents"><label class="hm-more"><input type="checkbox" data-arch ${S.archived ? "checked" : ""}> Archived (${mine.filter((d) => d.archived).length})</label></div>
          <div class="table-wrap"><table><thead><tr><th>Title</th><th>Type</th><th>Visibility</th><th>Version</th><th>Updated</th><th><span class="sr-only">Actions</span></th></tr></thead>
          <tbody>${shown.map((d) => `<tr class="${d.id === S.open ? "on" : ""}"><td><button class="row-select" data-open="${d.id}">${esc(d.title)}</button><span class="sub"> ${size(d.size)}</span></td><td>${esc(d.kind)}</td><td><span class="badge department">${esc((VIS[d.vis] || d.vis).split(":")[0])}</span></td><td>v${d.version}</td><td>${day(d.updated)}</td>
            <td class="kp-acts">${d.archived ? `<button data-restore="${d.id}">Restore</button>` : `<button data-ver="${d.id}">New version</button><button data-arch-doc="${d.id}">Archive</button>`}</td></tr>`).join("") || `<tr><td colspan="6" class="sub">${S.archived ? "Nothing archived." : S.q ? "No document matches." : "No documents yet. Add the first one below."}</td></tr>`}</tbody></table></div>
          <input type="file" hidden data-plain data-verfile accept=".txt,.md,.csv,.pdf,.docx,.xlsx"></section>
        ${open ? `<section class="card kp-view"><header class="kp-head"><div><h2>${esc(open.title)}</h2><p class="sub">${esc(open.kind)}, v${open.version}, ${esc(VIS[open.vis] || open.vis)}, updated ${day(open.updated)}</p></div><button class="icon-btn" data-close aria-label="Close">&#x2715;</button></header>
          ${open.text ? `<p class="kp-text">${esc(open.text)}</p>` : `<p class="sub">In the app the extracted text of this ${esc(open.kind)} shows here, with the original file to download.</p>`}</section>` : ""}
        <section class="card"><form class="form kp-up" novalidate><h3>Add a document to ${esc(p.key)}</h3>
          <p class="sub">Text, Markdown and CSV up to 1 MB; PDF, Word and Excel up to 10 MB. Their text is used for search and by the Assistant.</p>
          <label>Title<input name="title" maxlength="120" placeholder="Taken from the file name if empty"></label>
          <label>Who can read it<select name="vis">${Object.entries(VIS).map(([k, v]) => `<option value="${k}"${k === "project" ? " selected" : ""}>${v}</option>`).join("")}</select></label>
          <label class="kp-drop${S.file ? " has" : ""}"><input type="file" data-plain name="file" accept=".txt,.md,.csv,.pdf,.docx,.xlsx" class="drop-input"><span>${S.file ? `<b>${esc(S.file.name)}</b> ${KIND[ext(S.file.name)] || "File"}, ${size(S.file.size)} <u>Change</u>` : `<b>Drop a file here</b> or <u>browse your computer</u>`}</span></label>
          <p class="field-error" hidden></p>
          <div class="row"><span class="spacer"></span><button class="primary">Add document</button></div></form></section>
      </div>` : `<div class="card kp-main"><p class="sub">No Work Hub projects yet. <a href="work-hub.html#projects">Create one</a>.</p></div>`}
    </div>`;
  }

  const limit = (n) => (["txt", "md", "csv"].includes(ext(n)) ? 1048576 : 10485760);
  const problem = (f) => !KIND[ext(f.name)] ? `${ext(f.name).toUpperCase() || "This type"} is not accepted. Use ${Object.keys(KIND).join(", ").toUpperCase()}.` : f.size > limit(f.name) ? `Too large: the limit for this type is ${size(limit(f.name))}.` : !f.size ? "The file is empty." : "";
  const textOf = async (f) => (["txt", "md", "csv"].includes(ext(f.name)) ? (await f.text()).slice(0, 100000) : "");
  function toast(text) {
    document.querySelector(".flow-note")?.remove();
    const n = Object.assign(document.createElement("div"), { className: "flow-note", textContent: text });
    n.setAttribute("role", "status"); document.body.append(n); setTimeout(() => n.remove(), 2800);
  }

  btn.addEventListener("click", () => activate());
  content.addEventListener("click", (e) => {
    if (!S.on) return;
    const c = (s) => e.target.closest(s);
    if (c("[data-key]")) { S.key = c("[data-key]").dataset.key; S.open = ""; S.q = ""; S.file = null; return activate(S.key); }
    if (c("[data-open]")) { S.open = c("[data-open]").dataset.open; return draw(); }
    if (c("[data-close]")) { S.open = ""; return draw(); }
    if (c("[data-arch-doc]")) { const d = docs.find((x) => x.id === c("[data-arch-doc]").dataset.archDoc); d.archived = true; save(); draw(); return toast(`"${d.title}" archived. The Assistant no longer uses it.`); }
    if (c("[data-restore]")) { const d = docs.find((x) => x.id === c("[data-restore]").dataset.restore); d.archived = false; save(); draw(); return toast(`"${d.title}" restored.`); }
    if (c("[data-ver]")) { S.ver = c("[data-ver]").dataset.ver; return content.querySelector("[data-verfile]").click(); }
  });
  content.addEventListener("input", (e) => { if (e.target.matches("[data-q]")) { S.q = e.target.value; draw(); const i = content.querySelector("[data-q]"); i.focus(); i.setSelectionRange(S.q.length, S.q.length); } });
  content.addEventListener("change", async (e) => {
    if (e.target.matches("[data-arch]")) { S.archived = e.target.checked; return draw(); }
    if (e.target.matches("[name=file]")) {
      const f = e.target.files[0], keep = { title: content.querySelector("[name=title]").value, vis: content.querySelector("[name=vis]").value };
      S.file = f || null; draw();
      content.querySelector("[name=title]").value = keep.title; content.querySelector("[name=vis]").value = keep.vis;
      if (f && problem(f)) { const err = content.querySelector(".kp-up .field-error"); err.hidden = false; err.textContent = problem(f); }
    }
    if (e.target.matches("[data-verfile]")) {
      const f = e.target.files[0], d = docs.find((x) => x.id === S.ver);
      if (!f || !d) return;
      if (problem(f)) return toast(problem(f));
      Object.assign(d, { version: d.version + 1, updated: today(), size: f.size, kind: KIND[ext(f.name)], text: await textOf(f) || d.text });
      if (!save()) return toast("This browser's storage is full.");
      S.open = d.id; draw(); toast(`"${d.title}" is now version ${d.version}. Earlier versions stay in its history.`);
    }
  });
  // Dropping a file on the drop area picks it.
  content.addEventListener("dragover", (e) => { if (e.target.closest(".kp-drop")) { e.preventDefault(); e.target.closest(".kp-drop").classList.add("over"); } });
  content.addEventListener("dragleave", (e) => e.target.closest(".kp-drop")?.classList.remove("over"));
  content.addEventListener("drop", (e) => {
    const z = e.target.closest(".kp-drop");
    if (!z || !e.dataTransfer.files.length) return;
    e.preventDefault();
    const input = z.querySelector("input");
    input.files = e.dataTransfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  content.addEventListener("submit", async (e) => {
    if (!S.on) return;
    e.preventDefault();
    const form = e.target, err = form.querySelector(".field-error"), f = S.file;
    const fail = (m) => { err.hidden = false; err.textContent = m; };
    if (!f) return fail("Choose a file to add.");
    if (problem(f)) return fail(problem(f));
    const title = form.title.value.trim() || f.name.replace(/\.[^.]+$/, "");
    if (docs.some((d) => d.project === S.key && !d.archived && d.title.toLowerCase() === title.toLowerCase())) return fail(`${S.key} already has "${title}". Use New version on it instead.`);
    const d = { id: "k" + Date.now().toString(36), project: S.key, title, kind: KIND[ext(f.name)], size: f.size, vis: form.vis.value, version: 1, updated: today(), text: await textOf(f) };
    docs.push(d);
    if (!save()) { docs.pop(); return fail("This browser's storage is full. Archive or remove something first."); }
    S.file = null; S.open = d.id; draw();
    toast(`"${title}" added to ${S.key}. The Assistant can use it now.`);
  });

  // Department tabs go back to the page's own content.
  tabs.addEventListener("click", (e) => {
    const t = e.target.closest("[role=tab]");
    if (!t || t === btn || !S.on) return;
    S.on = false; delete content.dataset.live; content.innerHTML = original;
  }, true);

  const m = location.hash.match(/^#projects(?:=([^&]+))?/);
  if (m) activate(m[1] ? decodeURIComponent(m[1]) : "");
})();
