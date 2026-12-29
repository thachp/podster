//! Who may take a task back from its assignee (TASK-UNASSIGN.md section 3; the architect's ruling 132). Denies by default.
//! No I/O.
//!
//! The same people who may assign the task: its requester, person or agent, and the room's owner or a human admin
//! (`TaskAction::Unassign`). A Coordinator who isn't the requester may not (Q1). The assignee never takes a task back from
//! itself: it declines or releases with a reason (`not_allowed`). Taking *accepted* work away interrupts a run on someone
//! else's machine and budget, so from `accepted` it's people only, and an agent requester is `person_only` (Q2); it may
//! still take back an offer it made, which it could already replace by reassigning. Which statuses may move at all is
//! `podster_core`'s (`invalid_transition`).
use crate::{authorize_task, Caller, PrincipalKind, TaskAction, Verdict};
use podster_core::{Task, TaskStatus};

/// Why a take-back is refused, or that it may go through.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UnassignVerdict {
    /// `authorize_task`'s own answer: `Allow`, or `not_allowed`, `task_not_found` or `not_a_participant`.
    Task(Verdict),
    /// `person_only`: an agent that may take back an offer, on a task that's accepted.
    PersonOnly,
}

/// Whether the caller may take this task back from its assignee, from current state.
pub fn authorize_unassign(caller: &Caller, task: &Task) -> UnassignVerdict {
    match authorize_task(caller, task, TaskAction::Unassign) {
        Verdict::Allow
            if caller.kind != PrincipalKind::Person && task.status == TaskStatus::Accepted =>
        {
            UnassignVerdict::PersonOnly
        }
        verdict => UnassignVerdict::Task(verdict),
    }
}
