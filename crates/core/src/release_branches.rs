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
