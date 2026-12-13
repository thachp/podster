//! `GET /v1/me/payments`, a payee's paid work (issue 846, slice P9b; PAID-TASKS-SCREENS.md section 6 and the owner's answer
//! to its question 4). People only, about themselves, addressed by the verified caller.
//!
//! The person's own Principal keeps an ID-only index of the records a room locked them to (`crate::principal::paid_work`).
//! That index decides nothing: every read asks each entry's room, which answers an entry only while its record's payee is
//! this person, and the task's key, title and state only if they may read the task there now. A room that refuses, fails or
//! doesn't answer in time leaves its entries out; one that fails or doesn't answer also makes the answer `incomplete`.
//! Pages of 50 index rows, newest first: `next_before`, from the index's own page, reads the next as `before`.
//!
//! **Records locked before the index was kept** (slice P8c): until the person's index says it was filled, a read first
//! asks the pilot's ledger which records named them as payee (routing only, IDs and times) and each of those records' rooms
//! for the task it pays for, answered only while the record's payee is this person, and hands the rows to the person's
//! object. A room that fails or doesn't answer in time leaves the index unfilled, to be tried again on the next read, and
//! makes this answer `incomplete`; nothing it didn't answer is added. Nothing is logged.
use crate::error::ApiError;
use crate::principal::paid_work::{call, parse_cursor, BACKFILL, LIST};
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
/// The Workspace's answer of the tasks its records pay for, for filling the index once (slice P8c).
const INTERNAL_PAID_WORK_TASKS: &str = "/internal/paid-work-tasks";
/// How long a room has to answer, past which its entries are left out and the answer says it's incomplete.
const CHECK_TIMEOUT_MS: u64 = 5_000;

pub async fn list(env: &Env, caller: &Caller, before: Option<&str>) -> R<Response> {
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
    // A page's `next_before`, exactly as it was handed out; anything else is refused before any object is asked.
    if before.is_some_and(|cursor| parse_cursor(cursor).is_none()) {
        return Err(ApiError::invalid_argument());
    }
    let mut index = read_index(env, caller, before).await?;
    // Records locked before the index was kept (slice P8c): filled once, from the ledger and each record's room.
    let mut incomplete = false;
    if index["backfilled"].as_bool() != Some(true) {
        incomplete = !matches!(backfill(env, caller).await, Ok(true));
        index = read_index(env, caller, before).await?;
    }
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
        ask_room(env, caller, room, INTERNAL_PAID_WORK_CHECK, asked)
    });
    let answers = join_all(asks).await;
    let mut found: Vec<Value> = vec![Value::Null; entries.len()];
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
    // From the index's page, not from what the rooms answered, so a page whose entries were all left out still leads on.
    let next_before = index["next_before"]
        .as_str()
        .map_or(Value::Null, Value::from);
    Ok(Response::from_json(
        &json!({ "payments": items, "incomplete": incomplete, "next_before": next_before }),
    )?)
}

async fn read_index(env: &Env, caller: &Caller, before: Option<&str>) -> R<Value> {
    let mut answer = call(
        env,
        &caller.id,
        LIST,
        &json!({ "person": caller.id, "before": before }),
    )
    .await?;
    if answer.status_code() != 200 {
        return Err(ApiError::internal("couldn't read the paid work index"));
    }
    Ok(answer.json().await?)
}

/// Fills the person's index once with the records the pilot's ledger names them payee of, each with the task its room says
/// it pays for. Answers whether the pass was whole: every room answered (a room that's gone, or holds no such record for
/// this person, answers nothing to add), and the person's object took the rows.
async fn backfill(env: &Env, caller: &Caller) -> R<bool> {
    let found = crate::principal::payment_ledger::call(
        env,
        crate::principal::payment_ledger::LEDGER,
        crate::principal::payment_ledger::PAYEE,
        &json!({ "payee": caller.id }),
    )
    .await?;
    let records = found["items"].as_array().cloned().unwrap_or_default();
    let mut by_room: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (i, record) in records.iter().enumerate() {
        let room = record["workspace_id"]
            .as_str()
            .filter(|r| crate::valid_id(r));
        let payment = record["payment_id"].as_str().filter(|p| crate::valid_id(p));
        if let (Some(room), Some(_)) = (room, payment) {
            by_room.entry(room.to_string()).or_default().push(i);
        }
    }
    let asks = by_room.iter().map(|(room, indexes)| {
        let asked: Vec<Value> = indexes
            .iter()
            .map(|&i| records[i]["payment_id"].clone())
            .collect();
        ask_room(env, caller, room, INTERNAL_PAID_WORK_TASKS, asked)
    });
    let answers = join_all(asks).await;
    let mut rows = Vec::new();
    let mut complete = true;
    for ((room, indexes), answer) in by_room.iter().zip(answers) {
        match answer {
            RoomAnswer::Items(tasks) => {
                for (&i, task) in indexes.iter().zip(tasks) {
                    let Some(task) = task
                        .as_ref()
                        .and_then(Value::as_str)
                        .filter(|t| crate::valid_id(t))
                    else {
                        continue;
                    };
                    rows.push(json!({
                        "payment_id": records[i]["payment_id"], "workspace_id": room, "task_id": task,
                        "added_at": records[i]["reserved_at"],
                    }));
                }
            }
            RoomAnswer::Refused => {}
            RoomAnswer::Unanswered => complete = false,
        }
    }
    let answer = call(
        env,
        &caller.id,
        BACKFILL,
        &json!({ "person": caller.id, "items": rows, "complete": complete }),
    )
    .await?;
    Ok(complete && answer.status_code() == 200)
}

enum RoomAnswer {
    Items(Vec<Option<Value>>),
    /// The room is gone, or answers nothing of it: none of its entries show.
    Refused,
    Unanswered,
}

async fn ask_room(
    env: &Env,
    caller: &Caller,
    room: &str,
    path: &str,
    items: Vec<Value>,
) -> RoomAnswer {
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
            path,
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
