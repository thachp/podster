//! Who may do what with a room's Ideas inbox (`docs/spec/IDEAS.md`, phase 1; the architect's rulings 33 and 35). Denies by
//! default, and **people only**: an agent, the Coordinator agent included, may not send, read, count, triage or switch ideas,
//! whatever its role, preset or scope, and every Ideas route answers it `person_only` ([`person_only`]).
//!
//! The one exception is write-only (issue 952): while the owner allows agent ideas, a member agent may **send** one through its
//! own route ([`may_submit_as_agent`]), and nothing else. It still reads, lists, counts, triages and switches nothing.
//!
//! | Act | Who |
//! | --- | --- |
//! | Turn Ideas on or off, set the monthly limit ([`may_switch`]) | The room's owner, as a person |
//! | Send an idea ([`may_submit`]) | Any person in the room: the owner, human admins, members, Coordinators and guests |
//! | Send an idea as an agent, write-only ([`may_submit_as_agent`]) | An agent with the member role (the Member or Coordinator preset), while the owner allows agent ideas; never a guest or public-claim agent, nor one stored as an admin |
//! | Read one idea ([`may_read`]) | Its sender, and those who triage |
//! | List the inbox, accept, reject, mark duplicate, reopen, archive, restore ([`may_triage`]) | The owner, a human admin, or a person member with the Coordinator preset; never an agent, and none of these acts on their own idea (`self_triage`) |
//! | Edit while new, withdraw, erase | The idea's sender, as a person |
//! | Block or unblock a sender ([`may_block`]) | The owner or a human admin; nobody may block the owner or a human admin ([`blockable`], ruling 35), and any block may be lifted |
//! | See an accepted idea's recognition line ([`sees_recognition`]) | Any person in the room (ruling 35: profile lines are filtered per room) |
//!
//! Idea events are for triagers alone ([`is_idea_event`]): they're left out of every other reader's room history, and none
//! reaches an agent's inbox.
use crate::{coordinates_plan, is_human_admin, Caller, PrincipalKind, Role};

/// The room's Ideas switch or monthly limit changed. Its subject is none; the values are in the audit log.
pub const IDEAS_SETTINGS_CHANGED: &str = "ideas.settings_changed";
/// An idea was sent. Its subject is the idea's ID.
pub const IDEA_SUBMITTED: &str = "idea.submitted";
/// A new idea's title or description changed. Its subject is the idea's ID.
pub const IDEA_UPDATED: &str = "idea.updated";
/// An idea was accepted. Its subject is the idea's ID; the task is named in the idea, never in the event.
pub const IDEA_ACCEPTED: &str = "idea.accepted";
/// An idea was rejected. Its subject is the idea's ID; the reason is in the idea, never in the event.
pub const IDEA_REJECTED: &str = "idea.rejected";
/// An idea was marked a duplicate. Its subject is the idea's ID.
pub const IDEA_DUPLICATE: &str = "idea.duplicate";
/// A rejected or duplicate idea was reopened. Its subject is the idea's ID.
pub const IDEA_REOPENED: &str = "idea.reopened";
/// Its sender withdrew an idea. Its subject is the idea's ID.
pub const IDEA_WITHDRAWN: &str = "idea.withdrawn";
/// Its sender erased an idea's text. Its subject is the idea's ID.
pub const IDEA_ERASED: &str = "idea.erased";
/// An idea was archived. Its subject is the idea's ID.
pub const IDEA_ARCHIVED: &str = "idea.archived";
/// An archived idea was restored. Its subject is the idea's ID.
pub const IDEA_RESTORED: &str = "idea.restored";
/// A person was blocked from sending ideas here. Its subject is the person's ID.
pub const IDEA_BLOCKED: &str = "idea.blocked";
/// A person's block was lifted. Its subject is the person's ID.
pub const IDEA_UNBLOCKED: &str = "idea.unblocked";

/// Every Ideas event, all of them for triagers alone.
pub const IDEA_EVENTS: [&str; 13] = [
    IDEAS_SETTINGS_CHANGED,
    IDEA_SUBMITTED,
    IDEA_UPDATED,
    IDEA_ACCEPTED,
    IDEA_REJECTED,
    IDEA_DUPLICATE,
    IDEA_REOPENED,
    IDEA_WITHDRAWN,
    IDEA_ERASED,
    IDEA_ARCHIVED,
    IDEA_RESTORED,
    IDEA_BLOCKED,
    IDEA_UNBLOCKED,
];

/// Whether an event is an Ideas event, which only triagers see in the room's history.
pub fn is_idea_event(kind: &str) -> bool {
    IDEA_EVENTS.contains(&kind)
}

/// Whether the caller may reach the Ideas routes at all: people only. An agent, of any role or preset, is refused
/// `person_only` on every one, before anything else is asked.
pub fn person_only(caller: &Caller) -> bool {
    caller.kind == PrincipalKind::Person
}

/// Whether the caller may turn the room's Ideas on or off and set its monthly limit: the room's owner, as a person. Not a
/// human admin: the switch is what opens a write path from people who may not otherwise act in the room.
pub fn may_switch(caller: &Caller) -> bool {
    caller.kind == PrincipalKind::Person && caller.role == Role::Owner
}

/// Whether the caller may send an idea: any person who holds a place in the room, a guest included (ruling 33).
pub fn may_submit(caller: &Caller) -> bool {
    caller.kind == PrincipalKind::Person && caller.role != Role::None
}

/// Whether the caller may send an idea as an agent (issue 952), through the agent route only: an agent in the room with the
/// member role, so the Member or Coordinator preset. Not a guest agent or one through a public claim (a guest's place), and not
/// one stored as an owner or admin, which holds a guest's scope. Whether the room lets agents send now is core's
/// (`check_agent_submit`), and an agent never reads, counts or triages what it sent.
pub fn may_submit_as_agent(caller: &Caller) -> bool {
    caller.kind == PrincipalKind::Agent && caller.role == Role::Member
}

/// Whether the caller triages: the room's owner, a human admin, or a person member with the Coordinator preset. Never an
/// agent, whatever role or scope is stored for it.
pub fn may_triage(caller: &Caller) -> bool {
    caller.kind == PrincipalKind::Person
        && (matches!(caller.role, Role::Owner | Role::Admin) || coordinates_plan(caller))
}

/// Whether the caller may read one idea: its sender, or anyone who triages. Anyone else is told it doesn't exist.
pub fn may_read(caller: &Caller, submitter: &str) -> bool {
    may_triage(caller) || (may_submit(caller) && caller.id == submitter)
}

/// Whether the caller may block or unblock a sender: the room's owner or a human admin.
pub fn may_block(caller: &Caller) -> bool {
    is_human_admin(caller)
}

/// Whether someone, as the room holds them now, may be blocked: never the owner or a human admin (ruling 35), and never an
/// agent, which can't send ideas at all. A block left on someone who later becomes one of those doesn't apply to them.
pub fn blockable(kind: PrincipalKind, role: Role) -> bool {
    kind == PrincipalKind::Person && !matches!(role, Role::Owner | Role::Admin)
}

/// Whether the caller sees a person's "Idea accepted in {room}" line from this room: any person in it (ruling 35). Someone
/// outside the room never reaches this, so the line is filtered per room by who sees the room.
pub fn sees_recognition(caller: &Caller) -> bool {
    may_submit(caller)
}
