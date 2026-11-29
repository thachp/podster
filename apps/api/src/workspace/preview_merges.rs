//! Which recorded task merges a room's preview contains (DEMO-TO-WEB.md slice 7's later contract item, 2026-11-29; the
//! rules are `podster_core::preview_merges`'s): what the room records for it, and what `getPreview` says of it.
//!
//! - **When the preview is asked for** ([`mark`]), in `requestPreview`'s own transaction: the room's newest event, which
//!   is that request's `preview.requested`. A merge every request for which came later is known not to be in it.
//! - **When the release job has read the preview's tree** ([`to_compare`], then [`record`]; the compares themselves are
//!   `release_upload`'s, the read's one caller), with the same token and
//!   from the same read budget: at most `MAX_MERGE_CHECKS` compares of the preview's commit with other recorded merges'
//!   commits in the room's repository, each answer recorded once. A check never fails or holds the release: the budget
//!   short, the lease gone or an answer that isn't clear leaves the merge not known, and nothing is retried but by the
//!   job's own next pass.
//! - **What a read says** ([`part`]): `{ included, excluded }`, each a list of `{ task_id, merge_sha }`; a recorded merge
//!   in neither is not known. Only merges of tasks whose change the viewer is shown, as `getTaskReleaseStatus` shows them
//!   whole, and the preview's own task, which the release already names. IDs and commit IDs only.
//!
//! Logs carry the release's ID and codes only.
use super::*;
use podster_core::preview_merges::{
    merge_place, merges_to_compare, Compared, MergePlace, PreviewOf, RecordedMerge,
    MAX_MERGES_PLACED,
};
use podster_policy::repositories::{authorize_release_status, ReleaseView};

/// Records, in `requestPreview`'s transaction and after its event, the room's newest event for the new preview release.
pub(super) fn mark(sql: &SqlStorage, release_id: &str) -> R<()> {
    exec(
        sql,
        "INSERT OR IGNORE INTO preview_merge_mark (release_id, requested_seq) SELECT ?, coalesce(max(seq), 0) FROM event",
        vec![release_id.into()],
    )
}

/// A preview release's commit, task and mark.
struct Preview {
    commit: String,
    task_id: String,
    requested_seq: Option<i64>,
}

fn preview_of(sql: &SqlStorage, release_id: &str) -> R<Option<Preview>> {
    Ok(rows(
        sql,
        "SELECT r.commit_sha, r.task_id, m.requested_seq FROM release r
           LEFT JOIN preview_merge_mark m ON m.release_id = r.id WHERE r.id = ?",
        vec![release_id.into()],
    )?
    .first()
    .and_then(|row| {
        Some(Preview {
            commit: text(&row["commit_sha"])?,
            task_id: text(&row["task_id"])?,
            requested_seq: row["requested_seq"].as_i64(),
        })
    }))
}

/// One merge the room recorded as succeeded, with its first request's event and what the job compared, if anything.
struct Merge {
    task_id: String,
    sha: String,
    first_request_seq: Option<i64>,
    compared: Option<Compared>,
}

impl Merge {
    fn recorded(&self) -> RecordedMerge<'_> {
        RecordedMerge {
            merge_sha: &self.sha,
            first_request_seq: self.first_request_seq,
        }
    }
}

/// The room's recorded merges, the newest first, at most [`MAX_MERGES_PLACED`]; only the repository's when one is named.
/// A compare counts only for the commit it was made with.
fn recorded_merges(sql: &SqlStorage, release_id: &str, repo_id: Option<i64>) -> R<Vec<Merge>> {
    let repo = if repo_id.is_some() {
        "AND c.provider_repo_id = ?2"
    } else {
        ""
    };
    let mut bindings: Vec<V> = vec![release_id.into()];
    if let Some(repo_id) = repo_id {
        bindings.push(repo_id.into());
    }
    Ok(rows(
        sql,
        &format!(
            "SELECT c.task_id, c.merge_sha,
               (SELECT min(e.seq) FROM event e WHERE e.task_id = c.task_id AND e.type = 'merge.requested') AS first_seq,
               (SELECT k.contains FROM preview_merge_check k WHERE k.release_id = ?1 AND k.task_id = c.task_id
                  AND k.merge_sha = c.merge_sha) AS contains
             FROM task_change c WHERE c.merge_state = 'succeeded' AND c.merge_sha IS NOT NULL {repo}
             ORDER BY c.merge_observed_at IS NULL, c.merge_observed_at DESC, c.task_id LIMIT {MAX_MERGES_PLACED}"
        ),
        bindings,
    )?
    .iter()
    .filter_map(|row| {
        Some(Merge {
            task_id: text(&row["task_id"])?,
            sha: text(&row["merge_sha"])?,
            first_request_seq: row["first_seq"].as_i64(),
            compared: Compared::from_stored(row["contains"].as_i64()),
        })
    })
    .collect())
}

/// Whether the viewer is shown the task's change whole, as `getTaskReleaseStatus` would show it. Display only.
fn shown(sql: &SqlStorage, caller: &Caller, task_id: &str) -> R<bool> {
    let Some(task) = load_task(sql, task_id)? else {
        return Ok(false);
    };
    Ok(matches!(
        authorize_release_status(caller, &task, false),
        Ok(ReleaseView::Whole)
    ))
}

/// The contract's `PreviewMerges` for one preview release, as this viewer is shown it.
pub(super) fn part(sql: &SqlStorage, release_id: &str, caller: &Caller) -> R<Value> {
    let Some(preview) = preview_of(sql, release_id)? else {
        return Ok(json!({ "included": [], "excluded": [] }));
    };
    let of = PreviewOf {
        commit_sha: &preview.commit,
        requested_seq: preview.requested_seq,
    };
    // The preview's own commit is always in it, and the release already names its task and commit.
    let mut included = vec![json!({ "task_id": preview.task_id, "merge_sha": preview.commit })];
    let mut excluded = vec![];
    for merge in recorded_merges(sql, release_id, None)? {
        if merge.task_id == preview.task_id {
            continue;
        }
        let place = merge_place(&of, &merge.recorded(), merge.compared);
        if place == MergePlace::NotKnown || !shown(sql, caller, &merge.task_id)? {
            continue;
        }
        let entry = json!({ "task_id": merge.task_id, "merge_sha": merge.sha });
        match place {
            MergePlace::In => included.push(entry),
            MergePlace::NotIn => excluded.push(entry),
            MergePlace::NotKnown => {}
        }
    }
    Ok(json!({ "included": included, "excluded": excluded }))
}

/// A preview release's commit, and the `(task_id, merge_sha)` of each merge to compare it with.
pub(super) type ToCompare = (String, Vec<(String, String)>);

/// What the job compares for a preview release: its commit and, of the room's recorded merges in `repo_id`, the ones the
/// rules don't settle yet (`merges_to_compare`), as `(task_id, merge_sha)`. `None` for a release that isn't a preview.
pub(super) fn to_compare(sql: &SqlStorage, release_id: &str, repo_id: i64) -> R<Option<ToCompare>> {
    if !super::preview::is_preview(sql, release_id)? {
        return Ok(None);
    }
    let Some(preview) = preview_of(sql, release_id)? else {
        return Ok(None);
    };
    let merges = recorded_merges(sql, release_id, Some(repo_id))?;
    let of = PreviewOf {
        commit_sha: &preview.commit,
        requested_seq: preview.requested_seq,
    };
    let recorded: Vec<RecordedMerge> = merges.iter().map(Merge::recorded).collect();
    let already: Vec<bool> = merges
        .iter()
        .map(|merge| merge.compared.is_some())
        .collect();
    let picked = merges_to_compare(&of, &recorded, &already)
        .into_iter()
        .filter_map(|at| merges.get(at))
        .map(|merge| (merge.task_id.clone(), merge.sha.clone()))
        .collect();
    Ok(Some((preview.commit.clone(), picked)))
}

/// Records what the job's compares answered, in the caller's transaction. A row is written once and never rewritten. A
/// task's recorded merge commit doesn't change once it succeeded, and a row for another commit is never read (`part`).
pub(super) fn record(
    sql: &SqlStorage,
    release_id: &str,
    found: &[(String, String, Compared)],
    now: i64,
) -> R<()> {
    for (task_id, sha, compared) in found {
        exec(
            sql,
            "INSERT OR IGNORE INTO preview_merge_check (release_id, task_id, merge_sha, contains, checked_at) VALUES (?, ?, ?, ?, ?)",
            vec![
                release_id.into(),
                task_id.as_str().into(),
                sha.as_str().into(),
                compared.stored().into(),
                now.into(),
            ],
        )?;
    }
    Ok(())
}
