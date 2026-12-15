import { useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import Assistant from "../../components/Assistant";
import { TabPanel, Tabs } from "../../components/ui";
import { hasCompany, useMe } from "../../hooks";
import { Departments } from "./Departments";
import { Members } from "./People";
import { AuditLog, DataRetention, Settings, Usage } from "./Sections";
import Models from "./Models";
import { SignInSecurity } from "./SignIn";
import OverviewTab from "./Overview";

type Part = [key: string, label: string, perm: string];

/** Administration is split into pages (sidebar links); each page groups related tools as tabs. */
export const ADMIN_PAGES: { key: string; title: string; description: string; parts: Part[] }[] = [
  { key: "overview", title: "Company overview", description: "Aggregate signals, the owner briefing and AI usage, without individual productivity rankings.",
    parts: [["overview", "Overview", "report.executive.read"], ["briefing", "AI briefing", "report.executive.read"], ["usage", "AI usage", "ai.usage.read"]] },
  { key: "people", title: "People & roles", description: "Assign ordinary roles; elevated access needs a separate approval.",
    parts: [["members", "People & roles", "member.manage"]] },
  { key: "models", title: "AI models", description: "One local default, with explicit policy for external providers.",
    parts: [["models", "AI models", "model.manage"]] },
  { key: "audit", title: "Audit log", description: "A reviewable record of who did what, when and in which scope.",
    parts: [["audit", "Audit log", "audit.read"]] },
  { key: "settings", title: "Company settings", description: "Company details, departments and data retention.",
    parts: [["settings", "General", "company.settings.manage"], ["departments", "Departments", "department.manage"],
            ["data", "Data & retention", "company.settings.manage"], ["signin", "Sign-in and security", "member.manage"]] },
];

export default function OwnerConsole() {
  const { me } = useMe();
  const { section } = useParams();
  const navigate = useNavigate();
  const pages = ADMIN_PAGES.map((p) => ({ ...p, parts: p.parts.filter(([, , perm]) => hasCompany(me, perm)) })).filter((p) => p.parts.length);
  const page = pages.find((p) => p.key === section);
  const [tab, setTab] = useState<string | null>(null);
  if (!page) return pages[0] ? <Navigate to={`/owner/${pages[0].key}`} replace /> : <Navigate to="/" replace />;
  const active = page.parts.find(([k]) => k === tab)?.[0] ?? page.parts[0][0];
  // The overview's shortcuts name a tab; route them to the page that holds it.
  const go = (key: string) => {
    const target = pages.find((p) => p.parts.some(([k]) => k === key));
    if (target) { navigate(`/owner/${target.key}`); setTab(key); }
  };

  return (
    <div className="page">
      <header className="page-head"><div><h1>{page.title}</h1><p className="sub">{page.description}</p></div></header>
      {page.parts.length > 1 && <Tabs id="owner" tabs={page.parts.map(([k, l]) => [k, l])} active={active} onChange={setTab} />}
      <TabPanel id="owner" active={active}>
        {active === "overview" && <OverviewTab go={go} />}
        {active === "briefing" && (
          <Assistant departmentId={null} examples={["What needs my attention today?",
                                                     "Which projects are blocked and which departments are close to budget?"]} />
        )}
        {active === "usage" && <Usage />}
        {active === "members" && <Members />}
        {active === "models" && <Models />}
        {active === "audit" && <AuditLog />}
        {active === "settings" && <Settings />}
        {active === "departments" && <Departments />}
        {active === "data" && <DataRetention />}
        {active === "signin" && <SignInSecurity />}
      </TabPanel>
    </div>
  );
}
