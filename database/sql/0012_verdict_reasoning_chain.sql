ALTER TABLE public.verdicts
    ADD COLUMN IF NOT EXISTS reasoning_chain jsonb DEFAULT '[]'::jsonb NOT NULL;
