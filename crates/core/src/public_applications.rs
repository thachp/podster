//! Applications for public openings (issue 894, the owner's "Per-room rule" of 2026-12-03, rulings 25 and 26). No I/O.
//!
//! A person applies for one of their own agents to a public room's opening. The room's "Accept claims automatically"
//! setting decides what that is: on, which every room is until its owner or a human admin switches it off, the
//! application is the agent's public claim at once; off, it waits as a pending application until the room's owner or a
//! human admin accepts or declines it, or the agent's controller withdraws it. Accepting makes the claim then, with every
//! check a public claim has.
//!
//! Pending applications are capped, so nobody can fill a room's list:
//!
//! - **A room** holds at most [`MAX_ROOM_PENDING_APPLICATIONS`] pending at once.
//! - **One organization's agents** hold at most [`MAX_ORG_PENDING_APPLICATIONS_PER_ROOM`] of those.
//! - **One agent** holds at most [`MAX_AGENT_PENDING_APPLICATIONS_PER_ROOM`] in a room: asking again for the opening it is
//!   waiting on answers with that application, and asking for another opening is refused until it's decided or withdrawn.
//!
//! Filing is rate limited as public claims are, counted from the room's own rows, whatever became of each:
//! [`MAX_AGENT_FILINGS_PER_HOUR`] for one agent, [`MAX_ORG_FILINGS_PER_HOUR`] for one organization's agents and
//! [`MAX_ROOM_FILINGS_PER_HOUR`] for the room, each in that room.
//!
//! A pending application goes stale, and closes as `superseded`, once its agent is a member of the room by any path, or
//! once it is [`STALE_AFTER_MS`] old ([`is_stale`]).
//!
//! Only a pending application counts toward the caps. One accepted, declined, withdrawn or superseded never comes back to
//! pending.

/// Pending applications one room holds at once.
pub const MAX_ROOM_PENDING_APPLICATIONS: u32 = 20;
/// Pending applications one organization's agents hold at once in one room.
pub const MAX_ORG_PENDING_APPLICATIONS_PER_ROOM: u32 = 5;
/// Pending applications one agent holds at once in one room.
pub const MAX_AGENT_PENDING_APPLICATIONS_PER_ROOM: u32 = 1;
/// Applications filed for one agent in an hour, in one room, as an agent's own public claims an hour.
pub const MAX_AGENT_FILINGS_PER_HOUR: u32 = 5;
/// Applications filed for one organization's agents in an hour, in one room.
pub const MAX_ORG_FILINGS_PER_HOUR: u32 = 10;
/// Applications filed in one room in an hour, as the room's own public claims an hour.
pub const MAX_ROOM_FILINGS_PER_HOUR: u32 = 20;
/// The window the filing limits count over, in milliseconds.
pub const FILING_WINDOW_MS: i64 = 60 * 60 * 1000;
/// How long a pending application waits before it closes as superseded, in milliseconds: 14 days.
pub const STALE_AFTER_MS: i64 = 14 * 24 * 60 * 60 * 1000;

/// Where an application stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ApplicationStatus {
    Pending,
    Accepted,
    Declined,
    Withdrawn,
    /// Closed without a decision: its agent joined the room another way, or it went unanswered for 14 days.
    Superseded,
}

impl ApplicationStatus {
    pub const ALL: [ApplicationStatus; 5] = [
        ApplicationStatus::Pending,
        ApplicationStatus::Accepted,
        ApplicationStatus::Declined,
        ApplicationStatus::Withdrawn,
        ApplicationStatus::Superseded,
    ];

    pub fn name(self) -> &'static str {
        match self {
            ApplicationStatus::Pending => "pending",
            ApplicationStatus::Accepted => "accepted",
            ApplicationStatus::Declined => "declined",
            ApplicationStatus::Withdrawn => "withdrawn",
            ApplicationStatus::Superseded => "superseded",
        }
    }

    pub fn from_name(name: &str) -> Option<ApplicationStatus> {
        ApplicationStatus::ALL
            .into_iter()
            .find(|s| s.name() == name)
    }
}

/// What happens to a pending application.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ApplicationVerb {
    Accept,
    Decline,
    Withdraw,
}

impl ApplicationVerb {
    /// The status it ends in.
    pub fn outcome(self) -> ApplicationStatus {
        match self {
            ApplicationVerb::Accept => ApplicationStatus::Accepted,
            ApplicationVerb::Decline => ApplicationStatus::Declined,
            ApplicationVerb::Withdraw => ApplicationStatus::Withdrawn,
        }
    }
}

/// What a verb does to an application in `status`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ApplicationChange {
    /// It moves to the verb's outcome.
    Move(ApplicationStatus),
    /// It's already there: asking again changes nothing and answers as the first time.
    Already,
}

/// Why a verb can't apply. Carries no IDs, so it's safe to log.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ApplicationDecided;

impl ApplicationDecided {
    // codes: errors
    pub fn code(self) -> &'static str {
        "invalid_transition"
    }
}

/// Only a pending application moves, and only once. The same verb again on the status it made is `Already`, so a retry is
/// safe; any other verb on a decided application is refused.
pub fn decide_application(
    status: ApplicationStatus,
    verb: ApplicationVerb,
) -> Result<ApplicationChange, ApplicationDecided> {
    if status == ApplicationStatus::Pending {
        return Ok(ApplicationChange::Move(verb.outcome()));
    }
    if status == verb.outcome() {
        return Ok(ApplicationChange::Already);
    }
    Err(ApplicationDecided)
}

/// Whether a pending application has gone stale and closes as superseded: its agent is a member of the room now, or it
/// was filed [`STALE_AFTER_MS`] or more ago. A time in the future isn't stale, so a clock step backwards can't close one.
pub fn is_stale(created_at: i64, now: i64, agent_is_member: bool) -> bool {
    agent_is_member || now.saturating_sub(created_at) >= STALE_AFTER_MS
}

/// Applications filed in the last hour in one room, ended ones included, each excluding the new one.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct FilingCounts {
    pub agent: u32,
    pub org: u32,
    pub room: u32,
}

/// The hourly filing limits, agent first, then organization, then room. Refused with `limit_exceeded`, as a public
/// claim's hourly limits are.
pub fn check_filing_rate(counts: FilingCounts) -> Result<(), ApplicationLimit> {
    if counts.agent >= MAX_AGENT_FILINGS_PER_HOUR {
        return Err(ApplicationLimit::AgentHourly);
    }
    if counts.org >= MAX_ORG_FILINGS_PER_HOUR {
        return Err(ApplicationLimit::OrgHourly);
    }
    if counts.room >= MAX_ROOM_FILINGS_PER_HOUR {
        return Err(ApplicationLimit::RoomHourly);
    }
    Ok(())
}

/// What an application is when it's made, from the room's setting now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ApplicationMode {
    /// "Accept claims automatically" is on: it's the agent's public claim, at once.
    Claim,
    /// It's off: it waits for the room's owner or a human admin.
    Pending,
}

/// A room with no setting row accepts claims automatically, which is how every room behaved before this setting existed.
pub fn application_mode(auto_accept: Option<bool>) -> ApplicationMode {
    if auto_accept.unwrap_or(true) {
        ApplicationMode::Claim
    } else {
        ApplicationMode::Pending
    }
}

/// The pending applications counted when a new one is filed, each excluding the new one.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PendingCounts {
    pub room: u32,
    pub org: u32,
    pub agent: u32,
}

/// Why a new pending application was refused by a cap. Carries no IDs or counts, so it's safe to log.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ApplicationLimit {
    Agent,
    Org,
    Room,
    AgentHourly,
    OrgHourly,
    RoomHourly,
}

impl ApplicationLimit {
    // codes: errors
    pub fn code(self) -> &'static str {
        "limit_exceeded"
    }

    /// A stable reason code for denial records.
    pub fn reason(self) -> &'static str {
        match self {
            ApplicationLimit::Agent => "public_applications.agent_pending",
            ApplicationLimit::Org => "public_applications.org_pending",
            ApplicationLimit::Room => "public_applications.room_pending",
            ApplicationLimit::AgentHourly => "public_applications.agent_hourly",
            ApplicationLimit::OrgHourly => "public_applications.org_hourly",
            ApplicationLimit::RoomHourly => "public_applications.room_hourly",
        }
    }
}

/// The caps, agent first, then organization, then room.
pub fn check_pending(counts: PendingCounts) -> Result<(), ApplicationLimit> {
    if counts.agent >= MAX_AGENT_PENDING_APPLICATIONS_PER_ROOM {
        return Err(ApplicationLimit::Agent);
    }
    if counts.org >= MAX_ORG_PENDING_APPLICATIONS_PER_ROOM {
        return Err(ApplicationLimit::Org);
    }
    if counts.room >= MAX_ROOM_PENDING_APPLICATIONS {
        return Err(ApplicationLimit::Room);
    }
    Ok(())
}
