//! Switching a code task to no code (issue 974; decision 285): `POST tasks/{t}/no-code`. Policy decides who
//! (`podster_policy::no_code_switch`), core decides what (`podster_core::no_code_switch`), and this reads the rows and writes
//! what core decided, in the command's transaction, beside the idempotency record `Workspace::command_checked` keeps.
//!
//! **What it writes.** Step 83's `task_no_code` row, so every read and every repository check from then on sees a no-code
//! task, and the task's version moved on, so a submit, an edit or a Runner's run against an older read is refused or
//! stops. Nothing else about the task changes: its ID, key, status, assignee, reviewer, requester, discussion, files and
//! history stay. One ID-only `task.switched_to_no_code` event names the actor on the task's history, and goes to the task's
//! other parties' inboxes, the assignee's included, so an agent working on it hears at once.
//!
//! **The repository links it drops.** Only a submission makes a pull request record (`task_change`) or an upstream pull
//! request (`upstream_pr`), so a task that's never been submitted holds neither, and one that holds either is refused as
//! submitted. What it can hold is its existing-repository base (`task_base`), which this deletes as an accept does, and its
//! assignee's repository token, which `store::mark_stale_repo_tokens` marks for the alarm to revoke, since a no-code task's
//! assignee holds none. **Nothing on GitHub is deleted or closed:** a branch or a pull request an agent made for the task
//! before its first submission is the agent's, Podster holds no record of it, and it stays as it is. Runner's run in flight
//! sees the task's `no_code` at its next check-in or before it publishes, and stops without pushing.
//!
//! **Paid tasks.** A task whose payment record is past `budgeted` is refused `payment_locked`, read in the same transaction.
use super::*;
use podster_core::no_code_switch::decide_switch_to_no_code;
use podster_policy::no_code_switch::{authorize_switch_to_no_code, TASK_SWITCHED_TO_NO_CODE};

/// Erased with a deleted room's content (`room_delete::erase_if_due`), in this order, before the core tables. A no-code task's mark (step 83, issue 870): it names the task, so it goes before the task.
pub(super) const ERASED: &[&str] = &["task_no_code"];

/// Whether the caller may still switch this task, run again before a stored answer is replayed, so a retry can't reach
/// someone who has since lost the right or the sight of the task. It refuses as the live command does.
pub(super) fn recheck(sql: &SqlStorage, caller: &Caller, task_id: &str) -> R<()> {
    allowed(sql, caller, task_id).map(|_| ())
}

fn allowed(sql: &SqlStorage, caller: &Caller, task_id: &str) -> R<Task> {
    require_id(task_id)?;
    let task = load_task(sql, task_id)?.ok_or_else(ApiError::task_not_found)?;
    ApiError::from_verdict(authorize_switch_to_no_code(caller, &task))?;
    Ok(task)
}

/// Whether the room holds a pull request record for the task: one Podster linked at a submission, or the upstream pull
/// request it opened on an existing repository. Only a submission makes either, so either counts as one.
fn holds_change_record(sql: &SqlStorage, task_id: &str) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT 1 FROM task_change WHERE task_id = ?1 UNION ALL SELECT 1 FROM upstream_pr WHERE task_id = ?1 LIMIT 1",
        vec![task_id.into()],
    )?
    .is_empty())
}

/// Whether the task's payment record, if it has one, is past `budgeted`: Checkout open, funded or any later state. Then
/// its deliverable can't change (the architect's ruling on PR 1006), and the switch is `payment_locked`. A record set aside
/// after a refund before acceptance (step 125) is no longer the task's.
fn payment_past_budgeted(sql: &SqlStorage, task_id: &str) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT 1 FROM task_payment WHERE task_id = ? AND status <> 'budgeted' AND retired_at IS NULL",
        vec![task_id.into()],
    )?
    .is_empty())
}

/// `switchTaskToNoCode`. The body is `{ version }`, the task's version as read. A task the caller can't see answers as one
/// that doesn't exist, and anyone else who may not switch it gets `not_allowed`.
pub(super) fn handle(
    sql: &SqlStorage,
    caller: &Caller,
    task_id: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    let task = allowed(sql, caller, task_id)?;
    let object = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    if object.keys().any(|key| key != "version") {
        return Err(ApiError::invalid_argument());
    }
    let expected = object
        .get("version")
        .and_then(Value::as_u64)
        .ok_or_else(ApiError::invalid_argument)?;
    // The version and the submission state are read in this transaction, so a submit can't land between the check and the
    // write: one that landed first moved the version, or left a submission, and this is refused.
    let switched = decide_switch_to_no_code(
        &task,
        expected,
        holds_change_record(sql, task_id)?,
        payment_past_budgeted(sql, task_id)?,
    )
    .map_err(|refusal| ApiError::api(409, refusal.code()))?;
    exec(
        sql,
        "INSERT INTO task_no_code (task_id) VALUES (?)",
        vec![task_id.into()],
    )?;
    store::save_task(sql, &switched, now)?;
    // Its existing-repository base, which only a code task's work starts from. An accept owes a fresh one anyway.
    exec(
        sql,
        "DELETE FROM task_base WHERE task_id = ?",
        vec![task_id.into()],
    )?;
    // A no-code task's assignee holds no repository token, so one it holds for this task is marked for revocation.
    store::mark_stale_repo_tokens(sql, now)?;
    let mut parties: Vec<String> = [
        Some(&switched.requester),
        switched.assignee.as_ref(),
        Some(&switched.reviewer),
    ]
    .into_iter()
    .flatten()
    .filter(|party| **party != caller.id)
    .cloned()
    .collect();
    parties.sort();
    parties.dedup();
    let mut recipients = Vec::new();
    for party in parties {
        if participant(sql, &party)?.is_some() {
            recipients.push(party);
        }
    }
    store::record_event_about(
        sql,
        TASK_SWITCHED_TO_NO_CODE,
        &caller.id,
        None,
        Some(task_id),
        &store::Transition {
            prior_status: Some(task.status.name()),
            new_status: Some(switched.status.name()),
            task_version: Some(switched.version),
            ..store::Transition::NONE
        },
        recipients,
        now,
    )?;
    task_json_in(sql, &switched)
}
