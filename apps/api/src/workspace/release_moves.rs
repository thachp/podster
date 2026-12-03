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
use podster_core::release_candidate::{merge_move, ConfirmedMerge, MergeMove};

/// The Release branch's head as the room recorded it: the newest `release` move's commit. `None` when there is none,
/// or when the newest is `ambiguous`, which names none.
pub(super) fn release_head(sql: &SqlStorage) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT kind, sha FROM release_branch_move WHERE branch_role = 'release' ORDER BY seq DESC LIMIT 1",
        vec![],
    )?
    .first()
    .filter(|row| row["kind"].as_str() != Some("ambiguous"))
    .and_then(|row| text(&row["sha"])))
}

/// Records a task merge Podster confirmed on the default branch, in the caller's transaction: one `preview` move and
/// one `release` move, since both branches are the default one. **It fails closed** (the review of PR 880): a merge
/// confirmed after its outcome was unknown, one with no call on record, one that GitHub named no merge commit for, and
/// one another task's merge was recorded during (at or after its call) record an `ambiguous` move, which names no head
/// (`podster_core::release_candidate::merge_move`).
pub(super) fn record_merge(
    sql: &SqlStorage,
    task_id: &str,
    merge_sha: Option<&str>,
    from_outcome_unknown: bool,
    now: i64,
) -> R<()> {
    let called_at = rows(
        sql,
        "SELECT merge_called_at FROM task_change WHERE task_id = ?",
        vec![task_id.into()],
    )?
    .first()
    .and_then(|row| row["merge_called_at"].as_i64());
    let other_move_since_call = match called_at {
        Some(at) => !rows(
            sql,
            "SELECT 1 AS found FROM release_branch_move WHERE (task_id IS NULL OR task_id <> ?) AND recorded_at >= ? LIMIT 1",
            vec![task_id.into(), at.into()],
        )?
        .is_empty(),
        None => false,
    };
    let (kind, sha) = match merge_move(ConfirmedMerge {
        merge_sha,
        from_outcome_unknown,
        called_at,
        other_move_since_call,
    }) {
        MergeMove::Head(sha) => ("merge", V::from(sha)),
        MergeMove::Ambiguous => ("ambiguous", V::Null),
    };
    for role in ["preview", "release"] {
        exec(
            sql,
            "INSERT INTO release_branch_move (branch_role, sha, kind, task_id, recorded_at) VALUES (?, ?, ?, ?, ?)",
            vec![role.into(), sha.clone(), kind.into(), task_id.into(), now.into()],
        )?;
    }
    Ok(())
}
