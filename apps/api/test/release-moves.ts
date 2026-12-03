// The room's record of its Release branch's moves (issue 835, room step 84), for a test that writes a merge's row by hand
// instead of running the merge job, which records the moves itself. Records every succeeded merge not yet recorded, in
// the order step 84's backfill uses, so the newest merge written is the release candidate.
export function recordMerges(sql: { exec: (query: string, ...bindings: unknown[]) => unknown }): void {
  sql.exec(`INSERT INTO release_branch_move (branch_role, sha, kind, task_id, recorded_at)
    SELECT r.role, c.merge_sha, 'merge', c.task_id, c.merge_finished_at
      FROM task_change c JOIN (SELECT 'preview' AS role UNION ALL SELECT 'release') r
     WHERE c.merge_state = 'succeeded' AND c.merge_sha IS NOT NULL AND c.merge_finished_at IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM release_branch_move m WHERE m.kind = 'merge' AND m.task_id = c.task_id AND m.sha = c.merge_sha)
     ORDER BY c.merge_finished_at, c.task_id, r.role`);
}
