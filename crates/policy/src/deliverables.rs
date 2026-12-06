//! Who may do what with a task's deliverable and a room's "Require a deliverable on new tasks" (issue 977,
//! `docs/spec/DELIVERABLES.md` sections 5, 7 and 8; the architect's ruling 81). Denies by default. Decided from the room's
//! current state; nothing a deliverable says is read here.
//!
//! | Act | Who |
//! | --- | --- |
//! | Turn the requirement on or off ([`may_switch_deliverables`]) | `WorkroomAction::ManageRoom`: the owner or a human admin, people only. Never an agent, a Coordinator included |
//! | Read the switch ([`may_read_settings`]) | Any person in the room; an agent learns of it from `create_task`'s refusal |
//! | Set a deliverable on a new task | Whoever may create the task (`WorkroomAction::CreateTask`): no rule of its own |
//! | Change a task's deliverable ([`authorize_change_deliverable`]) | `TaskAction::Update`, unchanged: the task's requester or a human admin. Not the assignee or the reviewer as such |
//!
//! **A deliverable grants nothing.** Its labels and text are never an input to any verdict: `pull_request` gives no
//! repository token and no submit, `code_review` no review or approval, `test_report` names no tester, `decision` accepts
//! no decision, and none gives merge, release, deploy or payment. Nothing here, nor any other function in this crate, takes
//! one.
use crate::{
    authorize_task, authorize_workroom, Caller, PrincipalKind, Role, Task, TaskAction, Verdict,
    WorkroomAction,
};

/// Whether the caller may turn the room's requirement on or off: the rule for every room setting, people only.
pub fn may_switch_deliverables(caller: &Caller) -> bool {
    authorize_workroom(caller, WorkroomAction::ManageRoom) == Verdict::Allow
}

/// Whether the caller may read the room's switch: a person in the room. Anyone else is told it doesn't exist; an agent
/// credential is `person_only`, which the route answers before this.
pub fn may_read_settings(caller: &Caller) -> bool {
    caller.kind == PrincipalKind::Person && caller.role != Role::None
}

/// Whether the caller may change a task's deliverable: exactly who may edit what the task asks for
/// (`TaskAction::Update`). No new rule; the version check and the material change are `podster_core::deliverables`'s.
pub fn authorize_change_deliverable(caller: &Caller, task: &Task) -> Verdict {
    authorize_task(caller, task, TaskAction::Update)
}
