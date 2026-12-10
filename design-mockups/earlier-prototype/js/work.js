/* Today, Projects (board / list / timeline), My requests, Approvals. */
const COLUMNS = ["todo", "in_progress", "blocked", "done"];
const PRIORITIES = ["High", "Medium", "Low"];
const taskKey = (t) => `${t.project}-${t.id}`;
const day = (d) => d ? new Date(d + "T00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "No date";
const waiting = () => DB.requests.filter((r) => ["submitted", "proposed"].includes(r.status) && r.who !== DB.me);
const amountOf = (r) => r.kind === "purchase" ? euro(r.amount) : r.kind === "leave" ? `${r.days} days` : "Role change";

SCREENS.today = () => {
  const list = waiting();
  const mine = DB.tasks.filter((t) => t.status === "blocked");
  return `<div class="pagehead"><h1 class="grow">${list.length} decisions are waiting for you</h1><span class="muted">Thursday, 10 December</span></div>
  <form class="askbar" data-submit="askFromToday">${icon("chat")}<input name="q" aria-label="Ask Abteilo" placeholder="Ask about your work, or ask for a report"><button class="btn primary">Ask</button></form>
  <div class="split">
    ${panel("Needs your decision", table(["Request", "From", "Size", ""], list.map((r) => `<tr tabindex="0" data-act="openRequest" data-id="${r.id}"><td>${esc(r.title)}</td><td class="muted">${esc(r.who)}</td><td class="num">${amountOf(r)}</td><td class="r">${status(r.status)}</td></tr>`), "All caught up."), `<a href="#/approvals">All approvals</a>`)}
    <div class="stack">
      ${panel("Blocked work", table(["Task", "Owner"], mine.map((t) => `<tr tabindex="0" data-act="openTask" data-id="${t.id}"><td><span class="muted num">${taskKey(t)}</span> ${esc(t.title)}</td><td>${avatar(t.assignee)}</td></tr>`), "Nothing is blocked."))}
      ${panel("Your time off", `<dl class="facts"><dt>Remaining</dt><dd class="num">${DB.leave.total - DB.leave.approved - DB.leave.pending} of ${DB.leave.total} days</dd><dt>Pending</dt><dd class="num">${DB.leave.pending} days</dd></dl>`, `<button class="btn sm" data-act="newLeave">Request leave</button>`, true)}
      ${panel("Recent conversations", table([""], CHATS.slice(0, 3).map((c) => `<tr tabindex="0" data-act="openChat" data-id="${c.id}"><td>${esc(c.title)}</td></tr>`)))}
    </div>
  </div>`;
};
ACT.askFromToday = (form) => { const q = form.q.value.trim(); if (q) { UI.pendingAsk = q; go("assistant"); } };

/* ---------- Projects ---------- */
const filtered = () => DB.tasks.filter((t) =>
  (!UI.project || t.project === UI.project) && (!UI.who || t.assignee === UI.who) &&
  (!UI.query || `${taskKey(t)} ${t.title}`.toLowerCase().includes(UI.query.toLowerCase())));

function card(t) {
  return `<article class="issue" draggable="true" tabindex="0" data-act="openTask" data-id="${t.id}">
    <p>${esc(t.title)}</p>
    <div class="row"><span class="muted small num grow">${taskKey(t)}</span><span class="prio ${t.priority.toLowerCase()}" title="${t.priority} priority">${t.priority}</span><span class="small muted">${day(t.due)}</span>${avatar(t.assignee)}</div>
  </article>`;
}
const VIEWS = {
  board: (list) => `<div class="board" data-scroll="board">${COLUMNS.map((s) => {
    const items = list.filter((t) => t.status === s);
    return `<section class="column" data-status="${s}"><h3>${label(s)} <span class="muted num">${items.length}</span></h3>${items.map(card).join("")}
      <button class="btn quiet sm" data-act="newTask" data-status="${s}">${icon("plus")} Add task</button></section>`;
  }).join("")}</div>`,
  list: (list) => panel("Tasks", table(["Key", "Task", "Status", "Priority", "Assignee", "Due"], list.map((t) => `<tr tabindex="0" data-act="openTask" data-id="${t.id}"><td class="num muted">${taskKey(t)}</td><td>${esc(t.title)}</td><td>${status(t.status)}</td><td>${t.priority}</td><td>${esc(t.assignee ?? "Unassigned")}</td><td class="num">${day(t.due)}</td></tr>`), "No task matches these filters.")),
  timeline: (list) => {
    const from = new Date("2026-12-01T00:00"), span = 45;
    const at = (d) => Math.max(0, Math.min(100, (new Date(d + "T00:00") - from) / 864e5 / span * 100));
    return panel("Due dates, December to mid January", `<div class="timeline">${list.filter((t) => t.due).sort((a, b) => a.due.localeCompare(b.due)).map((t) => `
      <button class="tl-row" data-act="openTask" data-id="${t.id}"><span class="clip">${taskKey(t)} ${esc(t.title)}</span>
      <span class="tl-track"><i class="today" style="left:${at("2026-12-10")}%"></i><i class="mark ${t.status}" style="left:${at(t.due)}%"></i></span><span class="small muted num">${day(t.due)}</span></button>`).join("")}</div>`);
  },
  projects: () => panel("Projects", table(["Code", "Name", "Status", "Open", "Blocked"], DB.projects.map((p) => {
    const t = DB.tasks.filter((x) => x.project === p.code);
    return `<tr><td class="num">${p.code}</td><td>${esc(p.name)}</td><td><select data-act="projectStatus" data-code="${p.code}" aria-label="Status of ${p.code}">${options(["planned", "active", "blocked", "done", "archived"].map((s) => [s, label(s)]), p.status)}</select></td><td class="num">${t.filter((x) => x.status !== "done").length}</td><td class="num">${t.filter((x) => x.status === "blocked").length}</td></tr>`;
  })), `<button class="btn sm" data-act="newProject">${icon("plus")} New project</button>`),
};

SCREENS.projects = () => {
  const view = UI.pview ?? "board";
  return `<div class="pagehead"><h1 class="grow">Projects</h1><button class="btn" data-act="newProject">New project</button><button class="btn primary" data-act="newTask">${icon("plus")} New task</button></div>
  <div class="row filters">
    ${seg("pview", [["board", "Board"], ["list", "List"], ["timeline", "Timeline"], ["projects", "Projects"]], view)}
    <label class="search">${icon("search")}<input id="q" value="${esc(UI.query)}" placeholder="Search tasks" aria-label="Search tasks"></label>
    <select data-act="filter" data-key="project" aria-label="Project">${options([["", "All projects"], ...DB.projects.map((p) => [p.code, `${p.code} ${p.name}`])], UI.project)}</select>
    <select data-act="filter" data-key="who" aria-label="Assignee">${options([["", "Everyone"], ...PEOPLE], UI.who)}</select>
  </div>
  <div id="work">${VIEWS[view](filtered())}</div>`;
};
ACT.filter = (el) => { UI[el.dataset.key] = el.value; paint(); };

/* Search repaints only the results so typing never loses focus. Drag and drop moves cards between columns. */
AFTER.projects = () => {
  $("#q").addEventListener("input", (e) => { UI.query = e.target.value; $("#work").innerHTML = VIEWS[UI.pview ?? "board"](filtered()); drag(); });
  drag();
};
function drag() {
  $$(".issue").forEach((c) => {
    c.addEventListener("dragstart", (e) => { e.dataTransfer.setData("text", c.dataset.id); c.classList.add("dragging"); });
    c.addEventListener("dragend", () => c.classList.remove("dragging"));
    c.addEventListener("keydown", (e) => { if (e.key === "Enter") c.click(); });
  });
  $$(".column").forEach((col) => {
    col.addEventListener("dragover", (e) => { e.preventDefault(); col.classList.add("over"); });
    col.addEventListener("dragleave", (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove("over"); });
    col.addEventListener("drop", (e) => {
      e.preventDefault();
      moveTask(Number(e.dataTransfer.getData("text")), col.dataset.status);
    });
  });
}
function moveTask(id, to) {
  const t = DB.tasks.find((x) => x.id === id);
  if (!t || t.status === to) return paint();
  t.status = to; paint(); log("engineering.task.updated", taskKey(t));
  $(`.issue[data-id="${id}"]`)?.classList.add("landed");
  toast(`${taskKey(t)} moved to ${label(to)}`);
}

ACT.openTask = (el) => {
  const t = DB.tasks.find((x) => x.id === Number(el.dataset.id));
  const sel = (field, list) => `<select data-act="editTask" data-id="${t.id}" data-field="${field}">${options(list, t[field] ?? "")}</select>`;
  openOverlay("drawer", `${taskKey(t)}  ${t.title}`, `
    <dl class="facts"><dt>Status</dt><dd>${sel("status", COLUMNS.map((s) => [s, label(s)]))}</dd>
      <dt>Assignee</dt><dd>${sel("assignee", [["", "Unassigned"], ...PEOPLE])}</dd>
      <dt>Due date</dt><dd><input type="date" data-act="editTask" data-id="${t.id}" data-field="due" value="${t.due ?? ""}"></dd>
      <dt>Priority</dt><dd class="row">${sel("priority", PRIORITIES)} ${needsBackend("tasks have no priority column yet")}</dd></dl>
    <div><h3>Description ${needsBackend("tasks have no description column yet")}</h3><p class="${t.note ? "" : "muted"}">${esc(t.note || "No description yet.")}</p></div>
    <div><h3>Connected to</h3><div class="graph-line"><span class="tag">${t.project}</span><span class="muted">contains</span><span class="tag">${taskKey(t)}</span><span class="muted">assigned to</span><span class="tag">${esc(t.assignee ?? "nobody")}</span></div></div>
    <div><h3>Comments ${needsBackend("no comment table yet")}</h3>${t.comments.map(([who, text]) => `<p class="row">${avatar(who)}<span class="grow">${esc(text)}</span></p>`).join("")}
      <form data-submit="comment" data-id="${t.id}" class="row"><input class="grow" name="c" aria-label="Add a comment" placeholder="Add a comment" required><button class="btn">Comment</button></form></div>`);
};
ACT.editTask = (el) => {
  const t = DB.tasks.find((x) => x.id === Number(el.dataset.id));
  t[el.dataset.field] = el.value || null;
  log("engineering.task.updated", taskKey(t)); paint(); toast("Saved");
};
ACT.comment = (form) => {
  const t = DB.tasks.find((x) => x.id === Number(form.dataset.id));
  t.comments.push([DB.me, form.c.value]);
  ACT.openTask({ dataset: { id: t.id } });
};
ACT.newTask = (el) => ask("New task", [
  { name: "title", label: "Title" },
  { name: "project", label: "Project", type: "select", options: DB.projects.filter((p) => !["done", "archived"].includes(p.status)).map((p) => [p.code, `${p.code} ${p.name}`]), value: UI.project },
  { name: "assignee", label: "Assignee", type: "select", options: [["", "Unassigned"], ...PEOPLE] },
  { name: "due", label: "Due date", type: "date", optional: true },
], "Add task", (v) => {
  DB.tasks.push({ ...v, id: Math.max(...DB.tasks.map((t) => t.id)) + 1, assignee: v.assignee || null, status: el.dataset.status ?? "todo", priority: "Medium", note: "", comments: [] });
  paint(); toast("Task added");
});
ACT.newProject = () => ask("New project", [{ name: "code", label: "Code, for example D12" }, { name: "name", label: "Name" }, { name: "description", label: "Description", type: "textarea", optional: true }], "Create project", (v) => {
  const code = v.code.toUpperCase();
  if (!/^[A-Z][A-Z0-9-]{1,19}$/.test(code)) return toast("A code starts with a letter and has 2 to 20 letters, digits or dashes.");
  if (DB.projects.some((p) => p.code === code)) return toast(`${code} is already used.`);
  DB.projects.push({ code, name: v.name, status: "planned", dept: "Engineering" }); paint(); toast(`Project ${code} created`);
});
ACT.projectStatus = (el) => { DB.projects.find((p) => p.code === el.dataset.code).status = el.value; paint(); toast("Project status saved"); };

/* ---------- Requests and approvals ---------- */
/* The trail is the shared picture of a request's route; the workflow canvas draws the same stages. */
function trail(r) {
  const stages = r.kind === "purchase" ? stagesFor(r.amount) : [{ name: r.kind === "leave" ? "HR decision" : r.elevated ? "Owner approval" : "Security officer" }];
  const done = r.status === "approved" ? stages.length : r.stage ?? 0;
  return `<ol class="trail"><li class="done"><b>Submitted</b><span>${esc(r.who)}, ${day(r.date)}</span></li>${stages.map((s, i) => {
    const state = i < done ? "done" : i === done && r.status === "rejected" ? "bad" : i === done && ["submitted", "proposed"].includes(r.status) ? "now" : "";
    return `<li class="${state}"><b>${esc(s.name)}</b><span>${state === "done" ? "Signed" : state === "bad" ? "Rejected" : state === "now" ? "Waiting here" : "Not reached"}</span></li>`;
  }).join("")}</ol>`;
}
function requestDetail(r) {
  if (!r) return `<section class="panel"><div class="empty">Select a request to review it.</div></section>`;
  const open = ["submitted", "proposed"].includes(r.status);
  const own = r.who === DB.me;
  const b = DB.budgets.find((x) => x.dept === r.dept);
  return `<section class="panel review"><header><h2 class="grow">${esc(r.title)}</h2>${status(r.status)}</header><div class="body stack">
    ${trail(r)}
    <dl class="facts"><dt>Requested by</dt><dd>${esc(r.who)}, ${esc(r.dept)}</dd><dt>Size</dt><dd class="num">${amountOf(r)}</dd><dt>Reason</dt><dd>${esc(r.why)}</dd>
      ${r.kind === "purchase" && b ? `<dt>Budget left</dt><dd class="num">${euro(b.budget - b.approved)} of ${euro(b.budget)}</dd>` : ""}
      ${r.note ? `<dt>Decision note</dt><dd>${esc(r.note)}</dd>` : ""}</dl>
    ${r.elevated ? `<div class="note warn">This is an elevated role. It always needs the owner's approval.</div>` : ""}
    ${open && !own ? `<label class="field">Decision note, optional<textarea id="note"></textarea></label>
      <div class="row"><button class="btn primary" data-act="decide" data-id="${r.id}" data-to="approved">Approve ${r.kind === "purchase" ? "purchase" : r.kind === "leave" ? "leave" : "access"}</button><button class="btn danger" data-act="decide" data-id="${r.id}" data-to="rejected">Reject</button></div>` : ""}
    ${open && own ? `<button class="btn danger" data-act="cancelRequest" data-id="${r.id}">Cancel request</button>` : ""}
    ${r.status === "approved" && r.kind === "purchase" ? `<button class="btn danger" data-act="revoke" data-id="${r.id}">Revoke approval</button>` : ""}
  </div></section>`;
}
SCREENS.approvals = (id) => {
  const f = UI.afilter ?? "pending";
  const list = DB.requests.filter((r) => f === "all" ? true : f === "mine" ? r.who === DB.me : f === "completed" ? !["submitted", "proposed"].includes(r.status) : ["submitted", "proposed"].includes(r.status));
  const current = DB.requests.find((r) => r.id === id) ?? list[0];
  return `<div class="pagehead"><h1 class="grow">Approvals</h1>${seg("afilter", [["pending", "Pending"], ["completed", "Completed"], ["mine", "Mine"], ["all", "All"]], f)}</div>
  <div class="split review-split"><nav class="panel queue" aria-label="Work items">${list.map((r) => `<a href="#/approvals/${r.id}" aria-current="${r === current}">
    <span class="row"><b class="grow clip">${esc(r.title)}</b><span class="num small">${amountOf(r)}</span></span><span class="row small muted"><span class="grow">${esc(r.who)}</span>${status(r.status)}</span></a>`).join("") || `<div class="empty">Nothing in this view.</div>`}</nav>
    ${requestDetail(current)}</div>`;
};
ACT.openRequest = (el) => go(`approvals/${el.dataset.id}`);
ACT.decide = (el) => {
  const r = DB.requests.find((x) => x.id === el.dataset.id);
  const approve = el.dataset.to === "approved";
  const b = DB.budgets.find((x) => x.dept === r.dept);
  const last = r.kind !== "purchase" || (r.stage ?? 0) >= stagesFor(r.amount).length - 1;
  if (approve && last && r.kind === "purchase" && b && b.approved + r.amount > b.budget) return toast("This purchase would exceed the department budget.");
  r.note = $("#note")?.value || undefined;
  if (!approve) r.status = "rejected";
  else if (!last) r.stage = (r.stage ?? 0) + 1;
  else { r.status = "approved"; if (r.kind === "purchase" && b) { b.approved += r.amount; b.pending = Math.max(0, b.pending - r.amount); } }
  log(`${r.kind}.${el.dataset.to}`, r.title); paint();
  toast(!approve ? "Rejected" : last ? "Approved" : "Signed, moved to the next stage");
};
ACT.cancelRequest = (el) => confirmThen("Cancel this request?", "The request stays on the record as cancelled.", "Cancel request", () => {
  DB.requests.find((x) => x.id === el.dataset.id).status = "cancelled"; paint(); toast("Request cancelled");
});
ACT.revoke = (el) => ask("Revoke approval", [{ name: "reason", label: "Reason", type: "textarea" }], "Revoke approval", (v) => {
  const r = DB.requests.find((x) => x.id === el.dataset.id);
  r.status = "revoked"; r.note = v.reason; paint(); toast("Approval revoked");
}, "The original approval stays on the record. The amount returns to the budget.");

SCREENS.requests = () => {
  const row = (r) => `<tr tabindex="0" data-act="openRequest" data-id="${r.id}"><td>${esc(r.title)}</td><td class="num">${amountOf(r)}</td><td>${day(r.date)}</td><td>${status(r.status)}</td></tr>`;
  const mine = DB.requests.filter((r) => r.who === DB.me || r.who === "Jonas Becker");
  return `<div class="pagehead"><h1 class="grow">My requests</h1><button class="btn" data-act="newLeave">Request leave</button><button class="btn primary" data-act="newPurchase">New purchase</button></div>
  <div class="stack">${panel("Purchases", table(["Request", "Amount", "Sent", "Status"], mine.filter((r) => r.kind === "purchase").map(row)))}
  ${panel(`Leave, ${DB.leave.total - DB.leave.approved - DB.leave.pending} days remaining`, table(["Request", "Length", "Sent", "Status"], mine.filter((r) => r.kind === "leave").map(row)))}</div>`;
};
ACT.newPurchase = () => ask("New purchase request", [
  { name: "title", label: "What do you need?" }, { name: "amount", label: "Amount in EUR", type: "number" },
  { name: "why", label: "Justification", type: "textarea" },
  { name: "replaces", label: "Replaces an approved request", type: "select", options: [["", "Nothing, this is a new purchase"], ...DB.requests.filter((r) => r.kind === "purchase" && r.status === "approved").map((r) => [r.id, r.title])] },
], "Send request", (v) => {
  const amount = Number(v.amount);
  if (!(amount > 0)) return toast("Enter an amount above zero.");
  DB.requests.unshift({ id: "p" + Date.now(), kind: "purchase", title: v.title, amount, why: v.why, who: DB.me, dept: "Engineering", status: "submitted", date: "2026-12-10", stage: 0 });
  go("requests"); paint(); toast("Request sent");
});
ACT.newLeave = () => ask("Request leave", [{ name: "from", label: "First day", type: "date" }, { name: "to", label: "Last day", type: "date" }, { name: "why", label: "Note", optional: true }], "Request leave", (v) => {
  if (v.to < v.from) return toast("The last day is before the first day.");
  let days = 0;
  for (const d = new Date(v.from + "T12:00"); d.toISOString().slice(0, 10) <= v.to; d.setDate(d.getDate() + 1)) if (d.getDay() % 6) days++;
  if (days > DB.leave.total - DB.leave.approved - DB.leave.pending) return toast("That is more than your remaining balance.");
  DB.leave.pending += days;
  DB.requests.unshift({ id: "l" + Date.now(), kind: "leave", title: `Leave ${day(v.from)} to ${day(v.to)}`, days, why: v.why || "No note", who: DB.me, dept: "Engineering", status: "submitted", date: "2026-12-10" });
  paint(); toast("Leave requested");
});
