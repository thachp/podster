//! Design and the Demo site (issue 979, `docs/spec/DESIGN-DEMO.md`; the architect's decisions 1 to 11 accepted by ruling 71,
//! the owner's answers to Q1 to Q4 by ruling 72). Pure, with no I/O: the room's Design switch, what a Demo revision may
//! publish, its states, its approval through the design task's review, which revision may be current, the room's limits,
//! and a task's design references. Who may is `podster_policy::demo`.
//!
//! - **The switch** ([`Design`]): per room, **off by default**; off and locked in a room on an existing repository, as
//!   Ship is. Off refuses every Demo write that publishes or changes what's served (`design_off`); takedowns stay allowed
//!   ([`DemoWrite::is_takedown`]). Off is never a takedown: the current Demo keeps serving.
//! - **Ship never gates Design.** Nothing here reads Ship's module or its switch, and a test holds that no line of code here names it.
//! - **Only `mockup/` is ever read** ([`mockup_directory`], [`plan_mockup`]): the release job's tree read with a fixed
//!   directory, [`MOCKUP_DIRECTORY`], in place of the release directory. A room can't choose it, nothing outside it is
//!   fetched, and the release tree's refusals and limits apply unchanged.
//! - **Static only:** a `mockup/` that holds the code manifest or anything under the modules directory, or tries to, fails
//!   `demo_code_refused`, never served as code ([`plan_mockup`]).
//! - **A draft's commit changes only `mockup/`** ([`check_compare`]): every file GitHub's compare lists since the merge
//!   base, and a renamed one's earlier name, is under `mockup/`, or the draft fails `demo_path_outside`; a compare GitHub
//!   couldn't list whole fails `demo_compare_too_large`, never guessed.
//!   G4 reads that compare once, without pagination, and a compare that isn't identical but lists nothing isn't whole.
//! - **A default-branch revision is on the default branch** ([`check_default_branch_commit`]): GitHub's compare of the
//!   branch's head with the commit is `identical` or `behind`, or the revision fails `demo_not_on_default_branch`.
//! - **The upload** ([`DEMO_UPLOAD`]): the Demo namespace, the `demo` label kind, static assets and Podster's marker only:
//!   no store, no variable, no secret, no binding.
//! - **Approval is the task's review** ([`approved_by_verify`]): `verify_task` on the submission whose commit built a
//!   served draft of that task approves that revision, in the same transaction, and nothing else does.
//!
//! **Codes.** Refusals a command answers ([`DemoError`], [`DesignError`]) reach a caller as `error.code`, so they're
//! marked `errors`. Why the job failed a revision ([`DemoProblem`]) is a revision's `failure_code`, a reason.

use crate::app_code::{split_release, ReleaseShape};
use crate::preview_build::{build_id_of, publish_build_check, BuildRefusal, FetchedFile};
use crate::release_tree::{check_release_tree, ContentProblem, EntryKind, ReleasePlan, TreeEntry};

/// The fixed folder a Demo is published from, the same in every room. A room can't choose it.
pub const MOCKUP_DIRECTORY: &str = "mockup";
/// Revisions a room keeps, drafts counted; past it, publishing is refused until one is retired.
pub const MAX_REVISIONS: usize = 100;
/// Publishes a room may ask for in a UTC day, its own count, apart from releases' asks.
pub const MAX_PUBLISHES_PER_DAY: u32 = 20;
/// A draft's life after it is served, unless the task's review approves it.
pub const DRAFT_LIFETIME_MS: i64 = 30 * 24 * 60 * 60 * 1000;
/// Approved revisions a task may name as its design reference.
pub const MAX_DESIGN_REFS: usize = 5;
/// Files GitHub's compare lists at most. A compare that lists this many may have left some out, so it isn't whole.
pub const MAX_COMPARE_FILES: usize = 300;
/// Before every revision's ID.
pub const REVISION_ID_PREFIX: &str = "drv_";

/// The upload's fixed parts (DESIGN-DEMO.md sections 3 and 6). Every Demo upload is this, whatever the repository holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DemoUpload {
    /// The dispatch namespace: the Demo's own, holding Demos only (the owner's answer to Q1).
    pub namespace: Namespace,
    /// The label kind every Demo label is indexed as.
    pub label_kind: &'static str,
    /// Whether the upload carries a store, variables, secrets or bindings: never.
    pub bindings: bool,
    /// Whether it carries modules: never.
    pub modules: bool,
}

/// A dispatch namespace a script may live in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Namespace {
    Production,
    Preview,
    Demo,
}

/// What every Demo upload is.
pub const DEMO_UPLOAD: DemoUpload = DemoUpload {
    namespace: Namespace::Demo,
    label_kind: "demo",
    bindings: false,
    modules: false,
};

/// Why a Design write, or the switch, is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DesignError {
    /// `design_off`: the room has Design off.
    Off,
    /// `design_locked`: the room is on an existing repository, where Design is off and can't be turned on.
    Locked,
}

impl DesignError {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            DesignError::Off => "design_off",
            DesignError::Locked => "design_locked",
        }
    }
}

/// The room's Design state as its rows give it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Design {
    pub on: bool,
    pub locked: bool,
}

impl Design {
    /// The room's state from its stored setting, if any, and whether it is on an existing repository (its link is a
    /// working copy of one, or a request for one is on its way). Off with no setting; locked off on an existing
    /// repository, whatever was stored.
    pub fn of(set: Option<bool>, existing_repository: bool) -> Self {
        if existing_repository {
            Self {
                on: false,
                locked: true,
            }
        } else {
            Self {
                on: set.unwrap_or(false),
                locked: false,
            }
        }
    }
}

/// What turning Design to `on` does: `Ok(true)` when it changes the room, `Ok(false)` when it's already so. Turning it on
/// in a locked room is `design_locked`; turning it off there is already so.
pub fn switch(design: Design, on: bool) -> Result<bool, DesignError> {
    if design.locked && on {
        return Err(DesignError::Locked);
    }
    Ok(design.on != on)
}

/// A write to the room's Demo.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DemoWrite {
    Publish,
    MakeCurrent,
    /// Making the Demo public ("Anyone with the link").
    SetAccess,
    /// Making a public Demo Room only again. It narrows who may open it, so it is a takedown (ruling 87: a room going
    /// private offers it in the same step, and it must work whatever the switch says).
    MakeRoomOnly,
    GiveGrant,
    TakeGrant,
    Retire,
    LinkReference,
    UnlinkReference,
    RequestHostname,
    CheckHostname,
    RemoveHostname,
}

impl DemoWrite {
    /// Whether the write takes something down, or narrows who has it, so it stays allowed while Design is off.
    pub fn is_takedown(self) -> bool {
        matches!(
            self,
            DemoWrite::Retire
                | DemoWrite::MakeRoomOnly
                | DemoWrite::TakeGrant
                | DemoWrite::UnlinkReference
                | DemoWrite::RemoveHostname
        )
    }
}

/// Whether a Demo write may go ahead under the room's switch: a takedown always; anything else only while Design is on,
/// and `design_locked` in a locked room. Checked after who is asking. Reads never ask this.
pub fn check_write(design: Design, write: DemoWrite) -> Result<(), DesignError> {
    if write.is_takedown() || design.on {
        Ok(())
    } else if design.locked {
        Err(DesignError::Locked)
    } else {
        Err(DesignError::Off)
    }
}

/// Why a Demo write was refused while an operator holds the room down (the security review of PR 1041).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DemoSuspension {
    /// `public_surface_suspended`: an operator suspended the room's public surface.
    PublicSurface,
    /// `app_suspended`: an operator suspended the room's app.
    App,
}

impl DemoSuspension {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            DemoSuspension::PublicSurface => "public_surface_suspended",
            DemoSuspension::App => "app_suspended",
        }
    }
}

impl DemoWrite {
    /// Whether the write can make the Demo serve something, or serve it to more people: publishing, making current,
    /// changing access and a custom hostname's request or check. These are refused while the room is suspended.
    pub fn may_serve(self) -> bool {
        matches!(
            self,
            DemoWrite::Publish
                | DemoWrite::MakeCurrent
                | DemoWrite::SetAccess
                | DemoWrite::RequestHostname
                | DemoWrite::CheckHostname
        )
    }
}

/// **An operator's suspension sticks** (the security review of PR 1041, HIGH): while the room's public surface or its
/// app is suspended, a write that may serve something is refused, as a release and a preview are; takedowns, grants and
/// references stay allowed. The Demo job asks [`serving_held`] before an upload or a switch serves anything.
pub fn check_suspension(
    write: DemoWrite,
    public_surface_suspended: bool,
    app_suspended: bool,
) -> Result<(), DemoSuspension> {
    if !write.may_serve() {
        Ok(())
    } else if public_surface_suspended {
        Err(DemoSuspension::PublicSurface)
    } else if app_suspended {
        Err(DemoSuspension::App)
    } else {
        Ok(())
    }
}

/// Whether the Demo job must serve nothing now: the room's public surface or its app is suspended.
pub fn serving_held(public_surface_suspended: bool, app_suspended: bool) -> bool {
    public_surface_suspended || app_suspended
}

/// Why the Demo job failed a revision. Stored as the revision's `failure_code` and told as `demo.revision_failed`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DemoProblem {
    /// `demo_mockup_missing`: the commit's top tree has no `mockup` entry.
    MockupMissing,
    /// `demo_mockup_not_a_directory`: the `mockup` entry isn't a directory.
    MockupNotDirectory,
    /// `demo_code_refused`: `mockup/` holds the code manifest or anything under the modules directory.
    CodeRefused,
    /// `demo_path_outside`: the draft's commit changes something outside `mockup/` since its merge base.
    PathOutside,
    /// `demo_compare_too_large`: GitHub couldn't list the compare whole.
    CompareTooLarge,
    /// `demo_not_on_default_branch`: a default-branch revision's commit isn't on the default branch.
    NotOnDefaultBranch,
    /// `build_mismatch`: making a revision current, the build the job recomputed from what it fetched again isn't the
    /// revision's, so the earlier current revision keeps serving.
    BuildMismatch,
    /// `demo_commit_unreadable`: GitHub has no such commit in the room's repository.
    CommitUnreadable,
    /// `demo_label_taken`: the deployment's label index holds the revision's label for another room.
    LabelTaken,
    /// `demo_file_mismatch`: a fetched file isn't what the tree said.
    FileMismatch,
    /// `demo_upload_unavailable`: the job's tries ran out with nothing to go on.
    Unavailable,
    /// One of the release tree's own refusals, by its own code.
    Content(ContentProblem),
}

impl DemoProblem {
    // codes: reasons
    pub fn code(&self) -> &'static str {
        match self {
            DemoProblem::MockupMissing => "demo_mockup_missing",
            DemoProblem::MockupNotDirectory => "demo_mockup_not_a_directory",
            DemoProblem::CodeRefused => "demo_code_refused",
            DemoProblem::PathOutside => "demo_path_outside",
            DemoProblem::CompareTooLarge => "demo_compare_too_large",
            DemoProblem::NotOnDefaultBranch => "demo_not_on_default_branch",
            DemoProblem::BuildMismatch => "build_mismatch",
            DemoProblem::CommitUnreadable => "demo_commit_unreadable",
            DemoProblem::LabelTaken => "demo_label_taken",
            DemoProblem::FileMismatch => "demo_file_mismatch",
            DemoProblem::Unavailable => "demo_upload_unavailable",
            DemoProblem::Content(problem) => problem.code(),
        }
    }
}

/// The `mockup` entry in the commit's top tree, which must be a directory: its sha is then read recursively, and nothing
/// else is. Never `{commit}:mockup`, which follows a submodule entry to another commit's tree.
pub fn mockup_directory<'a>(top: &[TreeEntry<'a>]) -> Result<&'a str, DemoProblem> {
    let entry = top
        .iter()
        .find(|e| e.path == MOCKUP_DIRECTORY)
        .ok_or(DemoProblem::MockupMissing)?;
    if entry.mode == "040000" && entry.kind == EntryKind::Tree {
        Ok(entry.sha)
    } else {
        Err(DemoProblem::MockupNotDirectory)
    }
}

/// Judges `mockup/`'s recursive tree, its paths relative to it: the release tree's rules and limits unchanged, and static
/// only. A tree that holds code, or tries to, is refused `demo_code_refused`, never split into modules. Every problem is
/// returned, in the order found; any one fails the revision.
pub fn plan_mockup(
    entries: &[TreeEntry],
    truncated: bool,
) -> Result<ReleasePlan, Vec<DemoProblem>> {
    let plan = check_release_tree(entries, truncated).map_err(|problems| {
        problems
            .into_iter()
            .map(DemoProblem::Content)
            .collect::<Vec<_>>()
    })?;
    match split_release(&plan) {
        Ok(ReleaseShape::Static) => Ok(plan),
        Ok(ReleaseShape::Code(_)) | Err(_) => Err(vec![DemoProblem::CodeRefused]),
    }
}

/// One file of GitHub's compare between the draft's commit and its merge base with the default branch.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ComparedFile<'a> {
    pub filename: &'a str,
    /// A renamed file's earlier name.
    pub previous_filename: Option<&'a str>,
}

/// Whether a path is under `mockup/`, exactly as git names it: case counts, and nothing that steps out does.
pub fn under_mockup(path: &str) -> bool {
    path.strip_prefix(MOCKUP_DIRECTORY)
        .and_then(|rest| rest.strip_prefix('/'))
        .is_some_and(|rest| {
            !rest.is_empty()
                && rest
                    .split('/')
                    .all(|s| !s.is_empty() && s != "." && s != "..")
        })
}

/// Whether a draft's commit changes only `mockup/` since its merge base. `files` is the compare's list and `ahead_by` how
/// many commits the draft's commit is ahead of its merge base. GitHub gives no count of changed files beside the list, so
/// a list of [`MAX_COMPARE_FILES`] or more (where it stops listing), or an empty list on a compare that isn't identical
/// (`ahead_by > 0`), isn't whole and is refused `demo_compare_too_large`, never guessed. A renamed file counts by both its
/// names. **G4 calls GitHub's compare once, without pagination,** so `files` is that one answer's list: a paged read could
/// stitch together a list GitHub never gave as one.
pub fn check_compare(files: &[ComparedFile], ahead_by: u64) -> Result<(), DemoProblem> {
    if files.len() >= MAX_COMPARE_FILES || (ahead_by > 0 && files.is_empty()) {
        return Err(DemoProblem::CompareTooLarge);
    }
    let outside = files.iter().any(|file| {
        !under_mockup(file.filename) || file.previous_filename.is_some_and(|p| !under_mockup(p))
    });
    if outside {
        Err(DemoProblem::PathOutside)
    } else {
        Ok(())
    }
}

/// GitHub's `status` of a compare.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CompareStatus {
    Identical,
    Behind,
    Ahead,
    Diverged,
    /// Anything GitHub may answer that isn't one of the four, read as unknown and never as on the branch.
    Other,
}

impl CompareStatus {
    pub fn parse(text: &str) -> Self {
        match text {
            "identical" => CompareStatus::Identical,
            "behind" => CompareStatus::Behind,
            "ahead" => CompareStatus::Ahead,
            "diverged" => CompareStatus::Diverged,
            _ => CompareStatus::Other,
        }
    }
}

/// **A revision of the default branch is of the default branch** (G4 requirement): from GitHub's compare of the default
/// branch's head with the named commit (`default...commit`), the commit is on the branch only when the compare is
/// `identical` (it is the head) or `behind` (the head contains it). `ahead`, `diverged` and anything else are refused
/// `demo_not_on_default_branch`: an unmerged, unreviewed commit is never published as a default-branch revision, which
/// may be made current without review. G4 reads the compare before the upload, and records this as the revision's
/// failure when it doesn't hold.
pub fn check_default_branch_commit(status: CompareStatus) -> Result<(), DemoProblem> {
    match status {
        CompareStatus::Identical | CompareStatus::Behind => Ok(()),
        CompareStatus::Ahead | CompareStatus::Diverged | CompareStatus::Other => {
            Err(DemoProblem::NotOnDefaultBranch)
        }
    }
}

/// The build ID of a Demo revision: the preview plan's formula over the static path, from what the job fetched under
/// `mockup/` and the `mockup` tree's SHA. So making a revision current can recompute it and compare.
pub fn demo_build_id(
    commit: &str,
    mockup_tree: &str,
    fetched: &[FetchedFile],
) -> Result<String, BuildRefusal> {
    build_id_of(
        &crate::app_code::UploadForm::Static,
        commit,
        mockup_tree,
        fetched,
    )
}

/// Where a revision came from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RevisionSource {
    /// A design task's commit, before its review.
    Draft,
    /// A commit of the default branch, already merged, so reviewed as code.
    DefaultBranch,
}

impl RevisionSource {
    pub fn as_str(self) -> &'static str {
        match self {
            RevisionSource::Draft => "draft",
            RevisionSource::DefaultBranch => "default_branch",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "draft" => Some(RevisionSource::Draft),
            "default_branch" => Some(RevisionSource::DefaultBranch),
            _ => None,
        }
    }
}

/// A revision's state (DESIGN-DEMO.md section 4).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RevisionState {
    Requested,
    Uploading,
    Served,
    Approved,
    Failed,
    Retired,
}

impl RevisionState {
    /// Every state, in the order the room's column check names them.
    pub const ALL: [RevisionState; 6] = [
        RevisionState::Requested,
        RevisionState::Uploading,
        RevisionState::Served,
        RevisionState::Approved,
        RevisionState::Failed,
        RevisionState::Retired,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            RevisionState::Requested => "requested",
            RevisionState::Uploading => "uploading",
            RevisionState::Served => "served",
            RevisionState::Approved => "approved",
            RevisionState::Failed => "failed",
            RevisionState::Retired => "retired",
        }
    }

    /// A stored state the room doesn't recognise is none, never read as served.
    pub fn parse(text: &str) -> Option<Self> {
        RevisionState::ALL.into_iter().find(|s| s.as_str() == text)
    }

    /// Whether a revision in this state is one the room keeps against [`MAX_REVISIONS`]: everything but failed and
    /// retired ones, which hold no script.
    pub fn is_kept(self) -> bool {
        !matches!(self, RevisionState::Failed | RevisionState::Retired)
    }

    /// Whether a revision in this state is on its own host now.
    pub fn serves(self) -> bool {
        matches!(self, RevisionState::Served | RevisionState::Approved)
    }
}

/// Why a Demo command is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DemoError {
    /// `invalid_transition`: the revision isn't in a state the command applies to.
    InvalidTransition,
    /// `invalid_argument`: a malformed revision ID, commit or list.
    InvalidArgument,
    /// `demo_not_found`: a revision the room doesn't have.
    NotFound,
    /// `demo_revision_referenced`: a task names the revision, so it can't be retired until it's unlinked.
    Referenced,
    /// `demo_revisions_full`: the room keeps [`MAX_REVISIONS`] already.
    RevisionsFull,
    /// `demo_limit`: the room asked for [`MAX_PUBLISHES_PER_DAY`] today already.
    Limit,
    /// `design_refs_full`: with the references the task keeps that the caller can't see, the list would name more than
    /// [`MAX_DESIGN_REFS`] (PR 1094's review).
    RefsFull,
}

impl DemoError {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            DemoError::InvalidTransition => "invalid_transition",
            DemoError::InvalidArgument => "invalid_argument",
            DemoError::NotFound => "demo_not_found",
            DemoError::Referenced => "demo_revision_referenced",
            DemoError::RevisionsFull => "demo_revisions_full",
            DemoError::Limit => "demo_limit",
            DemoError::RefsFull => "design_refs_full",
        }
    }
}

/// Whether text is a revision ID: `drv_` and 32 lower-case hexadecimal characters.
pub fn is_revision_id(text: &str) -> bool {
    text.strip_prefix(REVISION_ID_PREFIX).is_some_and(|hex| {
        hex.len() == 32 && hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    })
}

/// What the room counts before a publish: how many it asked for this UTC day and how many it keeps.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PublishCounts {
    pub today: u32,
    pub kept: usize,
}

/// Whether text is a commit as a revision records it: 40 lower-case hexadecimal characters, as the room's column check
/// and the contract's pattern say.
pub fn is_revision_commit(text: &str) -> bool {
    text.len() == 40 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// Whether a publish of `commit` may be asked for under the room's limits. The commit must be a full SHA-1 commit ID,
/// 40 lower-case hexadecimal characters ([`is_revision_commit`]).
pub fn check_publish(commit: &str, counts: PublishCounts) -> Result<(), DemoError> {
    if !is_revision_commit(commit) {
        return Err(DemoError::InvalidArgument);
    }
    if counts.kept >= MAX_REVISIONS {
        return Err(DemoError::RevisionsFull);
    }
    if counts.today >= MAX_PUBLISHES_PER_DAY {
        return Err(DemoError::Limit);
    }
    Ok(())
}

/// The job's move from asked to uploading.
pub fn start_upload(state: RevisionState) -> Result<RevisionState, DemoError> {
    match state {
        RevisionState::Requested => Ok(RevisionState::Uploading),
        _ => Err(DemoError::InvalidTransition),
    }
}

/// The job's end when its marker came back through the revision's host: served, and for a draft, when it expires.
pub fn served(
    state: RevisionState,
    source: RevisionSource,
    now: i64,
) -> Result<(RevisionState, Option<i64>), DemoError> {
    match state {
        RevisionState::Uploading => Ok((
            RevisionState::Served,
            (source == RevisionSource::Draft).then(|| now.saturating_add(DRAFT_LIFETIME_MS)),
        )),
        _ => Err(DemoError::InvalidTransition),
    }
}

/// The job's end when it refused or failed: from asked or uploading only, with nothing served.
pub fn failed(state: RevisionState) -> Result<RevisionState, DemoError> {
    match state {
        RevisionState::Requested | RevisionState::Uploading => Ok(RevisionState::Failed),
        _ => Err(DemoError::InvalidTransition),
    }
}

/// A served draft of a task, as the room reads it when the task's submission is verified.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TaskRevision<'a> {
    pub id: &'a str,
    /// The task a draft came from; none for a default-branch revision.
    pub task_id: Option<&'a str>,
    pub commit_sha: &'a str,
    pub source: RevisionSource,
    pub state: RevisionState,
    pub served_at: Option<i64>,
}

/// **Approval is the task's review** (decision 6): which revision `verify_task` on a submission approves, in its own
/// transaction. The newest served draft of `task_id` built from exactly the submission's commit, or none: a draft of
/// another task is never approved by this task's review, even at the same commit. A request for changes approves
/// nothing, and nothing else ever calls this.
pub fn approved_by_verify<'a>(
    revisions: &[TaskRevision<'a>],
    task_id: &str,
    submission_commit: Option<&str>,
) -> Option<&'a str> {
    let commit = submission_commit?;
    revisions
        .iter()
        .filter(|r| {
            r.source == RevisionSource::Draft
                && r.task_id == Some(task_id)
                && r.state == RevisionState::Served
                && r.commit_sha == commit
        })
        .max_by_key(|r| r.served_at)
        .map(|r| r.id)
}

/// Whether a revision may be made current (decision 7): an approved one, or one built from the default branch and served.
/// A draft never is, so a draft is only ever on its own host. The job then re-uploads it and checks its build.
pub fn may_be_current(source: RevisionSource, state: RevisionState) -> Result<(), DemoError> {
    match (source, state) {
        (_, RevisionState::Approved) | (RevisionSource::DefaultBranch, RevisionState::Served) => {
            Ok(())
        }
        _ => Err(DemoError::InvalidTransition),
    }
}

/// The switch to a new current revision goes ahead only if the build the job recomputed from what it fetched again
/// equals the revision's; otherwise the earlier current revision keeps serving.
pub fn current_build_check(recorded: &str, recomputed: &str) -> Result<(), DemoProblem> {
    publish_build_check(recorded, recomputed).map_err(|_| DemoProblem::BuildMismatch)
}

/// Retiring: a served or approved revision, and only once no task names it.
pub fn retire(state: RevisionState, referenced: bool) -> Result<RevisionState, DemoError> {
    if !state.serves() {
        return Err(DemoError::InvalidTransition);
    }
    if referenced {
        return Err(DemoError::Referenced);
    }
    Ok(RevisionState::Retired)
}

/// Whether a served draft has expired by `now` and is due its retirement. An approved one never expires.
pub fn draft_expired(state: RevisionState, expires_at: Option<i64>, now: i64) -> bool {
    state == RevisionState::Served && expires_at.is_some_and(|at| now >= at)
}

/// What the room knows of a revision a task would name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RefTarget {
    /// The room has no such revision.
    Unknown,
    /// A draft, by its state.
    Known(RevisionState),
    /// A revision of the default branch, by its state: already merged, so already reviewed as code (section 3).
    DefaultBranch(RevisionState),
}

/// Whether a task may name these revisions as its design reference (decision 10): at most [`MAX_DESIGN_REFS`], each a
/// revision ID once, and each one the room has and has approved, not retired: a draft its review approved, or a served
/// revision of the default branch, which may be current for the same reason (decision 7). `lookup` says what the room has.
pub fn check_design_refs(
    ids: &[&str],
    lookup: impl Fn(&str) -> RefTarget,
) -> Result<(), DemoError> {
    if ids.len() > MAX_DESIGN_REFS || ids.iter().any(|id| !is_revision_id(id)) {
        return Err(DemoError::InvalidArgument);
    }
    let mut seen = std::collections::BTreeSet::new();
    if !ids.iter().all(|id| seen.insert(*id)) {
        return Err(DemoError::InvalidArgument);
    }
    for id in ids {
        match lookup(id) {
            RefTarget::Unknown => return Err(DemoError::NotFound),
            RefTarget::Known(RevisionState::Approved)
            | RefTarget::DefaultBranch(RevisionState::Served) => {}
            RefTarget::Known(_) | RefTarget::DefaultBranch(_) => {
                return Err(DemoError::InvalidArgument)
            }
        }
    }
    Ok(())
}

/// Whether `sent` references the caller can see fit beside the `kept` ones the task names that the caller can't see,
/// which a save keeps as they are (ruling 96): together at most [`MAX_DESIGN_REFS`], or `design_refs_full`. The kept
/// ones are never named to the caller, so the refusal says only that the task has no room, not which or how many.
/// Taking away or saving what's there never trips it, since what's stored already fits.
pub fn check_design_ref_room(kept: usize, sent: usize) -> Result<(), DemoError> {
    if kept.saturating_add(sent) > MAX_DESIGN_REFS {
        return Err(DemoError::RefsFull);
    }
    Ok(())
}

// ── The Demo job's names, serve entries, marker and backoff (slice G4b-2) ──────────────────────────────────────────

/// A Demo script's name: its label, `.`, and its revision's ID. A Demo revision's own host uses its own label; the main
/// host uses the Demo's main label with the current revision's ID. `None` unless both parts are of their form, so the
/// name is at most 63 bytes and nothing else is ever a Demo script's name.
pub fn demo_script_name(label: &str, revision_id: &str) -> Option<String> {
    (crate::release::is_label(label) && is_revision_id(revision_id))
        .then(|| format!("{label}.{revision_id}"))
}

/// The inverse of [`demo_script_name`]: the label and the revision a name belongs to, or `None` for any other name. A
/// release's script (`<label>.rel_…`) is never a Demo's, nor the reverse.
pub fn demo_script_owner(name: &str) -> Option<(&str, &str)> {
    let (label, revision) = name.split_once('.')?;
    (crate::release::is_label(label) && is_revision_id(revision)).then_some((label, revision))
}

/// Before every Demo serve entry. The content Worker dispatches an entry with this mark only through the Demo namespace's
/// binding (slice G5), so a Demo entry never names a release's or a preview's script, nor the reverse.
pub const DEMO_MARK: &str = "demo:";

/// Who a Demo host is for, as its serve entry says: behind the access gate, or open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DemoGate {
    /// Room only: a person needs a ticket.
    Room,
    /// Anyone with the link. Never a draft's.
    Open,
}

impl DemoGate {
    fn word(self) -> &'static str {
        match self {
            DemoGate::Room => "room",
            DemoGate::Open => "open",
        }
    }

    /// The gate a revision's host gets: a draft is always Room only (Q2), whatever the Demo's access.
    pub fn for_revision(draft: bool, public: bool) -> Self {
        if public && !draft {
            DemoGate::Open
        } else {
            DemoGate::Room
        }
    }
}

/// Before every Demo gate ID's hashed text. A fixed, versioned prefix, so no other SHA-256 Podster takes over a room's ID
/// can be the same input.
pub const DEMO_GATE_DOMAIN: &str = "podster-demo-gate/v1:";

/// **The room's Demo gate ID** (slice G5): `pvw_` and the first 32 lower-case hexadecimal characters of SHA-256 over
/// [`DEMO_GATE_DOMAIN`] and the room's ID. It stands where a preview's slot stands, in a Demo host's serve entry and in
/// the `pvw` claim of every token signed for one, so a ticket, a session or a marker token for one room's Demo is never
/// honoured on another room's Demo host, whatever its epoch: the token wire form and the content Worker's checks are the
/// preview gate's, unchanged. Derived, never stored, and the same for the room's life. It is an identifier, not a
/// secret: the signed tokens carry the authority. `None` for an empty room ID.
pub fn demo_gate_id(room_id: &str) -> Option<String> {
    use sha2::{Digest, Sha256};
    if room_id.is_empty() {
        return None;
    }
    let digest = Sha256::digest(format!("{DEMO_GATE_DOMAIN}{room_id}").as_bytes());
    let hex: String = digest
        .iter()
        .take(16)
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Some(format!("{}{hex}", crate::preview::SLOT_ID_PREFIX))
}

/// One Demo entry, read back.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DemoEntry<'a> {
    pub gate: DemoGate,
    /// The room's Demo gate ID ([`demo_gate_id`]), which tokens for this host must name.
    pub gate_id: &'a str,
    pub epoch: u64,
    pub script: &'a str,
}

/// `demo:<room|open>:<gate ID>:<epoch>:<script>` for a gate ID, an epoch and a Demo script's name each of its form;
/// `None` otherwise, so nothing else is ever written.
pub fn demo_entry_value(gate: DemoGate, gate_id: &str, epoch: u64, script: &str) -> Option<String> {
    (crate::preview::is_slot_id(gate_id)
        && demo_script_owner(script).is_some()
        && epoch <= crate::preview::MAX_ACCESS_EPOCH)
        .then(|| format!("{DEMO_MARK}{}:{gate_id}:{epoch}:{script}", gate.word()))
}

/// What a Demo entry names, or `None` for any value [`demo_entry_value`] wouldn't write: the mark once, at the start,
/// each part exactly its written form.
pub fn demo_entry_script(value: &str) -> Option<DemoEntry<'_>> {
    let rest = value.strip_prefix(DEMO_MARK)?;
    let (gate, rest) = rest.split_once(':')?;
    let (gate_id, rest) = rest.split_once(':')?;
    let (epoch, script) = rest.split_once(':')?;
    let gate = match gate {
        "room" => DemoGate::Room,
        "open" => DemoGate::Open,
        _ => return None,
    };
    if !crate::preview::is_slot_id(gate_id) {
        return None;
    }
    let digits = !epoch.is_empty()
        && epoch.len() <= 15
        && epoch.bytes().all(|b| b.is_ascii_digit())
        && (epoch == "0" || !epoch.starts_with('0'));
    let epoch = digits
        .then(|| epoch.parse::<u64>().ok())
        .flatten()
        .filter(|epoch| *epoch <= crate::preview::MAX_ACCESS_EPOCH)?;
    demo_script_owner(script)?;
    Some(DemoEntry {
        gate,
        gate_id,
        epoch,
        script,
    })
}

/// **A custom Demo hostname's serve entry** (slice G6; DESIGN-DEMO.md section 6, "Custom host"): the Demo form
/// ([`demo_entry_value`]), then [`crate::hostnames::CUSTOM_ENTRY_SEPARATOR`], then the host it is written under, as a
/// custom hostname's production entry names its host. So a value written for one name never serves on another, a
/// default Demo host never reads it (its script would end in the separator), and production's and the preview's custom
/// readers never read it (it begins with the Demo mark). `None` unless every part is of its form and the host is written
/// exactly as Podster writes names, with more than one label.
pub fn demo_custom_entry_value(
    gate: DemoGate,
    gate_id: &str,
    epoch: u64,
    script: &str,
    host: &str,
) -> Option<String> {
    let written =
        host.contains('.') && crate::hostnames::normalize(host).ok().as_deref() == Some(host);
    let value = demo_entry_value(gate, gate_id, epoch, script)?;
    written.then(|| format!("{value}{}{host}", crate::hostnames::CUSTOM_ENTRY_SEPARATOR))
}

/// What a custom Demo hostname's entry names, read for exactly `host`: `None` for any value [`demo_custom_entry_value`]
/// wouldn't write for that host. The content Worker holds a copy of this rule, tested against the same vectors
/// (`packages/contracts/serve-entry.fixture.json`).
pub fn demo_custom_entry_script<'a>(host: &str, value: &'a str) -> Option<DemoEntry<'a>> {
    let (form, _) = value.rsplit_once(crate::hostnames::CUSTOM_ENTRY_SEPARATOR)?;
    let entry = demo_entry_script(form)?;
    (demo_custom_entry_value(entry.gate, entry.gate_id, entry.epoch, entry.script, host).as_deref()
        == Some(value))
    .then_some(entry)
}

/// What the room knows of its custom Demo hostname when it works out the entry it wants there (slice G6).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DemoCustomHost<'a> {
    /// The name, normalized.
    pub host: &'a str,
    /// Routing holds it open: the room's claim is committed, Cloudflare reads it `active`, and the hostname's object
    /// held this very request's claim, live, when routing last looked.
    pub open: bool,
    /// An operator holds the room down ([`serving_held`]).
    pub held: bool,
    /// The Demo is public (Anyone with the link).
    pub public: bool,
    /// The room's Demo gate ID ([`demo_gate_id`]).
    pub gate_id: &'a str,
    /// The Demo's access epoch.
    pub epoch: u64,
    /// The main host's script for the current revision ([`demo_script_name`] under the main label), or `None` while no
    /// revision is current.
    pub current_script: Option<&'a str>,
}

/// **The entry a custom Demo hostname should hold now** (slice G6): exactly the main Demo host's, the same gate, gate ID,
/// epoch and script, in the custom form for this host, so the access setting, the gate and every epoch raise reach it as
/// they reach the main host. `None`, so the entry is taken down, while routing doesn't hold the host open, while an
/// operator holds the room down, and while no revision is current. Never a draft's: the main host serves only an
/// approved or default-branch revision.
pub fn demo_custom_host_entry(host: &DemoCustomHost) -> Option<String> {
    if !host.open || host.held {
        return None;
    }
    let script = host.current_script?;
    demo_custom_entry_value(
        DemoGate::for_revision(false, host.public),
        host.gate_id,
        host.epoch,
        script,
        host.host,
    )
}

/// **Whether writing `wanted` on a custom Demo hostname only narrows what it serves** (the security review of PR 1080, M1),
/// given what the applier last confirmed there (`applied`, `None` for confirmed absent or unknown). Narrowing is the same
/// script under the same gate ID going to Room only from open, or staying Room only at an epoch no lower than before: the
/// name then serves no one it didn't already. Such a write, like a removal, never waits on the hostname's object, so a
/// takedown or an epoch rise is never held up by an object that can't be read. Anything else, a first write, a new
/// script, or going open, may serve more, and is written only once routing's checks and the object hold.
pub fn demo_custom_write_narrows(host: &str, applied: Option<&str>, wanted: &str) -> bool {
    let (Some(before), Some(after)) = (
        applied.and_then(|value| demo_custom_entry_script(host, value)),
        demo_custom_entry_script(host, wanted),
    ) else {
        return false;
    };
    before.gate_id == after.gate_id
        && before.script == after.script
        && after.gate == DemoGate::Room
        && (before.gate == DemoGate::Open || after.epoch >= before.epoch)
}

/// What the job's marker file holds in a Demo, at the release marker's path: the revision's ID and its commit, and
/// nothing else. `None` unless both are of their form.
pub fn demo_marker_body(revision_id: &str, commit_sha: &str) -> Option<String> {
    (is_revision_id(revision_id) && is_revision_commit(commit_sha))
        .then(|| format!("{{\"demo_revision\":\"{revision_id}\",\"commit\":\"{commit_sha}\"}}\n"))
}

/// Tries a job's work gets before it fails for good.
pub const MAX_JOB_ATTEMPTS: i64 = 12;

/// How long a job waits after `attempts` tries that came to nothing: 30 seconds, doubling, at most an hour.
pub fn job_backoff_ms(attempts: i64) -> i64 {
    let doubled = 30_000_i64.saturating_mul(1_i64 << attempts.clamp(0, 7));
    doubled.min(3_600_000)
}

/// Whether the Demo namespace's name may be used (the owner's Q1; the security review of PR 1039): never production's
/// namespace and never the previews', so a routing bug can't name a release's or a preview's script. `previews` is the
/// previews' setting as read, if any: an empty or malformed one names no namespace, so it can't be the Demo's.
pub fn demo_namespace_allowed(demo: &str, production: &str, previews: Option<&str>) -> bool {
    !demo.is_empty() && demo != production && previews.is_none_or(|previews| previews != demo)
}
