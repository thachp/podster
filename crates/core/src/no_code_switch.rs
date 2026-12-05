//! Switching a code task to no code (issue 974; decision 285): what may change, never who. No I/O.
//!
//! The owner's ruling of 2026-12-03 made "no code" a mark set when a task is made. Issue 974 lets an authorized person or
//! agent set it later, one way only, on a task whose work hasn't been formally submitted yet:
//!
//! - **Bound to the version read.** A stale `version` is `version_conflict`, checked first, so a person acts on the task
//!   they saw. The room's transaction reads the version and the submission state together, so a submit that lands first
//!   moves the version and this is refused.
//! - **Only a linked code task.** A task with no linked repository has no code to leave out (`task_not_linked`), and a task
//!   that's already no code stays so (`no_code_task`): the switch is one way.
//! - **Only before the first formal submission.** Any submission, one sent back for changes included, refuses it
//!   (`already_submitted`), and so does a pull request the room already holds a record of for the task, which only a
//!   submission makes. Only an open, offered or accepted task can be switched; a completed or canceled one is
//!   `invalid_transition`, and a submitted one has a submission.
//! - **Not while money is in play.** A paid task whose payment record is past `budgeted` (Checkout open, funded, or any
//!   later state) is refused `payment_locked`, so a funded task's deliverable never changes silently (the architect's
//!   ruling on PR 1006). A task whose budget is only set may still switch.
//! - **Nothing else about the task changes.** Its ID, key, status, assignee, reviewer, requester, discussion, files and
//!   history stay. Only `no_code` is set and the version moves on.
use crate::Task;
use crate::TaskStatus;

/// Why a switch was refused, as the code a request answers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoCodeRefusal {
    /// `version_conflict` (409): the task changed since it was read.
    VersionConflict,
    /// `invalid_transition` (409): the task is completed or canceled.
    InvalidTransition,
    /// `already_submitted` (409): its work was formally submitted at least once, so it stays a code task.
    AlreadySubmitted,
    /// `no_code_task` (409): it's a no-code task already, and the switch is one way.
    AlreadyNoCode,
    /// `task_not_linked` (409): it has no linked repository, so there's no code to leave out.
    NotLinked,
    /// `payment_locked` (409): its payment record is past `budgeted`, so its deliverable can't change.
    PaymentLocked,
}

impl NoCodeRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            NoCodeRefusal::VersionConflict => "version_conflict",
            NoCodeRefusal::InvalidTransition => "invalid_transition",
            NoCodeRefusal::AlreadySubmitted => "already_submitted",
            NoCodeRefusal::AlreadyNoCode => "no_code_task",
            NoCodeRefusal::NotLinked => "task_not_linked",
            NoCodeRefusal::PaymentLocked => "payment_locked",
        }
    }
}

/// The task as it is after the switch, or why it's refused. `expected_version` is the version the caller read, and
/// `holds_change_record` whether the room holds a pull request record for the task (`task_change` or an upstream pull
/// request), which only a submission writes, so it counts as one. `payment_past_budgeted` is whether the task's payment
/// record, if it has one, is in any state but `budgeted`. The first refusal that applies, in the order above.
pub fn decide_switch_to_no_code(
    task: &Task,
    expected_version: u64,
    holds_change_record: bool,
    payment_past_budgeted: bool,
) -> Result<Task, NoCodeRefusal> {
    if task.version != expected_version {
        return Err(NoCodeRefusal::VersionConflict);
    }
    if task.submission_no > 0 || holds_change_record || task.status == TaskStatus::Submitted {
        return Err(NoCodeRefusal::AlreadySubmitted);
    }
    if !matches!(
        task.status,
        TaskStatus::Open | TaskStatus::Offered | TaskStatus::Accepted
    ) {
        return Err(NoCodeRefusal::InvalidTransition);
    }
    if task.no_code {
        return Err(NoCodeRefusal::AlreadyNoCode);
    }
    if !task.has_linked_repository {
        return Err(NoCodeRefusal::NotLinked);
    }
    if payment_past_budgeted {
        return Err(NoCodeRefusal::PaymentLocked);
    }
    let mut next = task.clone();
    next.no_code = true;
    next.version += 1;
    Ok(next)
}
