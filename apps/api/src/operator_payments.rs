//! An operator's confirmation of a payment's release (issue 846, docs/spec/PAID-TASKS.md sections 3.5 and 4.4; slice P6):
//! `POST /v1/operator/payments/{payment}/confirm`, the contract's `confirmTaskPaymentRelease`.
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

/// Exactly `{ "version": n }`, n at least 1.
fn version_of(body: Option<&str>) -> R<i64> {
    let parsed: Value =
        serde_json::from_str(body.unwrap_or("")).map_err(|_| ApiError::invalid_argument())?;
    parsed
        .as_object()
        .filter(|fields| fields.len() == 1)
        .and_then(|fields| fields.get("version"))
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
    let version = version_of(body)?;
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
