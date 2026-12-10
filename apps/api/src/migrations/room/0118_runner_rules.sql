-- The runner_rules step (issue 1046; docs/spec/RUNNER-POLICY.md decisions 2, 6 and 11; the architect's ruling 89): a room's Runner
-- rules, which only ever narrow what a machine's own policy allows, and what each agent's Runner reported of applying them.
-- - `runner_rules`, at most one row: the room's rules as `podster_core::runner_rules::RunnerRules` stores them, with their
--   revision (1 and up; a room with no row reads as revision 0, with no rules), the rules' schema and when they changed.
--   `tools` and `network` are comma-joined in core's canonical order (NULL narrows nothing; '' allows none), and
--   `RunnerRules::from_stored` refuses a row core couldn't have written. Rules are never deleted, only set back to
--   narrowing nothing. No person ID: the actor sits in the `runner_rules.changed` event, as for every settings event.
-- - `runner_rules_status`, one row for each agent that has confirmed here, either way (`StatusRow`): the highest revision
--   it applied, with what its Runner reported of the effective policy (ruling 89 (1): flags, the run limit and a count of
--   sites, never a name), and the revision it last couldn't apply, with why. A row exists only once a confirmation
--   wrote one, which is what holds an agent at accept (ruling 89 (2)). Agent IDs, revisions, codes and numbers only.
-- No room had rules or a confirmation before this step, so nothing needs a backfill. New tables, so the step runs again
-- safely; forward-only. The room's erasure empties both (`workspace::runner_rules::ERASED`).
CREATE TABLE IF NOT EXISTS runner_rules (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision >= 1),
  schema INTEGER NOT NULL CHECK (typeof(schema) = 'integer' AND schema >= 1),
  require_attended INTEGER NOT NULL CHECK (require_attended IN (0, 1)),
  tools TEXT CHECK (tools IS NULL OR (length(tools) <= 30 AND tools NOT GLOB '*[^a-z,]*')),
  network TEXT CHECK (network IS NULL OR (length(network) <= 12699 AND network NOT GLOB '*[^a-z0-9.,-]*')),
  outputs_review INTEGER NOT NULL CHECK (outputs_review IN (0, 1)),
  max_run_minutes INTEGER CHECK (max_run_minutes IS NULL OR (typeof(max_run_minutes) = 'integer' AND max_run_minutes BETWEEN 1 AND 1440)),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'));
CREATE TABLE IF NOT EXISTS runner_rules_status (agent_id TEXT PRIMARY KEY CHECK (length(agent_id) BETWEEN 1 AND 128),
  applied_revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(applied_revision) = 'integer' AND applied_revision >= 0),
  failed_revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(failed_revision) = 'integer' AND failed_revision >= 0),
  failed_code TEXT CHECK (failed_code IS NULL OR failed_code IN ('runner_update_needed', 'rules_invalid')),
  effective_attended INTEGER CHECK (effective_attended IS NULL OR effective_attended IN (0, 1)),
  effective_shell INTEGER CHECK (effective_shell IS NULL OR effective_shell IN (0, 1)),
  effective_outputs_held INTEGER CHECK (effective_outputs_held IS NULL OR effective_outputs_held IN (0, 1)),
  effective_run_limit_minutes INTEGER CHECK (effective_run_limit_minutes IS NULL
    OR (typeof(effective_run_limit_minutes) = 'integer' AND effective_run_limit_minutes BETWEEN 1 AND 1440)),
  effective_allowed_sites INTEGER CHECK (effective_allowed_sites IS NULL
    OR (typeof(effective_allowed_sites) = 'integer' AND effective_allowed_sites BETWEEN 0 AND 50)),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
  CHECK (applied_revision > 0 OR failed_revision > 0),
  CHECK ((failed_revision = 0) = (failed_code IS NULL)),
  CHECK ((effective_attended IS NULL) = (effective_shell IS NULL)
    AND (effective_attended IS NULL) = (effective_outputs_held IS NULL)
    AND (effective_attended IS NULL) = (effective_run_limit_minutes IS NULL)
    AND (effective_attended IS NULL) = (effective_allowed_sites IS NULL)),
  CHECK (effective_attended IS NULL OR applied_revision > 0)) WITHOUT ROWID;
