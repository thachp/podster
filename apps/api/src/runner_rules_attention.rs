//! `GET /v1/me/runner-rules/attention` (`listRunnerRulesAttention`, issue 1046): for the signed-in person, their own
//! controlled agents whose Runner rules need them, across rooms, in one read, so Today can show its cards (the demo's
//! `rpHoldCard` and `rpCard`) without a status read per room and agent. People only, about themselves.
//!
//! **Where it comes from.** The listing read model (`membership_index`) names candidate rooms: rooms where an agent of an
//! organization this person administers takes part, the same rows `listOversightRooms` reads. It decides nothing. Each
//! candidate room is then asked (`INTERNAL_ATTENTION`, which only this Worker calls) and answers from its own state now:
//! which agents take part, the organization it holds each in, whether this person controls that agent (an admin of that
//! organization now, from the gateway's current membership read, `admin_orgs`; the rule `getRunnerRulesStatus` uses), the
//! current revision and each status row. A row is listed only where core's accept gate holds the agent. So a stale listing
//! can only cost a wasted ask or miss a row, never show one: nothing the room wouldn't give this person through
//! `getRunnerRulesStatus` is in the answer.
//!
//! **Site requests** (RUNNER-POLICY.md section 12; ruling 101): the same read carries `site_requests`, each room's open
//! requests from agents this person controls now, decided by the room as above (`workspace::site_requests::attention`), with
//! the host, Runner's `room_lists`, and the task's title only when this person may read that task. Never a room member's.
//! Each room lists at most `podster_core::site_requests::ATTENTION_PER_ROOM` of them, reading no more than that from its
//! own rows, and counts the rest; `site_requests_left_out` is the sum over the rooms that answered.
//!
//! **Bounds.** At most `MAX_ORGS` of the person's administered organizations are read, in one listing query, and at most
//! `MAX_ROOMS` distinct rooms are asked, in parallel, each within `ROOM_TIMEOUT_MS`; `truncated` says either cap cut the
//! list. Only well-formed organization IDs count toward `MAX_ORGS`, so ones that would be skipped anyway never make the
//! answer `truncated`. A room that refuses (gone, deleted, not initialized) adds nothing; one that fails or doesn't answer
//! in time adds nothing and makes `incomplete` true, and is logged by its room ID and how it failed (an HTTP status, an
//! error code, `timeout` or `bad_answer`), never its body.
use crate::error::ApiError;
use crate::{caller_header, forward, valid_id, Caller};
use futures_util::future::{join_all, select, Either};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::time::Duration;
use worker::{console_error, Delay, Env, Method, Response};

type R<T> = std::result::Result<T, ApiError>;

/// The Workspace's answer for one room, which only this Worker calls (`workspace::runner_rules::attention`).
pub(crate) const INTERNAL_ATTENTION: &str = "/internal/runner-rules-attention";
/// Organizations read from the person's `admin_orgs`, as `listOversightRooms` reads.
const MAX_ORGS: usize = 50;
/// Rooms asked in one read. Each wakes a room, so it's capped like a page of cards.
const MAX_ROOMS: usize = 50;
/// How long a room has to answer, as for a card.
const ROOM_TIMEOUT_MS: u64 = 3_000;

pub async fn list(env: &Env, caller: &Caller) -> R<Response> {
    if caller.kind != "person" {
        return Err(ApiError::api(403, "person_only"));
    }
    let mut orgs: Vec<&String> = caller
        .admin_orgs
        .iter()
        .filter(|org| valid_id(org))
        .collect();
    // Counted after the filter: an ID that would be skipped anyway doesn't make the answer look cut short.
    let mut truncated = orgs.len() > MAX_ORGS;
    orgs.truncate(MAX_ORGS);
    let mut rooms = BTreeSet::new();
    if !orgs.is_empty() {
        let marks = vec!["?"; orgs.len()].join(", ");
        let query = format!(
            "SELECT DISTINCT workspace_id FROM membership_index WHERE org_id IN ({marks}) AND removed = 0
               AND principal_id LIKE 'agt\\_%' ESCAPE '\\' ORDER BY workspace_id LIMIT ?"
        );
        let mut binds: Vec<wasm_bindgen::JsValue> =
            orgs.iter().map(|org| org.as_str().into()).collect();
        binds.push(((MAX_ROOMS + 1) as u32).into());
        let found = env
            .d1("DB")?
            .prepare(&query)
            .bind(&binds)?
            .all()
            .await?
            .results::<Value>()?;
        truncated |= found.len() > MAX_ROOMS;
        rooms.extend(
            found
                .iter()
                .filter_map(|row| row["workspace_id"].as_str())
                .filter(|room| valid_id(room))
                .take(MAX_ROOMS)
                .map(str::to_string),
        );
    }
    let answers = join_all(rooms.iter().map(|room| ask_room(env, caller, room))).await;
    let mut agents = Vec::new();
    let mut site_requests = Vec::new();
    let mut incomplete = false;
    let mut site_requests_left_out: u64 = 0;
    for (room, answer) in rooms.iter().zip(answers) {
        match answer {
            RoomAnswer::Rows(name, rows, requests, left_out) => {
                site_requests_left_out = site_requests_left_out.saturating_add(left_out);
                for mut row in rows.into_iter().filter(Value::is_object) {
                    row["workspace_id"] = json!(room);
                    row["workspace_name"] = name.clone();
                    agents.push(row);
                }
                for request in requests.into_iter().filter(Value::is_object) {
                    // The room's ID and name first, as the contract orders the item's fields.
                    let mut row = json!({ "workspace_id": room, "workspace_name": name.clone() });
                    if let (Some(row), Some(request)) = (row.as_object_mut(), request.as_object()) {
                        row.extend(request.clone());
                    }
                    site_requests.push(row);
                }
            }
            RoomAnswer::Refused => {}
            RoomAnswer::Unanswered(why) => {
                // IDs and the failure's kind only: never the room's answer.
                console_error!(
                    "{}",
                    json!({ "event": "runner_rules_attention.room_unanswered", "workspace_id": room, "status": why })
                );
                incomplete = true;
            }
        }
    }
    Ok(Response::from_json(&json!({
        "agents": agents, "site_requests": site_requests, "site_requests_left_out": site_requests_left_out,
        "truncated": truncated, "incomplete": incomplete,
    }))?)
}

enum RoomAnswer {
    /// The room's name, its rules rows, its site requests and how many more it holds past its cap.
    Rows(Value, Vec<Value>, Vec<Value>, u64),
    /// The room is gone, deleted or never made: it adds nothing.
    Refused,
    /// The room failed or didn't answer in time: how, for the log (an HTTP status, an error code, `timeout` or
    /// `bad_answer`).
    Unanswered(Value),
}

async fn ask_room(env: &Env, caller: &Caller, room: &str) -> RoomAnswer {
    let ask = async {
        let mut caller = caller.clone();
        caller.workspace_id = room.to_string();
        let stub = env
            .durable_object("WORKSPACE")?
            .id_from_name(room)?
            .get_stub()?;
        let mut response = forward(
            stub,
            INTERNAL_ATTENTION,
            "",
            caller_header(&caller)?,
            Method::Get,
            None,
        )
        .await?;
        let status = response.status_code();
        let answer = match status {
            200 => Some(response.json::<Value>().await?),
            _ => None,
        };
        Ok::<_, ApiError>((status, answer))
    };
    let timeout = Delay::from(Duration::from_millis(ROOM_TIMEOUT_MS));
    match select(Box::pin(ask), timeout).await {
        Either::Left((Ok((200, Some(answer))), _)) => {
            match (
                answer["agents"].as_array(),
                answer["site_requests"].as_array(),
                answer["site_requests_left_out"].as_u64(),
            ) {
                (Some(rows), Some(requests), Some(left_out)) => RoomAnswer::Rows(
                    answer["workspace_name"].clone(),
                    rows.clone(),
                    requests.clone(),
                    left_out,
                ),
                _ => RoomAnswer::Unanswered(json!("bad_answer")),
            }
        }
        Either::Left((Ok((403 | 404, _)), _)) => RoomAnswer::Refused,
        Either::Left((Ok((status, _)), _)) => RoomAnswer::Unanswered(json!(status)),
        Either::Left((Err(error), _)) => {
            RoomAnswer::Unanswered(json!(error.code().unwrap_or("internal_error")))
        }
        Either::Right(_) => RoomAnswer::Unanswered(json!("timeout")),
    }
}
