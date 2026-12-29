//! A person's notifications (issue 790, proposed in ARCHITECTURE.md "Personal notifications"). The items are the
//! person's own, in their Principal, addressed by the verified caller only. A list read asks each item's room whether
//! the person may still see it, because a Principal can't know, and hides what a room refuses or doesn't answer.

use crate::error::ApiError;
use crate::{caller_header, forward, Caller};
use futures_util::future::{join_all, select, Either};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use worker::{Delay, Env, Method, Response, Url};

/// The Workspace's recheck, which only this Worker calls.
const INTERNAL_NOTICE_CHECK: &str = "/internal/notice-check";
/// How long a room has to answer, past which its items are hidden and the page says it's incomplete.
const CHECK_TIMEOUT_MS: u64 = 5_000;
/// The store's own default page size, when the caller names none.
const PAGE_DEFAULT: usize = 20;
/// Reads of the store one list answer makes at most, each with one call per room on its page: at most 5 pages of up to
/// 50 items, so a person with many hidden items still gets an answer in bounded time.
const MAX_PAGES: usize = 5;
/// The store's largest page, which every read asks for.
const READ_SIZE: &str = "50";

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
            // The page size the caller asked for, 1 to 50; the store checks everything else on its first read.
            let limit = match query_value(query, "limit") {
                None => PAGE_DEFAULT,
                Some(asked) => asked
                    .parse::<usize>()
                    .ok()
                    .filter(|n| (1..=50).contains(n))
                    .ok_or_else(ApiError::invalid_argument)?,
            };
            let mut before = query_value(query, "before");
            let mut kept: Vec<Value> = Vec::new();
            let mut incomplete = false;
            let mut next_before: Option<Value> = None;
            // Pages of the store are read until the answer is full of items the person may see, or the store runs out,
            // so a short page with a cursor never says that hidden items lie between. Past `MAX_PAGES` reads, the cursor
            // stands where the reading stopped.
            for _ in 0..MAX_PAGES {
                let asked = with_before(query, before.as_deref());
                let stub = env
                    .durable_object("PRINCIPAL")?
                    .id_from_name(&caller.id)?
                    .get_stub()?;
                let mut response = forward(
                    stub,
                    path,
                    &asked,
                    caller_header(caller)?,
                    Method::Get,
                    None,
                )
                .await?;
                if response.status_code() != 200 {
                    return Ok(response);
                }
                let page: Value = response.json().await?;
                let (shown, unanswered) = recheck(env, caller, &page).await;
                incomplete |= unanswered;
                kept.extend(shown);
                next_before = page.get("next_before").filter(|v| !v.is_null()).cloned();
                if kept.len() > limit {
                    // Older items of this read that didn't fit come again from the last one shown.
                    kept.truncate(limit);
                    next_before = kept.last().map(|item| item["seq"].clone());
                    break;
                }
                if kept.len() == limit {
                    // Exactly full: the cursor is the store's own, past this read's hidden items, and there is none when
                    // the store ran out, so a full last page never points at an empty one.
                    break;
                }
                match &next_before {
                    Some(cursor) => before = Some(cursor.to_string()),
                    None => break,
                }
            }
            for item in &mut kept {
                if let Some(map) = item.as_object_mut() {
                    map.remove("seq");
                    // The event is the room's to recheck against, never part of the answer.
                    map.remove("event_id");
                }
            }
            let mut body = json!({ "items": kept, "incomplete": incomplete });
            if let Some(cursor) = next_before {
                body["next_before"] = cursor;
            }
            Ok(Response::from_json(&body)?)
        }
        _ => Err(ApiError::not_found()),
    }
}

/// Keeps only the items each room says the person may see now, with their `seq`. A room that refuses, fails or doesn't
/// answer in time hides all of its items; one that fails or doesn't answer also makes the answer `true`, incomplete.
async fn recheck(env: &Env, caller: &Caller, page: &Value) -> (Vec<Value>, bool) {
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
            .map(|&i| json!({ "kind": items[i]["kind"], "task_id": items[i]["task_id"], "release_id": items[i]["release_id"], "idea_id": items[i]["idea_id"], "event_id": items[i]["event_id"] }))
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
    let kept = items
        .into_iter()
        .zip(shown)
        .filter(|(_, shown)| *shown)
        .map(|(item, _)| item)
        .collect();
    (kept, incomplete)
}

/// The caller's query as pairs. The Principal has already checked them by the time any matters.
fn pairs(query: &str) -> Vec<(String, String)> {
    Url::parse(&format!("https://q/{query}"))
        .map(|url| {
            url.query_pairs()
                .map(|(k, v)| (k.into_owned(), v.into_owned()))
                .collect()
        })
        .unwrap_or_default()
}

fn query_value(query: &str, name: &str) -> Option<String> {
    pairs(query)
        .into_iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value)
}

/// The caller's query with `before` replaced, so every read of the store asks for the same view and page size.
fn with_before(query: &str, before: Option<&str>) -> String {
    let Ok(mut url) = Url::parse("https://q/") else {
        return String::new();
    };
    {
        let mut out = url.query_pairs_mut();
        // Each read takes the store's largest page, and the answer is cut to the caller's size after the rooms answer.
        for (key, value) in pairs(query)
            .iter()
            .filter(|(key, _)| key != "before" && key != "limit")
        {
            out.append_pair(key, value);
        }
        out.append_pair("limit", READ_SIZE);
        if let Some(before) = before {
            out.append_pair("before", before);
        }
    }
    url.query().map_or(String::new(), |q| format!("?{q}"))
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
