//! Taking a task back from its assignee (TASK-UNASSIGN.md; the architect's ruling 132): `POST tasks/{t}/unassign` with
//! `{version}`. It runs through `handle_task_command_with` like every task verb: policy (`podster_policy::task_unassign`),
//! the payee lock (`TaskMove::Unassign`), core (`Command::Unassign`), then the task row, one ID-only `task.unassigned` event
//! to the former assignee and the requester with its outbox rows (`store::record_decision`), and the idempotency record
//! `Workspace::command` keeps, all in the command's transaction. The repository token goes stale and unfinished uploads end
//! there too, as for any task leaving `accepted`.
//!
//! What's left is here: the former assignee's remote A2A tasks are told to cancel, once each, as a cancel does, and its
//! specialist choice ends with the assignment. A queued offer not yet sent is dropped at send time, since the task is no
//! longer offered to that agent (`podster_core::a2a::may_send_kind`). The inbox event wakes the former agent, with no
//! content; a Runner run already going stops at its next check-in, when the task is no longer accepted by it.
use super::*;
use podster_policy::task_unassign::{authorize_unassign, UnassignVerdict};

/// Policy's answer, `person_only` for an agent taking back accepted work (Q2) and the plain verdict otherwise, which the
/// caller answers as for every task verb.
pub(super) fn authorize(caller: &Caller, task: &Task) -> R<Verdict> {
    match authorize_unassign(caller, task) {
        UnassignVerdict::Task(verdict) => Ok(verdict),
        UnassignVerdict::PersonOnly => Err(ApiError::api(403, "person_only")),
    }
}

/// After the decision is recorded, in its transaction: what the former assignee (`before.assignee`) still held.
pub(super) fn after(sql: &SqlStorage, before: &Task, now: i64) -> R<()> {
    let Some(former) = before.assignee.as_deref() else {
        return Ok(());
    };
    // Its remote tasks are canceled, as `cancel_task`'s are (Q4): only a sent attempt still being read has one.
    exec(
        sql,
        "UPDATE a2a_attempt SET cancel_state = 'due', reading_ended = 1, read_ended_reason = 'task_unassigned', updated_at = ?
          WHERE task_id = ? AND agent_id = ? AND state = 'sent' AND remote_task_id IS NOT NULL AND reading_ended = 0",
        vec![now.into(), before.id.as_str().into(), former.into()],
    )?;
    // A later offer starts a fresh choice: "unassign and assign again" (TASK-UNASSIGN.md section 4).
    exec(
        sql,
        "DELETE FROM task_specialist WHERE task_id = ?",
        vec![before.id.as_str().into()],
    )
}
