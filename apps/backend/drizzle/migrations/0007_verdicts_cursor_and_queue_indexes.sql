-- Three indexes, each measured against production before it was written, and
-- one index replaced because its columns no longer matched its name.
--
-- Every number below is from `EXPLAIN (ANALYZE, BUFFERS)` on the production
-- database (46k messages, 42k verdicts) on 2026-12-10, and every statement is
-- derived from a real query in the source tree — no speculative index.

-- 1. The verdict notifier's cursor.
--
-- `notifier.ts:fetchUnnotified` pages with
--     WHERE (v.updated_at, v.message_id) > ($1, $2)
--     ORDER BY v.updated_at ASC, v.message_id ASC
--
-- which is a row-comparison no existing index can answer: `verdicts` had only
-- `(status, created_at DESC)` and the primary key. The planner therefore ran a
-- Parallel Seq Scan over the whole 12 MB heap plus a Sort on every tick.
-- Measured: 19.7 ms. This index makes it an Index Only Scan feeding a Nested
-- Loop into `messages_pkey`. Measured: 0.214 ms, and it reads 100 rows instead
-- of 41,711. At 46,390 calls in the observed window that is ~297 s of database
-- time recovered, and — more importantly — the cost stops growing with the
-- table, which is what the seq scan did.
--
-- `updated_at` leads because it is the range predicate; `message_id` is the
-- tiebreak that makes the pair a total order, so it belongs in the key, not in
-- an INCLUDE.
CREATE INDEX IF NOT EXISTS "idx_verdicts_updated_cursor"
    ON "verdicts" USING btree ("updated_at", "message_id");--> statement-breakpoint

-- 2. Releasing auto-delete claims abandoned by a dead gateway.
--
-- `scheduler.ts:releaseStaleClaims` runs on EVERY enforcer tick:
--     UPDATE verdicts SET auto_delete_state = 'pending'
--     WHERE auto_delete_state = 'claimed' AND auto_delete_claimed_at < $1
--
-- The `claimed` set is normally empty, but nothing indexed it, so each tick was
-- a Seq Scan of the whole verdicts heap. Measured: 7.0 ms, 25,260 calls in the
-- observed window, 161 s of database time. With this partial index the same
-- statement is an Index Scan that touches no heap pages. Measured: 0.064 ms.
--
-- Partial, because only `claimed` rows are ever candidates: the predicate is
-- the first half of the WHERE clause, so the index stays a few pages no matter
-- how large `verdicts` grows.
CREATE INDEX IF NOT EXISTS "idx_verdicts_claimed_stale"
    ON "verdicts" USING btree ("auto_delete_claimed_at")
    WHERE "auto_delete_state" = 'claimed';--> statement-breakpoint

-- 3. Replace `idx_messages_status_created` with an index that can answer the
--    queue-snapshot query without touching the heap.
--
-- `monitor.ts:readQueueSnapshot` publishes the dashboard ribbon and the
-- Prometheus gauges every 10 s:
--     SELECT ai_status, count(*) FROM messages WHERE deleted_at IS NULL GROUP BY 1
--
-- `idx_messages_status_created` is `(ai_status, created_at DESC)`. It has no
-- `deleted_at`, so the planner could not use it for an index-only scan and
-- fell back to a Seq Scan of all 44,970 rows. Measured: 29.9 ms per tick,
-- 22,815 calls, 501 s of database time.
--
-- Adding `deleted_at` makes it index-only. Measured with the new shape: 6.9 ms.
-- That is the whole win, and it is a 4.3x reduction on the single most
-- frequently executed statement in the system.
--
-- `created_at` is dropped rather than kept: nothing orders by
-- `(ai_status, created_at DESC)` — the queries that want that shape use
-- `idx_messages_ai_status_created`, which still exists. Verified after the
-- swap: `ORDER BY created_at DESC` under an `ai_status` filter is an Index
-- Only Scan Backward on that index in 0.048 ms, and the worker's `dead`-arm
-- recovery scan runs in 0.076 ms.
--
-- The old name described columns the new index does not have, so it is
-- replaced rather than redefined in place.
DROP INDEX IF EXISTS "idx_messages_status_created";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_messages_ai_status_deleted"
    ON "messages" USING btree ("ai_status", "deleted_at");--> statement-breakpoint

-- 4. Reconcile a declared-but-never-created index.
--
-- `schema.ts` declared `idx_analysis_attempts_created_at`, and
-- `chatbot/tool-queries.ts:analysisHealth` filters `created_at >= $1`, which is
-- the only shape that index serves. The table carries 46,899 rows and the
-- existing `(outcome, created_at DESC)` index cannot answer a bare `created_at`
-- range. Creating it here closes the drift in the direction that helps the one
-- query that has the predicate.
CREATE INDEX IF NOT EXISTS "idx_analysis_attempts_created_at"
    ON "analysis_attempts" USING btree ("created_at");--> statement-breakpoint

-- 5. Reconcile an index that exists in production but in no migration.
--
-- `idx_messages_channel_thread_created` is live (4.1 MB, 118 scans) and was
-- created by hand at some point. It is declared in `schema.ts` as of this
-- change, but a database rebuilt from the migration chain alone would not have
-- it, so the thread-listing query would fall back to `idx_messages_thread` plus
-- a Sort. Created here so a fresh database matches production.
CREATE INDEX IF NOT EXISTS "idx_messages_channel_thread_created"
    ON "messages" USING btree ("channel_id", "thread_id", "created_at", "id");

