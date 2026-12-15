// Mirrors the backend's Pydantic response models.

export interface Workspace {
  department_id: string;
  code: string;
  name: string;
  template: string;
  modules: string[];
  permissions: string[];
}

export interface Me {
  user_id: string;
  email: string;
  display_name: string;
  company_id: string;
  company_name: string;
  company_permissions: string[];
  workspaces: Workspace[];
  departments: { id: string; name: string }[];
}

export type StatusCategory = "todo" | "progress" | "blocked" | "done";
export type Priority = "highest" | "high" | "medium" | "low" | "lowest";
export type TaskKind = "task" | "story" | "bug";

export interface WorkflowStatus {
  key: string;
  name: string;
  category: StatusCategory;
}

export interface Workflow {
  name: string;
  any_move: boolean;
  statuses: WorkflowStatus[];
  moves: Record<string, string[]>;
}

export interface Project {
  id: string;
  department_id: string;
  department_name?: string | null;
  code: string;
  name: string;
  description: string;
  status: string;
  board_type?: "scrum" | "kanban";
  lead_id?: string | null;
  lead_name?: string | null;
  access?: "department" | "company" | "private";
  start_date?: string | null;
  target_date?: string | null;
  created_by?: string | null;
  member_ids?: string[];
  task_count?: number;
  done_tasks?: number;
  open_tasks: number;
  blocked_tasks: number;
  can_manage?: boolean;
  can_write?: boolean;
  workflow?: Workflow | null;
  updated_at: string;
}

export interface Task {
  id: string;
  project_id: string;
  num?: number;
  key?: string;
  title: string;
  description?: string;
  kind?: TaskKind;
  priority?: Priority;
  rank?: number;
  in_sprint?: boolean;
  status: string;
  status_name?: string;
  status_category?: StatusCategory;
  assignee_id: string | null;
  assignee_name: string | null;
  assignee_active?: boolean | null;
  reporter_name?: string | null;
  start_date?: string | null;
  due_date: string | null;
  after_task_id?: string | null;
  comment_count?: number;
  updated_at: string;
}

export interface Hub {
  projects: Project[];
  tasks: Task[];
  complete: boolean;
}

export interface TaskComment {
  id: string;
  author_name: string;
  body: string;
  created_at: string;
}

export interface BudgetLine {
  department_id: string;
  department_name: string;
  period: string;
  budget_cents: number;
  approved_cents: number;
  pending_cents: number;
  remaining_cents: number;
}

export interface PurchaseRequest {
  id: string;
  department_id: string;
  department_name: string;
  title: string;
  justification: string;
  amount_cents: number;
  period: string;
  status: string;
  requested_by: string;
  requester_name: string;
  decision_note: string | null;
  created_at: string;
  decided_at: string | null;
  /** Set once an approved request is revoked; the original approval stays. */
  revoked_by_name?: string | null;
  revoked_at?: string | null;
  revoke_reason?: string | null;
  /** The approved request this one replaces, and the request that replaces this one. */
  supersedes_id?: string | null;
  supersedes_title?: string | null;
  superseded_by_id?: string | null;
  /** Set when the request follows a purchase-review workflow: the stage it is waiting at. */
  workflow_status?: string | null;
  stage_name?: string | null;
  stage_approver?: Approver | null;
  stage_index?: number | null;
  stage_count?: number | null;
}

export type Approver = "finance" | "department_lead" | "owner";

export interface WorkflowStage {
  name: string;
  approver: Approver;
  min_amount_cents: number | null;
}

export interface WorkflowVersion {
  id: string;
  version: number;
  status: "draft" | "published" | "retired";
  definition: { stages: WorkflowStage[] };
  notes: string;
  created_at: string;
  published_at: string | null;
  published_by_name: string | null;
}

export interface PurchaseWorkflow {
  name: string;
  published: WorkflowVersion | null;
  draft: WorkflowVersion | null;
  history: WorkflowVersion[];
}

export interface WorkflowRun {
  id: string;
  purchase_request_id: string;
  title: string;
  amount_cents: number;
  department_name: string;
  requester_name: string;
  version: number;
  stages: WorkflowStage[];
  current_stage: number;
  status: "running" | "approved" | "rejected" | "cancelled";
  started_at: string;
  finished_at: string | null;
  events: { stage: number; action: string; actor_name: string; note: string | null; occurred_at: string }[];
}

export interface LeaveRequest {
  id: string;
  user_id: string;
  employee_name: string;
  start_date: string;
  end_date: string;
  days: string;
  status: string;
  created_at: string;
}

export interface LeaveSummary {
  year: number;
  days_total: string;
  days_approved: string;
  days_pending: string;
  days_remaining: string;
  requests: LeaveRequest[];
}

export interface AccessRequest {
  id: string;
  target_user_id: string;
  target_name: string;
  role_code: string;
  elevated: boolean;
  department_name: string | null;
  justification: string;
  status: string;
  proposer_name: string;
  created_at: string;
}

export interface Role {
  code: string;
  name: string;
  scope: "company" | "department";
  permissions: string[];
}

export interface Member {
  user_id: string;
  display_name: string;
  title: string | null;
}

export interface DocumentView {
  id: string;
  department_id: string;
  department_name: string;
  title: string;
  classification: string;
  current_version: number;
  updated_at: string;
  index_status: "pending" | "indexed" | "failed";
  /** Set when the current version came from a PDF, Word or Excel file; the original can be downloaded. */
  original_file_name?: string | null;
  status?: "active" | "archived";
  /** Set for a document in a Work Hub project's library. */
  project_id?: string | null;
  /** Of the original file, else of the text. */
  size_bytes?: number;
}

/** A Work Hub project's Knowledge library. */
export interface ProjectLibrary {
  id: string;
  code: string;
  name: string;
  department_id: string;
  department_name: string;
  lead_name: string | null;
  status: string;
  document_count: number;
  can_write: boolean;
  /** Your own assistant projects that read this library. */
  assistant_projects: { id: string; name: string }[];
}

export interface SearchHit {
  chunk_id: string;
  document_id: string;
  document_title: string;
  department_name: string;
  version: number;
  content: string;
  match: "keyword" | "semantic" | "both";
  score: number;
  keyword_rank: number | null;
  vector_rank: number | null;
  distance: number | null;
}

export interface SearchResult {
  hits: SearchHit[];
  mode: "hybrid" | "keyword" | "vector";
  degraded: string | null;
  embedding_model: string | null;
}

export interface DocumentContent extends DocumentView {
  content: string;
  content_sha256: string;
}

export interface Claim {
  text: string;
  evidence_ids: string[];
  status: ClaimStatus;
  reason: string | null;
  conflicts: string[];
  type?: "current_state" | "quantity" | "relationship" | "causal" | "policy" | "narrative";
}

export type Outcome = "answered" | "partial" | "insufficient" | "conflicting";

export type ClaimStatus = "verified" | "cited" | "outdated" | "conflicting" | "unsupported";

export interface Evidence {
  id: string;
  kind: string;
  as_of: string | null;
  title: string;
  source_type: string;
  source_id: string | null;
  content: string | null;
  freshness?: "live" | "current_version" | "projection" | "projection_stale";
}

export interface ReportRef {
  id: string;
  title: string;
  kind: string;
  complete: boolean;
  format: "pdf" | "docx";
  expires_at: string;
}

export interface AssistantPayload {
  summary: string;
  summary_status: ClaimStatus;
  summary_reason: string | null;
  claims: Claim[];
  evidence: Evidence[];
  status: "verified" | "partially_verified" | "insufficient_evidence";
  outcome?: Outcome;
  missing?: string[];
  degradations?: { source: string; code: string }[];
  follow_up: string | null;
  model_profile: string;
  /** Files, project files and Knowledge documents given to this answer; whether project instructions shaped it. */
  context_files?: number;
  instructions_applied?: boolean;
  /** The model that actually wrote the answer; absent when no model wrote it, and on replies stored before. */
  answered_by?: { profile: string; provider: string; model: string; external: boolean; fallback: boolean } | null;
  tools_used: string[];
  timing?: { first_visible_ms: number | null; total_ms: number };
  report?: ReportRef | null;
}

export interface AssistantReply extends AssistantPayload {
  conversation_id: string;
  message_id: string;
}

export interface Conversation {
  id: string;
  department_id: string | null;
  title: string;
  pinned: boolean;
  project_id: string | null;
  last_message_at: string;
}

/** A file the assistant read: attached to a message or added to an assistant project. Only its text is kept. */
export interface AiFile {
  id: string;
  name: string;
  kind: "text" | "markdown" | "csv" | "pdf" | "docx" | "xlsx";
  size_bytes: number;
  created_at: string;
}

export interface HubLink { id: string; code: string; name: string }

/** An assistant project: the person's own group of chats with instructions, files and a linked Work Hub project. */
export interface AiProject {
  id: string;
  name: string;
  description: string;
  instructions: string;
  hub_project_id: string | null;
  hub_project: HubLink | null;
  chat_count: number;
  files: AiFile[];
  /** The linked Work Hub project's Knowledge documents, read with every answer. */
  library: { id: string; title: string; classification: string; current_version: number; original_file_name: string | null; updated_at: string }[];
}

export interface KnowledgeDoc {
  id: string;
  title: string;
  department_id: string;
  department_name: string;
  classification: string;
  current_version: number;
  updated_at: string;
  project_id?: string | null;
  project_code?: string | null;
  project_name?: string | null;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  payload: Partial<AssistantPayload> & { documents?: { id: string; title: string }[] };
  created_at: string;
  files: AiFile[];
}

export type GraphKind = "department" | "project" | "task" | "person" | "purchase_request" | "leave_request" | "access_request" | "document";

export interface GraphNode {
  id: string;
  kind: GraphKind;
  ref_id: string;
  label: string;
  status: string | null;
  depth: number;
}

export interface GraphEvidence {
  source_type: string;
  source_id: string;
  document_version_id: string | null;
  quote: string | null;
}

export interface GraphEdge {
  id: string;
  src_id: string;
  dst_id: string;
  kind: string;
  authority: "record" | "document_mention" | "reviewed";
  valid_from: string;
  evidence: GraphEvidence[];
}

export interface Neighbourhood {
  root_id: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  truncated: boolean;
  projected_at: string | null;
}

export interface GraphCandidate {
  id: string;
  document_id: string;
  document_title: string;
  version: number;
  source: { id: string; kind: GraphKind; label: string };
  target: { id: string; kind: GraphKind; label: string };
  kind: "depends_on" | "blocked_by" | "delays" | "affects";
  quote: string;
  extractor: string;
  created_at: string;
}

export interface GraphStatus {
  last_started_at: string | null;
  last_finished_at: string | null;
  last_status: "ok" | "failed" | null;
  last_error_code: string | null;
  runs: number;
  entities: Record<string, number>;
  relationships: Record<string, number>;
  ended_relationships: number;
  candidates: Record<string, number>;
  extraction_failed: number;
  extraction_errors: Record<string, number>;
}
