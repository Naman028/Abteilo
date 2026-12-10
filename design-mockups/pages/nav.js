/* Wires the static copies together so the app's flow can be clicked through. Nothing is saved. */
(() => {
  const page = location.pathname.split("/").pop().replace(".html", "") || "index";
  const go = (name) => { location.href = name + ".html"; };
  const back = (fallback) => (history.length > 1 ? history.back() : go(fallback));
  const note = (message) => {
    document.querySelector(".flow-note")?.remove();
    const n = Object.assign(document.createElement("div"), { className: "flow-note", textContent: message });
    n.setAttribute("role", "status");
    document.body.append(n);
    setTimeout(() => n.remove(), 2600);
  };
  const theme = (name) => {
    try { localStorage.setItem("ui-pages-theme", name); } catch { /* storage blocked */ }
    if (name === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = name;
  };
  // The theme switch shows the chosen theme; its highlight slides to the new choice.
  const markTheme = () => {
    let name = "system";
    try { name = localStorage.getItem("ui-pages-theme") || "system"; } catch { /* storage blocked */ }
    document.querySelectorAll(".theme-switch").forEach((sw) => {
      const buttons = [...sw.querySelectorAll("button")];
      buttons.forEach((b, i) => {
        const on = b.textContent.trim().toLowerCase() === name;
        b.classList.toggle("active", on);
        b.setAttribute("aria-checked", String(on));
        if (on) sw.style.setProperty("--i", i);
      });
      sw.style.setProperty("--n", buttons.length);
    });
  };
  try { theme(localStorage.getItem("ui-pages-theme") || "system"); } catch { /* storage blocked */ }
  markTheme();

  // The menu keeps its place between pages: same scroll position, same open or closed groups.
  const side = document.querySelector(".sidebar");
  if (side) {
    let kept = {};
    try { kept = JSON.parse(sessionStorage.getItem("sidebar") || "{}"); } catch { /* storage blocked */ }
    side.querySelectorAll(".nav-toggle").forEach((t, i) => {
      if (!kept.closed?.includes(i)) return;
      t.setAttribute("aria-expanded", "false");
      for (let n = t.nextElementSibling; n; n = n.nextElementSibling) n.hidden = true;
    });
    side.scrollTop = kept.top || 0;
    const active = side.querySelector("a.active");
    if (active) {
      const a = active.getBoundingClientRect(), r = side.getBoundingClientRect();
      if (a.top < r.top || a.bottom > r.bottom) active.scrollIntoView({ block: "center" });
    }
    addEventListener("pagehide", () => {
      const closed = [...side.querySelectorAll(".nav-toggle")].map((t, i) => (t.getAttribute("aria-expanded") === "false" ? i : -1)).filter((i) => i >= 0);
      try { sessionStorage.setItem("sidebar", JSON.stringify({ top: side.scrollTop, closed })); } catch { /* storage blocked */ }
    });
  }

  /* Pages by what a row, search result or card says. First match wins. */
  const BY_TEXT = [
    [/leave for jonas|decide leave|^leave/i, "approvals-leave"], [/finance_approver|security_admin|access/i, "approvals-access"],
    [/torque|monitor arm|espresso/i, "approvals"], [/line a retrofit|test bench|supplier portal|^A17|^B04|^C09/i, "work-hub--project"],
  ];
  const SEARCH = { "Today": "today", "Work Hub": "work-hub", "My requests": "my-requests", "Approvals": "approvals", "Assistant": "assistant",
    "Knowledge": "knowledge", "Workflows": "workflows", "Reports": "reports", "Departments": "departments", "Notifications": "notifications",
    "Messages (planned)": "messages", "Messages": "messages", "Memory (planned)": "memory", "Document studio (planned)": "document-studio", "Account & privacy": "account" };
  const byText = (text) => BY_TEXT.find(([re]) => re.test(text))?.[1];

  function click(e) {
    const hit = (selector) => e.target.closest(selector);
    // Working widgets handle themselves. The path is taken from the event, because a widget may
    // already have redrawn and removed the clicked element by the time this runs.
    if (e.composedPath().some((n) => n.dataset && "live" in n.dataset) || !e.target.isConnected) return;
    const tab = hit("[data-go]");
    if (tab) return go(tab.dataset.go.replace(".html", ""));
    if (hit(".menu-btn")) return document.querySelector(".shell").classList.toggle("nav-open");
    if (hit(".scrim")) return document.querySelector(".drawer, [role=dialog]") ? back("work-hub") : document.querySelector(".shell").classList.remove("nav-open");
    if (hit(".search-trigger")) return go("search");
    if (hit(".avatar-btn")) return page === "account-menu" ? back("today") : go("account-menu");
    if (hit("[aria-label^=Close]")) return back("work-hub");
    if (e.target.matches(".palette-backdrop")) return back("today");

    const toggle = hit(".nav-toggle");
    if (toggle) {
      const open = toggle.getAttribute("aria-expanded") !== "false";
      toggle.setAttribute("aria-expanded", String(!open));
      for (let n = toggle.nextElementSibling; n; n = n.nextElementSibling) n.hidden = open;
      return;
    }

    const link = hit("a[href]");
    if (link && link.getAttribute("href") !== "#") return;              // real links already work
    const control = hit("button, a, [role=option], .palette li, li.palette-item, tr.selectable");
    const row = control || hit("li");
    if (!row) return;
    const text = row.textContent.trim().replace(/\s+/g, " ");
    e.preventDefault();

    if (row.matches(".menu-item")) return go(/sign out/i.test(text) ? "login" : "account");
    if (/^(Light|Dark|System)$/.test(text)) { theme(text.toLowerCase()); return markTheme(); }
    if (page === "search" && row.matches("li")) {
      const label = text.replace(/ ?(Page|Department|Administration|Decision|Request)$/, "");
      return go(SEARCH[label] || byText(label) || "today");
    }
    if (page === "login") return go("today");
    if (/^New project$/i.test(text)) return go("work-hub--new-project");
    if (/^(List|Board|Timeline)$/.test(text) && page.startsWith("work-hub")) return go(text === "List" ? "work-hub" : "work-hub--" + text.toLowerCase());
    if (/^Cancel$/i.test(text) && page === "work-hub--new-project") return back("work-hub");
    if (row.matches(".new-chat")) return go("assistant");
    if (row.closest(".chat-history") && /A17/.test(text)) return go("assistant--chat");
    if (/\?$|^Summarise|^Make me/.test(text)) return go("assistant--chat");
    if (/^Manage models$/.test(text)) return go("admin-models");
    if (/Active people$/.test(text)) return go("admin-people");
    if (/Departments$/.test(text) && row.matches(".stat")) return go("admin-settings--departments");
    if (/AI calls/.test(text)) return go("admin-overview--ai-usage");
    if (/^Open the review/.test(text)) return go("approvals");
    if (row.matches(".work-row, .note-row, .priority, .cell-link, .board-card, tr.selectable, .row-select") && !page.startsWith("workflows")) {
      const target = byText(text.replace(/^[A-Z]{2} /, ""));
      if (target && target !== page) return go(target);
      return note("This item has no separate page in the static copy.");
    }
    note("Static copy: in the app this would run. Nothing is saved here.");
  }
  document.addEventListener("click", click);
  document.addEventListener("submit", (e) => {
    if (e.composedPath().some((n) => n.dataset && "live" in n.dataset) || !e.target.isConnected || e.target.closest(".side")) return;
    e.preventDefault();
    if (page === "login") go("today");
    else if (page === "today") go("assistant--chat");
  });
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); go("search"); }
    if (e.key === "Escape" && ["search", "account-menu"].includes(page)) back("today");
  });

  if (page !== "index") {
    const all = Object.assign(document.createElement("a"), { className: "all-screens", href: "index.html", textContent: "All screens" });
    // In the top bar next to the date, so it never covers a page; floating only on pages without one.
    const date = document.querySelector(".topbar-date");
    if (date) { all.classList.add("in-bar"); date.after(all); } else document.body.append(all);
  }
})();
