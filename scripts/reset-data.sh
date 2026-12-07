#!/usr/bin/env bash
#
# reset-data.sh — wipe GMW's runtime data on the VPS. MANUAL, never automatic.
#
# Deploys do NOT call this. A deploy keeps every row it finds; this script is the
# deliberate, one-off "start from empty" operation, run by hand:
#
#     scripts/reset-data.sh --dry-run    # list what would go, change nothing
#     scripts/reset-data.sh              # drop the schema and restart the backend
#
# It is destructive and there is no undo.
#
# SCOPE, precisely:
#   * Postgres `dcbot`   — the ENTIRE `public` schema, dropped and rebuilt.
#                          The migration history is a single baseline, so an
#                          empty database is the only supported starting point:
#                          the backend applies the whole schema on next boot.
#   * Hindsight bank `gmw` — DELETED and recreated with the zero-LLM config.
#                          The bank is a copy of what Postgres held; wiping one
#                          and not the other leaves precedent for messages that
#                          no longer exist, pointing at message ids the
#                          dashboard cannot resolve.
#
# BLAST RADIUS — read before running:
#   The Postgres server is SHARED. This script drops no database, so these
#   siblings are untouched:
#       airouter, boost, gitea, hermes, hindsight_db, hub, lidm, mcpedia,
#       prisma_migrate_shadow_db_*, test, uploader
#   Verified against prod: only `dcbot` is connected to.
#
# USAGE:
#   reset-data.sh --dry-run    list exactly what would be wiped, change nothing
#   reset-data.sh              perform the wipe
#
# Env (supplied by the gateway's env file on the VPS):
#   DATABASE_URL
set -euo pipefail

DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

: "${DATABASE_URL:?DATABASE_URL is required}"

if [ "$DRY_RUN" = 1 ]; then
  echo "=== GMW data reset (DRY RUN — nothing will be deleted) ==="
else
  echo "=== GMW data reset (LIVE) ==="
fi
echo "database : $(printf '%s' "$DATABASE_URL" | sed -E 's#://[^@]*@#://***@#')"

# ── 0. Stop the writers ────────────────────────────────────────────────────
# A verified requirement, not a precaution: with the gateway left running, a
# truncate is undone before the next statement. Measured on prod — wiping
# 916 messages / 895 verdicts and re-reading seconds later showed 8 messages
# and 4 verdicts already back, because the gateway re-captures live traffic
# immediately. The old build also holds its own DB pool and would keep
# inserting into tables this script is emptying.
#
# Units are matched BY NAME, never by binary path: two unrelated services on
# this host also run `bun run dist/index.js`.
#
# The units are restarted by this script before it exits — on success AND on
# failure. They used to be left down for the deploy step to bring back, which
# was correct only while a deploy called this script; run by hand it would have
# ended with production dark and nobody watching.
WRITERS=(gmw-backend)
STOPPED=()

restore_writers() {
  [ ${#STOPPED[@]} -eq 0 ] && return 0
  echo "--- restarting writers ---"
  for u in "${STOPPED[@]}"; do
    systemctl start "$u" 2>/dev/null && echo "  started $u"
  done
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
    # holding a DB pool, and the wipe would race it.
    #
    # `is-active` prints "inactive" with a trailing NEWLINE for a stopped unit,
    # so the value is trimmed before comparing — the untrimmed string never
    # matches and every unit falsely reads as "not stopped".
    #
    # `failed` IS accepted: observed on prod for gmw-backend, which lands in
    # `failed` rather than `inactive` when stopped (stop-timeout kills it after
    # its shutdown hook overruns). A failed unit has already torn down its
    # process, so it holds no DB pool and cannot race the wipe. The service is
    # started again by the deploy step regardless.
    for u in "${STOPPED[@]}"; do
      state=$(systemctl is-active "$u" 2>/dev/null | tr -d '[:space:]' || true)
      [ -n "$state" ] || state="inactive"
      case "$state" in
        inactive|failed) ;;
        *) echo "FATAL: $u is '$state', not stopped" >&2; restore_writers; exit 1 ;;
      esac
    done
    # Safety net: any unexpected exit between here and the final
    # verification still brings the writers back.
    trap restore_writers EXIT
  fi
fi

# ── 1. Postgres ────────────────────────────────────────────────────────────
# Discover the table list from the catalog rather than hardcoding it. A
# checked-in list is how this drifted before: scripts/truncate-all.sql named
# `user_reputations` and `mascot_chat_messages` (long gone, so it errored on a
# fresh deploy) while omitting the tables that actually hold rows, `verdicts`
# and `analysis_attempts` among them. That script was deleted once it was clear
# nothing invoked it — this catalog query is the real implementation.
#
# Everything in `public` goes, __drizzle_migrations included — it is part of the
# schema, not data, and keeping it would make Drizzle skip the rebuild.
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
# n_live_tup is an estimate; good enough to show the operator what they are
# about to lose, and it costs nothing.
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

# DROP the schema, not TRUNCATE the rows.
#
# The migration history was squashed to a single baseline, which is a BREAKING
# change: applying it to a database that already has the old tables fails with
# "relation already exists". There is no incremental path from the old chain to
# the baseline, by design — so a reset has to rebuild the schema rather than
# empty it and hope.
#
# DROP ... CASCADE removes the tables AND the __drizzle_migrations ledger in one
# step, so the next boot sees an empty database and applies the baseline whole.
# This is also why the ledger-exclusion and ledger-preservation assertions below
# no longer exist: there is no ledger left to protect. The writers are stopped
# above, so nothing can be mid-transaction against these tables.
echo
echo "--- dropping and rebuilding the Postgres schema ---"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -c "DROP SCHEMA public CASCADE;"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -c "CREATE SCHEMA public;"
echo "Postgres schema dropped (the backend rebuilds it from the baseline on next boot)"

# ── 1b. The Hindsight bank ─────────────────────────────────────────────────
# The bank holds a COPY of what this schema held, and dropping Postgres does
# not touch it. Left alone it becomes a ghost: precedent for messages that no
# longer exist, and — worse — a bank whose documents still carry `message_id`s
# the dashboard will try to resolve against an empty database.
#
# Deleting the whole bank (rather than its documents) is deliberate: it is
# `gmw`'s own bank, created by this project, holding nothing else. The backend
# recreates the bank config on first write... which it does NOT — `PUT /banks`
# is an operator step, so the config is re-applied here too, with the exact
# zero-LLM shape the integration requires. A bank recreated with defaults would
# re-enable observations, which silently reintroduces a chat-model call per
# verdict.
HINDSIGHT_URL="${HINDSIGHT_URL:-http://127.0.0.1:8890}"
HINDSIGHT_BANK="${HINDSIGHT_BANK:-gmw}"
echo
echo "--- wiping the Hindsight bank ($HINDSIGHT_BANK) ---"
if [ "$DRY_RUN" = 0 ]; then
  # A bank that is not there is the desired end state, so a 404 is a pass.
  code=$(curl -s -o /dev/null -w '%{http_code}' -X DELETE \
    "$HINDSIGHT_URL/v1/default/banks/$HINDSIGHT_BANK" || echo "000")
  case "$code" in
    200|202|204|404) echo "  bank cleared (HTTP $code)" ;;
    *)
      # Not fatal: the wipe of Postgres already happened, and failing here
      # would leave the writers down. Report it loudly instead, because a
      # stale bank is a correctness problem that outlives the deploy.
      echo "  ! could not clear the bank (HTTP $code) — stale precedents will be recalled against the new data" >&2
      ;;
  esac
  created=$(curl -s -o /dev/null -w '%{http_code}' -X PUT \
    "$HINDSIGHT_URL/v1/default/banks/$HINDSIGHT_BANK" \
    -H 'Content-Type: application/json' \
    -d '{"retain_extraction_mode":"chunks","enable_observations":false,"enable_auto_consolidation":false,"enable_graph_retrieval":false,"enable_temporal_retrieval":false,"enable_reranking":true,"enable_text_search":true,"retain_chunk_size":2600}' || echo "000")
  echo "  bank recreated with the zero-LLM config (HTTP $created)"
fi

# ── 2. Verify ──────────────────────────────────────────────────────────────
# Counts must actually be zero, not merely "the command exited 0". A wipe that
# silently failed is worse than one that was never attempted: the ledger is
# intact and the next deploy would re-migrate against stale data.
echo
echo "--- verification ---"
FAIL=0
# Exact counts, NEVER pg_stat_user_tables.n_live_tup. That column is a
# running estimate maintained by the collector and is only refreshed on
# ANALYZE/VACUUM: after a wipe it kept reporting 93 rows across the database
# while exact count(*) showed 1 (a message the restarted gateway had already
# re-captured). Asserting emptiness on an estimate fails a correct wipe, which
# in CI means a red deploy for a reset that actually worked.
#
# The schema is DROPPED rather than emptied, so the pass condition is strict and
# simple: zero tables remain in `public`. There is no "rows re-captured by the
# restarted gateway are expected" leniency any more — that clause belonged to the
# TRUNCATE era, when leaving the tables in place meant a re-captured row was
# harmless. With the schema gone, any survivor means the DROP did not work.
echo "  postgres rows remaining:"
# NB: pg_tables.tablename (not pg_class.relname) — the catalog view used here
# names the column `tablename`. Getting this wrong aborts the verification under
# `set -e` and reports a correct wipe as a failed one.
# Counts every remaining table. After a schema DROP there should be NONE, so an
# empty result is the PASS condition and any survivor is a real failure.
NONEMPTY=$(psql "$DATABASE_URL" -tA -F'|' -c "
  SELECT tablename, (xpath('/row/c/text()', query_to_xml(
    format('SELECT count(*) AS c FROM %I', tablename), false, true, '')))[1]::text::int
  FROM pg_tables
  WHERE schemaname='public'
  ORDER BY tablename;" | awk -F'|' '$2+0 > 0')

SURVIVING_TABLES=$(psql "$DATABASE_URL" -tA -c "
  SELECT count(*) FROM pg_tables WHERE schemaname='public';" 2>/dev/null || echo "err")

if [ "$SURVIVING_TABLES" = "0" ]; then
  echo "    (public schema is empty — rebuilt from the baseline on next boot)"
else
  echo "    x $SURVIVING_TABLES table(s) survived the DROP SCHEMA"
  [ -n "$NONEMPTY" ] && echo "$NONEMPTY" | while IFS='|' read -r t c; do printf '      %-26s %s\n' "$t" "$c"; done
  FAIL=1
fi

# The ledger must be GONE, not preserved: the whole schema was dropped so the
# next boot applies the baseline from scratch. If it survived, Drizzle would see
# the baseline as already applied and boot against an empty database.
NOW_LEDGER=$(psql "$DATABASE_URL" -tA -c "
  SELECT count(*) FROM information_schema.tables
   WHERE table_schema='public' AND table_name='__drizzle_migrations';" 2>/dev/null || echo "err")
echo "  migration ledger cleared      : $NOW_LEDGER rows of schema remain"
[ "$NOW_LEDGER" = "0" ] || { echo "  x SCHEMA NOT FULLY DROPPED" >&2; FAIL=1; }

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
    state=$(systemctl is-active "$u" 2>/dev/null | tr -d '[:space:]' || true)
    [ -n "$state" ] || state="unknown"
    echo "  $u -> $state"
    [ "$state" = "active" ] || { echo "  x $u is $state — production is degraded" >&2; FAIL=1; }
  done
fi
exit "$FAIL"