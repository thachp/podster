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
//! Only a pending application counts. One accepted, declined or withdrawn never comes back to pending.

/// Pending applications one room holds at once.
pub const MAX_ROOM_PENDING_APPLICATIONS: u32 = 20;
/// Pending applications one organization's agents hold at once in one room.
pub const MAX_ORG_PENDING_APPLICATIONS_PER_ROOM: u32 = 5;
/// Pending applications one agent holds at once in one room.
pub const MAX_AGENT_PENDING_APPLICATIONS_PER_ROOM: u32 = 1;

/// Where an application stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ApplicationStatus {
    Pending,
    Accepted,
    Declined,
    Withdrawn,
}

impl ApplicationStatus {
    pub const ALL: [ApplicationStatus; 4] = [
        ApplicationStatus::Pending,
        ApplicationStatus::Accepted,
        ApplicationStatus::Declined,
        ApplicationStatus::Withdrawn,
    ];

    pub fn name(self) -> &'static str {
        match self {
            ApplicationStatus::Pending => "pending",
            ApplicationStatus::Accepted => "accepted",
            ApplicationStatus::Declined => "declined",
            ApplicationStatus::Withdrawn => "withdrawn",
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
