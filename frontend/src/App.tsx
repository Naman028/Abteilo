import { KeyboardEvent as ReactKeyboardEvent, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";
import { ApiError, api } from "./api";
import { MeContext, hasCompany } from "./hooks";
import type { Me } from "./types";
import { WorkContext, useWork, useWorkLoader } from "./work";
import Login from "./pages/Login";
import Today from "./pages/Today";
import WorkPage from "./pages/Work";
import AssistantPage from "./pages/AssistantPage";
import Knowledge from "./pages/Knowledge";
import WorkspacePage from "./pages/Workspace";
import MyRequests from "./pages/MyRequests";
import Privacy from "./pages/Privacy";
import OwnerConsole, { ADMIN_PAGES } from "./pages/owner/OwnerConsole";
import WorkHub from "./pages/WorkHub";
import { DepartmentsPage, NotificationsPage, ReportsPage } from "./pages/Hub";
import { IntegrationsPage, MemoryPage, StudioPage } from "./pages/Planned";
import Messages from "./pages/Messages";
import WorkflowsPage from "./pages/Workflows";
import WorkflowEditor from "./pages/workflows/Editor";

/** Old /work/<kind>:<id> links (bookmarks, history) now live under Approvals. */
function LegacyWorkLink() {
  const { itemKey } = useParams();
  return <Navigate to={`/approvals/${itemKey ?? ""}`} replace />;
}

const ADMIN_ICONS: Record<string, ReactNode> = {
  overview: Icon.report, people: Icon.people, models: Icon.assistant, audit: Icon.shield, settings: Icon.admin,
};
import { DeptMark, initials } from "./components/ui";
import { Icon } from "./components/icons";
import { type Theme, getTheme, setTheme } from "./theme";
import { Brand } from "./components/Mark";
import { BellButton, BellPanel } from "./components/Bell";

const THEMES: [Theme, string][] = [["light", "Light"], ["dark", "Dark"], ["system", "System"]];

function ThemeSwitch() {
  const [theme, choose] = useState<Theme>(getTheme);
  return (
    <div className="theme-switch" role="radiogroup" aria-label="Theme"
         style={{ ["--n" as string]: THEMES.length, ["--i" as string]: Math.max(0, THEMES.findIndex(([v]) => v === theme)) }}>
      {THEMES.map(([value, label]) => (
        <button key={value} type="button" role="radio" aria-checked={theme === value}
                className={theme === value ? "active" : ""} onClick={() => { setTheme(value); choose(value); }}>
          {label}
        </button>
      ))}
    </div>
  );
}

export default function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);

  const refresh = useCallback(() => {
    api.get<Me>("/api/me").then(setMe, (_e: ApiError) => setMe(null));
  }, []);
  useEffect(refresh, [refresh]);

  if (me === undefined) return <div className="login-wrap sub">Loading…</div>;
  if (me === null) return <Login onLogin={setMe} />;

  const logout = async () => {
    await api.post("/api/auth/logout");
    setMe(null);
  };
  return (
    <MeContext.Provider value={{ me, refresh }}>
      <Shell me={me} logout={logout} />
    </MeContext.Provider>
  );
}

function Shell({ me, logout }: { me: Me; logout: () => void }) {
  const work = useWorkLoader(me);
  const isOwner = hasCompany(me, "company.settings.manage") || hasCompany(me, "report.executive.read");
  const [navOpen, setNavOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const location = useLocation();
  useEffect(() => setNavOpen(false), [location.pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <WorkContext.Provider value={work}>
      <div className={`shell${navOpen ? " nav-open" : ""}`}>
        <Sidebar me={me} isOwner={isOwner} />
        <div className="frame">
          <TopBar me={me} logout={logout} onMenu={() => setNavOpen((o) => !o)} onSearch={() => setPaletteOpen(true)} />
          <main className="main" id="main">
            <Routes>
              <Route path="/" element={<Today />} />
              <Route path="/work" element={<WorkHub />} />
              <Route path="/work/:itemKey" element={<LegacyWorkLink />} />
              <Route path="/approvals" element={<WorkPage />} />
              <Route path="/approvals/:itemKey" element={<WorkPage />} />
              <Route path="/assistant" element={<AssistantPage />} />
              <Route path="/knowledge" element={<Knowledge />} />
              <Route path="/departments" element={<DepartmentsPage />} />
              <Route path="/w/:departmentId" element={<WorkspacePage />} />
              <Route path="/requests" element={<MyRequests />} />
              <Route path="/notifications" element={<NotificationsPage />} />
              <Route path="/reports" element={<ReportsPage />} />
              <Route path="/workflows" element={<WorkflowEditor />} />
              <Route path="/workflows/rules" element={<WorkflowsPage />} />
              <Route path="/messages" element={<Messages />} />
              <Route path="/memory" element={<MemoryPage />} />
              <Route path="/studio" element={<StudioPage />} />
              <Route path="/privacy" element={<Privacy />} />
              <Route path="/account" element={<Navigate to="/privacy" replace />} />
              {isOwner && <Route path="/owner" element={<OwnerConsole />} />}
              {isOwner && <Route path="/owner/:section" element={<OwnerConsole />} />}
              {isOwner && <Route path="/integrations" element={<IntegrationsPage />} />}
              <Route path="*" element={<Navigate to="/" />} />
            </Routes>
          </main>
        </div>
        {navOpen && <button className="scrim" aria-label="Close menu" onClick={() => setNavOpen(false)} />}
      </div>
      {paletteOpen && <CommandPalette me={me} isOwner={isOwner} onClose={() => setPaletteOpen(false)} />}
    </WorkContext.Provider>
  );
}

function Sidebar({ me, isOwner }: { me: Me; isOwner: boolean }) {
  const { items } = useWork();
  const waiting = items.filter((i) => i.needsMe).length;
  const [deptOpen, setDeptOpen] = useState(true);
  return (
    <aside className="sidebar" aria-label="Main menu">
      <Brand />
      <div className="workspace-chip" title="Your company">
        {Icon.building}<span className="spacer">{me.company_name}</span>
      </div>
      <nav className="nav" aria-label="Main">
        <NavLink to="/" end>{Icon.today}Today</NavLink>
        <NavLink to="/work">{Icon.work}Work Hub</NavLink>
        <NavLink to="/requests">{Icon.inbox}My requests</NavLink>
        <NavLink to="/approvals">{Icon.approve}<span className="spacer">Approvals</span>
          {waiting > 0 && <span className="count" aria-label={`${waiting} decisions waiting`}>{waiting}</span>}</NavLink>
        <div className="nav-label">Intelligence</div>
        <NavLink to="/assistant">{Icon.assistant}Assistant</NavLink>
        <NavLink to="/knowledge">{Icon.knowledge}Knowledge</NavLink>
        <NavLink to="/memory">{Icon.memory}<span className="spacer">Memory</span><span className="soon">Soon</span></NavLink>
        <div className="nav-label">Together</div>
        <NavLink to="/workflows">{Icon.flow}Workflows</NavLink>
        <NavLink to="/messages">{Icon.chat}<span className="spacer">Messages</span></NavLink>
        <NavLink to="/reports">{Icon.report}Reports</NavLink>
        <NavLink to="/departments" end>{Icon.building}Departments</NavLink>
        <NavLink to="/studio">{Icon.edit}<span className="spacer">Document studio</span><span className="soon">Soon</span></NavLink>
        <div className="nav-label">{isOwner ? "Administration" : "Account"}</div>
        {isOwner ? (
          <>
            {ADMIN_PAGES.map((p) => <NavLink key={p.key} to={`/owner/${p.key}`}>{ADMIN_ICONS[p.key]}{p.title}</NavLink>)}
            <NavLink to="/integrations">{Icon.plug}<span className="spacer">Integrations</span><span className="soon">Soon</span></NavLink>
          </>
        ) : <NavLink to="/privacy">{Icon.lock}Account &amp; privacy</NavLink>}
        {me.workspaces.length > 0 && (
          <>
            <button type="button" className="nav-label nav-toggle" aria-expanded={deptOpen} onClick={() => setDeptOpen((o) => !o)}>
              <span className="spacer">Departments</span><span className={`chev${deptOpen ? " open" : ""}`}>{Icon.chevron}</span>
            </button>
            {deptOpen && me.workspaces.map((w) => (
              <NavLink key={w.department_id} to={`/w/${w.department_id}`}><DeptMark template={w.template} name={w.name} />{w.name}</NavLink>
            ))}
          </>
        )}
      </nav>
    </aside>
  );
}

function TopBar({ me, logout, onMenu, onSearch }: { me: Me; logout: () => void; onMenu: () => void; onSearch: () => void }) {
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const [bell, setBell] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [menu]);
  const mac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);

  return (
    <header className="topbar">
      <button type="button" className="icon-btn menu-btn" aria-label="Open menu" onClick={onMenu}>{Icon.menu}</button>
      <div className="topbar-date">{new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}</div>
      <button type="button" className="search-trigger" onClick={onSearch}>
        {Icon.search}<span className="spacer">Search Abteilo…</span><kbd>{mac ? "⌘" : "Ctrl"} K</kbd>
      </button>
      <BellButton userId={me.user_id} open={bell} onToggle={() => setBell((b) => !b)} />
      {bell && <BellPanel userId={me.user_id} onClose={() => setBell(false)} />}
      <div className="user-menu" ref={menuRef}>
        <button type="button" className="avatar-btn" aria-haspopup="menu" aria-label="Account menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
          <span className="avatar">{initials(me.display_name)}</span>{Icon.chevron}
        </button>
        {menu && (
          <div className="popover" role="menu">
            <div className="who">{me.display_name}</div>
            <div className="mono sub">{me.email}</div>
            <ThemeSwitch />
            <button type="button" role="menuitem" className="menu-item" onClick={() => { setMenu(false); navigate("/privacy"); }}>Account &amp; privacy</button>
            <button type="button" role="menuitem" className="menu-item" onClick={logout}>Sign out</button>
          </div>
        )}
      </div>
    </header>
  );
}

type Command = { id: string; label: string; hint: string; run: () => void };

function CommandPalette({ me, isOwner, onClose }: { me: Me; isOwner: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const { items } = useWork();
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const go = useCallback((to: string, state?: unknown) => { onClose(); navigate(to, { state }); }, [navigate, onClose]);

  const commands = useMemo<Command[]>(() => {
    const base: Command[] = [
      { id: "today", label: "Today", hint: "Page", run: () => go("/") },
      ...([["/work", "Work Hub"], ["/requests", "My requests"], ["/approvals", "Approvals"], ["/assistant", "Assistant"],
           ["/knowledge", "Knowledge"], ["/workflows", "Workflows"], ["/reports", "Reports"], ["/departments", "Departments"],
           ["/notifications", "Notifications"], ["/messages", "Messages"], ["/memory", "Memory (planned)"],
           ["/studio", "Document studio (planned)"], ["/privacy", "Account & privacy"]] as const)
        .map(([to, label]) => ({ id: to, label, hint: "Page", run: () => go(to) })),
      ...(isOwner ? ADMIN_PAGES.map((p) => ({ id: `owner-${p.key}`, label: p.title, hint: "Administration", run: () => go(`/owner/${p.key}`) })) : []),
      ...me.workspaces.map((w) => ({ id: `w-${w.department_id}`, label: w.name, hint: "Department", run: () => go(`/w/${w.department_id}`) })),
      ...items.slice(0, 40).map((i) => ({ id: i.key, label: i.title, hint: i.needsMe ? "Decision" : "Request", run: () => go(`/approvals/${i.key}`) })),
    ];
    const needle = q.trim().toLowerCase();
    const hits = needle ? base.filter((c) => c.label.toLowerCase().includes(needle)) : base.slice(0, 12);
    if (needle) hits.push({ id: "ask", label: `Ask the assistant: “${q.trim()}”`, hint: "Assistant", run: () => go("/assistant", { ask: q.trim() }) });
    return hits;
  }, [q, me, items, isOwner, go]);

  useEffect(() => setIndex(0), [q]);
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === "Escape") onClose();
    else if (e.key === "ArrowDown") { e.preventDefault(); setIndex((i) => Math.min(i + 1, commands.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setIndex((i) => Math.max(i - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); commands[index]?.run(); }
  };

  return (
    <div className="palette-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search Abteilo" onKeyDown={onKey}>
        <div className="palette-input">
          {Icon.search}
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Go to a page, department or request…"
                 role="combobox" aria-expanded="true" aria-controls="palette-list"
                 aria-activedescendant={commands[index] ? `cmd-${commands[index].id}` : undefined} />
        </div>
        <ul id="palette-list" role="listbox">
          {commands.map((c, i) => (
            <li key={c.id} id={`cmd-${c.id}`} role="option" aria-selected={i === index}
                className={i === index ? "active" : ""} onMouseEnter={() => setIndex(i)} onClick={c.run}>
              <span className="spacer">{c.label}</span><span className="sub">{c.hint}</span>
            </li>
          ))}
          {commands.length === 0 && <li className="empty">Nothing matches.</li>}
        </ul>
      </div>
    </div>
  );
}
