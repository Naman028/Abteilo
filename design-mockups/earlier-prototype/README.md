# Abteilo design templates (earlier prototype)

> Superseded by `../pages/`, which holds the designs to build. Kept for reference only.

Clickable mockups to review and finalise before changing `frontend/`. Plain HTML, CSS and
JavaScript: no dependencies, no build, about 150 KB. Open `index.html`, or serve the folder:

```powershell
python -m http.server 8765 --directory design-mockups/earlier-prototype
```

All data is fictional and lives in memory. A reload resets it. Nothing calls the backend, so
saves, downloads, model tests and sign-in are simulated. Any password is accepted except
`wrong`, which shows the error state. The sign-in drawing is SVG built by `js/signin.js`.
There is no role switching: every screen is shown to one all-access user.

## Screens and where they go in the frontend

| Mockup route | Covers | Frontend file(s) | API |
|---|---|---|---|
| sign-in (Sign out) | password, 2-step code, company sign-in | `pages/Login.tsx` | `/api/auth/*` |
| `#/today` | decisions, blocked work, leave, chats, ask bar | `pages/Today.tsx` | work loader |
| `#/projects` | board with drag and drop, list, timeline, projects, task drawer | `pages/WorkHub.tsx`, `panels/Engineering.tsx` | `/api/engineering/*` |
| `#/requests` | purchase, leave, cancel, replace | `pages/MyRequests.tsx` | purchase and leave |
| `#/approvals` | queue, stage trail, approve, reject, revoke | `pages/Work.tsx` | finance, HR, IT decisions |
| `#/workflows` | node canvas, test an amount, publish, turn off, runs, versions, exceptions | `pages/Workflows.tsx` | `/api/workflows/*`, `/api/admin/signing-exceptions` |
| `#/assistant` | chats, progressive reply, claim status, sources, report, stop, delete | `components/Assistant.tsx` | `/api/assistant/messages/stream`, `/api/conversations` |
| `#/knowledge`, `#/reports` | search, upload, versions, archive, relationship review, reports | `panels/Documents.tsx`, `components/Connections.tsx`, `pages/Hub.tsx` | documents, graph, reports |
| `#/departments`, `#/dept/:id` | budgets, purchases, leave and entitlement, access, roles, documents | `pages/Workspace.tsx`, `pages/panels/*` | finance, HR, IT |
| `#/admin/:tab` | overview, departments, people, models and routing, audit, settings, backups | `pages/owner/*` | `/api/admin/*` |
| `#/account` | password, two-step, export, delete chats | `pages/Privacy.tsx`, `components/TwoStep.tsx` | `/api/me/*` |

## Needs backend work before it can ship

These are tagged "Needs backend" or listed as "Later" in the mockups.

| Feature | What is missing |
|---|---|
| Task priority, description, comments | no columns or tables on `core.tasks` |
| Moving a task to another column | works today (`PATCH /tasks/{id}`); card order inside a column is not stored |
| Workflow steps beyond purchase sign-off (branches, messages, system calls, waits) | the engine runs ordered stages with amount thresholds only |
| Saved node positions | not stored; the real canvas should lay out automatically |
| Memory, messages, document studio, integrations, extra templates | planned pages, no backend |

Not drawn in the mockups, so design these before implementing: the first-time two-step
enrolment forced at sign-in, the multi-hop connections explorer with depth control, the
AI usage and graph-read-log filters, and per-role empty or forbidden states.

## Design rules

- Tokens: `css/tokens.css`, same variable names as `frontend/src/styles.css`.
- One accent. Status is always a word plus a colour.
- Tables and split panes for data; panels are not wrapped around single numbers.
- Motion only answers an action: page change, drawer, card drop, stage trail, test run,
  streamed reply. `prefers-reduced-motion` turns it off.
- Fonts are system fonts, so nothing is loaded from a third party.
- The one repeated idea is the stage trail: the same route appears on approvals, run
  history and the workflow canvas.

## Porting order

1. Tokens and shell. 2. Approvals trail. 3. Projects board. 4. Assistant. 5. Workflow canvas.
6. Departments and administration.

The scripts build HTML strings for speed of review. Port the markup and CSS to React
components; do not copy the scripts. The canvas needs only pointer events and one SVG, so
no graph library is required.
