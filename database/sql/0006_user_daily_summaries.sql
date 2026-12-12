-- One LLM-written sentence per member per day.
--
-- Replaces the Hindsight bank (`memory_sync_state` and the external document
-- store), which cost a second service, an embedding endpoint, a reranker and a
-- backfill script to answer the same product question.
--
-- `(user_id, guild_id, day)` is the key, so a re-run CORRECTS a day instead of
-- adding a second row for it. `day` is `YYYY-MM-DD` in the DATABASE timezone —
-- the same bucketing `core/utils/localTime.ts` uses — because an epoch would
-- make the row's day depend on whoever reads it.
--
-- The counts sit next to the sentence on purpose: the model explains the
-- numbers, and a reader can check the prose against them.

CREATE TABLE IF NOT EXISTS "user_daily_summaries" (
    "user_id" text NOT NULL,
    "guild_id" text NOT NULL,
    "day" text NOT NULL,
    "username" text NOT NULL,
    "summary" text NOT NULL,
    "message_count" integer NOT NULL,
    "deleted_count" integer DEFAULT 0 NOT NULL,
    "clean_count" integer DEFAULT 0 NOT NULL,
    "error_count" integer DEFAULT 0 NOT NULL,
    "channel_count" integer DEFAULT 0 NOT NULL,
    "top_categories" text[] DEFAULT '{}'::text[] NOT NULL,
    "top_flags" text[] DEFAULT '{}'::text[] NOT NULL,
    "model" text,
    "created_at" bigint NOT NULL,
    "updated_at" bigint NOT NULL,
    CONSTRAINT "user_daily_summaries_pkey" PRIMARY KEY ("user_id","guild_id","day")
);

CREATE INDEX IF NOT EXISTS "idx_user_daily_summaries_guild_day"
    ON "user_daily_summaries" USING btree ("guild_id","day");

CREATE INDEX IF NOT EXISTS "idx_user_daily_summaries_user_day"
    ON "user_daily_summaries" USING btree ("user_id","day");

-- The Hindsight cursor table has no reader left. Dropped rather than left in
-- place: a table nothing writes is indistinguishable from one whose writer is
-- broken, and the next person to look would have to prove it dead.
DROP TABLE IF EXISTS "memory_sync_state";
