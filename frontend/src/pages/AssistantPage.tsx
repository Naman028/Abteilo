import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import Assistant from "../components/Assistant";
import { Icon } from "../components/icons";
import { useMe } from "../hooks";
import { useAssistantScopes } from "./Today";

const EXAMPLES: Record<string, string[]> = {
  engineering: ["Which projects are blocked, and why?", "Which tasks are overdue?"],
  finance: ["How much budget is left this quarter?", "Which purchase requests are pending?"],
  human_resources: ["How many leave days do I have left?", "What does the leave policy say about carry-over?"],
  it_security: ["Which access requests are open?", "Who approves role changes?"],
  company: ["What needs my attention today?", "Which projects are blocked and which departments are close to budget?"],
  custom: ["Summarise our department documents."],
};

type Handoff = { ask?: string; open?: string; scope?: string | null } | null;

/** The assistant as its own place: chats on the left, the answer in the middle, its context on the right. */
export default function AssistantPage() {
  const { me } = useMe();
  const scopes = useAssistantScopes();
  const location = useLocation();
  const navigate = useNavigate();
  const [handoff] = useState<Handoff>(() => location.state as Handoff);
  const wanted = handoff?.scope;
  const [scope, setScope] = useState<string | null>(
    scopes.some((s) => s.id === wanted) ? wanted! : scopes[0]?.id ?? null);

  // The hand-off is used once; clearing it keeps a reload from asking the same question again.
  useEffect(() => {
    if (location.state) navigate(location.pathname, { replace: true, state: null });
  }, [location.state, location.pathname, navigate]);

  if (scopes.length === 0) {
    return <div className="card empty">The assistant is not enabled in any of your departments. Ask the owner for access.</div>;
  }

  const ws = me.workspaces.find((w) => w.department_id === scope);
  const scopeName = scopes.find((s) => s.id === scope)?.name ?? "";
  const access = ws ? `Member · ${ws.permissions.length} permission${ws.permissions.length === 1 ? "" : "s"} here`
                    : "Company executive read";
  const examples = EXAMPLES[ws ? ws.template : "company"] ?? EXAMPLES.custom;
  const keepHandoff = handoff && (handoff.scope ?? null) === scope;

  return (
    <div className="assistant-page">
      <Assistant key={scope ?? "company"} departmentId={scope} examples={examples}
                 context={{ scopeName, access }}
                 initialAsk={keepHandoff ? handoff?.ask : undefined}
                 initialOpen={keepHandoff ? handoff?.open : undefined}
                 title={<div className="history-head"><h1 className="serif">Assistant</h1><p className="sub">Your contextual companion</p></div>}
                 composerExtra={scopes.length > 1 ? (
                   <label className="scope-select chip-select">
                     {Icon.layers}<span className="sr-only">Scope</span>
                     <select value={scope ?? ""} onChange={(e) => setScope(e.target.value || null)}>
                       {scopes.map((s) => <option key={s.id ?? "company"} value={s.id ?? ""}>{s.name}</option>)}
                     </select>
                   </label>
                 ) : undefined} />
    </div>
  );
}
