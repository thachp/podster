//! Who may switch a code task to no code (issue 974; decision 284). Denies by default. No I/O.
//!
//! The switch takes the repository's steps away from a task, as the no-code mark does when a task is made (the owner's
//! ruling of 2026-12-03), so it's decided by the same people who may change what the task asks for: its requester,
//! person or agent, and the room's owner or a human admin. Nobody else, so the assignee can't turn its own code task into
//! one that needs no commit, and neither can the reviewer, a member who isn't its requester, a guest or anyone outside the
//! room. A task the caller can't see answers as one that doesn't exist. What may change, and when, is
//! `podster_core::no_code_switch`'s.
use crate::{authorize_task, Caller, TaskAction, Verdict};
use podster_core::Task;

/// A code task was switched to no code. Its subject is the task; IDs only, on the task's history.
pub const TASK_SWITCHED_TO_NO_CODE: &str = "task.switched_to_no_code";

/// Whether the caller may switch this task to no code: exactly who may edit its instructions (`TaskAction::Update`).
pub fn authorize_switch_to_no_code(caller: &Caller, task: &Task) -> Verdict {
    authorize_task(caller, task, TaskAction::Update)
}
