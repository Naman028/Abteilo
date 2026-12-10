/* Tiny rendering core: routes are functions that return HTML, clicks go through data-act. No dependencies. */
const SCREENS = {};            // name -> (arg) => html
const ACT = {};                // data-act name -> (element, event)
const AFTER = {};              // name -> () => void, runs after a screen is painted
const UI = {};                 // per-screen view state (tab, filter, selection)

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const euro = (n) => new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(n);

const PATHS = {
  today: "M3 10.5 12 4l9 6.5V20H3zM9 20v-6h6v6", board: "M4 4h4v16H4zM10 4h4v10h-4zM16 4h4v13h-4z",
  inbox: "M4 5h16v14H4zM4 14h5l1 2h4l1-2h5", check: "M4 12.5 9.5 18 20 6", flow: "M3 4h7v6H3zM14 14h7v6h-7zM10 7h4a3 3 0 0 1 3 3v4",
  chat: "M4 5h16v11H9l-5 4z", book: "M5 4h14v16H7a2 2 0 0 1-2-2zM5 18a2 2 0 0 1 2-2h12", report: "M6 3h8l4 4v14H6zM9 12h6M9 16h6",
  building: "M5 21V4h9v17M14 9h5v12M3 21h18M8 8h3M8 12h3M8 16h3", people: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20c0-3.5 2.7-6 6-6s6 2.5 6 6M16 5a3 3 0 0 1 0 6M17 14c2.4.5 4 2.7 4 6",
  chip: "M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4", shield: "M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6z",
  cog: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2",
  lock: "M6 11h12v10H6zM9 11V7a3 3 0 0 1 6 0v4", search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5", plus: "M12 5v14M5 12h14",
  x: "M6 6l12 12M18 6 6 18", menu: "M4 6h16M4 12h16M4 18h16", bell: "M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4", send: "M4 12 20 4l-5 16-3-7z",
  stop: "M7 7h10v10H7z", sun: "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2M12 20v2M2 12h2M20 12h2", plug: "M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4",
};
const icon = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[n]}"/></svg>`;

const TONE = { approved: "ok", done: "ok", active: "ok", verified: "ok", indexed: "ok", published: "ok", healthy: "ok",
  submitted: "warn", proposed: "warn", running: "warn", pending: "warn", draft: "warn", planned: "", todo: "",
  in_progress: "info", cited: "info", blocked: "bad", rejected: "bad", failed: "bad", unsupported: "bad", conflicting: "bad", outdated: "warn", disabled: "bad" };
const LABEL = { todo: "To do", in_progress: "In progress", submitted: "Waiting", proposed: "Proposed" };
const label = (s) => LABEL[s] ?? (s ? s[0].toUpperCase() + s.slice(1).replace(/_/g, " ") : "");
const status = (s, text) => `<span class="status ${TONE[s] ?? ""}">${esc(text ?? label(s))}</span>`;
const avatar = (name) => name ? `<span class="avatar" title="${esc(name)}">${esc(name.split(/\s+/).map((w) => w[0]).slice(0, 2).join(""))}</span>` : `<span class="avatar" title="Unassigned">–</span>`;
const needsBackend = (what) => `<span class="tag backend" title="${esc(what)}">Needs backend</span>`;
const options = (list, current) => list.map((o) => {
  const [v, t] = Array.isArray(o) ? o : [o, o];
  return `<option value="${esc(v)}"${v === current ? " selected" : ""}>${esc(t)}</option>`;
}).join("");

function table(heads, rows, empty = "Nothing here yet.") {
  if (!rows.length) return `<div class="empty">${esc(empty)}</div>`;
  return `<div class="table-wrap"><table><thead><tr>${heads.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}
const panel = (title, body, actions = "", pad = false) =>
  `<section class="panel"><header><h2 class="grow">${title}</h2>${actions}</header>${pad ? `<div class="body stack">${body}</div>` : body}</section>`;
const tabs = (key, list, current) => `<div class="tabs" role="tablist">${list.map(([k, t]) =>
  `<button role="tab" aria-selected="${k === current}" data-act="tab" data-key="${key}" data-val="${k}">${t}</button>`).join("")}</div>`;
const seg = (key, list, current) => `<div class="seg">${list.map(([k, t]) =>
  `<button aria-pressed="${k === current}" data-act="tab" data-key="${key}" data-val="${k}">${t}</button>`).join("")}</div>`;
ACT.tab = (el) => { UI[el.dataset.key] = el.dataset.val; paint(); };

function toast(message) {
  const t = Object.assign(document.createElement("div"), { className: "toast", textContent: message });
  $("#toasts").append(t);
  setTimeout(() => { t.classList.add("out"); setTimeout(() => t.remove(), 250); }, 2600);
}

/* Overlays: one at a time, Escape and the scrim close it, focus returns to the opener. */
let lastFocus = null, onSubmit = null;
function openOverlay(kind, title, body, footer = "") {
  if (!$("#overlay").firstChild) lastFocus = document.activeElement;
  $("#overlay").innerHTML = `<div class="scrim" data-act="close"></div><div class="${kind}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <header><h2 class="grow">${esc(title)}</h2><button class="btn quiet sm" data-act="close" aria-label="Close">${icon("x")}</button></header>
    <div class="body">${body}</div>${footer}</div>`;
  ($("#overlay .body input, #overlay .body select, #overlay .body textarea") ?? $("#overlay header button")).focus();
}
function closeOverlay() { $("#overlay").innerHTML = ""; onSubmit = null; lastFocus?.focus?.(); }
ACT.close = closeOverlay;

/* ask("New task", [{name,label,type,options,value,required}], "Add task", values => ...) */
function ask(title, fields, submit, done, intro = "") {
  const body = (intro ? `<p class="muted">${esc(intro)}</p>` : "") + fields.map((f) => {
    const req = f.optional ? "" : " required";
    if (f.type === "select") return `<label class="field">${esc(f.label)}<select name="${f.name}">${options(f.options, f.value)}</select></label>`;
    if (f.type === "textarea") return `<label class="field">${esc(f.label)}<textarea name="${f.name}"${req}>${esc(f.value)}</textarea></label>`;
    if (f.type === "checkbox") return `<label class="check"><input type="checkbox" name="${f.name}"${f.value ? " checked" : ""}>${esc(f.label)}</label>`;
    return `<label class="field">${esc(f.label)}<input name="${f.name}" type="${f.type ?? "text"}" value="${esc(f.value)}"${req}></label>`;
  }).join("");
  openOverlay("modal", title, `<form id="ask" class="stack">${body}</form>`,
    `<footer><button class="btn" data-act="close">Cancel</button><button class="btn primary" form="ask">${esc(submit)}</button></footer>`);
  onSubmit = done;
}
const confirmThen = (title, text, verb, done) => ask(title, [], verb, done, text);

/* Routing */
let route = "";
function paint() {
  const [name = "today", arg] = location.hash.slice(2).split("/");
  const screen = SCREENS[name] ? name : "today";
  const main = $("#main");
  if (!main) return;
  const changed = route !== location.hash;
  const y = changed ? 0 : scrollY;
  const scrolls = changed ? [] : $$("[data-scroll]", main).map((e) => [e.dataset.scroll, e.scrollTop, e.scrollLeft]);
  route = location.hash;
  main.innerHTML = SCREENS[screen](arg);
  main.classList.remove("enter");
  if (changed) { void main.offsetWidth; main.classList.add("enter"); }
  window.paintShell?.(screen, arg);
  AFTER[screen]?.(arg);
  for (const [id, top, left] of scrolls) { const e = $(`[data-scroll="${id}"]`, main); if (e) { e.scrollTop = top; e.scrollLeft = left; } }
  scrollTo(0, y);
}
const go = (path) => { location.hash = "#/" + path; };

document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]");
  if (el && !el.matches("select, input")) ACT[el.dataset.act]?.(el, e);
});
document.addEventListener("change", (e) => {
  const el = e.target.closest("select[data-act], input[data-act]");
  if (el) ACT[el.dataset.act]?.(el, e);
});
document.addEventListener("submit", (e) => {
  e.preventDefault();
  if (e.target.id === "ask") {
    const values = Object.fromEntries(new FormData(e.target));
    const done = onSubmit;
    closeOverlay();
    done?.(values);
  } else ACT[e.target.dataset.submit]?.(e.target, e);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && $("#overlay").firstChild) closeOverlay();
  if (e.key === "Enter" && e.target.matches("tr[data-act]")) e.target.click();
});
