-- When an agent's owner archived it (issue 783), copied from the agent's Principal the way `revoked_at` is, so the
-- "Your agents" list can group archived agents for every member without one read per agent. Display only: it's a read
-- model, and nothing that decides who may do what reads it. Archive and restore set it from the API's answer, and a
-- reconnect clears it, as the Principal does in the reconnect's own transaction.
ALTER TABLE podster_agent ADD COLUMN archived_at INTEGER;
