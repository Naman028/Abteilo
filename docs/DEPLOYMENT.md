# Deploying Abteilo

One Linux server with Docker runs everything: PostgreSQL, the API, the background worker, the backup runner, the
HTTPS proxy and (optionally) the local model. The same files run on your laptop, a staging server and production.

```
internet ──HTTPS──> proxy (Caddy, ports 80/443, certificates renewed by itself)
                      └─> api ──> db (PostgreSQL + pgvector, private network)
                worker ──┘   backup runner ──> encrypted backups volume (copy off the server!)
                Ollama or vLLM (private network, no open port)
```

## 1. Choose a server

| Option | Cost | Fits | Notes |
|---|---|---|---|
| A small cloud VM (2 vCPU, 4–8 GB RAM, 40 GB disk) | a few euros a month | the app, the database and a small CPU model, or a hosted model | simplest; EU providers keep data in the EU |
| A provider's "always free" VM tier | free | the same, slower | free tiers change and may need a card for sign-up; check the current terms |
| A GPU server (24 GB+ video memory) | much more | many people asking the local model at once (vLLM) | only when the measured load needs it |

The app itself is light; the local language model is what needs memory. Without a GPU, use a small local model or a
hosted model (owner opt-in) for answers. Prefer managed PostgreSQL later, when its automated point-in-time backups
are worth the cost.

## 2. First deployment

On the server (Ubuntu or Debian), as a user allowed to run Docker:

```bash
# Docker Engine and the compose plugin: https://docs.docker.com/engine/install/
git clone https://github.com/<you>/Abteilo.git && cd Abteilo
git checkout v1.0.0                       # a released version, never an untested branch
cp .env.production.example .env.production && nano .env.production    # fill in every value
mkdir -p deploy/secrets && openssl rand -base64 32 > deploy/secrets/backup_passphrase
chmod 600 .env.production deploy/secrets/backup_passphrase
```

**Store the backup passphrase in your password manager now.** Without it no backup can be restored, and it must not
live only on the same server as the backups.

Point the domain's DNS **A record** at the server's address and open ports 80 and 443 in the firewall. Then:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file .env.production up -d --build
docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file .env.production ps
```

On the first start: the backup step finds an empty database, migrations create the schema, the proxy obtains the
certificate, and `https://<your domain>/readyz` answers `{"status":"ready"}`.

With the local model on the same server, add `--profile local-ollama` and pull the models once:
`docker compose ... exec ollama ollama pull qwen2.5:7b` and `... ollama pull bge-m3`.

Create the company and its owner (not the demo):

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file .env.production exec \
  -e ABTEILO_OWNER_INITIAL_PASSWORD='<at least 12 characters>' api \
  python -m abteilo.company --name "Nordwerk AG" --slug nordwerk --owner-email anna@nordwerk.example --owner-name "Anna Bauer"
```

The owner signs in, changes the password, turns on two-step sign-in (Company settings: require it for everyone),
checks **Company overview > System health**, and invites members.

## 3. Updates

```bash
git fetch --tags && git checkout v1.1.0
docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file .env.production up -d --build
```

Every start takes an encrypted backup **before** migrations run (`backup-pre`); `migrate` waits for it, then the new
API and worker start. Check System health afterwards.

## 4. Rollback

- **Code only** (no schema change in between): check out the previous tag and run the same `up -d --build`.
- **After a schema change**: migrations add before they remove, so the previous version usually still runs. If not,
  restore the backup taken just before the update (it is the newest `abteilo-*.dump.gpg` with trigger "Before an
  update" in the console) as described in `docs/PRIVACY_AND_GDPR.md` > Backups: stop api and worker, restore, start
  the previous version.

## 5. Backups off the server

Backups are encrypted and kept in the `backups` volume. A backup on the same disk does not survive losing the
server: copy the volume's files to another place every day (another provider's object storage, or a second
machine), for example with a cron job running `rclone copy` from
`/var/lib/docker/volumes/abteilo_backups/_data`. They are AES-256 encrypted, so the destination never sees content.
Restore-test a copy from the other place now and then: a backup counts only once restored.

## 6. Monitoring

- An uptime checker (any service) on `https://<your domain>/readyz`, alerting when it fails.
- Set `ABTEILO_METRICS_TOKEN` and let a monitoring service scrape `https://<your domain>/metrics` with
  `Authorization: Bearer <token>`. Alert when `abteilo_seconds_since{what="worker_heartbeat"}` exceeds 300,
  `backup_runner_heartbeat` exceeds 300, or `last_good_backup` exceeds 93600 (26 hours).
- The owner console's System health says the same in plain words.

## 7. Staging

Run the same files with another domain, project name and ports on a second (smaller) server, or on the same server:

```bash
docker compose -p abteilo-staging -f docker-compose.yml -f docker-compose.prod.yml --env-file .env.staging up -d --build
```

with `ABTEILO_DOMAIN=staging.example.com`, `ABTEILO_HTTP_PUBLIC_PORT` / `ABTEILO_HTTPS_PORT` if the main site already
uses 80/443 (then put a single proxy in front), and its own passwords. Try every release on staging first.

## How this was checked

The production stack was run on a laptop under its own project name with `ABTEILO_DOMAIN=localhost`: backup before
migrations (skipped on the empty database, written on the second start), migrations, HTTPS with HSTS and the app's
security headers, HTTP redirected to HTTPS, API docs off, `/metrics` hidden without its token and reporting the worker,
backup runner and last backup, owner sign-in over HTTPS with a secure cookie, "Back up now" completed, and all System
health checks ok. CI repeats the image build, migration and smoke test, and checks the backup image and the production
compose files on every push.
