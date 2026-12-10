// One list of work for the signed-in person: decisions their permissions let them record, and their own requests.
// Every item comes from an existing endpoint; nothing is invented. The server re-checks authority on each decision.
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api } from "./api";
import type { AccessRequest, LeaveRequest, LeaveSummary, Me, PurchaseRequest, WorkflowRun } from "./types";

export type WorkKind = "purchase" | "leave" | "access";

export interface WorkItem {
  key: string;                 // `${kind}:${id}`, also the route segment
  kind: WorkKind;
  id: string;
  /** The department whose queue this decision belongs to (finance / HR / IT workspace). */
  queueId: string | null;
  queueName: string | null;
  needsMe: boolean;            // a decision this person may record
  mine: boolean;               // this person's own request
  signedByMe?: boolean;        // this person signed or rejected one of its workflow stages
  title: string;
  detail: string;
  status: string;
  createdAt: string;
  purchase?: PurchaseRequest;
  leave?: LeaveRequest;
  access?: AccessRequest;
}

export interface WorkState {
  items: WorkItem[];
  loading: boolean;
  error: string | null;
  reload: () => void;
}

export const WorkContext = createContext<WorkState | null>(null);

export function useWork(): WorkState {
  const ctx = useContext(WorkContext);
  if (!ctx) throw new Error("useWork outside WorkContext");
  return ctx;
}

const leaveDays = (r: LeaveRequest) => `${Number(r.days)} day${Number(r.days) === 1 ? "" : "s"}`;

/** Loads every queue the person may act on, plus their own requests. One failing queue does not hide the rest. */
export function useWorkLoader(me: Me): WorkState {
  const [items, setItems] = useState<WorkItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    const jobs: Promise<WorkItem[]>[] = [];
    const canApproveAccess = me.company_permissions.includes("it.access.approve");

    for (const w of me.workspaces) {
      if (w.modules.includes("finance") && w.permissions.includes("finance.purchase.approve")) {
        jobs.push(api.get<PurchaseRequest[]>(`/api/finance/${w.department_id}/purchase-requests`).then((rows) =>
          rows.filter((r) => r.requested_by !== me.user_id).map((r) => ({
            key: `purchase:${r.id}`, kind: "purchase", id: r.id, queueId: w.department_id, queueName: w.name,
            // With a workflow, finance decides only while the request waits at a finance stage.
            needsMe: r.status === "submitted" && (!r.stage_approver || r.stage_approver === "finance"), mine: false, title: r.title, detail: `${r.department_name} · ${r.requester_name}`,
            status: r.status, createdAt: r.created_at, purchase: r,
          }))));
      }
      if (w.modules.includes("hr") && w.permissions.includes("hr.leave.approve")) {
        jobs.push(api.get<LeaveRequest[]>(`/api/hr/${w.department_id}/leave-requests?scope=all`).then((rows) =>
          rows.filter((r) => r.user_id !== me.user_id).map((r) => ({
            key: `leave:${r.id}`, kind: "leave", id: r.id, queueId: w.department_id, queueName: w.name,
            needsMe: r.status === "submitted", mine: false, title: `Leave for ${r.employee_name}`, detail: `${w.name} · ${leaveDays(r)}`,
            status: r.status, createdAt: r.created_at, leave: r,
          }))));
      }
      if (w.modules.includes("it") && (canApproveAccess || w.permissions.includes("it.access.propose"))) {
        jobs.push(api.get<AccessRequest[]>(`/api/it/${w.department_id}/access-requests`).then((rows) =>
          rows.map((r) => ({
            key: `access:${r.id}`, kind: "access", id: r.id, queueId: w.department_id, queueName: w.name,
            needsMe: canApproveAccess && r.status === "proposed" && r.target_user_id !== me.user_id, mine: false, title: `${r.role_code} for ${r.target_name}`,
            detail: `${r.department_name ?? "Company"} · proposed by ${r.proposer_name}`,
            status: r.status, createdAt: r.created_at, access: r,
          }))));
      }
    }
    // Workflow stages this person may sign (department lead, owner), wherever the request lives.
    jobs.push(api.get<{ run: WorkflowRun; request: PurchaseRequest }[]>("/api/workflows/my-decisions").then((rows) =>
      rows.map(({ request: r }) => ({
        key: `purchase:${r.id}`, kind: "purchase" as const, id: r.id, queueId: null, queueName: r.stage_name ?? null,
        needsMe: true, mine: false, title: r.title, detail: `${r.department_name} · ${r.requester_name}`,
        status: r.status, createdAt: r.created_at, purchase: r,
      }))));
    // Requests where this person already signed a stage: they stay on the record after leaving the queue.
    jobs.push(api.get<{ run: WorkflowRun; request: PurchaseRequest }[]>("/api/workflows/my-signatures").then((rows) =>
      rows.map(({ request: r }) => ({
        key: `purchase:${r.id}`, kind: "purchase" as const, id: r.id, queueId: null, queueName: null,
        needsMe: false, mine: false, signedByMe: true, title: r.title, detail: `${r.department_name} · ${r.requester_name}`,
        status: r.status, createdAt: r.created_at, purchase: r,
      }))));
    jobs.push(api.get<PurchaseRequest[]>("/api/purchase-requests/mine").then((rows) => rows.map((r) => ({
      key: `purchase:${r.id}`, kind: "purchase", id: r.id, queueId: null, queueName: null, needsMe: false, mine: true,
      title: r.title, detail: `${r.department_name} · ${r.period}`, status: r.status, createdAt: r.created_at, purchase: r,
    }))));
    jobs.push(api.get<LeaveSummary>("/api/hr/me/leave").then((s) => s.requests.map((r) => ({
      key: `leave:${r.id}`, kind: "leave", id: r.id, queueId: null, queueName: null, needsMe: false, mine: true,
      title: "Your leave", detail: leaveDays(r), status: r.status, createdAt: r.created_at, leave: r,
    }))));

    setLoading(true);
    Promise.allSettled(jobs).then((results) => {
      if (!alive) return;
      const merged = new Map<string, WorkItem>();
      for (const r of results) if (r.status === "fulfilled") for (const item of r.value) {
        // An item can appear as a decision and as the person's own request; the decision view wins.
        const prev = merged.get(item.key);
        merged.set(item.key, prev ? { ...prev, ...item, needsMe: prev.needsMe || item.needsMe, mine: prev.mine || item.mine, signedByMe: prev.signedByMe || item.signedByMe,
                                                         queueId: prev.queueId ?? item.queueId, queueName: prev.queueName ?? item.queueName } : item);
      }
      setItems([...merged.values()].sort((a, b) => Number(b.needsMe) - Number(a.needsMe) || b.createdAt.localeCompare(a.createdAt)));
      setError(results.some((r) => r.status === "rejected") ? "Some queues could not be loaded." : null);
      setLoading(false);
    });
    return () => { alive = false; };
  }, [me, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { items, loading, error, reload };
}
