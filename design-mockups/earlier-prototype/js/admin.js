/* Owner console, account & privacy, planned previews, sign-in. */
const memberByName = (n) => DB.members.find((m) => m.name === n);
const MODULES = ["documents", "engineering", "finance", "hr", "it", "assistant"];
const usage = [["Engineering", "general_local", 214, "182k / 61k", "3.1 s", 2], ["Finance", "general_local", 88, "74k / 22k", "2.8 s", 0], ["Human Resources", "general_local", 41, "30k / 11k", "2.9 s", 0]];

const OWNER = {
  overview: () => `<div class="stack">
    <div class="note"><b>Today:</b> ${waiting().length} decisions wait on you, ${DB.tasks.filter((t) => t.status === "blocked").length} task is blocked, and IT & Security has used 93 % of its budget. <button class="btn sm" data-act="briefing">Write AI briefing</button></div>
    <dl class="strip">${[["Active people", DB.members.filter((m) => m.status === "active").length], ["Departments", DB.departments.length], ["Leave waiting", DB.requests.filter((r) => r.kind === "leave" && r.status === "submitted").length], ["Role changes waiting", DB.requests.filter((r) => r.kind === "access" && r.status === "proposed").length]].map(([k, v]) => `<div><dt>${k}</dt><dd class="num">${v}</dd></div>`).join("")}</dl>
    <div class="split">${requestTable("access", "Role changes")}${panel("System health", table(["Part", "State"], ["Database", "Local model", "Search index", "Background worker", "Backups"].map((x) => `<tr><td>${x}</td><td>${status("healthy")}</td></tr>`)), `<button class="btn sm" data-act="recheck">Check again</button>`)}</div>
    ${panel("AI usage, per department and never per person", table(["Department", "Model", "Calls", "Tokens in / out", "Average time", "Errors"], usage.map((u) => `<tr>${u.map((c) => `<td class="num">${c}</td>`).join("")}</tr>`)), `<button class="btn sm" data-act="ownerTab" data-to="models">Manage models</button>`)}</div>`,

  departments: () => panel("Departments", table(["Name", "Template", "People", "Modules", "Status", ""], DB.departments.map((d) => `<tr><td>${esc(d.name)}</td><td>${d.template}</td><td class="num">${d.people.length}</td><td class="muted">${d.modules.join(", ")}</td><td>${status(d.status)}</td><td class="r"><button class="btn sm" data-act="editDept" data-id="${d.id}">Edit</button></td></tr>`)), `<button class="btn sm" data-act="addDept">${icon("plus")} Add department</button>`),

  people: () => {
    const q = (UI.pq ?? "").toLowerCase();
    return panel("People and roles", table(["Name", "Title", "Roles", "Two-step", "Last sign-in", "Status"], DB.members.filter((m) => `${m.name} ${m.email}`.toLowerCase().includes(q)).map((m) => `<tr tabindex="0" data-act="editPerson" data-name="${esc(m.name)}"><td class="row">${avatar(m.name)}<span>${esc(m.name)}<span class="small muted block">${m.email}</span></span></td><td>${m.title}</td><td>${DB.assignments.filter((a) => a.person === m.name).map((a) => `<span class="tag">${a.role}</span>`).join(" ") || "None"}</td><td>${m.mfa ? "On" : "Off"}</td><td>${m.last}</td><td>${status(m.status)}</td></tr>`), "Nobody matches."),
      `<label class="search">${icon("search")}<input id="pq" value="${esc(UI.pq)}" placeholder="Search people" aria-label="Search people"></label><button class="btn sm" data-act="addPerson">${icon("plus")} Add person</button>`);
  },

  models: () => `<div class="stack">
    ${panel("Model profiles", table(["Profile", "Provider and model", "Purpose", "If unavailable, use", "Status", ""], DB.models.map((m) => `<tr><td>${m.code}</td><td>${m.provider}, ${esc(m.name)}</td><td>${esc(m.purpose)}</td><td><select data-act="fallback" data-code="${m.code}" aria-label="Fallback for ${m.code}">${options([["", "No fallback"], ...DB.models.filter((x) => x !== m).map((x) => x.code)], m.fallback)}</select></td><td>${status(m.status)}</td><td class="r"><button class="btn sm" data-act="testModel" data-code="${m.code}">Test</button> <button class="btn sm" data-act="editModel" data-code="${m.code}">Edit</button></td></tr>`)), `<button class="btn sm" data-act="editModel">${icon("plus")} Add model profile</button>`)}
    ${panel("Routing", table(["Workspace", "General work", "Heavy work", ""], ["Company default", ...DB.departments.map((d) => d.name)].map((w) => {
      const r = DB.routes[w];
      return `<tr><td>${w}</td>${[0, 1].map((i) => `<td><select data-act="route" data-ws="${w}" data-i="${i}" aria-label="${w} ${i ? "heavy" : "general"} model">${options([...(r ? [] : [["", "Company default"]]), ...DB.models.map((m) => m.code)], r?.[i] ?? "")}</select></td>`).join("")}<td class="r">${r && w !== "Company default" ? `<button class="btn sm quiet" data-act="resetRoute" data-ws="${w}">Use company default</button>` : ""}</td></tr>`;
    })))}
    ${panel("Hosted providers", `<label class="check"><input type="checkbox" data-act="hosted" ${DB.hosted ? "checked" : ""}>Allow a hosted provider (Claude or an OpenAI-compatible API) to be routed to a department</label><p class="small muted">There is never a silent fallback from a local model to a hosted one.</p>`, "", true)}</div>`,

  audit: () => {
    const f = UI.afil ?? "";
    return `<div class="stack">${panel("Audit log", table(["When", "Who", "Action", "Resource", "Result"], DB.audit.filter((a) => a[2].startsWith(f)).map((a) => `<tr>${a.map((c, i) => `<td>${i === 4 ? status(c === "Success" ? "done" : "blocked", c) : esc(c)}</td>`).join("")}</tr>`)),
      `<select data-act="filter" data-key="afil" aria-label="Event type">${options([["", "All events"], ["auth", "Sign-in"], ["finance", "Finance"], ["workflow", "Workflow"], ["assistant", "Assistant"], ["it", "Access"]], f)}</select><button class="btn sm" data-act="csv">Export CSV</button>`)}
    ${panel("Knowledge graph reads", table(["When", "Who", "Question", "Results"], [`<tr><td>10 Dec 08:50</td><td>Jonas Becker</td><td>Connections of A17</td><td class="num">6</td></tr>`]))}</div>`;
  },

  settings: () => `<div class="stack">
    ${panel("Company profile", `<form class="row" data-submit="saved"><label class="field grow">Name<input value="${esc(DB.company)}" required></label><label class="field grow">Time zone<input value="${DB.settings.timezone}" required></label><button class="btn">Save profile</button></form>`, "", true)}
    ${panel("Data protection", `<label class="field">Chat retention<select data-act="retention">${options([["keep", "Keep chats until the user deletes them"], ["30", "Delete chats 30 days after the last message"], ["60", "Delete chats 60 days after the last message"]], DB.settings.retention)}</select></label><div><button class="btn" data-act="applyRetention">Apply retention now</button></div>`, "", true)}
    ${panel("Backups", table(["Day", "Size", "Restore check"], [["10 Dec", "41 MB"], ["9 Dec", "40 MB"]].map(([d, s]) => `<tr><td>${d}</td><td>${s}</td><td>${status("done", "Passed")}</td></tr>`)), `<select data-act="backupMode" aria-label="Backup mode">${options(["Scheduled", "Manual", "Off"], DB.settings.backup)}</select><button class="btn sm" data-act="backupNow">Back up now</button>`)}
    ${panel("Search index and knowledge graph", `<dl class="facts"><dt>Documents</dt><dd>${DB.documents.filter((d) => d.index === "indexed").length} indexed, ${DB.documents.filter((d) => d.index !== "indexed").length} waiting</dd><dt>Graph rebuilt</dt><dd>Today 06:00, no errors</dd></dl><div class="row"><button class="btn" data-act="reindex">Retry failed indexing</button><button class="btn" data-act="rebuild">Rebuild graph</button></div>`, "", true)}
    ${panel("Company dataset", table(["Data", "Records"], [["Documents", DB.documents.length], ["Projects", DB.projects.length], ["Tasks", DB.tasks.length], ["Purchase requests", DB.requests.filter((r) => r.kind === "purchase").length]].map(([k, v]) => `<tr><td>${k}</td><td class="num">${v}</td></tr>`)))}</div>`,
};
const OWNER_TABS = [["overview", "Overview"], ["departments", "Departments"], ["people", "People and roles"], ["models", "AI models"], ["audit", "Audit log"], ["settings", "Settings"]];
SCREENS.admin = (tab) => {
  const t = OWNER[tab] ? tab : "overview";
  return `<div class="pagehead"><h1>Administration</h1></div><div class="tabs" role="tablist">${OWNER_TABS.map(([k, l]) => `<button role="tab" aria-selected="${k === t}" data-act="ownerTab" data-to="${k}">${l}</button>`).join("")}</div>${OWNER[t]()}`;
};
AFTER.admin = () => $("#pq")?.addEventListener("input", (e) => { UI.pq = e.target.value; const at = e.target.selectionStart; paint(); $("#pq").focus(); $("#pq").setSelectionRange(at, at); });
ACT.ownerTab = (el) => go(`admin/${el.dataset.to}`);
ACT.briefing = () => openOverlay("drawer", "Company briefing", `<p>Two purchases and two role changes wait for a decision. A17 is blocked on a supplier certificate. IT & Security has little budget left for the year.</p><p class="small muted">Written from live records. Every figure was checked before it was shown.</p>`);
ACT.recheck = () => toast("All parts answered");
ACT.addDept = () => ask("Add a department", [{ name: "name", label: "Name" }, { name: "template", label: "Template", type: "select", options: ["Custom", "Engineering", "Finance", "HR", "IT"] }], "Create", (v) => {
  DB.departments.push({ id: "x" + Date.now(), name: v.name, template: v.template, status: "active", modules: ["documents", "assistant"], people: [] }); log("company.department.created", v.name); paint(); toast("Department created");
});
ACT.editDept = (el) => {
  const d = DB.departments.find((x) => x.id === el.dataset.id);
  ask(`Edit ${d.name}`, [{ name: "name", label: "Name", value: d.name }, { name: "status", label: "Status", type: "select", options: ["active", "archived"], value: d.status }, ...MODULES.map((m) => ({ name: m, label: `Module: ${m}`, type: "checkbox", value: d.modules.includes(m) }))], "Save changes", (v) => {
    Object.assign(d, { name: v.name, status: v.status, modules: MODULES.filter((m) => v[m]) }); paint(); toast("Department saved");
  });
};
ACT.addPerson = () => ask("Add a person", [{ name: "name", label: "Name" }, { name: "email", label: "Email", type: "email" }, { name: "title", label: "Title", optional: true }, { name: "password", label: "Temporary password", type: "password" }, { name: "dept", label: "Department", type: "select", options: DB.departments.map((d) => d.name) }], "Add person", (v) => {
  DB.members.push({ name: v.name, email: v.email, title: v.title, status: "active", last: "Never", mfa: false });
  DB.departments.find((d) => d.name === v.dept).people.push(v.name); log("company.member.added", v.name); paint(); toast("Person added");
});
ACT.editPerson = (el) => {
  const m = memberByName(el.dataset.name);
  openOverlay("drawer", m.name, `<form class="stack" data-submit="savePerson" data-name="${esc(m.name)}"><label class="field">Title<input name="title" value="${esc(m.title)}"></label><label class="field">Status<select name="status">${options(["active", "disabled"], m.status)}</select></label><div><button class="btn primary">Save details</button></div></form>
    <div><h3>Roles</h3>${DB.assignments.map((a, i) => a.person === m.name ? `<p class="row"><span class="grow">${a.role}</span><button class="btn sm danger" data-act="revokeRole" data-i="${i}">Revoke</button></p>` : "").join("")}
      <form class="row" data-submit="assign" data-name="${esc(m.name)}"><select class="grow" name="role" aria-label="Role">${options(DB.roles.map(([, n]) => n))}</select><button class="btn">Assign</button></form></div>
    <div class="row"><button class="btn" data-act="resetPassword">Reset password</button><button class="btn" data-act="resetMfa" data-name="${esc(m.name)}">Reset two-step sign-in</button></div>`);
};
ACT.savePerson = (f) => { Object.assign(memberByName(f.dataset.name), { title: f.title.value, status: f.status.value }); closeOverlay(); paint(); toast("Details saved"); };
ACT.assign = (f) => {
  const role = f.role.value, person = f.dataset.name;
  if (["Owner", "Security admin"].includes(role)) return toast("Elevated roles need a proposal and the owner's approval.");
  DB.assignments.push({ person, role }); log("company.role.assigned", `${role}, ${person}`); paint(); ACT.editPerson({ dataset: { name: person } });
};
ACT.resetPassword = () => ask("Reset password", [{ name: "p", label: "New temporary password", type: "password" }], "Reset password", () => toast("Password reset, the person is signed out everywhere"));
ACT.resetMfa = (el) => confirmThen("Reset two-step sign-in?", "The person sets it up again at the next sign-in.", "Reset", () => { memberByName(el.dataset.name).mfa = false; paint(); toast("Two-step sign-in reset"); });
ACT.fallback = (el) => { DB.models.find((m) => m.code === el.dataset.code).fallback = el.value; toast("Fallback saved"); };
ACT.testModel = (el) => { el.textContent = "Testing"; el.disabled = true; setTimeout(() => { el.textContent = "Test"; el.disabled = false; toast(`${el.dataset.code} answered in 1.2 s`); }, 900); };
ACT.editModel = (el) => {
  const m = DB.models.find((x) => x.code === el.dataset.code);
  ask(m ? `Edit ${m.code}` : "Add model profile", [...(m ? [] : [{ name: "code", label: "Profile code" }]), { name: "provider", label: "Provider", type: "select", options: ["Ollama", "vLLM", ...(DB.hosted ? ["Anthropic", "OpenAI-compatible API"] : [])], value: m?.provider }, { name: "name", label: "Model", value: m?.name }, { name: "purpose", label: "Purpose", value: m?.purpose }, { name: "status", label: "Status", type: "select", options: ["active", "disabled"], value: m?.status }], "Save profile", (v) => {
    if (m) Object.assign(m, v); else DB.models.push({ ...v, fallback: "" }); paint(); toast("Profile saved");
  });
};
ACT.route = (el) => { const w = el.dataset.ws; DB.routes[w] ??= [...DB.routes["Company default"]]; DB.routes[w][el.dataset.i] = el.value; paint(); toast("Routing saved"); };
ACT.resetRoute = (el) => { delete DB.routes[el.dataset.ws]; paint(); toast("Using the company default"); };
ACT.hosted = (el) => { DB.hosted = el.checked; log("ai.hosted_opt_in", el.checked ? "On" : "Off"); toast(el.checked ? "Hosted providers allowed" : "Hosted providers blocked"); };
ACT.csv = () => {
  const csv = [["When", "Who", "Action", "Resource", "Result"], ...DB.audit].map((r) => r.map((c) => `"${String(c).replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([csv])), download: "audit.csv" }); a.click(); URL.revokeObjectURL(a.href);
};
ACT.saved = () => toast("Saved");
ACT.retention = (el) => { DB.settings.retention = el.value; toast("Settings saved"); };
ACT.applyRetention = () => confirmThen("Apply retention now?", "Chats older than the limit are deleted for good.", "Apply", () => toast("Retention applied"));
ACT.backupMode = (el) => { DB.settings.backup = el.value; toast(`Backups: ${el.value}`); };
ACT.backupNow = () => toast("Backup started");
ACT.reindex = () => toast("Indexing retry queued");
ACT.rebuild = () => toast("Graph rebuild started");

/* ---------- Account, notifications, planned ---------- */
SCREENS.account = () => `<div class="pagehead"><h1>Account and privacy</h1></div><div class="stack narrow">
  ${panel("Password", `<form class="stack" data-submit="password"><label class="field">Current password<input type="password" required autocomplete="current-password"></label><label class="field">New password<input type="password" minlength="12" required autocomplete="new-password"></label><div><button class="btn">Change password</button></div></form>`, "", true)}
  ${panel("Two-step sign-in", `<p>${UI.mfa ? "On. A code from your authenticator app is asked at sign-in." : "Off. Add a second step with an authenticator app."}</p><div class="row">${UI.mfa ? `<button class="btn" data-act="codes">New recovery codes</button><button class="btn danger" data-act="mfaOff">Turn off</button>` : `<button class="btn primary" data-act="mfaOn">Set up</button>`}</div>`, "", true)}
  ${panel("Your data", `<p>Download everything Abteilo stores about you.</p><div class="row"><button class="btn" data-act="exportData">Export my data</button><button class="btn danger" data-act="deleteAll">Delete all chats</button></div>`, "", true)}</div>`;
ACT.password = (f) => { f.reset(); toast("Password changed, other sessions signed out"); };
const showCodes = () => openOverlay("modal", "Recovery codes", `<p>Save these now. Each one works once.</p><pre>7F2K-91QD\nM4XA-22LP\nTR8C-05VN\nHJ6W-73BE</pre>`, `<footer><button class="btn primary" data-act="close">I saved them</button></footer>`);
ACT.mfaOn = () => ask("Set up two-step sign-in", [{ name: "code", label: "6-digit code from your app" }], "Confirm", () => { UI.mfa = true; paint(); showCodes(); }, "Add the key JBSW Y3DP EHPK 3PXP in your authenticator app.");
ACT.codes = showCodes;
ACT.mfaOff = () => ask("Turn off two-step sign-in", [{ name: "code", label: "6-digit code" }], "Turn off", () => { UI.mfa = false; paint(); toast("Two-step sign-in is off"); });
ACT.exportData = () => toast("Export prepared (mockup, no file)");
ACT.deleteAll = () => confirmThen("Delete all your chats?", "This cannot be undone.", "Delete all", () => { CHATS.splice(0); CHATS.push({ id: "c0", title: "New chat", messages: [] }); toast("All chats deleted"); });

SCREENS.notifications = () => `<div class="pagehead"><h1>Notifications</h1></div>${panel("Needs your decision", table(["Request", "From", "Status"], waiting().map((r) => `<tr tabindex="0" data-act="openRequest" data-id="${r.id}"><td>${esc(r.title)}</td><td>${esc(r.who)}</td><td>${status(r.status)}</td></tr>`), "All caught up."))}`;

const PLANNED = {
  memory: ["Memory and decisions", table(["Memory or decision", "Source", "Retention"], [`<tr><td>Clamp supplier changed in November</td><td>A17 validation plan</td><td>2 years</td></tr>`])],
  messages: ["Messages", `<div class="body"><p><b>Lena Weber</b> Can you check the certificate today?</p><div class="row"><input class="grow" placeholder="Write a message" aria-label="Message" disabled><button class="btn" disabled>Send</button></div></div>`],
  studio: ["Document studio", `<div class="body"><h3>A17 validation plan</h3><p>Original paragraph and your proposed revision side by side.</p></div>`],
  integrations: ["Integrations", table(["System", "State"], ["Email", "Calendar", "Code repository"].map((x) => `<tr><td>${x}</td><td>${status("", "Not connected")}</td></tr>`))],
};
SCREENS.planned = (key) => { const [title, body] = PLANNED[key] ?? PLANNED.memory; return `<div class="pagehead"><h1>${title}</h1>${needsBackend("planned, nothing is saved")}</div><div class="note warn">Preview with sample data.</div><br>${panel(title, body)}`; };
