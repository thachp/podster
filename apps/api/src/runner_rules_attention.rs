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
//! **Bounds.** At most `MAX_ORGS` of the person's administered organizations are read, in one listing query, and at most
//! `MAX_ROOMS` distinct rooms are asked, in parallel, each within `ROOM_TIMEOUT_MS`; `truncated` says either cap cut the
//! list. A room that refuses (gone, deleted, not initialized) adds nothing; one that fails or doesn't answer in time adds
//! nothing and makes `incomplete` true. Nothing is logged.
use crate::error::ApiError;
use crate::{caller_header, forward, valid_id, Caller};
use futures_util::future::{join_all, select, Either};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::time::Duration;
use worker::{Delay, Env, Method, Response};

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
    let orgs: Vec<&String> = caller
        .admin_orgs
        .iter()
        .filter(|org| valid_id(org))
        .take(MAX_ORGS)
        .collect();
    let mut truncated = caller.admin_orgs.len() > MAX_ORGS;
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
    let mut incomplete = false;
    for (room, answer) in rooms.iter().zip(answers) {
        match answer {
            RoomAnswer::Rows(name, rows) => {
                for mut row in rows.into_iter().filter(Value::is_object) {
                    row["workspace_id"] = json!(room);
                    row["workspace_name"] = name.clone();
                    agents.push(row);
                }
            }
            RoomAnswer::Refused => {}
            RoomAnswer::Unanswered => incomplete = true,
        }
    }
    Ok(Response::from_json(&json!({
        "agents": agents, "truncated": truncated, "incomplete": incomplete,
    }))?)
}

enum RoomAnswer {
    Rows(Value, Vec<Value>),
    /// The room is gone, deleted or never made: it adds nothing.
    Refused,
    Unanswered,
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
        Either::Left((Ok((200, Some(answer))), _)) => match answer["agents"].as_array() {
            Some(rows) => RoomAnswer::Rows(answer["workspace_name"].clone(), rows.clone()),
            None => RoomAnswer::Unanswered,
        },
        Either::Left((Ok((403 | 404, _)), _)) => RoomAnswer::Refused,
        _ => RoomAnswer::Unanswered,
    }
}
