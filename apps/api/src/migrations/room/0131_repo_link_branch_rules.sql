-- The repo_link_branch_rules step (F-6 of the M7 security review; docs/spec/AGENT-TOKEN-RULESETS.md; ruling 130): when a
-- room's repository link was found carrying all three of F-6's rulesets (`podster-branches`, `podster-tasks`,
-- `podster-tags`) exactly as setup makes them, and how many backfill passes in a row failed to add one before that.
-- - `branch_rules_at` is the spec's `repo_link.branch_rules_at`, kept in a table of its own beside the link (as
--   `upstream_check` is) so the step runs again safely: SQLite has no `ADD COLUMN IF NOT EXISTS`. A link with no row, or
--   with `branch_rules_at` null, is still being backfilled: the read-back adds only the three, only what is still
--   missing, and readiness doesn't need them. Once all three read back exactly it is set, at setup for a new link, and
--   after that a missing or changed one is judged as any other ruleset is.
-- - `failed_passes` counts the backfill passes in a row in which an add failed; from the third, operators are told by the
--   finding `branch_rules_backfill_failing`. It is reset by a pass whose adds all succeeded.
-- - Written only by `workspace::branch_rules`. Authorizes nothing: readiness is still judged on what GitHub reads back.
-- - IDs, times and a count only. The room's erasure empties it (`workspace::branch_rules::ERASED`), before `repo_link`.
-- A new table, so the step runs again safely. No row is written: every link made before it starts backfilling.
-- Forward-only.
CREATE TABLE IF NOT EXISTS repo_link_branch_rules (link_id TEXT PRIMARY KEY REFERENCES repo_link (id),
  branch_rules_at INTEGER CHECK (branch_rules_at IS NULL OR typeof(branch_rules_at) = 'integer'),
  failed_passes INTEGER NOT NULL DEFAULT 0 CHECK (typeof(failed_passes) = 'integer' AND failed_passes >= 0)) WITHOUT ROWID;
