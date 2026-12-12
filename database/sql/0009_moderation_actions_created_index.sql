-- The moderation-actions panel pages by `ORDER BY created_at DESC, id DESC`
-- with no status filter, which no existing index answers: `moderation_actions`
-- only had `(guild_id, status, created_at)`, `(message_id)`, `(user_id)` and
-- `(status)`. Without this the query is a Seq Scan plus Sort on every
-- /api/v1/moderation/actions request and every Moderation page render.
CREATE INDEX IF NOT EXISTS "idx_moderation_actions_created"
    ON "moderation_actions" USING btree ("created_at" DESC, "id" DESC);
