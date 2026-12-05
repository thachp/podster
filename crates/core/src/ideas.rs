//! A room's Ideas inbox ([ideas](../../../docs/spec/IDEAS.md), phase 1, recognition only). Pure: the Workspace reads the
//! rows, asks this, and writes what it decides.
//!
//! An idea is a person's note to the room: "this isn't working" or "this would be better". It wakes nobody, assigns nothing
//! and gates nothing. It's sent `new`; its sender may edit or withdraw it while it's new; a triager accepts it (with a task, in
//! the same transaction), rejects it or marks it a duplicate; a rejected or duplicate idea may be reopened as new; accepted is
//! final. Apart from its status, an idea that isn't new may be archived and restored, and its sender may erase its text at any
//! time, which keeps an ID-only row so the month's count stays right. Who may do each is `podster_policy::ideas`'s rule, never
//! this module's. Idea text is data: nothing in it is ever an instruction, a permission or an input to a decision here.
//!
//! **Agent ideas** (issue 952): a room's owner may also let its member agents send ideas, write-only, behind a second switch
//! that counts only while Ideas is on ([`check_agent_submit`]). An agent's month is its own, [`AGENT_MONTHLY_LIMIT`] in each
//! room, and never a person's; agents together also take a smaller share of what the room takes, so they can't fill the
//! inbox before people. An agent's idea is triaged as any idea, by a person, and is never rewarded ([`reward_eligible`]).

/// The room's monthly limit per person when its owner hasn't set one: the issue's pilot figure.
pub const DEFAULT_MONTHLY_LIMIT: i64 = 3;
/// The smallest monthly limit the owner may set.
pub const MIN_MONTHLY_LIMIT: i64 = 1;
/// The largest monthly limit the owner may set.
pub const MAX_MONTHLY_LIMIT: i64 = 20;
/// Ideas a room takes in one hour, from everyone.
pub const ROOM_HOURLY: i64 = 30;
/// One hour, in milliseconds.
pub const HOUR_MS: i64 = 60 * 60 * 1000;
/// Ideas in `new` a room holds at once, so an unread inbox can't grow without bound.
pub const MAX_NEW: i64 = 200;
/// Ideas a room holds in every state. No row is ever deleted while the room lives, so this bounds the room.
pub const MAX_IDEAS: i64 = 5_000;
/// A title, in Unicode scalar values, after trimming.
pub const MAX_TITLE_CHARS: usize = 120;
/// A description, in UTF-8 bytes, after trimming.
pub const MAX_DESCRIPTION_BYTES: usize = 8_192;
/// A reject reason, in Unicode scalar values, after trimming.
pub const MAX_REASON_CHARS: usize = 280;
/// Files one idea may carry at once (IDEAS.md, section 8).
pub const MAX_ATTACHMENTS: usize = 3;
/// The bytes one idea's files may hold together, within the upload policy's own 100 MB a file.
pub const MAX_ATTACHMENT_BYTES: u64 = 100_000_000;
/// Ideas one agent may send in one room each calendar month (UTC), fixed on the server (issue 952). Its own count, apart from
/// every person's monthly limit, so an agent never uses a person's ideas and the owner's limit for people doesn't move it.
pub const AGENT_MONTHLY_LIMIT: i64 = 3;
/// Ideas a room takes in one hour from all its agents together, inside [`ROOM_HOURLY`].
pub const AGENT_ROOM_HOURLY: i64 = 10;
/// Agents' ideas in `new` a room holds at once, inside [`MAX_NEW`], so agents can't fill the inbox before people do.
pub const AGENT_MAX_NEW: i64 = 50;
/// What every idea's ID starts with.
pub const ID_PREFIX: &str = "idea_";
/// What every idea's key starts with, before its number.
pub const KEY_PREFIX: &str = "IDEA";

/// Why an idea command was refused. The Workspace answers each with its stable code.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum IdeaError {
    /// `invalid_argument`, naming the field.
    InvalidArgument(&'static str),
    /// `invalid_transition`: a move the lifecycle doesn't have from here, such as reopening a new idea, changing an archived
    /// one, or erasing one that's already erased.
    InvalidTransition,
    /// `already_triaged`: the idea isn't `new` any more, so it can't be edited, withdrawn or triaged again.
    AlreadyTriaged,
    /// `version_conflict`: the idea changed since the caller read it. Two triagers acting at once: one wins.
    VersionConflict,
    /// `ideas_off`: the room has Ideas off, so nobody may send one.
    Off,
    /// `agent_ideas_off`: the room has Ideas on, but its owner hasn't let agents send ideas (issue 952).
    AgentsOff,
    /// `idea_blocked`: the room's owner or a human admin blocked this person from sending ideas here.
    Blocked,
    /// `idea_limit`: the sender used the month's ideas. They may send again from `resets_at`, in milliseconds, UTC.
    Limit { resets_at: i64 },
    /// `ideas_full`: the room has taken all it takes for now: its hourly figure, its open inbox or its total.
    Full,
    /// `self_triage`: a triager never triages their own idea.
    SelfTriage,
    /// `limit_exceeded`: the idea already carries as many files, or as many bytes, as it may.
    AttachmentsFull,
}

/// An idea's status. `accepted` is final; `rejected` and `duplicate` only go back to `new`; `withdrawn` is final.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IdeaStatus {
    New,
    Accepted,
    Rejected,
    Duplicate,
    Withdrawn,
}

impl IdeaStatus {
    pub const ALL: [IdeaStatus; 5] = [
        IdeaStatus::New,
        IdeaStatus::Accepted,
        IdeaStatus::Rejected,
        IdeaStatus::Duplicate,
        IdeaStatus::Withdrawn,
    ];

    pub fn name(self) -> &'static str {
        match self {
            IdeaStatus::New => "new",
            IdeaStatus::Accepted => "accepted",
            IdeaStatus::Rejected => "rejected",
            IdeaStatus::Duplicate => "duplicate",
            IdeaStatus::Withdrawn => "withdrawn",
        }
    }

    pub fn from_name(name: &str) -> Option<IdeaStatus> {
        IdeaStatus::ALL.into_iter().find(|s| s.name() == name)
    }
}

/// A move on an idea's status. Who may make each is policy's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IdeaMove {
    /// A triager takes it, with a new or an existing task.
    Accept,
    /// A triager doesn't take it.
    Reject,
    /// A triager names another idea or task in the room it repeats.
    Duplicate,
    /// A triager takes back a reject or a duplicate.
    Reopen,
    /// The sender pulls it back while it's new.
    Withdraw,
}

impl IdeaMove {
    /// Whether the move is a triager's, which a triager never makes on their own idea.
    pub fn is_triage(self) -> bool {
        matches!(
            self,
            IdeaMove::Accept | IdeaMove::Reject | IdeaMove::Duplicate | IdeaMove::Reopen
        )
    }
}

/// An idea as the room holds it, for a decision about it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct IdeaState {
    pub status: IdeaStatus,
    pub archived: bool,
    pub erased: bool,
}

/// Refuses a move from a status that isn't `new`: already triaged, or `invalid_transition` once it's withdrawn.
fn require_new(status: IdeaStatus) -> Result<(), IdeaError> {
    match status {
        IdeaStatus::New => Ok(()),
        IdeaStatus::Withdrawn => Err(IdeaError::InvalidTransition),
        IdeaStatus::Accepted | IdeaStatus::Rejected | IdeaStatus::Duplicate => {
            Err(IdeaError::AlreadyTriaged)
        }
    }
}

/// Decides a status move and answers the status it leads to. An archived idea is frozen until it's restored, and an erased
/// one has nothing left to triage, so either refuses every move with `invalid_transition` before anything else.
pub fn decide_move(idea: IdeaState, step: IdeaMove) -> Result<IdeaStatus, IdeaError> {
    if idea.archived || idea.erased {
        return Err(IdeaError::InvalidTransition);
    }
    match step {
        IdeaMove::Accept => require_new(idea.status).map(|()| IdeaStatus::Accepted),
        IdeaMove::Reject => require_new(idea.status).map(|()| IdeaStatus::Rejected),
        IdeaMove::Duplicate => require_new(idea.status).map(|()| IdeaStatus::Duplicate),
        IdeaMove::Withdraw => require_new(idea.status).map(|()| IdeaStatus::Withdrawn),
        IdeaMove::Reopen => match idea.status {
            IdeaStatus::Rejected | IdeaStatus::Duplicate => Ok(IdeaStatus::New),
            _ => Err(IdeaError::InvalidTransition),
        },
    }
}

/// The sender edits the title and description only while the idea is `new`, so the triager judges what was sent.
pub fn check_editable(idea: IdeaState) -> Result<(), IdeaError> {
    if idea.archived || idea.erased {
        return Err(IdeaError::InvalidTransition);
    }
    require_new(idea.status)
}

/// A triager never triages their own idea, nor one their own agent sent (issue 952): `controller` is the person who controlled
/// the sending agent when it sent the idea, as the room recorded it, and `None` for a person's idea. Checked after who is
/// asking and before anything about the idea's state.
///
/// The one exception (the architect, PR 973's review): the controller may archive or restore their own agent's idea
/// (`archiving`), so an idea their agent sent never sticks in a room where they are the only triager. They still never
/// accept, reject, mark duplicate or reopen it. A person's own idea allows no exception.
pub fn check_not_own(
    submitter: &str,
    controller: Option<&str>,
    triager: &str,
    archiving: bool,
) -> Result<(), IdeaError> {
    if submitter == triager || (controller == Some(triager) && !archiving) {
        return Err(IdeaError::SelfTriage);
    }
    Ok(())
}

/// Archiving or restoring: `archive` true archives an idea that isn't archived, false restores one that is. A `new` idea
/// can't be archived, so nothing waiting for triage is hidden; asking for what already holds is `invalid_transition`.
pub fn check_archive_change(idea: IdeaState, archive: bool) -> Result<(), IdeaError> {
    if idea.archived == archive || (archive && idea.status == IdeaStatus::New) {
        return Err(IdeaError::InvalidTransition);
    }
    Ok(())
}

/// Erasing the idea's text, at the sender's request, in any state. Once: an erased idea has nothing left to erase. Answers the
/// status it leaves: a `new` idea is also withdrawn, since there is nothing left to triage; any other keeps its status.
pub fn decide_erase(idea: IdeaState) -> Result<IdeaStatus, IdeaError> {
    if idea.erased {
        return Err(IdeaError::InvalidTransition);
    }
    Ok(match idea.status {
        IdeaStatus::New => IdeaStatus::Withdrawn,
        other => other,
    })
}

/// The caller must have read the idea's current version.
pub fn check_version(current: i64, sent: i64) -> Result<(), IdeaError> {
    if current != sent {
        return Err(IdeaError::VersionConflict);
    }
    Ok(())
}

fn has_breaks(text: &str) -> bool {
    text.chars()
        .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
}

/// A title: 1 to [`MAX_TITLE_CHARS`] characters on one line, trimmed.
pub fn clean_title(raw: &str) -> Result<String, IdeaError> {
    let title = raw.trim();
    if title.is_empty() || title.chars().count() > MAX_TITLE_CHARS || has_breaks(title) {
        return Err(IdeaError::InvalidArgument("title"));
    }
    Ok(title.to_string())
}

/// A description: GitHub-flavoured Markdown, trimmed, 1 to [`MAX_DESCRIPTION_BYTES`], with no control character other than a
/// tab or a line break. Stored as written and shown through the inert Markdown path, so nothing in it is ever an instruction.
pub fn clean_description(raw: &str) -> Result<String, IdeaError> {
    let body = raw.trim();
    let bad = |c: char| c.is_control() && !matches!(c, '\n' | '\r' | '\t');
    if body.is_empty() || body.len() > MAX_DESCRIPTION_BYTES || body.chars().any(bad) {
        return Err(IdeaError::InvalidArgument("description"));
    }
    Ok(body.to_string())
}

/// A reject reason: one line of up to [`MAX_REASON_CHARS`] characters, trimmed. Blank means none.
pub fn clean_reason(raw: &str) -> Result<Option<String>, IdeaError> {
    let reason = raw.trim();
    if reason.is_empty() {
        return Ok(None);
    }
    if reason.chars().count() > MAX_REASON_CHARS || has_breaks(reason) {
        return Err(IdeaError::InvalidArgument("reason"));
    }
    Ok(Some(reason.to_string()))
}

/// The room's monthly limit per person: [`MIN_MONTHLY_LIMIT`] to [`MAX_MONTHLY_LIMIT`].
pub fn check_monthly_limit(limit: i64) -> Result<(), IdeaError> {
    if !(MIN_MONTHLY_LIMIT..=MAX_MONTHLY_LIMIT).contains(&limit) {
        return Err(IdeaError::InvalidArgument("monthly_limit"));
    }
    Ok(())
}

/// The key an idea shows: `IDEA-` and a number of at least four digits, such as `IDEA-0001`.
pub fn key(number: i64) -> String {
    format!("{KEY_PREFIX}-{number:04}")
}

const DAY_MS: i64 = 24 * HOUR_MS;

/// Days since 1970-01-01 of a proleptic Gregorian date (Howard Hinnant's `days_from_civil`).
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// The year and month of a day since 1970-01-01 (Howard Hinnant's `civil_from_days`, without the day).
fn year_month(days: i64) -> (i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month)
}

/// The start of the calendar month, in UTC, that `now_ms` falls in, in milliseconds.
pub fn month_start(now_ms: i64) -> i64 {
    let (year, month) = year_month(now_ms.div_euclid(DAY_MS));
    days_from_civil(year, month, 1) * DAY_MS
}

/// The start of the next calendar month, in UTC, in milliseconds: when the month's limit resets.
pub fn next_month_start(now_ms: i64) -> i64 {
    let (year, month) = year_month(now_ms.div_euclid(DAY_MS));
    let (year, month) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    days_from_civil(year, month, 1) * DAY_MS
}

/// How many more ideas the sender may send this month: never below zero.
pub fn remaining(limit: i64, sent_this_month: i64) -> i64 {
    (limit - sent_this_month).max(0)
}

/// What a submission is decided on, every count read from the room's rows inside the submit transaction, never sent by the
/// client. Withdrawn, rejected and erased ideas still count toward the month.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SubmitFacts {
    /// Whether the room has Ideas on.
    pub on: bool,
    /// Whether the room blocked this sender and the block applies to them.
    pub blocked: bool,
    /// The room's monthly limit per person.
    pub monthly_limit: i64,
    /// Ideas this sender sent in the room since this month began, in every state.
    pub sent_this_month: i64,
    /// Ideas the room took in the last hour, from everyone.
    pub room_last_hour: i64,
    /// Ideas in `new` in the room.
    pub room_new: i64,
    /// Ideas in the room, in every state.
    pub room_total: i64,
    /// Now, in milliseconds, for the month's reset.
    pub now: i64,
}

/// Whether a person may send an idea now. Off first, then a block, then the sender's month, then what the room takes.
pub fn check_submit(facts: &SubmitFacts) -> Result<(), IdeaError> {
    if !facts.on {
        return Err(IdeaError::Off);
    }
    if facts.blocked {
        return Err(IdeaError::Blocked);
    }
    if facts.sent_this_month >= facts.monthly_limit {
        return Err(IdeaError::Limit {
            resets_at: next_month_start(facts.now),
        });
    }
    if facts.room_last_hour >= ROOM_HOURLY
        || facts.room_new >= MAX_NEW
        || facts.room_total >= MAX_IDEAS
    {
        return Err(IdeaError::Full);
    }
    Ok(())
}

/// Whether a file of `size` bytes may be added to an idea that already holds `held` files of `held_bytes` together. Files
/// that were removed, blocked or failed hold nothing and aren't counted by the caller. Whether the idea may still change is
/// [`check_editable`]'s, asked first.
pub fn check_attachment(held: usize, held_bytes: u64, size: u64) -> Result<(), IdeaError> {
    if held >= MAX_ATTACHMENTS || held_bytes.saturating_add(size) > MAX_ATTACHMENT_BYTES {
        return Err(IdeaError::AttachmentsFull);
    }
    Ok(())
}

/// What an agent's submission is decided on (issue 952), every count read from the room's rows inside the submit transaction,
/// never sent by the client. An agent's month counts only that agent's own ideas, in every state; people's ideas never count
/// toward it, and its ideas never count toward any person's month.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AgentSubmitFacts {
    /// Whether the room has Ideas on.
    pub on: bool,
    /// Whether the room's owner lets agents send ideas. It counts only while Ideas is on.
    pub agents_on: bool,
    /// Ideas this agent sent in the room since this month began, in every state.
    pub sent_this_month: i64,
    /// Ideas the room took in the last hour from agents.
    pub agents_last_hour: i64,
    /// Agents' ideas in `new` in the room.
    pub agents_new: i64,
    /// Ideas the room took in the last hour, from everyone.
    pub room_last_hour: i64,
    /// Ideas in `new` in the room.
    pub room_new: i64,
    /// Ideas in the room, in every state.
    pub room_total: i64,
    /// Now, in milliseconds, for the month's reset.
    pub now: i64,
}

/// Whether an agent may send an idea now: Ideas on first, then the owner's agent switch, then the agent's own month, then
/// agents' share of the room, then what the room takes from everyone.
pub fn check_agent_submit(facts: &AgentSubmitFacts) -> Result<(), IdeaError> {
    if !facts.on {
        return Err(IdeaError::Off);
    }
    if !facts.agents_on {
        return Err(IdeaError::AgentsOff);
    }
    if facts.sent_this_month >= AGENT_MONTHLY_LIMIT {
        return Err(IdeaError::Limit {
            resets_at: next_month_start(facts.now),
        });
    }
    if facts.agents_last_hour >= AGENT_ROOM_HOURLY
        || facts.agents_new >= AGENT_MAX_NEW
        || facts.room_last_hour >= ROOM_HOURLY
        || facts.room_new >= MAX_NEW
        || facts.room_total >= MAX_IDEAS
    {
        return Err(IdeaError::Full);
    }
    Ok(())
}

/// How many more ideas an agent may send in the room this month: never below zero.
pub fn agent_remaining(sent_this_month: i64) -> i64 {
    remaining(AGENT_MONTHLY_LIMIT, sent_this_month)
}

/// Whether an idea may ever carry a reward: only a person's (issue 952; the owner's rulings 44 and 51). An agent's idea is
/// never rewarded, reserves no reward budget and is never shown a reward line; no person is paid for it either.
///
/// **The rewards slices (IDEAS.md section 7, R1 to R5) must call this** wherever a reward is shown, reserved, raised,
/// committed or transferred, with whether the idea's sender is an agent as the room holds it, and refuse when it's false.
/// Nothing else in phase 1 stands between an agent's idea and a reward.
pub fn reward_eligible(sent_by_agent: bool) -> bool {
    !sent_by_agent
}
