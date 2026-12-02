//! Who may archive or restore a task (issue 833, the architect's ruling 13 of 2026-12-02). Denies by default. No I/O.
//!
//! Archiving takes a completed task off the room's default Board, List and Timeline. It's a hide only: the task keeps its
//! status, key, link, submissions, dependencies and history, nothing is deleted, and restoring puts it back as completed.
//! The room's owner, a human admin, or a person member with the Coordinator preset may do either, never an agent, whatever
//! role or scope is stored for it. Who may read an archived task is unchanged: `crate::can_see_task` decides that, as for any
//! other task, so an agent keeps seeing what it could already see.
use crate::{coordinates_plan, Caller, PrincipalKind, Role};

/// A completed task was archived. Its subject is the task; IDs only.
pub const TASK_ARCHIVED: &str = "task.archived";
/// An archived task was restored to the Board. Its subject is the task; IDs only.
pub const TASK_RESTORED: &str = "task.restored";

/// Whether the caller may archive or restore a task: the room's owner, a human admin, or a person member with the Coordinator
/// preset. Never an agent.
pub fn may_archive_task(caller: &Caller) -> bool {
    caller.kind == PrincipalKind::Person
        && (matches!(caller.role, Role::Owner | Role::Admin) || coordinates_plan(caller))
}
