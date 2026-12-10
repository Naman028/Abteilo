/* Department workspaces: engineering, finance, HR, IT & Security, plus documents-only custom departments. */
const MODULE = {
  engineering: () => `<div class="stack">${VIEWS.projects()}${panel("Open tasks", table(["Key", "Task", "Status", "Assignee"], DB.tasks.filter((t) => t.status !== "done").map((t) => `<tr tabindex="0" data-act="openTask" data-id="${t.id}"><td class="num muted">${taskKey(t)}</td><td>${esc(t.title)}</td><td>${status(t.status)}</td><td>${esc(t.assignee ?? "Unassigned")}</td></tr>`)), `<a href="#/projects">Open the board</a>`)}</div>`,
  finance: () => `<div class="stack">
    ${panel("Budgets 2026", table(["Department", "Used", "Budget", "Approved", "Pending", "Remaining"], DB.budgets.map((b) => `<tr><td>${esc(b.dept)}</td><td><div class="bar" role="img" aria-label="${Math.round(b.approved / b.budget * 100)} percent used"><i style="width:${b.approved / b.budget * 100}%"></i><i class="pending" style="width:${b.pending / b.budget * 100}%"></i></div></td><td class="num">${euro(b.budget)}</td><td class="num">${euro(b.approved)}</td><td class="num">${euro(b.pending)}</td><td class="num">${euro(b.budget - b.approved)}</td></tr>`)), `<button class="btn sm" data-act="setBudget">Set budget</button>`)}
    ${requestTable("purchase", "Purchase requests")}</div>`,
  hr: () => `<div class="stack">${requestTable("leave", "Leave requests")}
    ${panel("Annual leave entitlement", `<form class="row" data-submit="entitlement"><label class="field grow">Employee<select name="who">${options(PEOPLE)}</select></label><label class="field">Days per year<input name="days" type="number" min="0" max="365" value="30" required></label><button class="btn">Save entitlement</button></form>`, "", true)}</div>`,
  it: () => `<div class="stack">${requestTable("access", "Role-change requests", `<button class="btn sm" data-act="propose">Propose change</button>`)}
    ${panel("Role assignments", table(["Person", "Role", ""], DB.assignments.map((a, i) => `<tr><td>${esc(a.person)}</td><td>${esc(a.role)}</td><td class="r"><button class="btn sm danger" data-act="revokeRole" data-i="${i}">Revoke</button></td></tr>`)))}
    ${panel("Role catalog", table(["Role", "Code", "Scope"], DB.roles.map(([c, n, s]) => `<tr><td>${n}</td><td class="muted">${c}</td><td>${s}</td></tr>`)))}</div>`,
};
function requestTable(kind, title, actions = "") {
  return panel(title, table(["Request", "From", "Size", "Status"], DB.requests.filter((r) => r.kind === kind).map((r) => `<tr tabindex="0" data-act="openRequest" data-id="${r.id}"><td>${esc(r.title)}</td><td>${esc(r.who)}</td><td class="num">${amountOf(r)}</td><td>${status(r.status)}</td></tr>`)), actions);
}
SCREENS.departments = () => `<div class="pagehead"><h1 class="grow">Departments</h1></div>
  ${panel("Your workspaces", table(["Department", "People", "Modules", "Status"], DB.departments.map((d) => `<tr tabindex="0" data-act="openDept" data-id="${d.id}"><td><b>${esc(d.name)}</b></td><td>${d.people.map(avatar).join(" ") || "None"}</td><td class="muted">${d.modules.join(", ")}</td><td>${status(d.status)}</td></tr>`)))}`;
ACT.openDept = (el) => go(`dept/${el.dataset.id}`);
SCREENS.dept = (id) => {
  const d = DB.departments.find((x) => x.id === id);
  if (!d) return `<div class="empty">This department does not exist.</div>`;
  const module = d.modules.find((m) => MODULE[m]);
  const list = [...(module ? [["main", { engineering: "Projects and tasks", finance: "Budgets and purchases", hr: "Leave", it: "Access" }[module]]] : []), ["docs", "Documents"], ["people", "People"]];
  const t = list.some(([k]) => k === UI["d" + id]) ? UI["d" + id] : list[0][0];
  const body = t === "main" ? MODULE[module]()
    : t === "docs" ? panel("Documents", table(["Title", "Visibility", "Version"], DB.documents.filter((x) => x.dept === d.name).map((x) => `<tr tabindex="0" data-act="openDoc" data-id="${x.id}"><td>${esc(x.title)}</td><td>${esc(x.visibility)}</td><td class="num">v${x.version}</td></tr>`), "No documents yet."), `<button class="btn sm" data-act="upload">Upload</button>`)
    : panel("People", table(["Name", ""], d.people.map((p) => `<tr><td class="row">${avatar(p)} ${esc(p)}</td><td></td></tr>`), "Nobody has been added yet."));
  return `<div class="pagehead"><h1 class="grow">${esc(d.name)}</h1><button class="btn" data-act="askDept" data-name="${esc(d.name)}">${icon("chat")} Ask this department</button></div>${tabs("d" + id, list, t)}${body}`;
};
ACT.askDept = (el) => { UI.scope = el.dataset.name; go("assistant"); };
ACT.setBudget = () => ask("Set budget", [{ name: "dept", label: "Department", type: "select", options: DB.departments.map((d) => d.name) }, { name: "amount", label: "Budget for 2026 in EUR", type: "number" }], "Set budget", (v) => {
  const b = DB.budgets.find((x) => x.dept === v.dept);
  if (b) b.budget = Number(v.amount); else DB.budgets.push({ dept: v.dept, budget: Number(v.amount), approved: 0, pending: 0 });
  log("finance.budget.set", v.dept); paint(); toast("Budget saved");
});
ACT.entitlement = (form) => toast(`${form.who.value} now has ${form.days.value} days per year`);
ACT.propose = () => ask("Propose a role change", [
  { name: "person", label: "Person", type: "select", options: PEOPLE }, { name: "role", label: "Role", type: "select", options: DB.roles.map(([, n]) => n) }, { name: "why", label: "Reason", type: "textarea" },
], "Propose change", (v) => {
  DB.requests.unshift({ id: "a" + Date.now(), kind: "access", title: `${v.role} for ${v.person}`, who: DB.me, dept: "IT & Security", status: "proposed", date: "2026-12-10", why: v.why, elevated: ["Owner", "Security admin"].includes(v.role) });
  paint(); toast("Proposed, a second person must approve");
});
ACT.revokeRole = (el) => confirmThen("Revoke this role?", "The person loses its permissions immediately.", "Revoke", () => {
  const [a] = DB.assignments.splice(Number(el.dataset.i), 1); log("it.role.revoked", `${a.role}, ${a.person}`); paint(); toast("Role revoked");
});
