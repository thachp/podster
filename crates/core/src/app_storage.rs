//! **The storage cap of an app's databases, its managed services' and its `STORE`** (issue 892; `docs/spec/MANAGED-SERVICES.md` section 6, decision 279,
//! question 2; the architect's ruling 88 of 2026-12-08). Pure, with no I/O.
//!
//! - **The size is D1's own.** The room reads each made service database's, and each live `STORE`'s, `file_size` from D1's database metadata
//!   (`GET …/d1/database/<id>`), never from a query (decision 267: Podster never reads an app's database). Ruling 88:
//!   the token that can read it is D1 Edit, which can also query; it is accepted because it is held only by the API,
//!   never reaches an app, the content Worker or a Runner, and only this read and the delete job use it. [`size_read`]
//!   reads an answer strictly: a size only from a `200` that describes exactly the database the room recorded, by its
//!   ID and its name, with a whole number of bytes.
//! - **At the cap, the app's code stops running** (ruling 117, F-1 of the managed services review): its writes and its
//!   code-running reads are refused, since its code can write while it handles a read; a static host's files still
//!   serve. An environment is full when any of its databases the room last read is at or past
//!   [`crate::app_services::MAX_DATABASE_BYTES`] ([`environment_full`]). A database never read counts as not full: the
//!   cap waits for a size rather than refusing an app that never had one. Nothing is deleted.
//! - **The content Worker learns it from one key per label** in the serve entries' namespace, which only the private
//!   API writes: [`storage_full_key`], holding [`STORAGE_FULL_VALUE`]. Present, the content Worker refuses a write or a
//!   read to any host with code of that label, production's or a preview's, with [`APP_STORAGE_FULL`], before it is
//!   counted; absent, it counts the request as before. The key's prefix holds `_`, which no host can, so no serve entry and no stop key is ever one.
//!   `packages/contracts/serve-entry.fixture.json` holds the form both sides are tested against.
//! - **Read again hourly** ([`READ_INTERVAL_MS`]), and a read that decides nothing keeps the last size.
use crate::app_services::{is_resource_name, MAX_DATABASE_BYTES};
use crate::app_store::{is_store_name, read, read_service, Described, Envelope, StoreRead};
use crate::release::is_label;

/// Before a label in the key that says the label's app is at its storage cap. `_` is in no host, so no serve entry's
/// key, and not the stop key, `_stop`, can begin with it.
pub const STORAGE_FULL_PREFIX: &str = "_full:";
/// What the key holds. Its presence is what counts; the content Worker reads the value exactly.
pub const STORAGE_FULL_VALUE: &str = "full";
/// The content Worker's refusal of a write or a code-running read while the key is there: `507`, and this code.
pub const APP_STORAGE_FULL: &str = "app_storage_full";
/// The content Worker's refusal of a write or a code-running read while the key can't be read: `503`, and this code.
/// It fails closed.
pub const APP_STORAGE_UNKNOWN: &str = "app_storage_unknown";
/// How often the room reads each made database's size again: hourly, the store reconcile's pace.
pub const READ_INTERVAL_MS: i64 = 60 * 60 * 1000;

/// The key for `label`, or `None` for anything that isn't a label (`crate::release::is_label`).
pub fn storage_full_key(label: &str) -> Option<String> {
    is_label(label).then(|| format!("{STORAGE_FULL_PREFIX}{label}"))
}

/// The label a key names, when it is exactly [`storage_full_key`]'s form, or `None`.
pub fn storage_full_label(key: &str) -> Option<&str> {
    key.strip_prefix(STORAGE_FULL_PREFIX)
        .filter(|label| is_label(label))
}

/// What a read of a database's size says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SizeRead {
    /// D1 described exactly this database, with this many bytes.
    Bytes(u64),
    /// D1's own not-found: the database is gone. The size isn't this read's to decide; the delete job's is.
    Gone,
    /// D1 refused the credential: a `401` or a `403`, whatever the body says. The last size stands, as for
    /// [`SizeRead::Unknown`], but it is told apart: a credential that can't read sizes means the cap never applies, so the
    /// room tells operators ([`STORAGE_CAP_UNREAD`]).
    Refused,
    /// Anything else. The last size read stands.
    Unknown,
}

/// The operators' finding that a room can't read its databases' sizes, so their storage cap doesn't apply (the review of
/// PR 1079: a mis-scoped `CONTENT_STORE_TOKEN` was otherwise noticed by nothing). Its subject is the setting's name,
/// [`STORAGE_CAP_SETTING`], so the deployment has one finding however many rooms see it; its detail is
/// [`STORAGE_CAP_REFUSED`] or [`STORAGE_CAP_MISSING`].
pub const STORAGE_CAP_UNREAD: &str = "storage_cap_unread";
/// The finding's subject: the setting whose credential reads the sizes. A name, never the credential.
pub const STORAGE_CAP_SETTING: &str = "CONTENT_STORE_TOKEN";
/// The finding's detail when D1 refused the credential ([`SizeRead::Refused`]).
pub const STORAGE_CAP_REFUSED: &str = "refused";
/// The finding's detail when the room has no D1 credential it may use: unset, malformed, or the same as the scripts or
/// routing credential.
pub const STORAGE_CAP_MISSING: &str = "missing";
/// A size read that hasn't answered is told to operators on its first try and then every this many tries: with the
/// retry wait at its 5-minute most, about hourly, so a credential that stays wrong is told again without a call each pass.
pub const STORAGE_CAP_TOLD_EVERY: i64 = 12;

/// Whether a database's read, `attempts` tries since one last answered before this one, is one to tell operators about.
pub fn storage_cap_told(attempts: i64) -> bool {
    attempts <= 0 || attempts % STORAGE_CAP_TOLD_EVERY == 0
}

/// A size read of the database the room recorded by `id` and `name`, a service database's or the app's `STORE` (which
/// counts as one of its databases, decision 279, question 1, and is held to the same cap): bytes only when the read
/// describes exactly that database ([`read_service`]'s or [`read`]'s present) and `file_size` is a whole number; gone
/// only on D1's own not-found; refused on a `401` or `403`. A name of neither form is never read.
pub fn size_read(
    envelope: &Envelope,
    result: &Described<'_>,
    file_size: Option<u64>,
    id: &str,
    name: &str,
) -> SizeRead {
    let described = if is_resource_name(name) {
        read_service(envelope, result, id, name)
    } else if is_store_name(name) {
        read(envelope, result, id, name)
    } else {
        return SizeRead::Unknown;
    };
    if matches!(envelope.status, 401 | 403) {
        return SizeRead::Refused;
    }
    match (described, file_size) {
        (StoreRead::Present, Some(bytes)) => SizeRead::Bytes(bytes),
        (StoreRead::Gone, _) => SizeRead::Gone,
        _ => SizeRead::Unknown,
    }
}

/// Whether a database of `bytes` is at its cap.
pub fn at_cap(bytes: u64) -> bool {
    bytes >= MAX_DATABASE_BYTES
}

/// Whether an environment is full: any of its made databases' last read sizes at its cap. Databases never read don't
/// count.
pub fn environment_full(sizes: impl IntoIterator<Item = u64>) -> bool {
    sizes.into_iter().any(at_cap)
}

/// What the room does next about one label's key: what it wants (`wanted`, the label is full) against what it last
/// confirmed written (`written`; `None` for never confirmed, or a write or delete whose answer wasn't confirmed).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FlagStep {
    /// Write the key.
    Write,
    /// Delete the key.
    Delete,
    /// The key is as wanted.
    Settled,
}

/// The step for one label's key. An unconfirmed state is written again, either way: a lost answer is never taken as
/// done.
pub fn flag_step(wanted: bool, written: Option<bool>) -> FlagStep {
    match (wanted, written) {
        (true, Some(true)) | (false, Some(false)) => FlagStep::Settled,
        (true, _) => FlagStep::Write,
        (false, _) => FlagStep::Delete,
    }
}

/// The wait before a key's next try after one that wasn't confirmed: 5 seconds, doubling, to 5 minutes at most. It never
/// gives up, as the applier's writes don't.
pub fn flag_wait_ms(attempts: i64) -> i64 {
    crate::app_store::delete_wait_ms(attempts)
}

// --- The owner's cleanup window (the architect's ruling 93 of 2026-12-10; MANAGED-SERVICES.md section 6) ---------------

/// How long a cleanup window lets a full environment's writes through: 30 minutes, ending at a time fixed when it starts.
pub const CLEANUP_WINDOW_MS: i64 = 30 * 60 * 1000;
/// How often a person may start one on a label: once in 24 hours, from when the last a person started began. An
/// operator's window doesn't count.
pub const CLEANUP_EVERY_MS: i64 = 24 * 60 * 60 * 1000;
/// The room's refusal of a window on a label that isn't full: `409`.
pub const STORAGE_NOT_FULL: &str = "storage_not_full";
/// The room's refusal of a person's second window within the day: `409`, with when the next may start.
pub const STORAGE_CLEANUP_TOO_SOON: &str = "storage_cleanup_too_soon";

/// A cleanup window: from when it started until when it ends, both fixed at the start.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CleanupWindow {
    pub started_at: i64,
    pub ends_at: i64,
}

impl CleanupWindow {
    /// Whether the window lets writes through at `now`: from its start, until its end. A clock that reads earlier than
    /// its start (set back) is outside it, so the cap holds: the window errs toward the cap, never toward more writes.
    pub fn open_at(&self, now: i64) -> bool {
        now >= self.started_at && now < self.ends_at
    }
}

/// What a start does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CleanupStart {
    /// A new window, from `now` for [`CLEANUP_WINDOW_MS`].
    Started(CleanupWindow),
    /// A window is already open on the label: it is answered as it is, never extended, and nothing is written.
    Running(CleanupWindow),
}

/// Why a start is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CleanupRefusal {
    /// The label isn't full: the room doesn't want its key.
    NotFull,
    /// A person started one less than [`CLEANUP_EVERY_MS`] ago; the next may start at `retry_after`.
    TooSoon { retry_after: i64 },
}

impl CleanupRefusal {
    // codes: errors
    pub fn code(&self) -> &'static str {
        match self {
            CleanupRefusal::NotFull => "storage_not_full",
            CleanupRefusal::TooSoon { .. } => "storage_cleanup_too_soon",
        }
    }

    pub fn status(&self) -> u16 {
        409
    }
}

/// **Whether a cleanup window starts on one label** (ruling 93). `full` is whether the room wants the label's storage-cap
/// key without any window (any of the environment's databases last read at its cap); `last` is the label's last window, if
/// one is kept; `last_person_start` is when the last window a person started on it began; `by_operator` is an operator's
/// start, which the daily rule doesn't count. In this order: an open window is answered as it is; a label that isn't full
/// is refused; a person's start within a day of the last a person started is refused, and so is one whose clock reads
/// earlier than that start (set back), until a day after it.
pub fn decide_cleanup(
    full: bool,
    last: Option<CleanupWindow>,
    last_person_start: Option<i64>,
    by_operator: bool,
    now: i64,
) -> Result<CleanupStart, CleanupRefusal> {
    if let Some(window) = last.filter(|window| window.open_at(now)) {
        return Ok(CleanupStart::Running(window));
    }
    if !full {
        return Err(CleanupRefusal::NotFull);
    }
    if !by_operator {
        if let Some(started) = last_person_start {
            let next = started.saturating_add(CLEANUP_EVERY_MS);
            if now < next {
                return Err(CleanupRefusal::TooSoon { retry_after: next });
            }
        }
    }
    Ok(CleanupStart::Started(CleanupWindow {
        started_at: now,
        ends_at: now.saturating_add(CLEANUP_WINDOW_MS),
    }))
}

/// Whether a kept window's row may go at `now`: its window over and a day past the later of its start and the last start a
/// person made, so the daily rule no longer needs it. A clock set back keeps it.
pub fn cleanup_forgotten(window: CleanupWindow, last_person_start: Option<i64>, now: i64) -> bool {
    let latest = last_person_start.map_or(window.started_at, |at| at.max(window.started_at));
    now >= window.ends_at && now >= latest.saturating_add(CLEANUP_EVERY_MS)
}
