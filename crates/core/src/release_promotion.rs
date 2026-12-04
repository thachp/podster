//! Promoting the Preview branch into a separate Release branch (issue 835, slice R5; `docs/spec/RELEASE-BRANCHES.md`
//! section 3.4, recommendations accepted by the owner 2026-12-03, and spike R1). Pure, with no I/O.
//!
//! **A promotion is a person's command** (`promoteRelease`): the room's owner or a human admin names the Preview branch's
//! head they saw (`expected_sha`). Who may is `podster_policy::release::authorize_promotion`; what is [`promotion_request`],
//! on the room's own rows only: a separate Release branch releases now, no setup is moving it, no other promotion is on its
//! way, `expected_sha` is the Preview branch's head as the room recorded it, and the Release branch doesn't already hold it.
//!
//! **The job** then works from GitHub, one pass at a time, and decides each step here:
//! 1. both heads, read with the merge App ([`heads_before`]): the Release branch's must be the head the room recorded
//!    (`release_branch_unexpected` otherwise: something wrote it around the rulesets, or a failed setup's move left it
//!    uncovered for a while), and the Preview branch's must still be `expected_sha` (`promotion_source_moved`);
//! 2. the promotion's pull request, opened by the merge App or found open from an earlier pass, base the Release branch
//!    and head the Preview branch in the room's own repository, at `expected_sha` ([`pull_fits`]);
//! 3. `expected_sha` marked `podster/review`, then the merge called with `sha: expected_sha` and the `merge` method;
//! 4. what GitHub shows afterwards ([`decide_landed`]): merged only when the pull request reads merged, its merge commit
//!    is the Release branch's head, and that commit's parents are the head the room recorded and `expected_sha`, in that
//!    order. Then the merge commit is the Release branch's new head, and the room's release candidate.
//!
//! **Every unknown fails closed.** A call that got no answer is read again; a read that can't be made settles nothing.
//! A promotion whose outcome stays unknown is never recorded as merged, so the room's candidate stays the head it had:
//! if GitHub did merge it, every release then reads the Release branch elsewhere than Podster left it and is refused.
//! Branch names never reach a code here: reasons are codes.

use crate::repo_merge::{merge_call, MergeCall, PullState};

/// How many passes a promotion may take before its merge is called. A pass that couldn't read or write GitHub waits and
/// tries again; the last ends it [`PromotionFailure::Unavailable`].
pub const MAX_PROMOTION_PASSES: i64 = 6;

/// How many reads a promotion whose merge was called, and whose outcome isn't known, gets before it stops reading. It then
/// stays `outcome_unknown`, never recorded as merged.
pub const MAX_UNKNOWN_PROMOTION_READS: i64 = 8;

/// Why a promotion is refused when asked for, after policy said who may ask.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PromotionRefusal {
    /// `release_branch_same`: releases come from the Preview branch itself, so there is nothing to promote into.
    SameBranch,
    /// `branch_setup_in_flight`: a Release branch's setup, or a failed one's revert, is running.
    SetupInFlight,
    /// `promotion_in_flight`: another promotion is on its way.
    InFlight,
    /// `promotion_source_moved`: `expected_sha` isn't the Preview branch's head as the room recorded it, or the room's
    /// record names none.
    SourceMoved,
    /// `promotion_up_to_date`: the Release branch already holds `expected_sha`: its newest move came from it.
    UpToDate,
}

impl PromotionRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            PromotionRefusal::SameBranch => "release_branch_same",
            PromotionRefusal::SetupInFlight => "branch_setup_in_flight",
            PromotionRefusal::InFlight => "promotion_in_flight",
            PromotionRefusal::SourceMoved => "promotion_source_moved",
            PromotionRefusal::UpToDate => "promotion_up_to_date",
        }
    }
}

/// What the room's rows say when a promotion is asked for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PromotionAsk<'a> {
    /// A separate Release branch was read back ready and releases come from it now.
    pub separate_branch: bool,
    /// A setup of a Release branch, or a failed setup's revert, is under way.
    pub setup_in_flight: bool,
    /// A promotion is pending, or its outcome isn't known and the job still reads it.
    pub in_flight: bool,
    pub expected_sha: &'a str,
    /// The Preview branch's head as the room recorded it: `None` when it has none, or its newest move is ambiguous.
    pub preview_head: Option<&'a str>,
    /// The Preview branch commit the Release branch's newest move came from: its start, or the newest promotion's
    /// `expected_sha`. `None` when the room can't say.
    pub release_source: Option<&'a str>,
}

/// Whether a promotion of `expected_sha` may be recorded. The first that fails is the answer, in the field order.
pub fn promotion_request(a: &PromotionAsk) -> Result<(), PromotionRefusal> {
    if !a.separate_branch {
        return Err(PromotionRefusal::SameBranch);
    }
    if a.setup_in_flight {
        return Err(PromotionRefusal::SetupInFlight);
    }
    if a.in_flight {
        return Err(PromotionRefusal::InFlight);
    }
    match a.preview_head {
        Some(head) if !head.is_empty() && head == a.expected_sha => {}
        _ => return Err(PromotionRefusal::SourceMoved),
    }
    if a.release_source == Some(a.expected_sha) {
        return Err(PromotionRefusal::UpToDate);
    }
    Ok(())
}

/// Why a promotion's job ended it `failed`. Each is a reason code the room's owner and admins see, and the job's event
/// carries; never a branch name or anything GitHub wrote.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PromotionFailure {
    /// The Preview branch's head on GitHub, or the pull request's head, isn't `expected_sha` any more.
    SourceMoved,
    /// The Release branch on GitHub isn't the head the room recorded, or isn't there.
    BranchUnexpected,
    /// The pull request was closed without a merge.
    PullClosed,
    /// The pull request isn't one Podster may merge: another base, another head branch or another repository.
    PullUnexpected,
    /// GitHub refused the merge, or the pull request was still open after it.
    NotMerged,
    /// GitHub refused to open the pull request.
    OpenRefused,
    /// Release is off, the repository isn't a ready managed one, or the room is gone.
    RoomNotReady,
    /// The room's release configuration changed since the promotion was asked for: the Release branch may be another.
    ConfigChanged,
    /// The person who asked can't promote any more.
    NotAllowed,
    /// The room's Ship was turned off before the merge was called.
    ShipOff,
    /// GitHub couldn't be read or written for [`MAX_PROMOTION_PASSES`] passes before the merge was called.
    Unavailable,
}

impl PromotionFailure {
    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            PromotionFailure::SourceMoved => "promotion_source_moved",
            PromotionFailure::BranchUnexpected => "release_branch_unexpected",
            PromotionFailure::PullClosed => "promotion_pull_closed",
            PromotionFailure::PullUnexpected => "promotion_pull_unexpected",
            PromotionFailure::NotMerged => "promotion_not_merged",
            PromotionFailure::OpenRefused => "promotion_open_refused",
            PromotionFailure::RoomNotReady => "room_not_ready",
            PromotionFailure::ConfigChanged => "release_config_changed",
            PromotionFailure::NotAllowed => "not_allowed",
            PromotionFailure::ShipOff => "ship_off",
            PromotionFailure::Unavailable => "promotion_unavailable",
        }
    }
}

/// Step 1: the heads GitHub has now (`None` for a branch that isn't there) against the room's record. Exact, byte for
/// byte. The Release branch first: a write around the rules is the graver finding.
pub fn heads_before(
    recorded_release: Option<&str>,
    github_release: Option<&str>,
    expected_sha: &str,
    github_preview: Option<&str>,
) -> Result<(), PromotionFailure> {
    match (recorded_release, github_release) {
        (Some(recorded), Some(on_github)) if !recorded.is_empty() && recorded == on_github => {}
        _ => return Err(PromotionFailure::BranchUnexpected),
    }
    if github_preview != Some(expected_sha) {
        return Err(PromotionFailure::SourceMoved);
    }
    Ok(())
}

/// A pull request as GitHub showed it, with the names and repositories that make it the promotion's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PromotionPull<'a> {
    pub state: PullState,
    /// The repository it's in, and the one its head branch is in.
    pub repo_id: Option<i64>,
    pub head_repo_id: Option<i64>,
    pub base_ref: Option<&'a str>,
    pub head_ref: Option<&'a str>,
    pub head_sha: &'a str,
    /// Its merge commit, once merged.
    pub merge_sha: Option<&'a str>,
}

/// What the promotion's pull request must be, from the room's rows: the repository, the two branches and the commit.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PromotionTarget<'a> {
    pub repo_id: i64,
    pub release_branch: &'a str,
    pub preview_branch: &'a str,
    pub expected_sha: &'a str,
}

/// Step 2: whether a pull request read before the merge is the one to mark and merge. One in another repository or
/// between other branches is never merged; one whose head moved is the Preview branch moving.
pub fn pull_fits(pull: &PromotionPull, target: &PromotionTarget) -> Result<(), PromotionFailure> {
    if pull.repo_id != Some(target.repo_id)
        || pull.head_repo_id != Some(target.repo_id)
        || pull.base_ref != Some(target.release_branch)
        || pull.head_ref != Some(target.preview_branch)
    {
        return Err(PromotionFailure::PullUnexpected);
    }
    match pull.state {
        PullState::Open => {}
        PullState::Closed => return Err(PromotionFailure::PullClosed),
        // Merged before Podster called a merge: someone else's, and never taken for the promotion.
        PullState::Merged => return Err(PromotionFailure::BranchUnexpected),
    }
    if pull.head_sha != target.expected_sha {
        return Err(PromotionFailure::SourceMoved);
    }
    Ok(())
}

/// What GitHub showed after the merge was called: the pull request, the Release branch's head, and that head commit's
/// parents in order. `None` for what couldn't be read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AfterMerge<'a> {
    pub pull: Option<PromotionPull<'a>>,
    pub release_head: Option<&'a str>,
    pub head_parents: Option<(&'a str, &'a str)>,
}

/// What a promotion's job does after reading GitHub once its merge was called.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PromotionStep<'a> {
    /// Merged, with this merge commit, now the Release branch's head.
    Merged(&'a str),
    /// Ended, with nothing merged that the room records.
    Failed(PromotionFailure),
    /// Nothing certain: read again on the next pass. The outcome isn't known until then.
    ReadAgain,
}

/// Step 4: what the merge came to. `call` is this pass's call's status (`Some(None)`: no answer), or `None` when an
/// earlier pass made the call and this one only reads. `before` is the Release branch's head the room recorded, the merge
/// commit's first parent.
pub fn decide_landed<'a>(
    target: &PromotionTarget,
    before: &str,
    call: Option<Option<u16>>,
    seen: &AfterMerge<'a>,
) -> PromotionStep<'a> {
    let Some(pull) = seen.pull else {
        return PromotionStep::ReadAgain;
    };
    if pull.repo_id != Some(target.repo_id)
        || pull.base_ref != Some(target.release_branch)
        || pull.head_sha != target.expected_sha
    {
        // Merged or not, what was read isn't the promotion asked for: nothing is recorded as merged.
        return match pull.state {
            PullState::Open => PromotionStep::Failed(PromotionFailure::SourceMoved),
            _ => PromotionStep::Failed(PromotionFailure::BranchUnexpected),
        };
    }
    match pull.state {
        PullState::Merged => {
            let (Some(merge_sha), Some(head), Some((first, second))) =
                (pull.merge_sha, seen.release_head, seen.head_parents)
            else {
                return PromotionStep::ReadAgain;
            };
            if merge_sha == head && first == before && second == target.expected_sha {
                PromotionStep::Merged(merge_sha)
            } else {
                // Merged, but the branch isn't where this merge would leave it: never recorded as the candidate.
                PromotionStep::Failed(PromotionFailure::BranchUnexpected)
            }
        }
        PullState::Closed => PromotionStep::Failed(PromotionFailure::PullClosed),
        PullState::Open => match call.map(merge_call) {
            // This pass's call got no certain answer: GitHub may still be at it.
            Some(MergeCall::Unknown) => PromotionStep::ReadAgain,
            Some(MergeCall::HeadModified) => PromotionStep::Failed(PromotionFailure::SourceMoved),
            // A refusal, an accepted call that left it open, or an earlier pass's call that left it open: not merged.
            Some(MergeCall::Refused(_) | MergeCall::Accepted) | None => {
                PromotionStep::Failed(PromotionFailure::NotMerged)
            }
        },
    }
}
