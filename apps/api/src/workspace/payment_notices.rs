//! A room's side of the payer's paid-task notifications (issue 846, slice P9b; PAID-TASKS-SCREENS.md section 3's Today
//! cards, and the owner's answer to its question 5): what makes one, and whether one still shows. When each is due and
//! shows is `podster_core::payment_notices`'.
//!
//! - **Made by an ID-only payment event to the payer**, in the transaction of the change that made it due: `payment.fund_due`
//!   when a budget is set on a task already offered, or a budgeted task is offered; `payment.release_due` when funded work is
//!   approved. A failed debit's own `payment.failed` (slice P5) is the third. Each names the payer as its subject, as every
//!   payment event does, and Podster as its actor, so its History line shows to whoever sees the payment's other events and
//!   to nobody else. Its delivery to that payer, and to nobody else, is the notification: no table carries the kind.
//! - **Checked every time it's read**, as the person's own: only the record's payer, a person who may still read the task,
//!   and only while the record and the task are as it says.
//! - **A fund notice is for one offer.** Each offer of a budgeted task makes a new `payment.fund_due`, and only the newest
//!   of the task's still shows, so a task offered again (after an unassign, a decline or a release) asks its payer once,
//!   not once per offer it has had. Between a re-offer's commit and the outbox delivering its new item to the payer's
//!   `Principal`, no fund notice shows: the earlier item names an event that is no longer the newest, and the new item
//!   hasn't arrived. That window is a delivery's length (normally the next outbox pass); the new item shows once it lands.
//!   Accepted: showing the stale item meanwhile would ask the payer about an offer that has ended.
use super::*;
use podster_core::payment_notices::{fund_due, release_due, visible as shows, Facts, Notice};
use podster_core::payments::{Status, FAILURE_PAYMENT_FAILED};

/// The actor of these events: Podster itself, never the person whose command made them due.
const PODSTER: &str = "podster";

/// The record's state and whether its last debit failed.
fn record_state(row: &Value) -> R<(Status, bool)> {
    Ok((
        payments::status_of(row)?,
        row["failure_code"].as_str() == Some(FAILURE_PAYMENT_FAILED),
    ))
}

/// Records a notification's event for the record's payer, in the caller's transaction.
fn owe(sql: &SqlStorage, notice: Notice, row: &Value, task_id: &str, now: i64) -> R<()> {
    let payer = row["payer_person_id"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    if payer.is_empty() || payer.starts_with(crate::AGENT_ID_PREFIX) {
        return Ok(());
    }
    payments::event(
        sql,
        notice.event(),
        PODSTER,
        &payer,
        task_id,
        Some(&payer),
        now,
    )
}

/// After a new budget (`setTaskBudget`'s create), in its transaction: a task already offered asks its payer to fund it.
pub(super) fn after_budget_created(sql: &SqlStorage, task: &Task, now: i64) -> R<()> {
    let Some(row) = payments::load(sql, &task.id)? else {
        return Ok(());
    };
    let (status, failed) = record_state(&row)?;
    if fund_due(status, failed, task.status, task.assignee.is_some()) {
        owe(sql, Notice::Fund, &row, &task.id, now)?;
    }
    Ok(())
}

/// After any task command, in its transaction: a budgeted task newly offered asks its payer to fund it, and funded work
/// just approved asks its payer to release it.
pub(super) fn after_task_change(sql: &SqlStorage, before: &Task, after: &Task, now: i64) -> R<()> {
    let Some(row) = payments::load(sql, &after.id)? else {
        return Ok(());
    };
    let (status, failed) = record_state(&row)?;
    let newly_offered = after.status == TaskStatus::Offered
        && (before.status != TaskStatus::Offered || before.assignee != after.assignee);
    if newly_offered && fund_due(status, failed, after.status, after.assignee.is_some()) {
        owe(sql, Notice::Fund, &row, &after.id, now)?;
    }
    if release_due(before.status, after.status, status) {
        owe(sql, Notice::Release, &row, &after.id, now)?;
    }
    Ok(())
}

/// The notification a delivery of this event is, if any: one of the payment events above, delivered to the person it
/// names as its payer. Anyone else it reaches, if any ever does, gets the event and no notification.
pub(super) fn notice_of(
    kind: &str,
    subject: Option<&str>,
    recipient: &str,
) -> Option<&'static str> {
    let notice = Notice::of_event(kind)?;
    (subject == Some(recipient) && !recipient.starts_with(crate::AGENT_ID_PREFIX))
        .then(|| notice.kind())
}

/// Whether a paid-task notification still shows to this caller, each time they read their list (`notices::check`): its
/// record's payer, a person who may read the task now, while the record and the task are as it says. `switched_on` is
/// whether new money may go in now (`PAID_TASKS` on and the room private). Anything else, or a kind that isn't one of
/// these, doesn't show. `event_id` is the event the item was made by: a fund item shows only while it is the task's newest
/// `payment.fund_due`, the current offer's, and one naming no event doesn't show.
pub(super) fn notice_visible(
    sql: &SqlStorage,
    caller: &Caller,
    kind: &str,
    event_id: Option<&str>,
    task: Option<&Task>,
    switched_on: bool,
) -> R<bool> {
    let (Some(notice), Some(task)) = (Notice::from_kind(kind), task) else {
        return Ok(false);
    };
    if caller.kind != PrincipalKind::Person
        || caller.role == Role::None
        || authorize_task(caller, task, TaskAction::Read) != Verdict::Allow
    {
        return Ok(false);
    }
    let Some(row) = payments::load(sql, &task.id)? else {
        return Ok(false);
    };
    if row["payer_person_id"].as_str() != Some(caller.id.as_str()) {
        return Ok(false);
    }
    if notice == Notice::Fund && !current_offer(sql, &task.id, event_id)? {
        return Ok(false);
    }
    let (status, failed) = record_state(&row)?;
    Ok(shows(
        notice,
        Facts {
            status,
            failed,
            task: task.status,
            has_assignee: task.assignee.is_some(),
            switched_on,
        },
    ))
}

/// Whether this event is the task's newest `payment.fund_due`: the one its current offer made. An earlier offer's is
/// stale once the task has been offered again, even to the same assignee.
fn current_offer(sql: &SqlStorage, task_id: &str, event_id: Option<&str>) -> R<bool> {
    let Some(event_id) = event_id else {
        return Ok(false);
    };
    let newest = rows(
        sql,
        "SELECT id FROM event WHERE task_id = ? AND type = ? ORDER BY seq DESC LIMIT 1",
        vec![task_id.into(), Notice::Fund.event().into()],
    )?;
    Ok(newest
        .first()
        .and_then(|row| row["id"].as_str())
        .is_some_and(|newest| newest == event_id))
}
