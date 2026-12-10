# Current Abteilo screens as HTML

Static copies of the React app (captured 10 December 2026, owner account, sample data), for trying out UI changes.
Open `index.html` through the local server: `python serve.py` (port 8767, the "mockups" entry in `.claude/launch.json`).
It tells the browser not to keep old copies, so an edit shows on the next reload. Local CSS and JS links also
carry `?v=...`; change it on every page when you need browsers that loaded files elsewhere to fetch them again.

- **Look:** edit `styles.css`. It starts as an exact copy of `frontend/src/styles.css`, so changes port back directly.
- **Layout and text:** edit the page's HTML. Port these by hand into the matching component in `frontend/src/`.
- **Behaviour:** `nav.js` connects the pages (sign in, rows, tabs, search, account menu, theme). Nothing is saved;
  controls with no page of their own say so.
- **Symbol:** `brand/`. Check for similar registered marks before using it publicly.
- The sidebar and top bar are repeated in every page. Change one page first, agree on it, then change the app.

## Beyond the current app

These are designs only; the React app does not have them yet. They keep their data in this browser
(localStorage, sessionStorage and IndexedDB `abteilo`), so a page reload keeps your changes. Clear site data to start over.

- `assistant.js`: the Assistant as a chat app. Chats on the left (search, Pinned, Recent; each one's menu pins,
  renames, moves to a project or deletes it, with a confirmation). Only the chat list, messages and context panel
  scroll; the message box stays at the bottom and the page itself does not scroll. Projects group chats and give
  them instructions, files and the Knowledge documents of a linked Work Hub project. Attach files to a message, drop
  them on the chat, or add documents from Knowledge. Answers are sample answers built from this browser's data.
- `knowledge.js` and `kb-data.js`: a Projects tab in Knowledge with a library per Work Hub project: add documents,
  new versions, archive and restore. The Assistant uses them in projects linked to that Work Hub project.
- `models.js`: providers, API keys and model profiles on AI models. No model name is built in: the models a
  provider offers are read from the provider ("Check models"; in the app the server asks Ollama, vLLM, Anthropic
  and OpenAI-style APIs for their lists), and an admin can also type any model name. A profile is a name the
  admin chooses with a code that never changes; routing points at profiles, so switching a profile to a newer
  model is one edit. Profiles whose model a provider stops listing are marked. Claude and GPT keys are
  write-only and this page never stores a key, only its last 4 characters; its model lists are sample answers.
  The backend does not accept keys or list Claude/GPT models yet: keys come only from server configuration
  (`ABTEILO_ANTHROPIC_API_KEY`, `ABTEILO_OPENAI_COMPATIBLE_API_KEY`, see `backend/abteilo/config.py`).
- `bell.js`: notification popup on the bell.
- `board.js`: Work Hub. Projects and tasks are created separately, as in Jira. **Create project** picks a board type
  (Scrum or Kanban), name, key (suggested from the name, unique, 2 to 6 characters), lead, department, who can see it,
  dates and description; the Projects tab lists them with progress, and Details edits or deletes one. **Create task**
  (or the C key) adds work to a project: type, summary, status, priority, assignee, sprint or backlog, dates and the
  task it waits for; keys count up per project (ONB-1, ONB-2). Each project has a status workflow, as in Jira:
  statuses in a category (To do, In progress, Blocked, Done) that become the board's columns, and the moves allowed
  between them (Workflow button, or Edit workflow above the board). Cards can only be dragged to an allowed status;
  the task panel offers only allowed moves. Scrum projects start with To do, In progress, In review, Blocked, Done;
  Kanban projects with To do, In progress, Done and any move. Tasks are sorted by priority (Highest to Lowest), then by your order; dragging a card between
  others takes their priority. Board can be grouped by assignee. Timeline is a Gantt chart with dates, today line,
  dependencies, and bars you can move or stretch. The app has no task priority, dates, dependencies or comments yet.
- `canvas.js`: workflow editor in the style of n8n (`workflows.html`). Workflows list, templates, save (Ctrl+S),
  unsaved changes kept as a draft across reloads (marked on the list, with Save or Discard), version history of the
  last 20 saves with Restore, active switch, executions history, node details with input and output, and custom nodes (own icon or uploaded
  SVG/PNG, fields, outputs and JavaScript run in a sandboxed worker with a 3 second limit). Runs are real:
  HTTP nodes fetch, Message and Task nodes post into Messages and the Work Hub.
- `messages.js`: chats like Teams (people, groups, team channels, files). Attachments are stored in IndexedDB.
  The vault encrypts files in the browser (AES-GCM, key from a passphrase with PBKDF2) and locks after 5 minutes.
  Files go through four small functions (put, get, del, all), the only code to change to move them to a server or cloud storage.
- `reports.js`: View opens the report as a real PDF in the page; PDF and Word downloads.
- `accounts.js` (Company settings, Sign-in and security): company mail domains (Microsoft 365, Google Workspace or
  other) and adding people with a one-time temporary password (72 hours).
- `first-sign-in.html`, `setup.js`, `qr.js`: first sign-in. Strong password rules, two-step verification with any
  authenticator app (QR code or key, time-based codes per RFC 6238), and 10 single-use recovery codes. `signin.js`
  then asks for the password and a code. A real server must do these checks; here they only show the flow.
- `upload.js`: drop zone for file inputs, with type and size checks.
- `scroller.js`: the only scrollbars. Native ones are hidden; each scrolling area gets one rounded rail with a
  lavender-to-blue thumb (colours `--sc-a`, `--sc-b` in `extra.css`). The page and sidebar rails stay visible,
  others appear while scrolling. A rail sits just above its own area, so dialogs cover the page's rail.
- `extra.css`: styles for these and for scrolling each section on its own.
