//! Who may do what with a room's cycles (`docs/spec/CYCLES.md`, sections 4, 5 and 7). Denies by default.
//!
//! | Act | Who |
//! | --- | --- |
//! | Turn cycles on or off ([`may_switch_cycles`]) | `WorkroomAction::ManageRoom`: the owner or a human admin, people only (ruling 1) |
//! | Create, edit, end a cycle | `WorkroomAction::ManageCycles`: the owner, a human admin, or a member coordinating the plan |
//! | Set a task's cycle | `TaskAction::SetPlan`, unchanged (ruling 3) |
//! | Put a new task in a cycle | Whoever may create it and would then pass `SetPlan` on it as its requester |
//! | Read cycles | Anyone in the room; counts cover the whole room only for those who see it ([`counts_whole_room`]) |
//!
//! While cycles are off their events are shown to nobody ([`shows_with_cycles`]), and every cycle row stays.
use crate::{authorize_workroom, sees_whole_room, Caller, Verdict, WorkroomAction};

/// Cycles were turned on or off. Everyone in the room sees it; which way is in the audit log, not the event.
pub const CYCLES_CHANGED: &str = "workspace.cycles_changed";
/// A cycle was created. Its subject is the cycle's ID.
pub const CYCLE_CREATED: &str = "cycle.created";
/// A cycle's name, goal or dates changed. Its subject is the cycle's ID.
pub const CYCLE_UPDATED: &str = "cycle.updated";
/// A cycle was ended. Its subject is the cycle's ID; the tasks it moved are in the per-task record, not one event each.
pub const CYCLE_ENDED: &str = "cycle.ended";
/// A task's cycle changed. Its task is the task, and its subject the new cycle's ID, or none for No cycle.
pub const TASK_CYCLE_CHANGED: &str = "task.cycle_changed";

/// Every event a cycle records, apart from the switch, which stays visible while cycles are off.
pub const CYCLE_EVENTS: [&str; 4] = [
    CYCLE_CREATED,
    CYCLE_UPDATED,
    CYCLE_ENDED,
    TASK_CYCLE_CHANGED,
];

/// Whether an event is one of [`CYCLE_EVENTS`].
pub fn is_cycle_event(kind: &str) -> bool {
    CYCLE_EVENTS.contains(&kind)
}

/// Whether an event may be shown at all while cycles are on or off. Who may see it is `can_see_event`; this is the switch alone.
pub fn shows_with_cycles(kind: &str, cycles_on: bool) -> bool {
    cycles_on || !is_cycle_event(kind)
}

/// Whether the caller may turn the room's cycles on or off: the rule for every room setting, people only.
pub fn may_switch_cycles(caller: &Caller) -> bool {
    authorize_workroom(caller, WorkroomAction::ManageRoom) == Verdict::Allow
}

/// Whether the caller may create, edit and end cycles.
pub fn may_manage_cycles(caller: &Caller) -> bool {
    authorize_workroom(caller, WorkroomAction::ManageCycles) == Verdict::Allow
}

/// Whether a cycle's counts, and whether it's unsettled, cover every task in it for this caller. Anyone else's cover only the tasks
/// they can see, so a count never tells them a hidden task exists.
pub fn counts_whole_room(caller: &Caller) -> bool {
    sees_whole_room(caller)
}
