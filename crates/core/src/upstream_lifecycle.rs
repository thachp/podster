//! What happens to a room's link to a person's own GitHub repository, and to Podster's working copy of it, when the
//! repository changes on GitHub or the room is deleted (issue 741, EXISTING-REPO.md section 7, which is proposed; slice
//! E8). No I/O.
//!
//! The room's job lives in the API: once a day it reads the person's repository again by its ID, with a token from the
//! upstream App's installation, and a send or a read of a sent pull request reports what it ran into. What that read
//! means for the link is decided here ([`judge_upstream`]), as is what becomes of the copy ([`retire_step`]):
//!
//! - **Access lost, or the repository gone** (gone takes two looks a minute apart, as `crate::provisioning::gone_look`):
//!   the link is `suspended` and the copy archived at once, then deleted 7 days after it was archived unless access
//!   comes back first (question 6, decided by the architect on 2026-11-30). Back in time, the copy is unarchived, read
//!   back as readiness needs, and the link is `ready` again.
//! - **Archived**, or its **visibility changed**: the link is `degraded`, `upstream_archived` or `network_changed`.
//!   Unarchiving it restores the link; a visibility change never does by itself, since GitHub detaches forks in ways
//!   nobody has checked.
//! - **Its default branch renamed**: the copy follows it ([`judge_upstream`]'s `Follow`).
//! - **The room deleted** (decision 276): the link is `suspended`, `room_deleted`, the copy archived, and deleted once the
//!   room's 7 days have ended and its content is erased; restored with the room before then.
//!
//! Podster deletes only a copy its own request's accepted fork recorded ([`may_retire`]), never writes to, archives or
//! deletes the person's repository, and never closes their pull requests. A delete that keeps failing stops after
//! [`MAX_COPY_DELETE_ATTEMPTS`] and is left for an operator.
use crate::repositories::LinkStatus;
use crate::upstream_send::{UPSTREAM_ACCESS_LOST, UPSTREAM_ARCHIVED, UPSTREAM_GONE};

/// The reason a link is suspended with when its room is deleted.
pub const ROOM_DELETED: &str = "room_deleted";
/// The reason a link is degraded with when the person's repository's visibility isn't what the link recorded.
pub const NETWORK_CHANGED: &str = "network_changed";
/// How long a copy is kept after it was archived, or after its room was deleted: 7 days, as a deleted room's content is
/// (decision 276's approved wording, extended to copies by question 6).
pub const COPY_KEPT_MS: i64 = 7 * 24 * 60 * 60 * 1000;
/// How long after a read of the person's repository the next daily one is due.
pub const UPSTREAM_READ_INTERVAL_MS: i64 = 24 * 60 * 60 * 1000;
/// How long after a read that couldn't be made the next is tried.
pub const UPSTREAM_READ_RETRY_MS: i64 = 60 * 60 * 1000;
/// How many times a copy's delete is tried before it's left for an operator, each after the wait a retry of setup takes:
/// a minute doubling to an hour, so about a working day in all. A `403` that never changes stops here, rather than
/// trying every hour for ever.
pub const MAX_COPY_DELETE_ATTEMPTS: i64 = 12;
/// How many times a copy's unarchive, with the read-back after it, is tried in a row before the copy is left archived and
/// the link suspended, as it was. Counted apart from the delete's tries, so an unarchive that keeps failing never uses
/// up the delete's.
pub const MAX_COPY_UNARCHIVE_ATTEMPTS: i64 = 12;

/// What the day's read of the person's repository came to, as the room's job hands it over.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum UpstreamRead {
    /// The installation is gone or suspended, or no longer reaches the repository.
    AccessLost,
    /// A token was minted for it a moment ago, and GitHub then said it isn't there.
    Gone,
    /// Read, by its ID.
    Present {
        repo_id: i64,
        archived: bool,
        private: bool,
        default_branch: String,
    },
    /// No answer to go on: the next read tries again.
    Unknown,
}

/// The link, as the room holds it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LinkFacts<'a> {
    pub status: LinkStatus,
    pub reason: Option<&'a str>,
    pub upstream_id: i64,
    pub upstream_private: bool,
    pub upstream_default_branch: &'a str,
    /// When the repository was first seen gone, if a second look is owed.
    pub gone_seen_at: Option<i64>,
}

/// What a read means for the link.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum UpstreamVerdict {
    /// Nothing changes: the read couldn't be made, or the link is already as the read says.
    Unchanged,
    /// The repository answered gone for the first time: record when, and look again in a minute.
    GoneFirstSeen,
    /// Seen gone again too soon after the first: wait for a later look.
    GoneTooSoon,
    /// The link is suspended with this reason, its agents' tokens revoked, and the copy archived.
    Suspend(&'static str),
    /// The link, while ready, is degraded with this reason.
    Degrade(&'static str),
    /// What suspended or degraded the link is over: the copy is unarchived if it was archived, read back, and the link is
    /// ready again.
    Restore,
    /// The repository's default branch is now this one: the copy follows it.
    Follow(String),
    /// Exactly as the link recorded it.
    Fine,
}

/// Whether the link stands suspended or degraded by something this module can see end on GitHub.
pub fn restorable(status: LinkStatus, reason: Option<&str>) -> bool {
    match status {
        LinkStatus::Suspended => matches!(reason, Some(UPSTREAM_ACCESS_LOST | UPSTREAM_GONE)),
        LinkStatus::Degraded => reason == Some(UPSTREAM_ARCHIVED),
        LinkStatus::Ready => false,
    }
}

/// Whether the day's read is made for a link in this state: any link of `upstream` source but one suspended for another
/// cause than its repository (its room deleted, or an operator's takedown).
pub fn read_applies(status: LinkStatus, reason: Option<&str>) -> bool {
    status != LinkStatus::Suspended || restorable(status, reason)
}

/// What a read of the person's repository means for the link (section 7's table). In order: access lost, then gone (two
/// looks a minute apart), then a read naming another repository, which is access lost too, since only the ID identifies
/// it; then a visibility that isn't the link's, then archived; then the end of whatever suspended or degraded it; then a
/// renamed default branch. A rename or transfer that still resolves by its ID is nothing.
pub fn judge_upstream(link: &LinkFacts, read: &UpstreamRead, now: i64) -> UpstreamVerdict {
    use crate::provisioning::{gone_look, GoneLook};
    let suspended = link.status == LinkStatus::Suspended;
    // A suspension this module didn't make (an operator's, or the room's deletion) is never touched by a read.
    if !read_applies(link.status, link.reason) {
        return UpstreamVerdict::Unchanged;
    }
    let suspend = |code: &'static str| {
        if suspended {
            UpstreamVerdict::Unchanged
        } else {
            UpstreamVerdict::Suspend(code)
        }
    };
    let (repo_id, archived, private, branch) = match read {
        UpstreamRead::Unknown => return UpstreamVerdict::Unchanged,
        UpstreamRead::AccessLost => return suspend(UPSTREAM_ACCESS_LOST),
        UpstreamRead::Gone => {
            return match gone_look(link.gone_seen_at, now) {
                GoneLook::FirstSeen if !suspended => UpstreamVerdict::GoneFirstSeen,
                GoneLook::TooSoon if !suspended => UpstreamVerdict::GoneTooSoon,
                _ => suspend(UPSTREAM_GONE),
            }
        }
        UpstreamRead::Present {
            repo_id,
            archived,
            private,
            default_branch,
        } => (*repo_id, *archived, *private, default_branch),
    };
    if repo_id != link.upstream_id {
        return suspend(UPSTREAM_ACCESS_LOST);
    }
    let degrade = |code: &'static str| {
        if link.status == LinkStatus::Ready {
            UpstreamVerdict::Degrade(code)
        } else {
            UpstreamVerdict::Unchanged
        }
    };
    if private != link.upstream_private {
        // Only from ready: a copy archived or degraded already stays as it is, and is never restored past this.
        return if suspended {
            UpstreamVerdict::Unchanged
        } else {
            degrade(NETWORK_CHANGED)
        };
    }
    if archived {
        // Still archived: a link degraded for it stays degraded, and one suspended stays suspended until access is back
        // with the repository unarchived.
        let already = link.status == LinkStatus::Degraded && link.reason == Some(UPSTREAM_ARCHIVED);
        return if already || suspended {
            UpstreamVerdict::Unchanged
        } else {
            degrade(UPSTREAM_ARCHIVED)
        };
    }
    if restorable(link.status, link.reason) {
        return UpstreamVerdict::Restore;
    }
    if branch != link.upstream_default_branch && link.status != LinkStatus::Suspended {
        return UpstreamVerdict::Follow(branch.clone());
    }
    UpstreamVerdict::Fine
}

/// When the next daily read of the person's repository is due: a day after the last read that was made, the link's
/// creation standing in for the first; an hour after an attempt that wasn't; and a minute after a first sighting of it
/// gone, for the second look.
pub fn upstream_read_due_at(
    checked_at: Option<i64>,
    linked_at: i64,
    last_attempt_at: Option<i64>,
    gone_seen_at: Option<i64>,
) -> i64 {
    let retry = last_attempt_at.map_or(i64::MIN, |at| at.saturating_add(UPSTREAM_READ_RETRY_MS));
    if let Some(seen) = gone_seen_at {
        let confirm = seen.saturating_add(crate::provisioning::GONE_CONFIRM_MS);
        return confirm.max(last_attempt_at.map_or(i64::MIN, |at| {
            at.saturating_add(crate::provisioning::GONE_CONFIRM_MS)
        }));
    }
    checked_at
        .unwrap_or(linked_at)
        .saturating_add(UPSTREAM_READ_INTERVAL_MS)
        .max(retry)
}

/// Why a copy is being retired.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RetireCause {
    AccessLost,
    Gone,
    RoomDeleted,
}

impl RetireCause {
    pub fn name(self) -> &'static str {
        match self {
            RetireCause::AccessLost => UPSTREAM_ACCESS_LOST,
            RetireCause::Gone => UPSTREAM_GONE,
            RetireCause::RoomDeleted => ROOM_DELETED,
        }
    }

    pub fn from_name(name: &str) -> Option<RetireCause> {
        [
            RetireCause::AccessLost,
            RetireCause::Gone,
            RetireCause::RoomDeleted,
        ]
        .into_iter()
        .find(|cause| cause.name() == name)
    }
}

/// Where a copy's retirement stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RetireState {
    /// Owed its archive.
    Archiving,
    /// Archived, and waiting out its 7 days.
    Archived,
    /// Access came back, or the room was restored: owed its unarchive, then a read-back before the link is ready.
    Unarchiving,
    /// GitHub said it's gone. Final.
    Deleted,
    /// Its delete failed [`MAX_COPY_DELETE_ATTEMPTS`] times: left for an operator. Final for the room's job.
    NeedsOperator,
}

impl RetireState {
    pub fn name(self) -> &'static str {
        match self {
            RetireState::Archiving => "archiving",
            RetireState::Archived => "archived",
            RetireState::Unarchiving => "unarchiving",
            RetireState::Deleted => "deleted",
            RetireState::NeedsOperator => "needs_operator",
        }
    }

    pub fn from_name(name: &str) -> Option<RetireState> {
        [
            RetireState::Archiving,
            RetireState::Archived,
            RetireState::Unarchiving,
            RetireState::Deleted,
            RetireState::NeedsOperator,
        ]
        .into_iter()
        .find(|state| state.name() == name)
    }
}

/// A copy's retirement, as the room holds it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Retirement {
    pub cause: RetireCause,
    pub state: RetireState,
    /// When the cause was recorded.
    pub since: i64,
    pub archived_at: Option<i64>,
    /// Not before this, after a call that wasn't done.
    pub next_at: Option<i64>,
    /// For [`RetireCause::RoomDeleted`]: whether the room's content has been erased, which ends its 7 days for good.
    pub room_erased: bool,
    /// Whether the room is deleted now: a deleted room's copy is never unarchived, whatever the cause.
    pub room_deleted: bool,
}

/// What the room's job does next for a copy being retired.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RetireStep {
    Archive,
    Unarchive,
    Delete,
    /// Nothing until then.
    WaitUntil(i64),
    /// Nothing is owed: deleted, or left for an operator.
    Done,
}

/// When the copy is deleted: 7 days after it was archived, or after its cause was recorded if no archive was confirmed.
/// A deleted room's copy goes when the room's 7 days end, once its content is erased, so a restore can never find its
/// copy gone: [`retire_step`] waits for that, and this says when the 7 days from its archive end.
pub fn copy_delete_at(retirement: &Retirement) -> Option<i64> {
    match retirement.state {
        RetireState::Deleted | RetireState::NeedsOperator | RetireState::Unarchiving => None,
        RetireState::Archiving | RetireState::Archived => Some(
            retirement
                .archived_at
                .unwrap_or(retirement.since)
                .saturating_add(COPY_KEPT_MS),
        ),
    }
}

/// The next step for a copy being retired, at `now`.
pub fn retire_step(retirement: &Retirement, now: i64) -> RetireStep {
    let not_before = retirement.next_at.unwrap_or(i64::MIN);
    let at = |step: RetireStep| {
        if not_before > now {
            RetireStep::WaitUntil(not_before)
        } else {
            step
        }
    };
    match retirement.state {
        RetireState::Deleted | RetireState::NeedsOperator => RetireStep::Done,
        RetireState::Unarchiving if retirement.room_deleted => RetireStep::Done,
        RetireState::Unarchiving => at(RetireStep::Unarchive),
        RetireState::Archiving | RetireState::Archived => {
            let due = match retirement.cause {
                // The room's erasure is the end of its 7 days.
                RetireCause::RoomDeleted => retirement.room_erased,
                _ => copy_delete_at(retirement).is_some_and(|at| at <= now),
            };
            if due {
                at(RetireStep::Delete)
            } else if retirement.state == RetireState::Archiving {
                at(RetireStep::Archive)
            } else if retirement.cause == RetireCause::RoomDeleted {
                // Its time is the room's erasure, which the room's own alarm brings: nothing to wait for here.
                RetireStep::Done
            } else {
                RetireStep::WaitUntil(
                    copy_delete_at(retirement)
                        .unwrap_or(i64::MAX)
                        .max(not_before),
                )
            }
        }
    }
}

/// Whether a delete that wasn't done, on its `attempts`th try, gives up and leaves the copy for an operator.
pub fn delete_gives_up(attempts: i64) -> bool {
    attempts >= MAX_COPY_DELETE_ATTEMPTS
}

/// Whether the room may archive, unarchive or delete this repository: only the copy its own request's accepted fork
/// recorded (`created`, slice E5's provenance, the architect's ruling of 2026-12-01 on PR 809), and only while the link
/// names that same one.
pub fn may_retire(link_repo_id: i64, created: Option<i64>) -> bool {
    link_repo_id > 0 && created == Some(link_repo_id)
}

/// Whether an unarchive that wasn't done, on its `attempts`th try, gives up and leaves the copy archived.
pub fn unarchive_gives_up(attempts: i64) -> bool {
    attempts >= MAX_COPY_UNARCHIVE_ATTEMPTS
}

/// Whether a delete of `copy_id` may be sent, at the moment it would be (the security review of PR 823): only when the
/// retirement's own record of the created copy names exactly it, and, while the room still holds its request's row
/// (`request_created`, `None` once the room's erasure has removed it), that row names exactly it too. Anything missing
/// or different fails closed: nothing is deleted, and the copy is left for an operator.
pub fn may_delete(
    copy_id: i64,
    recorded: Option<i64>,
    request_created: Option<Option<i64>>,
) -> bool {
    may_retire(copy_id, recorded) && request_created.is_none_or(|created| created == Some(copy_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: i64 = 60 * 1000;

    fn link(status: LinkStatus, reason: Option<&'static str>) -> LinkFacts<'static> {
        LinkFacts {
            status,
            reason,
            upstream_id: 42,
            upstream_private: false,
            upstream_default_branch: "main",
            gone_seen_at: None,
        }
    }

    fn present(archived: bool, private: bool, branch: &str) -> UpstreamRead {
        UpstreamRead::Present {
            repo_id: 42,
            archived,
            private,
            default_branch: branch.into(),
        }
    }

    #[test]
    fn each_row_of_the_table() {
        let ready = link(LinkStatus::Ready, None);
        assert_eq!(
            judge_upstream(&ready, &UpstreamRead::AccessLost, 0),
            UpstreamVerdict::Suspend(UPSTREAM_ACCESS_LOST)
        );
        assert_eq!(
            judge_upstream(&ready, &UpstreamRead::Gone, 0),
            UpstreamVerdict::GoneFirstSeen
        );
        let seen = LinkFacts {
            gone_seen_at: Some(0),
            ..ready
        };
        assert_eq!(
            judge_upstream(&seen, &UpstreamRead::Gone, 10_000),
            UpstreamVerdict::GoneTooSoon
        );
        assert_eq!(
            judge_upstream(&seen, &UpstreamRead::Gone, MIN),
            UpstreamVerdict::Suspend(UPSTREAM_GONE)
        );
        assert_eq!(
            judge_upstream(&ready, &present(true, false, "main"), 0),
            UpstreamVerdict::Degrade(UPSTREAM_ARCHIVED)
        );
        assert_eq!(
            judge_upstream(&ready, &present(false, true, "main"), 0),
            UpstreamVerdict::Degrade(NETWORK_CHANGED)
        );
        assert_eq!(
            judge_upstream(&ready, &present(false, false, "trunk"), 0),
            UpstreamVerdict::Follow("trunk".into())
        );
        assert_eq!(
            judge_upstream(&ready, &present(false, false, "main"), 0),
            UpstreamVerdict::Fine
        );
        // Renamed or transferred, by its ID: nothing. Another ID is access lost.
        let other = UpstreamRead::Present {
            repo_id: 43,
            archived: false,
            private: false,
            default_branch: "main".into(),
        };
        assert_eq!(
            judge_upstream(&ready, &other, 0),
            UpstreamVerdict::Suspend(UPSTREAM_ACCESS_LOST)
        );
        assert_eq!(
            judge_upstream(&ready, &UpstreamRead::Unknown, 0),
            UpstreamVerdict::Unchanged
        );
    }

    #[test]
    fn what_ended_is_restored_and_nothing_else() {
        for reason in [UPSTREAM_ACCESS_LOST, UPSTREAM_GONE] {
            let lost = link(LinkStatus::Suspended, Some(reason));
            assert_eq!(
                judge_upstream(&lost, &present(false, false, "main"), 0),
                UpstreamVerdict::Restore
            );
            // Still archived upstream: stays suspended. Still lost: unchanged.
            assert_eq!(
                judge_upstream(&lost, &present(true, false, "main"), 0),
                UpstreamVerdict::Unchanged
            );
            assert_eq!(
                judge_upstream(&lost, &UpstreamRead::AccessLost, 0),
                UpstreamVerdict::Unchanged
            );
        }
        let archived = link(LinkStatus::Degraded, Some(UPSTREAM_ARCHIVED));
        assert_eq!(
            judge_upstream(&archived, &present(false, false, "main"), 0),
            UpstreamVerdict::Restore
        );
        assert_eq!(
            judge_upstream(&archived, &present(true, false, "main"), 0),
            UpstreamVerdict::Unchanged
        );
        // Degraded for anything else: a visibility change or a copy's drift is never restored by a read upstream, though
        // access lost still suspends it.
        for reason in [NETWORK_CHANGED, "sync_diverged", "ruleset_missing"] {
            let degraded = link(LinkStatus::Degraded, Some(reason));
            assert_eq!(
                judge_upstream(&degraded, &present(false, false, "main"), 0),
                UpstreamVerdict::Fine
            );
            assert_eq!(
                judge_upstream(&degraded, &UpstreamRead::AccessLost, 0),
                UpstreamVerdict::Suspend(UPSTREAM_ACCESS_LOST)
            );
        }
        // A room deleted, or an operator's takedown: never read, never touched.
        for reason in [Some(ROOM_DELETED), None, Some("takedown")] {
            let held = link(LinkStatus::Suspended, reason);
            assert!(!read_applies(held.status, held.reason));
            assert_eq!(
                judge_upstream(&held, &present(false, false, "main"), 0),
                UpstreamVerdict::Unchanged
            );
        }
    }

    #[test]
    fn the_daily_read_and_the_second_look() {
        let day = UPSTREAM_READ_INTERVAL_MS;
        assert_eq!(upstream_read_due_at(None, 100, None, None), 100 + day);
        assert_eq!(upstream_read_due_at(Some(500), 100, None, None), 500 + day);
        assert_eq!(
            upstream_read_due_at(Some(0), 0, Some(day), None),
            day + UPSTREAM_READ_RETRY_MS
        );
        assert_eq!(
            upstream_read_due_at(Some(0), 0, Some(10), Some(10)),
            10 + MIN
        );
    }

    fn retiring(cause: RetireCause, state: RetireState) -> Retirement {
        Retirement {
            cause,
            state,
            since: 1_000,
            archived_at: None,
            next_at: None,
            room_erased: false,
            room_deleted: false,
        }
    }

    #[test]
    fn a_copy_is_archived_at_once_and_deleted_seven_days_on() {
        let lost = retiring(RetireCause::AccessLost, RetireState::Archiving);
        assert_eq!(retire_step(&lost, 1_000), RetireStep::Archive);
        let archived = Retirement {
            state: RetireState::Archived,
            archived_at: Some(2_000),
            ..lost
        };
        assert_eq!(
            retire_step(&archived, 3_000),
            RetireStep::WaitUntil(2_000 + COPY_KEPT_MS)
        );
        assert_eq!(
            retire_step(&archived, 2_000 + COPY_KEPT_MS),
            RetireStep::Delete
        );
        // An archive that never went through still ends in the delete, 7 days after the cause.
        assert_eq!(retire_step(&lost, 1_000 + COPY_KEPT_MS), RetireStep::Delete);
        // A wait after a failure holds every step.
        let held = Retirement {
            next_at: Some(5_000),
            ..lost
        };
        assert_eq!(retire_step(&held, 4_000), RetireStep::WaitUntil(5_000));
        for done in [RetireState::Deleted, RetireState::NeedsOperator] {
            assert_eq!(
                retire_step(&retiring(RetireCause::Gone, done), i64::MAX),
                RetireStep::Done
            );
        }
        assert_eq!(
            retire_step(
                &retiring(RetireCause::AccessLost, RetireState::Unarchiving),
                0
            ),
            RetireStep::Unarchive
        );
    }

    #[test]
    fn a_deleted_rooms_copy_waits_for_the_erasure() {
        let room = Retirement {
            state: RetireState::Archived,
            archived_at: Some(1_000),
            ..retiring(RetireCause::RoomDeleted, RetireState::Archived)
        };
        assert_eq!(retire_step(&room, i64::MAX / 2), RetireStep::Done);
        let erased = Retirement {
            room_erased: true,
            ..room
        };
        // Erased is the end of the room's 7 days, whenever the archive was.
        assert_eq!(retire_step(&erased, 2_000), RetireStep::Delete);
        assert_eq!(
            retire_step(
                &retiring(RetireCause::RoomDeleted, RetireState::Archiving),
                1_000
            ),
            RetireStep::Archive
        );
    }

    #[test]
    fn deletes_are_capped_and_only_ever_of_the_copy_made() {
        assert!(!delete_gives_up(MAX_COPY_DELETE_ATTEMPTS - 1));
        assert!(delete_gives_up(MAX_COPY_DELETE_ATTEMPTS));
        assert!(may_delete(7, Some(7), None));
        assert!(may_delete(7, Some(7), Some(Some(7))));
        assert!(!may_delete(7, None, None));
        assert!(!may_delete(7, Some(8), None));
        assert!(!may_delete(7, Some(7), Some(None)));
        assert!(!may_delete(7, Some(7), Some(Some(8))));
        assert!(!unarchive_gives_up(MAX_COPY_UNARCHIVE_ATTEMPTS - 1));
        assert!(unarchive_gives_up(MAX_COPY_UNARCHIVE_ATTEMPTS));
        // A deleted room's copy is never unarchived.
        let deleted = Retirement {
            room_deleted: true,
            ..retiring(RetireCause::AccessLost, RetireState::Unarchiving)
        };
        assert_eq!(retire_step(&deleted, 0), RetireStep::Done);
        assert!(may_retire(7, Some(7)));
        assert!(!may_retire(7, Some(8)));
        assert!(!may_retire(7, None));
        assert!(!may_retire(0, Some(0)));
        for cause in [
            RetireCause::AccessLost,
            RetireCause::Gone,
            RetireCause::RoomDeleted,
        ] {
            assert_eq!(RetireCause::from_name(cause.name()), Some(cause));
        }
        for state in [
            RetireState::Archiving,
            RetireState::Archived,
            RetireState::Unarchiving,
            RetireState::Deleted,
            RetireState::NeedsOperator,
        ] {
            assert_eq!(RetireState::from_name(state.name()), Some(state));
        }
    }
}
