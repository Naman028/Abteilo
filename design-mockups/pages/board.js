/* Jira-style Work Hub. Sample data, kept in this browser.
   Projects and tasks are created separately, as in Jira: "Create project" sets up a space with its own
   key (tasks are numbered KEY-1, KEY-2, ...), lead, department and board type; "Create task" adds work
   to one of those projects.
   Every list is ranked: highest priority first, then your own order inside a priority
   (drag a card above or below another), which starts out grouped by assignee.
   The timeline is a dated Gantt chart: drag a bar to move it, drag its ends to change dates. */
(() => {
  /* Status workflows, as in Jira: each project has its own statuses (each in a category) and the
     moves allowed between them. The board's columns are the project's statuses, and a card can only
     be dragged to a status its current one leads to. */
  const CATS = { todo: "To do", progress: "In progress", blocked: "Blocked", done: "Done" };
  const WORKFLOWS = {
    software: () => ({ name: "Software workflow", any: false,
      statuses: [{ id: "todo", name: "To do", cat: "todo" }, { id: "in_progress", name: "In progress", cat: "progress" }, { id: "review", name: "In review", cat: "progress" }, { id: "blocked", name: "Blocked", cat: "blocked" }, { id: "done", name: "Done", cat: "done" }],
      moves: { todo: ["in_progress", "blocked"], in_progress: ["review", "blocked", "todo"], review: ["done", "in_progress"], blocked: ["in_progress", "todo"], done: ["in_progress"] } }),
    simple: () => ({ name: "Simple workflow", any: true,
      statuses: [{ id: "todo", name: "To do", cat: "todo" }, { id: "in_progress", name: "In progress", cat: "progress" }, { id: "done", name: "Done", cat: "done" }], moves: {} }),
  };
  const PRI = ["Highest", "High", "Medium", "Low", "Lowest"];
  const PEOPLE = ["Olivia Bina", "Jonas Becker", "Lena Weber", "Sara Koch", "Mila Hoffmann", "Tim Schulz", "Eva Richter"];
  const DEPTS = ["Engineering", "Finance", "Human Resources", "IT & Security"];
  const TYPES = { scrum: ["Scrum", "Plan work in sprints from a backlog. For teams that deliver in cycles."], kanban: ["Kanban", "Work flows across the board continuously. No sprints."] };
  const ACCESS = { department: "Department members", company: "Everyone in the company", private: "Only people you add" };
  const ME = "Olivia Bina";
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const P0 = [
    { key: "A17", name: "Line A retrofit", type: "scrum", lead: "Jonas Becker", dept: "Engineering", access: "department", start: "2026-12-01", target: "2027-01-08", text: "Retrofit Line A with the new clamp design and replacement sensors.", created: "2026-11-02" },
    { key: "B04", name: "Test bench automation", type: "scrum", lead: "Lena Weber", dept: "Engineering", access: "department", start: "2026-12-01", target: "2026-12-18", text: "Automate the nightly test bench runs and their logs.", created: "2026-11-10" },
    { key: "C09", name: "Supplier portal", type: "kanban", lead: "Tim Schulz", dept: "Engineering", access: "company", start: "2027-01-04", target: "2027-01-29", text: "A portal where suppliers upload quotes and certificates.", created: "2026-11-24" },
  ];
  let projects = load("hub-projects", null) || P0;
  projects.forEach((p) => { if (!p.wf) p.wf = WORKFLOWS[p.type === "kanban" ? "simple" : "software"](); });
  const saveProjects = () => { try { localStorage.setItem("hub-projects", JSON.stringify(projects)); } catch { /* storage blocked */ } };
  saveProjects();
  const proj = (k) => projects.find((x) => x.key === k);
  const pname = (k) => proj(k)?.name || "Deleted project";
  const wfOf = (k) => proj(k)?.wf || WORKFLOWS.simple();
  const stOf = (x) => wfOf(x.project).statuses.find((y) => y.id === x.status) || { id: x.status, name: x.status, cat: "todo" };
  const isDone = (x) => stOf(x).cat === "done";
  const isBlocked = (x) => stOf(x).cat === "blocked";
  const nextOf = (x) => { const w = wfOf(x.project); return w.any ? w.statuses.filter((y) => y.id !== x.status).map((y) => y.id) : w.moves[x.status] || []; };
  const canMove = (x, to) => to === x.status || nextOf(x).includes(to);
  const lz = (s) => `<span class="lz ${s.cat}">${esc(s.name)}</span>`;
  const t = (id, project, title, status, who, pri, kind, start, due, sprint, after) => ({ id, num: id, project, title, status, who, pri, kind, start, due, sprint, after: after || null, rank: 0, text: "", comments: [], reporter: ME });
  const SEED = [
    t(1, "A17", "Validate the new clamp design", "blocked", "Jonas Becker", "Highest", "Task", "2026-12-07", "2026-12-15", true),
    t(2, "A17", "Update the risk assessment", "review", "Lena Weber", "High", "Task", "2026-12-09", "2026-12-17", true),
    t(3, "A17", "Order replacement sensors", "todo", "", "Medium", "Story", "2026-12-16", "2026-12-22", true, 1),
    t(4, "B04", "Write the fixture driver", "in_progress", "Jonas Becker", "High", "Story", "2026-12-03", "2026-12-12", true),
    t(5, "B04", "Review the calibration log", "done", "Lena Weber", "Low", "Task", "2026-12-01", "2026-12-04", true),
    t(6, "B04", "Nightly test run fails on Mondays", "todo", "Jonas Becker", "Highest", "Bug", "2026-12-14", "2026-12-18", true, 4),
    t(7, "C09", "Collect supplier requirements", "todo", "Lena Weber", "Medium", "Story", "2027-01-04", "2027-01-08", false),
    t(8, "C09", "Draft the portal data model", "todo", "", "Low", "Task", "2027-01-11", "2027-01-15", false, 7),
    t(9, "A17", "Book the retest slot", "todo", "Lena Weber", "High", "Task", "2026-12-21", "2026-12-23", true, 3),
    t(10, "B04", "Add logging to the test runner", "in_progress", "Tim Schulz", "Medium", "Task", "2026-12-08", "2026-12-16", true),
    t(11, "C09", "Security review of supplier logins", "todo", "Tim Schulz", "High", "Task", "2027-01-11", "2027-01-20", false, 7),
    t(12, "A17", "Write the handover notes", "todo", "Jonas Becker", "Lowest", "Task", "2026-12-28", "2027-01-05", false, 9),
  ];
  // Starting order inside each priority: by assignee, unassigned last.
  const byWho = (a, b) => (a.who || "~").localeCompare(b.who || "~") || a.id - b.id;
  SEED.slice().sort(byWho).forEach((x, i) => { x.rank = i + 1; });

  let tasks;
  try { tasks = JSON.parse(localStorage.getItem("board3")) || SEED; } catch { tasks = SEED; }
  const nextNum = (k) => Math.max(0, ...tasks.filter((x) => x.project === k).map((x) => x.num ?? x.id)) + 1;
  const nextId = () => Math.max(0, ...tasks.map((x) => x.id)) + 1;
  // Tasks a workflow created (Workflows > "Create Work Hub task") arrive here.
  try {
    const inbox = JSON.parse(localStorage.getItem("board-inbox") || "[]");
    for (const n of inbox) {
      const id = Math.max(0, ...tasks.map((x) => x.id)) + 1;
      const pk = proj(n.project) ? n.project : projects[0]?.key;
      if (!pk) continue;
      tasks.push({ ...t(id, pk, n.title || "Task from a workflow", wfOf(pk).statuses[0].id, n.who || "", PRI.includes(n.pri) ? n.pri : "Medium", "Task", today(), n.due || addDays(today(), 5), true), num: nextNum(pk), rank: 0, text: n.text || "", reporter: "Workflow" });
    }
    if (inbox.length) localStorage.removeItem("board-inbox");
  } catch { /* storage blocked */ }
  const save = () => { try { localStorage.setItem("board3", JSON.stringify(tasks)); } catch { /* storage blocked */ } };
  save();

  const page = location.pathname.split("/").pop();
  const VIEWS = ["projects", "board", "backlog", "list", "timeline"];
  const start = page.includes("timeline") ? "timeline" : page.includes("project") ? "projects" : location.hash.slice(1);
  const f = { view: VIEWS.includes(start) ? start : "board", q: "", project: "", who: "", lanes: "none", scale: "day" };
  const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const ini = (n) => (n ? n.split(" ").map((w) => w[0]).join("") : "?");
  const av = (n) => `<span class="avatar${n ? "" : " none"}" title="${esc(n || "Unassigned")}">${ini(n)}</span>`;
  const key = (x) => `${x.project}-${x.num ?? x.id}`;
  const date = (d) => (d ? new Date(d + "T12:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "No date");
  const opts = (list, cur) => list.map(([v, l]) => `<option value="${v}"${v === cur ? " selected" : ""}>${esc(l)}</option>`).join("");
  const order = (a, b) => PRI.indexOf(a.pri) - PRI.indexOf(b.pri) || a.rank - b.rank || a.id - b.id;
  const shown = () => tasks.filter((x) => (!f.project || x.project === f.project) && (!f.who || x.who === f.who) && (!f.q || `${key(x)} ${x.title} ${x.who}`.toLowerCase().includes(f.q.toLowerCase()))).sort(order);
  const ARROW = { Highest: "M6 13l6-6 6 6M6 19l6-6 6 6", High: "M6 15l6-6 6 6", Medium: "M6 10h12M6 15h12", Low: "M6 9l6 6 6-6", Lowest: "M6 5l6 6 6-6M6 11l6 6 6-6" };
  const pri = (p) => `<span class="pri ${p}" title="${p} priority"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ARROW[p]}"/></svg>${p}</span>`;

  // Dates as whole days.
  function today() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
  function addDays(s, n) { const d = new Date(s + "T00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  const dayNo = (s) => Math.round(Date.parse(s + "T00:00Z") / 864e5);
  const fromNo = (n) => new Date(n * 864e5).toISOString().slice(0, 10);

  const ticket = (x) => `<div class="ticket" draggable="true" tabindex="0" data-id="${x.id}"><p>${esc(x.title)}</p><footer><span class="kind ${x.kind}" title="${x.kind}"></span>${key(x)}${pri(x.pri)}<span class="${!isDone(x) && x.due < today() ? "late" : ""}">${date(x.due)}</span>${av(x.who)}</footer></div>`;
  const line = (x) => `<div class="line" draggable="true" tabindex="0" data-id="${x.id}"><span class="kind ${x.kind}"></span><span class="sub">${key(x)}</span><span>${esc(x.title)}</span>${lz(stOf(x))}${pri(x.pri)}${av(x.who)}</div>`;
  // Columns: the chosen project's statuses, or every status in use across the shown projects.
  const columns = () => {
    const ps = f.project ? [proj(f.project)] : projects;
    const out = [];
    for (const p of ps) for (const st of p.wf.statuses) if (!out.some((o) => o.id === st.id)) out.push(st);
    return out;
  };
  const lanes = (list) => `<div class="kanban" style="--cols:${columns().length}">${columns().map(({ id: s, name: label, cat }) => {
    const l = list.filter((x) => x.status === s);
    return `<section class="lane ${cat}" data-drop="status:${s}"><h3><i class="lz-dot ${cat}"></i>${esc(label)}<span>${l.length}</span></h3><div class="lane-body">${l.map(ticket).join("")}</div><button class="quick" data-new="${s}">+ Add task</button></section>`;
  }).join("")}</div>`;

  const views = {
    projects: projectList,
    board: (all) => {
      const list = all.filter((x) => x.sprint);
      const p = f.project && proj(f.project);
      if (p && !tasks.some((x) => x.project === p.key)) return `<div class="hub-empty"><h3>${esc(p.name)} has no tasks yet</h3><p class="sub">Add the first piece of work. Its key will be ${p.key}-1.</p><button class="primary" data-create>Create task</button></div>`;
      if (f.lanes !== "who") return lanes(list);
      const groups = [...PEOPLE.filter((p) => list.some((x) => x.who === p)), ""].map((p) => [p, list.filter((x) => x.who === p)]).filter(([, l]) => l.length);
      return `<div class="swim">${groups.map(([p, l]) => `<section class="swim-row"><h3>${av(p)}${esc(p || "Unassigned")}<span class="sub">${l.length} tasks</span></h3>${lanes(l)}</section>`).join("")}</div>`;
    },
    backlog: (list) => [["Sprint 24, 7 to 18 December", true], ["Backlog", false]].map(([name, s]) => {
      const l = list.filter((x) => x.sprint === s);
      return `<section class="sprint" data-drop="sprint:${s}"><h3>${name} <span class="sub">${l.length} tasks</span></h3>${l.map(line).join("") || `<p class="sub" style="padding:12px 14px">Drag tasks here.</p>`}</section>`;
    }).join(""),
    list: (list) => `<section class="sprint"><div class="line head"><span></span><span>Key</span><span>Task</span><span>Status</span><span>Priority</span><span></span></div>${list.map(line).join("")}</section>`,
    timeline: gantt,
  };

  /* Gantt chart */
  const PX = { day: 36, week: 16, month: 6 };
  function gantt(list) {
    const now = today();
    const starts = list.map((x) => dayNo(x.start || x.due)), ends = list.map((x) => dayNo(x.due));
    const first = Math.min(dayNo("2026-12-01"), dayNo(now) - 3, ...starts) - 2;
    const last = Math.max(dayNo("2027-01-31"), dayNo(now) + 14, ...ends) + 4;
    const px = PX[f.scale], width = (last - first + 1) * px;
    const x0 = (s) => (dayNo(s) - first) * px;
    const days = Array.from({ length: last - first + 1 }, (_, i) => new Date((first + i) * 864e5));
    // Header: months on top, then days or week numbers.
    // Each month is one block whose name stays in view while you scroll sideways.
    const spans = [];
    days.forEach((d, i) => {
      const m = d.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
      if (spans.at(-1)?.m === m) spans.at(-1).n++; else spans.push({ m, i, n: 1 });
    });
    const months = spans.map((s) => `<span style="left:${s.i * px}px;width:${s.n * px}px"><em>${s.m}</em></span>`).join("");
    const week = (d) => { const t = new Date(d); t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7)); return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7); };
    const ticks = days.map((d, i) => {
      const wd = d.getUTCDay();
      if (f.scale === "day") return `<span class="${wd === 0 || wd === 6 ? "we" : ""}" style="left:${i * px}px;width:${px}px"><b>${d.getUTCDate()}</b>${"SMTWTFS"[wd]}</span>`;
      if (wd === 1) return `<span style="left:${i * px}px;width:${7 * px}px"><b>${f.scale === "week" ? `W${week(d)}` : d.getUTCDate()}</b>${f.scale === "week" ? d.getUTCDate() + " " + d.toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" }) : ""}</span>`;
      return "";
    }).join("");
    const weekends = days.map((d, i) => (d.getUTCDay() === 6 ? `<i style="left:${i * px}px;width:${2 * px}px"></i>` : "")).join("");
    // Rows: one per project with a summary bar, then its tasks.
    const rows = [];
    for (const p of projects.map((x) => x.key)) {
      const l = list.filter((x) => x.project === p).sort((a, b) => a.start.localeCompare(b.start) || order(a, b));
      if (!l.length) continue;
      const s = l.map((x) => x.start).sort()[0], e = l.map((x) => x.due).sort().pop();
      const done = l.filter(isDone).length;
      rows.push(`<div class="gx-row gx-proj"><div class="gx-label"><b>${p}</b> ${esc(pname(p))}<span class="sub">${done}/${l.length} done</span></div><div class="gx-track"><span class="gx-sum" style="left:${x0(s)}px;width:${x0(addDays(e, 1)) - x0(s)}px" title="${date(s)} to ${date(e)}"></span></div></div>`);
      for (const x of l) {
        const late = !isDone(x) && x.due < now;
        rows.push(`<div class="gx-row" data-row="${x.id}"><div class="gx-label" data-id="${x.id}" tabindex="0"><span class="kind ${x.kind}"></span><span class="gx-name">${esc(x.title)}<small>${key(x)}, ${date(x.start)} to ${date(x.due)}</small></span>${av(x.who)}</div>
          <div class="gx-track"><div class="gx-bar ${{ progress: "in_progress" }[stOf(x).cat] || stOf(x).cat}${late ? " late" : ""}" data-bar="${x.id}" style="left:${x0(x.start)}px;width:${Math.max(px, x0(addDays(x.due, 1)) - x0(x.start))}px" title="${esc(x.title)}: ${date(x.start)} to ${date(x.due)}${late ? " (overdue)" : ""}">
            <span class="gx-h l" data-edge="start"></span><span class="gx-t">${esc(x.title)}</span><span class="gx-h r" data-edge="due"></span></div></div></div>`);
      }
    }
    const todayX = x0(now) + px / 2;
    return `<div class="gx-bar-tools"><span class="sub">Drag a bar to move it, drag its ends to change the start or due date. Arrows show what has to finish first.</span><span class="spacer"></span>
        <div class="seg">${["day", "week", "month"].map((s) => `<button data-scale="${s}" aria-pressed="${f.scale === s}">${s[0].toUpperCase() + s.slice(1)}s</button>`).join("")}</div><button data-today>Today</button></div>
      <div class="gx" style="--px:${px}px"><div class="gx-in" style="width:${width + 280}px">
        <div class="gx-row gx-head"><div class="gx-label">Task</div><div class="gx-track"><div class="gx-months">${months}</div><div class="gx-days ${f.scale}">${ticks}</div></div></div>
        <div class="gx-body"><div class="gx-bg" style="width:${width}px">${weekends}<b class="gx-today" style="left:${todayX}px"><span>Today, ${date(now)}</span></b></div><svg class="gx-links" width="${width}"></svg>${rows.join("")}</div>
      </div></div>`;
  }
  function links() {
    const svg = root.querySelector(".gx-links");
    if (!svg) return;
    const body = root.querySelector(".gx-body"), b = body.getBoundingClientRect();
    svg.setAttribute("height", body.scrollHeight);
    svg.innerHTML = `<defs><marker id="ah" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z"/></marker></defs>` + tasks.filter((x) => x.after).map((x) => {
      const from = root.querySelector(`[data-bar="${x.after}"]`), to = root.querySelector(`[data-bar="${x.id}"]`);
      if (!from || !to) return "";
      const r1 = from.getBoundingClientRect(), r2 = to.getBoundingClientRect(), off = root.querySelector(".gx-body .gx-label")?.offsetWidth || 280;
      const x1 = r1.right - b.left - off, y1 = r1.top + r1.height / 2 - b.top, x2 = r2.left - b.left - off, y2 = r2.top + r2.height / 2 - b.top;
      const mid = Math.max(x1 + 10, Math.min(x2 - 10, x1 + 14));
      return `<path d="M${x1} ${y1}H${mid}V${y2}H${x2 - 2}" marker-end="url(#ah)"/>`;
    }).join("");
  }

  /* Projects directory */
  function projectList() {
    const q = f.q.toLowerCase();
    const list = projects.filter((p) => !q || `${p.key} ${p.name} ${p.lead} ${p.dept}`.toLowerCase().includes(q));
    if (!projects.length) return `<div class="hub-empty"><h3>No projects yet</h3><p class="sub">A project holds related tasks, with its own key, lead and board.</p><button class="primary" data-newproj>Create project</button></div>`;
    const rows = list.map((p) => {
      const l = tasks.filter((x) => x.project === p.key), done = l.filter(isDone).length, blocked = l.filter(isBlocked).length;
      const pct = l.length ? Math.round((done / l.length) * 100) : 0;
      const st = !l.length ? ["Not started", ""] : done === l.length ? ["Done", "green"] : blocked ? ["Blocked", "amber"] : ["On track", "green"];
      return `<tr><td><button class="cell-link pj-name" data-openproj="${p.key}"><span class="pj-key">${p.key}</span><span><b>${esc(p.name)}</b><small>${TYPES[p.type]?.[0] || "Scrum"} project, ${esc(p.dept)}</small></span></button></td>
        <td>${av(p.lead)} <span class="pj-lead">${esc(p.lead)}</span></td><td><span class="status ${st[1]}"><span class="dot" aria-hidden="true"></span>${st[0]}</span></td>
        <td><span class="pj-progress" title="${done} of ${l.length} done"><i style="width:${pct}%"></i></span><span class="sub">${done}/${l.length}</span></td>
        <td class="num">${l.length - done}</td><td class="num">${blocked}</td><td class="sub">${p.target ? date(p.target) : "No date"}</td>
        <td class="pj-acts"><button data-create="${p.key}" title="Create a task in ${p.key}">Add task</button><button data-wf="${p.key}" title="Statuses and allowed moves">Workflow</button><button data-editproj="${p.key}">Details</button></td></tr>`;
    }).join("");
    return `<div class="table-wrap panel-table"><table class="pj-table"><thead><tr><th>Project</th><th>Lead</th><th>Status</th><th>Progress</th><th class="num">Open</th><th class="num">Blocked</th><th>Target</th><th><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>${rows || `<tr><td colspan="8" class="sub">No project matches "${esc(f.q)}".</td></tr>`}</tbody></table></div>`;
  }

  /* Dialogs: Create project and Create task are separate, like Jira. */
  function modal(title, sub, body, foot) {
    document.querySelector(".hm")?.remove();
    const el = document.createElement("div");
    el.className = "hm";
    el.dataset.live = "";
    el.innerHTML = `<form class="hm-box" role="dialog" aria-modal="true" aria-label="${esc(title)}" novalidate><header><div><h2>${esc(title)}</h2><p class="sub">${sub}</p></div><button type="button" class="icon-btn" data-hm-x aria-label="Close">&#x2715;</button></header>
      <div class="hm-body">${body}</div><footer>${foot}</footer></form>`;
    document.body.append(el);
    el.addEventListener("click", (e) => { if (e.target === el || e.target.closest("[data-hm-x]")) el.remove(); });
    return el;
  }
  const field = (label, control, hint = "", wide = false) => `<label class="hm-f${wide ? " wide" : ""}"><span>${label}</span>${control}${hint ? `<small class="sub">${hint}</small>` : ""}<small class="field-error" hidden></small></label>`;
  function fail(el, name, msg) {
    const c = el.querySelector(`[name="${name}"]`), box = c.closest(".hm-f").querySelector(".field-error");
    c.setAttribute("aria-invalid", "true"); box.hidden = false; box.textContent = msg;
    return c;
  }
  function clearErrors(el) { el.querySelectorAll("[aria-invalid]").forEach((c) => c.removeAttribute("aria-invalid")); el.querySelectorAll(".field-error").forEach((b) => { b.hidden = true; }); }
  // Key from the name: initials of up to four words, or the first three letters.
  const suggestKey = (n) => {
    const w = n.toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
    let k = w.length > 1 ? w.slice(0, 4).map((x) => x[0]).join("") : (w[0] || "").slice(0, 3);
    k = k.replace(/^[0-9]+/, "");
    if (!k) return "";
    let out = k, i = 2;
    while (proj(out)) out = k + i++;
    return out;
  };

  function projectForm(p) {
    const edit = !!p, used = edit && tasks.some((x) => x.project === p.key);
    p = p || { key: "", name: "", type: "scrum", lead: ME, dept: "Engineering", access: "department", start: today(), target: "", text: "" };
    const el = modal(edit ? `${p.key} ${p.name}` : "Create project", edit ? "Project details" : "A project holds related tasks. It gets its own key, lead and board.",
      `${edit ? "" : `<fieldset class="hm-types wide"><legend>Board type</legend>${Object.entries(TYPES).map(([k, [n, d]]) => `<label class="hm-type"><input type="radio" name="type" value="${k}"${p.type === k ? " checked" : ""}><b>${n}</b><span class="sub">${d}</span></label>`).join("")}</fieldset>`}
       ${field("Name", `<input name="name" maxlength="60" value="${esc(p.name)}" autocomplete="off" required>`, "", true)}
       ${field("Key", `<input name="key" maxlength="6" value="${esc(p.key)}" autocomplete="off"${used ? " readonly" : ""} required>`, used ? "Fixed, because tasks already use it." : "Task keys start with it, like KEY-1. 2 to 6 letters or digits.")}
       ${field("Project lead", `<select name="lead">${opts(PEOPLE.map((x) => [x, x]), p.lead)}</select>`)}
       ${field("Department", `<select name="dept">${opts(DEPTS.map((x) => [x, x]), p.dept)}</select>`)}
       ${field("Who can see it", `<select name="access">${opts(Object.entries(ACCESS), p.access)}</select>`)}
       ${field("Start date", `<input type="date" name="start" value="${p.start || ""}">`)}
       ${field("Target date", `<input type="date" name="target" value="${p.target || ""}">`)}
       ${edit ? field("Board type", `<select name="type">${opts(Object.entries(TYPES).map(([k, [n]]) => [k, n]), p.type)}</select>`) : ""}
       ${field("Description", `<textarea name="text" rows="3" placeholder="What is this project for?">${esc(p.text)}</textarea>`, "", true)}`,
      `${edit ? `<button type="button" class="danger-link" data-delproj>Delete project</button>` : ""}<span class="spacer"></span><button type="button" data-hm-x>Cancel</button><button class="primary">${edit ? "Save changes" : "Create project"}</button>`);
    const form = el.querySelector("form"), nameIn = form.elements.name, keyIn = form.elements.key;
    let keyTouched = edit;
    nameIn.addEventListener("input", () => { if (!keyTouched) keyIn.value = suggestKey(nameIn.value); });
    keyIn.addEventListener("input", () => { keyTouched = true; keyIn.value = keyIn.value.toUpperCase().replace(/[^A-Z0-9]/g, ""); });
    nameIn.focus();
    el.querySelector("[data-delproj]")?.addEventListener("click", () => {
      const n = tasks.filter((x) => x.project === p.key).length;
      if (!confirm(n ? `Delete ${p.key} ${p.name} and its ${n} tasks? This cannot be undone.` : `Delete ${p.key} ${p.name}?`)) return;
      projects = projects.filter((x) => x !== p); tasks = tasks.filter((x) => x.project !== p.key);
      saveProjects(); save(); el.remove(); draw(); toast(`${p.key} deleted.`);
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault(); clearErrors(form);
      const v = Object.fromEntries(new FormData(form));
      v.name = v.name.trim(); v.key = (v.key || p.key).trim();
      let bad = null;
      if (v.name.length < 2) bad ??= fail(form, "name", "Give the project a name of at least 2 characters.");
      else if (projects.some((x) => x !== p && x.name.toLowerCase() === v.name.toLowerCase())) bad ??= fail(form, "name", "A project with this name already exists.");
      if (!/^[A-Z][A-Z0-9]{1,5}$/.test(v.key)) bad ??= fail(form, "key", "Use 2 to 6 capital letters or digits, starting with a letter.");
      else if (projects.some((x) => x !== p && x.key === v.key)) bad ??= fail(form, "key", `${v.key} is already used by ${pname(v.key)}.`);
      if (v.start && v.target && v.target < v.start) bad ??= fail(form, "target", "The target date is before the start date.");
      if (bad) return bad.focus();
      if (edit) {
        const old = p.key;
        Object.assign(p, v);
        if (old !== p.key) tasks.forEach((x) => { if (x.project === old) x.project = p.key; });
        saveProjects(); save(); el.remove(); draw(); return toast(`${p.key} saved.`);
      }
      projects.push({ ...v, type: v.type || "scrum", created: today() });
      saveProjects(); el.remove();
      f.project = v.key; f.view = "board"; f.q = ""; root.querySelector("#hq").value = ""; history.replaceState(null, "", "#board");
      draw(); toast(`Project ${v.key} created. Add its first task.`);
    });
  }

  function taskForm(pre = {}) {
    if (!projects.length) { toast("Create a project first. Tasks always belong to a project."); return projectForm(); }
    const p0 = proj(pre.project) ? pre.project : projects[0].key;
    const el = modal("Create task", `Reporter: ${ME}. Press C anywhere in Work Hub to open this.`,
      `${field("Project", `<select name="project">${opts(projects.map((p) => [p.key, `${p.key} ${p.name}`]), p0)}</select>`)}
       ${field("Type", `<div class="seg hm-kind">${["Task", "Story", "Bug"].map((k) => `<label><input type="radio" name="kind" value="${k}"${k === "Task" ? " checked" : ""}><span class="kind ${k}"></span>${k}</label>`).join("")}</div>`)}
       ${field("Summary", `<input name="title" maxlength="120" autocomplete="off" placeholder="What needs to be done?" required>`, "", true)}
       ${field("Description", `<textarea name="text" rows="3" placeholder="Details, links, acceptance criteria"></textarea>`, "", true)}
       ${field("Status", `<select name="status"></select>`)}
       ${field("Priority", `<select name="pri">${opts(PRI.map((x) => [x, x]), "Medium")}</select>`)}
       ${field("Assignee", `<select name="who">${opts([["", "Unassigned"], ...PEOPLE.map((x) => [x, x])], pre.who || "")}</select>`)}
       ${field("Sprint", `<select name="sprint"></select>`)}
       ${field("Start date", `<input type="date" name="start" value="${today()}">`)}
       ${field("Due date", `<input type="date" name="due" value="${addDays(today(), 4)}">`)}
       ${field("Starts after", `<select name="after"></select>`, "Shown as an arrow on the timeline.", true)}`,
      `<label class="hm-more"><input type="checkbox" name="more"> Create another</label><span class="spacer"></span><button type="button" data-hm-x>Cancel</button><button class="primary">Create</button>`);
    const form = el.querySelector("form");
    const sync = () => {
      const k = form.elements.project.value, p = proj(k);
      const sp = form.elements.sprint, kanban = p.type === "kanban", cur = form.elements.status.value || pre.status;
      form.elements.status.innerHTML = opts(p.wf.statuses.map((y) => [y.id, y.name]), p.wf.statuses.some((y) => y.id === cur) ? cur : p.wf.statuses[0].id);
      sp.innerHTML = kanban ? `<option value="true">On the board (Kanban, no sprints)</option>` : opts([["true", "Sprint 24, 7 to 18 December"], ["false", "Backlog"]], "true");
      sp.disabled = kanban;
      form.elements.after.innerHTML = opts([["", "Nothing"], ...tasks.filter((x) => x.project === k).sort(order).map((x) => [String(x.id), `${key(x)} ${x.title}`])], "");
      el.querySelector(".hm-box h2").textContent = `Create task in ${k}`;
    };
    form.elements.project.addEventListener("change", sync);
    sync();
    form.elements.title.focus();
    form.addEventListener("submit", (e) => {
      e.preventDefault(); clearErrors(form);
      const v = Object.fromEntries(new FormData(form));
      v.title = (v.title || "").trim();
      let bad = null;
      if (!v.title) bad ??= fail(form, "title", "Write a short summary of the task.");
      if (!v.start) bad ??= fail(form, "start", "Pick a start date.");
      if (!v.due) bad ??= fail(form, "due", "Pick a due date.");
      else if (v.start && v.due < v.start) bad ??= fail(form, "due", "The due date is before the start date.");
      if (bad) return bad.focus();
      const id = nextId(), x = { ...t(id, v.project, v.title, v.status, v.who, v.pri, v.kind, v.start, v.due, proj(v.project).type === "kanban" || v.sprint !== "false", Number(v.after) || null),
        num: nextNum(v.project), text: v.text || "", rank: Math.max(0, ...tasks.map((y) => y.rank)) + 1 };
      tasks.push(x); save();
      if (f.project && f.project !== v.project) f.project = v.project;
      if (f.view === "projects" && !v.more) { f.view = "board"; f.project = v.project; history.replaceState(null, "", "#board"); }
      draw();
      toast(`${key(x)} created${x.sprint ? "" : " in the backlog"}.`);
      if (v.more) { form.elements.title.value = ""; form.elements.text.value = ""; sync(); return form.elements.title.focus(); }
      el.remove();
      const card = root.querySelector(`[data-id="${id}"]`);
      if (card) { card.scrollIntoView({ block: "nearest" }); card.classList.add("flash"); }
    });
  }

  /* Workflow editor: statuses with a category, and which moves are allowed. */
  function workflowForm(p) {
    if (!p) return;
    let w = JSON.parse(JSON.stringify(p.wf));
    const count = (id) => tasks.filter((x) => x.project === p.key && x.status === id).length;
    const el = modal(`Workflow for ${p.key}`, `${esc(p.name)}. Statuses become the board's columns, in this order. A task can only move along the arrows you allow.`, "", "");
    const form = el.querySelector("form");
    el.querySelector(".hm-box").classList.add("wide");
    const body = el.querySelector(".hm-body"), foot = el.querySelector("footer");
    foot.innerHTML = `<button type="button" data-reset>Reset to default</button><span class="spacer"></span><button type="button" data-hm-x>Cancel</button><button class="primary">Save workflow</button>`;
    const render = () => {
      const S = w.statuses, nm = (id) => S.find((y) => y.id === id)?.name || "?";
      body.innerHTML = `${field("Workflow name", `<input name="wfname" maxlength="40" value="${esc(w.name)}">`, "", true)}
        <div class="wide"><h3 class="hm-h">Statuses</h3><ol class="wfe-list">${S.map((st, i) => `<li data-i="${i}">
          <span class="wfe-ord"><button type="button" data-up="${i}" ${i ? "" : "disabled"} aria-label="Move ${esc(st.name)} up">&#x2191;</button><button type="button" data-down="${i}" ${i < S.length - 1 ? "" : "disabled"} aria-label="Move ${esc(st.name)} down">&#x2193;</button></span>
          <input data-name="${i}" value="${esc(st.name)}" maxlength="24" aria-label="Status name">
          <select data-cat="${i}" aria-label="Category of ${esc(st.name)}">${opts(Object.entries(CATS), st.cat)}</select>
          <span class="sub wfe-n">${count(st.id)} tasks</span>
          <button type="button" class="icon-btn" data-rm="${i}" ${count(st.id) || S.length <= 2 ? "disabled" : ""} title="${count(st.id) ? "Move its tasks to another status first" : S.length <= 2 ? "A workflow needs at least two statuses" : "Remove"}" aria-label="Remove ${esc(st.name)}">&#x2715;</button></li>`).join("")}</ol>
          <button type="button" data-addst>+ Add status</button>
          <p class="sub wfe-cats">${Object.entries(CATS).map(([k, v]) => `<span class="lz ${k}">${v}</span>`).join(" ")} Categories colour the status and drive the counts: Done closes a task, Blocked marks it as stuck.</p></div>
        <div class="wide"><h3 class="hm-h">Allowed moves</h3>
          <label class="hm-more"><input type="checkbox" data-any ${w.any ? "checked" : ""}> Any status can move to any other</label>
          ${w.any ? "" : `<div class="wfe-grid" role="table" style="--n:${S.length}"><span role="columnheader" class="sub">From \\ To</span>${S.map((t) => `<span role="columnheader">${esc(t.name)}</span>`).join("")}
            ${S.map((a) => `<span role="rowheader">${esc(a.name)}</span>${S.map((b) => a.id === b.id ? `<span class="wfe-self">&#x2014;</span>` : `<label class="wfe-cell"><input type="checkbox" data-mv="${a.id}>${b.id}" ${(w.moves[a.id] || []).includes(b.id) ? "checked" : ""} aria-label="${esc(a.name)} to ${esc(b.name)}"></label>`).join("")}`).join("")}</div>`}
          <ul class="wfe-sum">${S.map((a) => `<li>${lz(a)} <span aria-hidden="true">&#x2192;</span> ${(w.any ? S.filter((b) => b.id !== a.id).map((b) => b.id) : w.moves[a.id] || []).map((id) => lz(S.find((y) => y.id === id) || { name: "?", cat: "todo" })).join(" ") || `<span class="sub">nowhere (a dead end)</span>`}</li>`).join("")}</ul></div>
        <p class="field-error wide" data-wferr hidden></p>`;
    };
    render();
    const sync = () => { const n = body.querySelector("[name=wfname]"); if (n) w.name = n.value; body.querySelectorAll("[data-name]").forEach((i) => { w.statuses[i.dataset.name].name = i.value; }); };
    body.addEventListener("input", sync);
    body.addEventListener("change", (e) => {
      const c = e.target;
      if (c.dataset.cat) { w.statuses[c.dataset.cat].cat = c.value; return render(); }
      if (c.matches("[data-any]")) { sync(); w.any = c.checked; if (!w.any && !Object.keys(w.moves).length) w.statuses.forEach((a, i) => { w.moves[a.id] = w.statuses.filter((b, j) => Math.abs(i - j) === 1).map((b) => b.id); }); return render(); }
      if (c.dataset.mv) { const [a, b] = c.dataset.mv.split(">"); const l = new Set(w.moves[a] || []); c.checked ? l.add(b) : l.delete(b); w.moves[a] = [...l]; return render(); }
      if (c.matches("[data-name]")) render();
    });
    el.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      sync();
      const S = w.statuses, swap = (i, j) => { [S[i], S[j]] = [S[j], S[i]]; render(); };
      if (b.dataset.up) return swap(+b.dataset.up, +b.dataset.up - 1);
      if (b.dataset.down) return swap(+b.dataset.down, +b.dataset.down + 1);
      if (b.dataset.rm) { const [gone] = S.splice(+b.dataset.rm, 1); delete w.moves[gone.id]; for (const k in w.moves) w.moves[k] = w.moves[k].filter((x) => x !== gone.id); return render(); }
      if (b.matches("[data-addst]")) { const id = "s" + Date.now().toString(36); S.splice(S.length - 1, 0, { id, name: "New status", cat: "progress" }); w.moves[id] = []; render(); return body.querySelector(`[data-name="${S.length - 2}"]`)?.select(); }
      if (b.matches("[data-reset]")) {
        const d = WORKFLOWS[p.type === "kanban" ? "simple" : "software"]();
        const lost = w.statuses.filter((st) => count(st.id) && !d.statuses.some((y) => y.id === st.id));
        if (lost.length) return toast(`Move the tasks in ${lost.map((x) => x.name).join(", ")} first; the default has no such status.`);
        w = d; return render();
      }
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault(); sync();
      const err = body.querySelector("[data-wferr]"), names = w.statuses.map((x) => x.name.trim());
      const msg = !w.name.trim() ? "Give the workflow a name."
        : names.some((n) => !n) ? "Every status needs a name."
        : new Set(names.map((n) => n.toLowerCase())).size !== names.length ? "Two statuses have the same name."
        : !w.statuses.some((x) => x.cat === "done") ? "Add at least one status in the Done category, so tasks can be finished."
        : w.statuses.every((x) => x.cat === "done") ? "Add at least one status that is not Done." : "";
      if (msg) { err.hidden = false; err.textContent = msg; return; }
      w.statuses.forEach((x) => { x.name = x.name.trim(); });
      w.name = w.name.trim();
      p.wf = w; saveProjects(); el.remove(); draw();
      toast(`${p.key} now uses ${w.name}.`);
      const open = document.querySelector(".side [data-f=status]")?.closest(".side");
      if (open) document.querySelector(".side").remove();
    });
  }

  const root = document.querySelector("main .page");
  root.classList.add("hub");
  root.dataset.live = "";
  root.innerHTML = `<header class="page-head"><div><h1>Work Hub</h1><p class="sub">Projects and their tasks. Highest priority first.</p></div><div class="row hub-actions"><button data-newproj>Create project</button><button class="primary" data-create>Create task</button></div></header>
    <div class="tabs" role="tablist">${[["projects", "Projects"], ["board", "Board"], ["backlog", "Backlog"], ["list", "List"], ["timeline", "Timeline"]].map(([v, l]) => `<button role="tab" data-view="${v}">${l}</button>`).join("")}</div>
    <div class="hub-bar"><input type="search" id="hq" placeholder="Search tasks or people" aria-label="Search tasks"><select id="hp" aria-label="Project"></select>
      <div class="assignees"></div>
      <label class="inline-select" id="hl">Group by<select aria-label="Group the board by">${opts([["none", "Nothing"], ["who", "Assignee"]], f.lanes)}</select></label></div><div id="hv"></div>`;

  function draw() {
    if (f.project && !proj(f.project)) f.project = "";
    root.querySelectorAll("[data-view]").forEach((b) => { b.classList.toggle("active", b.dataset.view === f.view); b.setAttribute("aria-selected", b.dataset.view === f.view); });
    const hp = root.querySelector("#hp");
    hp.innerHTML = opts([["", "All projects"], ...projects.map((p) => [p.key, `${p.key} ${p.name}`])], f.project);
    const busy = PEOPLE.filter((p) => tasks.some((x) => x.who === p));
    root.querySelector(".assignees").innerHTML = busy.map((p) => `<button data-who="${p}" title="${p}" aria-pressed="${p === f.who}">${ini(p)}</button>`).join("");
    const pv = f.view === "projects";
    hp.hidden = pv; root.querySelector(".assignees").style.display = pv ? "none" : "";
    root.querySelector("#hq").placeholder = pv ? "Search projects, keys or leads" : "Search tasks or people";
    root.querySelector("#hl").hidden = f.view !== "board";
    const wfChip = f.project && ["board", "backlog", "list"].includes(f.view) ? `<p class="wf-chip sub">${esc(proj(f.project).name)} uses <b>${esc(wfOf(f.project).name)}</b>: ${wfOf(f.project).statuses.map(lz).join('<span aria-hidden="true">&#x2192;</span>')} <button class="link" data-wf="${f.project}">Edit workflow</button></p>` : "";
    root.querySelector("#hv").innerHTML = wfChip + (views[f.view] || views.board)(shown());
    if (f.view === "timeline") requestAnimationFrame(links);
  }
  function scrollToday(smooth) {
    const gx = root.querySelector(".gx"), line = root.querySelector(".gx-today");
    if (gx && line) gx.scrollTo({ left: Math.max(0, line.offsetLeft - gx.clientWidth / 3), behavior: smooth ? "smooth" : "auto" });
  }
  function panel(id) {
    document.querySelector(".side")?.remove();
    const x = tasks.find((y) => y.id === id);
    if (!x) return;
    const el = document.createElement("aside");
    el.className = "side";
    el.dataset.live = "";
    el.innerHTML = `<header><span>${key(x)}, ${esc(pname(x.project))}</span><button data-del>Delete</button><button data-x>Close</button></header><div class="scroll">
      <label>Title<input data-f="title" value="${esc(x.title)}"></label>
      <div class="fields"><label>Status<select data-f="status">${opts([[x.status, stOf(x).name], ...nextOf(x).map((id) => [id, `Move to ${wfOf(x.project).statuses.find((y) => y.id === id)?.name}`])], x.status)}</select><small class="sub">${esc(wfOf(x.project).name)}. <button type="button" class="link" data-wf="${x.project}">See the workflow</button></small></label><label>Assignee<select data-f="who">${opts([["", "Unassigned"], ...PEOPLE.map((p) => [p, p])], x.who)}</select></label>
      <label>Priority<select data-f="pri">${opts(PRI.map((p) => [p, p]), x.pri)}</select></label><label>Type<select data-f="kind">${opts(["Task", "Story", "Bug"].map((p) => [p, p]), x.kind)}</select></label>
      <label>Start date<input type="date" data-f="start" value="${x.start}"></label><label>Due date<input type="date" data-f="due" value="${x.due}"></label>
      <label>Project<select data-f="project">${opts(projects.map((p) => [p.key, `${p.key} ${p.name}`]), x.project)}</select></label><label>Starts after<select data-f="after">${opts([["", "Nothing"], ...tasks.filter((y) => y.id !== x.id && y.project === x.project).map((y) => [String(y.id), `${key(y)} ${y.title}`])], String(x.after || ""))}</select></label></div>
      <label>Description<textarea rows="4" data-f="text" placeholder="What needs to be done?">${esc(x.text)}</textarea></label>
      <p class="sub">Reported by ${esc(x.reporter || ME)}</p><h3>Comments</h3>${x.comments.map((c) => `<p><b>${ME}</b><br>${esc(c)}</p>`).join("")}<form class="row"><input name="c" placeholder="Add a comment" aria-label="Add a comment" required><button class="primary">Comment</button></form></div>`;
    document.body.append(el);
    el.addEventListener("change", (e) => {
      const k = e.target.dataset.f;
      if (!k) return;
      if (k === "project") { x.num = nextNum(e.target.value); x.after = null; tasks.forEach((y) => { if (y.after === x.id) y.after = null; }); }
      if (k === "project" && !wfOf(e.target.value).statuses.some((y) => y.id === x.status)) x.status = wfOf(e.target.value).statuses[0].id;
      x[k] = k === "after" ? Number(e.target.value) || null : e.target.value;
      if (k === "start" && x.due < x.start) x.due = x.start;
      if (k === "due" && x.start > x.due) x.start = x.due;
      if (k === "pri") x.rank = Math.max(0, ...tasks.map((y) => y.rank)) + 1;
      save(); draw();
      if (k === "project") { toast(`Moved. Its key is now ${key(x)}.`); panel(id); }
      if (k === "status") panel(id);
    });
    el.addEventListener("submit", (e) => { e.preventDefault(); x.comments.push(e.target.c.value); save(); panel(id); });
    el.addEventListener("click", (e) => {
      if (e.target.closest("[data-wf]")) return workflowForm(proj(e.target.closest("[data-wf]").dataset.wf));
      if (e.target.closest("[data-x]")) el.remove();
      if (e.target.closest("[data-del]")) { tasks = tasks.filter((y) => y !== x); tasks.forEach((y) => { if (y.after === x.id) y.after = null; }); save(); draw(); el.remove(); }
    });
  }

  root.addEventListener("click", (e) => {
    const view = e.target.closest("[data-view]"), who = e.target.closest("[data-who]"), add = e.target.closest("[data-new]"), item = e.target.closest("[data-id]");
    const scale = e.target.closest("[data-scale]");
    if (view) { f.view = view.dataset.view; history.replaceState(null, "", "#" + f.view); draw(); if (f.view === "timeline") scrollToday(); return; }
    if (e.target.closest("[data-newproj]")) return projectForm();
    if (e.target.closest("[data-wf]")) return workflowForm(proj(e.target.closest("[data-wf]").dataset.wf));
    if (e.target.closest("[data-editproj]")) return projectForm(proj(e.target.closest("[data-editproj]").dataset.editproj));
    if (e.target.closest("[data-create]")) return taskForm({ project: e.target.closest("[data-create]").dataset.create || f.project });
    const open = e.target.closest("[data-openproj]");
    if (open) { f.project = open.dataset.openproj; f.view = "board"; history.replaceState(null, "", "#board"); return draw(); }
    if (scale) { f.scale = scale.dataset.scale; draw(); return scrollToday(); }
    if (e.target.closest("[data-today]")) return scrollToday(true);
    if (who) { f.who = f.who === who.dataset.who ? "" : who.dataset.who; return draw(); }
    if (add) return taskForm({ project: f.project, status: add.dataset.new, who: f.who });
    if (item && !moved) panel(Number(item.dataset.id));
  });
  root.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.dataset.id) panel(Number(e.target.dataset.id)); });
  root.querySelector("#hq").addEventListener("input", (e) => { f.q = e.target.value; draw(); });
  root.querySelector("#hp").addEventListener("change", (e) => { f.project = e.target.value; draw(); });
  root.querySelector("#hl select").addEventListener("change", (e) => { f.lanes = e.target.value; draw(); });

  /* Board drag and drop: the drop line shows where the card lands. Its priority becomes the
     priority of the card it lands next to, and its place inside that priority is kept. */
  let dragId = null;
  const mark = () => root.querySelector(".drop-line") || Object.assign(document.createElement("div"), { className: "drop-line" });
  root.addEventListener("dragstart", (e) => { const c = e.target.closest("[data-id]"); if (!c) return; dragId = Number(c.dataset.id); e.dataTransfer.setData("text", c.dataset.id); c.classList.add("drag");
    const x = tasks.find((y) => y.id === dragId);
    if (x) root.querySelectorAll('[data-drop^="status:"]').forEach((z) => z.classList.toggle("nope", !canMove(x, z.dataset.drop.slice(7)))); });
  root.addEventListener("dragend", (e) => { e.target.classList?.remove("drag"); root.querySelectorAll(".over, .nope").forEach((o) => o.classList.remove("over", "nope")); root.querySelector(".drop-line")?.remove(); });
  const place = (zone, y) => {
    const cards = [...zone.querySelectorAll(".ticket, .line:not(.head)")].filter((c) => Number(c.dataset.id) !== dragId);
    return cards.find((c) => { const r = c.getBoundingClientRect(); return y < r.top + r.height / 2; }) || null;
  };
  root.addEventListener("dragover", (e) => {
    const z = e.target.closest("[data-drop]");
    if (!z) return;
    e.preventDefault();
    root.querySelectorAll(".over").forEach((o) => o !== z && o.classList.remove("over"));
    z.classList.add("over");
    const before = place(z, e.clientY), line = mark(), body = z.querySelector(".lane-body") || z;
    if (before) before.before(line); else body.append(line);
  });
  root.addEventListener("drop", (e) => {
    const z = e.target.closest("[data-drop]");
    if (!z) return;
    e.preventDefault();
    const x = tasks.find((y) => y.id === Number(e.dataTransfer.getData("text")));
    if (!x) return;
    const [field, value] = z.dataset.drop.split(":");
    if (field === "status" && !canMove(x, value)) {
      root.querySelector(".drop-line")?.remove();
      const w = wfOf(x.project), name = (id) => w.statuses.find((y) => y.id === id)?.name || id;
      if (!w.statuses.some((y) => y.id === value)) return toast(`${key(x)} cannot go there: ${proj(x.project).key}'s workflow has no "${columns().find((c) => c.id === value)?.name}" status.`);
      return toast(`${key(x)} cannot move from ${name(x.status)} to ${name(value)}. ${w.name} allows: ${nextOf(x).map(name).join(", ") || "nothing"}.`);
    }
    x[field] = field === "sprint" ? value === "true" : value;
    const before = place(z, e.clientY);
    const cards = [...z.querySelectorAll(".ticket, .line:not(.head)")].map((c) => tasks.find((y) => y.id === Number(c.dataset.id))).filter((y) => y && y !== x);
    const next = before ? tasks.find((y) => y.id === Number(before.dataset.id)) : null;
    const prev = before ? cards[cards.indexOf(next) - 1] : cards[cards.length - 1];
    const was = x.pri;
    if (next || prev) {
      x.pri = prev ? prev.pri : next.pri;              // joins the priority of the card above it
      const lo = prev && prev.pri === x.pri ? prev.rank : next.rank - 2;
      const hi = next && next.pri === x.pri ? next.rank : lo + 2;
      x.rank = (lo + hi) / 2;
    }
    root.querySelector(".drop-line")?.remove();
    save(); draw();
    if (was !== x.pri) toast(`${key(x)} is now ${x.pri} priority, to match where you placed it.`);
  });
  function toast(text) {
    document.querySelector(".flow-note")?.remove();
    const n = Object.assign(document.createElement("div"), { className: "flow-note", textContent: text });
    n.setAttribute("role", "status");
    document.body.append(n);
    setTimeout(() => n.remove(), 2800);
  }

  /* Gantt drag: move a bar, or drag an end to change one date. Snaps to whole days. */
  let moved = false;
  root.addEventListener("pointerdown", (e) => {
    const bar = e.target.closest("[data-bar]");
    if (!bar || e.button) return;
    const x = tasks.find((y) => y.id === Number(bar.dataset.bar));
    const edge = e.target.dataset.edge || "both", px = PX[f.scale], startX = e.clientX;
    const s0 = dayNo(x.start), d0 = dayNo(x.due), left0 = bar.offsetLeft, width0 = bar.offsetWidth;
    moved = false;
    bar.setPointerCapture(e.pointerId);
    const tip = Object.assign(document.createElement("span"), { className: "gx-tip" });
    const move = (m) => {
      const shift = Math.round((m.clientX - startX) / px);
      if (Math.abs(m.clientX - startX) > 3) moved = true;
      if (!moved) return;
      let s = s0, d = d0;
      if (edge === "both") { s += shift; d += shift; }
      if (edge === "start") s = Math.min(d0, s0 + shift);
      if (edge === "due") d = Math.max(s0, d0 + shift);
      bar.style.left = `${left0 + (s - s0) * px}px`;
      bar.style.width = `${Math.max(px, width0 + (d - d0 - (s - s0)) * px)}px`;
      tip.textContent = `${date(fromNo(s))} to ${date(fromNo(d))}`;
      if (!tip.isConnected) bar.append(tip);
      bar.dataset.s = s; bar.dataset.d = d;
      bar.classList.add("dragging");
    };
    const up = () => {
      bar.removeEventListener("pointermove", move);
      if (moved && bar.dataset.s) { x.start = fromNo(Number(bar.dataset.s)); x.due = fromNo(Number(bar.dataset.d)); save(); draw(); }
      setTimeout(() => { moved = false; }, 0);
    };
    bar.addEventListener("pointermove", move);
    bar.addEventListener("pointerup", up, { once: true });
    bar.addEventListener("pointercancel", up, { once: true });
  });
  root.addEventListener("click", (e) => {
    const bar = e.target.closest("[data-bar]");
    if (bar && !moved) panel(Number(bar.dataset.bar));
  });
  addEventListener("resize", () => { if (f.view === "timeline") links(); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { if (document.querySelector(".hm")) return document.querySelector(".hm").remove(); document.querySelector(".side")?.remove(); }
    // "c" creates a task, as in Jira.
    if (e.key === "c" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.target.closest("input, textarea, select, [contenteditable]") && !document.querySelector(".hm, .side")) { e.preventDefault(); taskForm({ project: f.project }); }
  });
  draw();
  if (f.view === "timeline") scrollToday();
  if (page.includes("new-project")) projectForm();
})();
