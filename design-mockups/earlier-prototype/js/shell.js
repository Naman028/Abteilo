/* App frame, sign-in, command palette, theme. */
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
document.documentElement.dataset.theme = store.get("theme") ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");

const NAV = [
  ["", [["today", "today", "Today"], ["projects", "board", "Projects"], ["requests", "inbox", "My requests"], ["approvals", "check", "Approvals"], ["workflows", "flow", "Workflows"]]],
  ["Knowledge", [["assistant", "chat", "Assistant"], ["knowledge", "book", "Knowledge"], ["reports", "report", "Reports"]]],
  ["Company", [["departments", "building", "Departments"], ["admin", "cog", "Administration"], ["account", "lock", "Account and privacy"]]],
  ["Planned", [["planned/memory", "book", "Memory"], ["planned/messages", "chat", "Messages"], ["planned/studio", "report", "Document studio"], ["planned/integrations", "plug", "Integrations"]]],
];
const pages = NAV.flatMap(([, l]) => l);

function signedIn() {
  $("#app").innerHTML = `<div class="shell"><aside class="sidebar" aria-label="Main menu"><div class="brand"><b>a</b><span>abteilo<small>${DB.company}</small></span></div><nav class="nav" id="nav"></nav></aside>
    <div class="grow"><header class="topbar"><button class="btn quiet menu-btn" data-act="menu" aria-label="Open menu">${icon("menu")}</button><span class="crumbs" id="crumbs"></span><span class="grow"></span>
      <button class="btn search-btn" data-act="palette">${icon("search")} Search <kbd>Ctrl K</kbd></button>
      <button class="btn quiet" data-act="theme" aria-label="Switch light or dark">${icon("sun")}</button>
      <button class="btn quiet" data-act="bell" aria-label="Notifications">${icon("bell")}<span class="count" id="bell"></span></button>
      <button class="btn quiet" data-act="signOut">${avatar(DB.me)} Sign out</button></header>
      <main class="main" id="main"></main></div></div>`;
  route = ""; paint();
}
window.paintShell = (screen, arg) => {
  const here = screen === "planned" ? `planned/${arg}` : screen === "dept" ? "departments" : screen;
  const n = waiting().length;
  const html = NAV.map(([group, list]) => `${group ? `<h4>${group}</h4>` : ""}${list.map(([path, ic, text]) => `<a href="#/${path}"${path === here ? ' aria-current="page"' : ""}>${icon(ic)}<span class="grow">${text}</span>${path === "approvals" && n ? `<span class="count">${n}</span>` : ""}</a>`).join("")}`).join("");
  if ($("#nav").innerHTML !== html) $("#nav").innerHTML = html;
  $("#bell").textContent = n; $("#bell").hidden = !n;
  const title = screen === "dept" ? DB.departments.find((d) => d.id === arg)?.name : pages.find(([p]) => p === here)?.[2] ?? label(screen);
  $("#crumbs").textContent = title ?? ""; document.title = `${title} | Abteilo`;
  $(".shell").classList.remove("nav-open");
};
ACT.menu = () => $(".shell").classList.toggle("nav-open");
ACT.theme = () => { const t = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; document.documentElement.dataset.theme = t; store.set("theme", t); };
ACT.bell = () => go("notifications");

ACT.palette = () => {
  openOverlay("modal", "Search Abteilo", `<input id="pal" placeholder="Go to a page, department, task or request" aria-label="Search" autocomplete="off"><div id="hits" class="hits"></div>`);
  const all = [...pages.map(([p, , t]) => [t, "Page", p]), ...DB.departments.map((d) => [d.name, "Department", `dept/${d.id}`]), ...DB.requests.map((r) => [r.title, "Request", `approvals/${r.id}`])];
  let index = 0, list = [];
  const draw = () => {
    const q = $("#pal").value.trim().toLowerCase();
    list = all.filter(([t]) => t.toLowerCase().includes(q)).slice(0, 8);
    if (q) list.push([`Ask the assistant: ${$("#pal").value}`, "Assistant", "assistant"]);
    index = Math.min(index, list.length - 1);
    $("#hits").innerHTML = list.map(([t, kind, to], i) => `<button data-act="hit" data-to="${to}" class="${i === index ? "on" : ""}"><span class="grow clip">${esc(t)}</span><span class="muted small">${kind}</span></button>`).join("");
  };
  $("#pal").addEventListener("input", () => { index = 0; draw(); });
  $("#pal").addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); index = (index + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length; draw(); }
    if (e.key === "Enter") $$("#hits button")[index]?.click();
  });
  draw(); $("#pal").focus();
};
ACT.hit = (el) => { const q = $("#pal").value.trim(); closeOverlay(); if (el.dataset.to === "assistant" && q) UI.pendingAsk = q; go(el.dataset.to); };

addEventListener("hashchange", () => { closeOverlay(); paint(); });
addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && $("#main")) { e.preventDefault(); ACT.palette(); } });
signedIn();
