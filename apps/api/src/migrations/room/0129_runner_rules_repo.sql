-- The runner_rules_repo step (issue 1046; docs/spec/RUNNER-POLICY.md decision 7, as the architect ruled it on 2026-12-14,
-- ruling 103): `runner_rules_status` gains `confirmed_repo_id`, the repository an agent's Runner last confirmed at the
-- terminal for this room, as it reported with an Applied confirmation. GitHub's numeric repository ID only, never a name
-- or a link: written only by `workspace::runner_rules` from `podster_core::runner_rules::decide_confirm`, NULL for not
-- reported and for no repository alike, and read back only to the agent's controller, beside `effective`.
--
-- SQLite can't add a column so that the step runs twice, so the table is rebuilt as step 128 rebuilt `idea_reward`: every
-- column, row and check kept, plus the new column and its checks. Nothing references `runner_rules_status`, and it has no
-- index of its own. Run again (only a test that rewinds a room past it), it keeps every row and every other column, and a
-- confirmed repository reads as not reported until the agent's Runner reports one again, which shows no flag.
-- No backfill: every existing row reads as not reported. Forward-only. The room's erasure still empties the table
-- (`workspace::runner_rules::ERASED`), and an agent's departure still deletes its row.
CREATE TABLE runner_rules_status_copy AS SELECT agent_id, applied_revision, failed_revision, failed_code, effective_attended,
  effective_shell, effective_outputs_held, effective_run_limit_minutes, effective_allowed_sites, updated_at FROM runner_rules_status;
DROP TABLE runner_rules_status;
CREATE TABLE runner_rules_status (agent_id TEXT PRIMARY KEY CHECK (length(agent_id) BETWEEN 1 AND 128),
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
  confirmed_repo_id INTEGER CHECK (confirmed_repo_id IS NULL
    OR (typeof(confirmed_repo_id) = 'integer' AND confirmed_repo_id BETWEEN 1 AND 9007199254740991)),
  CHECK (applied_revision > 0 OR failed_revision > 0),
  CHECK ((failed_revision = 0) = (failed_code IS NULL)),
  CHECK ((effective_attended IS NULL) = (effective_shell IS NULL)
    AND (effective_attended IS NULL) = (effective_outputs_held IS NULL)
    AND (effective_attended IS NULL) = (effective_run_limit_minutes IS NULL)
    AND (effective_attended IS NULL) = (effective_allowed_sites IS NULL)),
  CHECK (effective_attended IS NULL OR applied_revision > 0),
  CHECK (confirmed_repo_id IS NULL OR applied_revision > 0)) WITHOUT ROWID;
INSERT INTO runner_rules_status (agent_id, applied_revision, failed_revision, failed_code, effective_attended, effective_shell,
  effective_outputs_held, effective_run_limit_minutes, effective_allowed_sites, updated_at)
  SELECT agent_id, applied_revision, failed_revision, failed_code, effective_attended, effective_shell, effective_outputs_held,
    effective_run_limit_minutes, effective_allowed_sites, updated_at FROM runner_rules_status_copy;
DROP TABLE runner_rules_status_copy;
