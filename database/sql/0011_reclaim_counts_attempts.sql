-- `claim_messages` increments `attempts` when it hands a message to a worker, but
-- `reclaim_expired_claims` put an expired lease back to 'pending' without
-- touching `attempts`. A message whose analysis kills the worker every time (OOM,
-- panic, hard timeout) therefore never reached `AI_ANALYSIS_MAX_ATTEMPTS`: each
-- reclaim reset it to a fresh pending row and it was retried for ever, holding a
-- worker slot and never surfacing as `dead`.
--
-- Count the abandoned attempt like any other, so the retry limit applies to
-- crashes as well as to model errors. `attempts` is bumped only when the row is
-- still below the limit; at the limit the message goes to 'dead' instead, which is
-- what the worker would have decided had it survived to write the verdict.
CREATE OR REPLACE FUNCTION public.reclaim_expired_claims(p_limit integer DEFAULT 200, p_max_attempts integer DEFAULT 5) RETURNS integer
    LANGUAGE plpgsql
    AS $$
DECLARE n integer;
BEGIN
  WITH expired AS (
    SELECT id, attempts FROM messages
     WHERE ai_status = 'claimed'
       AND lease_until IS NOT NULL
       AND lease_until < (extract(epoch from now())*1000)::bigint
     ORDER BY lease_until
     FOR UPDATE SKIP LOCKED
     LIMIT p_limit
  )
  UPDATE messages m
     SET ai_status   = CASE WHEN m.attempts + 1 >= p_max_attempts THEN 'dead' ELSE 'pending' END,
         attempts     = m.attempts + 1,
         lease_until  = NULL,
         worker_id    = NULL,
         last_error   = COALESCE(m.last_error, 'lease expired: worker died mid-flight')
    FROM expired e
   WHERE m.id = e.id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
