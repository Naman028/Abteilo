/* Bell popup, like banking and mail apps: count on the bell, unread dot per item. */
(() => {
  const NEWS = [
    ["JB", "Torque calibration rig needs your decision", "Finance review | 6.400,00 €", "10 min ago", "approvals"],
    ["TS", "Tim Schulz proposed a role for Lena Weber", "Finance approver", "1 h ago", "approvals-access"],
    ["JB", "Jonas Becker requested leave", "2 days", "3 h ago", "approvals-leave"],
    ["A17", "A task in Line A retrofit is blocked", "Validate the new clamp design", "Yesterday", "work-hub"],
    ["AB", "Your report is ready", "Progress of all projects", "2 days ago", "reports"],
  ];
  let read, filter = "all";
  try { read = new Set(JSON.parse(sessionStorage.getItem("read") || "[4]")); } catch { read = new Set([4]); }
  const keep = () => { try { sessionStorage.setItem("read", JSON.stringify([...read])); } catch { /* storage blocked */ } };
  const close = () => document.querySelector(".bell-panel")?.remove();

  function badge() {
    const button = document.querySelector(".bell");
    if (!button) return;
    button.querySelector(".bell-count")?.remove();
    const unread = NEWS.length - read.size;
    if (unread > 0) button.insertAdjacentHTML("beforeend", `<span class="bell-count">${unread}</span>`);
  }
  function draw(panel) {
    const rows = NEWS.map((n, i) => [n, i]).filter(([, i]) => filter === "all" || !read.has(i));
    panel.innerHTML = `<header><b>Notifications</b><button class="bell-link" data-all>Mark all as read</button></header>
      <div class="bell-tabs">${[["all", "All"], ["unread", "Unread"]].map(([k, l]) => `<button data-filter="${k}" aria-pressed="${filter === k}">${l}</button>`).join("")}</div>
      <div class="bell-list">${rows.map(([[who, title, sub, when, to], i]) => `<a class="bell-item${read.has(i) ? " read" : ""}" href="${to}.html" data-item="${i}"><span class="avatar">${who}</span><span>${title}<small>${sub} | ${when}</small></span><i></i></a>`).join("") || `<p class="sub" style="padding:18px;text-align:center">You are all caught up.</p>`}</div>
      <footer><a href="notifications.html">View all notifications</a></footer>`;
  }
  function toggle() {
    if (document.querySelector(".bell-panel")) return close();
    const panel = document.createElement("div");
    panel.className = "bell-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Notifications");
    draw(panel);
    document.body.append(panel);
  }

  // Capture phase, so the popup is handled before the page's own click wiring.
  document.addEventListener("click", (e) => {
    const panel = e.target.closest(".bell-panel");
    if (e.target.closest(".bell")) { e.stopPropagation(); e.preventDefault(); return toggle(); }
    if (!panel) return close();
    e.stopPropagation();
    const item = e.target.closest("[data-item]"), tab = e.target.closest("[data-filter]");
    if (item) { read.add(Number(item.dataset.item)); return keep(); }
    if (tab) filter = tab.dataset.filter;
    else if (e.target.closest("[data-all]")) NEWS.forEach((_, i) => read.add(i));
    else return;
    keep(); badge(); draw(panel);
  }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  badge();
})();
