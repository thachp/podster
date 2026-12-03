//! Whether a production release is of the room's release candidate (issue 835; `docs/spec/RELEASE-BRANCHES.md`,
//! section 3, recommendations accepted by the owner 2026-12-03). Pure, with no I/O.
//!
//! **The candidate is the Release branch's head,** and the room knows that head from its own rows: the newest move it
//! confirmed on the branch (`release_branch_move`), which today is the newest task merge Podster confirmed on the
//! default branch, since both branches are the default one until a separate Release branch can be set. A release of
//! any other commit is **stale** and refused `release_candidate_stale`: an older merge is still on the branch, but it
//! omits what merged after it, and publishing it could take that work away from customers.
//!
//! **Rollback is the one exception** (decision 203): a person's own action, approved like any release, whose record names
//! the release it goes back to. It skips this block by design. **A preview** isn't a release to customers and isn't
//! held to it: a preview of an older merge may still be made, but a release from it is held to the candidate like any
//! other.
//!
//! What this slice doesn't decide yet, and the design's later steps do: GitHub's own head read at the request and at
//! commit live (`release_branch_unverified`, `release_branch_unexpected`), and whether the candidate's history holds
//! the live release's commit (`release_would_discard_live`).

/// How a release stands towards the candidate, from the room's own rows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Candidate<'a> {
    /// The release goes back to an earlier one on purpose (a rollback), or isn't to customers (a preview): not held to
    /// the candidate.
    Exempt,
    /// The Release branch's head as the room recorded it: the newest confirmed move on it, `None` when it has none.
    Head(Option<&'a str>),
}

/// `release_candidate_stale`: the commit asked for isn't the Release branch's head as the room knows it. A newer merge
/// is on the branch, or there is no recorded head at all, which never makes a commit current.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StaleCandidate;

impl StaleCandidate {
    // codes: reasons
    pub fn code(self) -> &'static str {
        "release_candidate_stale"
    }
}

/// Whether `asked_sha` is the release candidate. Exact, byte for byte: a sha is never matched by prefix or case.
pub fn current_candidate(asked_sha: &str, candidate: Candidate) -> Result<(), StaleCandidate> {
    match candidate {
        Candidate::Exempt => Ok(()),
        Candidate::Head(Some(head)) if !head.is_empty() && head == asked_sha => Ok(()),
        Candidate::Head(_) => Err(StaleCandidate),
    }
}

/// A merge the room's job just confirmed, as the room's rows know it, for the move it records (issue 835's review of
/// PR 880: the record must fail closed wherever it can't be sure of the branch's order).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ConfirmedMerge<'a> {
    /// The merge commit GitHub named, if it named one.
    pub merge_sha: Option<&'a str>,
    /// The merge was `outcome_unknown` before this confirmation: its call's effect wasn't read when it was made.
    pub from_outcome_unknown: bool,
    /// When Podster's job called the merge, if it is on record.
    pub called_at: Option<i64>,
    /// Another task's move was recorded at or after `called_at`: a merge that landed while this one was in flight.
    pub other_move_since_call: bool,
}

/// What a confirmed merge records as the branch's newest move.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MergeMove<'a> {
    /// The merge commit is the branch's head.
    Head(&'a str),
    /// The room can't be sure which commit is the head: it records no head, so every release but a rollback is refused
    /// `release_candidate_stale` until the next merge confirmed cleanly records one.
    Ambiguous,
}

/// The move a confirmed merge records. A head only when the merge commit is known, its call is on record and was
/// read as it happened, and no other merge landed while it was in flight; otherwise [`MergeMove::Ambiguous`].
pub fn merge_move(m: ConfirmedMerge) -> MergeMove {
    match m.merge_sha {
        Some(sha)
            if !sha.is_empty()
                && !m.from_outcome_unknown
                && m.called_at.is_some()
                && !m.other_move_since_call =>
        {
            MergeMove::Head(sha)
        }
        _ => MergeMove::Ambiguous,
    }
}
