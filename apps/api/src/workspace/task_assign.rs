//! What reassigning an offer does to the agent it was offered to before (TASK-UNASSIGN.md section 10 Q4, the architect's
//! ruling 132: "reassignment should do the same, but as its own change"). `assign_task` runs through
//! `handle_task_command_with` like every task verb; this runs after its decision is recorded, in the same transaction.
//!
//! When an offered task goes to a different principal, the former assignee's remote A2A tasks for it are told to cancel,
//! once each, as a cancel or an unassign does (`task_unassign::after`), and reading them ends. Only that agent's attempts on
//! this task change: the new assignee's offer is untouched. Offering the task to the agent it's already offered to is
//! refused by core (`invalid_transition`), so it cancels nothing. A queued offer to the former agent not yet sent is dropped
//! at send time, since the task is no longer offered to it (`podster_core::a2a::may_send_kind`).
use super::*;

/// After an assign is recorded, in its transaction: `before` is the task as it stood, `after` as the assign left it.
pub(super) fn after(sql: &SqlStorage, before: &Task, after: &Task, now: i64) -> R<()> {
    if before.status != TaskStatus::Offered {
        return Ok(());
    }
    let Some(former) = before.assignee.as_deref() else {
        return Ok(());
    };
    if after.assignee.as_deref() == Some(former) {
        return Ok(());
    }
    // Only a sent attempt still being read has a remote task to cancel.
    exec(
        sql,
        "UPDATE a2a_attempt SET cancel_state = 'due', reading_ended = 1, read_ended_reason = 'task_reassigned', updated_at = ?
          WHERE task_id = ? AND agent_id = ? AND state = 'sent' AND remote_task_id IS NOT NULL AND reading_ended = 0",
        vec![now.into(), before.id.as_str().into(), former.into()],
    )
}
