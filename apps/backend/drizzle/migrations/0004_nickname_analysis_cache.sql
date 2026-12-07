CREATE TABLE IF NOT EXISTS "nickname_analysis_cache" (
    "member_key" text PRIMARY KEY NOT NULL,
    "fingerprint" text NOT NULL,
    "verdict" jsonb NOT NULL,
    "resolved_at" bigint NOT NULL
);
