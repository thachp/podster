//! Keeping a working copy up to date with the person's own repository (issue 741, EXISTING-REPO.md section 4, which is
//! proposed; slice E6).
//!
//! - **When.** `accept_task` on a linked task queues a sync: the task is owed a base (`task_base`) until a pass of the
//!   room's alarm records one, which the alarm after the command's commit runs at once. A ready link of `upstream` source
//!   is also synced once a day after its last sync, the fork counting as the first. Both are counted against the
//!   repository's hourly read cap (ADR 0009), as the daily read-back is, under their own caller.
//! - **How.** The merge App, the one actor the copy's rules let update its default branch, calls `merge-upstream` on it
//!   with a token narrowed to the copy and to Contents write, which it already holds (spike E1's `403` named exactly
//!   that), then reads the branch's head with the same token, and revokes it. No App gains a permission.
//! - **What it means** is `podster_core::upstream_sync`'s: a fast-forward, or nothing to do, records the new head as the
//!   link's last sync; another kind of merge degrades the link `sync_diverged`, which marks agents' tokens for revocation
//!   in the same transaction, and nothing is ever force-updated; anything else changes nothing. After a `409` or a `422`
//!   the merge App compares the copy's default branch with the upstream's, with the same token: a fast-forward GitHub
//!   refused degrades the link `sync_refused`, and only a copy holding commits the upstream doesn't, or no compare,
//!   `sync_diverged`. An operator's recheck reads the copy back, and repairs a copy set up with a review ruleset.
//!   GitHub's `merge_type: "merge"` means it has already written a merge commit to the copy's default branch: the degrade
//!   stops more work on the copy, and doesn't undo that commit.
//! - **A sync that can't be made blocks nothing.** Each task owed a base gets the head this pass recorded, or else the
//!   link's last synced head, in the transaction that records the outcome. A managed repository's link is never synced.
//!
//! Behind both switches, managed repositories and `EXISTING_REPOSITORIES`. Logs carry IDs, a fixed word and a status.
use super::merges::degrade;
use super::*;
use crate::github::{MergeApp, MergeConfig};
use podster_core::provider_deliveries::read_allowed;
use podster_core::upstream_sync::{
    classify_sync, degrades_with, sync_due_at, synced_head, task_base, SyncAnswer, SyncState,
};

/// The caller recorded in `repo_read` for a sync, apart from the daily read-back's.
const SYNC_CALLER: &str = "sync";
const HOUR_MS: i64 = 60 * 60 * 1000;

/// The room's ready link of `upstream` source, as a sync needs it.
struct Linked {
    link_id: String,
    repo_id: i64,
    default_branch: String,
    upstream_id: i64,
    upstream_branch: String,
    created_at: i64,
    last_synced_sha: Option<String>,
    synced_at: Option<i64>,
}

fn upstream_link(sql: &SqlStorage) -> R<Option<Linked>> {
    Ok(rows(
        sql,
        "SELECT l.id, l.provider_repo_id, l.default_branch, l.created_at, s.upstream_repo_id, s.upstream_default_branch,
                s.last_synced_sha, s.synced_at
         FROM repo_link l JOIN repo_link_source s ON s.link_id = l.id
         WHERE l.provider = 'github' AND l.status = 'ready' AND s.source = 'upstream'",
        vec![],
    )?
    .first()
    .map(|row| Linked {
        link_id: text(&row["id"]).unwrap_or_default(),
        repo_id: int(&row["provider_repo_id"]),
        default_branch: text(&row["default_branch"]).unwrap_or_default(),
        upstream_id: int(&row["upstream_repo_id"]),
        upstream_branch: text(&row["upstream_default_branch"]).unwrap_or_default(),
        created_at: int(&row["created_at"]),
        last_synced_sha: text(&row["last_synced_sha"]),
        synced_at: row["synced_at"].as_i64(),
    }))
}

/// The accepted tasks on the link whose work has no base yet.
fn owed(sql: &SqlStorage) -> R<Vec<String>> {
    Ok(rows(
        sql,
        "SELECT id FROM task t WHERE t.status = 'accepted' AND t.has_linked_repository = 1
           AND NOT EXISTS (SELECT 1 FROM task_no_code n WHERE n.task_id = t.id)
           AND NOT EXISTS (SELECT 1 FROM task_base b WHERE b.task_id = t.id) ORDER BY t.id",
        vec![],
    )?
    .iter()
    .filter_map(|row| text(&row["id"]))
    .collect())
}

/// The most recent sync attempt within the hour.
fn last_attempt(sql: &SqlStorage, now: i64) -> R<Option<i64>> {
    Ok(rows(
        sql,
        "SELECT max(at) AS at FROM repo_read WHERE kind = 'job' AND caller = ? AND at > ?",
        vec![SYNC_CALLER.into(), (now - HOUR_MS).into()],
    )?
    .first()
    .and_then(|row| row["at"].as_i64()))
}

/// Counts one sync against the repository's hourly read cap, if there's room.
fn count_sync(sql: &SqlStorage, now: i64) -> R<bool> {
    count_read(sql, SYNC_CALLER, now)
}

/// Counts one job's read of GitHub for the repository against its hourly read cap (ADR 0009), under `caller`, if there's
/// room: a sync's, and a sent pull request's read (slice E7).
pub(super) fn count_read(sql: &SqlStorage, caller: &str, now: i64) -> R<bool> {
    exec(
        sql,
        "DELETE FROM repo_read WHERE at <= ?",
        vec![(now - HOUR_MS).into()],
    )?;
    let made = rows(
        sql,
        "SELECT count(*) AS n FROM repo_read WHERE kind = 'job'",
        vec![],
    )?
    .first()
    .map_or(0, |row| int(&row["n"]));
    if !read_allowed(made.clamp(0, i64::from(u32::MAX)) as u32) {
        return Ok(false);
    }
    exec(
        sql,
        "INSERT INTO repo_read (at, kind, caller) VALUES (?, 'job', ?)",
        vec![now.into(), caller.into()],
    )?;
    Ok(true)
}

pub(super) fn switched_on(env: &Env, sql: &SqlStorage) -> R<bool> {
    Ok(provisioning::enabled(env, sql)? && upstream_link::enabled(env, sql)?)
}

/// When the room's upstream link is next due a sync, or `None`: no such link, a switch off, an archived or deleted room,
/// or nothing a pass could do.
pub(super) fn next_due(sql: &SqlStorage, env: &Env, now: i64) -> R<Option<i64>> {
    if !switched_on(env, sql)? || room_archived(sql)? || room_delete::is_deleted(sql)? {
        return Ok(None);
    }
    let Some(link) = upstream_link(sql)? else {
        return Ok(None);
    };
    let owed = !owed(sql)?.is_empty();
    // A task owed a base gets the last synced head even when no sync can be made, so such a pass is never held back.
    let falls_back = owed && link.last_synced_sha.is_some();
    if MergeConfig::from_env(env).is_none() {
        return Ok(falls_back.then_some(now));
    }
    let due = sync_due_at(SyncState {
        synced_at: link.synced_at,
        linked_at: link.created_at,
        last_attempt_at: last_attempt(sql, now)?,
        bases_owed: owed,
    });
    if falls_back {
        return Ok(Some(due.max(now)));
    }
    Ok(Some(match changes::read_cap_frees_at(sql, now)? {
        Some(frees) => due.max(frees),
        None => due,
    }))
}

impl Workspace {
    /// The alarm's part: one sync when it's due, and a base for each accepted task owed one.
    pub(super) async fn sync_upkeep(&self) -> R<()> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? || store::needs_migration(&sql)? {
            return Ok(());
        }
        let now = now_ms();
        match next_due(&sql, &self.env, now)? {
            Some(due) if due <= now => {}
            _ => return Ok(()),
        }
        let Some(link) = upstream_link(&sql)? else {
            return Ok(());
        };
        let room = objects::room_id(&sql).unwrap_or_default();
        let merge = MergeConfig::from_env(&self.env);
        // Counted first, in its own transaction, so the hourly cap holds whatever the call comes to. Over it, or without
        // the merge App, nothing is called and only the bases owed are recorded.
        let counted = merge.is_some() && self.in_transaction(move |sql| count_sync(sql, now))?;
        let (answer, head) = match merge.filter(|_| counted) {
            Some(config) => {
                let read = MergeApp::new(config)
                    .sync_upstream(
                        link.repo_id,
                        &link.default_branch,
                        (link.upstream_id, &link.upstream_branch),
                    )
                    .await;
                if !read.revoked {
                    console_error!(
                        "{}",
                        json!({ "event": "repository.sync_token_unrevoked", "ws": room })
                    );
                }
                let seen = read.answer;
                let mut answer = classify_sync(
                    seen.status,
                    seen.merge_type.as_deref(),
                    seen.compared.as_deref(),
                );
                // A copy's branch that the person's repository no longer has reads as a divergence: the upstream is read
                // first, and a renamed default branch is followed rather than degraded (slice E8).
                if answer == SyncAnswer::Diverged
                    && seen.merge_type.is_none()
                    && self.sync_found_rename().await?
                {
                    answer = SyncAnswer::NotMade;
                }
                console_log!(
                    "{}",
                    json!({ "event": "repository.sync", "ws": room, "repository": link.repo_id, "status": seen.status, "outcome": match answer {
                        SyncAnswer::Current => "current",
                        SyncAnswer::Diverged => "diverged",
                        SyncAnswer::Refused => "refused",
                        SyncAnswer::NotMade => "not_made",
                    } })
                );
                (
                    answer,
                    synced_head(answer, seen.head.as_deref()).map(str::to_string),
                )
            }
            None => (SyncAnswer::NotMade, None),
        };
        let (link_id, repo_id) = (link.link_id, link.repo_id);
        let based: usize = self.in_transaction(move |sql| {
            let now = now_ms();
            // Recorded only on the link the call was made for, still ready and still of this source.
            let Some(current) = upstream_link(sql)?
                .filter(|current| current.link_id == link_id && current.repo_id == repo_id)
            else {
                return Ok(0);
            };
            if let Some(code) = degrades_with(answer) {
                degrade(sql, repo_id, code, now)?;
            }
            if let Some(head) = head.as_deref() {
                exec(
                    sql,
                    "UPDATE repo_link_source SET last_synced_sha = ?, synced_at = ? WHERE link_id = ?",
                    vec![head.into(), now.into(), link_id.as_str().into()],
                )?;
            }
            let Some(base) = task_base(head.as_deref(), current.last_synced_sha.as_deref())
            else {
                return Ok(0);
            };
            let tasks = owed(sql)?;
            for task in &tasks {
                exec(
                    sql,
                    "INSERT INTO task_base (task_id, base_sha, recorded_at) VALUES (?, ?, ?) ON CONFLICT (task_id) DO NOTHING",
                    vec![task.as_str().into(), base.into(), now.into()],
                )?;
            }
            Ok(tasks.len())
        })?;
        if based > 0 {
            console_log!(
                "{}",
                json!({ "event": "repository.task_bases", "ws": room, "tasks": based })
            );
        }
        Ok(())
    }
}
