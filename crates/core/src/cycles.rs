//! Cycles: a room's named, dated boxes of work ([cycles](../../../docs/spec/CYCLES.md), sections 2, 3 and 9). Pure: the
//! Workspace reads the rows, asks this, and writes what it decides.
//!
//! A cycle has a name, a one-line goal and start and end dates, inclusive. A room's cycles never overlap, so at most one is
//! current. Its state is worked out from its dates, whether it was ended and the room's today, and never stored. Dates are
//! planning information only: nothing here wakes anyone, moves a task on its own or gates any lifecycle command.
use crate::baseline::{CalendarDate, EARLIEST_START, LATEST_START};
use crate::TaskStatus;

/// Cycles in a room, whatever their state: four years of weekly cycles (ruling 10).
pub const MAX_CYCLES: i64 = 200;
/// A name, in Unicode scalar values, after trimming: the demo's `maxlength="40"`.
pub const MAX_NAME_CHARS: usize = 40;
/// A goal, in Unicode scalar values, after trimming, and it may be empty: the demo's `maxlength="120"`.
pub const MAX_GOAL_CHARS: usize = 120;
/// One cycle's length, start and end days included: thirteen weeks.
pub const MAX_CYCLE_DAYS: i64 = 91;
/// What every cycle's ID starts with.
pub const ID_PREFIX: &str = "cyc_";

/// Why a cycle command was refused. The Workspace answers each with its stable code.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CycleError {
    /// `invalid_argument`, naming the field.
    InvalidArgument(&'static str),
    /// `invalid_transition`: ending an upcoming, ended or settled cycle, or moving an ended cycle's dates.
    InvalidTransition,
    /// `version_conflict`: the cycle changed since the caller read it.
    VersionConflict,
    /// `limit_exceeded`: the room already holds [`MAX_CYCLES`].
    LimitExceeded,
    /// `cycle_overlap`: the dates clash with this cycle, by ID.
    Overlap(String),
}

/// A cycle's ID and dates, as the room holds them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CycleDates {
    pub id: String,
    pub start: CalendarDate,
    pub end: CalendarDate,
}

/// Trimmed, one line, with no control character or line break, and at most `max` Unicode scalar values.
fn one_line(raw: &str, max: usize, field: &'static str) -> Result<String, CycleError> {
    let trimmed = raw.trim();
    let breaks = |c: char| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}');
    if trimmed.chars().count() > max || trimmed.chars().any(breaks) {
        return Err(CycleError::InvalidArgument(field));
    }
    Ok(trimmed.to_string())
}

/// A cycle's name: 1 to [`MAX_NAME_CHARS`] characters on one line, trimmed. Names needn't be unique.
pub fn clean_name(raw: &str) -> Result<String, CycleError> {
    let name = one_line(raw, MAX_NAME_CHARS, "name")?;
    if name.is_empty() {
        return Err(CycleError::InvalidArgument("name"));
    }
    Ok(name)
}

/// A cycle's goal: 0 to [`MAX_GOAL_CHARS`] characters on one line, trimmed.
pub fn clean_goal(raw: &str) -> Result<String, CycleError> {
    one_line(raw, MAX_GOAL_CHARS, "goal")
}

/// A calendar date, exactly `YYYY-MM-DD`, from 2000-01-01 to 2100-12-31, the range `set_plan_start` takes.
pub fn parse_date(text: &str, field: &'static str) -> Result<CalendarDate, CycleError> {
    let parsed = CalendarDate::parse(text).ok_or(CycleError::InvalidArgument(field))?;
    let earliest = CalendarDate::parse(EARLIEST_START);
    let latest = CalendarDate::parse(LATEST_START);
    if earliest.is_some_and(|d| parsed < d) || latest.is_some_and(|d| parsed > d) {
        return Err(CycleError::InvalidArgument(field));
    }
    Ok(parsed)
}

/// An end on or after the start, and a cycle of at most [`MAX_CYCLE_DAYS`], both days included.
pub fn check_span(start: CalendarDate, end: CalendarDate) -> Result<(), CycleError> {
    if end < start || start.days_until(end) + 1 > MAX_CYCLE_DAYS {
        return Err(CycleError::InvalidArgument("end_date"));
    }
    Ok(())
}

/// The demo's own test: two inclusive spans overlap when each starts on or before the other ends.
pub fn overlaps(a_start: CalendarDate, a_end: CalendarDate, b: &CycleDates) -> bool {
    a_start <= b.end && b.start <= a_end
}

/// The earliest-starting cycle in `others`, other than `except`, that these dates clash with.
pub fn first_overlap<'a>(
    except: Option<&str>,
    start: CalendarDate,
    end: CalendarDate,
    others: &'a [CycleDates],
) -> Option<&'a CycleDates> {
    others
        .iter()
        .filter(|other| Some(other.id.as_str()) != except && overlaps(start, end, other))
        .min_by(|a, b| (a.start, &a.id).cmp(&(b.start, &b.id)))
}

/// Whether a new cycle may be added with these dates to a room holding `others`: the room's limit, then the span, then the
/// overlap, naming the cycle it clashes with.
pub fn check_new(
    start: CalendarDate,
    end: CalendarDate,
    others: &[CycleDates],
) -> Result<(), CycleError> {
    if others.len() as i64 >= MAX_CYCLES {
        return Err(CycleError::LimitExceeded);
    }
    check_span(start, end)?;
    match first_overlap(None, start, end, others) {
        Some(clash) => Err(CycleError::Overlap(clash.id.clone())),
        None => Ok(()),
    }
}

/// A stale edit is refused, so two people editing one cycle conflict.
pub fn check_version(held: i64, sent: i64) -> Result<(), CycleError> {
    if held == sent {
        Ok(())
    } else {
        Err(CycleError::VersionConflict)
    }
}

/// The dates an edit leaves a cycle with. An ended cycle keeps its dates, though sending the ones it has changes nothing, and
/// new dates mustn't clash with any other cycle in `others`.
pub fn decide_dates(
    cycle: &CycleDates,
    ended: bool,
    start: Option<CalendarDate>,
    end: Option<CalendarDate>,
    others: &[CycleDates],
) -> Result<(CalendarDate, CalendarDate), CycleError> {
    let (start, end) = (start.unwrap_or(cycle.start), end.unwrap_or(cycle.end));
    if (start, end) == (cycle.start, cycle.end) {
        return Ok((start, end));
    }
    if ended {
        return Err(CycleError::InvalidTransition);
    }
    check_span(start, end)?;
    match first_overlap(Some(&cycle.id), start, end, others) {
        Some(clash) => Err(CycleError::Overlap(clash.id.clone())),
        None => Ok((start, end)),
    }
}

/// A cycle's state, derived on every read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CycleState {
    /// Starts after today, and not ended.
    Upcoming,
    /// Today is between its dates, and it isn't ended.
    Current,
    /// Its end is before today, or it was ended.
    Past,
}

impl CycleState {
    pub fn name(self) -> &'static str {
        match self {
            CycleState::Upcoming => "upcoming",
            CycleState::Current => "current",
            CycleState::Past => "past",
        }
    }
}

/// A cycle's state from its dates, whether it was ended, and the room's today.
pub fn state(cycle: &CycleDates, ended: bool, today: CalendarDate) -> CycleState {
    if ended || cycle.end < today {
        CycleState::Past
    } else if cycle.start > today {
        CycleState::Upcoming
    } else {
        CycleState::Current
    }
}

/// Whether a task is unfinished, so an ending may move it: open, offered, accepted or submitted.
pub fn is_unfinished(status: TaskStatus) -> bool {
    !status.is_terminal()
}

/// A past cycle nobody ended that still holds unfinished tasks. It waits for someone to choose, with no expiry (ruling 8).
pub fn is_unsettled(state: CycleState, ended: bool, unfinished: i64) -> bool {
    state == CycleState::Past && !ended && unfinished > 0
}

/// What ending a cycle does with its unfinished tasks. Finished tasks always stay.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unfinished {
    /// Nothing moves.
    Leave,
    /// Each leaves the cycle, for No cycle.
    NoCycle,
    /// Each moves to `to_cycle_id`.
    Move,
}

impl Unfinished {
    pub fn name(self) -> &'static str {
        match self {
            Unfinished::Leave => "leave",
            Unfinished::NoCycle => "no_cycle",
            Unfinished::Move => "move",
        }
    }
}

/// `unfinished`, and `to_cycle_id` only and always with `move`.
pub fn parse_ending(unfinished: &str, to_cycle_id: Option<&str>) -> Result<Unfinished, CycleError> {
    let choice = match unfinished {
        "leave" => Unfinished::Leave,
        "no_cycle" => Unfinished::NoCycle,
        "move" => Unfinished::Move,
        _ => return Err(CycleError::InvalidArgument("unfinished")),
    };
    if (choice == Unfinished::Move) != to_cycle_id.is_some() {
        return Err(CycleError::InvalidArgument("to_cycle_id"));
    }
    Ok(choice)
}

/// The cycle a `move` sends tasks to, with whether it was ended.
#[derive(Clone, Copy, Debug)]
pub struct Target<'a> {
    pub cycle: &'a CycleDates,
    pub ended: bool,
}

/// Ending `cycle`, which holds `unfinished` unfinished tasks, on `today`. Only a current cycle, or an unsettled past one, ends.
/// Answers its end date after: yesterday for a current cycle, or its start if it began today, and unchanged for a past one. A
/// `move` needs another cycle that isn't past.
pub fn decide_end(
    cycle: &CycleDates,
    ended: bool,
    unfinished: i64,
    today: CalendarDate,
    choice: Unfinished,
    target: Option<Target<'_>>,
) -> Result<CalendarDate, CycleError> {
    let now = state(cycle, ended, today);
    let end = match now {
        CycleState::Current => today.plus_days(-1).max(cycle.start),
        CycleState::Past if is_unsettled(now, ended, unfinished) => cycle.end,
        CycleState::Past | CycleState::Upcoming => return Err(CycleError::InvalidTransition),
    };
    match (choice, target) {
        (Unfinished::Move, Some(target)) => {
            if target.cycle.id == cycle.id
                || state(target.cycle, target.ended, today) == CycleState::Past
            {
                return Err(CycleError::InvalidArgument("to_cycle_id"));
            }
        }
        (Unfinished::Move, None) => return Err(CycleError::InvalidArgument("to_cycle_id")),
        (_, Some(_)) => return Err(CycleError::InvalidArgument("to_cycle_id")),
        (_, None) => {}
    }
    Ok(end)
}
