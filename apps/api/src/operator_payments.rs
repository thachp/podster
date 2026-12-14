//! The operators' payment routes (issue 846, docs/spec/PAID-TASKS.md sections 3.5, 4.4 and 6): an operator's confirmation
//! of a payment's release (slice P6), `POST /v1/operator/payments/{payment}/confirm`, the contract's
//! `confirmTaskPaymentRelease`; and slice P8's queue, `GET /v1/operator/payments` (`listOperatorPayments`), and actions on
//! one record from it: settling a transfer whose outcome is unknown (`settleTaskPaymentTransfer`), taking a record from
//! review back to funded (`resumeTaskPayment`) and a refund (`refundTaskPaymentAsOperator`); slice P8b's close of a
//! record held in review by design (`closeTaskPayment`), which moves no money; and slice P8c's refund of what a partly lost
//! dispute left the payer short (`refundTaskPaymentRemainder`).
//!
//! - **The queue asks the rooms that hold money.** The pilot's ledger names the rooms holding a reservation open, or
//!   closed in the last 90 days; each room answers its own records on the queue, and this merges them oldest first, 50 a
//!   page. The ledger routes and authorizes nothing: each room decides what's on its queue. P8's actions find a record's
//!   room by its own ledger row, the same way.
//! - **The kill switch.** The queue, settling, closing and refunds keep working while `PAID_TASKS` is off; a resume answers
//!   `payments_off`, as a confirm does, since both lead toward a release.
//!
//! - **People only, operators only.** An agent is `person_only` first. Anyone the deployment's `OPERATORS` doesn't name is
//!   answered as a route that doesn't exist, as is an unknown payment.
//! - **Behind the guards.** A key that isn't a restricted test key, or `PAID_TASKS` off, answers `payments_off`.
//! - **Routed by a read model that authorizes nothing.** `stripe_object_index` names the room and task of a record whose
//!   release its payer approved; the room then decides everything from its own record, the operator again included, and
//!   refuses an operator who is the record's payer or payee (`self_review`). A wrong or stale row reaches a room that holds
//!   no such record and answers `not_found`.
//!
//! This file writes no log line: the room logs the record's ID and fixed codes.
use crate::error::ApiError;
use crate::stripe::{key_is_test, paid_tasks_on, payments_off};
use crate::Caller;
use podster_policy::payouts::authorize_person;
use podster_policy::PrincipalKind;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use wasm_bindgen::JsValue;
use worker::*;

type R<T> = std::result::Result<T, ApiError>;

/// The room's side of a confirmation, reached only from here.
pub const INTERNAL_PAYMENT_CONFIRM: &str = "/internal/payment-confirm";
/// The room's side of the queue and slice P8's actions, reached only from here.
pub const INTERNAL_PAYMENT_OPERATOR: &str = "/internal/payment-operator";
/// How many rooms the queue asks at once.
const ROOMS_AT_ONCE: usize = 10;
/// The longest idempotency key taken.
const MAX_KEY_BYTES: usize = 255;

fn kind(caller: &Caller) -> PrincipalKind {
    if caller.kind == "person" {
        PrincipalKind::Person
    } else {
        PrincipalKind::Agent
    }
}

/// A payment record's ID, as the contract's path takes it: `pay_` and 32 lower-case hex digits.
pub fn is_payment_id(id: &str) -> bool {
    id.len() == 36
        && id.strip_prefix("pay_").is_some_and(|rest| {
            rest.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
}

/// Exactly `{ "version": n }`, n at least 1, after the operator was checked: `allowed` is the action's list in
/// closed_bodies.rs.
fn version_of(body: Option<&str>, allowed: &[&str]) -> R<i64> {
    let parsed: Value =
        serde_json::from_str(body.unwrap_or("")).map_err(|_| ApiError::invalid_argument())?;
    crate::closed_bodies::only_keys(&parsed, allowed)?;
    parsed
        .get("version")
        .and_then(Value::as_i64)
        .filter(|v| *v >= 1)
        .ok_or_else(ApiError::invalid_argument)
}

/// `confirmTaskPaymentRelease`.
pub async fn confirm(
    env: &Env,
    caller: &Caller,
    payment: &str,
    body: Option<&str>,
    key: Option<String>,
) -> R<Response> {
    if let Err(refusal) = authorize_person(kind(caller)) {
        return Err(crate::payouts::refused(refusal));
    }
    let operator = crate::moderation::require_operator(env, caller).is_ok();
    if !podster_policy::payments::may_confirm_release(kind(caller), operator) {
        return Err(ApiError::not_found());
    }
    if !key_is_test(env) || !paid_tasks_on(env) {
        return Err(payments_off());
    }
    if !is_payment_id(payment) {
        return Err(ApiError::not_found());
    }
    let version = version_of(body, crate::closed_bodies::CONFIRM_TASK_PAYMENT_RELEASE)?;
    let key = key
        .filter(|k| !k.is_empty() && k.len() <= MAX_KEY_BYTES)
        .ok_or_else(ApiError::idempotency_required)?;
    let routed = env
        .d1("DB")?
        .prepare("SELECT workspace_id, task_id FROM stripe_object_index WHERE object_id = ? AND kind = 'payment'")
        .bind(&[JsValue::from_str(payment)])?
        .first::<Value>(None)
        .await?;
    let (Some(room), Some(task)) = (
        routed
            .as_ref()
            .and_then(|r| r["workspace_id"].as_str())
            .filter(|room| crate::valid_id(room)),
        routed.as_ref().and_then(|r| r["task_id"].as_str()),
    ) else {
        return Err(ApiError::not_found());
    };
    let hash = format!(
        "{:x}",
        Sha256::digest(format!("confirm\u{0}{payment}\u{0}{version}").as_bytes())
    );
    let message = json!({
        "payment": payment, "task": task, "operator": caller.id, "version": version, "key": key, "hash": hash,
    });
    let stub = env
        .durable_object("WORKSPACE")?
        .id_from_name(room)?
        .get_stub()?;
    crate::forward(
        stub,
        INTERNAL_PAYMENT_CONFIRM,
        "",
        Headers::new(),
        Method::Post,
        Some(message.to_string()),
    )
    .await
}

/// The person-only, operators-only and test-key gates every route here starts with, in that order. Anyone who isn't an
/// operator is answered as a route that doesn't exist.
fn gates(env: &Env, caller: &Caller) -> R<()> {
    if let Err(refusal) = authorize_person(kind(caller)) {
        return Err(crate::payouts::refused(refusal));
    }
    let operator = crate::moderation::require_operator(env, caller).is_ok();
    if !podster_policy::payments::may_confirm_release(kind(caller), operator) {
        return Err(ApiError::not_found());
    }
    if !key_is_test(env) {
        return Err(payments_off());
    }
    Ok(())
}

async fn ask_room(env: &Env, room: &str, message: &Value) -> R<Response> {
    let stub = env
        .durable_object("WORKSPACE")?
        .id_from_name(room)?
        .get_stub()?;
    crate::forward(
        stub,
        INTERNAL_PAYMENT_OPERATOR,
        "",
        Headers::new(),
        Method::Post,
        Some(message.to_string()),
    )
    .await
}

/// `listOperatorPayments`: the queue across the rooms that hold money, oldest first, one page.
pub async fn queue(env: &Env, caller: &Caller, url: &Url) -> R<Response> {
    gates(env, caller)?;
    let cursor = match url.query_pairs().find(|(name, _)| name == "cursor") {
        None => None,
        Some((_, value)) if value.is_empty() => None,
        Some((_, value)) => Some(
            podster_core::payment_operator::parse_cursor(&value)
                .ok_or_else(ApiError::invalid_argument)?,
        ),
    };
    let ledger = crate::principal::payment_ledger::call(
        env,
        crate::principal::payment_ledger::LEDGER,
        crate::principal::payment_ledger::ROOMS,
        &json!({}),
    )
    .await?;
    let rooms: Vec<String> = ledger["rooms"]
        .as_array()
        .map(|all| {
            all.iter()
                .filter_map(|r| r.as_str())
                .filter(|r| crate::valid_id(r))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let message = json!({ "action": "queue", "operator": caller.id });
    let mut items: Vec<Value> = Vec::new();
    for chunk in rooms.chunks(ROOMS_AT_ONCE) {
        let asked = chunk.iter().map(|room| ask_room(env, room, &message));
        for answer in futures_util::future::join_all(asked).await {
            // A room that can't answer now is left out of this page, and an operator reads again.
            let Ok(mut answer) = answer else { continue };
            if answer.status_code() != 200 {
                continue;
            }
            let read: Value = answer.json().await?;
            items.extend(read["items"].as_array().cloned().unwrap_or_default());
        }
    }
    let key = |item: &Value| {
        (
            item["since"].as_i64().unwrap_or_default(),
            item["payment"]["id"]
                .as_str()
                .unwrap_or_default()
                .to_string(),
        )
    };
    let mut items: Vec<Value> = items
        .into_iter()
        .filter(|item| {
            let (since, id) = key(item);
            podster_core::payment_operator::after_cursor(since, &id, cursor.as_ref())
        })
        .collect();
    items.sort_by_key(key);
    let page = podster_core::payment_operator::QUEUE_PAGE;
    let next_cursor = (items.len() > page).then(|| {
        let (since, id) = key(&items[page - 1]);
        podster_core::payment_operator::cursor_of(since, &id)
    });
    items.truncate(page);
    let payments: Vec<Value> = items
        .into_iter()
        .map(|item| {
            json!({
                "workspace_id": item["workspace_id"], "payment": item["payment"], "stripe": item["stripe"],
                "review_cause": item["review_cause"],
            })
        })
        .collect();
    Ok(Response::from_json(
        &json!({ "payments": payments, "next_cursor": next_cursor }),
    )?)
}

/// Exactly `{ "version": n }`, or for a resume or a close exactly `{ "version": n, "reason": code }`, each the action's
/// list in closed_bodies.rs, asked after the operator was checked.
fn act_body(action: &str, body: Option<&str>) -> R<(i64, Option<String>)> {
    let parsed: Value =
        serde_json::from_str(body.unwrap_or("")).map_err(|_| ApiError::invalid_argument())?;
    let allowed = match action {
        "settle" => crate::closed_bodies::SETTLE_TASK_PAYMENT_TRANSFER,
        "resume" => crate::closed_bodies::RESUME_TASK_PAYMENT,
        "refund" => crate::closed_bodies::REFUND_TASK_PAYMENT_AS_OPERATOR,
        "close" => crate::closed_bodies::CLOSE_TASK_PAYMENT,
        "refund_remainder" => crate::closed_bodies::REFUND_TASK_PAYMENT_REMAINDER,
        _ => return Err(ApiError::not_found()),
    };
    crate::closed_bodies::only_keys(&parsed, allowed)?;
    let fields = parsed.as_object().ok_or_else(ApiError::invalid_argument)?;
    let version = fields
        .get("version")
        .and_then(Value::as_i64)
        .filter(|v| *v >= 1)
        .ok_or_else(ApiError::invalid_argument)?;
    let reasons: Option<fn(&str) -> Option<&'static str>> = match action {
        "resume" => Some(podster_core::payment_operator::resume_reason),
        "close" => Some(podster_core::payment_close::close_reason),
        _ => None,
    };
    let reason = match reasons {
        Some(known) => Some(
            fields
                .get("reason")
                .and_then(Value::as_str)
                .and_then(known)
                .ok_or_else(ApiError::invalid_argument)?
                .to_string(),
        ),
        None => None,
    };
    Ok((version, reason))
}

/// Slice P8's actions on one record, `settle-transfer`, `resume` and `refund`, slice P8b's `close` and slice P8c's
/// `refund-remainder`.
pub async fn act(
    env: &Env,
    caller: &Caller,
    payment: &str,
    segment: &str,
    body: Option<&str>,
    key: Option<String>,
) -> R<Response> {
    let action = match segment {
        "settle-transfer" => "settle",
        "resume" => "resume",
        "refund" => "refund",
        "close" => "close",
        "refund-remainder" => "refund_remainder",
        _ => return Err(ApiError::not_found()),
    };
    gates(env, caller)?;
    // Only a resume leads toward a release; settling and refunds keep working while the kill switch is off.
    if action == "resume" && !paid_tasks_on(env) {
        return Err(payments_off());
    }
    if !is_payment_id(payment) {
        return Err(ApiError::not_found());
    }
    let (version, reason) = act_body(action, body)?;
    let key = key
        .filter(|k| !k.is_empty() && k.len() <= MAX_KEY_BYTES)
        .ok_or_else(ApiError::idempotency_required)?;
    let found = crate::principal::payment_ledger::call(
        env,
        crate::principal::payment_ledger::LEDGER,
        crate::principal::payment_ledger::FIND,
        &json!({ "payment_id": payment }),
    )
    .await?;
    let Some(room) = found["workspace_id"]
        .as_str()
        .filter(|room| crate::valid_id(room))
    else {
        return Err(ApiError::not_found());
    };
    let hash = format!(
        "{:x}",
        Sha256::digest(
            format!(
                "{action}\u{0}{payment}\u{0}{version}\u{0}{}",
                reason.as_deref().unwrap_or_default()
            )
            .as_bytes()
        )
    );
    let message = json!({
        "action": action, "payment": payment, "operator": caller.id, "version": version, "reason": reason,
        "key": key, "hash": hash,
    });
    ask_room(env, room, &message).await
}
