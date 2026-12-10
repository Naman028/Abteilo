# Failure modes of the Abteilo backend

Status: research, 2026-12-14. This is the basis for deciding where supervised self-healing is worth building
(see `PROPOSAL_MODELS_AND_SELF_HEALING.md`). Nothing here is implemented yet.

## How this was made

- **Source:** the backend code as it stands, read file by file. Each entry cites the lines where the failure
  arises, how it is noticed today, and what recovers it today.
- **Limit:** there is no production history yet. These are failures the code *can* have, not failures counted in
  use. Entries marked *inferred* follow from the code but were not reproduced.
- **Next step for proof:** each entry should be triggered on purpose in a test environment (stop Ollama, remove a
  model, revoke a key, fill the disk, kill the worker mid-pass). That gives real numbers and becomes the
  evaluation for the thesis.

## How the background work runs

This matters for what "healing" can touch. There is no job table and no "processing" state.

- `worker.py` is one loop every 20 s: heartbeat, then indexing, then graph projection and extraction, then
  retention (hourly).
- **The queues are status columns:**
  - `document_versions.index_status` (pending, indexed or failed, with attempts and an error code);
  - `graph_extraction_runs` (failed with attempts below 3);
  - `graph_projection_state`;
  - `backup_requests.status`.
- **A crash leaves nothing locked:** the row simply stays pending. It also means a document that crashes the
  worker is picked first again after every restart.

These status columns, plus model configuration (`model_profiles.enabled`, `fallback_code`, `model_routes`), are
the **only things a healing action may change**. None of them is business data.

## Remediation classes

- **SUP:** a supervised action. It changes only configuration or queue state, can be undone, and needs approval
  (or an admin-enabled automatic switch).
- **ALERT:** alert and log only. The fix belongs to a person: an operator, a download, a secret, a schema change
  or a code fix.
- **BUG:** a defect in our code. It gets fixed in code, not healed at runtime. Self-healing must never cover up
  a bug.

## Bugs found (fix in code first)

These turned up during the research and were confirmed by reading the code. Each one turns an ordinary outage
into something worse.

| id | Where | What goes wrong |
|---|---|---|
| G10 | `ai/providers.py:100` (and the vLLM and OpenAI-compatible equivalents) | `response.json()` is outside the try. A provider (or a proxy in front of it) answering 200 with a non-JSON body raises `ValueError`. That escapes the gateway as INTERNAL_ERROR, no fallback is tried, and the ai_runs row says `ok`. |
| I3 | `ai/embeddings.py:62`, `indexer.py:58` | The same problem for embeddings. Only `EmbeddingError` is caught, so one bad response aborts the **whole indexing pass for every company**, every 20 s, and the version never reaches `failed`. |
| X2 | `graph_extraction.py:157-162` | Only `AppError` is caught. Any other exception aborts the extraction pass for all companies, and the same version is selected again on every cycle (a "poison" document). |
| G9 | `ai/gateway.py:186-216` | `MODEL_BUSY` (all generation slots taken) is not a `ProviderError`, so the run is recorded with status `ok`. Health and metrics never see the GPU being saturated. |
| R1 | `reports.py:283` | Only `ModelUnavailable` is caught, while `ModelBusy` is a separate error class. A busy model aborts the whole report instead of producing the records-only version. |
| G8 | `ai/gateway.py:115-116` | When the routed profile is external and external AI is off, the request is refused before its fallbacks are read, even if a local fallback exists. The health page meanwhile says "fallback answers instead". `reports.py:253` has the same problem. |
| B1 | `scripts/backup.sh:145-148` | If the backup runner dies between claiming a request and finishing it, the request stays `running` forever. The unique index then blocks "Back up now" with 409 permanently. Nothing detects it. |

Smaller code fixes with the same character:

- **G13:** cancelled and invalid-output runs count as model failures on the health page.
- **O1:** the overview's "AI reachable" flag only checks Ollama, even when routes use vLLM or external providers.
- **W3:** the worker heartbeat is written only at the top of a pass. One long pass can exceed the 180 s threshold
  and falsely show "Not running".

## Catalogue

Grouped by area. Each entry gives the symptom, the root cause, how it is detected today, recovery today, and its
class. Error codes are the stable codes the backend already uses.

### Worker

| id | Symptom | Root cause | Detected today | Recovery today | Class |
|---|---|---|---|---|---|
| W1 | Health: "Background worker: Not running"; new documents not searchable by meaning | Process crashed or stopped; database unreachable | Stale heartbeat (`health.py:62-67`); `/metrics` | Compose `restart: unless-stopped` | SUP: restart worker (operator platform) |
| W2 | Worker alive but hung; nothing restarts it | A call that never returns; no compose healthcheck for the worker | Stale heartbeat | None | SUP: restart worker if heartbeat older than N min, **only** if W3 is fixed first |
| W3 | False "Not running" while busy | Heartbeat only at the top of a long pass | Misfires | None | BUG |
| W4 | Retention skipped for the remaining companies until next hour | One company's purge raises and aborts the list | Log `retention_failed` | Next hourly run | ALERT: retention deletes data, so never re-run automatically |
| W5 | Worker killed for memory again and again on one document (*inferred*) | 256 MB limit and a very large version; no attempt count on crash | Heartbeat gaps | Restart, which loops | SUP: quarantine the version (mark failed with an operator code) |

### Indexing and search

| id | Symptom | Root cause | Detected today | Recovery today | Class |
|---|---|---|---|---|---|
| I1 | "N failed" in the search index after a **short** Ollama restart; documents found by keyword only | 3 attempts, 20 s apart, with no backoff: a one-minute outage fails every pending version permanently | `index_error_code`; health index warning | Owner presses "retry" | **SUP: requeue versions with transient codes (`EMBEDDING_UNAVAILABLE`, `EMBEDDING_TIMEOUT`) once the embedder answers again** |
| I2 | Every new version fails | Embedding model not pulled, or misspelled in config | `EMBEDDING_MODEL_NOT_INSTALLED` | Retry after fixing | ALERT (pulling is a download), then SUP requeue |
| I3 | Indexing aborted for all companies | See bugs | Log only | None | BUG |
| I4 | Dimension mismatch; search silently keyword-only | Same model name now gives a different vector size | `EMBEDDING_DIMENSION_MISMATCH` | Keyword fallback | ALERT; re-embedding only after operator approval |
| I5 | Older documents silently drop out of meaning-based search after the embedding model changes | Search filters by model name; old versions stay "indexed" and are never re-embedded | **Not detected** (health says "up to date") | None | **SUP: requeue versions whose embedding model differs from the configured one** |
| I6 | One version always fails | Chunk too long for the model's context | `EMBEDDING_INPUT_REJECTED` | Retry fails again | ALERT |
| I7 | Search keyword-only for a while | Query-time embedding times out or Ollama is down | `degraded` per query | Keyword fallback | ALERT on the degraded rate |

### AI gateway and providers

| id | Symptom | Root cause | Detected today | Recovery today | Class |
|---|---|---|---|---|---|
| G1 | Fallback answers, or MODEL_UNAVAILABLE | Ollama or vLLM down | Provider codes; ai_runs; health | Fallback chain; 30 s down window | SUP: route to a healthy **local** profile |
| G2 | Every request waits up to about 3 × 120 s, then fails | Whole chain is down, so the chain is retried anyway; no circuit breaker | ai_runs failure ratio | None | SUP: temporary re-route to a reachable local profile; ALERT |
| G3 | Each API process probes a dead model separately | The down list is per process (documented shortcut) | Not detected | Per process | ALERT (design limit) |
| G4 | Fallback answers | Model not pulled in Ollama or vLLM | `MODEL_NOT_INSTALLED`; profile flag "not in provider's list"; **health misses it** | Fallback | ALERT (download); SUP: route to a profile whose model is listed |
| G5 | Fallback answers; owner believes the hosted model works | API key revoked or expired | `PROVIDER_AUTH_FAILED`; **health reports OK** | Fallback | **SUP: disable the profile; ALERT to replace the key** |
| G6 | Slow or fallback answers under load | Provider 429 | `MODEL_RATE_LIMITED` | Fallback | SUP: longer down window for that profile |
| G7 | All external calls fail though health says configured | Secrets key missing or rotated | `PROVIDER_KEY_UNREADABLE`; **health misses it** | Fallback | ALERT (secrets are operator-only) |
| G8 | Refused despite a local fallback | See bugs | 409 | None | BUG |
| G9 | MODEL_BUSY recorded as ok | See bugs | Not detected | None | BUG |
| G10 | INTERNAL_ERROR, no fallback | See bugs | Log | None | BUG |
| G11 | Partial answer, then error | Stream dropped mid-answer | `MODEL_STREAM_INTERRUPTED` | Fallback only if nothing was shown yet | ALERT |
| G12 | "Invalid response" | Model output fails the schema (small model, low answer length) | `MODEL_INVALID_OUTPUT` | None, by design | SUP: route to a stronger **local** profile; ALERT |
| G13 | Spurious "model calls failed" warning | Cancellations count as failures | The check itself | n/a | BUG |
| G14 | Assistant rate limit hit sooner during outages (*inferred*) | Each fallback attempt counts toward the person's budget | 429 | 10-minute window | ALERT |

### Graph, reports and backups

| id | Symptom | Root cause | Detected today | Recovery today | Class |
|---|---|---|---|---|---|
| X1 | Relationship suggestions stop for some documents | Model down or busy during the 3 attempts, then permanent; no reset | Extraction runs table; `/admin/graph` | Only a new document version | **SUP: requeue failed runs with transient codes once the model is healthy** |
| X2 | Extraction aborted for everyone | See bugs | Log | None | BUG |
| X3 | Graph answers marked "projection stale" | Projection SQL error or lock wait | Graph status `failed`; **not on the health page** | Next cycle; manual rebuild | SUP: trigger the rebuild (derived data only) |
| X4 | Graph query error | Traversal over the 2 s statement timeout | `GRAPH_TIMEOUT` | Caller degrades | ALERT |
| R1 | Report aborted by a busy model | See bugs | Error event | None | BUG |
| R2 | Report refused when external is off | Same as G8 | 409 | None | BUG |
| R3 | Report without narrative | Model unavailable or invalid output | Note in the report | Records-only report | As G1 |
| B1 | "Back up now" blocked forever | See bugs | **Not detected** | None | BUG; then SUP: mark stale `running` request failed |
| B2 | Health critical: backup runner down or last backup failed | Runner stopped; disk full; passphrase unreadable | Health; `backup_runs` | None | ALERT |
| B3 | Backups taken but restore never proven | Weekly verification fails | **Not detected** | None | ALERT |

### Database, sign-in, uploads, configuration

| id | Symptom | Root cause | Detected today | Recovery today | Class |
|---|---|---|---|---|---|
| D1 | Requests hang, then 500 | Connection pool exhausted (10 + 5), made worse by the health page holding a transaction during HTTP probes | readyz slow; 5xx metrics | Pool pre-ping | ALERT |
| D2 | Everything 5xx | PostgreSQL down | readyz 503 | Reconnect | ALERT |
| D3 | Writes fail while readyz is green | Disk full | **Not detected** | None | ALERT |
| D4 | 500 on new endpoints | Code newer than the schema (migration not run) | **Not detected** | Compose runs migrations first | ALERT |
| S1 | Real user locked out | 5 failures in 15 min; behind a misconfigured proxy, everyone shares one address | `login_failures`; 429 | Window expiry | ALERT; optional SUP: admin-approved clearing of that email's throttle |
| S2 | Every two-step code rejected | Server clock off by more than 30 s | **Not detected** | Recovery codes; admin reset | ALERT (time sync is host-level) |
| S3 | Company sign-in fails | Identity provider down, secret expired, clock skew | Error code on redirect; **not on the health page** | Key refetch | SUP: clear cached provider metadata; ALERT on expiring secret |
| S4 | Sign-in "busy" | More than 1000 open sign-ins (flood) | Redirect code | Expired rows cleaned | ALERT |
| U1, U2 | Upload rejected | Too large, wrong encoding, scanned or encrypted PDF, parser timeout | 413/422 with codes | None needed | By design |
| C1 | Keys cannot be saved in a compose deployment (*inferred*) | `ABTEILO_SECRETS_KEY` not passed in `docker-compose.yml` | 409 on save | None | Config fix |
| O1 | "AI reachable" misleading | Only Ollama is probed | n/a | n/a | BUG |

## What this means for self-healing

1. **Fix the bugs first.** Bugs G10, I3, X2, G9, R1, G8 and B1 make outages worse than they need to be. A
   healing that works around them would hide defects. These are small code fixes with focused tests.
2. **Close the detection gaps next.** Several failures are invisible to the health page today: I5, G4, G5, G7,
   B1, B3, D3, D4, S2 and S3. A healing cannot start on something nobody detects, so detection is phase 1 of
   self-healing anyway.
3. **First supervised healings.** These are the strongest candidates: common, detectable, reversible, and
   touching only queue state or configuration.
   - **I1:** requeue embedding failures with transient codes once the embedder answers.
   - **X1:** requeue extraction failures with transient codes once the model answers.
   - **I5:** re-embed versions made with an older embedding model.
   - **G5:** disable a profile whose key the provider rejects, and alert to replace the key.
   - **G1, G2 and G12:** route a task to a healthy profile.

   The routing rule: **only ever to a local profile**, never from local to external, because that would send
   data out of the company. That is the "never share data" rule enforced by the action itself.
4. **Never healed, alert only:** anything that deletes (retention), downloads (pulling models), touches secrets,
   changes the schema, or needs the host (clock, disk, database server).
5. **Process restarts (W1, W2)** belong to the platform (a container healthcheck and restart policy), not to an
   AI. Adding a healthcheck for the worker is a deployment fix.
