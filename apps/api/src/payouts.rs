//! A person's payouts (issue 846, docs/spec/PAID-TASKS.md sections 1, 2.1, 3.4 and 4.4; slice P4): the routes of
//! `getMyPayouts`, `startPayoutOnboarding`, `setPersonPayoutsApproval` and `setPersonPaidTasksPayer`, and a connected
//! account's nudge. The record itself is in the person's own Principal (`crate::principal::payouts`).
//!
//! - **People only** (`podster_policy::payouts`): an agent, a coordinator included, is `person_only` first, on every
//!   route. A person reads and sets up only their own, addressed by their verified ID. Operators set the flags, never
//!   their own, and anyone else is answered as a route that doesn't exist.
//! - **Behind the guards.** A key that isn't a restricted test key answers `payments_off` on every route. `PAID_TASKS`
//!   off refuses onboarding with `payments_off`; the standing read and the operators' flags keep working.
//! - **The Account Link is the person's alone.** It goes back in the answer to the person who asked, and nowhere else.
//!   This file writes no log line at all (`packages/contracts/check.mjs` holds it to that).
//! - **So is an Express Dashboard login link** (slice P9b, `createPayoutDashboardLink`): a fresh one for a payee who is
//!   ready now, handed back to them alone, never logged or kept, as onboarding's is. It keeps working while `PAID_TASKS` is
//!   off, since it moves nothing and lets the person see their own payouts.
use crate::error::ApiError;
use crate::principal::payouts::{call, DASHBOARD, FLAG, FLAG_RECORDED, NUDGE, ONBOARD, STANDING};
use crate::stripe::{key_is_test, paid_tasks_on, payments_off};
use crate::Caller;
use futures_util::future::{select, Either};
use podster_core::payouts::Flag;
use podster_core::stripe_nudges::Nudge;
use podster_policy::payouts::{authorize_flag_change, authorize_person, PayoutRefusal};
use podster_policy::PrincipalKind;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::Duration;
use worker::*;

type R<T> = std::result::Result<T, ApiError>;

/// The longest idempotency key taken.
const MAX_KEY_BYTES: usize = 255;
/// The nudge route answers the gateway within its wait, as a room's does.
const PERSON_TIMEOUT_MS: u64 = 3_000;

/// A person's ID, as the gateway names one: `per_` then letters, digits and `_`, at most 128 bytes. That is narrower than
/// `crate::valid_id`, which also takes `-`, and exactly what a Stripe idempotency key's record takes
/// (`podster_egress::stripe::idempotency_key`), so every person who passes here can have an account made.
pub fn is_person_id(id: &str) -> bool {
    crate::valid_id(id)
        && id.strip_prefix("per_").is_some_and(|rest| {
            !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        })
}

fn kind(caller: &Caller) -> PrincipalKind {
    if caller.kind == "person" {
        PrincipalKind::Person
    } else {
        PrincipalKind::Agent
    }
}

/// The refusal policy gave, as the API answers it.
pub(crate) fn refused(refusal: PayoutRefusal) -> ApiError {
    ApiError::api(refusal.status(), refusal.code())
}

/// The idempotency key a command must carry.
fn command_key(key: Option<String>) -> R<String> {
    let key = key.ok_or_else(ApiError::idempotency_required)?;
    if key.is_empty() || key.len() > MAX_KEY_BYTES {
        return Err(ApiError::invalid_argument());
    }
    Ok(key)
}

/// `GET /v1/me/payouts`: the caller's own standing. A read, so it answers while `PAID_TASKS` is off. When the person has
/// an account that isn't ready, their object reads it from Stripe first, at most every few seconds: that's how coming
/// back from onboarding is seen.
pub async fn standing(env: &Env, caller: &Caller) -> R<Response> {
    if let Err(refusal) = authorize_person(kind(caller)) {
        return Err(refused(refusal));
    }
    if !key_is_test(env) {
        return Err(payments_off());
    }
    if !is_person_id(&caller.id) {
        return Err(ApiError::not_found());
    }
    call(
        env,
        &caller.id,
        STANDING,
        &json!({ "person": caller.id, "refresh": true }),
    )
    .await
}

/// `POST /v1/me/payouts/onboarding`: an approved person's own account, made if there's none, and a fresh Account Link.
pub async fn onboard(
    env: &Env,
    caller: &Caller,
    body: Option<&str>,
    key: Option<String>,
) -> R<Response> {
    if let Err(refusal) = authorize_person(kind(caller)) {
        return Err(refused(refusal));
    }
    if !key_is_test(env) || !paid_tasks_on(env) {
        return Err(payments_off());
    }
    if !is_person_id(&caller.id) {
        return Err(ApiError::not_found());
    }
    // No body, or an empty object: nothing a client sends names an account, a country or a URL.
    let body = body.unwrap_or("").trim();
    if !body.is_empty() {
        let parsed: Value = serde_json::from_str(body).map_err(|_| ApiError::invalid_argument())?;
        crate::closed_bodies::only_keys(&parsed, crate::closed_bodies::START_PAYOUT_ONBOARDING)?;
    }
    let key = command_key(key)?;
    // Stripe's idempotency key for the link comes from the caller's: a retry with the same key is answered the same link
    // by Stripe, and a new key gets a new one. Only a hash of it goes to Stripe.
    let digest = format!(
        "{:x}",
        Sha256::digest(format!("payout-link\u{0}{key}").as_bytes())
    );
    let step = format!("link_{}", &digest[..24]);
    call(
        env,
        &caller.id,
        ONBOARD,
        &json!({ "person": caller.id, "link_step": step }),
    )
    .await
}

/// `POST /v1/me/payouts/dashboard`: a fresh Express Dashboard login link for the caller's own account, when they're ready to
/// be paid now (slice P9b). The body is empty or `{}`.
pub async fn dashboard(
    env: &Env,
    caller: &Caller,
    body: Option<&str>,
    key: Option<String>,
) -> R<Response> {
    if let Err(refusal) = authorize_person(kind(caller)) {
        return Err(refused(refusal));
    }
    if !key_is_test(env) {
        return Err(payments_off());
    }
    if !is_person_id(&caller.id) {
        return Err(ApiError::not_found());
    }
    let body = body.unwrap_or("").trim();
    if !body.is_empty() {
        let parsed: Value = serde_json::from_str(body).map_err(|_| ApiError::invalid_argument())?;
        crate::closed_bodies::only_keys(
            &parsed,
            crate::closed_bodies::CREATE_PAYOUT_DASHBOARD_LINK,
        )?;
    }
    let key = command_key(key)?;
    // As onboarding's link: Stripe's idempotency key comes from a hash of the caller's, so a retry gets the same link.
    let digest = format!(
        "{:x}",
        Sha256::digest(format!("payout-dashboard\u{0}{key}").as_bytes())
    );
    let step = format!("dash_{}", &digest[..24]);
    call(
        env,
        &caller.id,
        DASHBOARD,
        &json!({ "person": caller.id, "link_step": step }),
    )
    .await
}

/// `POST /v1/operator/people/{person}/payouts` and `…/payer`: an operator sets or clears the person's flag.
pub async fn set_flag(
    env: &Env,
    caller: &Caller,
    person: &str,
    segment: &str,
    body: Option<&str>,
    key: Option<String>,
) -> R<Response> {
    let flag = Flag::from_segment(segment).ok_or_else(ApiError::not_found)?;
    let operator = crate::moderation::require_operator(env, caller).is_ok();
    if let Err(refusal) = authorize_flag_change(kind(caller), operator, caller.id == person) {
        return Err(refused(refusal));
    }
    if !key_is_test(env) {
        return Err(payments_off());
    }
    if !is_person_id(person) {
        return Err(ApiError::not_found());
    }
    let parsed: Value =
        serde_json::from_str(body.unwrap_or("")).map_err(|_| ApiError::invalid_argument())?;
    crate::closed_bodies::only_keys(
        &parsed,
        match flag {
            Flag::Payer => crate::closed_bodies::SET_PERSON_PAID_TASKS_PAYER,
            Flag::Payouts => crate::closed_bodies::SET_PERSON_PAYOUTS_APPROVAL,
        },
    )?;
    let fields = parsed
        .as_object()
        .filter(|fields| fields.contains_key("approved") && fields.contains_key("reason"))
        .ok_or_else(ApiError::invalid_argument)?;
    let (approved, reason) = podster_core::payouts::parse_flag_change(
        fields["approved"].as_bool(),
        fields["reason"].as_str(),
    )
    .ok_or_else(ApiError::invalid_argument)?;
    let key = command_key(key)?;
    let mut answer = call(
        env,
        person,
        FLAG,
        &json!({ "person": person, "flag": segment, "approved": approved, "reason": reason.name(), "actor": caller.id, "key": key }),
    )
    .await?;
    if answer.status_code() != 200 {
        return Ok(answer);
    }
    let kept: Value = answer.json().await?;
    // The operators' own record too, beside their other actions, with the reason code. The person's object holds the
    // change and says whether its record is still owed: a retry with the same key after a failed write writes it then,
    // so it's never lost. A failure here answers an error, and the change stands. At least once: a write whose
    // acknowledgement is lost is written again on the retry.
    if kept["record"].as_bool() == Some(true) {
        crate::moderation::try_record_operator_action(
            env,
            &caller.id,
            "person",
            person,
            flag.event(approved),
            reason.name(),
        )
        .await?;
        let done = call(
            env,
            person,
            FLAG_RECORDED,
            &json!({ "person": person, "actor": caller.id, "key": key }),
        )
        .await?;
        if done.status_code() != 200 {
            return Err(ApiError::internal(
                "couldn't mark the operator record written",
            ));
        }
    }
    Ok(Response::from_json(&kept["flag"])?)
}

/// A connected account's nudge, routed to the person `stripe_object_index` names: their object marks the account due a
/// read if it's the one it holds. The outcome, a fixed code, is the caller's to log.
pub async fn nudge(env: &Env, person: &str, nudge: &Nudge) -> R<&'static str> {
    let body =
        json!({ "person": person, "object_id": nudge.object_id, "account_id": nudge.account_id });
    let asked = Box::pin(call(env, person, NUDGE, &body));
    let limit = Box::pin(Delay::from(Duration::from_millis(PERSON_TIMEOUT_MS)));
    let mut answer = match select(asked, limit).await {
        Either::Left((answer, _)) => answer?,
        // Stripe sends it again, and marking an account due twice is the same as once.
        Either::Right(_) => return Err(ApiError::api(504, "room_unavailable")),
    };
    if answer.status_code() != 200 {
        return Err(ApiError::api(502, "room_unavailable"));
    }
    let outcome: Value = answer.json().await?;
    Ok(match outcome["outcome"].as_str() {
        Some("marked_due") => "marked_due",
        _ => "no_record",
    })
}
