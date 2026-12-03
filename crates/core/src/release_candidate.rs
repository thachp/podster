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
