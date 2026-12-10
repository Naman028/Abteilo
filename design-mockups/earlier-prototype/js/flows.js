/* Workflow builder: a node canvas (pan, zoom, drag, connect order, test run) plus versions, runs and exceptions.
   The backend today stores an ordered list of stages with optional amount thresholds; the canvas edits exactly that.
   Anything beyond it is tagged "Needs backend". */
const APPROVERS = { finance: "Finance", department_lead: "Department lead", owner: "Owner" };
const FLOW = {
  stages: [
    { name: "Finance review", approver: "finance", min: null },
    { name: "Lead sign-off", approver: "department_lead", min: 2000 },
    { name: "Owner approval", approver: "owner", min: 10000 },
  ],
  published: 2, dirty: false, on: true,
  history: [
    { v: 2, status: "published", notes: "Lead signs from 2,000 EUR", by: "Olivia Bina", date: "9 Dec", stages: 3 },
    { v: 1, status: "retired", notes: "Finance only", by: "Olivia Bina", date: "17 Nov", stages: 1 },
  ],
};
const stagesFor = (amount) => FLOW.stages.filter((s) => !s.min || amount >= s.min);

const NODE_W = 196, GAP = 40, ROW = 140;
const view = { x: 24, y: 40, z: 1 };   // the first visit fits the whole flow into the canvas
let positions = {};            // node key -> [x, y] after the user drags
let selected = 0, testAmount = null;

function nodes() {
  const list = [{ key: "start", type: "trigger", title: "Purchase submitted", sub: "Trigger" },
    ...FLOW.stages.map((s, i) => ({ key: s, i, type: "stage", title: s.name, sub: APPROVERS[s.approver], cond: s.min ? `From ${euro(s.min)}` : "Every request" })),
    { key: "end", type: "end", title: "Approved", sub: "Budget checked here" }];
  return list.map((n, i) => {
    const id = n.type === "stage" ? n.i : n.type;
    const [x, y] = positions[n.type === "stage" ? FLOW.stages[n.i].uid ??= Math.random().toString(36).slice(2) : n.type] ?? [i * (NODE_W + GAP), i % 2 ? ROW : 40];
    return { ...n, id, x, y };
  });
}
const skipped = (n) => testAmount != null && n.type === "stage" && FLOW.stages[n.i].min > testAmount;
function edges(list) {
  return list.slice(1).map((b, i) => {
    const a = list[i], x1 = a.x + NODE_W, y1 = a.y + 40, x2 = b.x, y2 = b.y + 40, c = Math.max(40, Math.abs(x2 - x1) / 2);
    return `<path class="edge${testAmount != null ? " live" : ""}${skipped(b) ? " skipped" : ""}" style="animation-delay:${i * 90}ms" d="M${x1} ${y1} C${x1 + c} ${y1} ${x2 - c} ${y2} ${x2} ${y2}"/>`;
  }).join("");
}
function canvas() {
  const list = nodes();
  return `<div class="canvas-wrap"><div class="canvas-tools">
      <button class="btn sm" data-act="zoom" data-by="0.15" aria-label="Zoom in">+</button><button class="btn sm" data-act="zoom" data-by="-0.15" aria-label="Zoom out">−</button>
      <button class="btn sm" data-act="fit">Fit</button><button class="btn sm" data-act="tidy">Tidy up</button></div>
    <div class="canvas" id="canvas"><div class="plane" id="plane" style="transform:translate(${view.x}px,${view.y}px) scale(${view.z})">
      <svg class="edges" id="edges">${edges(list)}</svg>
      ${list.map((n, i) => `<div class="node ${n.type}${n.i === selected ? " selected" : ""}${skipped(n) ? " skipped" : ""}${testAmount != null && !skipped(n) ? " pass" : ""}" tabindex="0" data-node="${i}" style="left:${n.x}px;top:${n.y}px;--d:${i * 90}ms">
        <span class="node-icon">${icon(n.type === "trigger" ? "send" : n.type === "end" ? "check" : "people")}</span><span class="grow"><b>${esc(n.title)}</b><span>${esc(n.sub)}</span></span>
        ${n.cond ? `<span class="cond">${n.cond}</span>` : ""}</div>`).join("")}
    </div></div></div>`;
}
function inspector() {
  const s = FLOW.stages[selected];
  if (!s) return `<p class="muted">Select a stage on the canvas to edit it.</p>`;
  return `<label class="field">Stage name<input data-act="stage" data-field="name" value="${esc(s.name)}"></label>
    <label class="field">Who signs<select data-act="stage" data-field="approver">${options(Object.entries(APPROVERS), s.approver)}</select></label>
    <label class="field">From amount in EUR, empty means every request<input type="number" min="0" data-act="stage" data-field="min" value="${s.min ?? ""}"></label>
    <div class="row"><button class="btn sm" data-act="shift" data-by="-1" ${selected === 0 ? "disabled" : ""}>Move earlier</button><button class="btn sm" data-act="shift" data-by="1" ${selected === FLOW.stages.length - 1 ? "disabled" : ""}>Move later</button>
    <button class="btn sm danger" data-act="removeStage" ${s.approver === "finance" ? 'disabled title="Finance signs every request"' : ""}>Remove</button></div>
    <p class="small muted">One person signs at most one stage of a request.</p>`;
}
const BUILD = () => `<div class="row addbar"><span class="muted">Add a step</span>
    ${Object.entries(APPROVERS).map(([k, t]) => `<button class="btn sm" data-act="addStage" data-approver="${k}">${icon("plus")} ${t} sign-off</button>`).join("")}
    <span class="grow"></span><span class="small muted">Later: parallel branch, send a message, call a system, wait</span>${needsBackend("the workflow engine runs ordered purchase stages only")}
  </div><div class="builder">
  ${canvas()}
  <aside class="panel inspector"><header><h2>Stage settings</h2></header><div class="body stack">${inspector()}
    <form class="stack tester" data-submit="test"><label class="field">Test an amount in EUR<input type="number" min="1" name="amount" value="${testAmount ?? ""}" placeholder="3000" required></label>
    <button class="btn">Run test</button>${testAmount != null ? `<p class="small">${euro(testAmount)} is signed by ${stagesFor(testAmount).map((s) => esc(APPROVERS[s.approver])).join(", then ")}.</p>` : ""}</form>
  </div></aside></div>`;

const RUNS = () => panel("Run history", table(["Request", "Requester", "Amount", "Stages", "Status"], DB.requests.filter((r) => r.kind === "purchase").map((r) =>
  `<tr tabindex="0" data-act="openRun" data-id="${r.id}"><td>${esc(r.title)}</td><td>${esc(r.who)}</td><td class="num">${euro(r.amount)}</td><td class="num">${stagesFor(r.amount).length}</td><td>${status(r.status)}</td></tr>`)));
ACT.openRun = (el) => { const r = DB.requests.find((x) => x.id === el.dataset.id); openOverlay("drawer", r.title, `${trail(r)}<dl class="facts"><dt>Amount</dt><dd>${euro(r.amount)}</dd><dt>Workflow</dt><dd>Purchase review v${FLOW.published}</dd><dt>Note</dt><dd>${esc(r.note ?? "None")}</dd></dl>`); };

const VERSIONS = () => panel("Version history", table(["Version", "Status", "Stages", "Notes", "Published by"], FLOW.history.map((h) =>
  `<tr><td class="num">v${h.v}</td><td>${status(h.status)}</td><td class="num">${h.stages}</td><td>${esc(h.notes)}</td><td>${esc(h.by)}, ${h.date}</td></tr>`)));

const EXCEPTIONS = () => panel("Signing exceptions", table(["Member", "Reason", "Valid until", ""], DB.settings.signingExceptions.map((x, i) =>
  `<tr><td>${esc(x.member)}</td><td>${esc(x.reason)}</td><td>${day(x.until)}</td><td class="r"><button class="btn sm danger" data-act="dropException" data-i="${i}">Revoke</button></td></tr>`), "No signing exceptions."),
  `<button class="btn sm" data-act="grantException">Grant exception</button>`);

const FIXED = () => `<div class="stack">${[["Leave", "Employee requests, HR specialist decides. Balance is checked."], ["Role change", "IT administrator proposes, a second person approves. Elevated roles need the owner."]].map(([t, d]) => panel(t, `<p>${d}</p>`, status("", "Fixed rule"), true)).join("")}</div>`;
const TEMPLATES = () => panel("Templates", table(["Template", "Steps", ""], [["Employee onboarding", "HR, IT access, department lead"], ["Contract review", "Legal, finance, owner"], ["Equipment return", "Manager, IT"]].map(([n, s]) =>
  `<tr><td>${n}</td><td class="muted">${s}</td><td class="r">${needsBackend("only purchase review has an engine")}</td></tr>`)));

SCREENS.workflows = () => {
  const t = UI.wtab ?? "build";
  const body = { build: BUILD, runs: RUNS, versions: VERSIONS, exceptions: EXCEPTIONS, fixed: FIXED, templates: TEMPLATES }[t]();
  return `<div class="pagehead"><h1>Purchase review</h1>${!FLOW.on ? status("", "Turned off") : FLOW.dirty ? status("draft", "Unpublished changes") : status("published", `Published v${FLOW.published}`)}<span class="grow"></span>
    ${FLOW.on ? `<button class="btn" data-act="turnOff">Turn off</button>` : ""}<button class="btn" data-act="saveDraft" ${FLOW.dirty ? "" : "disabled"}>Save draft</button><button class="btn primary" data-act="publish" ${FLOW.dirty || !FLOW.on ? "" : "disabled"}>Publish</button></div>
  ${tabs("wtab", [["build", "Builder"], ["runs", "Run history"], ["versions", "Versions"], ["exceptions", "Signing exceptions"], ["fixed", "How leave and access work"], ["templates", "More templates"]], t)}${body}`;
};

AFTER.workflows = () => {
  const el = $("#canvas");
  if (!el) return;
  if (!UI.fitted && el.clientWidth) { UI.fitted = true; return ACT.fit(); }
  const plane = $("#plane");
  const apply = () => { plane.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.z})`; el.style.backgroundPosition = `${view.x}px ${view.y}px`; };
  apply();
  el.addEventListener("pointerdown", (e) => {
    const nodeEl = e.target.closest(".node");
    const list = nodes();
    const n = nodeEl && list[Number(nodeEl.dataset.node)];
    const start = { x: e.clientX, y: e.clientY, ox: n ? n.x : view.x, oy: n ? n.y : view.y };
    let moved = false;
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (m) => {
      const dx = m.clientX - start.x, dy = m.clientY - start.y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      if (!n) { view.x = start.ox + dx; view.y = start.oy + dy; return apply(); }
      n.x = start.ox + dx / view.z; n.y = start.oy + dy / view.z;
      positions[n.type === "stage" ? FLOW.stages[n.i].uid : n.type] = [n.x, n.y];
      nodeEl.style.left = n.x + "px"; nodeEl.style.top = n.y + "px";
      $("#edges").innerHTML = edges(list);
    };
    el.onpointerup = () => {
      el.onpointermove = el.onpointerup = null;
      if (!moved && n?.type === "stage") { selected = n.i; paint(); }
    };
  });
  el.addEventListener("keydown", (e) => {
    const nodeEl = e.target.closest(".node");
    const n = nodeEl && nodes()[Number(nodeEl.dataset.node)];
    if (e.key === "Enter" && n?.type === "stage") { selected = n.i; paint(); }
  });
  el.addEventListener("wheel", (e) => { if (!e.ctrlKey) return; e.preventDefault(); view.z = Math.min(1.5, Math.max(.5, view.z - e.deltaY / 500)); apply(); }, { passive: false });
};
const changed = () => { FLOW.dirty = true; testAmount = null; paint(); };
ACT.zoom = (el) => { view.z = Math.min(1.5, Math.max(.5, view.z + Number(el.dataset.by))); paint(); };
ACT.fit = () => {
  const list = nodes(), w = Math.max(...list.map((n) => n.x)) + NODE_W - Math.min(...list.map((n) => n.x));
  view.z = Math.min(1, Math.max(.5, ($("#canvas").clientWidth - 48) / w));
  view.y = Math.max(40, ($("#canvas").clientHeight - (ROW + 100) * view.z) / 3);
  view.x = 24 - Math.min(...list.map((n) => n.x)) * view.z; paint();
};
ACT.tidy = () => { positions = {}; paint(); ACT.fit(); };
ACT.addStage = (el) => {
  const a = el.dataset.approver;
  if (FLOW.stages.some((s) => s.approver === a)) return toast(`There is already a ${APPROVERS[a].toLowerCase()} stage.`);
  FLOW.stages.push({ name: `${APPROVERS[a]} sign-off`, approver: a, min: 2000 });
  selected = FLOW.stages.length - 1; positions = {}; changed(); toast("Stage added");
};
ACT.removeStage = () => { FLOW.stages.splice(selected, 1); selected = 0; positions = {}; changed(); };
ACT.shift = (el) => {
  const to = selected + Number(el.dataset.by);
  [FLOW.stages[selected], FLOW.stages[to]] = [FLOW.stages[to], FLOW.stages[selected]];
  selected = to; positions = {}; changed();
};
ACT.stage = (el) => { const f = el.dataset.field; FLOW.stages[selected][f] = f === "min" ? (Number(el.value) || null) : el.value; changed(); };
ACT.test = (form) => { testAmount = Number(form.amount.value); paint(); };
ACT.saveDraft = () => { toast("Draft saved"); };
ACT.publish = () => ask("Publish this workflow", [{ name: "notes", label: "What changed and why", type: "textarea" }], "Publish", (v) => {
  FLOW.history.forEach((h) => { h.status = "retired"; });
  FLOW.published += 1; FLOW.dirty = false; FLOW.on = true;
  FLOW.history.unshift({ v: FLOW.published, status: "published", notes: v.notes, by: DB.me, date: "10 Dec", stages: FLOW.stages.length });
  log("workflow.published", `Purchase review v${FLOW.published}`); paint(); toast("Published");
}, "Requests already running keep the version they started with.");
ACT.turnOff = () => confirmThen("Turn off the workflow?", "New purchases then need a single finance decision.", "Turn off", () => {
  FLOW.on = false; FLOW.history.forEach((h) => { h.status = "retired"; }); paint(); toast("Workflow turned off");
});
ACT.grantException = () => ask("Grant a signing exception", [
  { name: "member", label: "Member", type: "select", options: PEOPLE }, { name: "reason", label: "Reason", type: "textarea" }, { name: "until", label: "Valid until", type: "date" },
], "Grant exception", (v) => { DB.settings.signingExceptions.push(v); log("workflow.exception_granted", v.member); paint(); toast("Exception granted"); },
  "This lets one person sign more than one stage until the date you set.");
ACT.dropException = (el) => { DB.settings.signingExceptions.splice(Number(el.dataset.i), 1); paint(); toast("Exception revoked"); };
