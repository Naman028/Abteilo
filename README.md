# Abteilo

**A department-aware AI workspace for companies.** Each department (Engineering,
Finance, Human Resources, IT & Security, plus any department you add) gets its own
workspace, data scope and assistant. The owner console manages departments,
people, AI models, data retention and audit. It runs on free, local open-source
models by default.

*Abteilo* comes from the German *Abteilung*, "department".

## What it does

- **Four working departments.** Engineering projects and tasks. Finance budgets and
  purchase approvals with budget limits. HR leave requests with balance checks. IT
  role changes that need a second person to approve.
- **Work Hub.** Scrum and Kanban projects with a board, backlog, list and timeline. Each
  project has its own workflow: its statuses become the board's columns, and a task can
  only move along the arrows the workflow allows. Task keys (like `B04-7`) are never
  reused. Private projects are visible only to the people added to them. Deleting a project
  or task moves it to the recycle bin: the application can never erase business data.
- **Assistant chats.** Chats can be pinned, renamed and grouped into your own projects. A
  project gives its chats instructions, files and the live record of a linked Work Hub
  project. Attach text, Markdown, CSV, PDF or Word files to a message, or add Knowledge
  documents you may read. Files and documents are quoted as sources, never treated as proof
  of a current state. Projects and files are private to you, like chats.
- **Project libraries.** Every Work Hub project has its own Knowledge library next to the
  department libraries, with versions, archive and restore. A document can be limited to the
  project's lead and members; a private project's documents are hidden from anyone who cannot
  see the project. Assistant projects linked to a Work Hub project read its library. Text,
  Markdown, CSV, PDF, Word and Excel (.xlsx) files are accepted; only their text is searched.
- **Purchase-review workflows.** The owner sets up who signs a purchase: a finance stage
  for every request, plus optional sign-offs by the department lead or the owner from an
  amount upwards. Workflows are versioned; a request keeps the version it was submitted
  under. One person signs at most one stage, and the budget is checked at the final
  approval. Every run and signature is kept, and the owner can see the full run history.
- **Messages.** Direct chats, group chats, a General channel per department and a channel per
  Work Hub project, with unread counts, presence and file attachments (up to 10 MB together).
  A channel is readable by exactly the people who can see its department or project. The
  **Vault** keeps private files encrypted in the browser (AES-GCM, key derived from a passphrase
  that never leaves the device); the server stores only ciphertext and only its owner can fetch it.
- **Workflow editor.** A node canvas for your own automations: triggers, approvals, conditions,
  messages, Work Hub tasks, code and same-site API reads. Workflows, their versions and run history
  are saved per person and private to their author. Code nodes, including your own custom nodes,
  run in a browser worker with no network access. Purchase sign-off rules stay under
  **Workflows → Purchase sign-off** and are enforced by the server.
- **Sign-in and first sign-in.** New people get a temporary password; the first sign-in makes
  them choose their own password (12+ characters, upper and lower case, a number, a symbol, not
  their name or a common password) and set up two-step sign-in. The same rules apply when anyone
  changes their password later. The owner registers the company's mail domains.
- **An assistant in every workspace.** It answers only from data the user is allowed
  to see. Each claim and the summary must cite evidence. Numbers, project codes and
  statuses are checked against that evidence, so a claim like "A17 is complete" fails
  when the record says blocked. Each claim is shown as verified, cited or unsupported.
- **An owner console.**
  - **Overview:** decisions waiting on you, blocked work, budget pressure, each
    department's status, AI health and today's activity, all computed directly
    from company records.
  - **Departments:** add, rename, archive, switch modules on or off, see who is in
    each one.
  - **People & roles:** add people, edit them, reset passwords, disable accounts,
    assign or revoke department roles.
  - **AI models:** add API keys for Claude or GPT (write-only, encrypted), see the models each
    provider offers, and add, edit, test and route model profiles per department. See
    [Model configuration](docs/MODEL_CONFIGURATION.md).
  - **Also:** an AI briefing, AI usage per department, a data inventory with
    retention, an audit log with CSV export, and company settings.
  - **Elevated roles** (owner, security admin) always need an owner's approval.
- **Data protection built into the database.** Tenant and chat isolation use
  PostgreSQL Row-Level Security. The application role cannot delete business data at
  all. Users can delete their own chats, and the owner can set chats to be deleted
  automatically after 30 or 60 days. Users can export their data (GDPR Art. 15/20).
- **Hybrid document search.** Keyword and semantic search (pgvector + local bge-m3 embeddings, English
  and German) are combined with Reciprocal Rank Fusion. Every candidate passes the user's permission
  rules inside the database query.
  - Measured on the included evaluation set (`python -m eval.retrieval`): Recall@5 1.0, with zero
    unauthorised results.
  - If the embedding model is down, search falls back to keyword-only.
- **One local model by default.** Every department and the owner use Qwen 2.5 7B through
  Ollama, with bge-m3 for document search embeddings. Departments differ by permissions,
  tools and data, not by model weights. Other profiles (Qwen 2.5 Coder 7B, Llama 3.2) can
  be routed to a department explicitly. A hosted provider (Claude, or an OpenAI-compatible
  API) can be added for a department only after the owner opts in; there is never a
  silent fallback to it. Routing points at model profiles, never at model names, so moving
  to a newer model is one profile edit.

## Stack

FastAPI · PostgreSQL 17/18 (RLS) · SQLAlchemy Core · Alembic · React + TypeScript
(Vite) · Ollama · optional Anthropic / OpenAI-compatible APIs · Docker Compose ·
pytest against real PostgreSQL.

## Quick start (Docker)

```bash
cp .env.docker.example deploy/.env.docker      # set two long random passwords
ollama pull qwen2.5:7b && ollama pull qwen2.5-coder:7b && ollama pull llama3.2 && ollama pull bge-m3
docker compose --env-file deploy/.env.docker -p abteilo up -d --build
docker compose --env-file deploy/.env.docker -p abteilo run --rm -e ABTEILO_DEMO_PASSWORD='choose-a-demo-password' api python -m abteilo.seed
```

Then open http://127.0.0.1:8000 (or `ABTEILO_HTTP_PORT`). Over plain http on
localhost, set `ABTEILO_COOKIE_SECURE=false` in `deploy/.env.docker`. In
production, keep it `true` and put HTTPS in front of the API. `docker compose
down` keeps the database volume. Removing the volume (`down -v`) deletes all
company data.

Demo accounts (all use the demo password you chose):

| Account | Role |
|---|---|
| `owner@bina.example` | Company owner: owner console, executive briefing |
| `lena.weber@bina.example` | Engineering lead |
| `jonas.becker@bina.example` | Engineer |
| `sara.koch@bina.example` | Finance analyst (approves purchases) |
| `mila.hoffmann@bina.example` | HR specialist |
| `tim.schulz@bina.example` | IT access administrator (proposes role changes) |
| `eva.richter@bina.example` | Security officer (approves role changes) |

All company data in the demo is fictional.

### Day-to-day Docker commands

```bash
docker compose --env-file deploy/.env.docker ps        # what is running
docker compose --env-file deploy/.env.docker stop      # pause; containers and data stay
docker compose --env-file deploy/.env.docker start     # resume
docker compose --env-file deploy/.env.docker logs --tail=100
```

Abteilo needs only its own PostgreSQL container. It does not use Neo4j, Redis
or MongoDB.

## Local development

```bash
# PostgreSQL with pgvector and two roles: abteilo_owner (owns schema) and abteilo_app (runtime, no BYPASSRLS).
# A superuser runs `CREATE EXTENSION vector;` once per database (Docker does this automatically).
cp .env.example .env                  # fill in the database URLs and a demo password
cd backend
python -m venv .venv && .venv/Scripts/pip install -e ".[dev]"    # use .venv/bin/... on macOS/Linux
python -m alembic upgrade head
python -m abteilo.seed
python -m uvicorn abteilo.main:app --reload
python -m pytest                      # needs the ABTEILO_TEST_* database URLs
ruff check .                          # lint

cd ../frontend && npm install && npm run dev   # http://localhost:5173, proxies /api to :8000
```

On Windows with PostgreSQL in WSL, `run-dev.cmd` (or `scripts\dev.ps1`) does all of this in one step:
it starts PostgreSQL and Ollama, applies migrations, starts the API and the web app, and opens the
browser. API and web logs appear in the same terminal; in VS Code, run it from the integrated terminal
or via *Tasks: Run Task → Abteilo: run dev stack*. It prints the demo accounts; the password is
`ABTEILO_DEMO_PASSWORD` from `.env`. Pass `-Seed` on the first run against an empty database. Press
Enter in that terminal to stop.

Passwords are stored only as Argon2 hashes in `core.users`; nobody can read them back. If sign-in is
rejected, run `run-dev.cmd -ResetDemoPassword` to set every demo account to the current `.env` value.
Signed-in users change their own password under *Account & privacy* (current password required; their
other sessions are signed out). A forgotten password is reset by the owner or an administrator under
People & roles in the console. If the owner is locked out, someone with server access runs
`reset-password.cmd <email>` from the project folder (or `python -m abteilo.reset_password <email>` inside
`backend`), which prompts for the new password, signs that person out everywhere and is audited. Five failed
sign-ins for one email within 15 minutes lock it for 15 minutes; a reset clears the lock. There is no
self-service email reset yet: that needs an outgoing mail service.

## Quality gates and CI/CD

`.github/workflows/ci.yml` runs on every push to `main` and every pull request:

| Job | Checks |
|---|---|
| backend | `ruff check`, `pip-audit`, the full pytest suite against PostgreSQL 17 + pgvector as the restricted runtime role |
| frontend | `npm audit --omit=dev --audit-level=high`, strict TypeScript check, production build |
| container | builds the Docker image, migrates an empty database with it, starts the API and checks `/readyz`, `/healthz`, production mode (no API docs, 401 without a session) and security headers |

Pushing a version tag (`git tag v0.1.0 && git push origin v0.1.0`) runs `.github/workflows/release.yml`:
the same gates, then the image is published to `ghcr.io/<owner>/abteilo`. Nothing is deployed
automatically. Third-party actions are pinned to commit SHAs, and Dependabot proposes weekly updates
for pip, npm, Actions and the Docker base images.

## Things to try

**Reports.** In any assistant, ask for a document, e.g. *"Make me a PDF report of the progress of all
projects"* or *"…as a Word report"*. The assistant gathers the live data, writes the report and checks
every statement; the answer ends with a **Report ready** card (Download PDF / Word). Only verified or
cited statements go into the file; unverified ones are left out and counted. Any earlier answer can
also be saved as PDF or Word from the line under it. Downloads are private to the person who asked
and are recorded in the audit log (`assistant.report_exported`). Light, dark and system themes are
switched at the bottom of the left menu.

1. Sign in as Jonas and ask *"What is the status of project A17?"*. Open the
   evidence chips.
2. Ask Jonas's assistant for salary bands. That document is confidential to HR,
   so it is never retrieved, and any invented figures are marked unverified.
3. Have Jonas submit a purchase request, then approve it as Sara. Try approving
   more than the budget allows.
4. As the owner, open **Workflows → How sign-off works today**, add a "Lead sign-off" stage from 2,000 EUR and
   publish it. Submit a 3,000 EUR purchase as Jonas, approve it as Sara, then sign it as
   Lena; the run appears under **Run history**.
5. As Lena, open **Messages**, post a file in the A17 channel, then sign in as Jonas and see it
   unread. Create a vault, store a file, and open it again with the passphrase.
6. As Lena, open **Workflows**, save the Purchase approval template, point "Tell finance" at
   `#a17` and press **Test workflow**: answer the two approvals and the message appears in the
   A17 channel. The **New starter access** template creates real Work Hub tasks.
7. As the owner, add a "Quality" department, add a person to it, register a new
   Ollama model and route the department's heavy work to it.
8. Set chat retention to 30 days under Settings. Then look at the AI usage tab,
   which reports per department and never per person.

## Documentation

- [Architecture](docs/ARCHITECTURE.md): components, data planes, request flow, extending
- [Privacy and GDPR](docs/PRIVACY_AND_GDPR.md): GDPR, BDSG, BetrVG, AI Act mapping
- [Reports](docs/REPORTS.md): AI-authored PDF/Word reports and answer exports
- [Model configuration](docs/MODEL_CONFIGURATION.md): providers, API keys, model discovery and profiles

## Limits

- Retrieval quality was measured on a small synthetic corpus; re-run `python -m eval.retrieval --model bge-m3`
  on representative documents before relying on it. Graph relationships suggested from documents need a reviewer.
  Combined answers across documents, the graph and live records are developer-tested; questions that need
  several reasoning steps (multi-hop) are not yet answered reliably.
- Claim verification checks sources, numbers, identifiers and statuses
  deterministically. It cannot prove that a narrative sentence is true. Such
  sentences are labelled "cited", never "verified".
- Built-in business modules cover Engineering, Finance, HR and IT & Security.
  Further departments get documents and the assistant until their own modules
  are built.
- Workflow triggers run in the author's open browser tab (a schedule fires once a minute while the
  editor is open), not on the server. Email steps are written but not sent: no mail server is
  connected. HTTP steps can only read this site's own `/api/` with the signed-in person's access.
- The demo uses password sign-in. For a real organisation, connect an OIDC
  identity provider.
- This is not legal advice. A real deployment needs the company's data
  protection officer.

## Sharing the code

Never zip the working folder directly: it contains your local `.env`, virtual
environment and `node_modules`. After committing, create a clean archive from
Git, which leaves out everything in `.gitignore`:

```bash
git archive --format=zip -o abteilo.zip HEAD
```

## License

MIT

## End-to-end architecture guide

### Components and trust boundaries

```mermaid
flowchart LR
    User[Employee or company owner] --> Web[React and TypeScript]
    Web --> API[FastAPI: session and department checks]
    API --> Modules[Engineering / Finance / HR / IT modules]
    API --> Assistant[Assistant orchestrator]
    Modules --> DB[(PostgreSQL with RLS)]
    Assistant --> Tools[Permission-checked tools]
    Tools --> DB
    Tools --> Search[Keyword and vector retrieval]
    Search --> DB
    Assistant --> Gate[Evidence sufficiency and claim verification]
    Assistant --> Models[Department model gateway]
    Models --> Ollama[Local Ollama]
    Models -. owner opt-in .-> Hosted[Hosted providers]
    Gate --> Reply[Cited response or insufficient-evidence outcome]
    Reply --> Web
```

### Assistant request lifecycle

```mermaid
sequenceDiagram
    actor Employee
    participant Web as Web workspace
    participant API as FastAPI
    participant Tools as Authorized tools
    participant DB as PostgreSQL RLS
    participant Model as Configured model
    Employee->>Web: Ask a department question
    Web->>API: Send request with session
    API->>API: Resolve principal and permitted workspace
    API->>Model: Request bounded plan using permitted tools
    Model-->>API: Proposed calls and information needs
    API->>Tools: Validate arguments and recheck permissions
    Tools->>DB: Read permitted evidence
    DB-->>API: Scoped evidence through tools
    API->>API: Check evidence sufficiency
    alt Evidence sufficient
        API->>Model: Generate answer from evidence
        Model-->>API: Claims and evidence references
        API->>API: Verify claims and derive outcome
        API-->>Web: Answer with evidence and claim status
    else Evidence insufficient
        API-->>Web: Insufficient-evidence outcome
    end
```

### Walkthrough and operational handoff

1. Follow Quick start or Local development above; migrate before seeding the fictional company.
2. Sign in as the owner, inspect departments and people, and confirm model routing before inviting users.
3. Sign in as an employee and create a project/task or another department record using that role's module.
4. Ask about the new record and inspect the evidence chips. Ask for an inaccessible HR document to exercise the permission boundary.
5. Request a report and inspect its citations and omitted unsupported statements.
6. Exercise a purchase or role-change approval with separate authorized accounts; inspect the audit trail.
7. Configure retention and export policies. Back up the database and deployment configuration, and test restoration without relying on demo seed data.

Source map: [API entrypoint](backend/abteilo/main.py), [orchestrator](backend/abteilo/ai/orchestrator.py), [authorization](backend/abteilo/authz.py), [database boundary](backend/abteilo/db.py), [department modules](backend/abteilo/modules/), [architecture](docs/ARCHITECTURE.md).

| Symptom | Check |
| --- | --- |
| API not ready | Database connectivity, migration revision, runtime role, and `/readyz` |
| No grounded answer | Evidence sufficiency, document permissions, and configured model availability |
| Sign-in fails | Demo password configuration, account state, lockout, and documented reset procedure |
| Vector search unavailable | Ollama embedding model; keyword retrieval remains the degraded path |

Use the existing backend, frontend, and container gates above. Real PostgreSQL tests are essential: a mock database cannot verify RLS. Retrieval scores in this README are historical measurements on the included corpus, not a guarantee for company documents.
