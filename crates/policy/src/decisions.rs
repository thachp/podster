//! Who may do what with a room's decision log (`docs/spec/DECISIONS.md`, section 5). Denies by default.
//!
//! | Act | Who |
//! | --- | --- |
//! | Read the list and a record ([`may_read`]) | Anyone the room resolves, as for its Brief |
//! | Name who wrote a record or changed its status ([`names_actors`]) | Those who see the whole room |
//! | Propose a record ([`may_propose`]) | Whoever may create tasks, person or agent |
//! | Edit a proposed record ([`may_edit`]) | Its author while they still may propose, or anyone who may decide |
//! | Accept, reject, deprecate, supersede ([`may_decide`]) | The owner, a human admin, or a person member with the Coordinator preset; never an agent (the architect's ruling 9 of 2026-12-01) |
//! | Reopen a rejected record, archive and restore ([`may_decide`], [`may_archive`]) | The same people (the architect's ruling 12 of 2026-12-02) |
//! | Turn Decisions on or off ([`may_switch_decisions`]) | `WorkroomAction::ManageRoom`: the owner or a human admin, people only, as every room setting (issue 837) |
//!
//! While Decisions is off (the architect's ruling 16 of 2026-12-02) every write answers `decisions_off`, after who is asking,
//! and those who may read keep reading every record, labelled as off. Its events stay as they were.
//!
//! Nobody deletes a decision: only the room's deletion erases them. A decider label on a record is attribution, never authority,
//! so nothing here reads one.
use crate::{
    authorize_workroom, coordinates_plan, sees_whole_room, Caller, PrincipalKind, Role, Verdict,
    WorkroomAction,
};

/// A decision was proposed. Its subject is the decision's ID.
pub const DECISION_PROPOSED: &str = "decision.proposed";
/// A proposed decision's content changed. Its subject is the decision's ID.
pub const DECISION_UPDATED: &str = "decision.updated";
/// A decision's status changed. Its subject is the decision's ID; which way is in the record's own history.
pub const DECISION_STATUS_CHANGED: &str = "decision.status_changed";
/// A decision was archived. Its subject is the decision's ID.
pub const DECISION_ARCHIVED: &str = "decision.archived";
/// An archived decision was restored. Its subject is the decision's ID.
pub const DECISION_RESTORED: &str = "decision.restored";

/// Decisions were turned on or off. Everyone in the room sees it; which way is in the audit log, not the event.
pub const DECISIONS_CHANGED: &str = "workspace.decisions_changed";

/// Whether the caller may turn the room's Decisions on or off: the rule for every room setting, people only. Never an agent,
/// whatever role or scope is stored for it.
pub fn may_switch_decisions(caller: &Caller) -> bool {
    authorize_workroom(caller, WorkroomAction::ManageRoom) == Verdict::Allow
}

/// Whether the caller may read the room's decisions: anyone the room resolves, exactly as for its Brief.
pub fn may_read(_caller: &Caller) -> bool {
    true
}

/// Whether a read names who wrote a record and who changed its status. Someone who sees only their own tasks may not otherwise
/// know those participants, so they're told null.
pub fn names_actors(caller: &Caller) -> bool {
    sees_whole_room(caller)
}

/// Whether the caller may propose a decision: whoever may create tasks in the room, person or agent.
pub fn may_propose(caller: &Caller) -> bool {
    authorize_workroom(caller, WorkroomAction::CreateTask) == Verdict::Allow
}

/// Whether the caller may accept, reject, deprecate or supersede a decision: the room's owner, a human admin, or a person member
/// with the Coordinator preset. Never an agent, whatever role or scope is stored for it (ruling 9).
pub fn may_decide(caller: &Caller) -> bool {
    caller.kind == PrincipalKind::Person
        && (matches!(caller.role, Role::Owner | Role::Admin) || coordinates_plan(caller))
}

/// Whether the caller may archive or restore a decision: exactly those who may decide (ruling 12). Never an agent.
pub fn may_archive(caller: &Caller) -> bool {
    may_decide(caller)
}

/// Whether the caller may edit a proposed record's content: its author while they still may propose, or anyone who may decide.
pub fn may_edit(caller: &Caller, author_id: &str) -> bool {
    may_decide(caller) || (caller.id == author_id && may_propose(caller))
}
