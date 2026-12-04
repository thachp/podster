//! A room's Preview and Release branches (issue 835; `docs/spec/RELEASE-BRANCHES.md`, section 2, recommendations
//! accepted by the owner 2026-12-03). Pure, with no I/O.
//!
//! **Names.** A branch name Podster accepts is a git ref component of 1 to 100 bytes of `[A-Za-z0-9._/-]`, not starting
//! with `-`, `/` or `.`, with no `..`, `//` or `@{`, no part starting with `.` or ending in `.lock`, not ending in `/` or
//! `.`, and not `HEAD`. **Names under `podster/` are refused,** and `podster` itself, since a branch of that name and
//! Runner's task branches (`podster/<task_id>`) can't both exist. A name is held for display and for GitHub calls only:
//! it never goes in an event, a log or an agent's answer (ADR 0009's rule for branch names).
//!
//! **Where setup stands.** A separate Release branch is set up by a job (slice R4): `setting_up` until the job reads its
//! protection back, then `ready`, or `failed` with a reason code. A room that never set one is `ready` on the default
//! branch. Until a separate branch is `ready`, releases still come from the Preview branch.
//!
//! Both refusals of a name are answered `invalid_argument` by the command that sets it (slice R4).
//!
//! **Changing the Release branch** (slice R4, [`branch_change`]): the room's owner or a human admin names a branch, or
//! none to release from the Preview branch again. A new name starts the setup job; the name the room already has, after
//! its setup failed, starts it again; and while a setup is still running, every change is refused
//! `branch_setup_in_flight`, going back included (the review of PR 922). Going back leaves the separate branch on GitHub,
//! still protected, and Podster stops releasing from it.
//!
//! **The setup job** ([`SetupFailure`] for how it ends otherwise): it extends both rulesets to the new branch, marks the
//! Preview branch's head `podster/review` with the merge App, creates the branch there with `POST /git/refs` as the merge
//! App, reads it back, and reads the rulesets back (spike R1). The head it starts from must be the newest merge the room
//! confirmed and recorded ([`start_commit`]), never a commit GitHub alone names.

/// The longest branch name Podster accepts, in bytes.
pub const MAX_BRANCH_NAME: usize = 100;

/// Why a branch name isn't accepted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BranchNameRefusal {
    /// Git doesn't accept it as a branch name, or Podster's narrower rule doesn't: answered `invalid_argument`.
    NotAName,
    /// Under `podster/`, where Runner's task branches live: answered `invalid_argument`.
    Reserved,
}

/// Whether `name` is a branch name Podster accepts for a Preview or Release branch. Exact: nothing is trimmed or
/// folded, so the name stored is the name checked.
pub fn validate_branch_name(name: &str) -> Result<(), BranchNameRefusal> {
    let bytes = name.as_bytes();
    if bytes.is_empty()
        || bytes.len() > MAX_BRANCH_NAME
        || !bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'/' | b'-'))
        || name.starts_with(['-', '/', '.'])
        || name.ends_with('/')
        || name.ends_with('.')
        || name.contains("..")
        || name.contains("//")
        || name.contains("@{")
        || name == "HEAD"
        || name
            .split('/')
            .any(|part| part.starts_with('.') || part.ends_with(".lock"))
    {
        return Err(BranchNameRefusal::NotAName);
    }
    let lower = name.to_ascii_lowercase();
    if lower == "podster" || lower.starts_with("podster/") {
        return Err(BranchNameRefusal::Reserved);
    }
    Ok(())
}

/// Where a separate Release branch's setup stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BranchesState {
    Ready,
    SettingUp,
    Failed,
}

impl BranchesState {
    pub fn name(self) -> &'static str {
        match self {
            BranchesState::Ready => "ready",
            BranchesState::SettingUp => "setting_up",
            BranchesState::Failed => "failed",
        }
    }

    /// The state a stored name stands for; `None` for anything else, which a reader treats as not set up.
    pub fn parse(name: &str) -> Option<BranchesState> {
        match name {
            "ready" => Some(BranchesState::Ready),
            "setting_up" => Some(BranchesState::SettingUp),
            "failed" => Some(BranchesState::Failed),
            _ => None,
        }
    }
}

/// What a request to set the Release branch asks of the room, once [`branch_change`] has accepted it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BranchChange<'a> {
    /// What the room already has: nothing is written.
    Unchanged,
    /// A new separate Release branch: its setup job starts, `setting_up`.
    SetUp(&'a str),
    /// The same branch again after its setup failed: the job starts again.
    Retry,
    /// Release from the Preview branch again: `ready` at once, and the separate branch is left as it is on GitHub.
    GoBack,
}

/// Why a change of the Release branch is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BranchRefusal {
    /// Not a name Podster accepts ([`validate_branch_name`]): `invalid_argument`.
    NotAName,
    /// The Preview branch itself, which is releasing from the same branch, asked another way: `invalid_argument`.
    SameAsPreview,
    /// A setup is still running: `branch_setup_in_flight`.
    SetupInFlight,
}

impl BranchRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            BranchRefusal::NotAName | BranchRefusal::SameAsPreview => "invalid_argument",
            BranchRefusal::SetupInFlight => "branch_setup_in_flight",
        }
    }
}

/// The refusal when the branch asked for is already on GitHub: an agent's token could have made it, with anything in it
/// (S-21), so Podster never adopts one (question 4, accepted 2026-12-03).
pub const RELEASE_BRANCH_EXISTS: &str = "release_branch_exists";

/// What a request naming `asked` (none: the Preview branch) does, from the room's separate branch and its state now
/// (`None` when it never set one), and the Preview branch's name.
pub fn branch_change<'a>(
    now: Option<(Option<&str>, BranchesState)>,
    preview: Option<&str>,
    asked: Option<&'a str>,
) -> Result<BranchChange<'a>, BranchRefusal> {
    if let Some(name) = asked {
        validate_branch_name(name).map_err(|_| BranchRefusal::NotAName)?;
        if Some(name) == preview {
            return Err(BranchRefusal::SameAsPreview);
        }
    }
    let (branch, state) = now.unwrap_or((None, BranchesState::Ready));
    if asked == branch {
        return Ok(match (asked, state) {
            (Some(_), BranchesState::Failed) => BranchChange::Retry,
            _ => BranchChange::Unchanged,
        });
    }
    if state == BranchesState::SettingUp {
        return Err(BranchRefusal::SetupInFlight);
    }
    Ok(match asked {
        Some(name) => BranchChange::SetUp(name),
        None => BranchChange::GoBack,
    })
}

/// How many passes one setup may take before it ends [`SetupFailure::Unavailable`]: a pass that couldn't read or write
/// GitHub waits and tries again.
pub const MAX_SETUP_PASSES: i64 = 5;

/// Why a Release branch's setup ended `failed`. Each is a reason code the room's owner and admins see, and the job's
/// event carries; never a branch name or anything GitHub wrote.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SetupFailure {
    /// The branch is on GitHub, and not at the commit this setup made it at.
    BranchExists,
    /// The room has recorded no merge to start the branch from, or its newest is one it can't be sure of.
    NoReviewedBuild,
    /// The Preview branch's head on GitHub isn't the newest merge the room recorded.
    PreviewBranchUnexpected,
    /// GitHub refused to make the branch, and it isn't there.
    CreateRefused,
    /// The branch read back at another commit than the one it was made at, or not at all.
    BranchUnconfirmed,
    /// The repository isn't ready, or release isn't on, any more.
    RoomNotReady,
    /// GitHub couldn't be read or written for [`MAX_SETUP_PASSES`] passes.
    Unavailable,
}

impl SetupFailure {
    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            SetupFailure::BranchExists => RELEASE_BRANCH_EXISTS,
            SetupFailure::NoReviewedBuild => "no_reviewed_build",
            SetupFailure::PreviewBranchUnexpected => "preview_branch_unexpected",
            SetupFailure::CreateRefused => "branch_create_refused",
            SetupFailure::BranchUnconfirmed => "branch_unconfirmed",
            SetupFailure::RoomNotReady => "room_not_ready",
            SetupFailure::Unavailable => "setup_unavailable",
        }
    }
}

/// The commit a new Release branch starts at: the Preview branch's head, only when it is the newest merge the room
/// confirmed and recorded (`recorded`, `None` when there is none or the newest is ambiguous) and GitHub reads it there
/// (`on_github`). Exact, byte for byte.
pub fn start_commit<'a>(
    recorded: Option<&'a str>,
    on_github: &str,
) -> Result<&'a str, SetupFailure> {
    match recorded {
        None => Err(SetupFailure::NoReviewedBuild),
        Some("") => Err(SetupFailure::NoReviewedBuild),
        Some(sha) if sha == on_github => Ok(sha),
        Some(_) => Err(SetupFailure::PreviewBranchUnexpected),
    }
}
