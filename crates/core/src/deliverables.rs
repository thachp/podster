//! A task's deliverable: what its contributor is asked to hand in (issue 977, `docs/spec/DELIVERABLES.md`, the architect's
//! ruling 81). Pure: the Workspace reads the task's row and the room's switch, asks this, and writes what it decides.
//!
//! A deliverable is one to four labels from a fixed list ([`DeliverableType`]) and an optional text saying what to submit
//! and where. It is a label and nothing else: it never sets or blocks `no_code`, never changes what a submission needs,
//! never passes or fails one and never moves a task. Nothing here, nor in `podster_policy`, reads the text for meaning:
//! only its size and whether it's blank. Who may change a deliverable is `TaskAction::Update`'s rule, and who may turn the
//! room's requirement on or off is `podster_policy::deliverables`'s.
//!
//! - [`check_create`] holds a new task's deliverable, and the room's requirement ([`room_requires`]).
//! - [`check_update`] works out a task's deliverable after an `update_task`, and whether it changed.
//! - [`decide_update`] is `Command::Update` with a deliverable: a changed one is a material change, as changed instructions
//!   or criteria are, so an accepted task goes back to `offered`.
//! - [`settings_change`] says whether saving the room's switch changes it.

use crate::field_rules::FieldRule;
use crate::{
    decide_with, require_status, require_version, Command, CoreError, Decision, Observed, Task,
    TaskPatch, TaskStatus,
};

/// Labels a deliverable carries, at most (section 3).
pub const MAX_TYPES: usize = 4;
/// A deliverable's text, in UTF-8 bytes (section 3).
pub const MAX_TEXT_BYTES: usize = 4 * 1024;
/// Whether a room made from now on starts requiring a deliverable on new tasks (section 5): on. A room with no recorded
/// setting, which is every room that existed before deliverables shipped, doesn't ([`room_requires`]).
pub const NEW_ROOM_REQUIRES: bool = true;
/// The room's switch changed. Its subject is the room; IDs only, notifying nobody.
pub const SETTINGS_CHANGED: &str = "deliverables.settings_changed";

/// One deliverable label: a code from section 3's fixed list. The codes are the room's stored values and the API's, never
/// change and are never reused; a retired code would stay readable. A code is a label: it grants no repository token,
/// submission, review, approval, merge, release, deploy or payment, and nothing that decides those reads it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum DeliverableType {
    /// A code change in the room's repository.
    PullRequest,
    /// A design or a Demo mockup, linked.
    Mockup,
    /// A record on the room's Decisions page, proposed, linked to the task.
    Decision,
    /// A design note, PRD or spec, linked from the Brief.
    Document,
    /// Tasks on the board, a cycle plan or both.
    TaskPlan,
    /// A review of a named pull request at a named commit.
    CodeReview,
    /// A test report on the task and the version tested.
    TestReport,
    /// An answer in the submission's note.
    Note,
    /// Described in the text, which is then required.
    Other,
}

impl DeliverableType {
    /// The fixed list, in its order: the order a task's labels are kept and shown in.
    pub const ALL: [DeliverableType; 9] = [
        DeliverableType::PullRequest,
        DeliverableType::Mockup,
        DeliverableType::Decision,
        DeliverableType::Document,
        DeliverableType::TaskPlan,
        DeliverableType::CodeReview,
        DeliverableType::TestReport,
        DeliverableType::Note,
        DeliverableType::Other,
    ];

    /// The stable code.
    pub fn name(self) -> &'static str {
        match self {
            DeliverableType::PullRequest => "pull_request",
            DeliverableType::Mockup => "mockup",
            DeliverableType::Decision => "decision",
            DeliverableType::Document => "document",
            DeliverableType::TaskPlan => "task_plan",
            DeliverableType::CodeReview => "code_review",
            DeliverableType::TestReport => "test_report",
            DeliverableType::Note => "note",
            DeliverableType::Other => "other",
        }
    }

    /// The label a reader is shown.
    pub fn label(self) -> &'static str {
        match self {
            DeliverableType::PullRequest => "Pull request",
            DeliverableType::Mockup => "Mockup",
            DeliverableType::Decision => "Proposed decision",
            DeliverableType::Document => "Document",
            DeliverableType::TaskPlan => "Tasks and plan",
            DeliverableType::CodeReview => "Code review",
            DeliverableType::TestReport => "Test report",
            DeliverableType::Note => "Written answer",
            DeliverableType::Other => "Other",
        }
    }

    /// The type a code names, compared exactly: no trimming, no case folding.
    pub fn from_name(name: &str) -> Option<DeliverableType> {
        DeliverableType::ALL.into_iter().find(|t| t.name() == name)
    }
}

/// A task's deliverable. The default, no labels and no text, is **Not specified**, as every task made before deliverables
/// reads. Only [`check_create`] and [`check_update`] make one from what a client sent, so a value from them always holds
/// the rules: 1 to [`MAX_TYPES`] distinct labels in the list's order, text only beside labels, and text whenever `other`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Deliverable {
    pub types: Vec<DeliverableType>,
    pub text: Option<String>,
}

impl Deliverable {
    /// Whether the task has a deliverable: one label or more. A task without one reads as Not specified.
    pub fn is_specified(&self) -> bool {
        !self.types.is_empty()
    }

    /// The labels' codes, in the list's order.
    pub fn codes(&self) -> Vec<&'static str> {
        self.types.iter().map(|t| t.name()).collect()
    }

    /// The labels as the room stores them: their codes joined by commas, empty for Not specified.
    pub fn stored_types(&self) -> String {
        self.codes().join(",")
    }

    /// Reads back what [`Deliverable::stored_types`] stored, with the row's text. `None` for a row the rules can't have
    /// written, which the room treats as corrupt rather than guess at.
    pub fn from_stored(types: &str, text: Option<&str>) -> Option<Deliverable> {
        let codes: Vec<String> = if types.is_empty() {
            Vec::new()
        } else {
            types.split(',').map(str::to_string).collect()
        };
        let parsed = parse_types(&codes).ok()?;
        let stored = Deliverable {
            types: parsed,
            text: text.map(str::to_string),
        };
        (shape(&stored).is_ok() && stored.stored_types() == types).then_some(stored)
    }
}

fn types_refused(rule: FieldRule) -> CoreError {
    CoreError::InvalidField {
        field: "deliverable_types",
        rule,
    }
}

/// The labels a client sent, kept in the list's order whatever order they came in. An unknown code is
/// `deliverable_type_unknown`; more than [`MAX_TYPES`] or one code twice is `invalid_argument` on `deliverable_types`, as
/// the contract's `maxItems` and `uniqueItems` say. An empty list is Not specified, never refused here.
pub fn parse_types(codes: &[String]) -> Result<Vec<DeliverableType>, CoreError> {
    let mut types = Vec::with_capacity(codes.len().min(MAX_TYPES));
    for code in codes {
        let found = DeliverableType::from_name(code)
            .ok_or_else(|| types_refused(FieldRule::DeliverableTypeUnknown))?;
        types.push(found);
    }
    if types.len() > MAX_TYPES {
        return Err(CoreError::InvalidArgument("deliverable_types"));
    }
    types.sort_unstable();
    if types.windows(2).any(|pair| pair.first() == pair.last()) {
        return Err(CoreError::InvalidArgument("deliverable_types"));
    }
    Ok(types)
}

/// Text a client sent: not blank, at most [`MAX_TEXT_BYTES`] (`too_long`).
fn check_text(text: &str) -> Result<(), CoreError> {
    if text.trim().is_empty() {
        return Err(CoreError::InvalidArgument("deliverable_text"));
    }
    if text.len() > MAX_TEXT_BYTES {
        return Err(CoreError::InvalidField {
            field: "deliverable_text",
            rule: FieldRule::TooLong(MAX_TEXT_BYTES),
        });
    }
    Ok(())
}

/// The rules every deliverable holds, whatever the room requires: text only beside a label (`deliverable_required` on
/// `deliverable_types`), and text whenever the labels include `other` (`deliverable_text_required`).
fn shape(deliverable: &Deliverable) -> Result<(), CoreError> {
    if let Some(text) = &deliverable.text {
        check_text(text)?;
        if deliverable.types.is_empty() {
            return Err(types_refused(FieldRule::DeliverableRequired));
        }
    }
    if deliverable.types.contains(&DeliverableType::Other) && deliverable.text.is_none() {
        return Err(CoreError::InvalidField {
            field: "deliverable_text",
            rule: FieldRule::DeliverableTextRequired,
        });
    }
    Ok(())
}

/// Whether the room requires a deliverable on new tasks, from its recorded setting. A room with none recorded, as every
/// room that existed before deliverables shipped, doesn't: nothing is backfilled.
pub fn room_requires(setting: Option<bool>) -> bool {
    setting.unwrap_or(false)
}

/// A new task's deliverable, from `create_task`'s `deliverable_types` (absent is none) and `deliverable_text`, checked
/// after who is asking. `required` is [`room_requires`]: while on, a task with no label is `deliverable_required`. The
/// refusals come in this order: an unknown code, a malformed list, malformed text, the room's requirement, text with no
/// label, `other` without text.
pub fn check_create(
    required: bool,
    types: &[String],
    text: Option<&str>,
) -> Result<Deliverable, CoreError> {
    let deliverable = Deliverable {
        types: parse_types(types)?,
        text: text.map(str::to_string),
    };
    if let Some(text) = text {
        check_text(text)?;
    }
    if required && !deliverable.is_specified() {
        return Err(types_refused(FieldRule::DeliverableRequired));
    }
    shape(&deliverable)?;
    Ok(deliverable)
}

/// What an `update_task` sent about the deliverable. `None` is a field left out, which keeps what the task has.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DeliverablePatch {
    /// The whole new list. An empty list clears the deliverable.
    pub types: Option<Vec<String>>,
    /// The new text, or `Some(None)` (JSON null) to clear it.
    pub text: Option<Option<String>>,
}

impl DeliverablePatch {
    /// Whether the update named neither field.
    pub fn is_empty(&self) -> bool {
        self.types.is_none() && self.text.is_none()
    }
}

/// The task's deliverable after an update, and whether it changed. `current` is what the task has now, Not specified for
/// a task without one. Sending what's there changes nothing. A task left without a deliverable stays valid through every
/// command, even while the room requires one: only taking away the labels a task has is refused then
/// (`deliverable_required`). The other refusals are [`check_create`]'s.
pub fn check_update(
    required: bool,
    current: &Deliverable,
    patch: &DeliverablePatch,
) -> Result<(Deliverable, bool), CoreError> {
    let types = match &patch.types {
        Some(codes) => parse_types(codes)?,
        None => current.types.clone(),
    };
    let text = match &patch.text {
        Some(text) => {
            if let Some(text) = text {
                check_text(text)?;
            }
            text.clone()
        }
        None => current.text.clone(),
    };
    let next = Deliverable { types, text };
    if required && current.is_specified() && !next.is_specified() {
        return Err(types_refused(FieldRule::DeliverableRequired));
    }
    shape(&next)?;
    let changed = next != *current;
    Ok((next, changed))
}

/// What [`decide_update`] decided: the task and its events, as [`crate::decide`] gives them, and the deliverable to store,
/// `Some` only when it changed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DeliverableDecision {
    pub decision: Decision,
    pub deliverable: Option<Deliverable>,
}

/// What an `update_task` asks of the deliverable, beside its [`TaskPatch`].
#[derive(Clone, Copy, Debug)]
pub struct DeliverableUpdate<'a> {
    /// [`room_requires`].
    pub required: bool,
    /// What the task has now, Not specified for a task without one.
    pub current: &'a Deliverable,
    pub patch: &'a DeliverablePatch,
}

/// `Command::Update` on a task with its deliverable. The version and the task's status are checked first, as for any
/// update, then the deliverable ([`check_update`]), then the rest of the patch. A changed deliverable is a material change,
/// as changed instructions or criteria are: an accepted task goes back to `offered` and its assignee is told
/// (`task.offered`); otherwise it's `task.updated`. An update naming only the deliverable is a whole update, as one naming
/// only the title is, and one naming no field at all is still refused (`invalid_argument` on `patch`). Who may send it is `TaskAction::Update`'s
/// rule, asked before this.
pub fn decide_update(
    task: &Task,
    actor: &str,
    version: u64,
    patch: TaskPatch,
    deliverable: DeliverableUpdate<'_>,
    observed: &Observed,
) -> Result<DeliverableDecision, CoreError> {
    require_version(task, version)?;
    require_status(
        task,
        &[TaskStatus::Open, TaskStatus::Offered, TaskStatus::Accepted],
    )?;
    let sent = !deliverable.patch.is_empty();
    let (next, changed) = if sent {
        check_update(deliverable.required, deliverable.current, deliverable.patch)?
    } else {
        (deliverable.current.clone(), false)
    };
    let edit = sent.then_some(changed);
    let decision = decide_with(
        task,
        actor,
        Command::Update { version, patch },
        observed,
        edit,
    )?;
    Ok(DeliverableDecision {
        decision,
        deliverable: changed.then_some(next),
    })
}

/// Whether saving the room's switch as `enabled` changes it. Saving what's there changes nothing: no new policy version
/// and no event.
pub fn settings_change(current: bool, enabled: bool) -> bool {
    current != enabled
}
