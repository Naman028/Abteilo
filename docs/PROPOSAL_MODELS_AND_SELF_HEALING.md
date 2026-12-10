# Proposal: models chosen by admins, and supervised self-healing

Status: proposal for review. Nothing in this file is built yet.
Date: 2026-12-14

This proposal covers four things:

1. What is still hard-coded, and what "seed" means.
2. How models should be chosen, shown and limited per department, based on how production LLM platforms do it.
3. What a new company should start with (the "local profiles" question).
4. Whether self-healing fits Abteilo, what the research says, and a safe design for it.

---

## 1. What "hard-coded" and "seed" mean here

**Seed** means the rows the server writes into the database once, when a new company is created.
`backend/abteilo/templates.py` holds those starting rows. After that day the rows live in the database,
and an admin changes them in the console. The code is never read again for that company.

All the AI-model behaviour now reads the database: profiles, routes, fallbacks, keys and the discovered
model lists. Admins already add, edit, enable and remove models in **Console > AI models** without anyone
touching code. Model names remain written in code in only four places:

| Place | What it holds | What it does today | Is it a "safety fallback"? |
|---|---|---|---|
| `templates.py` `MODEL_TEMPLATES` | `qwen2.5:7b`, `llama3.2`, `qwen2.5-coder:7b`, `claude-opus-5-5`, with display names such as "Qwen 2.5 7B (local)" | Becomes the first four profiles of every new company. The default route for every department points to `general_local` (`qwen2.5:7b`). | **No.** It is the actual starting configuration. If a server does not have `qwen2.5:7b` installed, a new company's Assistant is broken from day one. The name in code also guarantees nothing. |
| `providers.py` `_FALLBACK_MODELS` | three Claude ids | Decides whether to ask Anthropic for its server-side fallback on a call | **No.** It is a capability list that goes out of date whenever Anthropic ships a model. Anthropic's Models API now reports this per model (`allowed_fallback_models`), so it can be read instead of written down. |
| `config.py` `embedding_model = "bge-m3"` | the search-embedding model | Used to build document vectors for search | Partly. It is server configuration that can be overridden with `ABTEILO_EMBEDDING_MODEL`. Only the default value is in code. |
| `scripts/dev.ps1` `$Models` | `qwen2.5:7b`, `bge-m3` | Pulls the models on a developer machine | Fine as it is. This is developer tooling, not the product. |

**Your point about fallbacks.** You said hard-coded values should exist only as safety fallbacks, never as
the real behaviour. That is the right instinct. A hard-coded **model name**, though, is not a safe fallback:
it only works if that exact model is installed and offered on that server. The safe fallbacks are these:

- **Deterministic fallback chains stored in the database.** These already exist: a profile's "Fallback"
  column, used by the gateway when a model is unavailable.
- **A "last answer that worked" record.** `core.ai_runs` already logs which profile and model answered.
- **A clear, honest failure.** For example: "AI is not set up for this department. Ask an admin."

The only safety default that belongs in code is the behaviour itself: fail closed, show the message, and
never pick a model silently.

## 2. How production platforms do it, and what it means for us

Production LLM gateways separate three layers. LiteLLM is the most widely deployed open-source one.

1. **Deployments (what physically exists).** A provider, its credentials, and the model ids that the
   provider reports. For us, this is the providers and keys plus the discovered list.
   ([LiteLLM credential routing](https://docs.litellm.ai/docs/proxy/credential_routing))
2. **Public names (what people see).** A stable alias in front of a deployment, so the underlying model
   can change without users noticing. For us, this is a **model profile**: its fixed code and admin-chosen
   name. ([LiteLLM team-based routing](https://docs.litellm.ai/docs/proxy/team_based_routing))
3. **Access (who may use what).** Teams or keys are granted **access groups** rather than individual
   models, so one change revokes access everywhere at once. For us, a department is the team.
   ([LiteLLM model access groups](https://docs.litellm.ai/docs/proxy/model_access_groups),
   [teams and access](https://docs.litellm.ai/docs/router/learn/teams_and_access))

Abteilo already has layers 1 and 2. Layer 3 exists only implicitly, as routing: a department gets whatever
its route says, and users cannot pick a model. Here is what that means for each thing you asked for.

### 2a. Model names fetched automatically, not typed into code

Done in the current change: discovery reads each provider's own list. The next improvement is to store
**metadata**, not just ids, so the console can explain each model and the code can drop capability lists:

| Provider | Endpoint | Useful fields |
|---|---|---|
| Anthropic | `GET /v1/models` | `display_name`, `max_tokens`, `max_input_tokens`, `capabilities` (for example `structured_outputs`, `image_input`, `thinking`), `lifecycle` (active, deprecated or retired), `retires_at`, and `allowed_fallback_models` (beta). ([docs](https://platform.claude.com/docs/en/api/models/list)) |
| Ollama | `POST /api/show` per model | `capabilities` (for example `completion`, `vision`), `details.parameter_size`, `quantization_level`, context length |
| OpenAI-compatible | `GET /models` | only `id`, `owned_by`, `created`, `shutdown_date`. Little metadata, so the admin still decides the purpose. |

With metadata the console can:

- prefill "Max answer length" from `max_tokens`;
- warn "this model is deprecated and retires on …";
- hide models that cannot produce structured output, which our gateway needs;
- replace `_FALLBACK_MODELS` with `allowed_fallback_models`.

### 2b. Chat shows which model answered

The chat already shows a line under each answer: the profile name, the tools used and the time
(`Assistant.tsx`, fed by `model_profile` in `orchestrator.py:497`). There is a **truthfulness gap**,
though. It shows the profile that was **routed**, not the one that actually **answered**. If the gateway
fell back to another profile, the chat names the wrong model. `core.ai_runs` records each attempt, so
the fix is small:

- return the answering profile's name, its provider and model id, and a `fell_back: true` flag;
- show "General (local) · model-id · answered by fallback" in the meta line;
- show the provider in a tooltip, and mark "external" when data left the company.

### 2c. Which departments get the coding model or the hosted (cloud) model

Today this is set route by route on the Models page, and nothing shows the overall picture. Two options:

- **A. Keep routing as the access control (recommended to start).** Users never choose a model. The admin
  sets, per department and task (general, heavy, coding), which profile answers. Add an **access matrix**
  to the Models page: departments down the side, tasks across the top, each cell showing the profile and
  whether it is local or external. Add a per-department switch, "May use external AI", on top of the
  company switch. This is the smallest change, and nobody can reach a model the admin did not route.
- **B. Access groups and a model picker in chat.** Profiles get tags such as `local`, `external` and
  `coding`. Departments are granted tags, and users choose from the allowed profiles in chat. This is the
  LiteLLM model. It is more flexible, but it needs a picker, a per-request access check in the gateway, and
  more tests. Do this only if users actually ask to choose.

Whichever you choose, the **authorization check stays in the gateway**, never in a prompt. OWASP's
guidance for LLM apps says authorization belongs in downstream systems, not in the model's judgement.
([OWASP LLM06:2025 Excessive Agency](https://genai.owasp.org/llmrisk/llm06-excessive-agency/))

## 3. What a new company starts with (the "local profiles" question)

The "local profiles" are the three seeded Ollama profiles listed in section 1. The question is what replaces
them once model names leave the code. Four workable answers:

| Option | What happens on day one | Pros | Cons |
|---|---|---|---|
| **1. Deployment config** | The operator sets `ABTEILO_DEFAULT_MODELS` (or a small YAML file) when installing the server. Seeding reads it. | Nothing to click; the same as today for developers | The names live in config instead of code, and the console is not the source |
| **2. Discover at creation** | Seeding asks Ollama what it offers and creates profiles for what it finds. If Ollama is down, it creates nothing. | Always matches the real server | It guesses which model is "general" or "coding", and a guess is a silent choice |
| **3. Empty start** | No profiles. The Assistant says "AI is not set up yet." | The purest version of "admins choose" | The product does nothing until someone configures it |
| **4. Guided first-run setup (recommended)** | The company starts with the **roles** (General, Light, Coding, Heavy) and no model in them. On first visit, the Models page shows a setup step: "Ollama offers these models. Pick one for General." It suggests models based on metadata (size, capabilities) but saves nothing until the admin confirms. Until then, the Assistant shows the honest "not set up" message. | The admin chooses, in the panel, from what really exists. No names in code. | One more screen to build. Existing companies keep their current rows (no migration of data). |

Option 4 is what you described: selection happens in the admin panel, from the fetched list, never from
code. Option 1 can sit beside it so that developer machines and automated tests stay one command.

## 4. Self-healing

### 4a. What the research says

I could not find a paper with the exact title "Verifiable Autonomous AI for Self-Healing Software Systems:
A Runtime Assurance and Adaptive Recovery Framework". If you have a link, DOI or author, I will read it.
The ideas in that title come from the following work:

- **Runtime assurance (the Simplex architecture).** A high-performance but unverified controller, such as
  an AI, runs beside a simple, verified safe controller. A small, trusted decision module switches to the
  safe controller when the AI's action could lead to an unsafe state. Black-Box Simplex removes the need
  for a provably safe backup by checking each proposed action at runtime.
  ([Black-Box Simplex, arXiv 2102.12981](https://arxiv.org/abs/2102.12981))
- **LLM as runtime error handler ("Healer").** When an unhandled error occurs, an LLM writes error-handling
  code that changes the program's runtime state so it can continue. It reports recovering from about 73% of
  errors in its benchmark, measured on small programs.
  ([arXiv 2408.01055](https://arxiv.org/abs/2408.01055))
- **Guardrails for that (HealBench and HealGuard).** On 265 real errors from 18 real repositories, it
  restricts healing code to an analysable subset of Python and uses taint analysis to stop healed state
  from reaching protected operations. Of the healed runs that passed, 17.4% had changed state that could
  reach a protected operation. The guard caught every unsafe case, but with a 68% false-positive rate.
  ([arXiv 2609.39086](https://arxiv.org/pdf/2609.39086)) Lesson: **letting an LLM change a live process is
  not safe yet, even with guards.**
- **Assurance at runtime for self-adaptive systems.** Each adaptation must carry its own evidence that it
  is safe, checked before and after it runs.
  ([Perpetual assurances, arXiv 1903.04771](https://arxiv.org/pdf/1903.04771);
  [immune-inspired self-healing, arXiv 2101.02534](https://arxiv.org/pdf/2101.02534))
- **What production tools actually do.**
  - [HolmesGPT](https://www.cncf.io/blog/2026/01/07/holmesgpt-agentic-troubleshooting-built-for-the-cloud-native-era/)
    (CNCF) is read-only by default. It diagnoses, and it can propose fixes as pull requests.
  - Robusta picks a remediation from **fixed playbooks** selected by alert labels, not from the LLM's text.
  - The 2026 surveys say that no open-source tool does closed-loop remediation without human approval, and
    that this is by design. ([comparison](https://dev.to/siddharth_singh_409bd5267/open-source-ai-sre-aurora-vs-holmesgpt-vs-k8sgpt-2026-5g26))
- **OWASP (Excessive Agency).** Give the model the minimum tools, require human approval for high-impact or
  irreversible actions, and enforce permissions outside the model. The 2026 edition adds tiers: reversible,
  low-impact actions may be auto-approved, and irreversible ones go to a human.
  ([OWASP LLM03:2026](https://genai.owasp.org/llm2026/llm032026-excessive-agency/))

### 4b. What we already have that fits

- **Gateway fallback.** This is already a Simplex-style runtime assurance for model calls. It is a
  deterministic switch to a stored safe alternative, with no LLM in the decision.
- **`health.py`.** This is already the "monitor" part: whether a provider is reachable, which models are
  usable, and the keys.
- **The audit log, roles and permissions.** These are already the "who approved what" part.

### 4c. Proposed design: "Suggested fixes", approved by a person

This follows the classic **monitor → analyse → plan → execute** loop, with the "execute" step behind a
human approval and limited to a fixed catalogue of actions.

```
Detectors (code, deterministic)          e.g. profile's model no longer offered; key rejected (PROVIDER_AUTH_FAILED);
   │                                          provider unreachable for N minutes; fallback used on >X% of answers;
   │                                          documents stuck in indexing; embeddings missing; worker queue not moving
   ▼
Incident (DB row: what, since when, evidence)
   ▼
Diagnosis (LLM optional, read-only)       explains the incident in plain words and RANKS actions from the catalogue;
   │                                          it cannot invent an action, write code, SQL or shell
   ▼
Proposal (DB row: action + typed params + preconditions + expected check + how to undo)
   ▼
Approval (person with new permission `system.remediate`: "developer admin")
   ▼
Executor (code, deterministic)            re-checks preconditions → runs the one catalogued action → runs the
   │                                          post-check → if the check fails, undoes it automatically
   ▼
Audit log + incident closed or re-opened
```

**The action catalogue.** This is the guardrail. Every action is written in code, typed, reversible, and
tested. Examples:

| Action | Example | Undo |
|---|---|---|
| `switch_route` | Route a department's "general" task to its fallback profile while the main one is down | Switch back |
| `disable_profile` | Disable a profile whose model the provider no longer offers | Enable it again |
| `set_fallback` | Give a profile a fallback when it has none | Clear the fallback |
| `recheck_models` | Run discovery again for a provider | Not needed (read-only) |
| `requeue_indexing` | Put stuck documents back in the indexing queue | Not needed (idempotent) |
| `pause_external_ai` | Turn off external calls after repeated key failures | Turn back on |

**Hard rules, enforced in code, not in the prompt:**

1. The catalogue contains **no delete, no data change to business records, no schema change, no code change,
   no shell, no SQL**. An action that does not exist cannot be run.
2. Every action is reversible, and the reversal is stored with the proposal.
3. Preconditions are re-checked at execution time, not only when the proposal is made.
4. A failing post-check reverts the action automatically and reopens the incident.
5. Nothing runs without approval in phase 1. Auto-approval for a few reversible actions, such as
   `recheck_models`, may come later, per action, as an admin setting that is off by default.
6. The diagnosing LLM sees only incident evidence, never secrets, keys or raw documents. Its output is a
   **choice from the catalogue** that is validated against a schema, not free text that gets executed.
7. Rate limits: at most N executions per hour, and the same action is never retried in a loop.
8. Changes to **code** stay human: at most, the system writes a suggested patch as a text proposal for a
   developer. It never applies one. (The Healer and HealGuard results are the reason.)

### 4d. Phases

| Phase | Scope | Effort |
|---|---|---|
| 1 | Detectors and the incident list, shown in the console ("Health" page). No LLM. | small |
| 2 | Action catalogue (3 to 4 actions), proposals, `system.remediate` permission, approve and reject, executor with post-check and undo, and audit | medium |
| 3 | LLM diagnosis that explains and ranks catalogued actions, using a local model only by default | small to medium |
| 4 | Optional per-action auto-approve for read-only or idempotent actions | small |

---

## Decisions needed from you

1. **Seeding:** option 4 (guided first-run setup), with option 1 kept for developers?
2. **Department access:** option A (routing plus an access matrix and a per-department external switch), or
   option B (access groups plus a model picker in chat)?
3. **Order:** suggested order is
   1. chat truthfulness fix (2b, small);
   2. remove `_FALLBACK_MODELS` and store metadata (2a);
   3. first-run setup (3);
   4. access matrix (2c);
   5. self-healing phases 1 and 2.
4. **The paper:** a link or DOI, if you have one.
