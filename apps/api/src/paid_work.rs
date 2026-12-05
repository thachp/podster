//! `GET /v1/me/payments`, a payee's paid work (issue 846, slice P9b; PAID-TASKS-SCREENS.md section 6 and the owner's answer
//! to its question 4). People only, about themselves, addressed by the verified caller.
//!
//! The person's own Principal keeps an ID-only index of the records a room locked them to (`crate::principal::paid_work`).
//! That index decides nothing: every read asks each entry's room, which answers an entry only while its record's payee is
//! this person, and the task's key, title and state only if they may read the task there now. A room that refuses, fails or
//! doesn't answer in time leaves its entries out; one that fails or doesn't answer also makes the answer `incomplete`.
//! Nothing is logged.
use crate::error::ApiError;
use crate::principal::paid_work::{call, LIST};
use crate::stripe::{key_is_test, payments_off};
use crate::{caller_header, forward, Caller};
use futures_util::future::{join_all, select, Either};
use podster_policy::PrincipalKind;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use worker::{Delay, Env, Method, Response};

type R<T> = std::result::Result<T, ApiError>;

/// The Workspace's recheck, which only this Worker calls.
const INTERNAL_PAID_WORK_CHECK: &str = "/internal/paid-work-check";
/// How long a room has to answer, past which its entries are left out and the answer says it's incomplete.
const CHECK_TIMEOUT_MS: u64 = 5_000;

pub async fn list(env: &Env, caller: &Caller) -> R<Response> {
    let kind = if caller.kind == "person" {
        PrincipalKind::Person
    } else {
        PrincipalKind::Agent
    };
    podster_policy::payouts::authorize_person(kind).map_err(crate::payouts::refused)?;
    if !key_is_test(env) {
        return Err(payments_off());
    }
    if !crate::payouts::is_person_id(&caller.id) {
        return Err(ApiError::not_found());
    }
    let mut answer = call(env, &caller.id, LIST, &json!({ "person": caller.id })).await?;
    if answer.status_code() != 200 {
        return Err(ApiError::internal("couldn't read the paid work index"));
    }
    let index: Value = answer.json().await?;
    let entries = index["items"].as_array().cloned().unwrap_or_default();
    let mut by_room: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (i, entry) in entries.iter().enumerate() {
        if let Some(room) = entry["workspace_id"]
            .as_str()
            .filter(|r| crate::valid_id(r))
        {
            by_room.entry(room.to_string()).or_default().push(i);
        }
    }
    let asks = by_room.iter().map(|(room, indexes)| {
        let asked: Vec<Value> = indexes
            .iter()
            .map(|&i| json!({ "payment_id": entries[i]["payment_id"], "task_id": entries[i]["task_id"] }))
            .collect();
        ask_room(env, caller, room, asked)
    });
    let answers = join_all(asks).await;
    let mut found: Vec<Value> = vec![Value::Null; entries.len()];
    let mut incomplete = false;
    for ((room, indexes), answer) in by_room.iter().zip(answers) {
        match answer {
            RoomAnswer::Items(items) => {
                for (&i, item) in indexes.iter().zip(items) {
                    if let Some(mut item) = item.filter(Value::is_object) {
                        item["workspace_id"] = json!(room);
                        found[i] = item;
                    }
                }
            }
            RoomAnswer::Refused => {}
            RoomAnswer::Unanswered => incomplete = true,
        }
    }
    let items: Vec<Value> = found.into_iter().filter(|item| !item.is_null()).collect();
    Ok(Response::from_json(
        &json!({ "payments": items, "incomplete": incomplete }),
    )?)
}

enum RoomAnswer {
    Items(Vec<Option<Value>>),
    /// The room is gone, or answers nothing of it: none of its entries show.
    Refused,
    Unanswered,
}

async fn ask_room(env: &Env, caller: &Caller, room: &str, items: Vec<Value>) -> RoomAnswer {
    let count = items.len();
    let ask = async {
        let mut caller = caller.clone();
        caller.workspace_id = room.to_string();
        let stub = env
            .durable_object("WORKSPACE")?
            .id_from_name(room)?
            .get_stub()?;
        let body = json!({ "items": items }).to_string();
        let mut response = forward(
            stub,
            INTERNAL_PAID_WORK_CHECK,
            "",
            caller_header(&caller)?,
            Method::Post,
            Some(body),
        )
        .await?;
        let status = response.status_code();
        let answer = match status {
            200 => Some(response.json::<Value>().await?),
            _ => None,
        };
        Ok::<_, ApiError>((status, answer))
    };
    let timeout = Delay::from(std::time::Duration::from_millis(CHECK_TIMEOUT_MS));
    match select(Box::pin(ask), timeout).await {
        Either::Left((Ok((200, Some(answer))), _)) => {
            let items: Vec<Option<Value>> = answer["items"]
                .as_array()
                .map(|items| items.iter().map(|v| Some(v.clone())).collect())
                .unwrap_or_default();
            if items.len() == count {
                RoomAnswer::Items(items)
            } else {
                RoomAnswer::Unanswered
            }
        }
        Either::Left((Ok((403 | 404, _)), _)) => RoomAnswer::Refused,
        _ => RoomAnswer::Unanswered,
    }
}
