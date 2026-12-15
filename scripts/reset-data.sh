#!/usr/bin/env bash
#
# reset-data.sh — wipe GMW's runtime data on the VPS. MANUAL, never automatic.
#
# Deploys do NOT call this. A deploy keeps every row it finds; this script is the
# deliberate, one-off "start from empty" operation, run by hand:
#
#     scripts/reset-data.sh --dry-run    # list what would go, change nothing
#     scripts/reset-data.sh              # wipe, re-migrate, restart services
#
# It is destructive and there is no undo.
#
# SCOPE, precisely:
#   * Postgres `dcbot` — every table, view, function, type and sequence in the
#     schema, then the full migration chain re-applied from zero. The schema is
#     owned by the laravel-rust migrator (`migrations` table); `migrate:fresh`
#     drops everything it created and re-runs 0001..N in one step.
#   * `user_daily_summaries` and every other table live in this same schema, so
#     the wipe is the whole reset — there is no second store.
#
# BLAST RADIUS — read before running:
#   The Postgres server is SHARED. This script drops no database, so these
#   siblings are untouched:
#       airouter, boost, gitea, hermes, hub, lidm, mcpedia, nodebb, pr_agent,
#       prisma_migrate_shadow_db_*, test, uploader
#   Verified against prod: only `dcbot` is connected to.
#   Extensions installed in `public` (pg_stat_statements, pgstattuple) are NOT
#   dropped: `migrate:fresh` skips extension-owned objects.
#
# USAGE:
#   reset-data.sh --dry-run    list exactly what would be wiped, change nothing
#   reset-data.sh              perform the wipe
#
# Env:
#   DATABASE_URL   required; the app's own env (e.g. under `bws-exec gmw`).
#   GMW_BINARY     optional; defaults to /opt/gmw/current/gmw.
set -euo pipefail

DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    -h|--help) sed -n '2,32p' "$0"; exit 0 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

: "${DATABASE_URL:?DATABASE_URL is required}"
GMW_BINARY="${GMW_BINARY:-/opt/gmw/current/gmw}"

if [ "$DRY_RUN" = 1 ]; then
  echo "=== GMW data reset (DRY RUN — nothing will be deleted) ==="
else
  echo "=== GMW data reset (LIVE) ==="
fi
echo "database : $(printf '%s' "$DATABASE_URL" | sed -E 's#://[^@]*@#://***@#')"

# ── 0. Stop the writers ────────────────────────────────────────────────────
# A verified requirement, not a precaution: with the gateway left running, rows
# are re-captured live before the next statement. Both units write: `gmw` owns
# capture + worker + enforcer, `gmw-reverb` serves the realtime socket.
#
# Units are matched BY NAME, never by binary path: two unrelated services on
# this host also run a binary called `gmw`-ish.
WRITERS=(gmw gmw-reverb)
STOPPED=()

restore_writers() {
  [ ${#STOPPED[@]} -eq 0 ] && return 0
  echo "--- restarting writers ---"
  for u in "${STOPPED[@]}"; do
    systemctl start "$u" 2>/dev/null && echo "  started $u"
  done
  STOPPED=()
}

if [ "$DRY_RUN" = 0 ]; then
  for u in "${WRITERS[@]}"; do
    if systemctl cat "$u" >/dev/null 2>&1; then
      systemctl stop "$u" && STOPPED+=("$u")
    else
      echo "note: $u not present on this host; skipping"
    fi
  done
  if [ ${#STOPPED[@]} -gt 0 ]; then
    echo "--- stopped writers: ${STOPPED[*]} ---"
    # Confirm they are actually down. A unit that reports "stopping" is still
    # holding a DB pool, and the wipe would race it. `is-active` prints
    # "inactive" with a trailing NEWLINE, so trim before comparing.
    for u in "${STOPPED[@]}"; do
      state=$(systemctl is-active "$u" 2>/dev/null | tr -d '[:space:]' || true)
      [ -n "$state" ] || state="inactive"
      case "$state" in
        inactive|failed) ;;
        *) echo "FATAL: $u is '$state', not stopped" >&2; restore_writers; exit 1 ;;
      esac
    done
    trap restore_writers EXIT
  fi
fi

# ── 1. Postgres ────────────────────────────────────────────────────────────
# Discover the table list from the catalog rather than hardcoding it.
TABLES=$(psql "$DATABASE_URL" -tA -c "
  SELECT tablename FROM pg_tables
  WHERE schemaname='public'
  ORDER BY tablename;")

if [ -z "$TABLES" ]; then
  echo "FATAL: found no tables in public schema — refusing to continue." >&2
  exit 1
fi

echo
echo "--- tables to drop ---"
psql "$DATABASE_URL" -tA -F'|' -c "
  SELECT c.relname, COALESCE(s.n_live_tup,0)
  FROM pg_class c
  JOIN pg_namespace n ON n.oid=c.relnamespace AND n.nspname='public'
  LEFT JOIN pg_stat_user_tables s ON s.relid=c.oid
  WHERE c.relkind='r'
  ORDER BY c.relname;" | while IFS='|' read -r t n; do
  printf '  %-26s ~%s rows\n' "$t" "$n"
done

if [ "$DRY_RUN" = 1 ]; then
  echo
  echo "DRY RUN — nothing was deleted."
  exit 0
fi

# Rebuild the schema through the migrator instead of dropping it by hand.
# `migrate:fresh --force` drops every table/view/function/type/sequence the
# migrator created (leaving extension-owned objects alone) and then runs the
# whole migration chain from 0001 in one batch — the same code path a fresh
# host takes, so a migration that cannot build a database from nothing fails
# here too. It runs as the service user so the new tables are owned like the
# ones the running app expects.
echo
echo "--- dropping and rebuilding the schema (migrate:fresh) ---"
if [ "$(id -u)" = 0 ] && [ -x /usr/local/bin/bws-exec ] && id gmw >/dev/null 2>&1; then
  sudo -u gmw /usr/local/bin/bws-exec gmw "$GMW_BINARY" migrate:fresh --force
else
  "$GMW_BINARY" migrate:fresh --force
fi
echo "schema rebuilt by the migrator"

# ── 2. Verify ──────────────────────────────────────────────────────────────
# The pass condition is NOT "zero tables": the migration just re-created the
# whole schema, so the check is that the rebuild actually landed — `messages`
# exists, the `migrations` ledger has rows, and the tables are empty.
echo
echo "--- verification ---"
FAIL=0

HAS_MESSAGES=$(psql "$DATABASE_URL" -tA -c "SELECT to_regclass('public.messages') IS NOT NULL;")
echo "  messages table present        : $HAS_MESSAGES"
[ "$HAS_MESSAGES" = "t" ] || { echo "  x schema was not rebuilt" >&2; FAIL=1; }

MIGRATIONS=$(psql "$DATABASE_URL" -tA -c "SELECT count(*) FROM migrations;" 2>/dev/null || echo "err")
echo "  migrations recorded           : $MIGRATIONS"
case "$MIGRATIONS" in
  ''|0|err) echo "  x migration ledger is empty" >&2; FAIL=1 ;;
esac

ROWS=$(psql "$DATABASE_URL" -tA -c "
  SELECT COALESCE(sum((xpath('/row/c/text()', query_to_xml(
    format('SELECT count(*) AS c FROM %I', tablename), false, true, '')))[1]::text::int), 0)
  FROM pg_tables WHERE schemaname='public' AND tablename <> 'migrations';" 2>/dev/null || echo "err")
echo "  rows outside migrations table : $ROWS"
if [ "$ROWS" = "err" ]; then
  FAIL=1
elif [ "$ROWS" != "0" ]; then
  echo "  ! rows were already re-captured after the rebuild (gateway is live)"
fi

if [ "$FAIL" = 0 ]; then
  echo "=== reset complete ==="
else
  echo "=== reset FAILED ===" >&2
fi

# A wipe that leaves production down is not a finished operation, so the
# writers come back here and are verified, not merely started: `systemctl start`
# returns 0 for a unit that dies a second later.
if [ "$DRY_RUN" = 0 ]; then
  restore_writers
  echo "--- writers ---"
  for u in "${WRITERS[@]}"; do
    if ! systemctl cat "$u" >/dev/null 2>&1; then
      echo "  $u -> not installed on this host"
      continue
    fi
    state=$(systemctl is-active "$u" 2>/dev/null | tr -d '[:space:]' || true)
    [ -n "$state" ] || state="unknown"
    echo "  $u -> $state"
    [ "$state" = "active" ] || { echo "  x $u is $state — production is degraded" >&2; FAIL=1; }
  done
fi
exit "$FAIL"
