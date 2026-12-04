//! The room's own record of each confirmed move of its Release branch (issue 835; `docs/spec/RELEASE-BRANCHES.md`,
//! sections 3.1 and 4.1, recommendations accepted by the owner 2026-12-03), from which the release candidate is read.
//!
//! **While both branches are the repository's default branch,** every task merge Podster's job confirms there is one
//! `preview` move and one `release` move, written in the same transaction that records the merge as succeeded
//! (`merges::finish_succeeded`). Room step 84 filled the record once from the merges confirmed before it. **Once a separate
//! Release branch is ready** (slice R4, `release_branch_setup`), a merge is a `preview` move only: the Release branch's
//! first move is its `start`, the commit its setup made it at, and only promotions (slice R5) move it after. Going back to
//! the Preview branch copies its newest move as the Release branch's, so the candidate is the Preview branch's head again.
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
    head(sql, "release")
}

/// The Preview branch's head as the room recorded it: the newest `preview` move's commit, `None` when there is none or
/// the newest is `ambiguous`. A separate Release branch's setup starts there (slice R4).
pub(super) fn preview_head(sql: &SqlStorage) -> R<Option<String>> {
    head(sql, "preview")
}

fn head(sql: &SqlStorage, role: &str) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT kind, sha FROM release_branch_move WHERE branch_role = ? ORDER BY seq DESC LIMIT 1",
        vec![role.into()],
    )?
    .first()
    .filter(|row| row["kind"].as_str() != Some("ambiguous"))
    .and_then(|row| text(&row["sha"])))
}

/// Releases come from the Preview branch again (slice R4, going back): its newest move, as it was recorded, ambiguous
/// included, becomes the Release branch's newest, in the caller's transaction. Nothing when the Preview branch has none.
pub(super) fn release_from_preview(sql: &SqlStorage, now: i64) -> R<()> {
    exec(
        sql,
        "INSERT INTO release_branch_move (branch_role, sha, kind, task_id, promotion_id, recorded_at)
           SELECT 'release', sha, kind, task_id, promotion_id, ? FROM release_branch_move
            WHERE branch_role = 'preview' ORDER BY seq DESC LIMIT 1",
        vec![now.into()],
    )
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
    // With a separate Release branch ready, a merge doesn't move it: only its start and promotions do.
    let separate = super::release_branch_setup::ready_branch(sql)?.is_some();
    let roles: &[&str] = if separate {
        &["preview"]
    } else {
        &["preview", "release"]
    };
    for role in roles {
        exec(
            sql,
            "INSERT INTO release_branch_move (branch_role, sha, kind, task_id, recorded_at) VALUES (?, ?, ?, ?, ?)",
            vec![(*role).into(), sha.clone(), kind.into(), task_id.into(), now.into()],
        )?;
    }
    Ok(())
}
