//! A person's notifications (issue 790, proposed in ARCHITECTURE.md "Personal notifications"). The items are the
//! person's own, in their Principal, addressed by the verified caller only. A list read asks each item's room whether
//! the person may still see it, because a Principal can't know, and hides what a room refuses or doesn't answer.

use crate::error::ApiError;
use crate::{caller_header, forward, Caller};
use futures_util::future::{join_all, select, Either};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use worker::{Delay, Env, Method, Response};

/// The Workspace's recheck, which only this Worker calls.
const INTERNAL_NOTICE_CHECK: &str = "/internal/notice-check";
/// How long a room has to answer, past which its items are hidden and the page says it's incomplete.
const CHECK_TIMEOUT_MS: u64 = 5_000;

/// `GET /v1/notifications` and `POST /v1/notifications/mark`. People only: an agent has no notifications.
pub async fn route(
    env: &Env,
    caller: &Caller,
    method: Method,
    path: &str,
    query: &str,
    body: Option<String>,
    key: Option<String>,
) -> Result<Response, ApiError> {
    if caller.kind != "person" {
        return Err(ApiError::not_allowed());
    }
    let stub = env
        .durable_object("PRINCIPAL")?
        .id_from_name(&caller.id)?
        .get_stub()?;
    let headers = caller_header(caller)?;
    match (path, &method) {
        ("/v1/notifications/mark", Method::Post) => {
            if let Some(key) = key {
                headers.set("idempotency-key", &key)?;
            }
            forward(stub, path, "", headers, method, body).await
        }
        ("/v1/notifications", Method::Get) => {
            let mut response = forward(stub, path, query, headers, method, None).await?;
            if response.status_code() != 200 {
                return Ok(response);
            }
            let page: Value = response.json().await?;
            Ok(Response::from_json(&recheck(env, caller, page).await)?)
        }
        _ => Err(ApiError::not_found()),
    }
}

/// Keeps only the items each room says the person may see now. A room that refuses, fails or doesn't answer in time hides
/// all of its items; one that fails or doesn't answer also marks the page `incomplete`.
async fn recheck(env: &Env, caller: &Caller, page: Value) -> Value {
    let items = page["items"].as_array().cloned().unwrap_or_default();
    let mut by_room: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (index, item) in items.iter().enumerate() {
        if let Some(room) = item["workspace_id"].as_str().filter(|r| crate::valid_id(r)) {
            by_room.entry(room.to_string()).or_default().push(index);
        }
    }
    let checks = by_room.iter().map(|(room, indexes)| {
        let asked: Vec<Value> = indexes
            .iter()
            .map(|&i| json!({ "kind": items[i]["kind"], "task_id": items[i]["task_id"], "release_id": items[i]["release_id"] }))
            .collect();
        ask_room(env, caller, room, asked)
    });
    let answers = join_all(checks).await;
    let mut shown = vec![false; items.len()];
    let mut incomplete = false;
    for ((_, indexes), answer) in by_room.iter().zip(answers) {
        match answer {
            RoomAnswer::Visible(flags) => {
                for (&index, flag) in indexes.iter().zip(flags) {
                    shown[index] = flag;
                }
            }
            RoomAnswer::Refused => {}
            RoomAnswer::Unanswered => incomplete = true,
        }
    }
    let kept: Vec<Value> = items
        .into_iter()
        .zip(shown)
        .filter(|(_, shown)| *shown)
        .map(|(mut item, _)| {
            if let Some(map) = item.as_object_mut() {
                map.remove("seq");
            }
            item
        })
        .collect();
    let mut body = json!({ "items": kept, "incomplete": incomplete });
    if !page["next_before"].is_null() {
        body["next_before"] = page["next_before"].clone();
    }
    body
}

enum RoomAnswer {
    Visible(Vec<bool>),
    /// The room doesn't hold this person, or no longer: nothing of it shows.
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
            INTERNAL_NOTICE_CHECK,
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
            let flags: Vec<bool> = answer["visible"]
                .as_array()
                .map(|flags| flags.iter().map(|f| f.as_bool() == Some(true)).collect())
                .unwrap_or_default();
            if flags.len() == count {
                RoomAnswer::Visible(flags)
            } else {
                RoomAnswer::Unanswered
            }
        }
        Either::Left((Ok((403 | 404, _)), _)) => RoomAnswer::Refused,
        _ => RoomAnswer::Unanswered,
    }
}
