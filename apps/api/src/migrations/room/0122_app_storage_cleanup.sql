-- Step 122 (issue 892; the architect's ruling 93 of 2026-12-10; docs/spec/MANAGED-SERVICES.md section 6, "A full
-- database: the owner's cleanup window"): a time-limited window in which a full environment's storage-cap key is taken
-- away, so the app's own code can delete data.
-- - `app_storage_cleanup`, one row for each label a window was opened on: the environment it was (`production` or
--   `preview`), when the last window started and ends (fixed at its start, `podster_core::app_storage::CLEANUP_WINDOW_MS`
--   later), who started it (a person's ID, or `podster` for an operator's, decision 158), when the last window a person
--   started on this label began (NULL while only operators' were), whose latest across the environment's labels the daily
--   rule counts (an amendment to ruling 99: a new preview slot's label doesn't reset it), and when the room read the
--   environment's sizes again once the window ended (NULL until it did). Kept until the daily rule no longer needs it,
--   then deleted by the size job (`podster_core::app_storage::cleanup_forgotten`). It holds a person's ID, so the room's
--   erasure empties it (`service_size::ERASED`).
-- No window was opened before this step, so nothing needs a backfill. A new table, so the step runs again safely;
-- forward-only.
CREATE TABLE IF NOT EXISTS app_storage_cleanup (label TEXT PRIMARY KEY CHECK (length(label) BETWEEN 1 AND 26 AND label NOT GLOB '*[^a-z0-9]*'),
  environment TEXT NOT NULL CHECK (environment IN ('production', 'preview')),
  started_at INTEGER NOT NULL CHECK (typeof(started_at) = 'integer'),
  ends_at INTEGER NOT NULL CHECK (typeof(ends_at) = 'integer' AND ends_at > started_at),
  started_by TEXT NOT NULL CHECK (length(started_by) BETWEEN 1 AND 128),
  person_started_at INTEGER CHECK (person_started_at IS NULL OR typeof(person_started_at) = 'integer'),
  reread_at INTEGER CHECK (reread_at IS NULL OR typeof(reread_at) = 'integer')) WITHOUT ROWID;
