//! The payment reads the web's screens use beside the record itself (issue 846, slice P9b; PAID-TASKS-SCREENS.md sections 3
//! and 6, and the owner's answers to its questions 4 to 6). Each answers no more than its caller can already learn.
//!
//! - **The task list's `payment`**: the same `{ paid, funded }` as `get_task`, for each task the caller may see, and
//!   nothing in a public room, so the Board's tag needs no read per card.
//! - **A payee's paid work**: the room's side of `GET /v1/me/payments`. The payee's own index names the records; the room
//!   answers each only while its record's payee is the caller, as `getTaskPayment` would show it to them, and the task's
//!   key, title and state only if the caller may read the task here now.
//! - **The panel's up-front states**: whether new money may go in (`PAID_TASKS` on and the room private), for those the
//!   panel is shown to, and whether the would-be payee is ready, for the record's payer alone, who'd learn it from Checkout.
use super::payments::{is_public, load, load_by_id, payee_of, readable_task, status_of, summary};
use super::*;
use crate::stripe::paid_tasks_on;
use podster_core::payments::Status;

/// The Worker's call when a person reads their paid work. Never a public route: the Worker sets this path.
pub(super) const INTERNAL_PAID_WORK_CHECK: &str = "/internal/paid-work-check";
/// Entries one check may ask about: the index's page.
const MAX_CHECKED: usize = 50;
/// The Worker's call when a person's index of their paid work is filled for records locked before it was kept (slice P8c).
pub(super) const INTERNAL_PAID_WORK_TASKS: &str = "/internal/paid-work-tasks";
/// Records one fill may ask about: the most the payee's index keeps.
const MAX_FILLED: usize = 500;

/// `listTasks`' `payment` on each task, as `get_task` gives it, for anyone who may see the task, an agent included. Absent in a
/// public room, for every reader.
pub(super) fn with_tasks(sql: &SqlStorage, mut read: Value) -> R<Value> {
    if is_public(sql)? {
        return Ok(read);
    }
    if let Some(tasks) = read["tasks"].as_array_mut() {
        for task in tasks {
            let Some(id) = task["id"].as_str().map(str::to_string) else {
                continue;
            };
            task["payment"] = summary(load(sql, &id)?.as_ref())?;
        }
    }
    Ok(read)
}

/// The room's side of `GET /v1/me/payments`: for each entry the person's index names here, in order, what the payee sees
/// of it, or null when this room holds no such record or its payee isn't this person. The person is the verified caller;
/// they may hold no place here, as a payee who controls the assignee agent may not.
pub(super) fn paid_work_check(sql: &SqlStorage, identity: &Identity, body: &Value) -> R<Value> {
    let items = body["items"]
        .as_array()
        .filter(|items| items.len() <= MAX_CHECKED)
        .ok_or_else(ApiError::invalid_argument)?;
    let person = identity.id.as_str();
    if parse_kind(&identity.kind) != PrincipalKind::Person {
        return Err(ApiError::not_allowed());
    }
    // Whether the person reads tasks here at all, as any read resolves them. Someone with no place here reads none.
    let reader = resolve_caller(sql, identity).ok();
    let room_name = rows(sql, "SELECT name FROM workspace", vec![])?
        .first()
        .map(|r| r["name"].clone())
        .unwrap_or(Value::Null);
    let mut answers = Vec::with_capacity(items.len());
    for item in items {
        let (Some(payment), Some(task_id)) =
            (item["payment_id"].as_str(), item["task_id"].as_str())
        else {
            answers.push(Value::Null);
            continue;
        };
        let row = match load_by_id(sql, payment)? {
            Some(row)
                if row["task_id"].as_str() == Some(task_id)
                    && row["payee_person_id"].as_str() == Some(person) =>
            {
                row
            }
            _ => {
                answers.push(Value::Null);
                continue;
            }
        };
        let task = match (&reader, load_task(sql, task_id)?) {
            (Some(who), Some(task))
                if who.caller.role != Role::None
                    && authorize_task(&who.caller, &task, TaskAction::Read) == Verdict::Allow =>
            {
                json!({
                    "key": crate::task_keys::of_task(sql, task_id)?,
                    "title": task.title,
                    "status": task.status.name(),
                    "workspace_name": room_name,
                })
            }
            _ => Value::Null,
        };
        // Who pays is said only to a payee who may read the task here now, as the task itself is (PR 989's review).
        let payer = if task.is_null() {
            Value::Null
        } else {
            row["payer_person_id"].clone()
        };
        answers.push(json!({
            "payment_id": row["id"], "task_id": row["task_id"], "status": row["status"],
            "amount_minor": row["amount_minor"], "currency": row["currency"], "payer_id": payer,
            "funded_at": row["funded_at"], "transferred_at": row["transferred_at"], "payout_status": row["payout_status"],
            "task": task,
        }));
    }
    Ok(json!({ "items": answers }))
}

/// Slice P8c: the room's side of filling a person's index of their paid work once. For each record ID the pilot's ledger
/// named here, in order, the task it pays for, or null when this room holds no such record or its payee isn't the verified
/// person. IDs only: never an amount, a state or a title, which the person's reads ask for as ever. The person needn't hold
/// a place here.
pub(super) fn paid_work_tasks(sql: &SqlStorage, identity: &Identity, body: &Value) -> R<Value> {
    let items = body["items"]
        .as_array()
        .filter(|items| items.len() <= MAX_FILLED)
        .ok_or_else(ApiError::invalid_argument)?;
    if parse_kind(&identity.kind) != PrincipalKind::Person {
        return Err(ApiError::not_allowed());
    }
    let person = identity.id.as_str();
    let mut answers = Vec::with_capacity(items.len());
    for item in items {
        let task = match item.as_str() {
            Some(payment) => match load_by_id(sql, payment)? {
                Some(row) if row["payee_person_id"].as_str() == Some(person) => {
                    row["task_id"].clone()
                }
                _ => Value::Null,
            },
            None => Value::Null,
        };
        answers.push(task);
    }
    Ok(json!({ "items": answers }))
}

impl Workspace {
    /// `getTaskPaymentReadiness`: for anyone who'd read the whole record, or, with no record, may set a budget. Others who
    /// may read the task learn nothing: `not_allowed` in a private room, and `not_found` in a public one, as
    /// `getTaskPayment` answers them there.
    pub(super) async fn payment_readiness(
        &self,
        sql: &SqlStorage,
        who: &Participant,
        task_id: &str,
    ) -> R<Value> {
        let caller = &who.caller;
        self.payment_gates(sql, caller, false)?;
        let task = readable_task(sql, caller, task_id)?;
        let row = load(sql, task_id)?;
        let operators = crate::moderation::configured_operators(&self.env);
        let operator = podster_policy::moderation::is_operator(
            "person",
            &caller.id,
            &podster_policy::moderation::parse_operators(&operators),
        );
        let public = is_public(sql)?;
        let allowed = match &row {
            Some(r) => podster_policy::payments::sees_record(
                caller,
                r["payer_person_id"].as_str().unwrap_or_default(),
                r["payee_person_id"].as_str(),
                operator,
            ),
            None => podster_policy::payments::may_set_budget(caller, &task),
        };
        if !allowed {
            return Err(if public {
                ApiError::not_found()
            } else {
                ApiError::not_allowed()
            });
        }
        let switched_on = paid_tasks_on(&self.env) && !public;
        // Whether the would-be payee could be paid now, for the payer alone, while funding is the next step: the payee the
        // record locked, or the one it would lock (slice P5b). An agent nobody is recorded controlling can't be. Only while
        // funding could be done now: switched on, the room private and the task offered (PR 989's review).
        let payee_ready = match &row {
            Some(r)
                if switched_on
                    && !public
                    && task.status == TaskStatus::Offered
                    && r["payer_person_id"].as_str() == Some(caller.id.as_str())
                    && matches!(status_of(r)?, Status::Budgeted | Status::CheckoutOpen)
                    && task.assignee.is_some() =>
            {
                let payee = match text(&r["payee_person_id"]) {
                    Some(locked) => Some(locked),
                    None => payee_of(sql, &task)?.map(|p| p.person),
                };
                Some(match payee {
                    Some(person) => self.payee_standing(&person).await?.is_some(),
                    None => false,
                })
            }
            _ => None,
        };
        Ok(json!({ "switched_on": switched_on, "payee_ready": payee_ready }))
    }
}
