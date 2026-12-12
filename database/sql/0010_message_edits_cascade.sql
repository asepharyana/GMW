-- `message_edits` was the one child table without a foreign key, so
-- `DELETE FROM messages` (retention) left its rows behind forever, each still
-- holding the message's previous content. `analysis_attempts`, `attachments`
-- and `verdicts` all cascade; this brings the last table in line.
DELETE FROM message_edits e
 WHERE NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = e.message_id);--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'message_edits_message_id_fkey') THEN
    ALTER TABLE message_edits
      ADD CONSTRAINT message_edits_message_id_fkey
      FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE;
  END IF;
END
$$;
