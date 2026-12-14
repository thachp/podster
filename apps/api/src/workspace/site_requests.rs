//! Site requests to the machine's owner (issue 1046, docs/spec/RUNNER-POLICY.md section 12; the architect's ruling 101): the
//! server side. `podster_core::site_requests` decides what a request or a decline does and `podster_policy::site_requests`
//! who may make it. The room step `runner_site_request` (`src/migrations/room/0127_runner_site_request.sql`) makes the
//! table; this module reads and writes its rows and nothing else.
//!
//! - **Filing** (`createRunnerSiteRequest`): only an agent taking part, for a task it holds now, through its own Runner
//!   pairing holding `request_runner_site` (checked in Rust from the agent's Principal's pairing state now, as the
//!   confirmation's gate (1) is; [`super::runner_rules::Paired`]), never the model or another credential. The host is
//!   taken only in Runner's exact grammar and `room_lists` stored as Runner reported it. The durable limits are counted
//!   from the rows (decision 8). Refused in an archived room.
//! - **Declining** (`declineRunnerSiteRequest`, the web's Leave it out): only a person who controls the agent (an admin of
//!   the organization the room holds it in, from the gateway's current membership read), in the room or not. Anyone else
//!   in the room gets `not_allowed` whether or not the request exists. It only narrows, so archived rooms take it. There
//!   is no Allow on the server (decision 1).
//! - **Closing** (`closeRunnerSiteRequest`, RUNNER-POLICY.md 12.2 step 5): once the machine's owner answered at the
//!   terminal, the agent that filed a request closes it with that answer (`added`, `added_once`, `left_out` or
//!   `withdrawn`), through its own Runner pairing holding `close_runner_site_request`, checked as filing is (the pairing
//!   now, then the room's disconnect fence in the transaction). Only its own request: another agent's and a missing one
//!   both answer `not_allowed`. A request already closed or ended answers as it stands, so a repeat is harmless. It
//!   records no room event, and archived rooms take it, since a close only says what the machine did.
//! - **Reading**: only through `listRunnerRulesAttention`, to the agent's controllers ([`attention`]). No room read, event,
//!   History entry, audit row or notification shows a request or a host to the room (decision 14).
//! - **Bounds**: an open request ends after 7 days or once its task leaves the agent; a closed one is deleted 30 days after
//!   closing ([`sweep`], at each write and from the room's alarm, [`next_due`]). Reads leave out a request that has ended
//!   even before the sweep closes it. Departure deletes the agent's rows ([`on_departure`]); the room's erasure empties the
//!   table ([`ERASED`]).
//!
//! **Logs carry IDs only**: the room, the agent, the request, its state and a code. Never the host, the task's title or
//! `room_lists`. The host is answered only to the agent's controllers.
use super::runner_rules::Paired;
use super::*;
use podster_core::site_requests::{
    check_close, check_request, decide_close, decide_decline, delete_due, expired, refuses_now,
    CloseOutcome, Counts, CreateOutcome, DeclineOutcome, RequestDraft, SiteRequestError, State,
    ATTENTION_PER_ROOM, DAY_MS,
};
use podster_policy::site_requests::{
    authorize_close, authorize_decline, authorize_request, closes_request, holds_task,
    sees_requests,
};
use std::collections::BTreeMap;

/// Erased with a deleted room's content (`room_delete::erase_if_due`): agent, task and run IDs, hosts and states, naming no
/// other table.
pub(super) const ERASED: &[&str] = &["runner_site_request"];

/// A refusal from core as the API answers it. An `invalid_argument` names its field, never what was sent.
fn refusal(error: &SiteRequestError) -> ApiError {
    match error {
        SiteRequestError::InvalidArgument(field) => {
            ApiError::api(400, "invalid_argument").with_details(json!({ "field": field }))
        }
        SiteRequestError::RateLimited => ApiError::api(429, "rate_limited"),
        SiteRequestError::Declined => ApiError::api(409, "site_request_declined"),
    }
}

/// A row this module couldn't have written: a fixed sentence, never the row.
fn unreadable() -> ApiError {
    ApiError::internal("a runner site request row is unreadable")
}

/// One fixed log line: IDs, a state and a code. Never the host.
fn log(sql: &SqlStorage, at: &str, agent: &str, request: &str, state: &str) {
    let room = super::objects::room_id(sql).unwrap_or_default();
    console_log!(
        "{}",
        json!({ "at": at, "room": room, "agent": agent, "request": request, "state": state })
    );
}

/// Who may file: an agent taking part, through its own Runner pairing holding `request_runner_site`. Run before a stored
/// answer is replayed, too, so a stored answer never reaches another credential.
pub(super) fn authorize(caller: &Caller, paired: &Paired) -> R<()> {
    ApiError::from_verdict(authorize_request(caller, &paired.facts()))
}

/// The request's check inside its own transaction, before a stored answer is replayed: [`authorize`] again, and the
/// pairing's generation against the disconnect fence this room holds now, as `confirmRunnerRules` checks it.
pub(super) fn recheck(sql: &SqlStorage, caller: &Caller, paired: &Paired) -> R<()> {
    authorize(caller, paired)?;
    let generation = paired.generation.ok_or_else(ApiError::not_allowed)?;
    require_past_fence(sql, &caller.id, generation)
}

/// A request's four string fields as sent, else `invalid_argument` naming the field, never the value. A field it doesn't
/// name is refused only by [`refuse_unnamed`], once the task check has passed.
fn draft_of(body: &Value) -> Result<RequestDraft, SiteRequestError> {
    let object = body
        .as_object()
        .ok_or(SiteRequestError::InvalidArgument("request"))?;
    let field = |name: &'static str| {
        object
            .get(name)
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or(SiteRequestError::InvalidArgument(name))
    };
    Ok(RequestDraft {
        task_id: field("task_id")?,
        run_id: field("run_id")?,
        host: field("host")?,
        room_lists: field("room_lists")?,
    })
}

/// A field the contract doesn't name, refused as core's own check refuses it (`invalid_argument` naming `request`). Asked
/// only after the caller may file for this task, so someone who may not gets the same refusal with or without it.
fn refuse_unnamed(body: &Value) -> R<()> {
    crate::closed_bodies::only_keys(body, crate::closed_bodies::CREATE_RUNNER_SITE_REQUEST)
        .map_err(|_| refusal(&SiteRequestError::InvalidArgument("request")))
}

fn state_of(row: &Value) -> R<State> {
    row["state"]
        .as_str()
        .and_then(State::from_name)
        .ok_or_else(unreadable)
}

/// Every open request as core reads it: its ID, its expiry, and whether its task is still its agent's accepted work now.
fn open_rows(sql: &SqlStorage) -> R<Vec<(String, i64, bool)>> {
    rows(
        sql,
        "SELECT r.id, r.agent_id, r.expires_at, t.assignee_id, t.status FROM runner_site_request r
           LEFT JOIN task t ON t.id = r.task_id WHERE r.state = 'open'",
        vec![],
    )?
    .iter()
    .map(|row| {
        let id = text(&row["id"]).ok_or_else(unreadable)?;
        let agent = text(&row["agent_id"]).ok_or_else(unreadable)?;
        let expires_at = row["expires_at"].as_i64().ok_or_else(unreadable)?;
        let held = holds_task(
            &agent,
            row["assignee_id"].as_str(),
            row["status"].as_str() == Some(TaskStatus::Accepted.name()),
        );
        Ok((id, expires_at, held))
    })
    .collect()
}

/// Closes every open request that has ended (7 days, or its task left the agent) as `expired`, and deletes every closed
/// one 30 days after it closed (decision 9), as core decides. Run in each request's and decline's transaction, and from
/// the room's alarm. Answers how many rows it closed and deleted, for the alarm's count-only log line.
pub(super) fn sweep(sql: &SqlStorage, now: i64) -> R<(usize, usize)> {
    let mut closed = 0;
    for (id, expires_at, held) in open_rows(sql)? {
        if expired(expires_at, held, now) {
            exec(
                sql,
                "UPDATE runner_site_request SET state = 'expired', closed_at = ? WHERE id = ? AND state = 'open'",
                vec![now.into(), id.as_str().into()],
            )?;
            closed += 1;
        }
    }
    let mut deleted = 0;
    for row in rows(
        sql,
        "SELECT id, closed_at FROM runner_site_request WHERE state <> 'open'",
        vec![],
    )? {
        let closed_at = row["closed_at"].as_i64().ok_or_else(unreadable)?;
        if delete_due(closed_at, now) {
            exec(
                sql,
                "DELETE FROM runner_site_request WHERE id = ?",
                vec![row["id"].as_str().unwrap_or_default().into()],
            )?;
            deleted += 1;
        }
    }
    Ok((closed, deleted))
}

/// When the room's alarm should next sweep: the soonest open request's expiry or closed request's deletion, after any
/// backoff `failures` sweeps that failed in a row leave (core's `sweep_due`; the security review's L2 of PR 1177). A task
/// leaving its agent has no time of its own; reads leave such a request out at once, and the next sweep closes it.
pub(super) fn next_due(sql: &SqlStorage, now: i64, failures: u32) -> R<Option<i64>> {
    let found = rows(
        sql,
        "SELECT min(CASE WHEN state = 'open' THEN expires_at ELSE closed_at + ? END) AS due FROM runner_site_request",
        vec![podster_core::site_requests::KEPT_CLOSED_MS.into()],
    )?;
    Ok(podster_core::site_requests::sweep_due(
        found.first().and_then(|row| row["due"].as_i64()),
        now,
        failures,
    ))
}

/// What the agent's own rows say about a new request for `host`, after [`sweep`].
fn counts(sql: &SqlStorage, agent: &str, host: &str, now: i64) -> R<Counts> {
    let open_same_host = rows(
        sql,
        "SELECT id FROM runner_site_request WHERE agent_id = ? AND host = ? AND state = 'open' ORDER BY created_at LIMIT 1",
        vec![agent.into(), host.into()],
    )?
    .first()
    .and_then(|row| text(&row["id"]));
    let count = |query: &str, binds: Vec<V>| -> R<u32> {
        Ok(rows(sql, query, binds)?
            .first()
            .and_then(|row| row["n"].as_i64())
            .and_then(|n| u32::try_from(n).ok())
            .unwrap_or(u32::MAX))
    };
    let open = count(
        "SELECT count(*) AS n FROM runner_site_request WHERE agent_id = ? AND state = 'open'",
        vec![agent.into()],
    )?;
    let made_last_day = count(
        "SELECT count(*) AS n FROM runner_site_request WHERE agent_id = ? AND created_at > ?",
        vec![agent.into(), now.saturating_sub(DAY_MS).into()],
    )?;
    let mut refused_recently = false;
    for row in rows(
        sql,
        "SELECT state, closed_at FROM runner_site_request WHERE agent_id = ? AND host = ? AND state <> 'open'",
        vec![agent.into(), host.into()],
    )? {
        refused_recently |= refuses_now(state_of(&row)?, row["closed_at"].as_i64(), now);
    }
    Ok(Counts {
        open_same_host,
        open,
        made_last_day,
        refused_recently,
    })
}

/// `createRunnerSiteRequest`, once [`recheck`] passed and no stored answer was replayed: checks the body's fields, then
/// that the agent holds the task now, and only then refuses a field the contract doesn't name; closes what has ended, and
/// decides against the agent's own rows (core's `decide_create`). A repeat for a host the agent already has open answers that request, with no new row. Answers `{ request_id, state,
/// expires_at }`, never the host back.
pub(super) fn handle_create(
    sql: &SqlStorage,
    caller: &Caller,
    paired: &Paired,
    body: &Value,
    now: i64,
) -> R<Value> {
    authorize(caller, paired)?;
    let request = draft_of(body)
        .and_then(|draft| check_request(&draft))
        .map_err(|e| refusal(&e))?;
    let task = load_task(sql, &request.task_id)?.ok_or_else(ApiError::task_not_found)?;
    ApiError::from_verdict(authorize_task(caller, &task, TaskAction::Read))?;
    if !holds_task(
        &caller.id,
        task.assignee.as_deref(),
        task.status == TaskStatus::Accepted,
    ) {
        return Err(ApiError::not_allowed());
    }
    refuse_unnamed(body)?;
    sweep(sql, now)?;
    let counted = counts(sql, &caller.id, &request.host, now)?;
    let (id, expires_at) = match podster_core::site_requests::decide_create(&counted, now)
        .map_err(|e| refusal(&e))?
    {
        CreateOutcome::Existing(id) => {
            let expires_at = rows(
                sql,
                "SELECT expires_at FROM runner_site_request WHERE id = ?",
                vec![id.as_str().into()],
            )?
            .first()
            .and_then(|row| row["expires_at"].as_i64())
            .ok_or_else(unreadable)?;
            (id, expires_at)
        }
        CreateOutcome::New { expires_at } => {
            let id = format!("srq_{}", uuid::Uuid::new_v4().simple());
            exec(
                    sql,
                    "INSERT INTO runner_site_request (id, agent_id, task_id, run_id, host, room_lists, state, created_at, expires_at)
                       VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)",
                    vec![
                        id.as_str().into(),
                        caller.id.as_str().into(),
                        request.task_id.as_str().into(),
                        request.run_id.as_str().into(),
                        request.host.as_str().into(),
                        request.room_lists.name().into(),
                        now.into(),
                        expires_at.into(),
                    ],
                )?;
            (id, expires_at)
        }
    };
    log(
        sql,
        "runner_site_request.filed",
        &caller.id,
        &id,
        State::Open.name(),
    );
    Ok(json!({ "request_id": id, "state": State::Open.name(), "expires_at": expires_at }))
}

/// The agent a request is from, its state, and the organization the room holds that agent in now: `None` for a request
/// that doesn't exist. Its agent always takes part, since a departure deletes its rows.
fn request_of(sql: &SqlStorage, id: &str) -> R<Option<(String, State, Option<String>)>> {
    let Some(row) = rows(
        sql,
        "SELECT agent_id, state FROM runner_site_request WHERE id = ?",
        vec![id.into()],
    )?
    .into_iter()
    .next() else {
        return Ok(None);
    };
    let agent = text(&row["agent_id"]).ok_or_else(unreadable)?;
    let org = super::runner_rules::agent_org(sql, &agent)?;
    Ok(Some((agent, state_of(&row)?, org)))
}

/// Whether this person controls the agent a request is from, now. False for a request that doesn't exist, so the answer
/// is the same either way.
fn controls_request(sql: &SqlStorage, identity_admin_orgs: &[String], id: &str) -> R<bool> {
    Ok(request_of(sql, id)?
        .and_then(|(_, _, org)| org)
        .is_some_and(|org| identity_admin_orgs.contains(&org)))
}

/// The caller of a decline: as any command resolves them, or, for a person who holds no place here but administers the
/// organization of an agent taking part, an outsider (`Role::None`) whom [`authorize_decline`] lets decline that agent's
/// requests. Anyone else outside gets the room's own refusal. A deleted room holds nobody.
pub(super) fn resolve_controller(sql: &SqlStorage, identity: &Identity) -> R<Participant> {
    let refused = match resolve_caller(sql, identity) {
        Ok(who) => return Ok(who),
        Err(refused) => refused,
    };
    if identity.kind != "person" {
        return Err(refused);
    }
    let deleted = rows(sql, "SELECT status FROM workspace", vec![])?
        .first()
        .is_none_or(|room| room["status"].as_str() == Some(room_delete::DELETED));
    let controls_one = rows(
        sql,
        "SELECT DISTINCT org_id FROM member WHERE kind = 'agent' AND revoked_at IS NULL",
        vec![],
    )?
    .iter()
    .filter_map(|row| text(&row["org_id"]))
    .any(|org| identity.admin_orgs.contains(&org));
    if deleted || !controls_one {
        return Err(refused);
    }
    Ok(Participant {
        caller: Caller {
            id: identity.id.clone(),
            kind: PrincipalKind::Person,
            role: Role::None,
            scopes: Scopes::PUBLIC_PARTICIPANT,
        },
        org: identity.org.clone(),
    })
}

/// Who may decline this request: a person who controls its agent now. Run before a stored answer is replayed, too.
pub(super) fn authorize_declining(
    sql: &SqlStorage,
    caller: &Caller,
    admin_orgs: &[String],
    id: &str,
) -> R<()> {
    if caller.kind != PrincipalKind::Person {
        return Err(ApiError::api(403, "person_only"));
    }
    let administers = controls_request(sql, admin_orgs, id)?;
    ApiError::from_verdict(authorize_decline(caller, administers))
}

/// `declineRunnerSiteRequest`, the web's Leave it out (decision 1): closes an open request as `declined`; a request that
/// has ended, or is already closed, answers as it stands. Only narrows: it records no room event, notifies nobody in the
/// room, and archived rooms take it. Answers `{ request_id, state }`.
pub(super) fn handle_decline(
    sql: &SqlStorage,
    caller: &Caller,
    admin_orgs: &[String],
    id: &str,
    now: i64,
) -> R<Value> {
    authorize_declining(sql, caller, admin_orgs, id)?;
    sweep(sql, now)?;
    // The sweep may have deleted a long-closed request: the same refusal as for one that never existed.
    let Some((agent, state, _)) = request_of(sql, id)? else {
        return Err(ApiError::from_verdict(authorize_decline(caller, false))
            .err()
            .unwrap_or_else(ApiError::not_allowed));
    };
    let state = match decide_decline(state) {
        DeclineOutcome::Declined => {
            exec(
                sql,
                "UPDATE runner_site_request SET state = 'declined', closed_at = ? WHERE id = ? AND state = 'open'",
                vec![now.into(), id.into()],
            )?;
            State::Declined
        }
        DeclineOutcome::Unchanged(state) => state,
    };
    log(
        sql,
        "runner_site_request.declined",
        &agent,
        id,
        state.name(),
    );
    Ok(json!({ "request_id": id, "state": state.name() }))
}

/// Who may close at all: an agent taking part, through its own Runner pairing holding `close_runner_site_request`, and
/// only its own request, the one `id` names here (another agent's and a missing one answer alike, `not_allowed`). Run
/// before a stored answer is replayed, too, so a stored answer never reaches another credential.
pub(super) fn authorize_closing(
    sql: &SqlStorage,
    caller: &Caller,
    paired: &Paired,
    id: &str,
) -> R<()> {
    ApiError::from_verdict(authorize_close(caller, &paired.facts()))?;
    let filed_by = rows(
        sql,
        "SELECT agent_id FROM runner_site_request WHERE id = ?",
        vec![id.into()],
    )?
    .first()
    .and_then(|row| text(&row["agent_id"]));
    ApiError::from_verdict(closes_request(&caller.id, filed_by.as_deref()))
}

/// The close's check inside its own transaction, before a stored answer is replayed: [`authorize_closing`] again, and the
/// pairing's generation against the disconnect fence this room holds now, as [`recheck`] for filing.
pub(super) fn recheck_closing(
    sql: &SqlStorage,
    caller: &Caller,
    paired: &Paired,
    id: &str,
) -> R<()> {
    authorize_closing(sql, caller, paired, id)?;
    let generation = paired.generation.ok_or_else(ApiError::not_allowed)?;
    require_past_fence(sql, &caller.id, generation)
}

/// `closeRunnerSiteRequest`, once [`recheck_closing`] passed and no stored answer was replayed: checks `outcome`, then
/// refuses a field the contract doesn't name, both only after the caller may close this request; closes what has ended,
/// and closes this request with the machine owner's answer if it's still open (core's `decide_close`). A request already
/// closed (by Runner, the controller's decline or expiry) answers its state unchanged. Answers `{ request_id, state }`;
/// records no room event and notifies nobody in the room.
pub(super) fn handle_close(
    sql: &SqlStorage,
    caller: &Caller,
    paired: &Paired,
    id: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    authorize_closing(sql, caller, paired, id)?;
    let outcome = body
        .get("outcome")
        .and_then(Value::as_str)
        .ok_or(SiteRequestError::InvalidArgument("outcome"))
        .and_then(check_close)
        .map_err(|e| refusal(&e))?;
    crate::closed_bodies::only_keys(body, crate::closed_bodies::CLOSE_RUNNER_SITE_REQUEST)
        .map_err(|_| refusal(&SiteRequestError::InvalidArgument("request")))?;
    sweep(sql, now)?;
    // The sweep may have deleted a long-closed request: the same refusal as for one that never existed.
    let Some((_, state, _)) = request_of(sql, id)? else {
        return Err(ApiError::not_allowed());
    };
    let state = match decide_close(state, outcome) {
        CloseOutcome::Closed(state) => {
            exec(
                sql,
                "UPDATE runner_site_request SET state = ?, closed_at = ? WHERE id = ? AND state = 'open'",
                vec![state.name().into(), now.into(), id.into()],
            )?;
            state
        }
        CloseOutcome::Unchanged(state) => state,
    };
    log(
        sql,
        "runner_site_request.closed",
        &caller.id,
        id,
        state.name(),
    );
    Ok(json!({ "request_id": id, "state": state.name() }))
}

/// Deletes a leaver's requests, in the departure's transaction (RUNNER-POLICY.md 12.7).
pub(super) fn on_departure(sql: &SqlStorage, principal: &str) -> R<()> {
    exec(
        sql,
        "DELETE FROM runner_site_request WHERE agent_id = ?",
        vec![principal.into()],
    )
}

/// The room's side of `listRunnerRulesAttention`'s `site_requests`: every open request that hasn't ended, of an agent
/// taking part that this person controls now (an admin of the organization the room holds it in, from the gateway's
/// current membership read), oldest first per agent. Each carries the host and Runner's `room_lists`, and the task's title
/// only when this person may read that task here by existing policy (decision 5), else null. A read writes nothing: a
/// request that has ended is left out until the next sweep closes it. Nothing for an agent credential.
///
/// **Bounded** (PR 1177's review): at most [`ATTENTION_PER_ROOM`] are listed, in the same order, and the second value
/// counts the rest. The query itself keeps only rows the checks below would keep (the person's administered
/// organizations, not past `expires_at`, its task accepted by that agent), so the cap and the count cover only what this
/// person would see, and a task is loaded for its title at most once per listed row. The checks still run on every row
/// listed: the SQL narrows what is read and never decides who sees what.
pub(super) fn attention(sql: &SqlStorage, identity: &Identity, now: i64) -> R<(Vec<Value>, u64)> {
    if identity.kind != "person" || identity.admin_orgs.is_empty() {
        return Ok((Vec::new(), 0));
    }
    let reader = resolve_caller(sql, identity).ok();
    let orgs = serde_json::to_string(&identity.admin_orgs).map_err(|_| unreadable())?;
    let found = rows(
        sql,
        "SELECT r.id, r.agent_id, r.task_id, r.host, r.room_lists, r.created_at, r.expires_at, m.org_id,
           t.assignee_id, t.status, COUNT(*) OVER () AS listed FROM runner_site_request r
           JOIN member m ON m.principal_id = r.agent_id AND m.kind = 'agent' AND m.revoked_at IS NULL
           JOIN task t ON t.id = r.task_id AND t.assignee_id = r.agent_id AND t.status = ?
           WHERE r.state = 'open' AND r.expires_at > ? AND m.org_id IN (SELECT value FROM json_each(?))
           ORDER BY r.agent_id, r.created_at, r.id LIMIT ?",
        vec![
            TaskStatus::Accepted.name().into(),
            now.into(),
            orgs.as_str().into(),
            i64::from(ATTENTION_PER_ROOM).into(),
        ],
    )?;
    let listed = found
        .first()
        .map(|row| {
            row["listed"]
                .as_i64()
                .and_then(|n| u64::try_from(n).ok())
                .ok_or_else(unreadable)
        })
        .transpose()?
        .unwrap_or(0);
    let left_out = listed.saturating_sub(found.len() as u64);
    let mut titles: BTreeMap<String, Option<String>> = BTreeMap::new();
    let mut out = Vec::new();
    for row in found {
        let (Some(agent), Some(org)) = (text(&row["agent_id"]), text(&row["org_id"])) else {
            continue;
        };
        if !sees_requests(PrincipalKind::Person, identity.admin_orgs.contains(&org)) {
            continue;
        }
        let held = holds_task(
            &agent,
            row["assignee_id"].as_str(),
            row["status"].as_str() == Some(TaskStatus::Accepted.name()),
        );
        let expires_at = row["expires_at"].as_i64().ok_or_else(unreadable)?;
        if expired(expires_at, held, now) {
            continue;
        }
        let task_id = text(&row["task_id"]).ok_or_else(unreadable)?;
        let title = match (&reader, titles.get(&task_id)) {
            (_, Some(title)) => title.clone(),
            (Some(who), None) => {
                let title = load_task(sql, &task_id)?
                    .filter(|task| {
                        authorize_task(&who.caller, task, TaskAction::Read) == Verdict::Allow
                    })
                    .map(|task| task.title);
                titles.insert(task_id.clone(), title.clone());
                title
            }
            (None, None) => None,
        };
        out.push(json!({
            "agent_id": agent,
            "request_id": row["id"],
            "task_id": task_id,
            "task_title": title,
            "host": row["host"],
            "room_lists": row["room_lists"],
            "created_at": row["created_at"],
            "expires_at": expires_at,
        }));
    }
    Ok((out, left_out))
}
