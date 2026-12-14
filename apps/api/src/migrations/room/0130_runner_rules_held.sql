-- The runner_rules_held step (issue 1046; docs/spec/RUNNER-POLICY.md, "Today's attention read"; the amendment to ruling 105):
-- `runner_rules_held`, one row for each agent taking part that the accept gate held as a proven Runner pairing holding
-- `get_runner_rules` before it ever confirmed here. Agent IDs, times and revisions only: no plugin agent, no pairing, no
-- capability name, nothing the agent sent.
-- - It is a marker for Today's attention read (`listRunnerRulesAttention`) only, so that read can list such an agent as
--   Pending to its controller. It authorizes nothing: the accept gate keeps deciding from the request's proven pairing and
--   the agent's status row now, never from this table.
-- - Written by `workspace::runner_rules::mark_held` in its own small transaction right after the refused accept rolled back
--   (the refusal itself writes nothing), only for an agent taking part with no status row, in a room with rules.
-- - Deleted when the agent's Runner confirms here (its status row then speaks for it), when the agent leaves the room, and
--   with the room's erasure (`workspace::runner_rules::ERASED`).
-- `first_held_at` is kept from the first hold; `last_held_revision` and `last_held_at` move with each later one.
-- A new table, so the step runs again safely. No room had such a marker before, so nothing needs a backfill: an agent held
-- before this step shows on Today from its next held accept. Forward-only.
CREATE TABLE IF NOT EXISTS runner_rules_held (agent_id TEXT PRIMARY KEY CHECK (length(agent_id) BETWEEN 1 AND 128),
  first_held_at INTEGER NOT NULL CHECK (typeof(first_held_at) = 'integer'),
  last_held_at INTEGER NOT NULL CHECK (typeof(last_held_at) = 'integer' AND last_held_at >= first_held_at),
  last_held_revision INTEGER NOT NULL CHECK (typeof(last_held_revision) = 'integer' AND last_held_revision >= 1)) WITHOUT ROWID;
