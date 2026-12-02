//! Keeping a working copy's default branch up to date with the person's own repository (issue 741, EXISTING-REPO.md
//! section 4, which is proposed; slice E6). No I/O.
//!
//! The room's job lives in the API: the merge App, the one actor the copy's rules let update its default branch, calls
//! GitHub's `merge-upstream` on it with a token narrowed to the copy and to Contents write, then reads the branch's head.
//! What that answer means, when a sync is due, and which commit an accepted task's work starts from are decided here.
//!
//! - **Only a fast-forward, or nothing to do, is a sync.** Because nothing but the merge App writes the copy's default
//!   branch, a sync is always a fast-forward. A `200` naming any other kind of merge means the branch has diverged, which
//!   shouldn't happen: the link degrades `sync_diverged`, and Podster never force-updates. A `200` with GitHub's
//!   `merge_type: "merge"` means GitHub has already written a merge commit to the copy by then, which nothing here undoes.
//! - **A refusal isn't a divergence.** After a `409` or a `422`, the merge App compares the copy's default branch with
//!   the upstream's. When the copy's is behind or level, a fast-forward was possible and something refused it, such as a
//!   rule on the copy that doesn't let the merge App through (E10's finding on staging, 2026-12-02): the link degrades
//!   `sync_refused`. Only a compare that shows the copy holding commits the upstream doesn't, or no compare to go on,
//!   degrades it `sync_diverged`.
//! - **A sync that can't be made blocks nothing.** No answer, a server's error, a rate limit or a refusal changes nothing
//!   about the link, and an accepted task starts from the last synced head.
//! - **When it runs.** For an accepted task on the link that has no base yet, at once; otherwise once a day after the last
//!   sync, the fork counting as the first, and never sooner than [`SYNC_RETRY_MS`] after an attempt that recorded no head.

/// How long after the last sync the daily one is due.
pub const SYNC_INTERVAL_MS: i64 = 24 * 60 * 60 * 1000;
/// How long after an attempt the next is tried, when the attempt recorded no head.
pub const SYNC_RETRY_MS: i64 = 60 * 60 * 1000;
/// The reason a link degrades with when its copy's default branch isn't a fast-forward of the upstream's.
pub const SYNC_DIVERGED: &str = "sync_diverged";
/// The reason a link degrades with when a fast-forward was possible and GitHub refused it.
pub const SYNC_REFUSED: &str = "sync_refused";

/// What GitHub's answer to `merge-upstream` comes to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SyncAnswer {
    /// `fast-forward`, or `none` when the copy already held the upstream's head.
    Current,
    /// The copy's default branch isn't a fast-forward of the upstream's.
    Diverged,
    /// A fast-forward was possible, and GitHub refused it.
    Refused,
    /// No answer to go on: nothing about the link changes.
    NotMade,
}

/// Whether the call's status asks for a compare of the two branches before it is read: a `409` or a `422`.
pub fn needs_compare(status: Option<u16>) -> bool {
    matches!(status, Some(409 | 422))
}

/// Reads the call's status and, for a `200`, its `merge_type`; and, after a `409` or a `422`, `compared`: GitHub's
/// `status` for a compare with the copy's default branch as the base and the upstream's as the head, or `None` when there
/// was none to go on. `None` for the status is no answer at all, or a rate limit. A `200` whose kind of merge can't be
/// read says nothing definite, so it is `NotMade`.
pub fn classify_sync(
    status: Option<u16>,
    merge_type: Option<&str>,
    compared: Option<&str>,
) -> SyncAnswer {
    match (status, merge_type) {
        (Some(200), Some("fast-forward" | "none")) => SyncAnswer::Current,
        // Any other kind of merge, `merge` above all, means GitHub has already written a merge commit to the copy's default
        // branch by the time this is read: the copy has diverged and nothing here undoes it. Podster never force-updates.
        (Some(200), Some(_)) => SyncAnswer::Diverged,
        // The upstream's branch `ahead` of the copy's, or level with it, is a fast-forward GitHub refused. `behind` or
        // `diverged` is the copy holding commits the upstream doesn't; and with no compare, it is read as before.
        (Some(409 | 422), _) => match compared {
            Some("ahead" | "identical") => SyncAnswer::Refused,
            _ => SyncAnswer::Diverged,
        },
        _ => SyncAnswer::NotMade,
    }
}

/// The reason the link degrades with after this answer, if it does.
pub fn degrades_with(answer: SyncAnswer) -> Option<&'static str> {
    match answer {
        SyncAnswer::Diverged => Some(SYNC_DIVERGED),
        SyncAnswer::Refused => Some(SYNC_REFUSED),
        SyncAnswer::Current | SyncAnswer::NotMade => None,
    }
}

/// The head to record as the link's last sync: only after a sync, and only a commit ID read back from the branch.
pub fn synced_head(answer: SyncAnswer, head: Option<&str>) -> Option<&str> {
    match answer {
        SyncAnswer::Current => head.filter(|sha| crate::repositories::valid_commit_sha(sha)),
        SyncAnswer::Diverged | SyncAnswer::Refused | SyncAnswer::NotMade => None,
    }
}

/// The base an accepted task's work starts from: the head this sync recorded, or else the last synced head, since a sync
/// that can't be made doesn't block the task. `None` when the link has never recorded one: the task waits for a sync.
pub fn task_base<'a>(recorded: Option<&'a str>, last_synced: Option<&'a str>) -> Option<&'a str> {
    recorded
        .or(last_synced)
        .filter(|sha| crate::repositories::valid_commit_sha(sha))
}

/// What the room knows of its ready upstream link, for when its next sync is due.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SyncState {
    /// When the copy's head was last recorded: by the fork, or a sync.
    pub synced_at: Option<i64>,
    /// When the link was made, standing in for a sync before any is recorded.
    pub linked_at: i64,
    /// The most recent attempt within the hour, whatever came of it.
    pub last_attempt_at: Option<i64>,
    /// Whether an accepted task on the link has no base yet.
    pub bases_owed: bool,
}

/// When the next sync is due. An accepted task owed a base is due at once while the link has a head to fall back on, so
/// a pass always records its base; without one, it waits [`SYNC_RETRY_MS`] after the last attempt, as the daily one does.
pub fn sync_due_at(state: SyncState) -> i64 {
    let retry = state
        .last_attempt_at
        .map_or(i64::MIN, |at| at.saturating_add(SYNC_RETRY_MS));
    let daily = state
        .synced_at
        .unwrap_or(state.linked_at)
        .saturating_add(SYNC_INTERVAL_MS)
        .max(retry);
    match (state.bases_owed, state.synced_at) {
        (true, Some(_)) => i64::MIN,
        (true, None) => retry.min(daily),
        (false, _) => daily,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    #[test]
    fn only_a_fast_forward_or_nothing_to_do_is_a_sync() {
        assert_eq!(
            classify_sync(Some(200), Some("fast-forward"), None),
            SyncAnswer::Current
        );
        assert_eq!(
            classify_sync(Some(200), Some("none"), None),
            SyncAnswer::Current
        );
        assert_eq!(
            classify_sync(Some(200), Some("merge"), None),
            SyncAnswer::Diverged
        );
        // A compare never turns a merge GitHub made into anything else.
        assert_eq!(
            classify_sync(Some(200), Some("merge"), Some("ahead")),
            SyncAnswer::Diverged
        );
        assert_eq!(classify_sync(Some(409), None, None), SyncAnswer::Diverged);
        assert_eq!(classify_sync(Some(422), None, None), SyncAnswer::Diverged);
        for status in [
            None,
            Some(200),
            Some(201),
            Some(403),
            Some(404),
            Some(500),
            Some(502),
        ] {
            assert!(!needs_compare(status));
            if status == Some(200) {
                assert_eq!(classify_sync(status, None, None), SyncAnswer::NotMade);
                continue;
            }
            assert_eq!(
                classify_sync(status, Some("fast-forward"), Some("ahead")),
                SyncAnswer::NotMade,
                "{status:?}"
            );
        }
    }

    #[test]
    fn a_refused_fast_forward_is_told_from_a_divergence_by_the_compare() {
        for status in [Some(409), Some(422)] {
            assert!(needs_compare(status));
            // The upstream ahead of the copy, or level with it: a fast-forward was possible, and it was refused.
            for compared in ["ahead", "identical"] {
                assert_eq!(
                    classify_sync(status, None, Some(compared)),
                    SyncAnswer::Refused,
                    "{status:?} {compared}"
                );
            }
            // The copy holding commits the upstream doesn't, or anything else, is a divergence, as before.
            for compared in [Some("behind"), Some("diverged"), Some("other"), None] {
                assert_eq!(
                    classify_sync(status, None, compared),
                    SyncAnswer::Diverged,
                    "{status:?} {compared:?}"
                );
            }
        }
    }

    #[test]
    fn only_divergence_or_a_refusal_degrades() {
        assert_eq!(degrades_with(SyncAnswer::Diverged), Some("sync_diverged"));
        assert_eq!(degrades_with(SyncAnswer::Refused), Some("sync_refused"));
        assert_eq!(degrades_with(SyncAnswer::Current), None);
        assert_eq!(degrades_with(SyncAnswer::NotMade), None);
    }

    #[test]
    fn a_head_is_recorded_only_after_a_sync_and_only_as_a_commit_id() {
        assert_eq!(synced_head(SyncAnswer::Current, Some(A)), Some(A));
        assert_eq!(synced_head(SyncAnswer::Current, Some("main")), None);
        assert_eq!(synced_head(SyncAnswer::Current, None), None);
        assert_eq!(synced_head(SyncAnswer::Diverged, Some(A)), None);
        assert_eq!(synced_head(SyncAnswer::Refused, Some(A)), None);
        assert_eq!(synced_head(SyncAnswer::NotMade, Some(A)), None);
    }

    #[test]
    fn a_task_starts_from_the_new_head_or_else_the_last_one() {
        assert_eq!(task_base(Some(B), Some(A)), Some(B));
        assert_eq!(task_base(None, Some(A)), Some(A));
        assert_eq!(task_base(None, None), None);
        assert_eq!(task_base(None, Some("not-a-sha")), None);
    }

    #[test]
    fn the_daily_sync_follows_the_last_and_retries_hourly() {
        let day = SYNC_INTERVAL_MS;
        let base = SyncState {
            synced_at: Some(1_000),
            linked_at: 0,
            last_attempt_at: None,
            bases_owed: false,
        };
        assert_eq!(sync_due_at(base), 1_000 + day);
        // Before any sync, the link's making stands in.
        assert_eq!(
            sync_due_at(SyncState {
                synced_at: None,
                ..base
            }),
            day
        );
        // An attempt within the hour holds the next back an hour.
        let tried = SyncState {
            synced_at: Some(0),
            last_attempt_at: Some(day + 5),
            ..base
        };
        assert_eq!(sync_due_at(tried), day + 5 + SYNC_RETRY_MS);
    }

    #[test]
    fn an_accepted_task_owed_a_base_is_due_at_once_while_a_head_is_held() {
        let owed = SyncState {
            synced_at: Some(1_000),
            linked_at: 0,
            last_attempt_at: Some(2_000),
            bases_owed: true,
        };
        assert_eq!(sync_due_at(owed), i64::MIN);
        // With no head to fall back on, an attempt that just failed waits its hour.
        let headless = SyncState {
            synced_at: None,
            ..owed
        };
        assert_eq!(sync_due_at(headless), 2_000 + SYNC_RETRY_MS);
        assert_eq!(
            sync_due_at(SyncState {
                last_attempt_at: None,
                ..headless
            }),
            i64::MIN
        );
    }
}
