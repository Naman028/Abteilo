# Abteilo mockups: what to build in `frontend/`

All agreed screen designs are in **`pages/`**. Each one is a static HTML page with plain CSS and JavaScript,
and none has been built in the React app yet. Convert them into `frontend/` **as they are**: same layout,
wording, states and behaviour. Where the React app differs, the mockup wins, unless something below says
otherwise.

`earlier-prototype/` is an older single-page prototype from 10 December. It is replaced by `pages/`. Use
it for reference only.

## Opening the mockups

```powershell
python design-mockups/pages/serve.py 8767
```

Open http://127.0.0.1:8767/. In Claude Code use the "mockups" entry in `.claude/launch.json`. The server
tells the browser not to cache, so every edit shows on reload. The pages keep their sample data in this
browser's localStorage, sessionStorage and IndexedDB `abteilo`. To start over, clear the site data.

## Files

| File | What it is | In React |
|---|---|---|
| `pages/styles.css` | An exact copy of `frontend/src/styles.css` as it was on 10 December | Diff it against the current file; it should be almost unchanged |
| `pages/extra.css` | Every new style: Work Hub, workflows, Assistant, Knowledge projects, AI models, dialogs (`.hm`), scrollbars | Move into `frontend/src/styles.css`, or split per component |
| `pages/nav.js` | Links the static pages together and shows "Static copy" notes | **Do not port.** React Router does this |
| `pages/scroller.js` | The custom scrollbars: one rounded rail per scrolling area with a lavender-to-blue thumb | Port it as a small hook or component used by the shell |
| `pages/bell.js`, `pages/upload.js` | The notifications popup, and the drop zone with type and size checks | Components |
| Other `pages/*.js` | One feature each, listed in the table below | See the table below |
| `pages/README.md` | What each script does, in detail | Read it before converting a feature |
| `pages/brand/`, `pages/sample-data/` | Brand mark, sample project data | Brand mark: `frontend/public`. Sample data: do not ship |

## Pages and their React files

The sidebar and top bar are repeated in every page; in React they are `App.tsx`'s shell.

| Mockup page(s) | Script | React file(s) | Backend today |
|---|---|---|---|
| `login.html`, `login--before.html` | `signin.js` | `pages/Login.tsx` | `/api/auth/*` |
| `first-sign-in.html` | `setup.js`, `qr.js` | `pages/Login.tsx`, `components/TwoStep.tsx` | `/api/me/*`, `mfa.py` |
| `today.html` | none | `pages/Today.tsx` | work loader |
| `work-hub*.html` (list, board, timeline, project, new project) | `board.js` | `pages/WorkHub.tsx`, `pages/panels/Engineering.tsx` | Projects and tasks in `modules/engineering.py`. **Missing:** project keys, per-project workflows (statuses, categories, allowed moves), priority, dates, dependencies |
| `my-requests.html` | none | `pages/MyRequests.tsx` | finance and HR modules |
| `approvals*.html` | none | `pages/Work.tsx` | finance, HR and IT decisions |
| `workflows*.html` | `canvas.js` | `pages/Workflows.tsx` | Purchase-review workflow only (`modules/workflows.py`). **Missing:** the general node editor, drafts, version history, custom nodes |
| `assistant.html`, `assistant--chat.html` | `assistant.js`, `kb-data.js` | `pages/AssistantPage.tsx`, `components/Assistant.tsx` | Messages, streaming, conversation list and delete (`assistant.py`). **Missing:** pin, rename, projects (instructions, files, a linked Work Hub project), attachments |
| `knowledge*.html` | `knowledge.js`, `kb-data.js` | `pages/Knowledge.tsx`, `pages/panels/Documents.tsx`, `components/Connections.tsx` | Department documents, versions and archive (`modules/documents.py`). **Missing:** the per-project libraries (Projects tab) |
| `reports.html` | `reports.js` | `pages/Hub.tsx` (`ReportsPage`) | `reports.py` |
| `departments.html`, `dept-*.html` | none | `pages/Workspace.tsx`, `pages/panels/*`, `pages/Hub.tsx` (`DepartmentsPage`) | finance, HR and IT modules |
| `notifications.html` | `bell.js` | `pages/Hub.tsx` (`NotificationsPage`) | |
| `messages.html` | `messages.js` | `pages/Planned.tsx` (`MessagesPage`) | **Missing** (planned feature) |
| `memory*.html` | none | `pages/Planned.tsx` (`MemoryPage`) | **Missing** (planned feature) |
| `document-studio.html` | none | `pages/Planned.tsx` (`StudioPage`) | **Missing** (planned feature) |
| `search.html` | none | the search palette in `App.tsx` | |
| `account.html`, `account-menu.html` | none | `pages/Privacy.tsx`, account menu in `App.tsx` | `/api/me/*` |
| `admin-overview*.html` | none | `pages/owner/Overview.tsx`, `Sections.tsx` (`Usage`) | `/api/admin/*` |
| `admin-people.html` | none | `pages/owner/People.tsx` | `/api/admin/members` |
| `admin-models.html` | `models.js` | `pages/owner/Models.tsx` | Profiles, routes, provider status and test. **Missing:** admin-entered API keys, model lists for Claude and GPT, the flag for models a provider no longer lists |
| `admin-audit.html` | none | `pages/owner/Sections.tsx` (`AuditLog`) | `/api/admin/audit` |
| `admin-settings*.html` | `accounts.js` on the sign-in tab | `pages/owner/Sections.tsx` (`Settings`, `DataRetention`), `Departments.tsx` | `/api/admin/settings`, `/api/admin/company` and others. The mail domains and temporary passwords shown on the sign-in tab are **missing** |

"Missing" means the design needs backend work that does not exist yet. Build it in the same change as the
screen, or show the screen with a clear "not available yet" state. Never fake it.

## Replace the browser storage with the API

The mockups keep their data in the browser, under the keys below. In React, each key becomes API calls:
nothing that matters may stay in localStorage.

| Key(s) | Holds |
|---|---|
| `hub-projects`, `board3`, `board-inbox` | Work Hub projects (key, type, lead, workflow) and tasks |
| `wf-list`, `wf-drafts`, `wf-open`, `wf-custom-nodes` | Workflows, unsaved drafts, the open workflow, custom nodes |
| `ai-chats`, `ai-projects` | Assistant chats (pinned, project) and projects (instructions, files, linked Work Hub project) |
| `kb-docs` (seeded from `kb-data.js`) | Knowledge documents per project |
| `ai-providers`, `ai-provider-models`, `ai-profiles`, `external-ai` | AI providers (only the last 4 characters of each key), discovered models, profiles, the external AI switch |
| `chat-v2`, `chat-inbox`, `vault-meta`, IndexedDB `abteilo` | Messages and their files |
| `accounts2`, `mail-domains2`, `first-sign-in` | Sign-in setup |
| `sidebar`, `ui-pages-theme`, `read` | Interface preferences. The theme may stay local |

## Rules for the conversion

- **Keep the design as it is:** layout, text, empty, error and loading states, keyboard shortcuts, the
  confirmation dialogs, and what scrolls. On the Assistant page, only the chat list, the messages and the
  context panel scroll; the page itself does not.
- **Sample content is not product data.** Remove:
  - the "Sample answer in this design" labels;
  - `SAMPLE_ANSWER` in `models.js`;
  - `KB_SEED` in `kb-data.js`;
  - the seeded projects, tasks and chats.
- **No hard-coded model names.** Models come from the provider's list, or an admin types them. Routing
  points at profile codes.
- **API keys are write-only.** Never keep one in state after it is submitted, and never show more than its
  last 4 characters.
- **Permissions come from the server.** The mockups show every screen to one owner account. React must hide
  or disable what the signed-in user may not do.
- **Convert one area per change.** For example Work Hub, Assistant, Knowledge or AI models: each with its
  backend part, tests, a browser check against its mockup, and the `npm run typecheck` / `npm run build`
  gates.
