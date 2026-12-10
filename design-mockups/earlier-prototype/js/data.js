/* Fictional sample data, shaped like frontend/src/types.ts. */
const PEOPLE = ["Jonas Becker", "Lena Weber", "Sara Koch", "Mila Hoffmann", "Tim Schulz", "Eva Richter", "Olivia Bina"];
const DB = {
  me: "Olivia Bina",
  company: "Bina GmbH",
  projects: [
    { code: "A17", name: "Line A retrofit", status: "blocked", dept: "Engineering" },
    { code: "B04", name: "Test bench automation", status: "active", dept: "Engineering" },
    { code: "C09", name: "Supplier portal", status: "planned", dept: "Engineering" },
  ],
  tasks: [
    { id: 1, project: "A17", title: "Validate the new clamp design", status: "blocked", assignee: "Jonas Becker", due: "2026-12-14", priority: "High", note: "Waiting for the supplier test certificate.", comments: [["Lena Weber", "Chased the supplier on Monday."]] },
    { id: 2, project: "A17", title: "Update the risk assessment", status: "in_progress", assignee: "Lena Weber", due: "2026-12-16", priority: "Medium", note: "", comments: [] },
    { id: 3, project: "A17", title: "Order replacement sensors", status: "todo", assignee: null, due: "2026-12-21", priority: "Medium", note: "", comments: [] },
    { id: 4, project: "B04", title: "Write the fixture driver", status: "in_progress", assignee: "Jonas Becker", due: "2026-12-11", priority: "High", note: "", comments: [] },
    { id: 5, project: "B04", title: "Review the calibration log", status: "done", assignee: "Lena Weber", due: "2026-12-04", priority: "Low", note: "", comments: [] },
    { id: 6, project: "B04", title: "Add the nightly test run", status: "todo", assignee: "Jonas Becker", due: "2026-12-18", priority: "Low", note: "", comments: [] },
    { id: 7, project: "C09", title: "Collect supplier requirements", status: "todo", assignee: "Lena Weber", due: "2027-01-08", priority: "Medium", note: "", comments: [] },
  ],
  requests: [
    { id: "p1", kind: "purchase", title: "Torque calibration rig", amount: 6400, who: "Jonas Becker", dept: "Engineering", status: "submitted", date: "2026-12-09", why: "The current rig drifts outside tolerance.", stage: 0 },
    { id: "p2", kind: "purchase", title: "Monitor arm", amount: 150, who: "Jonas Becker", dept: "Engineering", status: "approved", date: "2026-12-02", why: "Second screen at the test bench.", stage: 1 },
    { id: "p3", kind: "purchase", title: "Espresso machine", amount: 900, who: "Mila Hoffmann", dept: "Human Resources", status: "rejected", date: "2026-11-28", why: "Team kitchen.", stage: 0, note: "Not in this year's budget." },
    { id: "l1", kind: "leave", title: "Leave 22 to 23 Dec", days: 2, who: "Jonas Becker", dept: "Engineering", status: "submitted", date: "2026-12-08", why: "Family visit." },
    { id: "a1", kind: "access", title: "Finance approver for Lena Weber", who: "Tim Schulz", dept: "Finance", status: "proposed", date: "2026-12-07", why: "Covers for Sara in January.", elevated: false },
    { id: "a2", kind: "access", title: "Security admin for Tim Schulz", who: "Eva Richter", dept: "IT & Security", status: "proposed", date: "2026-12-05", why: "Second security officer.", elevated: true },
  ],
  leave: { total: 30, approved: 18, pending: 2 },
  budgets: [
    { dept: "Engineering", budget: 80000, approved: 52300, pending: 6400 },
    { dept: "Human Resources", budget: 20000, approved: 7100, pending: 0 },
    { dept: "IT & Security", budget: 45000, approved: 41800, pending: 0 },
  ],
  roles: [["engineer", "Engineer", "Department"], ["eng_lead", "Engineering lead", "Department"], ["finance_approver", "Finance approver", "Department"], ["hr_specialist", "HR specialist", "Department"], ["it_access_admin", "IT access administrator", "Department"], ["security_admin", "Security admin", "Company"], ["owner", "Owner", "Company"]],
  assignments: [
    { person: "Jonas Becker", role: "Engineer" }, { person: "Lena Weber", role: "Engineering lead" }, { person: "Sara Koch", role: "Finance approver" },
    { person: "Mila Hoffmann", role: "HR specialist" }, { person: "Tim Schulz", role: "IT access administrator" }, { person: "Eva Richter", role: "Security admin" },
  ],
  departments: [
    { id: "eng", name: "Engineering", template: "Engineering", status: "active", modules: ["documents", "engineering", "assistant"], people: ["Jonas Becker", "Lena Weber"] },
    { id: "fin", name: "Finance", template: "Finance", status: "active", modules: ["documents", "finance", "assistant"], people: ["Sara Koch"] },
    { id: "hr", name: "Human Resources", template: "HR", status: "active", modules: ["documents", "hr", "assistant"], people: ["Mila Hoffmann"] },
    { id: "it", name: "IT & Security", template: "IT", status: "active", modules: ["documents", "it", "assistant"], people: ["Tim Schulz", "Eva Richter"] },
  ],
  members: PEOPLE.map((name, i) => ({ name, email: name.toLowerCase().replace(" ", ".") + "@bina.example", title: ["Engineer", "Engineering lead", "Finance analyst", "HR specialist", "IT administrator", "Security officer", "Owner"][i], status: "active", last: i < 4 ? "Today" : "2 days ago", mfa: i > 3 })),
  documents: [
    { id: "d1", title: "A17 validation plan", dept: "Engineering", visibility: "Department members", version: 3, updated: "2026-12-06", index: "indexed", file: "a17-plan.pdf", text: "Clamp validation needs a supplier test certificate before the load test. The load test runs for 48 hours at 120 % of rated force." },
    { id: "d2", title: "Travel and expense policy", dept: "Finance", visibility: "Company, every employee", version: 2, updated: "2026-11-20", index: "indexed", file: null, text: "Purchases above 2,000 EUR need a second signature. Receipts are due within 30 days." },
    { id: "d3", title: "Salary bands 2027", dept: "Human Resources", visibility: "Confidential, department leads", version: 1, updated: "2026-12-01", index: "pending", file: "bands.docx", text: "Restricted." },
  ],
  candidates: [{ id: "c1", source: "Supplier test certificate", target: "A17", kind: "delays", quote: "needs a supplier test certificate before the load test", doc: "A17 validation plan" }],
  reports: [{ title: "Progress of all projects", type: "PDF", created: "2026-12-09", expires: "2027-01-08", status: "Complete" }],
  models: [
    { code: "general_local", name: "qwen2.5:7b", provider: "Ollama", purpose: "General work", status: "active", fallback: "" },
    { code: "coder_local", name: "qwen2.5-coder:7b", provider: "Ollama", purpose: "Code and engineering", status: "active", fallback: "general_local" },
    { code: "embed_local", name: "bge-m3", provider: "Ollama", purpose: "Document search", status: "active", fallback: "" },
  ],
  routes: { "Company default": ["general_local", "general_local"], Engineering: ["general_local", "coder_local"] },
  hosted: false,
  settings: { retention: "keep", timezone: "Europe/Berlin", backup: "Scheduled", signingExceptions: [] },
  audit: [
    ["10 Dec 09:14", "Sara Koch", "finance.purchase.approved", "Monitor arm", "Success"],
    ["10 Dec 08:52", "Jonas Becker", "assistant.report_exported", "Progress of all projects", "Success"],
    ["09 Dec 17:20", "Olivia Bina", "workflow.published", "Purchase review v2", "Success"],
    ["09 Dec 11:03", "Unknown", "auth.login", "jonas.becker@bina.example", "Denied"],
  ],
};
const log = (action, resource) => DB.audit.unshift(["Just now", DB.me, action, resource, "Success"]);
