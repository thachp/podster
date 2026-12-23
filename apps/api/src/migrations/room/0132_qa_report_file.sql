-- The qa_report_file step (testing slice T5; docs/spec/TESTING.md sections 4 and 9.5; issue 976): which of the room's
-- uploads are a test report's evidence. A report is filed whole and never edited, so its files are uploaded first, with
-- `createUpload`'s `report_task_id`, and named by `submitTestReport`'s `asset_ids`.
-- - One row an upload, written in `createUpload`'s transaction as its reservation is made, so the file is a report's from
--   the start: never an input asset, never linked to a task, seen only by its uploader until a report holds it, then by
--   whoever may read that report (`podster_policy::testing::evidence_file_view`). As `idea_attachment` does for an idea.
-- - `task_id` is the task the upload is for a report on; `report_id` is null until the report that names it is filed, in
--   the submit's transaction, and is never changed after: a file is evidence for one report only.
-- - The row stays while the room lives, an erased report's and a removed file's included, so the file is always known as
--   evidence. An upload dropped before it finished leaves no `stored_object` row, and its row goes in the dropping
--   transaction (`workspace::testing::forget_dropped_files`).
-- - Written only by `workspace::testing` and `workspace::objects`. IDs only: a file's name stays in `stored_object`, and
--   never reaches an event or a log. The room's erasure empties it (`workspace::testing::ERASED`), before `qa_report`.
-- A new table, so the step runs again safely. No row is written. Forward-only.
CREATE TABLE IF NOT EXISTS qa_report_file (asset_id TEXT PRIMARY KEY CHECK (length(asset_id) BETWEEN 1 AND 128),
  task_id TEXT NOT NULL REFERENCES task (id),
  report_id TEXT REFERENCES qa_report (id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS qa_report_file_by_task ON qa_report_file (task_id);
CREATE INDEX IF NOT EXISTS qa_report_file_by_report ON qa_report_file (report_id) WHERE report_id IS NOT NULL;
