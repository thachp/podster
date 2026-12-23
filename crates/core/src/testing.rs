//! A room's Testing ([testing](../../../docs/spec/TESTING.md), issue 976, the architect's ruling 71): test reports against a
//! task's acceptance criteria. Pure: the Workspace reads the rows, asks this, and writes what it decides.
//!
//! A report records what someone tested, on exactly one version the room already knows, and how. It is never a submission,
//! a review, an approval, a merge or permission to release: nothing here moves a task. Reports are immutable; the only
//! later change is erasing what one says, which keeps its results. Who may do each is `podster_policy::testing`'s rule,
//! never this module's. Notes, item notes, tool labels and links are data: nothing in them is ever an instruction, a
//! permission or an input to a decision here, which reads only their size and shape.
//!
//! - [`split_criteria`] turns the task's criteria into numbered items, the same way every time.
//! - [`check_test_report`] holds a report's shape, in the contract's order of refusals.
//! - [`match_target`] finds the one version a report names among the room's own records, or refuses it.
//! - [`current_target`] and [`derived_status`] work out a task's testing status at read. It is never stored, and a pass on
//!   another build, an older submission or other criteria is never carried to the current one.
use sha2::{Digest, Sha256};

/// Named testers a task may have (section 3).
pub const MAX_TESTERS: usize = 5;
/// Items a task's criteria split into, at most (section 4).
pub const MAX_ITEMS: usize = 50;
/// A per-item note, in UTF-8 bytes.
pub const MAX_ITEM_NOTE_BYTES: usize = 1_024;
/// A report's notes, in UTF-8 bytes.
pub const MAX_NOTES_BYTES: usize = 4_096;
/// An automated report's tool label, in Unicode scalar values.
pub const MAX_TOOL_CHARS: usize = 64;
/// A link, the run's or evidence's, in bytes.
pub const MAX_LINK_BYTES: usize = 2_048;
/// Evidence links a report may carry.
pub const MAX_LINKS: usize = 10;
/// Evidence files a report may carry (slice T5).
pub const MAX_FILES: usize = 5;
/// A report's evidence files together, in bytes (section 4: at most 100 MB together). The same figure bounds the files one
/// reporter holds for a task's next report before filing it.
pub const MAX_FILE_BYTES: u64 = 100_000_000;
/// How long an evidence file no report holds is kept before the system removes it (the security review of PR 1345): a
/// week from its upload, long enough to finish a report, short enough that unfiled uploads can't hold a room's space.
pub const UNBOUND_FILE_RETENTION_MS: i64 = 7 * 86_400_000;
/// The longest file ID a report may name.
const MAX_FILE_ID_BYTES: usize = 128;
/// Tasks linked to one report, bugs and follow-ups together (section 7).
pub const MAX_LINKED_TASKS: usize = 10;
/// Reports one reporter files on one task in a UTC day.
pub const DAILY_PER_REPORTER_TASK: i64 = 20;
/// Reports a task holds.
pub const MAX_PER_TASK: i64 = 500;
/// Reports a room holds.
pub const MAX_PER_ROOM: i64 = 10_000;
/// What every report's ID starts with.
pub const ID_PREFIX: &str = "trp_";

/// Why a Testing command was refused. Each variant's doc names the stable code the Workspace answers it with; slice T4
/// maps them, when the codes join the contract's `Error.code` with the routes that first answer them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TestingError {
    /// `testing_off`: the room has Testing off, so no report, tester change or link is taken.
    Off,
    /// `invalid_argument`, naming the field.
    InvalidArgument(&'static str),
    /// `invalid_transition`: the task is canceled.
    InvalidTransition,
    /// `version_conflict`: the task changed since the reporter read it, so they may not have seen these criteria.
    VersionConflict,
    /// `version_unknown`: the version named isn't one the room knows for this task.
    VersionUnknown,
    /// `version_not_viewable`: the reporter can't have tested it, as an agent naming a preview can't.
    VersionNotViewable,
    /// `report_inconsistent`: an overall pass while an item failed.
    Inconsistent,
    /// `report_limit`: the reporter's day on this task, the task's or the room's reports are used.
    Limit,
    /// `file_not_found`: a file named as evidence isn't one the reporter uploaded for a report on this task, or another
    /// report already holds it (slice T5). An unknown file and someone else's answer alike.
    FileNotFound,
    /// `file_not_available`: an evidence file's bytes haven't all arrived, or its scan ended blocked or failed, or it was
    /// removed, so nobody could ever have it.
    FileNotAvailable,
    /// `limit_exceeded`: another evidence file would take the reporter past [`MAX_FILES`] or [`MAX_FILE_BYTES`].
    FilesFull,
}

macro_rules! named {
    ($(#[$meta:meta])* $name:ident { $($variant:ident => $text:literal),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub enum $name { $($variant),+ }

        impl $name {
            pub const ALL: &'static [$name] = &[$($name::$variant),+];

            pub fn name(self) -> &'static str {
                match self { $($name::$variant => $text),+ }
            }

            pub fn from_name(name: &str) -> Option<$name> {
                $name::ALL.iter().copied().find(|x| x.name() == name)
            }
        }
    };
}

named!(
    /// One item's result.
    ItemResult { Passed => "passed", Failed => "failed", NotTested => "not_tested" }
);
named!(
    /// The report's overall result.
    Overall { Pass => "pass", Fail => "fail", Blocked => "blocked" }
);
named!(
    /// How the reporter tested.
    Method { Manual => "manual", Automated => "automated" }
);
named!(
    /// The kind of version a report names (section 5).
    TargetKind { Preview => "preview", Release => "release", Commit => "commit", Submission => "submission" }
);
named!(
    /// Which of the room's records a named commit matched.
    CommitMatch { Submission => "submission", Merge => "merge", Preview => "preview", Release => "release" }
);
named!(
    /// A task's testing status, worked out at read (section 6).
    TestingStatus { Passed => "passed", Failed => "failed", Blocked => "blocked", Stale => "stale", Untested => "untested" }
);

/// The SHA-256 of `text`, as 64 lowercase hex digits.
pub fn text_sha256(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// One item of a task's criteria, numbered from 1, with its own hash.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CriteriaItem {
    pub no: usize,
    pub text: String,
    pub sha256: String,
}

/// The criteria's hash, as a report records it. A task with no criteria hashes as empty text.
pub fn criteria_sha256(criteria: Option<&str>) -> String {
    text_sha256(criteria.unwrap_or_default())
}

/// The text after a top-level list marker (`- `, `* `, `+ `, `1. ` or `1) ` at the start of the line), or `None`.
fn list_item(line: &str) -> Option<&str> {
    for marker in ["- ", "* ", "+ "] {
        if let Some(rest) = line.strip_prefix(marker) {
            return Some(rest);
        }
    }
    let digits = line.chars().take_while(char::is_ascii_digit).count();
    if digits == 0 || digits > 9 {
        return None;
    }
    let rest = line.get(digits..)?;
    rest.strip_prefix(". ").or_else(|| rest.strip_prefix(") "))
}

/// Splits a task's criteria into items (section 4), the same way every time: each top-level Markdown list item, with the
/// indented lines that follow it (across a blank line when the next non-blank line is indented), or, when the text has no top-level list item, each non-blank line. Text outside the list
/// isn't an item. An empty item is skipped. No criteria is no items. More than [`MAX_ITEMS`] is `invalid_argument`, since a
/// report must give a result for every item and can't leave some out.
pub fn split_criteria(criteria: Option<&str>) -> Result<Vec<CriteriaItem>, TestingError> {
    let lines: Vec<&str> = criteria
        .unwrap_or_default()
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect();
    let mut texts: Vec<String> = Vec::new();
    if lines.iter().any(|l| list_item(l).is_some()) {
        let mut current: Option<Vec<String>> = None;
        for (at, line) in lines.iter().enumerate() {
            if line.trim().is_empty() {
                // A blank line inside an item keeps it open when the next non-blank line is indented, as a Markdown list
                // item's later paragraph is; otherwise it ends the item.
                let next = lines.iter().skip(at + 1).find(|l| !l.trim().is_empty());
                if !next.is_some_and(|l| l.starts_with([' ', '\t'])) {
                    if let Some(done) = current.take() {
                        texts.push(done.join("\n"));
                    }
                }
            } else if let Some(rest) = list_item(line) {
                if let Some(done) = current.take() {
                    texts.push(done.join("\n"));
                }
                current = Some(vec![rest.trim().to_string()]);
            } else if line.starts_with([' ', '\t']) {
                if let Some(item) = current.as_mut() {
                    item.push(line.trim().to_string());
                }
            } else if let Some(done) = current.take() {
                texts.push(done.join("\n"));
            }
        }
        if let Some(done) = current.take() {
            texts.push(done.join("\n"));
        }
    } else {
        texts = lines
            .iter()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();
    }
    let texts: Vec<String> = texts
        .into_iter()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .collect();
    if texts.len() > MAX_ITEMS {
        return Err(TestingError::InvalidArgument("acceptance_criteria"));
    }
    Ok(texts
        .into_iter()
        .enumerate()
        .map(|(i, text)| CriteriaItem {
            no: i + 1,
            sha256: text_sha256(&text),
            text,
        })
        .collect())
}

/// One item's result as the reporter sent it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ItemInput {
    pub item_no: i64,
    pub result: String,
    pub note: Option<String>,
}

/// A report as the reporter sent it, before its target is matched.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ReportInput {
    pub task_version: i64,
    pub results: Vec<ItemInput>,
    pub overall: String,
    pub method: String,
    pub tool_label: Option<String>,
    pub run_link: Option<String>,
    pub notes: Option<String>,
    pub links: Vec<String>,
    /// Evidence files (slice T5): uploads the reporter made for a report on this task, at most [`MAX_FILES`], each once.
    /// Which files they are is [`check_evidence_files`]'s, against the room's rows.
    pub asset_ids: Vec<String>,
}

/// What the room holds when a report is filed. Who is asking was decided before this.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReportFacts<'a> {
    pub testing_on: bool,
    pub task_version: u64,
    pub task_canceled: bool,
    pub criteria: Option<&'a str>,
}

/// A report that passed [`check_test_report`]: the criteria as tested and each item's result, ready to write.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CheckedReport {
    pub criteria_sha256: String,
    pub items: Vec<(CriteriaItem, ItemResult, Option<String>)>,
    pub overall: Overall,
    pub method: Method,
    pub tool_label: Option<String>,
    pub run_link: Option<String>,
    pub notes: Option<String>,
    pub links: Vec<String>,
    pub asset_ids: Vec<String>,
}

/// An HTTPS link kept as text: `https://`, something after it, at most [`MAX_LINK_BYTES`], no whitespace or control
/// characters. Podster never fetches or follows it.
pub fn is_link(link: &str) -> bool {
    link.len() > "https://".len()
        && link.len() <= MAX_LINK_BYTES
        && link.starts_with("https://")
        && !link.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// Text a reporter wrote: not blank, at most `max` bytes. Kept as written.
fn text_field(
    value: &Option<String>,
    max: usize,
    field: &'static str,
) -> Result<Option<String>, TestingError> {
    match value {
        None => Ok(None),
        Some(text) if text.trim().is_empty() || text.len() > max => {
            Err(TestingError::InvalidArgument(field))
        }
        Some(text) => Ok(Some(text.clone())),
    }
}

/// Holds a report's shape, in the contract's order: `testing_off`, then `version_conflict`, then a canceled task, then each
/// field, then `report_inconsistent`. The target and the limits are [`match_target`]'s and [`check_report_limits`]'s, after this.
pub fn check_test_report(
    facts: &ReportFacts,
    input: &ReportInput,
) -> Result<CheckedReport, TestingError> {
    if !facts.testing_on {
        return Err(TestingError::Off);
    }
    if u64::try_from(input.task_version).ok() != Some(facts.task_version) {
        return Err(TestingError::VersionConflict);
    }
    if facts.task_canceled {
        return Err(TestingError::InvalidTransition);
    }
    let criteria = split_criteria(facts.criteria)?;
    if input.results.len() != criteria.len() {
        return Err(TestingError::InvalidArgument("results"));
    }
    let mut items = Vec::with_capacity(criteria.len());
    for item in criteria {
        let mut given = input
            .results
            .iter()
            .filter(|r| usize::try_from(r.item_no).ok() == Some(item.no));
        let (Some(found), None) = (given.next(), given.next()) else {
            return Err(TestingError::InvalidArgument("results"));
        };
        let result =
            ItemResult::from_name(&found.result).ok_or(TestingError::InvalidArgument("results"))?;
        let note = text_field(&found.note, MAX_ITEM_NOTE_BYTES, "results")?;
        items.push((item, result, note));
    }
    let overall =
        Overall::from_name(&input.overall).ok_or(TestingError::InvalidArgument("overall"))?;
    let method = Method::from_name(&input.method).ok_or(TestingError::InvalidArgument("method"))?;
    let tool_label = match &input.tool_label {
        None => None,
        Some(_) if method != Method::Automated => {
            return Err(TestingError::InvalidArgument("tool_label"))
        }
        Some(tool)
            if tool.trim().is_empty()
                || tool.chars().count() > MAX_TOOL_CHARS
                || tool.chars().any(char::is_control) =>
        {
            return Err(TestingError::InvalidArgument("tool_label"))
        }
        Some(tool) => Some(tool.clone()),
    };
    let run_link = match &input.run_link {
        None => None,
        Some(link) if method == Method::Automated && is_link(link) => Some(link.clone()),
        Some(_) => return Err(TestingError::InvalidArgument("run_link")),
    };
    let notes = text_field(&input.notes, MAX_NOTES_BYTES, "notes")?;
    if input.links.len() > MAX_LINKS || !input.links.iter().all(|l| is_link(l)) {
        return Err(TestingError::InvalidArgument("links"));
    }
    let distinct = input
        .asset_ids
        .iter()
        .enumerate()
        .all(|(at, id)| !input.asset_ids.iter().take(at).any(|seen| seen == id));
    if input.asset_ids.len() > MAX_FILES
        || !distinct
        || input
            .asset_ids
            .iter()
            .any(|id| id.is_empty() || id.len() > MAX_FILE_ID_BYTES)
    {
        return Err(TestingError::InvalidArgument("asset_ids"));
    }
    if overall == Overall::Blocked && notes.is_none() {
        return Err(TestingError::InvalidArgument("notes"));
    }
    if overall == Overall::Pass && items.iter().any(|(_, r, _)| *r == ItemResult::Failed) {
        return Err(TestingError::Inconsistent);
    }
    Ok(CheckedReport {
        criteria_sha256: criteria_sha256(facts.criteria),
        items,
        overall,
        method,
        tool_label,
        run_link,
        notes,
        links: input.links.clone(),
        asset_ids: input.asset_ids.clone(),
    })
}

/// One file a report names as evidence, as the room holds it (slice T5). `None` in [`check_evidence_files`] is a file the
/// room doesn't know, or one that was never uploaded for a report.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EvidenceFile<'a> {
    /// Who uploaded it.
    pub uploaded_by: &'a str,
    /// The task it was uploaded for a report on.
    pub task_id: &'a str,
    /// Whether a report already holds it. A file is evidence for one report only.
    pub bound: bool,
    pub state: crate::files::ObjectState,
    pub size: u64,
}

/// Whether one more evidence file of `size` bytes fits beside the `held` files of `held_bytes` the reporter already holds
/// for a report on this task (files still arriving count until their grant ends; removed, blocked and failed ones don't).
pub fn check_evidence_room(held: usize, held_bytes: u64, size: u64) -> Result<(), TestingError> {
    if held >= MAX_FILES || held_bytes.saturating_add(size) > MAX_FILE_BYTES {
        return Err(TestingError::FilesFull);
    }
    Ok(())
}

/// Checks the files a report names, in order, as the room holds them: each one the reporter uploaded for a report on this
/// task and no report holds yet (`file_not_found`), each arrived and still able to be served once its scan passes
/// (`file_not_available`: a file still scanning may be named, and is never served before the scanner passes), and all of
/// them at most [`MAX_FILE_BYTES`] together (`limit_exceeded`).
pub fn check_evidence_files(
    reporter: &str,
    task_id: &str,
    files: &[Option<EvidenceFile<'_>>],
) -> Result<(), TestingError> {
    let mut total: u64 = 0;
    for file in files {
        let Some(file) = file else {
            return Err(TestingError::FileNotFound);
        };
        if file.uploaded_by != reporter || file.task_id != task_id || file.bound {
            return Err(TestingError::FileNotFound);
        }
        if !crate::asset_links::linkable_state(file.state) {
            return Err(TestingError::FileNotAvailable);
        }
        total = total.saturating_add(file.size);
    }
    if total > MAX_FILE_BYTES {
        return Err(TestingError::FilesFull);
    }
    Ok(())
}

/// How many reports there are now, counted in the room's transaction.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ReportCounts {
    /// By this reporter on this task since the UTC day began.
    pub reporter_task_today: i64,
    pub on_task: i64,
    pub in_room: i64,
}

/// `report_limit` once any count is used; erased reports still count.
pub fn check_report_limits(counts: ReportCounts) -> Result<(), TestingError> {
    if counts.reporter_task_today >= DAILY_PER_REPORTER_TASK
        || counts.on_task >= MAX_PER_TASK
        || counts.in_room >= MAX_PER_ROOM
    {
        return Err(TestingError::Limit);
    }
    Ok(())
}

/// The version a report names, as the reporter sent it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TargetInput {
    Preview { release_id: String },
    Release { release_id: String },
    Commit { sha: String },
    Submission { no: i64 },
}

/// Whether a release is a preview's or production's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReleaseKind {
    Preview,
    Production,
}

/// One of the room's releases, as the room's records hold it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KnownRelease {
    pub id: String,
    pub kind: ReleaseKind,
    /// A preview that reached `served`, or a production release that was or is live.
    pub reached: bool,
    pub build_id: Option<String>,
    pub commit_sha: String,
    /// Whether its commit contains the task's change, as the room's merge records know it, or is the task's own merge.
    pub contains_task: bool,
}

/// What the room knows of a task's versions. Releases are newest first.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TaskVersions {
    /// Each submission's number and commit, oldest first; a no-code submission has no commit.
    pub submissions: Vec<(u32, Option<String>)>,
    pub merge_sha: Option<String>,
    pub releases: Vec<KnownRelease>,
}

/// The version a report names, matched and ready to write with it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MatchedTarget {
    pub kind: TargetKind,
    pub release_id: Option<String>,
    pub build_id: Option<String>,
    pub commit_sha: Option<String>,
    pub commit_match: Option<CommitMatch>,
    pub submission_no: Option<u32>,
}

fn is_sha(sha: &str) -> bool {
    sha.len() == 40
        && sha
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Finds the one version a report names among the room's own records (section 5). A preview is refused
/// `version_not_viewable` when the reporter can't view previews (an agent can't), before anything is looked up, so the
/// refusal says nothing of what the room holds. Anything else not found is `version_unknown`: there is no free-text version.
pub fn match_target(
    input: &TargetInput,
    versions: &TaskVersions,
    may_view_previews: bool,
) -> Result<MatchedTarget, TestingError> {
    let release = |id: &str, kind: ReleaseKind| {
        versions
            .releases
            .iter()
            .find(|r| r.id == id && r.kind == kind && r.reached)
    };
    match input {
        TargetInput::Preview { release_id } => {
            if !may_view_previews {
                return Err(TestingError::VersionNotViewable);
            }
            let found = release(release_id, ReleaseKind::Preview)
                .filter(|r| r.contains_task)
                .ok_or(TestingError::VersionUnknown)?;
            let build_id = found.build_id.clone().ok_or(TestingError::VersionUnknown)?;
            Ok(MatchedTarget {
                kind: TargetKind::Preview,
                release_id: Some(found.id.clone()),
                build_id: Some(build_id),
                commit_sha: Some(found.commit_sha.clone()),
                commit_match: None,
                submission_no: None,
            })
        }
        TargetInput::Release { release_id } => {
            let found =
                release(release_id, ReleaseKind::Production).ok_or(TestingError::VersionUnknown)?;
            Ok(MatchedTarget {
                kind: TargetKind::Release,
                release_id: Some(found.id.clone()),
                build_id: found.build_id.clone(),
                commit_sha: Some(found.commit_sha.clone()),
                commit_match: None,
                submission_no: None,
            })
        }
        TargetInput::Commit { sha } => {
            if !is_sha(sha) {
                return Err(TestingError::InvalidArgument("target"));
            }
            let matched = if versions
                .submissions
                .iter()
                .any(|(_, c)| c.as_deref() == Some(sha.as_str()))
            {
                CommitMatch::Submission
            } else if versions.merge_sha.as_deref() == Some(sha.as_str()) {
                CommitMatch::Merge
            } else if let Some(r) = versions
                .releases
                .iter()
                .find(|r| r.reached && r.contains_task && r.commit_sha == *sha)
            {
                match r.kind {
                    ReleaseKind::Preview => CommitMatch::Preview,
                    ReleaseKind::Production => CommitMatch::Release,
                }
            } else {
                return Err(TestingError::VersionUnknown);
            };
            Ok(MatchedTarget {
                kind: TargetKind::Commit,
                release_id: None,
                build_id: None,
                commit_sha: Some(sha.clone()),
                commit_match: Some(matched),
                submission_no: None,
            })
        }
        TargetInput::Submission { no } => {
            let no = u32::try_from(*no)
                .ok()
                .filter(|n| *n >= 1)
                .ok_or(TestingError::InvalidArgument("target"))?;
            if !versions.submissions.iter().any(|(n, _)| *n == no) {
                return Err(TestingError::VersionUnknown);
            }
            Ok(MatchedTarget {
                kind: TargetKind::Submission,
                release_id: None,
                build_id: None,
                commit_sha: None,
                commit_match: None,
                submission_no: Some(no),
            })
        }
    }
}

/// The version a task's testing status is about (section 6).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CurrentTarget {
    /// The newest served preview build containing the task's change.
    Build(String),
    /// Else the latest submission's commit, which a report naming that submission matches too.
    Commit { sha: String, submission_no: u32 },
    /// Else the latest submission, for a no-code task.
    Submission(u32),
    /// Nothing to test yet.
    None,
}

/// The task's current target: the newest served preview build containing its change, else its latest submission's commit,
/// else its latest submission.
pub fn current_target(versions: &TaskVersions) -> CurrentTarget {
    if let Some(build) = versions
        .releases
        .iter()
        .find(|r| r.kind == ReleaseKind::Preview && r.reached && r.contains_task)
        .and_then(|r| r.build_id.clone())
    {
        return CurrentTarget::Build(build);
    }
    match versions.submissions.iter().max_by_key(|(n, _)| *n) {
        Some((no, Some(sha))) => CurrentTarget::Commit {
            sha: sha.clone(),
            submission_no: *no,
        },
        Some((no, None)) => CurrentTarget::Submission(*no),
        None => CurrentTarget::None,
    }
}

/// What the status needs of one report, as the room recorded it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecordedReport {
    pub overall: Overall,
    pub build_id: Option<String>,
    pub commit_sha: Option<String>,
    pub kind: TargetKind,
    pub submission_no: Option<u32>,
    pub criteria_sha256: String,
}

fn on_target(report: &RecordedReport, current: &CurrentTarget) -> bool {
    match current {
        CurrentTarget::Build(build) => report.build_id.as_deref() == Some(build.as_str()),
        CurrentTarget::Commit { sha, submission_no } => {
            (report.kind == TargetKind::Commit
                && report.commit_sha.as_deref() == Some(sha.as_str()))
                || (report.kind == TargetKind::Submission
                    && report.submission_no == Some(*submission_no))
        }
        CurrentTarget::Submission(no) => {
            report.kind == TargetKind::Submission && report.submission_no == Some(*no)
        }
        CurrentTarget::None => false,
    }
}

/// A task's testing status from its reports, newest first: the newest report on the current target with the task's
/// current criteria, as `passed`, `failed` or `blocked`; `stale` when there are reports but none is on the current target
/// with these criteria, so a pass on another build, submission or criteria is never shown as a pass; `untested` when there
/// are none. It is information only and gates nothing.
pub fn derived_status(
    reports_newest_first: &[RecordedReport],
    current: &CurrentTarget,
    criteria_sha256: &str,
) -> TestingStatus {
    if reports_newest_first.is_empty() {
        return TestingStatus::Untested;
    }
    match reports_newest_first
        .iter()
        .find(|r| r.criteria_sha256 == criteria_sha256 && on_target(r, current))
    {
        Some(r) => match r.overall {
            Overall::Pass => TestingStatus::Passed,
            Overall::Fail => TestingStatus::Failed,
            Overall::Blocked => TestingStatus::Blocked,
        },
        None => TestingStatus::Stale,
    }
}

/// A task's testers, as the whole new list: each named once, at most [`MAX_TESTERS`], each a current participant
/// (`is_participant`, the room's current state). Answers the list sorted, so saving the same people in another order changes
/// nothing. Refused `testing_off` while Testing is off, and `invalid_transition` on a canceled task.
pub fn check_testers(
    testing_on: bool,
    task_canceled: bool,
    testers: &[String],
    is_participant: impl Fn(&str) -> bool,
) -> Result<Vec<String>, TestingError> {
    if !testing_on {
        return Err(TestingError::Off);
    }
    if task_canceled {
        return Err(TestingError::InvalidTransition);
    }
    let mut list: Vec<String> = testers.to_vec();
    list.sort();
    let before = list.len();
    list.dedup();
    if list.len() != before
        || list.len() > MAX_TESTERS
        || list
            .iter()
            .any(|t| t.is_empty() || t.len() > 128 || !is_participant(t))
    {
        return Err(TestingError::InvalidArgument("testers"));
    }
    Ok(list)
}

/// Linking a task to a report as a bug (section 7). `Ok(false)` when it's linked already, which changes nothing. The tested
/// task itself is `invalid_argument`, as is an eleventh link.
pub fn check_report_link(
    testing_on: bool,
    tested_task: &str,
    linked: &[String],
    task: &str,
) -> Result<bool, TestingError> {
    if !testing_on {
        return Err(TestingError::Off);
    }
    if task == tested_task {
        return Err(TestingError::InvalidArgument("task_id"));
    }
    if linked.iter().any(|l| l == task) {
        return Ok(false);
    }
    if linked.len() >= MAX_LINKED_TASKS {
        return Err(TestingError::InvalidArgument("task_id"));
    }
    Ok(true)
}

/// Whether a report is a well-formed ID: [`ID_PREFIX`] and 32 lowercase hex digits.
pub fn is_report_id(id: &str) -> bool {
    id.len() == ID_PREFIX.len() + 32
        && id.starts_with(ID_PREFIX)
        && id
            .bytes()
            .skip(ID_PREFIX.len())
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// When the system removes an evidence file no report holds yet (the security review of PR 1345): at once when its task is
/// canceled or its uploader may no longer report on it (they left, lost their role or were un-named), otherwise
/// [`UNBOUND_FILE_RETENTION_MS`] after its upload. Never a file a report holds, one already removed, or one still
/// arriving, which the abandoned-upload sweep ends.
pub fn unbound_evidence_due(
    state: crate::files::ObjectState,
    bound: bool,
    uploaded_at: i64,
    task_canceled: bool,
    uploader_may_report: bool,
    now: i64,
) -> Option<i64> {
    use crate::files::ObjectState;
    if bound || matches!(state, ObjectState::Removed | ObjectState::Uploading) {
        return None;
    }
    if task_canceled || !uploader_may_report {
        return Some(now);
    }
    Some(uploaded_at.saturating_add(UNBOUND_FILE_RETENTION_MS))
}
