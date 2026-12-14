//! A submission's Agent work log (issue 980; [AGENT-WORK-LOG.md](../../../docs/spec/AGENT-WORK-LOG.md)). Pure: the
//! Workspace reads the rows, asks this, and writes what it decides. Who may attach, read, share or end a log is
//! `podster_policy`'s rule, never this module's.
//!
//! A log is optional evidence beside a submission, in labelled parts that are never merged: what Podster recorded (derived
//! at read and never stored, so no client can send it), what Runner observed (only from an agent paired through Runner),
//! what the agent says ([`Reported`]: four short lists), and, only with its controller's opt-in, prompt excerpts. Every
//! field is closed: there is no free "transcript" or "details" field, so a log can't grow into one.
//!
//! **Refusal, never partial storage** (section 7). [`check`] refuses a whole log with [`WorkLogError::Secret`] if any of
//! its text holds a secret of a fixed shape ([`holds_secret`], the set Runner redacts, held to the shared fixture
//! `crates/core/tests/secret-shapes.txt`), and with [`WorkLogError::InvalidArgument`] for a control or hidden character.
//! Nothing of a refused log is stored, logged or put in an event; the client redacts and sends it again.
//!
//! A log's text is data. Nothing in it is ever an instruction, a permission or an input to a decision here or anywhere:
//! review, merge and release never read a log (section 8).

use icu_normalizer::DecomposingNormalizerBorrowed;
use icu_properties::props::{DefaultIgnorableCodePoint, GeneralCategory};
use icu_properties::{CodePointMapData, CodePointSetData};

/// Items in each of the agent's four lists.
pub const MAX_ITEMS: usize = 10;
/// One item, in Unicode scalar values, after trimming.
pub const MAX_ITEM_CHARS: usize = 280;
/// Prompt excerpts one log may carry (owner's Q1, accepted 2026-12-05: at most 3 of 1 KB, opt-in, always reviewed).
pub const MAX_EXCERPTS: usize = 3;
/// One prompt excerpt, in UTF-8 bytes, after trimming.
pub const MAX_EXCERPT_BYTES: usize = 1024;
/// How long a draft waits for its controller before it's erased and the submission shows "Not provided" (section 5).
pub const DRAFT_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000;

/// Why a work-log command was refused. The Workspace answers each with its stable code.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WorkLogError {
    /// `invalid_argument`, naming the field: an empty log, too many items, an item too long or empty, a line break in an
    /// item, or a control or hidden character anywhere.
    InvalidArgument(&'static str),
    /// `work_log_secret` (422): some text holds a secret of a fixed shape. Nothing of the log is kept.
    Secret,
    /// `work_log_closed` (409): the submission isn't the task's latest, or isn't waiting for review any more.
    Closed,
    /// `work_log_exists` (409): the submission already has its one log, in any state.
    Exists,
    /// `not_allowed` (403): the log carries prompt excerpts, but its agent's controller hasn't turned them on, or the agent
    /// is paired through Runner, which never has them or "share without review"; or a controller's edit wrote an excerpt
    /// rather than removing one.
    ExcerptsOff,
    /// `version_conflict` (409): the log changed since the caller read it.
    VersionConflict,
    /// `invalid_transition` (409): a move the log's lifecycle doesn't have from its state, such as sharing a shared log,
    /// editing a shared one (shared logs are immutable), or withdrawing a draft.
    InvalidTransition,
}

/// How a log came: sent by the agent through MCP, or drafted by Runner on its owner's machine.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkLogSource {
    Runner,
    Mcp,
}

impl WorkLogSource {
    pub const ALL: [WorkLogSource; 2] = [WorkLogSource::Runner, WorkLogSource::Mcp];

    pub fn name(self) -> &'static str {
        match self {
            WorkLogSource::Runner => "runner",
            WorkLogSource::Mcp => "mcp",
        }
    }

    pub fn from_name(name: &str) -> Option<WorkLogSource> {
        WorkLogSource::ALL.into_iter().find(|s| s.name() == name)
    }
}

/// A log's state (section 5). `draft` is seen only by the submitting agent and its controller; `shared` as its submission
/// is read; the last three hold no content, only who ended it and when.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkLogState {
    Draft,
    Shared,
    Omitted,
    Withdrawn,
    Removed,
}

impl WorkLogState {
    pub const ALL: [WorkLogState; 5] = [
        WorkLogState::Draft,
        WorkLogState::Shared,
        WorkLogState::Omitted,
        WorkLogState::Withdrawn,
        WorkLogState::Removed,
    ];

    pub fn name(self) -> &'static str {
        match self {
            WorkLogState::Draft => "draft",
            WorkLogState::Shared => "shared",
            WorkLogState::Omitted => "omitted",
            WorkLogState::Withdrawn => "withdrawn",
            WorkLogState::Removed => "removed",
        }
    }

    pub fn from_name(name: &str) -> Option<WorkLogState> {
        WorkLogState::ALL.into_iter().find(|s| s.name() == name)
    }

    /// Whether a log in this state still holds its text. Omitting, withdrawing and removing erase it in the same write.
    pub fn holds_content(self) -> bool {
        matches!(self, WorkLogState::Draft | WorkLogState::Shared)
    }
}

/// What the agent says (section 2): four short lists, each at most [`MAX_ITEMS`] items of [`MAX_ITEM_CHARS`]. The
/// agent's claims, always labelled "The agent says", never facts.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Reported {
    /// Instructions that shaped the result, in the agent's words or by item.
    pub instructions: Vec<String>,
    /// Important choices or pivots.
    pub choices: Vec<String>,
    /// What it checked.
    pub checked: Vec<String>,
    /// What it couldn't verify.
    pub unverified: Vec<String>,
}

impl Reported {
    /// Each list with its wire name, in the order a log shows them.
    pub fn lists(&self) -> [(&'static str, &Vec<String>); 4] {
        [
            ("instructions", &self.instructions),
            ("choices", &self.choices),
            ("checked", &self.checked),
            ("unverified", &self.unverified),
        ]
    }
}

/// A log as a client sends it, before [`check`]: the agent's lists and any prompt excerpts. Items and excerpts are as
/// sent; [`check`] answers them trimmed.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LogBody {
    pub reported: Reported,
    pub excerpts: Vec<String>,
}

/// Checks a log's text whole, and answers it trimmed. Limits and characters first, so a hidden character can't keep a
/// secret from being seen, then secrets. Any refusal refuses the whole log: nothing of it is to be kept. A log needs at
/// least one item; one that carries Runner's observed part is [`check_with_observed`]'s.
pub fn check(body: &LogBody) -> Result<LogBody, WorkLogError> {
    check_with_observed(body, false)
}

/// [`check`], where `observed` says the log carries Runner's observed part ([`Observed`], checked by [`check_observed`]):
/// that part counts on its own, so the agent's lists may then be empty (ruling 104, Q4).
pub fn check_with_observed(body: &LogBody, observed: bool) -> Result<LogBody, WorkLogError> {
    let mut out = LogBody::default();
    let mut items = 0;
    for (field, list) in body.reported.lists() {
        if list.len() > MAX_ITEMS {
            return Err(WorkLogError::InvalidArgument(field));
        }
        let mut kept = Vec::with_capacity(list.len());
        for item in list {
            let item = item.trim();
            if item.is_empty()
                || item.chars().count() > MAX_ITEM_CHARS
                || item.chars().any(|c| c == '\n' || hidden(c))
            {
                return Err(WorkLogError::InvalidArgument(field));
            }
            kept.push(item.to_string());
        }
        items += kept.len();
        match field {
            "instructions" => out.reported.instructions = kept,
            "choices" => out.reported.choices = kept,
            "checked" => out.reported.checked = kept,
            _ => out.reported.unverified = kept,
        }
    }
    if items == 0 && !observed {
        return Err(WorkLogError::InvalidArgument("work_log"));
    }
    if body.excerpts.len() > MAX_EXCERPTS {
        return Err(WorkLogError::InvalidArgument("excerpts"));
    }
    for excerpt in &body.excerpts {
        let excerpt = excerpt.trim();
        if excerpt.is_empty()
            || excerpt.len() > MAX_EXCERPT_BYTES
            || excerpt.chars().any(|c| c != '\n' && hidden(c))
        {
            return Err(WorkLogError::InvalidArgument("excerpts"));
        }
        out.excerpts.push(excerpt.to_string());
    }
    let texts = out
        .reported
        .lists()
        .into_iter()
        .flat_map(|(_, list)| list.iter())
        .chain(out.excerpts.iter());
    for text in texts {
        if holds_secret(text) {
            return Err(WorkLogError::Secret);
        }
    }
    Ok(out)
}

/// Providers Runner runs (ruling 104, Q1): the observed part's `provider` is one of these, never free text.
pub const OBSERVED_PROVIDERS: [&str; 2] = ["anthropic", "openai"];
/// A model's name, in characters from `[A-Za-z0-9._:-]`.
pub const MAX_OBSERVED_MODEL_CHARS: usize = 100;
/// Tool entries, each a distinct name with its call count.
pub const MAX_OBSERVED_TOOLS: usize = 50;
/// A tool's name, in characters from `[A-Za-z0-9_.-]`.
pub const MAX_OBSERVED_TOOL_CHARS: usize = 64;
/// Refused-call entries, each a distinct tool and code with its count.
pub const MAX_OBSERVED_REFUSED: usize = 50;
/// A refusal's code, in characters from `[a-z0-9_]`.
pub const MAX_OBSERVED_CODE_CHARS: usize = 64;
/// Hosts reached, and hosts on the allow-list refused, each list.
pub const MAX_OBSERVED_HOSTS: usize = 50;
/// A host name, in bytes: a lowercase DNS name.
pub const MAX_OBSERVED_HOST_BYTES: usize = 253;
/// Changed paths, from git (AGENT-WORK-LOG.md section 2).
pub const MAX_OBSERVED_FILES: usize = 200;
/// One changed path, in UTF-8 bytes.
pub const MAX_OBSERVED_PATH_BYTES: usize = 1024;
/// The branch Runner pushed, in bytes.
pub const MAX_OBSERVED_BRANCH_BYTES: usize = 255;
/// How far after the submission, by the room's clock, Runner's run end may be (ruling 104's amendment of 2026-12-14): a
/// machine's clock a little ahead of the server's must not refuse a log. Past it, `invalid_argument`.
pub const OBSERVED_CLOCK_TOLERANCE_MS: i64 = 5 * 60 * 1000;
/// The largest count any entry may carry; a tool's or a refusal's is at least 1.
pub const MAX_OBSERVED_COUNT: u64 = 100_000;

/// One tool Runner let run, with how many times.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ToolCount {
    pub name: String,
    pub count: u64,
}

/// Calls of one tool Runner's policy refused with one code, with how many.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RefusedCount {
    pub tool: String,
    pub code: String,
    pub count: u64,
}

/// What Runner says it observed of the run (AGENT-WORK-LOG.md section 2, ruling 104): fixed fields, nothing free. Taken only
/// from an agent whose request proves its Runner pairing (`podster_policy::work_log::may_attach_observed`), and labelled
/// "Reported by Runner on its owner's machine": Podster can't prove Runner's own code wrote it. Hosts not on the room's
/// allow-list are only counted (`hosts_not_listed`), never named. "Tests: not run by Runner" is Podster's fixed words at
/// read, not a field.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Observed {
    /// When the run started and ended, in epoch milliseconds.
    pub run_started_at: i64,
    pub run_ended_at: i64,
    /// One of [`OBSERVED_PROVIDERS`].
    pub provider: String,
    pub model: String,
    pub tools: Vec<ToolCount>,
    pub refused: Vec<RefusedCount>,
    pub hosts_reached: Vec<String>,
    /// Hosts on the allow-list that the run's egress refused.
    pub hosts_refused: Vec<String>,
    /// How many hosts off the allow-list the egress refused; never their names.
    pub hosts_not_listed: u64,
    pub files_changed: Vec<String>,
    /// The branch and commit Runner pushed; none for a no-code task.
    pub branch: Option<String>,
    pub commit_sha: Option<String>,
}

/// What [`check_observed`] holds the observed part to, from the submission's own row.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ObservedFacts<'a> {
    /// The commit the submission recorded, as stored.
    pub submission_commit: Option<&'a str>,
    /// The task is a no-code task.
    pub no_code: bool,
    /// When the submission was recorded, in epoch milliseconds.
    pub submitted_at: i64,
}

/// Checks Runner's observed part whole (ruling 104, Q1 and Q3): every limit and character rule, every string through
/// [`hidden`] and [`holds_secret`] as the agent's lists are, a run that ended no later than
/// [`OBSERVED_CLOCK_TOLERANCE_MS`] after the submission, and a commit
/// that is the submission's own (none, with no branch, for a no-code task). Any refusal refuses the whole log.
pub fn check_observed(o: &Observed, facts: ObservedFacts) -> Result<(), WorkLogError> {
    let bad = |field: &'static str| Err(WorkLogError::InvalidArgument(field));
    if o.run_started_at <= 0
        || o.run_ended_at < o.run_started_at
        || o.run_ended_at
            > facts
                .submitted_at
                .saturating_add(OBSERVED_CLOCK_TOLERANCE_MS)
    {
        return bad("observed.run");
    }
    if !OBSERVED_PROVIDERS.contains(&o.provider.as_str()) {
        return bad("observed.provider");
    }
    if !charset(&o.model, MAX_OBSERVED_MODEL_CHARS, |c| {
        c.is_ascii_alphanumeric() || "._:-".contains(c)
    }) {
        return bad("observed.model");
    }
    let tool_name = |name: &str| {
        charset(name, MAX_OBSERVED_TOOL_CHARS, |c| {
            c.is_ascii_alphanumeric() || "_.-".contains(c)
        })
    };
    let counted = |count: u64| (1..=MAX_OBSERVED_COUNT).contains(&count);
    if o.tools.len() > MAX_OBSERVED_TOOLS
        || !o
            .tools
            .iter()
            .all(|t| tool_name(&t.name) && counted(t.count))
        || !distinct(o.tools.iter().map(|t| t.name.as_str()))
    {
        return bad("observed.tools");
    }
    if o.refused.len() > MAX_OBSERVED_REFUSED
        || !o.refused.iter().all(|r| {
            tool_name(&r.tool)
                && charset(&r.code, MAX_OBSERVED_CODE_CHARS, |c| {
                    c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_'
                })
                && counted(r.count)
        })
        || !distinct(
            o.refused
                .iter()
                .map(|r| format!("{}\u{0}{}", r.tool, r.code)),
        )
    {
        return bad("observed.refused");
    }
    for (field, hosts) in [
        ("observed.hosts_reached", &o.hosts_reached),
        ("observed.hosts_refused", &o.hosts_refused),
    ] {
        if hosts.len() > MAX_OBSERVED_HOSTS
            || !hosts.iter().all(|h| host_name(h))
            || !distinct(hosts.iter().map(String::as_str))
        {
            return bad(field);
        }
    }
    if o.hosts_not_listed > MAX_OBSERVED_COUNT {
        return bad("observed.hosts_not_listed");
    }
    if o.files_changed.len() > MAX_OBSERVED_FILES
        || !o.files_changed.iter().all(|p| changed_path(p))
        || !distinct(o.files_changed.iter().map(String::as_str))
    {
        return bad("observed.files_changed");
    }
    if o.branch.as_deref().is_some_and(|b| !branch_name(b)) {
        return bad("observed.branch");
    }
    if o.commit_sha.as_deref().is_some_and(|c| {
        c.len() != 40
            || !c
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    }) {
        return bad("observed.commit_sha");
    }
    if facts.no_code {
        if o.branch.is_some() || o.commit_sha.is_some() {
            return bad("observed.commit_sha");
        }
    } else if o.commit_sha.as_deref() != facts.submission_commit {
        return bad("observed.commit_sha");
    }
    for text in observed_texts(o) {
        if text.chars().any(hidden) {
            return bad("observed");
        }
    }
    if observed_texts(o).any(holds_secret) {
        return Err(WorkLogError::Secret);
    }
    Ok(())
}

/// Every string of the observed part, for the character and secret checks.
fn observed_texts(o: &Observed) -> impl Iterator<Item = &str> {
    [o.provider.as_str(), o.model.as_str()]
        .into_iter()
        .chain(o.tools.iter().map(|t| t.name.as_str()))
        .chain(
            o.refused
                .iter()
                .flat_map(|r| [r.tool.as_str(), r.code.as_str()]),
        )
        .chain(o.hosts_reached.iter().map(String::as_str))
        .chain(o.hosts_refused.iter().map(String::as_str))
        .chain(o.files_changed.iter().map(String::as_str))
        .chain(o.branch.as_deref())
        .chain(o.commit_sha.as_deref())
}

/// 1 to `max` characters, each `ok`.
fn charset(text: &str, max: usize, ok: impl Fn(char) -> bool) -> bool {
    !text.is_empty() && text.chars().count() <= max && text.chars().all(ok)
}

/// No two the same.
fn distinct<T: Ord>(items: impl Iterator<Item = T>) -> bool {
    let mut all: Vec<T> = items.collect();
    let n = all.len();
    all.sort();
    all.dedup();
    all.len() == n
}

/// A lowercase DNS name of at most [`MAX_OBSERVED_HOST_BYTES`]: labels of 1 to 63 of `[a-z0-9-]`, none starting or ending
/// with `-`. Punycode (`xn--`) labels are names like any other.
fn host_name(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= MAX_OBSERVED_HOST_BYTES
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

/// A path git reported changed: 1 to [`MAX_OBSERVED_PATH_BYTES`] bytes, relative (no leading `/`), and no `..` segment.
/// Hidden and control characters are refused with every other string.
fn changed_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= MAX_OBSERVED_PATH_BYTES
        && !path.starts_with('/')
        && path.split('/').all(|segment| segment != "..")
}

/// A branch name by git's ref rules (`git check-ref-format --branch`), at most [`MAX_OBSERVED_BRANCH_BYTES`]: no ASCII
/// control, space or any of `~^:?*[\`; no `..`, `@{` or `//`; not `@`; no leading or trailing `/`; no segment starting
/// with `.` or ending `.lock`; not ending with `.`; and not starting with `-`.
fn branch_name(branch: &str) -> bool {
    !branch.is_empty()
        && branch.len() <= MAX_OBSERVED_BRANCH_BYTES
        && branch != "@"
        && !branch.starts_with('-')
        && !branch.starts_with('/')
        && !branch.ends_with('/')
        && !branch.ends_with('.')
        && !branch.contains("..")
        && !branch.contains("@{")
        && !branch.contains("//")
        && !branch
            .chars()
            .any(|c| c.is_ascii_control() || " ~^:?*[\\\u{7f}".contains(c))
        && branch
            .split('/')
            .all(|segment| !segment.starts_with('.') && !segment.ends_with(".lock"))
}

/// What [`decide_attach`] needs about the submission and its log, all from the room's current state.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AttachFacts {
    /// The submission is the task's latest.
    pub latest: bool,
    /// The task is still waiting for review of it: nobody approved it, asked for changes or cancelled the task.
    pub awaiting_review: bool,
    /// The submission's log, in any state, if it has one.
    pub existing: Option<WorkLogState>,
    /// The log carries prompt excerpts.
    pub has_excerpts: bool,
    /// The agent may send prompt excerpts: its controller turned them on, and it isn't paired through Runner (excerpts are
    /// MCP only, owner's Q1). Policy decides it from the agent's settings ([`WorkLogSettings`]).
    pub excerpts_on: bool,
    /// The agent's controller turned "share without review" on for it.
    pub share_without_review: bool,
}

/// Whether a log may be attached to this submission now (section 8), and the state it's stored in: one log a submission,
/// only while it's the latest and still waiting for review, and excerpts only with the controller's opt-in. It's
/// [`WorkLogState::Shared`] at once only with "share without review" on and no excerpts (section 5: a log with excerpts
/// is always reviewed), and a [`WorkLogState::Draft`] for its controller otherwise. Who may attach is policy's; this is
/// what.
pub fn decide_attach(facts: AttachFacts) -> Result<WorkLogState, WorkLogError> {
    if !facts.latest || !facts.awaiting_review {
        return Err(WorkLogError::Closed);
    }
    if facts.existing.is_some() {
        return Err(WorkLogError::Exists);
    }
    if facts.has_excerpts && !facts.excerpts_on {
        return Err(WorkLogError::ExcerptsOff);
    }
    Ok(if facts.share_without_review && !facts.has_excerpts {
        WorkLogState::Shared
    } else {
        WorkLogState::Draft
    })
}

/// An agent's work-log settings (section 5 and owner's Q1), on its `Principal`. Both are off by default, and only its
/// controller or an admin of its organization changes them (`podster_policy::work_log_settings`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct WorkLogSettings {
    /// A log it sends with no excerpts is shared at once, without its controller's review.
    pub share_without_review: bool,
    /// It may send prompt excerpts, at most [`MAX_EXCERPTS`] of [`MAX_EXCERPT_BYTES`], each log always reviewed.
    pub prompt_excerpts: bool,
}

/// What a settings write does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SettingsChange {
    /// The settings already say this: nothing is written and no event is recorded.
    Unchanged,
    /// The new settings, to write with their event.
    Changed(WorkLogSettings),
}

/// Whether the agent's settings may become `requested` (owner's Q1): an agent paired through Runner can have neither
/// turned on ([`WorkLogError::ExcerptsOff`], answered `not_allowed`). Prompt excerpts are MCP only, since Runner never
/// quotes a person; and Runner's sharing follows its owner's review on their machine (Q2), so "share without review" stays
/// off for it until the spec says Runner may share without review (architect 2026-12-14). Turning either off is always
/// allowed. Asking for what's already set changes nothing.
pub fn decide_settings(
    current: WorkLogSettings,
    requested: WorkLogSettings,
    runner_paired: bool,
) -> Result<SettingsChange, WorkLogError> {
    if runner_paired && (requested.prompt_excerpts || requested.share_without_review) {
        return Err(WorkLogError::ExcerptsOff);
    }
    Ok(if requested == current {
        SettingsChange::Unchanged
    } else {
        SettingsChange::Changed(requested)
    })
}

/// Whether a controller's edit of a draft kept only excerpts the draft already had (section 5: they may remove an
/// excerpt, never write or change one, since an excerpt is a person's own words). `after` must be `before` with some
/// excerpts left out, in the same order.
pub fn excerpts_only_removed(before: &[String], after: &[String]) -> bool {
    let mut rest = before.iter();
    after.iter().all(|kept| rest.any(|had| had == kept))
}

/// A move on an existing log (AGENT-WORK-LOG.md section 5). Who may make each is policy's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkLogMove {
    /// Its controller changes an agent-written item, or removes an item or excerpt, of a draft.
    Edit,
    /// Its controller shares a draft with whoever reads the submission. Shared logs never change again.
    Share,
    /// Its controller leaves a draft out: erased, and the submission shows "Not provided".
    Omit,
    /// Its controller (or the agent's organization's admins after control moved) takes a shared log back: erased.
    Withdraw,
    /// The room's owner or a human admin removes a shared log, for example after a leaked secret: erased.
    Remove,
}

impl WorkLogMove {
    /// The state the log is in after the move.
    pub fn to(self) -> WorkLogState {
        match self {
            WorkLogMove::Edit => WorkLogState::Draft,
            WorkLogMove::Share => WorkLogState::Shared,
            WorkLogMove::Omit => WorkLogState::Omitted,
            WorkLogMove::Withdraw => WorkLogState::Withdrawn,
            WorkLogMove::Remove => WorkLogState::Removed,
        }
    }
}

/// What [`decide_move`] needs, all from the room's current state.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MoveFacts {
    /// The log's state now.
    pub state: WorkLogState,
    /// The log's version now, and the one the caller read.
    pub version: i64,
    pub asked_version: i64,
    /// The submission is the task's latest and the task is still waiting for review of it.
    pub open: bool,
    /// The draft has waited past [`DRAFT_TTL_MS`].
    pub expired: bool,
}

/// Whether the move may be made now (section 5): a draft is edited, shared or omitted only while its submission is open
/// and the draft hasn't expired, and a shared log is withdrawn or removed at any time; everything else is
/// `invalid_transition`. The caller's version is checked last, so a refusal says what the state is, not that it moved.
pub fn decide_move(mv: WorkLogMove, facts: MoveFacts) -> Result<WorkLogState, WorkLogError> {
    match mv {
        WorkLogMove::Edit | WorkLogMove::Share | WorkLogMove::Omit => {
            if facts.state != WorkLogState::Draft {
                return Err(WorkLogError::InvalidTransition);
            }
            if !facts.open || facts.expired {
                return Err(WorkLogError::Closed);
            }
        }
        WorkLogMove::Withdraw | WorkLogMove::Remove => {
            if facts.state != WorkLogState::Shared {
                return Err(WorkLogError::InvalidTransition);
            }
        }
    }
    if facts.version != facts.asked_version {
        return Err(WorkLogError::VersionConflict);
    }
    Ok(mv.to())
}

/// Whether a draft attached at `attached_at` has waited past [`DRAFT_TTL_MS`] at `now`, and so is to be erased.
pub fn draft_expired(attached_at: i64, now: i64) -> bool {
    now.saturating_sub(attached_at) >= DRAFT_TTL_MS
}

/// The longest the room's sweep of expired drafts waits after sweeps that failed in a row.
pub const SWEEP_BACKOFF_MAX_MS: i64 = 5 * 60 * 1000;

/// When the room's alarm should next sweep expired drafts (section 5): when the oldest draft still held reaches its week,
/// `oldest_attached_at` being that draft's attach time, or never while no draft is held. After `failures` sweeps that
/// failed in a row, never sooner than its backoff: a second, doubled for each failure, up to [`SWEEP_BACKOFF_MAX_MS`],
/// so a sweep that keeps failing can't spin the alarm.
pub fn sweep_due(oldest_attached_at: Option<i64>, now: i64, failures: u32) -> Option<i64> {
    let due = oldest_attached_at?.saturating_add(DRAFT_TTL_MS);
    let not_before = if failures == 0 {
        now
    } else {
        now.saturating_add((1000_i64 << failures.min(9)).min(SWEEP_BACKOFF_MAX_MS))
    };
    Some(due.max(not_before))
}

/// A character no log text may hold: a control character (the caller allows the line feed where it may be), any Unicode
/// format character (Cf, ZWJ and ZWNJ included), a surrogate, private-use or unassigned code point, any space but the plain
/// one, a line or paragraph separator, any other default-ignorable code point, and the blank Braille pattern. Runner marks
/// the same set, and combining marks too, before it sends anything, so a log it drafted never holds one. Combining marks
/// are kept here, since many scripts need them; [`holds_secret`] looks through them instead.
pub fn hidden(c: char) -> bool {
    if c == ' ' {
        return false;
    }
    if c.is_control() || c == '\u{2800}' {
        return true;
    }
    matches!(
        CodePointMapData::<GeneralCategory>::new().get(c),
        GeneralCategory::Format
            | GeneralCategory::Surrogate
            | GeneralCategory::PrivateUse
            | GeneralCategory::Unassigned
            | GeneralCategory::SpaceSeparator
            | GeneralCategory::LineSeparator
            | GeneralCategory::ParagraphSeparator
    ) || CodePointSetData::new::<DefaultIgnorableCodePoint>().contains(c)
}

/// Letters from other scripts that read as a Latin letter, each followed by the letter it's read as: Cyrillic and Greek
/// look-alikes, so `pаssword` with a Cyrillic `а` can't hide a key's name. Runner keeps the same table
/// (`apps/runner/src/core/results.ts`, `CONFUSABLES`), and its test holds the two equal.
pub const CONFUSABLES: &str = "АAВBЕEКKМMНHОOРPСCТTХXУYІIЈJЅSаaеeоoрpсcуyхxіiјjѕsԁdԛqԝwһhΑAΒBΕEΖZΗHΙIΚKΜMΝNΟOΡPΤTΥYΧXοoνvαaιi";

/// The text as a reader would take it, for [`holds_secret`]: NFKD, the compatibility fold (so fullwidth and other
/// compatibility forms read as plain letters) taken apart (so an accented letter is its letter and a mark), with every
/// mark taken out (nonspacing, spacing and enclosing), and each look-alike in [`CONFUSABLES`] read as its Latin letter.
/// NFKD rather than NFKC: composing would join a mark to the letter before it, and the mark would stay.
pub fn fold_for_secrets(text: &str) -> Vec<char> {
    let category = CodePointMapData::<GeneralCategory>::new();
    let table: Vec<char> = CONFUSABLES.chars().collect();
    DecomposingNormalizerBorrowed::new_nfkd()
        .normalize(text)
        .chars()
        .filter(|c| {
            !matches!(
                category.get(*c),
                GeneralCategory::NonspacingMark
                    | GeneralCategory::SpacingMark
                    | GeneralCategory::EnclosingMark
            )
        })
        .map(|c| {
            table
                .chunks(2)
                .find(|pair| pair.first() == Some(&c))
                .and_then(|pair| pair.get(1).copied())
                .unwrap_or(c)
        })
        .collect()
}

/// Whether the text holds a secret of a fixed shape: Runner's set (`apps/runner/src/core/results.ts`, `SECRETS`), as
/// written there and held to the same fixture. It looks at the text as sent and as [`fold_for_secrets`] reads it, so a
/// mark inside a token, a fullwidth token or a look-alike letter in a key's name can't keep it from being seen.
pub fn holds_secret(text: &str) -> bool {
    let raw: Vec<char> = text.chars().collect();
    shapes_in(&raw) || shapes_in(&fold_for_secrets(text))
}

/// Which items of each list the controller changed, in the lists' own order: `true` for an item the agent didn't write
/// as it stands. For the "edited by" mark (AGENT-WORK-LOG.md section 5; the demo's "· edited by Sam"), which shows that a
/// person changed the agent's words and grants nothing.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct EditMarks {
    pub instructions: Vec<bool>,
    pub choices: Vec<bool>,
    pub checked: Vec<bool>,
    pub unverified: Vec<bool>,
}

impl EditMarks {
    /// No item changed: as the agent attached it.
    pub fn none_for(reported: &Reported) -> EditMarks {
        EditMarks {
            instructions: vec![false; reported.instructions.len()],
            choices: vec![false; reported.choices.len()],
            checked: vec![false; reported.checked.len()],
            unverified: vec![false; reported.unverified.len()],
        }
    }

    /// Each list's marks with its wire name, in the order [`Reported::lists`] gives.
    pub fn lists(&self) -> [(&'static str, &Vec<bool>); 4] {
        [
            ("instructions", &self.instructions),
            ("choices", &self.choices),
            ("checked", &self.checked),
            ("unverified", &self.unverified),
        ]
    }

    /// Whether any item is marked.
    pub fn any(&self) -> bool {
        self.lists()
            .iter()
            .any(|(_, marks)| marks.iter().any(|m| *m))
    }
}

/// The marks after an edit from `before` (with `marks`) to `after`. Within each list, an item of `after` that is the same
/// text as an item still unclaimed in `before` keeps that item's mark, so removing or reordering items marks nothing;
/// any other item is the editor's own words and is marked. A missing or short mark list reads as unmarked.
pub fn edit_marks(before: &Reported, marks: &EditMarks, after: &Reported) -> EditMarks {
    fn one(before: &[String], marks: &[bool], after: &[String]) -> Vec<bool> {
        let mut unclaimed: Vec<Option<(&String, bool)>> = before
            .iter()
            .enumerate()
            .map(|(i, item)| Some((item, marks.get(i).copied().unwrap_or(false))))
            .collect();
        after
            .iter()
            .map(|item| {
                let found = unclaimed
                    .iter_mut()
                    .find(|slot| slot.is_some_and(|(text, _)| text == item));
                match found {
                    Some(slot) => slot.take().is_some_and(|(_, mark)| mark),
                    None => true,
                }
            })
            .collect()
    }
    EditMarks {
        instructions: one(
            &before.instructions,
            &marks.instructions,
            &after.instructions,
        ),
        choices: one(&before.choices, &marks.choices, &after.choices),
        checked: one(&before.checked, &marks.checked, &after.checked),
        unverified: one(&before.unverified, &marks.unverified, &after.unverified),
    }
}

/// The submission's commit as a log may copy it: a full commit ID, 40 to 64 lowercase hex digits, as the room's table
/// holds it. Anything else is left out rather than refused, so a log never fails on what the submission recorded.
pub fn recorded_commit(sha: Option<&str>) -> Option<&str> {
    sha.filter(|s| {
        (40..=64).contains(&s.len())
            && s.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

fn shapes_in(t: &[char]) -> bool {
    (0..t.len()).any(|i| shape_at(t, i))
}

fn alnum(c: char) -> bool {
    c.is_ascii_alphanumeric()
}

/// `[A-Za-z0-9_-]`, the body of most token shapes.
fn token(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

/// Whether `t[i..]` starts with `prefix`, compared exactly or ignoring ASCII case.
fn starts(t: &[char], i: usize, prefix: &str, any_case: bool) -> bool {
    let mut at = i;
    for p in prefix.chars() {
        match t.get(at) {
            Some(c) if *c == p || (any_case && c.eq_ignore_ascii_case(&p)) => at += 1,
            _ => return false,
        }
    }
    true
}

/// How many characters from `t[i]` on satisfy `ok`.
fn run(t: &[char], i: usize, ok: impl Fn(char) -> bool) -> usize {
    t.get(i..)
        .unwrap_or_default()
        .iter()
        .take_while(|c| ok(**c))
        .count()
}

/// No ASCII letter or digit right before `t[i]`: the lookbehind most shapes need, since `_` may come before one.
fn free_before(t: &[char], i: usize) -> bool {
    i == 0 || t.get(i - 1).is_none_or(|c| !alnum(*c))
}

/// Whether one of the fixed shapes starts at `t[i]`.
fn shape_at(t: &[char], i: usize) -> bool {
    let free = free_before(t, i);
    private_key(t, i)
        || github_token(t, i)
        || (starts(t, i, "sk-ant-", false) && run(t, i + 7, token) >= 8)
        || (starts(t, i, "github_pat_", false) && run(t, i + 11, |c| alnum(c) || c == '_') >= 20)
        || (free && starts(t, i, "sk-", false) && run(t, i + 3, token) >= 20)
        || (free && aws_key(t, i))
        || (free && slack_token(t, i))
        || (free && starts(t, i, "AIza", false) && run(t, i + 4, token) >= 30)
        || (free && stripe_key(t, i))
        || (free && jwt(t, i))
        || (free && bearer(t, i))
        || (free && named_value(t, i))
}

/// `-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----`.
fn private_key(t: &[char], i: usize) -> bool {
    if !starts(t, i, "-----BEGIN ", false) {
        return false;
    }
    let from = i + 11;
    let label = run(t, from, |c| {
        c.is_ascii_uppercase() || c.is_ascii_digit() || c == ' '
    });
    // `[A-Z0-9 ]*` may give back what `PRIVATE KEY-----` needs: try every end of the label.
    (0..=label).any(|n| starts(t, from + n, "PRIVATE KEY-----", false))
}

/// `gh[pousr]_` and 20 or more of `[A-Za-z0-9_-]`, where a dot counts as one only when one of those follows it.
fn github_token(t: &[char], i: usize) -> bool {
    if !(starts(t, i, "gh", false)
        && t.get(i + 2).is_some_and(|c| "pousr".contains(*c))
        && t.get(i + 3) == Some(&'_'))
    {
        return false;
    }
    let mut at = i + 4;
    let mut count = 0;
    while let Some(c) = t.get(at) {
        if token(*c) || (*c == '.' && t.get(at + 1).is_some_and(|n| token(*n))) {
            count += 1;
            at += 1;
        } else {
            break;
        }
    }
    count >= 20
}

/// `(AKIA|ASIA)[0-9A-Z]{16}` with no letter or digit after it.
fn aws_key(t: &[char], i: usize) -> bool {
    (starts(t, i, "AKIA", false) || starts(t, i, "ASIA", false))
        && run(t, i + 4, |c| c.is_ascii_uppercase() || c.is_ascii_digit()) >= 16
        && t.get(i + 20).is_none_or(|c| !alnum(*c))
}

/// `xox[abposr]-[A-Za-z0-9-]{10,}`.
fn slack_token(t: &[char], i: usize) -> bool {
    starts(t, i, "xox", false)
        && t.get(i + 3).is_some_and(|c| "abposr".contains(*c))
        && t.get(i + 4) == Some(&'-')
        && run(t, i + 5, |c| alnum(c) || c == '-') >= 10
}

/// `[rs]k_(live|test)_[0-9A-Za-z]{16,}`.
fn stripe_key(t: &[char], i: usize) -> bool {
    if !(t.get(i).is_some_and(|c| *c == 'r' || *c == 's') && t.get(i + 1) == Some(&'k')) {
        return false;
    }
    ["_live_", "_test_"]
        .iter()
        .any(|mode| starts(t, i + 2, mode, false) && run(t, i + 8, alnum) >= 16)
}

/// `eyJ` and three dot-joined runs of `[A-Za-z0-9_-]`, each at least 8 (the first counted with its `eyJ`'s tail).
fn jwt(t: &[char], i: usize) -> bool {
    if !starts(t, i, "eyJ", false) {
        return false;
    }
    let first = run(t, i + 3, token);
    if first < 8 || t.get(i + 3 + first) != Some(&'.') {
        return false;
    }
    let second_at = i + 4 + first;
    let second = run(t, second_at, token);
    second >= 8
        && t.get(second_at + second) == Some(&'.')
        && run(t, second_at + second + 1, token) >= 8
}

/// `(bearer|token)\s+[A-Za-z0-9._~+/=-]{20,}`, in any case.
fn bearer(t: &[char], i: usize) -> bool {
    ["bearer", "token"].iter().any(|word| {
        let n = word.len();
        if !starts(t, i, word, true) {
            return false;
        }
        let gap = run(t, i + n, char::is_whitespace);
        gap >= 1 && run(t, i + n + gap, |c| alnum(c) || "._~+/=-".contains(c)) >= 20
    })
}

/// A secret's name, `["']?\s*[:=]\s*["']?`, then 8 or more characters that aren't space, a quote or a bracket, unless
/// they start `[redacted]`. The name is one of `api[_-]?key`, `secret`, `token`, `password`, `passwd`,
/// `private[_-]?key` and `access[_-]?key`, in any case.
fn named_value(t: &[char], i: usize) -> bool {
    let names = [
        "apikey",
        "api_key",
        "api-key",
        "secret",
        "token",
        "password",
        "passwd",
        "privatekey",
        "private_key",
        "private-key",
        "accesskey",
        "access_key",
        "access-key",
    ];
    names.iter().any(|name| {
        if !starts(t, i, name, true) {
            return false;
        }
        let mut at = i + name.len();
        if t.get(at).is_some_and(|c| *c == '"' || *c == '\'') {
            at += 1;
        }
        at += run(t, at, char::is_whitespace);
        if !t.get(at).is_some_and(|c| *c == ':' || *c == '=') {
            return false;
        }
        at += 1;
        at += run(t, at, char::is_whitespace);
        if t.get(at).is_some_and(|c| *c == '"' || *c == '\'') {
            at += 1;
        }
        !starts(t, at, "[redacted]", true)
            && run(t, at, |c| !c.is_whitespace() && !"\"'[]".contains(c)) >= 8
    })
}
