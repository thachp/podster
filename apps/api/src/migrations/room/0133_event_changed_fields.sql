-- The event_changed_fields step (apps/web/README.md "Still missing", "Tasks: editing"): which fields an update changed,
-- recorded beside its event, so a reader can tell a title-only edit from one that rewrote the brief.
-- - One row per event of an `updateTask` (`task.updated`, or the `task.offered` of a material change to an accepted task),
--   written in the command's transaction by `store::record_decision` from core's `EventDraft::changed_fields`.
-- - `fields` is the changed fields' names, comma-separated in core's fixed `TaskField` order (`title`, `instructions`,
--   `acceptance_criteria`, `due_at`, `deliverable`), and empty when the update changed nothing. Names only, never values,
--   so events stay ID-only. An event with no row is from before this step, or isn't an update: its fields are unknown.
-- - Read beside the event wherever it is shown (`getTask`'s history, `listActivity`) as `changed_fields`. Authorizes
--   nothing. Kept by the room's erasure, as `event` is.
-- A new table, so the step runs again safely. No row is written: earlier events stay unknown. Forward-only.
CREATE TABLE IF NOT EXISTS event_changed_fields (event_id TEXT PRIMARY KEY REFERENCES event (id),
  fields TEXT NOT NULL CHECK (length(fields) <= 128 AND fields NOT GLOB '*[^a-z_,]*')) WITHOUT ROWID;
