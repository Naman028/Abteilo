# Model configuration

How Abteilo chooses an AI model, where provider keys come from, and how to move to a newer model.

## Principle: no model name is built in

Model names change over time, so the product does not name any. The models a provider offers are read
from the provider itself, and an admin can type any model name the provider accepts. Everything else
(routing, department settings, fallbacks, the Assistant, usage history) points at a **model profile code**.
Moving to a newer model is one profile edit; nothing that uses the profile changes.

## Providers

| Provider | Kind | Configured by | Models listed from |
| --- | --- | --- | --- |
| Ollama | local | `ABTEILO_OLLAMA_URL` | `GET {url}/api/tags` |
| vLLM | local | `ABTEILO_VLLM_URL` | `GET {url}/models` |
| Claude (Anthropic) | external | key in the console, or `ABTEILO_ANTHROPIC_API_KEY` | `GET https://api.anthropic.com/v1/models` (all pages) |
| GPT and compatible | external | key + base URL in the console, or `ABTEILO_OPENAI_COMPATIBLE_URL` + `ABTEILO_OPENAI_COMPATIBLE_API_KEY` | `GET {base URL}/models` |

External providers are used, listed and tested only while **Company settings > Allow external AI
providers** is on. With it off, nothing is sent to them, even with a key.

The owner console (**AI models > Providers and API keys**) shows each provider's status, the models it
offered when last checked and when that was, and a **Check models** button. Checking uses short
timeouts, follows no redirects, reads at most 2 MB and keeps at most 500 model ids. A failure is reported
as a stable code (for example `PROVIDER_AUTH_FAILED`, `PROVIDER_TIMEOUT`, `EXTERNAL_AI_DISABLED`); a
provider's own response text is never shown.

The background worker also re-reads every list once a day (and once when it starts). It asks the local
servers once for the whole installation, and each external provider per company, only while that company
has external AI on and a key. A failed check keeps the last known list. Profiles whose model has left
the list are marked, but they still work.

## API keys entered in the console

- **Write-only.** A key is sent once, checked for format, encrypted, and never returned. The console
  shows only its last 4 characters, who saved it and when. It can be replaced or removed, not read.
- **Encrypted at rest** with AES-256-GCM (from the pinned `cryptography` package) using
  `ABTEILO_SECRETS_KEY`. The encryption is bound to the company, the provider and the base URL, so a
  key copied to another company, or a base URL changed in the database, cannot be decrypted.
- **Saving needs `ABTEILO_SECRETS_KEY`.** Without it (or with a malformed one) the console refuses to
  save keys (`SECRETS_KEY_NOT_CONFIGURED` / `SECRETS_KEY_INVALID`). Generate one:

  ```text
  python -c "import base64,os;print(base64.urlsafe_b64encode(os.urandom(32)).decode())"
  ```

  Keep it in your secret store, not in Git. If it is lost or changed, saved keys become unreadable
  (`PROVIDER_KEY_UNREADABLE`, and the profile's fallback answers); enter the keys again.
- **Base URL** (OpenAI-compatible only): `https://` only, `http://` only for `localhost`, `127.0.0.1`
  or `[::1]`, no user name or password, no query. A saved key is only ever sent to the base URL it was
  saved with.
- **Audit.** Saving, replacing and removing a key are written to the audit log
  (`model.provider_key_set`, `model.provider_key_replaced`, `model.provider_key_removed`) with the
  provider, the last 4 characters and the base URL; never the key.

### Which key wins

For each company, a key saved in the console **wins over** the environment variable. The saved key is
the later, deliberate and audited choice of the company's own admin; the environment variable is the
installation's default. Removing the saved key makes the environment's key apply again. Every external
call (answers, tests and model checks) gets its key from one resolver, `abteilo/ai/credentials.py`.

## Model profiles

A profile has:

- a **name** the admin chooses (unique among the company's profiles; name it after what it is for);
- a **code** made from the name when the profile is added (for example `long_documents`). It never
  changes: the API refuses a request that tries, and the database refuses it too;
- a **provider** (fixed once added; add another profile for another provider);
- a **model**, picked from the provider's list or typed freely: letters, digits and `. : / @ - _`,
  up to 120 characters;
- a **purpose** and a **longest answer** (64 to 32000 tokens).

A profile whose model is missing from the provider's latest list is marked "model not offered" but not
blocked: use **Test** to see whether the provider still accepts it (`MODEL_NOT_FOUND` when it does not),
or **Edit** to pick another model.

Profiles an admin added can be **removed**. Departments routed to a removed profile use the company
default again, and profiles that fell back to it get no fallback. The company default cannot be removed
until another profile is routed there. A removed profile is kept, disabled and hidden, so its code is
never reused and usage history stays truthful. Profiles that came with Abteilo can be disabled, not
removed.

## Moving to a newer model

1. **AI models > Providers and API keys > Check models** for the provider.
2. **Edit** the profile and pick the new model. **Test** it.
3. Done: every department, fallback and Assistant route that uses the profile now uses the new model.

## API

All under `/api/admin`, requiring `model.manage`:

| Method and path | Purpose |
| --- | --- |
| `GET /model-providers` | Status of each provider, saved key's last 4 characters, last known models |
| `GET /model-providers/{provider}/models` | Ask the provider now; cache and return the list with the time checked |
| `PUT /model-providers/{provider}/key` | Save or replace a key (`anthropic`, `openai_compatible` with `base_url`) |
| `DELETE /model-providers/{provider}/key` | Remove the saved key |
| `GET/POST /models`, `PATCH/DELETE /models/{code}` | List, add, edit, remove profiles |
| `PUT /models/{code}/fallback`, `POST /models/{code}/test` | Fallback, test prompt |
