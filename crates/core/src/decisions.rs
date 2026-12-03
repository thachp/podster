//! A room's decision log ([decisions](../../../docs/spec/DECISIONS.md), sections 2 to 4). Pure: the Workspace reads the rows,
//! asks this, and writes what it decides.
//!
//! A decision is an architecture ADR or a lean product or delivery record. It's made `proposed`, edited only while proposed,
//! and then accepted or rejected; a rejected one can be reopened as proposed, and an accepted one can be deprecated or
//! superseded by another accepted record in the same room. Apart from its status, a record can be archived and restored
//! (the architect's ruling 12 of 2026-12-02): archiving hides it from the default list and freezes it, and changes nothing else.
//! Nothing here wakes anyone or gates a task. Who may do each is `podster_policy::decisions`'s rule, never this module's.

/// Decisions in a room, whatever their status. No record is ever deleted while the room lives, so this bounds the room.
pub const MAX_DECISIONS: i64 = 500;
/// A title, in Unicode scalar values, after trimming.
pub const MAX_TITLE_CHARS: usize = 120;
/// Each Markdown field, in UTF-8 bytes, after trimming.
pub const MAX_BODY_BYTES: usize = 16_384;
/// Decider labels on one record.
pub const MAX_DECIDERS: usize = 10;
/// One decider label, in Unicode scalar values, after trimming.
pub const MAX_DECIDER_CHARS: usize = 80;
/// Linked tasks on one record.
pub const MAX_TASK_LINKS: usize = 20;
/// References (pull requests, repository ADRs, documents) on one record.
pub const MAX_REFERENCES: usize = 10;
/// One reference, in bytes: an `https://` URL.
pub const MAX_REFERENCE_BYTES: usize = 500;
/// What every decision's ID starts with.
pub const ID_PREFIX: &str = "dec_";

/// Why a decision command was refused. The Workspace answers each with its stable code.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DecisionError {
    /// `invalid_argument`, naming the field.
    InvalidArgument(&'static str),
    /// `invalid_transition`: a status move the lifecycle doesn't have, or editing a record that's no longer proposed.
    InvalidTransition,
    /// `version_conflict`: the record changed since the caller read it.
    VersionConflict,
    /// `limit_exceeded`: the room already holds [`MAX_DECISIONS`].
    LimitExceeded,
    /// `decision_incomplete`: accepting needs the outcome, rationale and consequences.
    Incomplete,
    /// `invalid_replacement`: superseding needs another accepted record in the same room, and not an archived one.
    InvalidReplacement,
    /// `decision_archived`: an archived record changes only by being restored.
    Archived,
    /// `decisions_off`: the room has Decisions turned off (issue 837, the architect's ruling 16 of 2026-12-02), so no record
    /// is proposed, edited, decided, archived or restored until it's turned on again. Every record stays.
    Off,
}

/// A decision's category, fixed when it's made, since its key's prefix comes from it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Category {
    Architecture,
    Product,
    Delivery,
}

impl Category {
    pub const ALL: [Category; 3] = [
        Category::Architecture,
        Category::Product,
        Category::Delivery,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Category::Architecture => "architecture",
            Category::Product => "product",
            Category::Delivery => "delivery",
        }
    }

    pub fn from_name(name: &str) -> Option<Category> {
        Category::ALL.into_iter().find(|c| c.name() == name)
    }

    /// The key's prefix: `ADR` for architecture, `PDR` for product and `DDR` for delivery.
    pub fn prefix(self) -> &'static str {
        match self {
            Category::Architecture => "ADR",
            Category::Product => "PDR",
            Category::Delivery => "DDR",
        }
    }

    /// Only an ADR has decision drivers and considered options; the lean template leaves them out.
    pub fn has_full_template(self) -> bool {
        self == Category::Architecture
    }
}

/// A decision's status. `superseded` is final; `rejected` only goes back to `proposed` (ruling 12).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DecisionStatus {
    Proposed,
    Accepted,
    Rejected,
    Deprecated,
    Superseded,
}

impl DecisionStatus {
    pub const ALL: [DecisionStatus; 5] = [
        DecisionStatus::Proposed,
        DecisionStatus::Accepted,
        DecisionStatus::Rejected,
        DecisionStatus::Deprecated,
        DecisionStatus::Superseded,
    ];

    pub fn name(self) -> &'static str {
        match self {
            DecisionStatus::Proposed => "proposed",
            DecisionStatus::Accepted => "accepted",
            DecisionStatus::Rejected => "rejected",
            DecisionStatus::Deprecated => "deprecated",
            DecisionStatus::Superseded => "superseded",
        }
    }

    pub fn from_name(name: &str) -> Option<DecisionStatus> {
        DecisionStatus::ALL.into_iter().find(|s| s.name() == name)
    }
}

/// A record's Markdown fields, already cleaned. Empty means not written.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Content {
    pub context: String,
    pub drivers: String,
    pub options: String,
    pub outcome: String,
    pub rationale: String,
    pub consequences: String,
}

/// The record a supersede names, as the room holds it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Replacement {
    /// Whether it's the record being superseded itself.
    pub is_same: bool,
    pub status: DecisionStatus,
    /// Whether it's archived: an archived record can't replace another.
    pub archived: bool,
}

fn has_breaks(text: &str) -> bool {
    text.chars()
        .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
}

/// A title: 1 to [`MAX_TITLE_CHARS`] characters on one line, trimmed.
pub fn clean_title(raw: &str) -> Result<String, DecisionError> {
    let title = raw.trim();
    if title.is_empty() || title.chars().count() > MAX_TITLE_CHARS || has_breaks(title) {
        return Err(DecisionError::InvalidArgument("title"));
    }
    Ok(title.to_string())
}

/// A Markdown field: trimmed, at most [`MAX_BODY_BYTES`], and no control character other than a tab or a line break. It's
/// stored as written: the reader shows it through the inert agent-content path, so nothing in it is ever an instruction.
pub fn clean_body(raw: &str, field: &'static str) -> Result<String, DecisionError> {
    let body = raw.trim();
    let bad = |c: char| c.is_control() && !matches!(c, '\n' | '\r' | '\t');
    if body.len() > MAX_BODY_BYTES || body.chars().any(bad) {
        return Err(DecisionError::InvalidArgument(field));
    }
    Ok(body.to_string())
}

/// Decider labels: at most [`MAX_DECIDERS`], each one line of 1 to [`MAX_DECIDER_CHARS`] characters, trimmed, no repeats.
/// A label is attribution only, and grants nothing.
pub fn clean_deciders(raw: &[String]) -> Result<Vec<String>, DecisionError> {
    if raw.len() > MAX_DECIDERS {
        return Err(DecisionError::InvalidArgument("deciders"));
    }
    let mut cleaned: Vec<String> = Vec::with_capacity(raw.len());
    for label in raw {
        let label = label.trim();
        if label.is_empty()
            || label.chars().count() > MAX_DECIDER_CHARS
            || has_breaks(label)
            || cleaned.iter().any(|seen| seen == label)
        {
            return Err(DecisionError::InvalidArgument("deciders"));
        }
        cleaned.push(label.to_string());
    }
    Ok(cleaned)
}

/// References: at most [`MAX_REFERENCES`] `https://` URLs of up to [`MAX_REFERENCE_BYTES`], with a host, no whitespace or
/// control character, and no repeats. They're shown as text, never as links, and grant nothing; Podster never fetches them.
pub fn clean_references(raw: &[String]) -> Result<Vec<String>, DecisionError> {
    if raw.len() > MAX_REFERENCES {
        return Err(DecisionError::InvalidArgument("references"));
    }
    let mut cleaned: Vec<String> = Vec::with_capacity(raw.len());
    for url in raw {
        let url = url.trim();
        let host = url.strip_prefix("https://").unwrap_or("");
        let host = host.split(['/', '?', '#']).next().unwrap_or("");
        if url.len() > MAX_REFERENCE_BYTES
            || host.is_empty()
            || host.contains('@')
            || url.chars().any(|c| c.is_whitespace() || c.is_control())
            || cleaned.iter().any(|seen| seen == url)
        {
            return Err(DecisionError::InvalidArgument("references"));
        }
        cleaned.push(url.to_string());
    }
    Ok(cleaned)
}

/// Linked task IDs: at most [`MAX_TASK_LINKS`], no repeats. Whether each is a task in this room is the Workspace's to check.
pub fn check_task_links(ids: &[String]) -> Result<(), DecisionError> {
    let repeated = ids
        .iter()
        .enumerate()
        .any(|(i, id)| ids.iter().skip(i + 1).any(|other| other == id));
    if ids.len() > MAX_TASK_LINKS || repeated || ids.iter().any(String::is_empty) {
        return Err(DecisionError::InvalidArgument("task_ids"));
    }
    Ok(())
}

/// The lean template has no drivers or considered options, so a product or delivery record can't hold them.
pub fn check_template(category: Category, content: &Content) -> Result<(), DecisionError> {
    if category.has_full_template() {
        return Ok(());
    }
    if !content.drivers.is_empty() {
        return Err(DecisionError::InvalidArgument("drivers"));
    }
    if !content.options.is_empty() {
        return Err(DecisionError::InvalidArgument("options"));
    }
    Ok(())
}

/// A new record fits only while the room holds fewer than [`MAX_DECISIONS`].
pub fn check_room_limit(held: i64) -> Result<(), DecisionError> {
    if held >= MAX_DECISIONS {
        return Err(DecisionError::LimitExceeded);
    }
    Ok(())
}

/// The record's key: its category's prefix and a number of at least four digits, such as `ADR-0001`.
pub fn key(category: Category, number: i64) -> String {
    format!("{}-{number:04}", category.prefix())
}

/// The caller must have read the record's current version.
pub fn check_version(current: i64, sent: i64) -> Result<(), DecisionError> {
    if current != sent {
        return Err(DecisionError::VersionConflict);
    }
    Ok(())
}

/// A new proposal says why it's needed: its context can't be empty (issue 832). Only a new one: a record made before this
/// rule, or one whose context an edit empties, stays valid.
pub fn check_proposal(content: &Content) -> Result<(), DecisionError> {
    if content.context.is_empty() {
        return Err(DecisionError::InvalidArgument("context"));
    }
    Ok(())
}

/// Whether a decision write may go ahead with the room's Decisions switch as it is (issue 837, ruling 16): only while it's on.
/// Checked after who is asking, and before anything about the record, so a room with Decisions off always answers as off.
/// Reads never ask this: those who may read keep reading every record while it's off.
pub fn check_on(on: bool) -> Result<(), DecisionError> {
    if on {
        Ok(())
    } else {
        Err(DecisionError::Off)
    }
}

/// An archived record is frozen: no edit and no status change until it's restored. Checked before any other rule, so an
/// archived record is always answered as archived.
pub fn check_not_archived(archived: bool) -> Result<(), DecisionError> {
    if archived {
        return Err(DecisionError::Archived);
    }
    Ok(())
}

/// Archiving or restoring: `archive` true archives a record that isn't archived, and false restores one that is. Any status
/// may be archived, and restoring gives back the record as it was, its status untouched. Asking for what already holds is
/// `invalid_transition`.
pub fn check_archive_change(archived: bool, archive: bool) -> Result<(), DecisionError> {
    if archived == archive {
        return Err(DecisionError::InvalidTransition);
    }
    Ok(())
}

/// A record's content changes only while it's proposed. After that, only its status moves.
pub fn check_editable(status: DecisionStatus) -> Result<(), DecisionError> {
    if status != DecisionStatus::Proposed {
        return Err(DecisionError::InvalidTransition);
    }
    Ok(())
}

/// Whether the lifecycle has this move at all, before what it needs.
pub fn can_move(from: DecisionStatus, to: DecisionStatus) -> bool {
    use DecisionStatus::*;
    matches!(
        (from, to),
        (Proposed, Accepted)
            | (Proposed, Rejected)
            | (Rejected, Proposed)
            | (Accepted, Deprecated)
            | (Accepted, Superseded)
            | (Deprecated, Superseded)
    )
}

/// Decides a status change. Accepting needs the outcome, rationale and consequences. Superseding needs a replacement that's
/// another accepted record in the same room, not archived, and only superseding may name one. Reopening, rejected back to
/// proposed, needs nothing: the record is then edited and accepted as any proposal is.
pub fn decide_status(
    from: DecisionStatus,
    to: DecisionStatus,
    content: &Content,
    replacement: Option<Replacement>,
) -> Result<(), DecisionError> {
    if !can_move(from, to) {
        return Err(DecisionError::InvalidTransition);
    }
    match (to, replacement) {
        (DecisionStatus::Superseded, None) => Err(DecisionError::InvalidReplacement),
        (DecisionStatus::Superseded, Some(r))
            if r.is_same || r.archived || r.status != DecisionStatus::Accepted =>
        {
            Err(DecisionError::InvalidReplacement)
        }
        (DecisionStatus::Superseded, Some(_)) => Ok(()),
        (_, Some(_)) => Err(DecisionError::InvalidArgument("superseded_by")),
        (DecisionStatus::Accepted, None)
            if content.outcome.is_empty()
                || content.rationale.is_empty()
                || content.consequences.is_empty() =>
        {
            Err(DecisionError::Incomplete)
        }
        (_, None) => Ok(()),
    }
}
