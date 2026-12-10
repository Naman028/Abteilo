#!/usr/bin/env bash
# Encrypted PostgreSQL backups for Abteilo, and a restore drill that proves each one.
#
#   backup.sh create          dump the database, encrypt it (AES-256), write a checksum and a manifest
#   backup.sh verify <file>   check the checksum, restore into a scratch database, compare it with the
#                             manifest, then drop the scratch database. The live database is never touched.
#   backup.sh daily           create a backup unless one is less than 20 hours old (and the owner console is on
#                             automatic), keep the newest ABTEILO_BACKUP_KEEP, verify the newest once a week
#   backup.sh pre-migration   always create one (scripts/dev.ps1 runs it before a waiting migration)
#   backup.sh watch           the backup runner: every 30 s a heartbeat, the owners' "Back up now" requests and
#                             the daily schedule, each recorded for the owner console (tick = one round)
#
# Connection: standard libpq variables (PGHOST, PGPORT, PGUSER, PGPASSWORD or ~/.pgpass) for a role that
# bypasses Row-Level Security (superuser or BYPASSRLS); otherwise pg_dump would see no tenant rows.
# verify also needs CREATEDB and the right to create the vector extension.
#
# Environment:
#   ABTEILO_BACKUP_PASSPHRASE_FILE  required; keep it outside the repository and away from the backups
#   ABTEILO_BACKUP_DB               database to back up (default: abteilo)
#   ABTEILO_BACKUP_DIR              where backups go (default: ./backups, git-ignored)
#   ABTEILO_BACKUP_KEEP             backups kept by `daily` (default: 14)
set -euo pipefail
umask 077

db="${ABTEILO_BACKUP_DB:-abteilo}"
dir="${ABTEILO_BACKUP_DIR:-backups}"
pass="${ABTEILO_BACKUP_PASSPHRASE_FILE:?set ABTEILO_BACKUP_PASSPHRASE_FILE}"
[ -r "$pass" ] || { echo "backup: passphrase file is not readable" >&2; exit 2; }
gpg_args=(--batch --quiet --no-symkey-cache --pinentry-mode loopback --passphrase-file "$pass")

require_bypass() {
  if [ "$(psql -X -At -d "$1" -c 'SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user')" != t ]; then
    echo "backup: the connecting role must be superuser or BYPASSRLS, or tenant rows are invisible" >&2
    exit 2
  fi
}

# Schema revision plus the exact row count of every table in the core and conv schemas.
manifest() {
  psql -X -At -v ON_ERROR_STOP=1 -d "$1" <<'SQL'
SELECT 'alembic ' || version_num FROM public.alembic_version
UNION ALL
SELECT format('%I.%I %s', table_schema, table_name,
       (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name),
                                            false, true, '')))[1]::text)
FROM information_schema.tables
WHERE table_schema IN ('core', 'conv') AND table_type = 'BASE TABLE'
ORDER BY 1;
SQL
}

create() {
  require_bypass "$db"
  mkdir -p "$dir"
  # name and out stay global: the ERR trap runs after this function's locals are gone.
  name="abteilo-$(date -u +%Y%m%dT%H%M%SZ)"
  out="$dir/$name.dump.gpg"
  trap 'rm -f "$out" "$dir/$name.manifest"' ERR
  manifest "$db" > "$dir/$name.manifest"
  pg_dump -Fc -d "$db" | gpg "${gpg_args[@]}" --symmetric --cipher-algo AES256 -o "$out"
  (cd "$dir" && sha256sum "$name.dump.gpg" "$name.manifest" > "$name.sha256")
  echo "backup written: $out ($(du -h "$out" | cut -f1))"
}

verify() {
  local file="${1:?usage: backup.sh verify <file.dump.gpg>}"
  local base="${file%.dump.gpg}"  # scratch stays global for the EXIT trap
  [ -f "$file" ] && [ -f "$base.manifest" ] && [ -f "$base.sha256" ] || { echo "backup: missing file, manifest or checksum" >&2; exit 2; }
  (cd "$(dirname "$file")" && sha256sum --quiet -c "$(basename "$base").sha256")
  require_bypass postgres
  scratch="${db}_restore_check_$(date -u +%Y%m%d%H%M%S)"
  createdb -T template0 "$scratch"
  trap 'dropdb --if-exists "$scratch"' EXIT
  gpg "${gpg_args[@]}" --decrypt "$file" | pg_restore --exit-on-error -d "$scratch"
  if diff <(cat "$base.manifest") <(manifest "$scratch"); then
    echo "restore verified: $(grep -c '' "$base.manifest") manifest lines match ($(head -1 "$base.manifest"))"
  else
    echo "backup: restored data differs from the manifest (lines above)" >&2
    exit 1
  fi
}

newest() { ls -t "$dir"/*.dump.gpg 2>/dev/null | head -1 || true; }  # empty, not an error, before the first backup

sql() { psql -X -qAt -v ON_ERROR_STOP=1 -d "$db" -c "$1"; }

# The owner console's tables exist from migration 0017; before that (a backup ahead of the migration) nothing is
# recorded, and the backup itself still runs.
controlled() { [ "$(sql "SELECT to_regclass('core.backup_runs') IS NOT NULL" 2>/dev/null)" = t ]; }

# A separate process for each step: bash ignores `set -e` inside `if` and `&&`, so a failed dump or restore
# check run as a function there would look like success.
self() { bash "${BASH_SOURCE[0]}" "$@"; }

backup_now() {  # $1: automatic | manual | pre_migration
  local started file
  started="$(date -u +%FT%TZ)"
  if self create; then
    file="$(newest)"
    controlled && sql "INSERT INTO core.backup_runs (started_at, trigger, status, file_name, size_bytes)
                       VALUES ('$started', '$1', 'ok', '$(basename "$file")', $(stat -c %s "$file"))"
    return 0
  fi
  controlled && sql "INSERT INTO core.backup_runs (started_at, trigger, status) VALUES ('$started', '$1', 'failed')"
  return 1
}

# Backups cover the whole installation: daily ones run while any company wants them (one company choosing
# manual never removes another's protection); no settings table yet means automatic.
automatic_wanted() {
  [ "$(sql "SELECT coalesce(bool_or(backup_mode = 'automatic'), true) FROM core.company_settings" 2>/dev/null || echo t)" != f ]
}

daily() {
  local latest keep="${ABTEILO_BACKUP_KEEP:-14}"
  latest="$(newest)"
  if [ -n "$latest" ] && [ -z "$(find "$latest" -mmin +1200)" ]; then
    echo "backup: newest is less than 20 hours old ($(basename "$latest")), none needed"
  elif automatic_wanted; then
    backup_now automatic
    latest="$(newest)"
  else
    echo "backup: daily backups are off (manual mode in the owner console)"
  fi
  # Oldest first beyond the newest $keep: each backup is its dump, manifest and checksum.
  ls -t "$dir"/*.dump.gpg 2>/dev/null | tail -n +"$((keep + 1))" | while read -r old; do
    rm -f "$old" "${old%.dump.gpg}.manifest" "${old%.dump.gpg}.sha256"
    echo "backup: removed old $(basename "$old")"
  done
  # A backup only counts once restored: prove the newest weekly (the marker's age says when it last passed).
  if [ -n "$latest" ] && { [ ! -f "$dir/.verified" ] || [ -n "$(find "$dir/.verified" -mtime +6)" ]; }; then
    if self verify "$latest"; then
      touch "$dir/.verified"
      controlled && sql "UPDATE core.backup_runs SET verified_at = now() WHERE file_name = '$(basename "$latest")'"
    fi
  fi
}

# One round of the runner: heartbeat, the owners' "Back up now" requests (one backup serves all waiting ones),
# then the daily schedule.
tick() {
  controlled || { daily; return; }
  sql "INSERT INTO core.backup_runner VALUES (true, now()) ON CONFLICT (singleton) DO UPDATE SET last_seen_at = now()"
  local claimed outcome
  # A request is claimed and finished within one round, and there is one runner, so a request still 'running'
  # here was left by a round that died (runner killed, machine restarted). Close it as failed: left open, the
  # one-open-request index would refuse every later "Back up now".
  sql "UPDATE core.backup_requests SET status = 'failed', finished_at = now() WHERE status = 'running'" >/dev/null
  claimed="$(sql "UPDATE core.backup_requests SET status = 'running' WHERE status = 'pending' RETURNING id")"
  if [ -n "$claimed" ]; then
    if backup_now manual; then outcome=done; else outcome=failed; fi
    sql "UPDATE core.backup_requests SET status = '$outcome', finished_at = now() WHERE status = 'running'"
  fi
  daily
}

case "${1:-}" in
  create) create ;;
  verify) verify "${2:-}" ;;
  daily) daily ;;
  pre-migration)
    # A brand-new installation has nothing to back up yet (no schema): that is not a failure.
    if [ "$(sql "SELECT to_regclass('public.alembic_version') IS NOT NULL")" != t ]; then
      echo "backup: new, empty database; nothing to back up yet"
    else
      backup_now pre_migration
    fi ;;
  tick) tick ;;
  watch) while true; do tick || echo "backup: round failed; trying again" >&2; sleep "${ABTEILO_BACKUP_POLL_SECONDS:-30}"; done ;;
  *) echo "usage: backup.sh create | verify <file.dump.gpg> | daily | pre-migration | tick | watch" >&2; exit 2 ;;
esac
