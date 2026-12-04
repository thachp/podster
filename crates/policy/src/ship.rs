//! Who may do what with a room's Ship switch (issue 891; the architect's rulings 23, 31 and 32 of 2026-12-03). Denies by
//! default.
//!
//! | Act | Who |
//! | --- | --- |
//! | Turn Ship on or off ([`may_switch_ship`]) | `WorkroomAction::ManageRoom`: the owner or a human admin, people only, as every room setting |
//! | Read whether Ship is on | Anyone in the room |
//! | Be told who turned it off ([`names_who_switched`]) | A person in the room who isn't a guest; never an agent |
//!
//! While Ship is off every write that publishes, extends or changes what's live answers `ship_off` after who is asking
//! (`podster_core::ship`), an agent's `deploy_release` included; takedowns stay allowed (ruling 36). Off unpublishes nothing.
use crate::{authorize_workroom, Caller, PrincipalKind, Role, Verdict, WorkroomAction};

/// Ship was turned on or off. Everyone in the room sees it; which way is in the audit log, not the event, and who did it is
/// the event's actor, an ID.
pub const SHIP_CHANGED: &str = "workspace.ship_changed";

/// Whether the caller may turn the room's Ship on or off: the rule for every room setting, people only. Never an agent,
/// whatever role or scope is stored for it.
pub fn may_switch_ship(caller: &Caller) -> bool {
    authorize_workroom(caller, WorkroomAction::ManageRoom) == Verdict::Allow
}

/// Whether the caller is told who turned Ship off: a person who is the room's owner, an admin or a member. A guest and every
/// agent read only that it's off.
pub fn names_who_switched(caller: &Caller) -> bool {
    caller.kind == PrincipalKind::Person
        && matches!(caller.role, Role::Owner | Role::Admin | Role::Member)
}
