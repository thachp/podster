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
//! **GitHub is read to confirm the rows** (slice R3, [`check_branch`]): at the request, the approval and commit live, the
//! Release branch's head as GitHub has it must be the head the room recorded (`release_branch_unexpected` otherwise),
//! and the candidate's history must hold the live release's commit (`release_would_discard_live` otherwise). A read
//! that couldn't be made, or that the rows moved away from before the room's transaction, decides nothing and fails
//! closed (`release_branch_unverified`). Between those reads the room's rows alone decide, as above.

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

/// What GitHub said of the Release branch's head, read outside the room's transaction with the release App's token.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GithubHead<'a> {
    /// No answer to go on: no App, no token, no budget, a timeout, or an answer that isn't a ref.
    Unread,
    /// GitHub answered that the branch isn't there.
    Missing,
    /// The commit GitHub names as the branch's head.
    At(&'a str),
}

/// Whether the candidate's history holds the live release's commit, as the room knows it now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LiveHistory {
    /// Nothing of production's is live: there is nothing to discard.
    NoLive,
    /// GitHub's compare of the live commit with the candidate said `ahead` or `identical`.
    Contains,
    /// It said `behind` or `diverged`: publishing the candidate would take what is live away.
    Lacks,
    /// Not known: no compare answered, or the one that did was about another live release than the room's now.
    Unknown,
}

impl LiveHistory {
    /// A compare's `status`, for base = the live release's commit and head = the candidate. Anything else is no answer.
    pub fn from_compare(status: Option<&str>) -> LiveHistory {
        match status {
            Some("ahead" | "identical") => LiveHistory::Contains,
            Some("behind" | "diverged") => LiveHistory::Lacks,
            _ => LiveHistory::Unknown,
        }
    }

    /// As the room stores it in `release_candidate.contains_live`: 1, 0, or null for anything else.
    pub fn stored(self) -> Option<i64> {
        match self {
            LiveHistory::Contains => Some(1),
            LiveHistory::Lacks => Some(0),
            LiveHistory::NoLive | LiveHistory::Unknown => None,
        }
    }

    /// From the room's row. Anything but 0 or 1 is no answer.
    pub fn from_stored(value: Option<i64>) -> LiveHistory {
        match value {
            Some(1) => LiveHistory::Contains,
            Some(0) => LiveHistory::Lacks,
            _ => LiveHistory::Unknown,
        }
    }
}

/// Everything [`check_branch`] decides on: the room's rows inside its transaction, and what was read outside it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BranchFacts<'a> {
    /// The candidate as the room's rows know it now, or [`Candidate::Exempt`] for a rollback and a preview.
    pub candidate: Candidate<'a>,
    /// The head the room had recorded when GitHub was read: what the read was about.
    pub read_about: Option<&'a str>,
    pub github_head: GithubHead<'a>,
    /// A merge of the room's was called on GitHub and not yet recorded as succeeded or failed: GitHub's head may be
    /// ahead of the room's record for a moment, which says nothing about a write around the rulesets.
    pub merge_in_flight: bool,
    pub live: LiveHistory,
}

/// Why a release isn't of the Release branch's head as both the room and GitHub know it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BranchRefusal {
    /// `release_candidate_stale`: the commit isn't the head the room recorded.
    Stale,
    /// `release_branch_unverified`: GitHub couldn't be read, or what was read can't be compared with the rows now.
    Unverified,
    /// `release_branch_unexpected`: GitHub's head isn't where Podster left it, or the branch isn't there.
    Unexpected,
    /// `release_would_discard_live`: the candidate's history doesn't hold what customers have now.
    WouldDiscardLive,
}

impl BranchRefusal {
    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            BranchRefusal::Stale => "release_candidate_stale",
            BranchRefusal::Unverified => "release_branch_unverified",
            BranchRefusal::Unexpected => "release_branch_unexpected",
            BranchRefusal::WouldDiscardLive => "release_would_discard_live",
        }
    }
}

/// Whether `asked_sha` is the Release branch's head by the room's rows **and** by GitHub, and holds what is live. In
/// this order, the first that fails being the answer: the rows' candidate ([`current_candidate`]); the read being about
/// the head the rows hold now; GitHub's head (unread, then missing or elsewhere, which is unverified while a merge is
/// in flight); and the live release's commit in the candidate's history. Exempt is exempt from all of it.
pub fn check_branch(asked_sha: &str, facts: BranchFacts) -> Result<(), BranchRefusal> {
    let head = match facts.candidate {
        Candidate::Exempt => return Ok(()),
        Candidate::Head(head) => head,
    };
    current_candidate(asked_sha, facts.candidate).map_err(|_| BranchRefusal::Stale)?;
    if facts.read_about != head {
        return Err(BranchRefusal::Unverified);
    }
    let unexpected = match facts.github_head {
        GithubHead::Unread => return Err(BranchRefusal::Unverified),
        GithubHead::Missing => true,
        GithubHead::At(at) => Some(at) != head,
    };
    if unexpected {
        return Err(if facts.merge_in_flight {
            BranchRefusal::Unverified
        } else {
            BranchRefusal::Unexpected
        });
    }
    match facts.live {
        LiveHistory::NoLive | LiveHistory::Contains => Ok(()),
        LiveHistory::Lacks => Err(BranchRefusal::WouldDiscardLive),
        LiveHistory::Unknown => Err(BranchRefusal::Unverified),
    }
}

/// Why a commit asked for isn't the release candidate, said beside `release_candidate_stale` as its `details.reason`
/// (issue 951): so the asker knows whether to release the newest build, to promote first, or to wait. Data, never an
/// instruction: the refusal is the same either way, and nothing is written.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StaleReason {
    /// A newer build is the head of the branch releases come from. Releasing the newest instead is the way on.
    NewerBuild,
    /// The room releases from a separate Release branch, and the commit is a merge Podster confirmed on the Preview
    /// branch that no promotion (nor the branch's start) has carried there yet. Promoting first is the way on.
    NotPromoted,
    /// The room recorded no head it can be sure of (none yet, or the newest move was ambiguous): nothing but a rollback is
    /// released until the next merge or promotion confirmed cleanly records one.
    HeadUnknown,
}

impl StaleReason {
    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            StaleReason::NewerBuild => "newer_build",
            StaleReason::NotPromoted => "not_promoted",
            StaleReason::HeadUnknown => "head_unknown",
        }
    }
}

/// What [`stale_reason`] decides on, all from the room's own rows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StaleFacts {
    /// The room recorded a head for the branch releases come from.
    pub head_known: bool,
    /// A separate Release branch is the one releases come from now.
    pub separate_release_branch: bool,
    /// The newest `preview` merge move of the commit asked for, by the record's order, if it is one.
    pub asked_preview_seq: Option<i64>,
    /// The commit asked for was ever recorded on the Release branch itself.
    pub on_release_branch: bool,
    /// The newest `preview` move the Release branch has taken in: the one its start or a merged promotion named.
    pub carried_preview_seq: Option<i64>,
}

/// Why a commit isn't the candidate. Only ever said after [`current_candidate`] refused it.
pub fn stale_reason(f: StaleFacts) -> StaleReason {
    if !f.head_known {
        return StaleReason::HeadUnknown;
    }
    match f.asked_preview_seq {
        Some(asked)
            if f.separate_release_branch
                && !f.on_release_branch
                && f.carried_preview_seq.is_none_or(|carried| asked > carried) =>
        {
            StaleReason::NotPromoted
        }
        _ => StaleReason::NewerBuild,
    }
}
