//! Revoke, delete and archive for a room linked to a person's own GitHub repository (issue 741, EXISTING-REPO.md section 7,
//! which is proposed; slice E8). What each change means is `podster_core::upstream_lifecycle`'s; here is what the room
//! reads, records and calls.
//!
//! - **The daily read.** Once a day, and a minute after a first "gone", the upstream App's token, narrowed to the person's
//!   repository and to Contents and Metadata read, reads it again by its ID ([`read_upstream`]), counted against the
//!   repository's hourly read cap as `repo_read` caller `upstream_read`. Webhooks would only nudge it: the upstream App's
//!   deliveries stay unrouted until the owner sets that App's secret, so this read, a send and a read of a sent pull request
//!   are what notice a change.
//! - **Access lost or gone:** the link is `suspended` in one transaction with the marking of every agent token on the copy
//!   for revocation, which token upkeep later in the same alarm carries out, and with the copy's retirement recorded. The
//!   provisioning App, the one App already holding Administration write on Podster's organization, then archives the copy,
//!   and deletes it 7 days after the archive (question 6) unless access comes back first: then it unarchives it, reads it
//!   back as readiness needs, and the link is `ready` again.
//! - **Archived or its visibility changed:** the link is `degraded` (`merges::degrade`), which marks the tokens too.
//!   Unarchived, the copy is read back and the link is `ready` again.
//! - **Its default branch renamed:** the merge App makes the new branch on the copy at its last synced head, then the
//!   provisioning App makes it the copy's default, so the copy's rulesets, which name `~DEFAULT_BRANCH`, protect it, and
//!   the sync and the send follow it. A sync that finds the copy's branch gone upstream reads first, so a rename isn't
//!   taken for a divergence.
//! - **The room deleted** ([`on_room_deleted`], in the delete's own transaction): the link is `suspended`, `room_deleted`,
//!   and the copy archived; it's deleted once the room's 7 days have ended and its content is erased, and restored with
//!   the room before then ([`on_room_restored`]).
//! - **D1's routing.** A link's row in `repo_room_index` gains the upstream's ID and its installation's when it is indexed
//!   (`repositories::drain_index`), and loses them once the room is deleted or the copy has ended. They route only, and
//!   never authorize: the room checks both IDs against its own link before it keeps anything.
//!
//! Only the copy the room's own request's accepted fork recorded is ever archived, unarchived or deleted
//! (`podster_core::upstream_lifecycle::may_retire`). Nothing is ever written to the person's repository, and none of
//! their pull requests is closed. A delete that keeps failing stops after a bounded number of tries and is left for an
//! operator. Logs carry IDs, fixed words and statuses only.
use super::merges::{degrade, Readiness};
use super::upstream_sync::{count_read, switched_on};
use super::*;
use crate::github::upstream::{read_upstream, UpstreamAnswer, UpstreamConfig};
use crate::github::{Config, GitHubApp, MergeApp, MergeConfig, Provider};
use podster_core::repositories::LinkStatus;
use podster_core::upstream_lifecycle::{
    copy_delete_at, delete_gives_up, judge_upstream, may_delete, may_retire, read_applies,
    retire_step, unarchive_gives_up, upstream_read_due_at, LinkFacts, RetireCause, RetireState,
    RetireStep, Retirement, UpstreamRead, UpstreamVerdict, ROOM_DELETED,
};
use podster_core::upstream_link::delete_retry_at;
use podster_core::upstream_send::{RefStep, UPSTREAM_ACCESS_LOST, UPSTREAM_GONE};

/// The caller recorded in `repo_read` for the daily read of the person's repository.
const READ_CALLER: &str = "upstream_read";
const HOUR_MS: i64 = 60 * 60 * 1000;
const SYSTEM: &str = "system";
/// The reason a link is degraded with when a branch with the new default branch's name is on the copy at another commit.
const DEFAULT_BRANCH_CHANGED: &str = "default_branch_changed";

/// The room's link of `upstream` source, as this module needs it.
#[derive(Clone)]
struct Watched {
    link_id: String,
    copy_id: i64,
    status: LinkStatus,
    reason: Option<String>,
    copy_branch: String,
    copy_public: bool,
    created_at: i64,
    upstream_id: i64,
    installation_id: i64,
    upstream_private: bool,
    upstream_branch: String,
    last_synced_sha: Option<String>,
    checked_at: Option<i64>,
    gone_seen_at: Option<i64>,
    /// The copy the room's own request's accepted fork recorded, if the request's row is still held.
    created: Option<i64>,
}

impl Watched {
    fn facts(&self) -> LinkFacts<'_> {
        LinkFacts {
            status: self.status,
            reason: self.reason.as_deref(),
            upstream_id: self.upstream_id,
            upstream_private: self.upstream_private,
            upstream_default_branch: &self.upstream_branch,
            gone_seen_at: self.gone_seen_at,
        }
    }
}

fn watched(sql: &SqlStorage) -> R<Option<Watched>> {
    Ok(rows(
        sql,
        "SELECT l.id, l.provider_repo_id, l.status, l.status_reason, l.default_branch, l.visibility, l.created_at,
           s.upstream_repo_id, s.upstream_installation_id, s.upstream_visibility, s.upstream_default_branch, s.last_synced_sha,
           c.checked_at, c.gone_seen_at, q.created_repo_id
         FROM repo_link l JOIN repo_link_source s ON s.link_id = l.id
           LEFT JOIN upstream_check c ON c.link_id = l.id LEFT JOIN repo_request_source q ON q.request_id = l.request_id
         WHERE l.provider = 'github' AND s.source = 'upstream'",
        vec![],
    )?
    .first()
    .and_then(|row| {
        Some(Watched {
            link_id: text(&row["id"])?,
            copy_id: row["provider_repo_id"].as_i64()?,
            status: LinkStatus::from_name(row["status"].as_str()?)?,
            reason: text(&row["status_reason"]),
            copy_branch: text(&row["default_branch"])?,
            copy_public: row["visibility"].as_str() == Some("public"),
            created_at: int(&row["created_at"]),
            upstream_id: row["upstream_repo_id"].as_i64()?,
            installation_id: row["upstream_installation_id"].as_i64()?,
            upstream_private: row["upstream_visibility"].as_str() == Some("private"),
            upstream_branch: text(&row["upstream_default_branch"])?,
            last_synced_sha: text(&row["last_synced_sha"]),
            checked_at: row["checked_at"].as_i64(),
            gone_seen_at: row["gone_seen_at"].as_i64(),
            created: row["created_repo_id"].as_i64(),
        })
    }))
}

/// Whether the link row is still exactly as `seen` read it: the same link, status and reason.
fn unchanged(sql: &SqlStorage, seen: &Watched) -> R<Option<Watched>> {
    Ok(watched(sql)?.filter(|now| {
        now.link_id == seen.link_id && now.status == seen.status && now.reason == seen.reason
    }))
}

fn check_row(sql: &SqlStorage, link_id: &str) -> R<()> {
    exec(
        sql,
        "INSERT INTO upstream_check (link_id) VALUES (?) ON CONFLICT (link_id) DO NOTHING",
        vec![link_id.into()],
    )
}

/// Records that a read of the person's repository was made: the next daily one is a day on, and a first sighting of it
/// gone is cleared, since this read found otherwise.
fn checked(sql: &SqlStorage, link_id: &str, now: i64) -> R<()> {
    check_row(sql, link_id)?;
    exec(
        sql,
        "UPDATE upstream_check SET checked_at = ?, gone_seen_at = NULL WHERE link_id = ?",
        vec![now.into(), link_id.into()],
    )
}

/// The most recent attempt at the daily read within the hour.
fn last_attempt(sql: &SqlStorage, now: i64) -> R<Option<i64>> {
    Ok(rows(
        sql,
        "SELECT max(at) AS at FROM repo_read WHERE kind = 'job' AND caller = ? AND at > ?",
        vec![READ_CALLER.into(), (now - HOUR_MS).into()],
    )?
    .first()
    .and_then(|row| row["at"].as_i64()))
}

/// When the daily read of the person's repository is next due, or `None`: a switch off, an archived or deleted room, no
/// upstream App, no link of `upstream` source, one suspended for another cause, or a copy that has ended.
fn read_due(sql: &SqlStorage, env: &Env, now: i64) -> R<Option<i64>> {
    if !switched_on(env, sql)? || room_archived(sql)? || room_delete::is_deleted(sql)? {
        return Ok(None);
    }
    if UpstreamConfig::from_env(env).is_none() {
        return Ok(None);
    }
    let Some(link) = watched(sql)?.filter(|l| read_applies(l.status, l.reason.as_deref())) else {
        return Ok(None);
    };
    // A copy that has ended, deleted or left for an operator, has nothing a read could bring back.
    if !rows(
        sql,
        "SELECT 1 AS ended FROM copy_retirement WHERE copy_id = ? AND state IN ('deleted', 'needs_operator')",
        vec![link.copy_id.into()],
    )?
    .is_empty()
    {
        return Ok(None);
    }
    let due = upstream_read_due_at(
        link.checked_at,
        link.created_at,
        last_attempt(sql, now)?,
        link.gone_seen_at,
    );
    Ok(Some(match changes::read_cap_frees_at(sql, now)? {
        Some(frees) => due.max(frees),
        None => due,
    }))
}

/// The copy being retired, if one is, with its ID.
fn retirement(sql: &SqlStorage) -> R<Option<(i64, Retirement)>> {
    let erased = !rows(
        sql,
        "SELECT 1 AS erased FROM room_deletion WHERE erased_at IS NOT NULL",
        vec![],
    )?
    .is_empty();
    let deleted = room_delete::is_deleted(sql)?;
    Ok(rows(
        sql,
        "SELECT copy_id, cause, state, since, archived_at, next_at FROM copy_retirement
         WHERE state NOT IN ('deleted', 'needs_operator') ORDER BY since DESC LIMIT 1",
        vec![],
    )?
    .first()
    .and_then(|row| {
        Some((
            row["copy_id"].as_i64()?,
            Retirement {
                cause: RetireCause::from_name(row["cause"].as_str()?)?,
                state: RetireState::from_name(row["state"].as_str()?)?,
                since: int(&row["since"]),
                archived_at: row["archived_at"].as_i64(),
                next_at: row["next_at"].as_i64(),
                room_erased: erased,
                room_deleted: deleted,
            },
        ))
    }))
}

/// When the copy's retirement is next due a call, or `None`: nothing being retired, or no provisioning App to call with.
fn retire_due(sql: &SqlStorage, env: &Env, now: i64) -> R<Option<i64>> {
    if Config::from_env(env).is_none() {
        return Ok(None);
    }
    Ok(
        retirement(sql)?.and_then(|(_, r)| match retire_step(&r, now) {
            RetireStep::Done => None,
            RetireStep::WaitUntil(at) => Some(at),
            RetireStep::Archive | RetireStep::Unarchive | RetireStep::Delete => Some(now),
        }),
    )
}

/// The copy whose link's D1 routing is owed its clearing: the room deleted, or the copy ended, and not cleared yet. Read
/// from the retirement's own row alone, so it still works after the room's erasure has removed the link.
fn unroute_owed(sql: &SqlStorage) -> R<Option<i64>> {
    let deleted = room_delete::is_deleted(sql)?;
    Ok(rows(
        sql,
        "SELECT copy_id, state IN ('deleted', 'needs_operator') AS ended FROM copy_retirement
         WHERE unrouted_at IS NULL AND state != 'unarchiving' ORDER BY since DESC LIMIT 1",
        vec![],
    )?
    .first()
    .filter(|row| deleted || int(&row["ended"]) == 1)
    .and_then(|row| row["copy_id"].as_i64()))
}

/// How long a clearing of D1's routing that's still owed waits for its next try. Every alarm tries it anyway, and one
/// that failed (D1 unreachable) must not bring the alarm straight back.
const UNROUTE_RETRY_MS: i64 = 60 * 1000;

/// When this module next has something to do for the room, if anything.
pub(super) fn next_due(sql: &SqlStorage, env: &Env, now: i64) -> R<Option<i64>> {
    let unroute = unroute_owed(sql)?.map(|_| now + UNROUTE_RETRY_MS);
    Ok([
        unroute,
        read_due(sql, env, now)?,
        retire_due(sql, env, now)?,
    ]
    .into_iter()
    .flatten()
    .min())
}

/// When the copy will be deleted, for the room's repository read: while it's archived, or being archived, and waiting.
pub(super) fn copy_delete_at_of(sql: &SqlStorage, copy_id: i64) -> R<Option<i64>> {
    Ok(retirement(sql)?
        .filter(|(id, _)| *id == copy_id)
        .and_then(|(_, r)| copy_delete_at(&r)))
}

/// Records a copy's retirement for `cause`, owed its archive at once, if the copy is the one the room's own request's
/// accepted fork recorded. Answers whether it was recorded.
fn retire(sql: &SqlStorage, link: &Watched, cause: RetireCause, now: i64) -> R<bool> {
    if !may_retire(link.copy_id, link.created) {
        console_error!(
            "{}",
            json!({ "event": "repository.copy_not_ours", "repository": link.copy_id })
        );
        return Ok(false);
    }
    // The created copy's ID goes on the row and stays there until the retirement ends: the room's erasure removes the
    // request's own row before a deleted room's copy is deleted, and a delete is only ever of exactly this ID.
    exec(
        sql,
        "INSERT INTO copy_retirement (copy_id, created_repo_id, cause, state, since) VALUES (?1, ?4, ?2, 'archiving', ?3)
         ON CONFLICT (copy_id) DO UPDATE SET created_repo_id = ?4, cause = ?2, state = 'archiving', since = ?3, archived_at = NULL,
           archive_attempts = 0, delete_attempts = 0, next_at = NULL, unrouted_at = NULL
         WHERE copy_retirement.state NOT IN ('deleted', 'needs_operator')",
        vec![link.copy_id.into(), cause.name().into(), now.into(), link.created.into()],
    )?;
    Ok(true)
}

/// Suspends the room's link of `upstream` source with `code` (`upstream_access_lost` or `upstream_gone`), unless it is
/// suspended already: every agent token on the copy is marked for revocation, the room's owner and admins hear of it, and
/// the copy's retirement is recorded. In the caller's transaction. Answers whether it suspended.
pub(super) fn suspend(sql: &SqlStorage, code: &'static str, now: i64) -> R<bool> {
    let cause = match code {
        UPSTREAM_ACCESS_LOST => RetireCause::AccessLost,
        UPSTREAM_GONE => RetireCause::Gone,
        _ => return Ok(false),
    };
    let Some(link) = watched(sql)?.filter(|l| l.status != LinkStatus::Suspended) else {
        return Ok(false);
    };
    exec(
        sql,
        "UPDATE repo_link SET status = 'suspended', status_reason = ?, updated_at = ? WHERE id = ? AND status != 'suspended'",
        vec![code.into(), now.into(), link.link_id.as_str().into()],
    )?;
    store::mark_stale_repo_tokens(sql, now)?;
    check_row(sql, &link.link_id)?;
    exec(
        sql,
        "UPDATE upstream_check SET gone_seen_at = NULL WHERE link_id = ?",
        vec![link.link_id.as_str().into()],
    )?;
    retire(sql, &link, cause, now)?;
    record_event(
        sql,
        "repository.suspended",
        SYSTEM,
        None,
        &Transition {
            reason: Some(code),
            ..Transition::NONE
        },
        store::room_admins(sql)?,
        now,
    )?;
    Ok(true)
}

/// A send found the person's repository gone, once: the first sighting is recorded, so the daily read looks again a
/// minute on, and two looks a minute apart suspend the link. In the caller's transaction.
pub(super) fn gone_sighted(sql: &SqlStorage, now: i64) -> R<()> {
    let Some(link) = watched(sql)?.filter(|l| l.status != LinkStatus::Suspended) else {
        return Ok(());
    };
    check_row(sql, &link.link_id)?;
    exec(
        sql,
        "UPDATE upstream_check SET gone_seen_at = ? WHERE link_id = ? AND gone_seen_at IS NULL",
        vec![now.into(), link.link_id.as_str().into()],
    )
}

/// In the room delete's own transaction (decision 276): the link of `upstream` source is suspended `room_deleted` unless it
/// is suspended already (its suspension, an operator's takedown included, stands), and its copy's `room_deleted` retirement
/// is recorded, owed its archive, unless one is already archiving or archived, or has ended. A retirement that was
/// unarchiving, as access came back, becomes the room's: a deleted room's copy is never unarchived, and its link never
/// ready again (the security review of PR 823). Every agent token on the copy is marked for revocation. No event: the
/// room's own `workspace.deleted` says it.
pub(super) fn on_room_deleted(sql: &SqlStorage, now: i64) -> R<()> {
    let Some(link) = watched(sql)? else {
        return Ok(());
    };
    exec(
        sql,
        "UPDATE repo_link SET status = 'suspended', status_reason = ?, updated_at = ? WHERE id = ? AND status != 'suspended'",
        vec![
            ROOM_DELETED.into(),
            now.into(),
            link.link_id.as_str().into(),
        ],
    )?;
    store::mark_stale_repo_tokens(sql, now)?;
    let under_way = !rows(
        sql,
        "SELECT 1 AS held FROM copy_retirement WHERE copy_id = ? AND state IN ('archiving', 'archived', 'deleted', 'needs_operator')",
        vec![link.copy_id.into()],
    )?
    .is_empty();
    if !under_way {
        retire(sql, &link, RetireCause::RoomDeleted, now)?;
    }
    Ok(())
}

/// Whether a link in this state was suspended or degraded by this module, so an unarchive and a read-back may make it ready
/// again: never an operator's takedown, or anything else.
fn ours_to_restore(status: LinkStatus, reason: Option<&str>) -> bool {
    podster_core::upstream_lifecycle::restorable(status, reason)
        || (status == LinkStatus::Suspended && reason == Some(ROOM_DELETED))
}

/// In an operator's restore's own transaction: a copy archived for the room's deletion is owed its unarchive, after which
/// it's read back and the link is ready again; and the link's D1 routing is written again.
pub(super) fn on_room_restored(sql: &SqlStorage) -> R<()> {
    // Only a link this module suspended comes back with its copy: one under an operator's takedown stays suspended, and
    // its copy archived, for the operator.
    if !watched(sql)?.is_some_and(|l| ours_to_restore(l.status, l.reason.as_deref())) {
        return Ok(());
    }
    exec(
        sql,
        "UPDATE copy_retirement SET state = 'unarchiving', archive_attempts = 0, next_at = NULL
         WHERE cause = ? AND state IN ('archiving', 'archived')",
        vec![ROOM_DELETED.into()],
    )?;
    if watched(sql)?.is_some() {
        exec(
            sql,
            "UPDATE copy_retirement SET unrouted_at = NULL WHERE state NOT IN ('deleted', 'needs_operator')",
            vec![],
        )?;
        exec(sql, "UPDATE repo_link SET indexed_at = NULL", vec![])?;
    }
    Ok(())
}

/// The upstream's IDs for D1's routing, for the link of `upstream` source on this copy, if it is one.
pub(super) fn routing_of(sql: &SqlStorage, copy_id: i64) -> R<Option<(i64, i64)>> {
    Ok(rows(
        sql,
        "SELECT s.upstream_repo_id, s.upstream_installation_id FROM repo_link l JOIN repo_link_source s ON s.link_id = l.id
         WHERE l.provider_repo_id = ? AND s.source = 'upstream'",
        vec![copy_id.into()],
    )?
    .first()
    .and_then(|row| {
        Some((
            row["upstream_repo_id"].as_i64()?,
            row["upstream_installation_id"].as_i64()?,
        ))
    }))
}

/// Restores the link to `ready`: only from the state it was read in, with the room's owner and admins told, and the tasks
/// made meanwhile linked, as an operator's recheck does. In the caller's transaction.
fn make_ready(sql: &SqlStorage, link: &Watched, now: i64) -> R<bool> {
    // A deleted room's link never goes back to ready.
    if room_delete::is_deleted(sql)? || unchanged(sql, link)?.is_none() {
        return Ok(false);
    }
    exec(
        sql,
        "UPDATE repo_link SET status = 'ready', status_reason = NULL, verified_at = ?1, updated_at = ?1 WHERE id = ?2",
        vec![now.into(), link.link_id.as_str().into()],
    )?;
    checked(sql, &link.link_id, now)?;
    record_event(
        sql,
        "repository.ready_again",
        SYSTEM,
        None,
        &Transition::NONE,
        store::room_admins(sql)?,
        now,
    )?;
    changes::link_open_tasks(sql, true, now)?;
    Ok(true)
}

/// A link a read-back of the copy found not as readiness needs, on its way back: degraded with that code, from whatever
/// it was read in.
fn degrade_from(sql: &SqlStorage, link: &Watched, code: &'static str, now: i64) -> R<()> {
    if room_delete::is_deleted(sql)? || unchanged(sql, link)?.is_none() {
        return Ok(());
    }
    exec(
        sql,
        "UPDATE repo_link SET status = 'degraded', status_reason = ?, updated_at = ? WHERE id = ?",
        vec![code.into(), now.into(), link.link_id.as_str().into()],
    )?;
    store::mark_stale_repo_tokens(sql, now)?;
    record_event(
        sql,
        "repository.degraded",
        SYSTEM,
        None,
        &Transition {
            reason: Some(code),
            ..Transition::NONE
        },
        store::room_admins(sql)?,
        now,
    )
}

impl Workspace {
    /// The alarm's part: the daily read of the person's repository when it's due, then the copy's retirement, then D1's
    /// routing. Before the sync and token upkeep, so a link this suspends is neither synced nor left with live tokens.
    pub(super) async fn upstream_lifecycle_upkeep(&self) -> R<()> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? || store::needs_migration(&sql)? {
            return Ok(());
        }
        let read = self.upstream_read_pass().await;
        if let Err(error) = &read {
            console_error!(
                "{}",
                json!({ "event": "repository.upstream_read_failed", "code": error.code().unwrap_or("internal_error") })
            );
        }
        let retired = self.retire_pass().await;
        let unrouted = self.unroute_pass().await;
        read.and(retired).and(unrouted)
    }

    /// The person's repository read again by its ID, counted. `None` when no read could be counted.
    async fn read_person_repository(
        &self,
        link: &Watched,
        room: &str,
    ) -> R<Option<(UpstreamRead, Option<String>)>> {
        let Some(config) = UpstreamConfig::from_env(&self.env) else {
            return Ok(None);
        };
        let now = now_ms();
        if !self.in_transaction(move |sql| count_read(sql, READ_CALLER, now))? {
            return Ok(None);
        }
        let (answer, revoked) =
            read_upstream(&config, link.installation_id, link.upstream_id, false).await;
        if !revoked {
            console_error!(
                "{}",
                json!({ "event": "repository.upstream_token_unrevoked", "ws": room })
            );
        }
        Ok(Some(match answer {
            UpstreamAnswer::Read(read) if !read.seen.present => (UpstreamRead::Gone, None),
            UpstreamAnswer::Read(read) => (
                UpstreamRead::Present {
                    repo_id: read.seen.repo_id,
                    archived: read.seen.archived,
                    private: read.seen.private,
                    default_branch: read.default_branch,
                },
                Some(read.full_name),
            ),
            UpstreamAnswer::AccessLost(_) => (UpstreamRead::AccessLost, None),
            UpstreamAnswer::Failed(_) => (UpstreamRead::Unknown, None),
        }))
    }

    async fn upstream_read_pass(&self) -> R<()> {
        let sql = self.state.storage().sql();
        let now = now_ms();
        match read_due(&sql, &self.env, now)? {
            Some(due) if due <= now => {}
            _ => return Ok(()),
        }
        let Some(link) = watched(&sql)? else {
            return Ok(());
        };
        let room = objects::room_id(&sql).unwrap_or_default();
        let Some((read, full_name)) = self.read_person_repository(&link, &room).await? else {
            return Ok(());
        };
        let now = now_ms();
        let verdict = judge_upstream(&link.facts(), &read, now);
        // Access lost again, or the repository gone, while a suspended link's copy was on its way back: it's archived again,
        // and its 7 days start over from that archive.
        if link.status == LinkStatus::Suspended
            && matches!(read, UpstreamRead::AccessLost | UpstreamRead::Gone)
        {
            let copy = link.copy_id;
            self.in_transaction(move |sql| {
                exec(
                    sql,
                    "UPDATE copy_retirement SET state = 'archiving', archived_at = NULL, archive_attempts = 0, next_at = NULL
                     WHERE copy_id = ? AND state = 'unarchiving'",
                    vec![copy.into()],
                )
            })?;
        }
        console_log!(
            "{}",
            json!({ "event": "repository.upstream_read", "ws": room, "repository": link.copy_id, "outcome": match &verdict {
                UpstreamVerdict::Unchanged => "unchanged",
                UpstreamVerdict::GoneFirstSeen => "gone_first_seen",
                UpstreamVerdict::GoneTooSoon => "gone_too_soon",
                UpstreamVerdict::Suspend(_) => "suspended",
                UpstreamVerdict::Degrade(_) => "degraded",
                UpstreamVerdict::Restore => "restore",
                UpstreamVerdict::Follow(_) => "follow_branch",
                UpstreamVerdict::Fine => "fine",
            } })
        );
        // The upstream's `owner/name`, for display only.
        if let Some(full_name) = full_name {
            let id = link.link_id.clone();
            self.in_transaction(move |sql| {
                exec(
                    sql,
                    "UPDATE repo_request_source SET upstream_full_name = ?
                     WHERE request_id = (SELECT request_id FROM repo_link WHERE id = ?) AND length(?) BETWEEN 3 AND 140",
                    vec![full_name.as_str().into(), id.as_str().into(), full_name.as_str().into()],
                )
            })?;
        }
        let made = read != UpstreamRead::Unknown;
        let seen = link.clone();
        match verdict {
            UpstreamVerdict::Unchanged | UpstreamVerdict::Fine => {
                if made {
                    self.in_transaction(move |sql| {
                        if unchanged(sql, &seen)?.is_some() {
                            checked(sql, &seen.link_id, now)?;
                        }
                        Ok(())
                    })?;
                }
            }
            UpstreamVerdict::GoneFirstSeen => self.in_transaction(move |sql| {
                if unchanged(sql, &seen)?.is_some() {
                    gone_sighted(sql, now)?;
                }
                Ok(())
            })?,
            UpstreamVerdict::GoneTooSoon => {}
            UpstreamVerdict::Suspend(code) => {
                self.in_transaction(move |sql| {
                    if unchanged(sql, &seen)?.is_some() {
                        suspend(sql, code, now)?;
                        checked(sql, &seen.link_id, now)?;
                    }
                    Ok(())
                })?;
            }
            UpstreamVerdict::Degrade(code) => {
                self.in_transaction(move |sql| {
                    if unchanged(sql, &seen)?.is_some() {
                        degrade(sql, seen.copy_id, code, now)?;
                        checked(sql, &seen.link_id, now)?;
                    }
                    Ok(())
                })?;
            }
            UpstreamVerdict::Restore => self.restore(&link, &room).await?,
            UpstreamVerdict::Follow(branch) => {
                if self.follow(&link, &branch, &room).await? {
                    self.in_transaction(move |sql| checked(sql, &seen.link_id, now_ms()))?;
                }
            }
        }
        Ok(())
    }

    /// What suspended or degraded the link has ended upstream. A suspended link whose copy was archived has it unarchived
    /// by the retirement first; otherwise the copy is read back now and the link is ready again if it's as readiness needs.
    async fn restore(&self, link: &Watched, room: &str) -> R<()> {
        if link.status == LinkStatus::Suspended {
            let copy = link.copy_id;
            let queued = self.in_transaction(move |sql| {
                exec(
                    sql,
                    "UPDATE copy_retirement SET state = 'unarchiving', archive_attempts = 0, next_at = NULL
                     WHERE copy_id = ? AND state IN ('archiving', 'archived')",
                    vec![copy.into()],
                )?;
                Ok(rows(
                    sql,
                    "SELECT state FROM copy_retirement WHERE copy_id = ?",
                    vec![copy.into()],
                )?
                .first()
                .and_then(|row| text(&row["state"])))
            })?;
            // Unarchived first; or deleted, or left for an operator, when the copy is gone and the link stays suspended.
            if queued.is_some() {
                return Ok(());
            }
        }
        self.read_back_and_ready(link, room).await
    }

    /// Reads the copy back as readiness needs it and, when it is, makes the link ready again; a definite difference
    /// degrades it with that code. Answers whether the read was made.
    async fn read_back_and_ready(&self, link: &Watched, room: &str) -> R<()> {
        if !ours_to_restore(link.status, link.reason.as_deref()) {
            return Ok(());
        }
        let readiness = self
            .readiness(link.copy_id, link.copy_public, &link.copy_branch, room)
            .await;
        let seen = link.clone();
        match readiness {
            Readiness::Ready => {
                let ready = self.in_transaction(move |sql| make_ready(sql, &seen, now_ms()))?;
                if ready {
                    console_log!(
                        "{}",
                        json!({ "event": "repository.ready_again", "ws": room, "repository": link.copy_id })
                    );
                }
            }
            Readiness::Mismatch(code) => {
                self.in_transaction(move |sql| degrade_from(sql, &seen, code, now_ms()))?;
            }
            Readiness::CouldNotRead(status) => {
                console_error!(
                    "{}",
                    json!({ "event": "repository.readiness", "ws": room, "by": "restore", "outcome": "unread", "status": status })
                );
            }
        }
        Ok(())
    }

    /// Follows the person's repository's renamed default branch: the merge App makes it on the copy at its last synced
    /// head, the provisioning App makes it the copy's default, and the link records both names. Answers whether it's
    /// done; anything short of that changes nothing and is tried on the next read.
    async fn follow(&self, link: &Watched, branch: &str, room: &str) -> R<bool> {
        let (Some(merge), Some(config), Some(head)) = (
            MergeConfig::from_env(&self.env),
            Config::from_env(&self.env),
            link.last_synced_sha.clone(),
        ) else {
            return Ok(false);
        };
        if link.copy_branch != branch {
            let merger = MergeApp::new(merge);
            let made = merger.follow_branch(link.copy_id, branch, &head).await;
            if !made.revoked {
                console_error!(
                    "{}",
                    json!({ "event": "repository.follow_token_unrevoked", "ws": room })
                );
            }
            match made.answer {
                Ok(RefStep::Holds) => {}
                Ok(RefStep::CommitChanged) => {
                    // A branch of that name is on the copy at another commit: never adopted as its default.
                    let copy = link.copy_id;
                    console_log!(
                        "{}",
                        json!({ "event": "repository.follow_branch", "ws": room, "outcome": "commit_changed" })
                    );
                    self.in_transaction(move |sql| {
                        degrade(sql, copy, DEFAULT_BRANCH_CHANGED, now_ms())
                    })?;
                    return Ok(false);
                }
                Ok(RefStep::Create) | Err(_) => return Ok(false),
            }
            let provider = GitHubApp::new(config);
            let set = provider.set_copy_default_branch(link.copy_id, branch).await;
            if provider.release().await > 0 {
                console_error!(
                    "{}",
                    json!({ "event": "repository.follow_token_unrevoked", "ws": room })
                );
            }
            match set {
                Ok(200) => {}
                Ok(status) => {
                    console_error!(
                        "{}",
                        json!({ "event": "repository.follow_branch", "ws": room, "outcome": "not_set", "status": status })
                    );
                    return Ok(false);
                }
                Err(failure) => {
                    console_error!(
                        "{}",
                        json!({ "event": "repository.follow_branch", "ws": room, "outcome": "not_set", "status": failure.status() })
                    );
                    return Ok(false);
                }
            }
            // The old default branch, no longer protected by the rulesets now, goes too, by the App that made the new one:
            // only while it is exactly at the copy's last synced head, which only Podster's sync put there. Anything else on
            // it is left as it is, for the room's people to see, and logged.
            let dropped = merger
                .drop_old_branch(link.copy_id, &link.copy_branch, &head)
                .await;
            if !dropped.revoked {
                console_error!(
                    "{}",
                    json!({ "event": "repository.follow_token_unrevoked", "ws": room })
                );
            }
            let (outcome, status) = match dropped.answer {
                Ok(true) => ("old_branch_deleted", 0),
                Ok(false) => ("old_branch_kept_moved", 0),
                Err(failure) => ("old_branch_kept_unread", failure.status()),
            };
            console_log!(
                "{}",
                json!({ "event": "repository.follow_branch", "ws": room, "repository": link.copy_id, "outcome": outcome, "status": status })
            );
        }
        let (id, old, new) = (
            link.link_id.clone(),
            link.copy_branch.clone(),
            branch.to_string(),
        );
        let recorded = self.in_transaction(move |sql| {
            exec(
                sql,
                "UPDATE repo_link SET default_branch = ?, updated_at = ? WHERE id = ? AND default_branch = ?",
                vec![new.as_str().into(), now_ms().into(), id.as_str().into(), old.as_str().into()],
            )?;
            exec(
                sql,
                "UPDATE repo_link_source SET upstream_default_branch = ? WHERE link_id = ?",
                vec![new.as_str().into(), id.as_str().into()],
            )?;
            Ok(true)
        })?;
        console_log!(
            "{}",
            json!({ "event": "repository.follow_branch", "ws": room, "repository": link.copy_id, "outcome": "followed" })
        );
        Ok(recorded)
    }

    /// For the sync (slice E6): when `merge-upstream` answered as a divergence, whether the person's repository's default
    /// branch was renamed instead, read now; if it was, the copy follows it and nothing degrades. Answers true when it was
    /// a rename.
    pub(super) async fn sync_found_rename(&self) -> R<bool> {
        let sql = self.state.storage().sql();
        let Some(link) = watched(&sql)? else {
            return Ok(false);
        };
        let room = objects::room_id(&sql).unwrap_or_default();
        let Some((read, _)) = self.read_person_repository(&link, &room).await? else {
            return Ok(false);
        };
        match judge_upstream(&link.facts(), &read, now_ms()) {
            UpstreamVerdict::Follow(branch) => {
                let seen = link.link_id.clone();
                if self.follow(&link, &branch, &room).await? {
                    self.in_transaction(move |sql| checked(sql, &seen, now_ms()))?;
                }
                Ok(true)
            }
            _ => Ok(false),
        }
    }

    /// One step of the copy's retirement, when it's due: its archive, its unarchive and read-back, or its delete.
    async fn retire_pass(&self) -> R<()> {
        let sql = self.state.storage().sql();
        let now = now_ms();
        let Some((copy_id, retiring)) = retirement(&sql)? else {
            return Ok(());
        };
        let step = retire_step(&retiring, now);
        if !matches!(
            step,
            RetireStep::Archive | RetireStep::Unarchive | RetireStep::Delete
        ) {
            return Ok(());
        }
        let Some(config) = Config::from_env(&self.env) else {
            return Ok(());
        };
        let room = objects::room_id(&sql).unwrap_or_default();
        // Provenance at every call: the retirement's own record of the copy the room's request made, kept on its row since
        // the erasure removes the request's, and that request's row while the room still holds it. A delete fails closed:
        // anything missing or different leaves the copy for an operator, and nothing is sent.
        let recorded = rows(
            &sql,
            "SELECT created_repo_id FROM copy_retirement WHERE copy_id = ?",
            vec![copy_id.into()],
        )?
        .first()
        .and_then(|row| row["created_repo_id"].as_i64());
        let request = rows(
            &sql,
            "SELECT q.created_repo_id FROM repo_link l JOIN repo_request_source q ON q.request_id = l.request_id
             WHERE l.provider_repo_id = ?",
            vec![copy_id.into()],
        )?
        .first()
        .map(|row| row["created_repo_id"].as_i64());
        if !may_delete(copy_id, recorded, request) {
            console_error!(
                "{}",
                json!({ "event": "repository.copy_not_ours", "ws": room, "repository": copy_id })
            );
            // Whatever the step: an archive or unarchive refused here would otherwise stay due, and bring the alarm straight
            // back.
            self.in_transaction(move |sql| {
                exec(
                    sql,
                    "UPDATE copy_retirement SET state = 'needs_operator', next_at = NULL, ended_at = ?
                     WHERE copy_id = ? AND state IN ('archiving', 'archived', 'unarchiving')",
                    vec![now_ms().into(), copy_id.into()],
                )
            })?;
            console_error!(
                "{}",
                json!({ "event": "repository.copy_needs_operator", "ws": room, "repository": copy_id, "status": 0 })
            );
            return Ok(());
        }
        let state = retiring.state.name();
        let provider = GitHubApp::new(config);
        let answer = match step {
            RetireStep::Archive => provider.set_copy_archived(copy_id, true).await,
            RetireStep::Unarchive => provider.set_copy_archived(copy_id, false).await,
            _ => provider.delete_copy(copy_id).await,
        };
        if provider.release().await > 0 {
            console_error!(
                "{}",
                json!({ "event": "repository.copy_token_unrevoked", "ws": room, "repository": copy_id })
            );
        }
        let status = match answer {
            Ok(status) => status,
            Err(failure) => failure.status(),
        };
        let word = match step {
            RetireStep::Archive => "archive",
            RetireStep::Unarchive => "unarchive",
            _ => "delete",
        };
        // `404` to a token GitHub minted for it a moment ago: the copy isn't there, so nothing more is owed.
        let gone = status == 404 || (step == RetireStep::Delete && status == 204);
        let done = gone || (status == 200 && step != RetireStep::Delete);
        let recorded: Option<&'static str> = self.in_transaction(move |sql| {
            let now = now_ms();
            let current = rows(
                sql,
                "SELECT state, archive_attempts, delete_attempts FROM copy_retirement WHERE copy_id = ?",
                vec![copy_id.into()],
            )?;
            let Some(current) = current.first() else {
                return Ok(None);
            };
            // Only on the state the call was made for: a restore or a new cause meanwhile decides again.
            if current["state"].as_str() != Some(state) {
                return Ok(None);
            }
            if gone {
                exec(
                    sql,
                    "UPDATE copy_retirement SET state = 'deleted', next_at = NULL, ended_at = ? WHERE copy_id = ?",
                    vec![now.into(), copy_id.into()],
                )?;
                return Ok(Some("deleted"));
            }
            if done {
                return Ok(Some(match step {
                    RetireStep::Archive => {
                        exec(
                            sql,
                            "UPDATE copy_retirement SET state = 'archived', archived_at = ?, archive_attempts = 0, next_at = NULL WHERE copy_id = ?",
                            vec![now.into(), copy_id.into()],
                        )?;
                        "archived"
                    }
                    _ => "unarchived",
                }));
            }
            if step == RetireStep::Delete {
                // The delete's own count: an archive or unarchive that failed before never uses up its tries.
                let attempts = int(&current["delete_attempts"]) + 1;
                if delete_gives_up(attempts) {
                    exec(
                        sql,
                        "UPDATE copy_retirement SET state = 'needs_operator', delete_attempts = ?, next_at = NULL, ended_at = ? WHERE copy_id = ?",
                        vec![attempts.into(), now.into(), copy_id.into()],
                    )?;
                    return Ok(Some("needs_operator"));
                }
                exec(
                    sql,
                    "UPDATE copy_retirement SET delete_attempts = ?, next_at = ? WHERE copy_id = ?",
                    vec![attempts.into(), delete_retry_at(attempts, now).into(), copy_id.into()],
                )?;
                return Ok(Some("retry"));
            }
            let attempts = int(&current["archive_attempts"]) + 1;
            if step == RetireStep::Unarchive && unarchive_gives_up(attempts) {
                // A restored room's copy has no 7 days left to run: archived again it would stay so for ever, so it's left
                // for an operator. Any other is left archived, as it was, and the link suspended: its 7 days run from the
                // first archive.
                if retiring.cause == RetireCause::RoomDeleted {
                    exec(
                        sql,
                        "UPDATE copy_retirement SET state = 'needs_operator', archive_attempts = ?, next_at = NULL, ended_at = ? WHERE copy_id = ?",
                        vec![attempts.into(), now.into(), copy_id.into()],
                    )?;
                    return Ok(Some("needs_operator"));
                }
                exec(
                    sql,
                    "UPDATE copy_retirement SET state = 'archived', archived_at = COALESCE(archived_at, since), archive_attempts = 0, next_at = NULL WHERE copy_id = ?",
                    vec![copy_id.into()],
                )?;
                return Ok(Some("unarchive_given_up"));
            }
            exec(
                sql,
                "UPDATE copy_retirement SET archive_attempts = ?, next_at = ? WHERE copy_id = ?",
                vec![attempts.into(), delete_retry_at(attempts, now).into(), copy_id.into()],
            )?;
            Ok(Some("retry"))
        })?;
        match recorded {
            Some("needs_operator") => console_error!(
                "{}",
                json!({ "event": "repository.copy_needs_operator", "ws": room, "repository": copy_id, "status": status })
            ),
            Some("retry") | Some("unarchive_given_up") => console_error!(
                "{}",
                json!({ "event": "repository.copy_retire", "ws": room, "repository": copy_id, "step": word, "outcome": recorded.unwrap_or_default(), "status": status })
            ),
            Some(outcome) => console_log!(
                "{}",
                json!({ "event": "repository.copy_retire", "ws": room, "repository": copy_id, "step": word, "outcome": outcome })
            ),
            None => {}
        }
        if recorded == Some("unarchived") {
            // Unarchived: read back, and ready again if it's as readiness needs. The retirement ends once the link is no
            // longer suspended; a read-back that couldn't be made is counted with the unarchive's tries, and tried again.
            if let Some(link) = watched(&sql)? {
                self.read_back_and_ready(&link, &room).await?;
            }
            let cause = retiring.cause;
            self.in_transaction(move |sql| {
                let still = rows(
                    sql,
                    "SELECT status FROM repo_link WHERE provider_repo_id = ?",
                    vec![copy_id.into()],
                )?
                .first()
                .is_some_and(|row| row["status"].as_str() == Some("suspended"));
                if !still {
                    return exec(
                        sql,
                        "DELETE FROM copy_retirement WHERE copy_id = ? AND state = 'unarchiving'",
                        vec![copy_id.into()],
                    );
                }
                let attempts = rows(
                    sql,
                    "SELECT archive_attempts FROM copy_retirement WHERE copy_id = ? AND state = 'unarchiving'",
                    vec![copy_id.into()],
                )?
                .first()
                .map_or(0, |row| int(&row["archive_attempts"]))
                    + 1;
                if unarchive_gives_up(attempts) && cause == RetireCause::RoomDeleted {
                    // A restored room's copy: archived again it would stay so for ever, so it's left for an operator.
                    return exec(
                        sql,
                        "UPDATE copy_retirement SET state = 'needs_operator', archive_attempts = ?, next_at = NULL, ended_at = ?
                         WHERE copy_id = ? AND state = 'unarchiving'",
                        vec![attempts.into(), now_ms().into(), copy_id.into()],
                    );
                }
                if unarchive_gives_up(attempts) {
                    // The copy is unarchived on GitHub now, so it's archived again, as the link is still suspended.
                    return exec(
                        sql,
                        "UPDATE copy_retirement SET state = 'archiving', archived_at = NULL, archive_attempts = 0, next_at = NULL
                         WHERE copy_id = ? AND state = 'unarchiving'",
                        vec![copy_id.into()],
                    );
                }
                exec(
                    sql,
                    "UPDATE copy_retirement SET archive_attempts = ?, next_at = ? WHERE copy_id = ? AND state = 'unarchiving'",
                    vec![attempts.into(), (now_ms() + HOUR_MS).into(), copy_id.into()],
                )
            })?;
        }
        Ok(())
    }

    /// Clears the upstream's IDs from the link's row in D1's `repo_room_index`, once the room is deleted or the copy has
    /// ended. Only this room's row is touched. Everything it needs is on the retirement's row and the room's own ID, so it
    /// still works after the room's erasure.
    async fn unroute_pass(&self) -> R<()> {
        let sql = self.state.storage().sql();
        let Some(copy_id) = unroute_owed(&sql)? else {
            return Ok(());
        };
        let room = objects::room_id(&sql)?;
        let db = self.env.d1("DB")?;
        db.prepare("UPDATE repo_room_index SET upstream_repo_id = NULL, upstream_installation_id = NULL WHERE provider = 'github' AND provider_repo_id = ? AND workspace_id = ?")
            .bind(&[JsValue::from_f64(copy_id as f64), room.as_str().into()])?
            .run()
            .await?;
        self.in_transaction(move |sql| {
            exec(
                sql,
                "UPDATE copy_retirement SET unrouted_at = ? WHERE copy_id = ?",
                vec![now_ms().into(), copy_id.into()],
            )
        })?;
        console_log!(
            "{}",
            json!({ "event": "repository.unrouted", "ws": room, "repository": copy_id })
        );
        Ok(())
    }
}
