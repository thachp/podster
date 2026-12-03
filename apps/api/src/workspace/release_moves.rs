//! The room's own record of each confirmed move of its Release branch (issue 835; `docs/spec/RELEASE-BRANCHES.md`,
//! sections 3.1 and 4.1, recommendations accepted by the owner 2026-12-03), from which the release candidate is read.
//!
//! **Today both branches are the repository's default branch,** so every task merge Podster's job confirms there is one
//! `preview` move and one `release` move, written in the same transaction that records the merge as succeeded
//! (`merges::finish_succeeded`). Room step 84 filled the record once from the merges confirmed before it. Promotions to a
//! separate Release branch are a later step of the design and write nothing yet.
//!
//! **The candidate is the newest `release` move,** by the record's own order, which is the order the room confirmed
//! them in. Under ADR 0009's rulesets only Podster's merge App moves the default branch, so a release of any other commit
//! is of an older build than the branch has (`podster_core::release_candidate`). A rollback and a preview aren't held to
//! it. GitHub's own head isn't read here yet: that is the design's next step, for a write around the rulesets.
//!
//! Rows carry a commit, a task's ID and a time, never a branch name. The room's erasure empties the table.
use super::*;

/// The Release branch's head as the room recorded it: the newest confirmed `release` move. `None` when there is none.
pub(super) fn release_head(sql: &SqlStorage) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT sha FROM release_branch_move WHERE branch_role = 'release' ORDER BY seq DESC LIMIT 1",
        vec![],
    )?
    .first()
    .and_then(|row| text(&row["sha"])))
}

/// Records a task merge Podster confirmed on the default branch, in the caller's transaction: one `preview` move and
/// one `release` move, since both branches are the default one.
pub(super) fn record_merge(sql: &SqlStorage, task_id: &str, sha: &str, now: i64) -> R<()> {
    for role in ["preview", "release"] {
        exec(
            sql,
            "INSERT INTO release_branch_move (branch_role, sha, kind, task_id, recorded_at) VALUES (?, ?, 'merge', ?, ?)",
            vec![role.into(), sha.into(), task_id.into(), now.into()],
        )?;
    }
    Ok(())
}
