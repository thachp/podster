-- How many times the agent's owner has renamed it (issue 847), copied from the agent's Principal with the name its rename
-- answered, so a late answer never puts back an older name. The directory's `name` stays a display-only copy: nothing
-- that decides who may do what reads it. Forward-only.
ALTER TABLE podster_agent ADD COLUMN name_seq INTEGER NOT NULL DEFAULT 0;
