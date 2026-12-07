-- Where the Hindsight writer has got to.
--
-- The bank cannot answer "what have you already been sent", and
-- `update_mode: "append"` is not a delta, so the cursor lives on our side:
-- one row per kind holding the max source timestamp already delivered.
-- A failed import leaves the watermark untouched, so the batch retries.

CREATE TABLE IF NOT EXISTS "memory_sync_state" (
    "kind" text PRIMARY KEY NOT NULL,
    "watermark" bigint NOT NULL,
    "updated_at" bigint NOT NULL
);
