//! Which recorded task merges a room's preview contains (DEMO-TO-WEB.md slice 7's later contract item, 2026-11-29).
//!
//! A preview is built from one commit, the merged commit of the task it was asked for. Whether another task's merge is
//! in that commit is a fact about git's history, and the room says it only when it **knows** it, by one of three rules,
//! in this order:
//!
//! 1. **The preview's own commit.** The task's merged commit is the preview's commit: it is in it.
//! 2. **GitHub's compare, recorded by the release job** with the release App's own token and read budget (Contents and
//!    Metadata read, which that App already holds): `compare/{preview}...{merge}` answering `behind` or `identical` is
//!    the preview's commit holding everything the merge has, so it is in it; `ahead` or `diverged` is the merge holding
//!    something the preview's commit lacks, so it isn't. Ancestry never changes once both commits exist, so one answer
//!    holds for good. Anything else is no answer.
//! 3. **Every request for the task's merge was recorded after the preview was asked for,** by the room's own event order
//!    (`event.seq`), never by a clock. The preview's commit was already a merged commit when it was asked for, and a
//!    merge commit is made only by a call that follows a request, so this merge's commit was made after the preview's
//!    commit existed, and a commit can never contain one made after it. It isn't in it.
//!
//! Anything else is **not known**, and is never guessed in either direction. Pure: the room reads the rows and asks here.

use crate::release::{ATTEMPT_DEADLINE_MS, FETCH_PASSES, TREE_READS};
use crate::release_driver::MAX_ATTEMPT_READS;
use crate::repositories::valid_commit_sha;

/// At most this many recorded merges are compared for one preview release, the newest first. The rest stay not known.
pub const MAX_MERGE_CHECKS: usize = 8;
/// At most this many of the room's recorded merges are placed in one read, the newest first. The rest are left out,
/// which the reader takes as not known.
pub const MAX_MERGES_PLACED: usize = 50;

/// The longest one compare may take. Shorter than a tree or file read's own limit: a compare is never worth holding the
/// release for. **Proposed.**
pub const COMPARE_CALL_MS: u64 = 5_000;

/// What an upload attempt keeps for sending its files, its script's write and the room's checks after the compares:
/// three of its five minutes. No compare starts unless this and a compare's own time are still left, so a slow GitHub
/// can't take the time the release needs. **Proposed.**
pub const MERGE_CHECK_KEEPS_MS: i64 = 3 * 60 * 1000;

const _: () = assert!(MERGE_CHECK_KEEPS_MS + (COMPARE_CALL_MS as i64) < ATTEMPT_DEADLINE_MS);

/// Whether one more compare may start with `left_ms` of the attempt's time left.
pub fn may_compare(left_ms: i64) -> bool {
    left_ms >= MERGE_CHECK_KEEPS_MS.saturating_add(COMPARE_CALL_MS as i64)
}

/// **How many compares an attempt of a release of `files` files may reserve:** at most [`MAX_MERGE_CHECKS`], and only
/// what its two tree reads and two passes over its files leave of `MAX_ATTEMPT_READS`, so the attempt's documented
/// maximum, and every share figure built on it, stays true. A full-size release compares nothing, and its merges stay
/// not known.
pub fn merge_check_reads(files: u32) -> usize {
    let used = TREE_READS.saturating_add(files.saturating_mul(FETCH_PASSES));
    let left = usize::try_from(MAX_ATTEMPT_READS.saturating_sub(used)).unwrap_or(usize::MAX);
    left.min(MAX_MERGE_CHECKS)
}

/// What GitHub's compare of the preview's commit (base) with a merge's commit (head) said.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Compared {
    /// The preview's commit holds the merge: `behind` or `identical`.
    Contains,
    /// The merge holds something the preview's commit doesn't: `ahead` or `diverged`.
    Lacks,
}

impl Compared {
    /// A compare's `status`, for base = the preview's commit and head = the merge's. Anything else is no answer.
    pub fn from_status(status: Option<&str>) -> Option<Compared> {
        match status {
            Some("behind" | "identical") => Some(Compared::Contains),
            Some("ahead" | "diverged") => Some(Compared::Lacks),
            _ => None,
        }
    }

    /// As the room stores it: 1 for contains, 0 for lacks.
    pub fn stored(self) -> i64 {
        i64::from(self == Compared::Contains)
    }

    /// From the room's row. Anything but 0 or 1 is no answer.
    pub fn from_stored(value: Option<i64>) -> Option<Compared> {
        match value {
            Some(1) => Some(Compared::Contains),
            Some(0) => Some(Compared::Lacks),
            _ => None,
        }
    }
}

/// The preview release, as the rules need it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PreviewOf<'a> {
    /// The commit it was built from.
    pub commit_sha: &'a str,
    /// The room's newest event when it was asked for, `None` for one asked for before this was recorded.
    pub requested_seq: Option<i64>,
}

/// One task merge the room recorded as succeeded.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecordedMerge<'a> {
    pub merge_sha: &'a str,
    /// The room's first `merge.requested` event for the task, if any.
    pub first_request_seq: Option<i64>,
}

/// Where a recorded merge stands with a preview.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MergePlace {
    In,
    NotIn,
    NotKnown,
}

/// Rule 3 alone: whether every request for the merge came after the preview was asked for.
fn requested_after(preview: &PreviewOf, merge: &RecordedMerge) -> bool {
    matches!(
        (preview.requested_seq, merge.first_request_seq),
        (Some(asked), Some(first)) if first > asked
    )
}

/// **Where a recorded merge stands with a preview**, by the module's three rules. `compared` is what the job recorded
/// for exactly this merge's commit, if anything. A merge commit that isn't a full commit ID is not known.
pub fn merge_place(
    preview: &PreviewOf,
    merge: &RecordedMerge,
    compared: Option<Compared>,
) -> MergePlace {
    if !valid_commit_sha(merge.merge_sha) || !valid_commit_sha(preview.commit_sha) {
        return MergePlace::NotKnown;
    }
    if merge.merge_sha == preview.commit_sha {
        return MergePlace::In;
    }
    match compared {
        Some(Compared::Contains) => MergePlace::In,
        Some(Compared::Lacks) => MergePlace::NotIn,
        None if requested_after(preview, merge) => MergePlace::NotIn,
        None => MergePlace::NotKnown,
    }
}

/// **Which recorded merges the job compares** for a preview: of `merges`, the newest first as given, the first
/// [`MAX_MERGE_CHECKS`] that rules 1 and 3 don't already settle, less those `already_compared` (by their place in
/// `merges`). The cap is taken before what was already compared is left out, so retries never reach further back.
pub fn merges_to_compare(
    preview: &PreviewOf,
    merges: &[RecordedMerge],
    already_compared: &[bool],
) -> Vec<usize> {
    merges
        .iter()
        .enumerate()
        .filter(|(_, merge)| merge_place(preview, merge, None) == MergePlace::NotKnown)
        .filter(|(_, merge)| valid_commit_sha(merge.merge_sha))
        .take(MAX_MERGE_CHECKS)
        .filter(|(at, _)| !already_compared.get(*at).copied().unwrap_or(false))
        .map(|(at, _)| at)
        .collect()
}
