//! The operators' idea-reward routes (issue 919 phase 2, slice R7; docs/spec/IDEAS.md sections 7.5 and 11.10; the owner's
//! Q4): the queue, `GET /v1/operator/idea-rewards` (`listOperatorIdeaRewards`); an operator's confirm of one reward's
//! transfer (`confirmIdeaRewardTransfer`); a reward's refund to the round's funder (`refundIdeaRewardAsOperator`); and a
//! round's refund (`refundIdeaRoundAsOperator`); and a read of a held round's charge from Stripe now
//! (`readIdeaRoundChargeAsOperator`, which moves no money). Each room decides everything from its own record
//! (`workspace::idea_reward_payouts`); this file gates, routes and merges.
//!
//! - **People only, operators only, test mode only,** in that order: an agent is `person_only`; anyone the deployment's
//!   `OPERATORS` doesn't name is answered as a route that doesn't exist, as is an unknown reward or round; a key that isn't
//!   a restricted test key is `rewards_off`. The kill switches (`IDEA_REWARDS`, `PAID_TASKS`) don't stop any of it: a
//!   promised reward is still paid and refunds still work (IDEAS.md section 7.6).
//! - **The queue asks the rooms that hold idea-reward money.** The pilot's ledger names the rooms holding a round that
//!   still counts, or that settled in the last 90 days (slice R4's `rooms`); each answers its own rewards and rounds on the
//!   queue, and this merges them oldest first, 50 a page. A room that can't answer is left out of that page.
//! - **Routed by a read model that authorizes nothing.** Each reward and round the queue lists is written to
//!   `stripe_object_index` (kinds [`REWARD_KIND`] and [`ROUND_RECORD_KIND`], its room, and the round's ID in the task
//!   column), so an operator's command on it finds its room. A wrong or stale row reaches a room that holds no such record
//!   and answers `not_found`; the room refuses an operator who funded the round or is paid the reward (`self_review`).
//!
//! This file writes no log line: the room logs the reward's or round's ID and fixed codes.
use crate::error::ApiError;
use crate::stripe::key_is_test;
use crate::Caller;
use podster_core::idea_rewards::{
    after_cursor, cursor_of, is_record_id, parse_cursor, RewardError, QUEUE_PAGE, REWARD_ID_PREFIX,
    ROUND_ID_PREFIX,
};
use podster_policy::payouts::authorize_person;
use podster_policy::PrincipalKind;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use wasm_bindgen::JsValue;
use worker::*;

type R<T> = std::result::Result<T, ApiError>;

/// The room's side of the queue and the commands, reached only from here.
pub const INTERNAL_IDEA_REWARD_OPERATOR: &str = "/internal/idea-reward-operator";
/// The `stripe_object_index` kind of a reward's own ID (`irw_…`), routing an operator's command to its room. The row's
/// `task_id` holds the reward's round.
pub const REWARD_KIND: &str = "idea_reward";
/// The `stripe_object_index` kind of a round's own ID (`ird_…`), routing an operator's refund to its room. Not
/// `crate::stripe::ROUND_KIND`, which names a round's Stripe objects for its nudges.
pub const ROUND_RECORD_KIND: &str = "idea_round_record";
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

fn refused(error: RewardError) -> ApiError {
    ApiError::api(error.status(), error.code())
}

/// The person-only, operators-only and test-key gates every route here starts with, in that order.
fn gates(env: &Env, caller: &Caller) -> R<()> {
    if let Err(refusal) = authorize_person(kind(caller)) {
        return Err(crate::payouts::refused(refusal));
    }
    let operator = crate::moderation::require_operator(env, caller).is_ok();
    if !podster_policy::idea_rewards::may_operate(kind(caller), operator) {
        return Err(ApiError::not_found());
    }
    if !key_is_test(env) {
        return Err(refused(RewardError::RewardsOff));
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
        INTERNAL_IDEA_REWARD_OPERATOR,
        "",
        Headers::new(),
        Method::Post,
        Some(message.to_string()),
    )
    .await
}

/// `listOperatorIdeaRewards`: the queue across the rooms that hold idea-reward money, oldest first, one page.
pub async fn queue(env: &Env, caller: &Caller, url: &Url) -> R<Response> {
    gates(env, caller)?;
    let cursor = match url.query_pairs().find(|(name, _)| name == "cursor") {
        None => None,
        Some((_, value)) if value.is_empty() => None,
        Some((_, value)) => Some(parse_cursor(&value).ok_or_else(ApiError::invalid_argument)?),
    };
    let ledger = crate::principal::payment_ledger::call(
        env,
        crate::principal::payment_ledger::LEDGER,
        crate::principal::idea_ledger::ROOMS,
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
            item["id"].as_str().unwrap_or_default().to_string(),
        )
    };
    let mut items: Vec<Value> = items
        .into_iter()
        .filter(|item| {
            let (since, id) = key(item);
            after_cursor(since, &id, cursor.as_ref())
        })
        .collect();
    items.sort_by_key(key);
    let next_cursor = (items.len() > QUEUE_PAGE).then(|| {
        let (since, id) = key(&items[QUEUE_PAGE - 1]);
        cursor_of(since, &id)
    });
    items.truncate(QUEUE_PAGE);
    index_listed(env, &items).await?;
    let (mut rewards, mut rounds) = (Vec::new(), Vec::new());
    for item in items {
        if item["kind"].as_str() == Some("round") {
            rounds.push(json!({
                "workspace_id": item["workspace_id"], "round": item["round"], "stripe": item["stripe"], "hold": item["hold"],
                "charge_read_owed": item["charge_read_owed"],
            }));
        } else {
            rewards.push(json!({
                "workspace_id": item["workspace_id"], "reward": item["reward"], "stripe": item["stripe"],
            }));
        }
    }
    Ok(Response::from_json(
        &json!({ "rewards": rewards, "rounds": rounds, "next_cursor": next_cursor }),
    )?)
}

/// Writes each listed reward and round to `stripe_object_index`, so an operator's command on it finds its room. Writing
/// one again changes nothing, and the row authorizes nothing.
async fn index_listed(env: &Env, items: &[Value]) -> R<()> {
    let db = env.d1("DB")?;
    let mut statements = Vec::new();
    let at = Date::now().as_millis() as f64;
    for item in items {
        let (Some(id), Some(room)) = (item["id"].as_str(), item["workspace_id"].as_str()) else {
            continue;
        };
        let (kind, round) = match item["kind"].as_str() {
            Some("round") if is_record_id(id, ROUND_ID_PREFIX) => (ROUND_RECORD_KIND, id),
            Some("reward") if is_record_id(id, REWARD_ID_PREFIX) => (
                REWARD_KIND,
                item["reward"]["round_id"].as_str().unwrap_or_default(),
            ),
            _ => continue,
        };
        if !crate::valid_id(room) || !is_record_id(round, ROUND_ID_PREFIX) {
            continue;
        }
        statements.push(
            db.prepare("INSERT OR IGNORE INTO stripe_object_index (object_id, kind, workspace_id, task_id, created_at) VALUES (?, ?, ?, ?, ?)")
                .bind(&[
                    JsValue::from_str(id),
                    JsValue::from_str(kind),
                    JsValue::from_str(room),
                    JsValue::from_str(round),
                    JsValue::from_f64(at),
                ])?,
        );
    }
    if !statements.is_empty() {
        db.batch(statements).await?;
    }
    Ok(())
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

/// An operator's command on one reward (`confirm`, `refund`) or round (`refund`, `read-charge`).
pub async fn act(
    env: &Env,
    caller: &Caller,
    record: &str,
    on_round: bool,
    segment: &str,
    body: Option<&str>,
    key: Option<String>,
) -> R<Response> {
    let action = match (on_round, segment) {
        (false, "confirm") => "confirm",
        (false, "refund") => "refund_reward",
        (true, "refund") => "refund_round",
        (true, "read-charge") => "read_round_charge",
        _ => return Err(ApiError::not_found()),
    };
    gates(env, caller)?;
    let (prefix, kind) = if on_round {
        (ROUND_ID_PREFIX, ROUND_RECORD_KIND)
    } else {
        (REWARD_ID_PREFIX, REWARD_KIND)
    };
    if !is_record_id(record, prefix) {
        return Err(ApiError::not_found());
    }
    let version = version_of(
        body,
        match action {
            "confirm" => crate::closed_bodies::CONFIRM_IDEA_REWARD_TRANSFER,
            "refund_reward" => crate::closed_bodies::REFUND_IDEA_REWARD_AS_OPERATOR,
            "read_round_charge" => crate::closed_bodies::READ_IDEA_ROUND_CHARGE_AS_OPERATOR,
            _ => crate::closed_bodies::REFUND_IDEA_ROUND_AS_OPERATOR,
        },
    )?;
    let key = key
        .filter(|k| !k.is_empty() && k.len() <= MAX_KEY_BYTES)
        .ok_or_else(ApiError::idempotency_required)?;
    let routed = env
        .d1("DB")?
        .prepare("SELECT workspace_id FROM stripe_object_index WHERE object_id = ? AND kind = ?")
        .bind(&[JsValue::from_str(record), JsValue::from_str(kind)])?
        .first::<Value>(None)
        .await?;
    let Some(room) = routed
        .as_ref()
        .and_then(|r| r["workspace_id"].as_str())
        .filter(|room| crate::valid_id(room))
    else {
        return Err(ApiError::not_found());
    };
    let hash = format!(
        "{:x}",
        Sha256::digest(format!("idea_{action}\u{0}{record}\u{0}{version}").as_bytes())
    );
    let message = json!({
        "action": action, "id": record, "operator": caller.id, "version": version, "key": key, "hash": hash,
    });
    ask_room(env, room, &message).await
}
