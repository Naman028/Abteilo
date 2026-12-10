# Abteilo: architecture, threat model and flaw analysis

Status: analysis of commit `bf5c364` plus the uncommitted working tree, November 2026.
Purpose: one place that explains what Abteilo is, why every part exists, how it can be attacked,
what is weak today and what to do next. Facts marked **verified** were checked in the code;
everything else is labelled as an assessment.

Contents:
1. Why Abteilo exists
2. System at a glance
3. Tech stack: why this, why not the alternatives
4. The nine core design decisions
5. Threat model: attackers, attacks and defences
6. Flaws and gaps, ranked
7. Deployment models: self-hosted versus SaaS
8. Roadmap to the next level
9. Interview guide

---

## 1. Why Abteilo exists

Departments in a company talk through many separate tools and pay for many subscriptions that
not everyone uses. Staff paste company data into outside AI subscriptions (GPT, Claude), which is
a security and privacy risk. Abteilo replaces that with:

- **one central, protected database** for the whole company's work;
- **department workspaces** (Engineering, Finance, HR, IT and custom ones) on that one database;
- **AI assistants** that answer only from data the asking person may see, cite their evidence,
  and run on **local open-source models by default** (free, data stays in-house);
- **paid cloud models (Claude, OpenAI) as an owner opt-in** per department, for heavy work.

The goal: the company becomes AI-native, its departments share one source of truth, and the data
is protected by guardrails in the backend and the database, not by trust in the client or the model.

---

## 2. System at a glance

A **modular monolith**: one FastAPI application, one PostgreSQL database with pgvector, one
background worker, and a React single-page app served by the API (same origin, no CORS).

```
Browser (React SPA)
   │  session cookie (http-only, same-site strict) + custom header on writes
   ▼
FastAPI ── sessions + fresh grants per request
   ├── department modules (engineering, finance, hr, it, workflows)
   ├── documents + hybrid search (keyword + vectors, rank fusion)
   ├── graph reads (relationships between records)
   └── assistant orchestrator ── typed tools (permission re-checked)
           │                    └─ claim verifier
           └── model gateway ── Ollama (local)  ·  Claude/OpenAI (owner opt-in)
Worker ── embeddings · graph projection · relationship suggestions · retention
All of it ──► PostgreSQL 17 + pgvector
              core schema: business data, documents, vectors, graph, audit (no DELETE)
              conv schema: personal chats and reports (owner-only, deletable)
```

Size: 95 API endpoints, 124 backend tests against real PostgreSQL (**verified** count of `def test_`).

---

## 3. Tech stack: why this, why not the alternatives

The common thread: **one PostgreSQL database does most of the work, so one set of security rules
protects everything.** Every extra datastore is another thing to secure, back up and keep in sync.

### Backend

| Choice | Why | Why not the alternatives |
|---|---|---|
| Python 3.12 | The AI ecosystem (model SDKs, PDF/Word libraries, evaluation) lives here | Node: weaker AI tooling. Go/Java: faster, more code per feature |
| FastAPI | Validates every input against a typed model before code runs; streaming (SSE); generated API docs | Django: own ORM and admin to fight. Flask: no built-in validation |
| Pydantic | Typed request models; also constrains the model's planned tool calls | Hand-written checks: easy to miss one |
| SQLAlchemy **Core** (no ORM) | Explicit SQL: row locks (`FOR UPDATE`) and permission clauses are visible | ORM: hidden queries and lazy loading make locks and security rules easy to get wrong |
| psycopg 3 | Standard modern PostgreSQL driver | — |
| Alembic | Versioned schema; RLS policies and grants live in migrations | Hand-run SQL: no history, no repeatable deploy |
| Argon2 | Memory-hard password hashing, resistant to GPU cracking | bcrypt: older. SHA-256: far too fast |

### Data

| Choice | Why | Why not the alternatives |
|---|---|---|
| PostgreSQL | Transactions, row locks, constraints, Row-Level Security, full-text search in one engine | MongoDB: no RLS, weaker multi-row transactions (approvals and budgets need both). MySQL: no RLS |
| pgvector | Vectors live next to documents, under the same tenant and permission rules | Pinecone/Qdrant/Weaviate: second store to secure and sync; permissions would have to be copied |
| Graph tables in PostgreSQL | Relationship graph reuses RLS | Neo4j: richer queries, second database to keep in sync and secure |
| Database as job queue | Worker polls a status column; nothing extra to run | Redis/Celery/Kafka: more moving parts, unneeded at this scale |

### AI

| Choice | Why | Why not the alternatives |
|---|---|---|
| Ollama + qwen2.5 + bge-m3 | Free, local, data never leaves; bge-m3 handles English and German | Hosted-only APIs: the data-leak problem Abteilo exists to solve |
| Claude/OpenAI as owner opt-in | Heavy work where a department needs it | Automatic fallback: would silently send data outside |
| No agent framework (LangChain etc.) | Tool allowlist and claim verifier need exact control | Frameworks hide prompts and tool execution, exactly where permissions must hold |

### Frontend and deploy

| Choice | Why | Why not the alternatives |
|---|---|---|
| React + TypeScript + Vite | Ecosystem, type safety, fast builds; served by the API (one origin) | Next.js: server rendering not needed, second server |
| Docker Compose | One command to run the whole stack on a company's own machine or cloud | Kubernetes: far too heavy for one company's installation |
| Modular monolith | One codebase, one deploy, departments as modules | Microservices: network calls, distributed failures, no team large enough to need them |

---

## 4. The nine core design decisions

Each one: the problem, what Abteilo does, and the alternatives it rejected.

### D1. Company data isolation in one database — *Row-Level Security*
- **Problem:** no query may ever return another company's rows, even if a developer forgets a filter;
  pooled connections must not carry one request's company into the next.
- **Design:** every tenant table has `company_id` and a PostgreSQL RLS policy (`FORCE ROW LEVEL
  SECURITY`, **verified** in migration 0001). Trusted code sets `app.company_id` per transaction with
  `set_config(..., true)` (**verified** in `db.py`), so the setting dies with the transaction. The app
  connects as a role that owns nothing and has no `BYPASSRLS`.
- **Alternatives:** filters in application code (one bug leaks); database per company (strongest,
  heavy operations); schema per company (middle ground, many schemas to migrate).

### D2. Who is asking and what they may do — *server-side sessions + fresh grants + CSRF defence*
- **Problem:** tie each request to a person; revocation must work on the very next request; writes
  must not be forgeable from another site.
- **Design:** opaque random session token in an http-only, same-site strict cookie; the database stores
  only its hash. Every request re-loads the user, membership and active roles. Writes also need a
  custom header a cross-site form cannot add.
- **Alternatives:** JWT with roles inside (stale until expiry); caching grants at login (stale);
  external OIDC (planned, not built).

### D3. History that survives bugs and attackers; chats that can be deleted — *privilege separation*
- **Problem:** business records and the audit trail must never be erased through the app, but personal
  chats must be deletable for privacy and retention.
- **Design:** the runtime role has no `DELETE` on the `core` schema and no `UPDATE` on append-only tables.
  The `conv` schema (chats) allows deletion under owner-only RLS. A dedicated retention flag lets the
  purge job see all chats of one company.
- **Alternatives:** soft-delete flags (nothing stops a real DELETE); triggers (hidden logic).

### D4. Approvals that cannot overspend or be self-signed — *row locks + version pinning*
- **Problem:** two approvers at once must not both spend the last of a budget; nobody signs their own
  request; changing approval rules must not alter requests already in flight.
- **Design:** the budget row is locked `FOR UPDATE` at final approval; request and run rows are locked
  in a fixed order (no deadlocks); each request copies the stages of the workflow version published at
  submission. Separation of duties is checked in code and by database CHECK constraints.
- **Alternatives:** optimistic retry; `SERIALIZABLE` isolation (broad aborts); one fixed rule.

### D5. Slow model work without blocking — *database-backed background worker*
- **Problem:** embeddings, graph rebuilds and purges are slow and depend on a model server that may be
  down, but uploads must stay fast and locks must not be held while the model runs.
- **Design:** versions carry `index_status`; the worker embeds outside any transaction and writes back
  only if the version is still pending; failures count attempts until `failed`.
- **Alternatives:** embed in the request (slow, fragile); message broker (extra infrastructure).

### D6. Finding passages without leaking hidden ones — *hybrid search with in-query authorisation*
- **Problem:** find relevant passages by meaning and exact terms, only among documents the person may
  read, and keep working when the embedding model is down.
- **Design:** keyword and vector candidates are each filtered by a visibility clause **inside SQL**,
  then merged with Reciprocal Rank Fusion; on embedding errors it degrades to keyword-only.
- **Alternatives:** filter after ranking (drops or leaks results); one ranking signal only.

### D7. Relationships between records — *idempotent graph projection in PostgreSQL*
- **Problem:** answers need "what blocks what" across projects, tasks, people and documents, always
  current and tenant-safe.
- **Design:** the worker projects records into entities and edges, one transaction per company,
  serialised by a row lock; obsolete edges are ended, never deleted (history kept).
- **Alternatives:** a separate graph database; computing joins at query time.

### D8. Letting the model choose data without widening access — *typed tool allowlist*
- **Problem:** the model decides what to fetch, but model output is untrusted and can be steered by
  document text.
- **Design:** the model sees only tools this person may use here; each call is validated against the
  tool's typed arguments, re-checked at execution inside the tenant transaction; evidence is capped at
  12 items / 12 000 characters; model routing per department behind an external-AI switch.
- **Alternatives:** free-form agent with database access (unsafe); fixed retrieval (rigid).

### D9. Answers that state only what the data supports — *sufficiency gate + claim verification*
- **Problem:** the model may invent figures or causes.
- **Design:** before generating, check that the evidence covers the question's information needs; after,
  check each claim's numbers, codes, names and statuses against the cited lines. Live records beat
  documents. Each claim is graded verified / cited / outdated / conflicting / unsupported.
- **Alternatives:** "cite your sources" prompt (unchecked); a second model as judge (same failure modes).

---

## 5. Threat model: attackers, attacks and defences

### Assets
Business records (budgets, purchases, leave, salaries), confidential documents, the audit trail,
personal chats, credentials and sessions, external AI API keys, the GPU/model capacity.

### Attackers
1. **Outsider** on the internet or the company network.
2. **Malicious or curious employee** with a valid account (the most realistic).
3. **Another company** on the same installation (SaaS only).
4. **Poisoned content**: a document or record written to steer the AI (prompt injection).
5. **Compromised component**: the API process, a dependency, a stolen backup or laptop.

### Attack-by-attack

| Attack | Defence today | Verdict |
|---|---|---|
| Read another company's data | RLS on every tenant table, forced, non-owner runtime role (**verified**) | Strong against bugs. Not against a fully compromised API process (it sets the company itself) |
| Employee reads another department's data | Grants reloaded per request; visibility enforced in SQL for search; documents re-checked on every open | Strong |
| Employee widens access via the AI | Tool allowlist, typed args, re-check at execution | Strong |
| Prompt injection in a document (e.g. the seeded "Supplier Note") | Evidence passed as data; model cannot call tools outside the allowlist; verifier rejects unsupported claims | Good structurally; the "ignore instructions in evidence" line is only a prompt, the real protection is the allowlist |
| Session theft via XSS | http-only cookie; Content-Security-Policy `default-src 'self'` (**verified**) | Good |
| CSRF | same-site strict cookie + mandatory custom header on writes (**verified**) | Strong |
| Use a session after being fired | session and grants re-checked every request | Strong |
| Password guessing on one account | 5 failures / 15 min per email (**verified**) | Works, **but** see flaw 3 (lockout abuse) |
| Password spraying across many accounts | none (no per-IP or global limit) | **Gap** |
| Stolen database dump | session tokens stored hashed; passwords Argon2 | Partial: business data and documents are plain text in the dump |
| Stolen backup | no backup tooling exists | **Gap** |
| Destroy or rewrite history | no DELETE grant on `core`; no UPDATE on append-only tables | Strong |
| Double-spend a budget by racing approvals | row lock on budget; fixed lock order | Strong (has a concurrency test) |
| Self-approval | application check + database CHECK | Strong |
| SQL injection | parameterised queries; the few dynamic statements build column names only from typed models with an identifier check, or table names from an internal map (**verified**) | Strong |
| Upload abuse | 1 MiB cap, strict UTF-8, NUL bytes refused (**verified**) | Good |
| Exhaust the GPU / deny service | only login is throttled | **Gap** |
| Data leaking to an external AI | external providers require owner opt-in per department | Good |
| Error messages leaking internals | stable error codes; values never echoed; API docs off in production (**verified**) | Good |
| Unauthenticated access to the model server | Ollama has no auth; safe only while bound to localhost | **Risk** depends on deployment |

---

## 6. Flaws and gaps, ranked

Severity: **High** = conflicts with the root goal or exploitable; **Medium** = needed before real
customers; **Low** = hardening or product polish.

| # | Severity | Flaw | Evidence | Fix direction |
|---|---|---|---|---|
| F1 | High → **partly addressed** | **No encryption inside the product.** Documents and records are plain text inside PostgreSQL. Now documented per layer (`PRIVACY_AND_GDPR.md`, "Encryption"): TLS to the database, at-rest encryption from the platform, encrypted backups. | grep over code and migrations: no encryption library or `pgcrypto` | Open decision: field-level encryption for the most sensitive fields with keys from a key manager |
| F2 | High → **addressed for development** | **No backups or restore test.** | — | `scripts/backup.sh`: AES-256 encrypted dumps, checksum, manifest, restore drill into a scratch database (verified 2026-11-29 on the dev database: 37 manifest lines matched; tampered file and missing passphrase refused). Daily automatic since then: `dev.ps1` runs `backup.sh daily` (one a day, 14 kept, weekly verify). Production still needs off-site storage and PITR |
| F3 | High → **fixed** (migration 0013) | **Login lockout can be abused.** After 5 failures the correct password is refused too, so anyone who knows an email can lock that person out. | `security.py:65` | Done: 5 failures per 15 min per email *and* client address; nobody else behind the same address is ever affected; parallel guesses are serialised per email so a burst cannot outrun the count; X-Forwarded-For trusted only from `FORWARDED_ALLOW_IPS`. Residual: one wrong guess on each of many accounts (spraying) is not stopped, and neither is guessing from many addresses; both need MFA/OIDC (F6) |
| F4 | Medium → **fixed** | **No rate limits beyond login.** One user can saturate the local model for everyone. | backend audit doc, "Not done" | Done: 60 recorded model calls per person per 10 minutes (cancelled ones count) and at most 2 answers generating at once per person (`ASSISTANT_RATE_LIMITED`). The in-flight cap is per API process |
| F5 | Medium | **Tenant context is set by the app.** RLS stops forgotten filters, but a compromised API could set any company. Inherent to shared tables. | `db.py::transaction` | Acceptable for self-hosted (one company). For SaaS enterprise tier: database per company |
| F6 | Medium → **fixed** (migrations 0020, 0021) | **Password sign-in only, no MFA.** No OIDC/SSO, so offboarding in the company's identity provider does not remove Abteilo access. | README "Limits" | Done: two-step sign-in for password accounts (authenticator codes, recovery codes, company requirement, admin reset) and company sign-in with Microsoft Entra ID (OIDC code flow with PKCE, state bound to the browser, nonce, signature, issuer, audience and expiry checked; links only existing members, by stable id after the first sign-in). Setup: `docs/COMPANY_SIGN_IN.md`. Open: no live test against a real Entra tenant yet; authenticator secrets not yet encrypted with a key manager (F1) |
| F7 | Medium | **One external AI key per installation.** Fine self-hosted; as SaaS every company bills to one key and cannot bring its own. | env settings in `config.py` | Per-company encrypted provider credentials |
| F8 | Medium → **fixed for Linux deploys** | **Ollama unauthenticated.** In Docker on Linux the host's Ollama must listen beyond localhost to be reachable, which can expose it on the network. | `docker-compose.yml` uses `host.docker.internal` | Done: `docker compose --profile local-ollama` runs Ollama inside the private network with no published port |
| F9 | Low → **fixed** (migration 0013) | **Sessions: 12 h absolute, no idle timeout.** | `config.py` | Done: sessions unused for 60 minutes stop working |
| F15 | Medium → **fixed** (migration 0012) | **Retention flag could delete young chats.** The purge context lifted the owner-only rule for every command; the age limit lived only in code. | found in rederive problem 3 | Done: the database policy lets the purge delete only expired chats and reports |
| F16 | Medium → **built** (migration 0014) | **Approved purchases could not be revoked or replaced, and small teams could not sign two stages.** | rederive problem 4 | Done: revoke with reason, superseding requests (atomic replace, freed budget), owner-granted signing exceptions (limit, at most 90 days, flagged). See `APPROVAL_CHANGES_DESIGN.md` |
| F17 | Medium → **built** (migration 0015) | **One model call at a time per GPU: many users queue.** | stress test, 12 people on Ollama: median 37 s | Done: local vLLM provider (batches requests on one GPU; no external-AI opt-in), compose profile `local-vllm`. Measured on an RTX 4060 Laptop (8 GB) with Qwen2.5-3B-AWQ and 16 concurrent generations: 12 people at once median 14 s, 24 questions at once median 19 s, all answered. The 3B model answers less completely than 7B; 100 people needs a 24 GB+ GPU |
| F18 | High → **built** (migration 0016) | **A down model meant no answers.** | production review | Done: each model profile may name a fallback (console: Models > "If unavailable, use"), up to 3 deep; a model that just failed is skipped for 30 s; every attempt is recorded; an external fallback still needs the owner's opt-in; streaming falls back only before any text is shown. `dev.ps1`: vLLM failure never blocks the app, Ollama's GPU memory is freed first, backups live outside WSL and a fresh one precedes every pending migration |
| F19 | Medium → **built** (migration 0017) | **Backups could not be seen or controlled by the owner.** | user request | Done: owner console Backups card (automatic or manual, Back up now, history with restore checks, runner warning); runner `backup.sh watch` started and stopped by `dev.ps1`; the app role can read but never write backup records |
| F20 | High → **built** (migration 0018) | **Nobody could see whether the system was working; the dev script never started the worker.** | production review | Done: owner console "System health" (worker, backups, AI models with fallbacks, search index; each says what a problem means for people), worker heartbeat, token-protected `/metrics` for hosted alerting, `dev.ps1` starts and stops the worker. Not yet: e-mail or chat alerts (a monitoring service reading `/metrics` does this when hosted) |
| F21 | High → **built** | **No path from the repository to a running, secured installation.** | production review | Done: `docker-compose.prod.yml` (Caddy HTTPS with HSTS, backup before every migration, backup runner service, proxy-only forwarded addresses), `.env.production.example`, `python -m abteilo.company` for the first company, `docs/DEPLOYMENT.md` (server choice, first deploy, updates, rollback, off-site backups, monitoring, staging); verified as a full production stack locally; CI also checks the backup image and production compose. Open: off-site backup copy is a documented cron step, not built; no real server deployed yet |
| F10 | Low → **fixed** (migration 0019) | **Documents are plain-text only.** Uploads must be UTF-8 text; no PDF or Word ingestion. | `documents.py::_read_upload` | Done: PDF and Word (.docx) up to 10 MiB; text extracted in a separate process with a 30 s limit, page and unpacked-size limits; type decided from the bytes; the original is kept in PostgreSQL (same RLS and backups) and downloadable with the same permission check, audited. Not yet: scanned PDFs (needs OCR), old .doc, tables keep their text but not their position |
| F11 | Low | **Multi-step questions are unreliable.** | README "Limits" | Multi-hop planning with the same verifier |
| F12 | Low | **Business gaps:** no public holidays, no half-day leave, approved leave cannot be cancelled, any budget period accepted. | backend audit doc | Per the audit's "Not done" table |
| F13 | Design | **Planned desktop app must not connect to the database directly.** It would put database credentials on every laptop and bypass every permission check. | product plan | Desktop/Mac app = a wrapper around the web client, talking to the company's backend over HTTPS |
| F14 | Process | **No written decision records.** The reasons in this file were reconstructed from code. | `docs/` | Keep short ADRs for future decisions |

Not yet examined: log contents beyond the access-log format, frontend error handling, dependency CVE scan,
container image hardening.

---

## 7. Deployment models: self-hosted versus SaaS

Abteilo is planned as **self-hosted first**: each company runs it on its own cloud. The code already
supports many companies in one database, so a later SaaS needs no rewrite of isolation.

| Model | How | When to use |
|---|---|---|
| Self-hosted | One installation per company; RLS still protects against bugs | Now; strongest data-control story |
| SaaS **pool** | Shared tables + RLS (what the code does) | Small customers, cheapest |
| SaaS **silo** | Database per company | Enterprise customers who demand separate keys, region, backups |

Mature SaaS products mix pool and silo. Whatever the model, isolation must also cover vectors
(already in the same database), files, caches, logs, backups, deletion of a customer and encryption keys,
with an automated cross-company leak test.

---

## 8. Roadmap to the next level

Ordered so each step closes a risk before adding features.

1. **Data protection promises (F1, F2):** encryption at rest + TLS to the database documented and
   enforced in deploy; backup + restore drill script; decide on field-level encryption.
2. **Sign-in hardening (F3, F9):** IP-aware throttling without account lockout; idle session timeout.
3. **Resource limits (F4, F8):** per-user assistant limits; Ollama inside the private network.
4. **Identity (F6):** OIDC sign-in with MFA from the company's provider.
5. **Desktop client (F13):** wrap the existing web client; backend stays on the company's server.
6. **Product depth (F10–F12):** PDF/Word ingestion, multi-hop answers, leave and budget gaps.
7. **SaaS readiness (F5, F7):** per-company provider keys, per-company export/restore, silo option.

---

## 9. Interview guide

**One-line pitch:** "A self-hosted, AI-native workspace where every department works on one protected
database, and assistants on local open models answer only from data the person may see, with every
claim checked against its source."

**Questions to be ready for:**

- *How do you stop one company seeing another's data?* — PostgreSQL Row-Level Security, forced, with a
  transaction-local company setting and a non-owner runtime role; filters can be forgotten, the policy cannot.
- *Why not JWT?* — Revocation. Roles inside a token stay valid until expiry; Abteilo re-reads grants on
  every request for one cheap query.
- *How do you stop the AI leaking data?* — The model never touches the database. It can only request
  typed tools the person is allowed to use, and each call is re-checked at execution.
- *What about prompt injection?* — Injected text can change what the model *says*, not what it can
  *fetch*; and every claim must match its cited evidence or it is marked unsupported.
- *How do you prevent hallucinated numbers?* — A sufficiency gate before generation and deterministic
  claim checks after; live records beat documents.
- *Why one database for everything?* — One set of security rules, one backup, one transaction boundary.
- *Two approvers click at once?* — Row lock on the budget, fixed lock order, version-pinned stages.
- *What would you do differently / what is weak?* — Be honest: section 6, especially encryption,
  backups and login throttling, and how you would fix each.
- *How would you scale it?* — More workers, a dedicated model server or GPU pool, read replicas, and
  database-per-company for enterprise SaaS customers. Not microservices until a team needs them.
