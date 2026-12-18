//! Reports and operator actions (M4 step 10, decisions 158 and 160).
//!
//! One `Moderation` Durable Object keeps every report and every operator action, so the daily report limit is exact.
//! Operators are person IDs in the `OPERATORS` secret, checked here in Rust against the verified caller. They see
//! reports, never a room's private state, and their only powers are suspending and lifting a room's public surface, which
//! the room itself records and decides from, and an agent's public claims, which the agent's `Principal` keeps.
//!
//! Since M6 step 9 it also keeps apps' reports, by host, and the deployment's release-read budget.
//!
//! Logs carry IDs and codes only, never a report's note or an app report's host.
use crate::error::ApiError;
use crate::store::{exec, int, rows, transaction_sync};
use crate::{content_stop, forward, principal, reconcile, valid_id, Caller};
use podster_core::hostnames::reported_host;
use podster_core::moderation_retention::{
    may_close, pass_due, report_closure, to_prune, Candidate, ClosedBy, Closure, Prune, PRUNE_BATCH,
};
use podster_core::release::{
    is_release_id, window_start, MAX_RELEASE_READS_PER_HOUR, READ_WINDOW_MS,
};
use podster_core::release_driver::{is_read_owner_key, read_share_wait};
use podster_policy::moderation::{
    check_report, is_operator, parse_operators, CloseReason, Reason, REPORT_WINDOW_MS,
};
use podster_policy::public::is_public_handle;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use worker::*;

type R<T> = std::result::Result<T, ApiError>;

/// Reports an operator reads in one page.
const PAGE: i64 = 50;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS report (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, reporter TEXT NOT NULL,
  request_key TEXT NOT NULL, request_hash TEXT NOT NULL, handle TEXT NOT NULL, workspace_id TEXT NOT NULL, agent_id TEXT,
  reason TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL, UNIQUE (reporter, request_key));
CREATE INDEX IF NOT EXISTS report_by_reporter ON report (reporter, created_at);
CREATE TABLE IF NOT EXISTS operator_action (seq INTEGER PRIMARY KEY, operator TEXT NOT NULL, subject_kind TEXT NOT NULL,
  subject TEXT NOT NULL, action TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL,
  outcome TEXT NOT NULL DEFAULT 'pending', ended_at INTEGER);
CREATE INDEX IF NOT EXISTS operator_action_by_subject ON operator_action (subject_kind, subject);
CREATE TABLE IF NOT EXISTS app_report (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, reporter TEXT NOT NULL,
  request_key TEXT NOT NULL, request_hash TEXT NOT NULL, host TEXT NOT NULL CHECK (length(host) BETWEEN 1 AND 253),
  reason TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL, UNIQUE (reporter, request_key));
CREATE INDEX IF NOT EXISTS app_report_by_reporter ON app_report (reporter, created_at);
";

/// The read budget's table. Its check on one reservation is the budget itself, taken from `podster_core`, so the two
/// can't differ.
fn release_reads_schema() -> String {
    format!(
        "CREATE TABLE IF NOT EXISTS release_reads (release_id TEXT PRIMARY KEY CHECK (length(release_id) = 36),
  reads INTEGER NOT NULL CHECK (reads BETWEEN 1 AND {MAX_RELEASE_READS_PER_HOUR}), reserved_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS release_read_owner (release_id TEXT PRIMARY KEY CHECK (length(release_id) = 36),
  owner_key TEXT NOT NULL CHECK (length(owner_key) BETWEEN 5 AND 140));
CREATE INDEX IF NOT EXISTS release_read_owner_by_owner ON release_read_owner (owner_key);"
    )
}

/// The deployment's release-read budget (M6 step 9, ADR 0010's budgets): where a release reserves the GitHub reads it
/// is about to make. Internal: no route reaches it.
pub(crate) const RELEASE_READS_PATH: &str = "/release-reads";

/// The read share's question, asked by a room's driver while its release is queued: whether a full attempt would fit
/// its owner's share and the deployment's hour now. It writes nothing and authorizes nothing: the reservation at
/// [`RELEASE_READS_PATH`] decides. Internal: no route reaches it.
pub(crate) const RELEASE_READS_SHARE_PATH: &str = "/release-reads/share";

fn now_ms() -> i64 {
    Date::now().as_millis() as i64
}

/// The time for what this object counts over a window: reports' daily limit and the read budget. Test builds only: a
/// test sets it by holding one row in a table named `test_clock`, so a window's edge is tried to the millisecond.
fn clock(sql: &SqlStorage) -> i64 {
    #[cfg(feature = "failpoints")]
    if !rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_clock'",
        vec![],
    )
    .unwrap_or_default()
    .is_empty()
    {
        if let Some(row) = rows(sql, "SELECT now FROM test_clock", vec![])
            .unwrap_or_default()
            .first()
        {
            return int(&row["now"]);
        }
    }
    #[cfg(not(feature = "failpoints"))]
    let _ = sql;
    now_ms()
}

pub(crate) fn moderation(env: &Env) -> R<Stub> {
    Ok(env
        .durable_object("MODERATION")?
        .id_from_name("moderation")?
        .get_stub()?)
}

pub(crate) async fn call(
    env: &Env,
    path: &str,
    method: Method,
    body: Option<Value>,
) -> R<Response> {
    forward(
        moderation(env)?,
        path,
        "",
        Headers::new(),
        method,
        body.map(|b| b.to_string()),
    )
    .await
}

/// Writes an operator's action that has already happened into the operators' record. The action stands whether or not
/// this does, so a failure is logged by ID and goes no further.
pub(crate) async fn record_operator_action(
    env: &Env,
    operator: &str,
    subject_kind: &str,
    subject: &str,
    action: &str,
) {
    if try_record_operator_action(env, operator, subject_kind, subject, action, "other")
        .await
        .is_err()
    {
        console_error!(
            "{}",
            json!({ "at": "operator_action.not_recorded", "operator": operator, "subject": subject, "action": action })
        );
    }
}

/// Writes an operator's action, with its reason code, into the operators' record, and says whether it was written, so a
/// caller that must not lose it (a person's payout flag, issue 846) can answer a failure and be asked again.
pub(crate) async fn try_record_operator_action(
    env: &Env,
    operator: &str,
    subject_kind: &str,
    subject: &str,
    action: &str,
    reason: &str,
) -> R<()> {
    let begin = json!({ "operator": operator, "subject_kind": subject_kind, "subject": subject, "action": action, "reason": reason });
    let mut begun = call(env, "/action-begin", Method::Post, Some(begin)).await?;
    if begun.status_code() != 200 {
        return Err(ApiError::internal("operator record unavailable"));
    }
    let seq: Value = begun.json().await?;
    let ended = call(
        env,
        "/action-end",
        Method::Post,
        Some(json!({ "seq": seq["seq"], "outcome": "done" })),
    )
    .await?;
    if ended.status_code() != 200 {
        return Err(ApiError::internal("operator record unavailable"));
    }
    Ok(())
}

/// The deployment's operators as configured, for `parse_operators`: a secret on staging, which the owner sets
/// (docs/staging.md), or a plain binding in tests, read from the binding named `OPERATORS`. Empty when it's unset,
/// and empty when what's bound isn't a string, so either names nobody.
pub(crate) fn configured_operators(env: &Env) -> String {
    operators_under(env, "OPERATORS")
}

/// The operators configured under a binding's name: its text, or nothing if it's absent or isn't a string.
pub(crate) fn operators_under(env: &Env, name: &str) -> String {
    match crate::setting(env, name) {
        crate::Setting::Text(configured) => configured,
        crate::Setting::Absent | crate::Setting::Unreadable => String::new(),
    }
}

/// Refuses anyone who isn't a configured operator. An agent never is.
pub(crate) fn require_operator(env: &Env, caller: &Caller) -> R<()> {
    let configured = configured_operators(env);
    if is_operator(&caller.kind, &caller.id, &parse_operators(&configured)) {
        Ok(())
    } else {
        Err(ApiError::not_allowed())
    }
}

fn object(body: Option<&str>) -> R<serde_json::Map<String, Value>> {
    let parsed: Value =
        serde_json::from_str(body.unwrap_or("")).map_err(|_| ApiError::invalid_argument())?;
    match parsed {
        Value::Object(fields) => Ok(fields),
        _ => Err(ApiError::invalid_argument()),
    }
}

/// The room a handle names in the discovery index, by any row: a suspended or unpublished room keeps its last handle on
/// its tombstone, so an operator can still lift what they suspended. `resolvable` asks for a room public now.
async fn room_for_handle(env: &Env, handle: &str, resolvable: bool) -> R<Option<String>> {
    if !is_public_handle(handle) {
        return Ok(None);
    }
    let query = if resolvable {
        "SELECT workspace_id FROM public_workroom_index WHERE public_handle = ? AND resolvable = 1"
    } else {
        "SELECT workspace_id FROM public_workroom_index WHERE public_handle = ?"
    };
    let found = env
        .d1("DB")?
        .prepare(query)
        .bind(&[handle.into()])?
        .first::<Value>(None)
        .await?;
    Ok(found.and_then(|row| row["workspace_id"].as_str().map(str::to_owned)))
}

/// `POST /v1/reports { handle, agent_id?, reason, note? }`: a signed-in person reports a public room, or an agent seen in
/// one. 10 a day per person. A retry with the same idempotency key answers with the same report.
pub async fn report(env: &Env, caller: &Caller, body: Option<&str>, req: &Request) -> R<Response> {
    if caller.kind != "person" {
        return Err(ApiError::not_allowed());
    }
    let key = req
        .headers()
        .get("idempotency-key")?
        .filter(|k| !k.is_empty() && k.len() <= 200)
        .ok_or_else(ApiError::idempotency_required)?;
    let fields = object(body)?;
    if fields
        .keys()
        .any(|k| !matches!(k.as_str(), "handle" | "agent_id" | "reason" | "note"))
    {
        return Err(ApiError::invalid_argument());
    }
    let handle = fields
        .get("handle")
        .and_then(Value::as_str)
        .ok_or_else(ApiError::invalid_argument)?;
    let agent = match fields.get("agent_id") {
        None | Some(Value::Null) => None,
        Some(Value::String(id)) if valid_id(id) && id.starts_with("agt_") => Some(id.clone()),
        Some(_) => return Err(ApiError::invalid_argument()),
    };
    let reason = fields
        .get("reason")
        .and_then(Value::as_str)
        .ok_or_else(ApiError::invalid_argument)?;
    let note = match fields.get("note") {
        None | Some(Value::Null) => None,
        Some(Value::String(note)) => Some(note.clone()),
        Some(_) => return Err(ApiError::invalid_argument()),
    };
    // The checks that need no count first, so a bad request doesn't reach the room or the queue.
    check_report(&caller.kind, reason, note.as_deref(), 0)
        .map_err(|refusal| ApiError::api(status_of(refusal.code()), refusal.code()))?;
    // The same request, by its parsed fields, so a retry with reordered keys is still the same one.
    let hash = format!(
        "{:x}",
        Sha256::digest(
            json!({ "handle": handle, "agent_id": agent, "reason": reason, "note": note })
                .to_string()
                .as_bytes()
        )
    );
    // A retry answers with the report it made before the room is looked up, so one made private or suspended since still
    // gets its answer. The same key with a different request is refused.
    let mut earlier = call(
        env,
        "/report-lookup",
        Method::Post,
        Some(json!({ "reporter": caller.id, "request_key": key, "request_hash": hash })),
    )
    .await?;
    if earlier.status_code() != 200 {
        return Ok(earlier);
    }
    let found: Value = earlier.json().await?;
    if !found["report"].is_null() {
        return Ok(Response::from_json(&found["report"])?);
    }
    if !crate::workspace::public_rooms_enabled(env, req)? {
        return Err(ApiError::workspace_not_found());
    }
    let Some(workspace) = room_for_handle(env, handle, true).await? else {
        return Err(ApiError::workspace_not_found());
    };
    let request = json!({
        "reporter": caller.id, "request_key": key, "request_hash": hash, "handle": handle, "workspace_id": workspace,
        "agent_id": agent, "reason": reason, "note": note,
    });
    call(env, "/report", Method::Post, Some(request)).await
}

/// `POST /v1/app-reports { address, reason, note? }`: a signed-in person reports a deployed app by its address (M6 step
/// 9, ADR 0010). Reached only from [`crate::releases::answer`], so only while release is switched on.
///
/// Only the address's host is kept, normalized, and nothing asks whether anything is served there: the answer is the
/// same whether the host exists, is served or is suspended, so a report tells the reporter nothing. It counts against the
/// same 10 a day as a room's report, and a retry with the same idempotency key answers with the same report. The host is
/// a name, so it stays in this object's report store and in the operators' queue, and never reaches a log or an event.
pub(crate) async fn app_report(
    env: &Env,
    caller: &Caller,
    body: Option<&str>,
    req: &Request,
) -> R<Response> {
    if caller.kind != "person" {
        return Err(ApiError::not_allowed());
    }
    let key = req
        .headers()
        .get("idempotency-key")?
        .filter(|k| !k.is_empty() && k.len() <= 200)
        .ok_or_else(ApiError::idempotency_required)?;
    let fields = object(body)?;
    if fields
        .keys()
        .any(|k| !matches!(k.as_str(), "address" | "reason" | "note"))
    {
        return Err(ApiError::invalid_argument());
    }
    let host = fields
        .get("address")
        .and_then(Value::as_str)
        .and_then(reported_host)
        .ok_or_else(ApiError::invalid_argument)?;
    let reason = fields
        .get("reason")
        .and_then(Value::as_str)
        .ok_or_else(ApiError::invalid_argument)?;
    let note = match fields.get("note") {
        None | Some(Value::Null) => None,
        Some(Value::String(note)) => Some(note.clone()),
        Some(_) => return Err(ApiError::invalid_argument()),
    };
    check_report(&caller.kind, reason, note.as_deref(), 0)
        .map_err(|refusal| ApiError::api(status_of(refusal.code()), refusal.code()))?;
    // The same request by its parsed fields and its kind, so a room's report and an app's never share a key's answer.
    let hash = format!(
        "{:x}",
        Sha256::digest(
            json!({ "kind": "app", "host": host, "reason": reason, "note": note })
                .to_string()
                .as_bytes()
        )
    );
    let request = json!({
        "kind": "app", "reporter": caller.id, "request_key": key, "request_hash": hash, "host": host, "reason": reason,
        "note": note,
    });
    call(env, "/report", Method::Post, Some(request)).await
}

fn status_of(code: &str) -> u16 {
    match code {
        "not_allowed" => 403,
        "limit_exceeded" => 409,
        _ => 400,
    }
}

/// `GET /v1/moderation/reports?cursor=`: the operator's queue, newest first.
///
/// **Its shape depends on the release switch.** Switched off, which is every deployment, it is exactly M4's: rooms'
/// reports only, each `{ id, handle, agent_id, reason, note, created_at }`. Switched on (M6 step 9), it is one queue of
/// rooms' and apps' reports, each with `kind` (`room` or `app`) and `host` beside those fields: an app's report has the
/// host it named and a null `handle` and `agent_id`; a room's has a null `host`.
pub async fn list_reports(env: &Env, caller: &Caller, url: &Url) -> R<Response> {
    require_operator(env, caller)?;
    let cursor = url
        .query_pairs()
        .find(|(k, _)| k == "cursor")
        .map(|(_, v)| v.into_owned());
    let mut query = match cursor {
        Some(c) if c.chars().all(|ch| ch.is_ascii_digit()) && !c.is_empty() && c.len() < 20 => {
            vec![format!("before={c}")]
        }
        Some(_) => return Err(ApiError::invalid_argument()),
        None => vec![],
    };
    if crate::releases::switched_on(env).await {
        query.push("apps=1".into());
    }
    let path = if query.is_empty() {
        "/reports".to_string()
    } else {
        format!("/reports?{}", query.join("&"))
    };
    call(env, &path, Method::Get, None).await
}

/// An operator action's `{ reason }`, after the operator was checked: `allowed` is the action's list in closed_bodies.rs.
pub(crate) fn reason_of(body: Option<&str>, allowed: &[&str]) -> R<Reason> {
    let fields = Value::Object(object(body)?);
    crate::closed_bodies::only_keys(&fields, allowed)?;
    fields
        .get("reason")
        .and_then(Value::as_str)
        .and_then(Reason::from_name)
        .ok_or_else(ApiError::invalid_argument)
}

/// Writes the operator's action as intent before it's carried out, so no action happens without a row. `Err` refuses the
/// action. Answers the row's number, for [`finish`].
async fn begin(
    env: &Env,
    operator: &str,
    kind: &str,
    subject: &str,
    action: &str,
    reason: Reason,
) -> R<i64> {
    let entry = json!({ "operator": operator, "subject_kind": kind, "subject": subject, "action": action, "reason": reason.name() });
    let mut response = call(env, "/action-begin", Method::Post, Some(entry)).await?;
    if response.status_code() != 200 {
        return Err(ApiError::internal("operator action not recorded"));
    }
    let body: Value = response.json().await?;
    body["seq"]
        .as_i64()
        .ok_or_else(|| ApiError::internal("operator action not recorded"))
}

/// Marks how the action ended: `done`, or the refusal's code. A row left `pending` is an action whose outcome was lost.
async fn finish(env: &Env, seq: i64, outcome: &str) {
    let marked = match call(
        env,
        "/action-end",
        Method::Post,
        Some(json!({ "seq": seq, "outcome": outcome })),
    )
    .await
    {
        Ok(response) => response.status_code() == 200,
        Err(_) => false,
    };
    if !marked {
        console_error!("operator action outcome not recorded: seq={seq}");
    }
}

/// Asks the room to suspend or lift, recorded as intent first and its outcome after. `handle` is checked by the room; a
/// report's action names the room itself and sends none.
#[allow(clippy::too_many_arguments)]
async fn suspend_room(
    env: &Env,
    operator: &str,
    workspace: &str,
    handle: Option<&str>,
    subject_kind: &str,
    subject: &str,
    suspended: bool,
    reason: Reason,
) -> R<std::result::Result<Value, Response>> {
    let request = json!({ "suspended": suspended, "reason": reason.name(), "handle": handle });
    room_action(
        env,
        operator,
        workspace,
        crate::workspace::INTERNAL_SUSPENSION,
        request,
        subject_kind,
        subject,
        suspended,
        reason,
    )
    .await
}

/// An operator's suspension or lifting, asked of one room on one of its internal paths: recorded as intent first and
/// its outcome after, so no action happens without a row. The room decides, and its refusal is answered as it is.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn room_action(
    env: &Env,
    operator: &str,
    workspace: &str,
    path: &str,
    request: Value,
    subject_kind: &str,
    subject: &str,
    suspended: bool,
    reason: Reason,
) -> R<std::result::Result<Value, Response>> {
    let stub = env
        .durable_object("WORKSPACE")?
        .id_from_name(workspace)?
        .get_stub()?;
    object_action(
        env,
        operator,
        stub,
        path,
        request,
        subject_kind,
        subject,
        suspended,
        reason,
    )
    .await
}

/// An operator's action of another name than suspending or lifting, asked of one room on one of its internal paths,
/// recorded the same way: deleting an app's data (`delete_data`, S4 of the store plan).
#[allow(clippy::too_many_arguments)]
pub(crate) async fn room_action_named(
    env: &Env,
    operator: &str,
    workspace: &str,
    path: &str,
    request: Value,
    subject_kind: &str,
    subject: &str,
    action: &str,
    reason: Reason,
) -> R<std::result::Result<Value, Response>> {
    let stub = env
        .durable_object("WORKSPACE")?
        .id_from_name(workspace)?
        .get_stub()?;
    recorded_action(
        env,
        operator,
        stub,
        path,
        request,
        subject_kind,
        subject,
        action,
        reason,
    )
    .await
}

/// The same, asked of any one object: a room, a hostname's claim object, or this module's own.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn object_action(
    env: &Env,
    operator: &str,
    stub: Stub,
    path: &str,
    request: Value,
    subject_kind: &str,
    subject: &str,
    suspended: bool,
    reason: Reason,
) -> R<std::result::Result<Value, Response>> {
    let action = if suspended { "suspend" } else { "lift" };
    recorded_action(
        env,
        operator,
        stub,
        path,
        request,
        subject_kind,
        subject,
        action,
        reason,
    )
    .await
}

/// One operator's action, asked of one object: intent first, then the object's answer, then how it ended.
#[allow(clippy::too_many_arguments)]
async fn recorded_action(
    env: &Env,
    operator: &str,
    stub: Stub,
    path: &str,
    request: Value,
    subject_kind: &str,
    subject: &str,
    action: &str,
    reason: Reason,
) -> R<std::result::Result<Value, Response>> {
    let seq = begin(env, operator, subject_kind, subject, action, reason).await?;
    let answered = forward(
        stub,
        path,
        "",
        Headers::new(),
        Method::Post,
        Some(request.to_string()),
    )
    .await;
    #[cfg(feature = "failpoints")]
    let answered = lose_answer(env, subject, answered).await;
    let mut response = match answered {
        Ok(response) => response,
        Err(error) => {
            // The room's answer was lost: the action may have committed, so it's no refusal.
            finish(env, seq, "unknown").await;
            return Err(error);
        }
    };
    if response.status_code() != 200 {
        finish(env, seq, &format!("refused_{}", response.status_code())).await;
        return Ok(Err(response));
    }
    let answer: Value = response.json().await?;
    finish(env, seq, "done").await;
    Ok(Ok(answer))
}

/// `POST /v1/moderation/rooms/{handle}/suspend` or `/lift`, `{ reason }`: an operator suspends or lifts a room's public
/// surface. The room records it, audited as the operator, and decides from it.
pub async fn set_room_suspension(
    env: &Env,
    caller: &Caller,
    handle: &str,
    suspended: bool,
    body: Option<&str>,
) -> R<Response> {
    require_operator(env, caller)?;
    let reason = reason_of(
        body,
        if suspended {
            crate::closed_bodies::SUSPEND_ROOM_PUBLIC_SURFACE
        } else {
            crate::closed_bodies::LIFT_ROOM_SUSPENSION
        },
    )?;
    let Some(workspace) = room_for_handle(env, handle, false).await? else {
        return Err(ApiError::workspace_not_found());
    };
    match suspend_room(
        env,
        &caller.id,
        &workspace,
        Some(handle),
        "room",
        handle,
        suspended,
        reason,
    )
    .await?
    {
        Ok(mut answer) => {
            answer["handle"] = json!(handle);
            Ok(Response::from_json(&answer)?)
        }
        Err(refused) => Ok(refused),
    }
}

/// `POST /v1/moderation/reports/{report}/suspend-room` or `/lift-room`, `{ reason }`: an operator suspends or lifts the
/// room a report was about, found from the report on the server, so it works after the owner made the room private or
/// published it again under a new handle. Neither the room's internal ID nor its handle is shown.
pub async fn suspend_room_by_report(
    env: &Env,
    caller: &Caller,
    report: &str,
    suspended: bool,
    body: Option<&str>,
) -> R<Response> {
    require_operator(env, caller)?;
    let reason = reason_of(
        body,
        if suspended {
            crate::closed_bodies::SUSPEND_ROOM_BY_REPORT
        } else {
            crate::closed_bodies::LIFT_ROOM_BY_REPORT
        },
    )?;
    if !report.starts_with("rpt_") || !valid_id(report) {
        return Err(ApiError::not_found());
    }
    let mut found = call(env, &format!("/report-room?id={report}"), Method::Get, None).await?;
    if found.status_code() != 200 {
        return Ok(found);
    }
    let room: Value = found.json().await?;
    let workspace = room["workspace_id"]
        .as_str()
        .ok_or_else(ApiError::not_found)?
        .to_string();
    match suspend_room(
        env, &caller.id, &workspace, None, "report", report, suspended, reason,
    )
    .await?
    {
        Ok(mut answer) => {
            answer["report_id"] = json!(report);
            Ok(Response::from_json(&answer)?)
        }
        Err(refused) => Ok(refused),
    }
}

/// `POST /v1/moderation/reports/{report}/close`, `{ reason }`: an operator closes a report, a room's or an app's, without
/// acting on it (ruling 125, MODERATION-CLOSE-REPORT.md). The reason is one of [`CloseReason`]'s fixed codes, with no free
/// text, and is kept only in the operators' record. The object decides and records the close in one transaction; nothing
/// else is told, the reporter and the room included. Answers `{ id, closed_at, closed_by }`, as the queue shows it.
///
/// Refuses anyone but an operator before anything is read, then a bad body; an unknown, malformed or pruned report is
/// `not_found`, and one already closed, by a close or by an action on it that ended `done`, is `report_closed`.
pub async fn close_report(
    env: &Env,
    caller: &Caller,
    report: &str,
    body: Option<&str>,
) -> R<Response> {
    require_operator(env, caller)?;
    let fields = Value::Object(object(body)?);
    crate::closed_bodies::only_keys(&fields, crate::closed_bodies::CLOSE_REPORT)?;
    let reason = fields
        .get("reason")
        .and_then(Value::as_str)
        .and_then(CloseReason::from_name)
        .ok_or_else(ApiError::invalid_argument)?;
    if !report.starts_with("rpt_") || !valid_id(report) {
        return Err(ApiError::not_found());
    }
    let request = json!({ "id": report, "operator": caller.id, "reason": reason.name() });
    match call(env, "/report-close", Method::Post, Some(request)).await {
        Ok(answer) if answer.status_code() < 500 => Ok(answer),
        Ok(answer) => {
            console_error!(
                "moderation: close failed: code=status_{}",
                answer.status_code()
            );
            Ok(answer)
        }
        Err(error) => {
            console_error!(
                "moderation: close failed: code={}",
                error.code().unwrap_or("internal_error")
            );
            Err(error)
        }
    }
}

/// `POST /v1/moderation/agents/{agent}/suspend` or `/lift`, `{ reason }`: an operator suspends or lifts an agent's public
/// claims. Claims it already holds stay.
pub async fn set_agent_suspension(
    env: &Env,
    caller: &Caller,
    agent: &str,
    suspended: bool,
    body: Option<&str>,
) -> R<Response> {
    require_operator(env, caller)?;
    let reason = reason_of(
        body,
        if suspended {
            crate::closed_bodies::SUSPEND_AGENT_PUBLIC_CLAIMS
        } else {
            crate::closed_bodies::LIFT_AGENT_PUBLIC_CLAIMS_SUSPENSION
        },
    )?;
    if !valid_id(agent) || !agent.starts_with("agt_") {
        return Err(ApiError::agent_not_found());
    }
    let action = if suspended { "suspend" } else { "lift" };
    let seq = begin(env, &caller.id, "agent", agent, action, reason).await?;
    let answered =
        principal::set_public_claims_suspension(env, agent, suspended, reason.name()).await;
    #[cfg(feature = "failpoints")]
    let answered = lose_answer(env, agent, answered).await;
    let mut answer = match answered {
        Ok(answer) => answer,
        Err(error) => {
            // Only the Principal's own refusal is one. Anything else may have landed.
            let outcome = match error.code() {
                Some("agent_not_found") => "agent_not_found",
                _ => "unknown",
            };
            finish(env, seq, outcome).await;
            return Err(error);
        }
    };
    finish(env, seq, "done").await;
    answer["agent_id"] = json!(agent);
    Ok(Response::from_json(&answer)?)
}

#[durable_object]
pub struct Moderation {
    state: State,
    env: Env,
    /// When the last retention pass ran (ruling 120's addendum), in memory only: a restart runs one pass sooner.
    last_prune: Cell<Option<i64>>,
    /// Test builds only: a test's direct call of the alarm waits out a run the runtime started, as the room's does.
    #[cfg(feature = "failpoints")]
    test_alarm_turn: futures_util::lock::Mutex<()>,
}

/// The operators alert emails go to: `OPERATORS` as configured now. Test builds read a table the test makes in this object,
/// `test_operators` (`value`), instead while it exists, so a test can change who they are between a queue and a claim.
fn alert_operators(sql: &SqlStorage, env: &Env) -> String {
    #[cfg(feature = "failpoints")]
    if let Some(row) = rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_operators'",
        vec![],
    )
    .ok()
    .filter(|found| !found.is_empty())
    .and_then(|_| rows(sql, "SELECT value FROM test_operators LIMIT 1", vec![]).ok())
    .and_then(|found| found.into_iter().next())
    {
        return row["value"].as_str().unwrap_or_default().to_owned();
    }
    let _ = sql;
    configured_operators(env)
}

impl Moderation {
    /// The operator alerts' sweep (OPERATOR-ALERTS.md), at the end of each 5-minute entries pass, in its own transaction.
    /// A failure is logged by its code and leaves the pass's answer alone: the next pass or claim sweeps again.
    fn sweep_alerts(&self, sql: &SqlStorage) {
        let store = sql.clone();
        let swept = self.in_transaction(move || {
            let now = clock(&store);
            crate::operator_alerts::sweep(&store, now).map(|()| Value::Null)
        });
        if let Err(error) = swept {
            console_error!(
                "operator alerts: the sweep failed: code={}",
                error.code().unwrap_or("internal_error")
            );
        }
    }

    fn in_transaction(&self, f: impl FnOnce() -> R<Value> + 'static) -> R<Value> {
        let outcome = Rc::new(RefCell::new(None));
        let slot = outcome.clone();
        transaction_sync(&self.state, move || {
            *slot.borrow_mut() = Some(f()?);
            Ok(())
        })?;
        let value = outcome.borrow_mut().take();
        value.ok_or_else(|| ApiError::internal("no transaction result"))
    }

    /// Sets the alarm for when the stop's key is next due at the provider, if it is.
    async fn arm(&self, sql: &SqlStorage) -> R<()> {
        let now = now_ms();
        if let Some(due) = content_stop::next_due(sql, &self.env, now)? {
            let current = self.state.storage().get_alarm().await?;
            if current.is_none_or(|at| at > due) {
                self.state
                    .storage()
                    .set_alarm(crate::store::alarm_at(due.max(now + 1)))
                    .await?;
            }
        }
        Ok(())
    }

    async fn dispatch(&self, mut req: Request) -> R<Value> {
        let sql = self.state.storage().sql();
        exec(&sql, SCHEMA, vec![])?;
        exec(&sql, &release_reads_schema(), vec![])?;
        exec(&sql, content_stop::SCHEMA, vec![])?;
        exec(&sql, reconcile::SCHEMA, vec![])?;
        exec(&sql, crate::repo_ceiling::SCHEMA, vec![])?;
        exec(&sql, crate::store_reconcile::SCHEMA, vec![])?;
        exec(&sql, crate::operator_alerts::SCHEMA, vec![])?;
        match (req.method(), req.path().as_str()) {
            // A room asks before it unpublishes for its repository's link (M6 step 6, the architect's ruling of
            // 2026-11-14): the ceiling decides in one transaction here. Rooms with apps are counted first, outside it.
            (Method::Post, crate::repo_ceiling::PATH) => {
                let body: Value = req.json().await?;
                let rooms = if body["wanted"] == true && body["operator"] != true {
                    crate::repo_ceiling::rooms_with_apps(&self.env).await
                } else {
                    None
                };
                // Test builds only: a test makes the count of rooms with apps unreadable.
                #[cfg(feature = "failpoints")]
                let rooms = if rows(
                    &sql,
                    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_rooms_uncounted'",
                    vec![],
                )?
                .is_empty()
                {
                    rooms
                } else {
                    None
                };
                let store = sql.clone();
                self.in_transaction(move || {
                    let now = clock(&store);
                    crate::repo_ceiling::ask(&store, &body, rooms, now)
                })
            }
            // The two reconciles (M6 step 4(a), third PR), each called by the Worker's scheduled handler. Each ends by
            // setting this object's own alarm if the stop's key is owed, which is what corrects a wake that was lost
            // and writes a key that was owed from before any provider was configured.
            (Method::Post, reconcile::ENTRIES_PATH) => {
                #[cfg(feature = "failpoints")]
                test_count_reconcile_call(&sql)?;
                let done = reconcile::entries(&sql, &self.env).await?;
                self.sweep_alerts(&sql);
                self.arm(&sql).await?;
                Ok(done)
            }
            // Operator alert emails (OPERATOR-ALERTS.md): the gateway's claim and ack, under its service assertion, which
            // the Worker checked. Answered as a path nobody defined while the switch is off.
            (
                Method::Post,
                crate::operator_alerts::CLAIM_PATH | crate::operator_alerts::ACK_PATH,
            ) => {
                if !crate::operator_alerts::switched_on(&sql) {
                    return Err(ApiError::not_found());
                }
                let claiming = req.path() == crate::operator_alerts::CLAIM_PATH;
                let body: Value = req.json().await?;
                let operators =
                    crate::operator_alerts::operators_now(&alert_operators(&sql, &self.env));
                let store = sql.clone();
                self.in_transaction(move || {
                    let now = clock(&store);
                    if claiming {
                        crate::operator_alerts::claim(
                            &store,
                            &body,
                            &operators,
                            now,
                            reconcile::write_finding,
                        )
                    } else {
                        crate::operator_alerts::ack(
                            &store,
                            &body,
                            &operators,
                            now,
                            reconcile::write_finding,
                        )
                    }
                })
            }
            (Method::Post, reconcile::SCRIPTS_PATH) => {
                #[cfg(feature = "failpoints")]
                test_count_reconcile_call(&sql)?;
                let done = reconcile::scripts(&sql, &self.env).await?;
                self.arm(&sql).await?;
                Ok(done)
            }
            // The content and outbound Workers' version check (ruling 121), called by the scheduled handler. It reads the
            // two Workers' deployments and keeps findings, and arms nothing.
            (Method::Post, reconcile::VERSIONS_PATH) => {
                crate::worker_versions::check(&sql, &self.env).await
            }
            // Something an operator should know, from an object the reconciles don't walk: a hostname's claim object.
            (Method::Post, reconcile::FINDING_PATH) => {
                let body: Value = req.json().await?;
                // Test builds only: the record fails to write while this object holds `test_finding_down`.
                #[cfg(feature = "failpoints")]
                if !rows(
                    &sql,
                    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_finding_down'",
                    vec![],
                )?
                .is_empty()
                {
                    return Err(ApiError::internal("test: finding not written"));
                }
                let kept = reconcile::keep(&sql, &body, now_ms())?;
                Ok(json!({ "kept": kept }))
            }
            (Method::Get, reconcile::FINDINGS_PATH) => reconcile::list(&sql),
            // Whether a finding is kept against one script, for a rollback's switch (M6 step 6, 6h).
            (Method::Post, reconcile::FINDING_OPEN_PATH) => {
                let body: Value = req.json().await?;
                reconcile::open_for(&sql, &body)
            }
            // The stop for the whole content domain (M6 step 4(a)): this object is its home. A room asks here before
            // it writes a default host's serve entry.
            (Method::Get, content_stop::PATH) => {
                // Test builds only: a test counts the stop's reads while it holds `test_stop_reads`, to show who asks.
                #[cfg(feature = "failpoints")]
                if !rows(
                    &sql,
                    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_stop_reads'",
                    vec![],
                )?
                .is_empty()
                {
                    exec(&sql, "INSERT INTO test_stop_reads (n) VALUES (1)", vec![])?;
                }
                // Test builds only: a test makes the stop unreadable, to show a room then writes nothing.
                #[cfg(feature = "failpoints")]
                if !rows(
                    &sql,
                    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_stop_unreadable'",
                    vec![],
                )?
                .is_empty()
                {
                    return Err(ApiError::internal("test: the stop can't be read"));
                }
                content_stop::read(&sql)
            }
            (Method::Post, content_stop::PATH) => {
                let body: Value = req.json().await?;
                let store = sql.clone();
                let answer =
                    self.in_transaction(move || content_stop::set(&store, &body, now_ms()))?;
                // The key at the provider is owed from now. A failed wake fails the answer, so the operator asks
                // again, which changes nothing here and arms again.
                self.arm(&sql).await?;
                Ok(answer)
            }
            (Method::Post, "/report") => {
                let body: Value = req.json().await?;
                let now = clock(&sql);
                self.in_transaction(move || keep_report(&sql, &body, now))
            }
            (Method::Get, "/reports") => {
                let url = req.url()?;
                let before = url
                    .query_pairs()
                    .find(|(k, _)| k == "before")
                    .and_then(|(_, v)| v.parse::<i64>().ok());
                let apps = url.query_pairs().any(|(k, v)| k == "apps" && v == "1");
                list(&sql, before, apps)
            }
            // The deployment's release-read budget (M6 step 9). Nothing calls it until the release job, step 5.
            (Method::Post, RELEASE_READS_PATH) => {
                let body: Value = req.json().await?;
                let now = clock(&sql);
                let store = sql.clone();
                let answer = self.in_transaction(move || reserve_reads(&store, &body, now))?;
                // Where the budget's old reservations are pruned, reports and operator actions are too (ruling 120), in
                // their own transaction, at most once an hour: a pass that fails is logged by its code and leaves the
                // reservation standing, and the next is due an hour later all the same.
                if !(pass_due(self.last_prune.get(), now) || prune_unthrottled(&sql)) {
                    return Ok(answer);
                }
                self.last_prune.set(Some(now));
                match self.in_transaction(move || prune_kept(&sql, now)) {
                    Ok(pruned)
                        if pruned["reports"] != 0
                            || pruned["app_reports"] != 0
                            || pruned["operator_actions"] != 0 =>
                    {
                        console_log!(
                            "moderation: pruned reports={} app_reports={} operator_actions={} early_reports={} early_app_reports={} early_operator_actions={}",
                            pruned["reports"],
                            pruned["app_reports"],
                            pruned["operator_actions"],
                            pruned["early_reports"],
                            pruned["early_app_reports"],
                            pruned["early_operator_actions"]
                        );
                    }
                    Ok(_) => {}
                    Err(error) => console_error!(
                        "moderation: prune failed: code={}",
                        error.code().unwrap_or("internal_error")
                    ),
                }
                Ok(answer)
            }
            // The read share's question (M6, `docs/m6-release-read-share.md`): read-only, and only an optimisation.
            (Method::Post, RELEASE_READS_SHARE_PATH) => {
                let body: Value = req.json().await?;
                share_question(&sql, &body, clock(&sql))
            }
            (Method::Post, "/report-lookup") => {
                let body: Value = req.json().await?;
                Ok(json!({ "report": earlier_report(&sql, &body)? }))
            }
            // The room a report was about, for an operator's action. The Worker never answers with it.
            (Method::Get, "/report-room") => {
                let id = req
                    .url()?
                    .query_pairs()
                    .find(|(k, _)| k == "id")
                    .map(|(_, v)| v.into_owned())
                    .unwrap_or_default();
                rows(
                    &sql,
                    "SELECT workspace_id FROM report WHERE id = ?",
                    vec![id.into()],
                )?
                .first()
                .map(|row| json!({ "workspace_id": row["workspace_id"] }))
                .ok_or_else(ApiError::not_found)
            }
            // An operator's close of a report without action (ruling 125): decided and recorded here, in one
            // transaction.
            (Method::Post, "/report-close") => {
                let body: Value = req.json().await?;
                let now = clock(&sql);
                self.in_transaction(move || close_kept_report(&sql, &body, now))
            }
            (Method::Post, "/action-begin") => {
                let body: Value = req.json().await?;
                exec(
                    &sql,
                    "INSERT INTO operator_action (operator, subject_kind, subject, action, reason, at) VALUES (?, ?, ?, ?, ?, ?)",
                    vec![
                        body["operator"].as_str().unwrap_or_default().into(),
                        body["subject_kind"].as_str().unwrap_or_default().into(),
                        body["subject"].as_str().unwrap_or_default().into(),
                        body["action"].as_str().unwrap_or_default().into(),
                        body["reason"].as_str().unwrap_or_default().into(),
                        now_ms().into(),
                    ],
                )?;
                let seq = rows(&sql, "SELECT last_insert_rowid() AS seq", vec![])?
                    .first()
                    .map_or(0, |row| int(&row["seq"]));
                Ok(json!({ "seq": seq }))
            }
            (Method::Post, "/action-end") => {
                let body: Value = req.json().await?;
                exec(
                    &sql,
                    "UPDATE operator_action SET outcome = ?, ended_at = ? WHERE seq = ? AND outcome = 'pending'",
                    vec![
                        body["outcome"].as_str().unwrap_or("unknown").into(),
                        now_ms().into(),
                        body["seq"].as_i64().unwrap_or(0).into(),
                    ],
                )?;
                Ok(json!({ "marked": true }))
            }
            _ => Err(ApiError::not_found()),
        }
    }
}

/// Closes a report, a room's or an app's, without action (ruling 125), in the caller's transaction: finds it in either
/// table (else `not_found`), reads its closure from the operator actions naming it, lets core decide, and records the close
/// as one operator action that is already `done`. The close touches no other object, so it has no intent row and no lost
/// outcome. The operator and the reason stay in that row; the answer says only when and how the report closed.
fn close_kept_report(sql: &SqlStorage, body: &Value, now: i64) -> R<Value> {
    let id = body["id"].as_str().unwrap_or_default();
    let operator = body["operator"].as_str().unwrap_or_default();
    let reason = body["reason"]
        .as_str()
        .and_then(CloseReason::from_name)
        .ok_or_else(ApiError::invalid_argument)?;
    let kept = rows(
        sql,
        "SELECT id FROM report WHERE id = ? UNION ALL SELECT id FROM app_report WHERE id = ?",
        vec![id.into(), id.into()],
    )?;
    if id.is_empty() || kept.is_empty() {
        return Err(ApiError::not_found());
    }
    let actions = rows(
        sql,
        "SELECT outcome, ended_at FROM operator_action WHERE subject_kind = 'report' AND subject = ?",
        vec![id.into()],
    )?;
    let closure = report_closure(actions.iter().map(|row| {
        (
            row["outcome"].as_str().unwrap_or_default(),
            row["ended_at"].as_i64(),
        )
    }));
    // error-codes: report_closed
    may_close(closure).map_err(|refusal| ApiError::api(409, refusal.code()))?;
    exec(
        sql,
        "INSERT INTO operator_action (operator, subject_kind, subject, action, reason, at, outcome, ended_at)
           VALUES (?, 'report', ?, 'close', ?, ?, 'done', ?)",
        vec![
            operator.into(),
            id.into(),
            reason.name().into(),
            now.into(),
            now.into(),
        ],
    )?;
    Ok(json!({ "id": id, "closed_at": now, "closed_by": ClosedBy::Close.code() }))
}

/// Keeps a report, a room's or (with `kind: "app"`) an app's, counting the reporter's reports of both kinds in the last
/// day, in one transaction. A retry with the same key answers with the report it made.
///
/// **One order for both kinds.** Each report takes the next number after every report of either kind, so the
/// operators' queue pages through both by one cursor. A room's report took its number from its own table before M6;
/// those are all lower than any app report's, so nothing kept earlier changes place.
fn keep_report(sql: &SqlStorage, body: &Value, now: i64) -> R<Value> {
    let text = |name: &str| body[name].as_str().unwrap_or_default().to_string();
    let (reporter, key) = (text("reporter"), text("request_key"));
    // Asked again while the first was being kept.
    let earlier = earlier_report(sql, body)?;
    if !earlier.is_null() {
        return Ok(earlier);
    }
    let since = now - REPORT_WINDOW_MS;
    let made = rows(
        sql,
        "SELECT (SELECT COUNT(*) FROM report WHERE reporter = ? AND created_at > ?)
              + (SELECT COUNT(*) FROM app_report WHERE reporter = ? AND created_at > ?) AS n",
        vec![
            reporter.as_str().into(),
            since.into(),
            reporter.as_str().into(),
            since.into(),
        ],
    )?
    .first()
    .map_or(0, |row| int(&row["n"]));
    let note = body["note"].as_str();
    check_report(
        "person",
        body["reason"].as_str().unwrap_or_default(),
        note,
        u32::try_from(made).unwrap_or(u32::MAX),
    )
    .map_err(|refusal| ApiError::api(status_of(refusal.code()), refusal.code()))?;
    let id = format!("rpt_{}", uuid::Uuid::new_v4().simple());
    let seq = rows(
        sql,
        "SELECT max(coalesce((SELECT max(seq) FROM report), 0), coalesce((SELECT max(seq) FROM app_report), 0)) + 1 AS seq",
        vec![],
    )?
    .first()
    .map_or(1, |row| int(&row["seq"]));
    if body["kind"].as_str() == Some("app") {
        exec(
            sql,
            "INSERT INTO app_report (seq, id, reporter, request_key, request_hash, host, reason, note, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            vec![
                seq.into(),
                id.as_str().into(),
                reporter.as_str().into(),
                key.as_str().into(),
                text("request_hash").into(),
                text("host").into(),
                text("reason").into(),
                note.map(str::to_owned).into(),
                now.into(),
            ],
        )?;
        return Ok(json!({ "id": id, "created_at": now }));
    }
    exec(
        sql,
        "INSERT INTO report (seq, id, reporter, request_key, request_hash, handle, workspace_id, agent_id, reason, note, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        vec![
            seq.into(),
            id.as_str().into(),
            reporter.as_str().into(),
            key.as_str().into(),
            text("request_hash").into(),
            text("handle").into(),
            text("workspace_id").into(),
            body["agent_id"].as_str().map(str::to_owned).into(),
            text("reason").into(),
            note.map(str::to_owned).into(),
            now.into(),
        ],
    )?;
    Ok(json!({ "id": id, "created_at": now }))
}

/// The report this reporter made with this key, of either kind, as its answer, or null. The same key with a different
/// request, a room's report and an app's included, is refused with `idempotency_mismatch`, as every other command does.
fn earlier_report(sql: &SqlStorage, body: &Value) -> R<Value> {
    let (reporter, key) = (
        body["reporter"].as_str().unwrap_or_default(),
        body["request_key"].as_str().unwrap_or_default(),
    );
    let found = rows(
        sql,
        "SELECT id, created_at, request_hash FROM report WHERE reporter = ? AND request_key = ?
         UNION ALL SELECT id, created_at, request_hash FROM app_report WHERE reporter = ? AND request_key = ?",
        vec![reporter.into(), key.into(), reporter.into(), key.into()],
    )?;
    let Some(row) = found.first() else {
        return Ok(Value::Null);
    };
    if row["request_hash"].as_str() != body["request_hash"].as_str() {
        return Err(ApiError::idempotency_mismatch());
    }
    Ok(json!({ "id": row["id"], "created_at": row["created_at"] }))
}

/// A page of reports, newest first. Neither the reporter nor the room's internal ID is shown: an operator sees the handle,
/// the agent named, the reason and the note, and when and how the report closed (ruling 125): `closed_at` and `closed_by`,
/// `close` or `action`, or both null while it is open. Never who closed it or why, which stay in the operator's record.
/// With `apps`, which only release switched on asks for, apps' reports are in the same queue, and every report also says
/// its `kind` and the `host` an app's report named.
fn list(sql: &SqlStorage, before: Option<i64>, apps: bool) -> R<Value> {
    let before = before.unwrap_or(i64::MAX);
    let found = if apps {
        rows(
            sql,
            &format!(
                "SELECT seq, id, 'room' AS kind, handle, agent_id, NULL AS host, reason, note, created_at, {CLOSED_AT}, {CLOSED_BY}
                   FROM report r WHERE seq < ?
                 UNION ALL SELECT seq, id, 'app' AS kind, NULL, NULL, host, reason, note, created_at, {CLOSED_AT}, {CLOSED_BY}
                   FROM app_report r WHERE seq < ?
                 ORDER BY seq DESC LIMIT ?"
            ),
            vec![before.into(), before.into(), (PAGE + 1).into()],
        )?
    } else {
        rows(
            sql,
            &format!(
                "SELECT seq, id, handle, agent_id, reason, note, created_at, {CLOSED_AT}, {CLOSED_BY}
                   FROM report r WHERE seq < ? ORDER BY seq DESC LIMIT ?"
            ),
            vec![before.into(), (PAGE + 1).into()],
        )?
    };
    let more = found.len() as i64 > PAGE;
    let page: Vec<&Value> = found.iter().take(PAGE as usize).collect();
    let next = if more {
        page.last().map(|row| int(&row["seq"]).to_string())
    } else {
        None
    };
    let reports: Vec<Value> = page
        .iter()
        .map(|row| {
            let closed_at = row["closed_at"].as_i64();
            let closed_by = closed_at.and(row["closed_by"].as_str()).map(|action| ClosedBy::of_action(action).code());
            let mut report = json!({
                "id": row["id"], "handle": row["handle"], "agent_id": row["agent_id"], "reason": row["reason"],
                "note": row["note"], "created_at": row["created_at"], "closed_at": closed_at, "closed_by": closed_by,
            });
            if apps {
                report["kind"] = row["kind"].clone();
                report["host"] = row["host"].clone();
            }
            report
        })
        .collect();
    Ok(json!({ "reports": reports, "next_cursor": next }))
}

/// A listed report's closing time, for a row of `report` or `app_report` aliased `r`: the latest end of a `done` operator
/// action naming it, as the retention pass and the close read it, or null while it is open.
const CLOSED_AT: &str = "(SELECT max(a.ended_at) FROM operator_action a
      WHERE a.subject_kind = 'report' AND a.subject = r.id AND a.outcome = 'done' AND a.ended_at IS NOT NULL) AS closed_at";
/// The action of that latest `done` operator action, for [`ClosedBy::of_action`].
const CLOSED_BY: &str = "(SELECT a.action FROM operator_action a
      WHERE a.subject_kind = 'report' AND a.subject = r.id AND a.outcome = 'done' AND a.ended_at IS NOT NULL
      ORDER BY a.ended_at DESC, a.seq DESC LIMIT 1) AS closed_by";

/// A release reserves the GitHub reads it is about to make, against the deployment's budget of 3,000 in a rolling hour
/// (M6 step 9, ADR 0010's budgets). `{ release_id, reads, owner_key }` answers `{ fits: true, reads, reserved_at }`,
/// or `{ fits: false, retry_at }`, where `retry_at` is null when `reads` alone is past the budget or the share. Podster
/// counts its own reads: GitHub's header is a check on this count, not the count.
///
/// **Keyed by the release, and idempotent:** while a release's reservation is inside the hour, asking again answers it as
/// it was first made, whatever `reads` says, and counts nothing more. A reservation leaves the count an hour after it was
/// made, and a release that asks after that reserves again. A release told to wait has reserved nothing.
///
/// **With `more: true`, the reads are added,** which is how the release job asks (M6 step 5): it reserves each
/// attempt's reads before making them, the two tree reads and then the file reads, so nothing it reads goes
/// uncounted, a read that ended at the trees and a second attempt among them. They join the release's one row, which
/// then counts from now. If they don't fit, nothing is added and what the release already holds stays.
///
/// **The owner's share is decided here too, in the same transaction as the total** (`docs/m6-release-read-share.md`):
/// `owner_key` is the room's owner as its Rust names it, and no owner holds more than `MAX_OWNER_READS_PER_HOUR` of the
/// hour. This is the only place the share is enforced; the driver's question while a release is queued only spares an
/// attempt. Reads stay charged to the owner first recorded for the release (`release_read_owner`), whatever a later
/// `more: true` names.
///
/// The release job calls this (M6 step 5); no route reaches it.
fn reserve_reads(sql: &SqlStorage, body: &Value, now: i64) -> R<Value> {
    let release = body["release_id"]
        .as_str()
        .filter(|id| is_release_id(id))
        .ok_or_else(ApiError::invalid_argument)?;
    let reads = asked_reads(body)?;
    let owner = asked_owner(body)?;
    exec(
        sql,
        "DELETE FROM release_reads WHERE reserved_at < ?",
        vec![window_start(now, READ_WINDOW_MS).into()],
    )?;
    // A release's owner leaves with its last reads: one that reserves again after its hour is charged afresh.
    exec(
        sql,
        "DELETE FROM release_read_owner WHERE release_id NOT IN (SELECT release_id FROM release_reads)",
        vec![],
    )?;
    let more = body["more"] == true;
    let existing = rows(
        sql,
        "SELECT reads, reserved_at FROM release_reads WHERE release_id = ?",
        vec![release.into()],
    )?;
    if let Some(row) = existing.first().filter(|_| !more) {
        return Ok(
            json!({ "fits": true, "reads": row["reads"], "reserved_at": row["reserved_at"] }),
        );
    }
    // **The owner charged is the one first recorded for the release,** while it holds reads in the hour: a room whose
    // owner changed since keeps its release's earlier reads, and these, with the owner they were first charged to.
    let charged = rows(
        sql,
        "SELECT owner_key FROM release_read_owner WHERE release_id = ?",
        vec![release.into()],
    )?
    .first()
    .and_then(|row| row["owner_key"].as_str().map(str::to_owned))
    .unwrap_or_else(|| owner.to_owned());
    let (by_owner, all) = held_reads(sql, &charged)?;
    match read_share_wait(&by_owner, &all, reads, now) {
        Ok(()) => {
            // With `more`, the release's own earlier reads are in `held`, and these join them in its one row, which
            // then counts from now: every read stays counted for at least its hour.
            exec(
                sql,
                "INSERT INTO release_reads (release_id, reads, reserved_at) VALUES (?, ?, ?)
                   ON CONFLICT (release_id) DO UPDATE SET reads = min(reads + excluded.reads, 4294967295), reserved_at = excluded.reserved_at",
                vec![release.into(), i64::from(reads).into(), now.into()],
            )?;
            exec(
                sql,
                "INSERT INTO release_read_owner (release_id, owner_key) VALUES (?, ?) ON CONFLICT (release_id) DO NOTHING",
                vec![release.into(), charged.as_str().into()],
            )?;
            let held = existing.first().map_or(0, |row| int(&row["reads"]));
            Ok(
                json!({ "fits": true, "reads": held.saturating_add(i64::from(reads)), "reserved_at": now }),
            )
        }
        Err(retry_at) => Ok(json!({ "fits": false, "retry_at": retry_at })),
    }
}

/// One pass of the retention for reports and operator actions (the architect's ruling 120): what `podster_core` decides
/// to remove from each table, at most a batch from each: rooms' reports, then apps' reports, then operator actions.
/// Answers how many rows went from each.
///
/// **What closed means here.** A report, a room's or an app's, has no state of its own: it is closed once an operator's
/// action naming it (`subject_kind = 'report'`) has ended `done`, whether a close without action (ruling 125) or, for a
/// room's report, `suspend-room` or `lift-room` by report, and closed at the latest such action's end. Every other report
/// is open, and is never removed, by age or by the cap. An operator action is closed once it has ended (`ended_at`), whatever its outcome;
/// one still `pending`, whose outcome was lost, is open. An action that names a report is kept as long as that report is,
/// so a report's closing can't be pruned from under it: it goes in a later pass than its report, or the same one. An
/// action on a person (`subject_kind = 'person'`, the payout flags payouts.rs keeps "never lost") is never removed.
///
/// Rows never offered, actions on a report still kept and actions on a person, are left out of the count the cap is
/// measured against too, so however many there are, they never push younger actions out early.
fn prune_kept(sql: &SqlStorage, now: i64) -> R<Value> {
    let batch = i64::try_from(PRUNE_BATCH).unwrap_or(i64::MAX);
    let closed_reports = |table: &str| {
        format!(
            "SELECT r.seq AS seq, c.closed_at AS closed_at
               FROM (SELECT subject, max(ended_at) AS closed_at FROM operator_action
                      WHERE subject_kind = 'report' AND outcome = 'done' AND ended_at IS NOT NULL GROUP BY subject) c
               JOIN {table} r ON r.id = c.subject
              ORDER BY c.closed_at, r.seq LIMIT ?"
        )
    };
    let reports = prune_table(
        sql,
        "report",
        "SELECT COUNT(*) AS n FROM report",
        &closed_reports("report"),
        batch,
        now,
    )?;
    let app_reports = prune_table(
        sql,
        "app_report",
        "SELECT COUNT(*) AS n FROM app_report",
        &closed_reports("app_report"),
        batch,
        now,
    )?;
    let actions = prune_table(
        sql,
        "operator_action",
        &format!("SELECT COUNT(*) AS n FROM operator_action a WHERE {ACTION_MAY_GO}"),
        &format!(
            "SELECT a.seq AS seq, a.ended_at AS closed_at FROM operator_action a
              WHERE a.ended_at IS NOT NULL AND {ACTION_MAY_GO}
              ORDER BY a.ended_at, a.seq LIMIT ?"
        ),
        batch,
        now,
    )?;
    Ok(json!({
        "reports": reports.seqs.len(),
        "app_reports": app_reports.seqs.len(),
        "operator_actions": actions.seqs.len(),
        "early_reports": reports.early,
        "early_app_reports": app_reports.early,
        "early_operator_actions": actions.early,
    }))
}

/// The operator actions a pass may ever remove, once ended: not one on a person, nor one on a report, a room's or an
/// app's, still kept.
const ACTION_MAY_GO: &str = "a.subject_kind <> 'person'
    AND NOT (a.subject_kind = 'report' AND (EXISTS (SELECT 1 FROM report r WHERE r.id = a.subject)
                                         OR EXISTS (SELECT 1 FROM app_report r WHERE r.id = a.subject)))";

/// Test builds only: a `test_prune_unthrottled` table lets every reservation run a pass, so a test can try many passes
/// without an hour's clock between them. Other builds always throttle.
fn prune_unthrottled(sql: &SqlStorage) -> bool {
    #[cfg(feature = "failpoints")]
    {
        !rows(
            sql,
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_prune_unthrottled'",
            vec![],
        )
        .unwrap_or_default()
        .is_empty()
    }
    #[cfg(not(feature = "failpoints"))]
    {
        let _ = sql;
        false
    }
}

/// Removes what core decides from one table, given the count of its rows that may ever go and the query for its oldest
/// closed rows, and answers what went.
fn prune_table(
    sql: &SqlStorage,
    table: &str,
    count: &str,
    closed: &str,
    batch: i64,
    now: i64,
) -> R<Prune> {
    let total = rows(sql, count, vec![])?
        .first()
        .map_or(0, |row| int(&row["n"]));
    let candidates: Vec<Candidate> = rows(sql, closed, vec![batch.into()])?
        .iter()
        .map(|row| Candidate {
            seq: int(&row["seq"]),
            closure: Closure::Closed {
                at: int(&row["closed_at"]),
            },
        })
        .collect();
    let chosen = to_prune(
        u64::try_from(total).unwrap_or(0),
        &candidates,
        now,
        PRUNE_BATCH,
    );
    for seq in &chosen.seqs {
        exec(
            sql,
            &format!("DELETE FROM {table} WHERE seq = ?"),
            vec![(*seq).into()],
        )?;
    }
    Ok(chosen)
}

/// `reads` asked of the budget: a whole number from 1.
fn asked_reads(body: &Value) -> R<u32> {
    body["reads"]
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .filter(|n| *n >= 1)
        .ok_or_else(ApiError::invalid_argument)
}

/// `owner_key`, as a room's Rust makes it from its own row (`release_driver::read_owner_key`). One missing or of
/// another shape is refused: nothing is reserved for an owner that can't be named.
fn asked_owner(body: &Value) -> R<&str> {
    body["owner_key"]
        .as_str()
        .filter(|key| is_read_owner_key(key))
        .ok_or_else(ApiError::invalid_argument)
}

/// Reservations as `(reserved_at, reads)`.
type Held = Vec<(i64, u32)>;

/// Every reservation as `(reserved_at, reads)`: those charged to `owner`, and all of them. A reservation with no owner
/// on record, made before the share, counts in the total only, and is gone within its hour.
fn held_reads(sql: &SqlStorage, owner: &str) -> R<(Held, Held)> {
    let pairs = |found: Vec<Value>| -> Held {
        found
            .iter()
            .map(|row| {
                (
                    int(&row["reserved_at"]),
                    u32::try_from(int(&row["reads"])).unwrap_or(u32::MAX),
                )
            })
            .collect()
    };
    let by_owner = rows(
        sql,
        "SELECT r.reserved_at, r.reads FROM release_reads r JOIN release_read_owner o ON o.release_id = r.release_id
           WHERE o.owner_key = ?",
        vec![owner.into()],
    )?;
    let all = rows(sql, "SELECT reserved_at, reads FROM release_reads", vec![])?;
    Ok((pairs(by_owner), pairs(all)))
}

/// The read share's question: `{ owner_key, reads }` answers `{ fits: true }` when `reads` would fit the owner's share
/// and the deployment's hour now, or `{ fits: false, retry_at }`, as [`reserve_reads`] would. **It writes nothing,
/// and its answer authorizes nothing:** a room asks it only to wait as `queued`, sparing an attempt; the reservation
/// decides again in its own transaction.
fn share_question(sql: &SqlStorage, body: &Value, now: i64) -> R<Value> {
    let reads = asked_reads(body)?;
    let owner = asked_owner(body)?;
    let (by_owner, all) = held_reads(sql, owner)?;
    Ok(match read_share_wait(&by_owner, &all, reads, now) {
        Ok(()) => json!({ "fits": true }),
        Err(retry_at) => json!({ "fits": false, "retry_at": retry_at }),
    })
}

impl DurableObject for Moderation {
    fn new(state: State, env: Env) -> Self {
        Self {
            state,
            env,
            last_prune: Cell::new(None),
            #[cfg(feature = "failpoints")]
            test_alarm_turn: futures_util::lock::Mutex::new(()),
        }
    }

    /// The object's only job on an alarm: making the provider's stop key match the stop.
    async fn alarm(&self) -> Result<Response> {
        #[cfg(feature = "failpoints")]
        let _turn = self.test_alarm_turn.lock().await;
        crate::operator_alerts::enter(&self.state, &self.env);
        let sql = self.state.storage().sql();
        let applied = match exec(&sql, content_stop::SCHEMA, vec![]) {
            Ok(()) => content_stop::apply(&sql, &self.env).await,
            Err(error) => Err(error),
        };
        if let Err(error) = applied {
            console_error!(
                "content stop: the key wasn't applied: code={}",
                error.code().unwrap_or("internal_error")
            );
        }
        if let Err(error) = self.arm(&sql).await {
            console_error!(
                "content stop: couldn't set the next alarm: code={}",
                error.code().unwrap_or("internal_error")
            );
        }
        Response::ok("ok")
    }

    async fn fetch(&self, req: Request) -> Result<Response> {
        crate::operator_alerts::enter(&self.state, &self.env);
        match self.dispatch(req).await {
            Ok(value) => Response::from_json(&value),
            Err(error) => error.into_response(),
        }
    }
}

/// Test builds only: a test can lose the answer to an operator's action after it was carried out, as a dropped connection
/// would, by naming its subject in D1's `test_lose_operator_answer` table.
#[cfg(feature = "failpoints")]
async fn lose_answer<T>(env: &Env, subject: &str, answered: R<T>) -> R<T> {
    let Ok(db) = env.d1("DB") else {
        return answered;
    };
    let exists = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_lose_operator_answer'")
        .first::<Value>(None)
        .await;
    if !matches!(exists, Ok(Some(_))) {
        return answered;
    }
    let Ok(named) = db
        .prepare("SELECT subject FROM test_lose_operator_answer WHERE subject = ?")
        .bind(&[subject.into()])
    else {
        return answered;
    };
    if matches!(named.first::<Value>(None).await, Ok(Some(_))) {
        return Err(ApiError::internal("test: answer lost"));
    }
    answered
}

/// `POST /v1/moderation/repositories/{workspace}/recheck`: an operator asks a room to read its repository's protections
/// back again (M5 step 7b). `podster_policy` decides who may ask, and `podster_core` what the read-back does: a link
/// that was `degraded` becomes `ready` only if it is exactly right. Nothing recovers by itself, because rules that
/// changed mean someone with admin rights touched the repository. Answers the link's status and, if still degraded, the
/// reason. It needs an idempotency key, and is recorded as the operator's action.
pub async fn recheck_repository(
    env: &Env,
    caller: &Caller,
    workspace: &str,
    key: Option<String>,
) -> R<Response> {
    // Switched off, this is a route that doesn't exist, for everyone: before who is asking, the key or the room.
    if !crate::workspace::managed_switch_on(env, workspace).await? {
        return Err(ApiError::not_found());
    }
    let kind = if caller.kind == "person" {
        podster_policy::PrincipalKind::Person
    } else {
        podster_policy::PrincipalKind::Agent
    };
    let operator = require_operator(env, caller).is_ok();
    if podster_policy::repositories::authorize_recheck(kind, operator).is_err() {
        return Err(ApiError::not_allowed());
    }
    let key = key
        .filter(|key| !key.is_empty() && key.len() <= 200)
        .ok_or_else(ApiError::idempotency_required)?;
    if !valid_id(workspace) {
        return Err(ApiError::workspace_not_found());
    }
    let stub = env
        .durable_object("WORKSPACE")?
        .id_from_name(workspace)?
        .get_stub()?;
    let response = forward(
        stub,
        crate::workspace::INTERNAL_REPOSITORY_RECHECK,
        "",
        Headers::new(),
        Method::Post,
        Some(json!({ "operator": caller.id, "key": key }).to_string()),
    )
    .await?;
    if response.status_code() == 200 {
        record_operator_action(
            env,
            &caller.id,
            "workspace",
            workspace,
            "repository_recheck",
        )
        .await;
    }
    Ok(response)
}

/// A Podster operator restores a room its owner deleted, within its 7 days (decision 276). Operators only: a person in the
/// configured list, never an agent, and never by any place in the room. The room is asked first whether it may be
/// restored, and which organization holds it; the operator's intent is written to the operators' record; then that
/// organization's room slot is taken back, refusing `limit_exceeded` when it has none free; then the room restores itself,
/// archived and private, in one transaction, recording the act as Podster's (decision 158). The slot is given back after a
/// restore that didn't succeed, refused or with no answer, only if this call took it and the room is still deleted, so a
/// restore that won a race keeps its slot. The operator's retry with the same key gets the first answer.
///
/// `unchecked_org` is test builds' only: a call that skips the first question, as one that asked before another restore
/// committed would have.
pub async fn restore_room(
    env: &Env,
    caller: &Caller,
    workspace: &str,
    key: Option<String>,
    unchecked_org: Option<String>,
) -> R<Response> {
    require_operator(env, caller)?;
    let key = key
        .filter(|key| !key.is_empty() && key.len() <= 200)
        .ok_or_else(ApiError::idempotency_required)?;
    if !valid_id(workspace) {
        return Err(ApiError::workspace_not_found());
    }
    let room = || -> R<Stub> {
        Ok(env
            .durable_object("WORKSPACE")?
            .id_from_name(workspace)?
            .get_stub()?)
    };
    let ask = |body: Value, path: &'static str| {
        let stub = room();
        async move {
            forward(
                stub?,
                path,
                "",
                Headers::new(),
                Method::Post,
                Some(body.to_string()),
            )
            .await
        }
    };
    let body = json!({ "operator": caller.id, "key": key });
    let org = match unchecked_org.filter(|_| cfg!(feature = "failpoints")) {
        Some(org) => org,
        None => {
            let mut checked =
                ask(body.clone(), crate::workspace::INTERNAL_ROOM_RESTORE_CHECK).await?;
            if checked.status_code() != 200 {
                return Ok(checked);
            }
            let answer: Value = checked.json().await?;
            if !answer["replay"].is_null() {
                return Ok(Response::from_json(&answer["replay"])?);
            }
            answer["org"].as_str().unwrap_or_default().to_string()
        }
    };
    let seq = begin(
        env,
        &caller.id,
        "workspace",
        workspace,
        "workspace_restore",
        Reason::Other,
    )
    .await?;
    // A room of a deleted organization stays deleted until the organization is restored (decision 278).
    let org_deleted = if org.is_empty() {
        Ok(false)
    } else {
        crate::org_delete::is_deleted(env, &org).await
    };
    match org_deleted {
        Ok(false) => {}
        Ok(true) => {
            finish(env, seq, "organization_deleted").await;
            return Err(ApiError::api(409, "organization_deleted"));
        }
        Err(error) => {
            finish(env, seq, "internal_error").await;
            return Err(error);
        }
    }
    let counted = crate::room_limit_applies(&org);
    let newly_reserved = if counted {
        match principal::reserve_org_room(env, &org, workspace).await {
            Ok(newly) => newly,
            Err(refusal) => {
                finish(env, seq, refusal.code().unwrap_or("internal_error")).await;
                return Err(refusal);
            }
        }
    } else {
        false
    };
    // The room's answer, read whole, so the operators' record can carry a refusal's own code.
    let restored = match ask(body, crate::workspace::INTERNAL_ROOM_RESTORE).await {
        Ok(mut response) => {
            let status = response.status_code();
            response
                .json::<Value>()
                .await
                .map(|answer| (status, answer))
                .map_err(ApiError::from)
        }
        Err(error) => Err(error),
    };
    let status = restored.as_ref().map_or(500, |(status, _)| *status);
    if status != 200 && newly_reserved {
        // Only a room still deleted gives the slot back: if another restore committed meanwhile, the slot is its.
        let still_deleted = match ask(
            json!({ "probe": true }),
            crate::workspace::INTERNAL_ROOM_RESTORE_CHECK,
        )
        .await
        {
            Ok(mut probe) if probe.status_code() == 200 => probe
                .json::<Value>()
                .await
                .is_ok_and(|answer| answer["deleted"] == Value::Bool(true)),
            _ => false,
        };
        if still_deleted {
            if let Err(error) = principal::release_org_room(env, &org, workspace).await {
                console_error!("couldn't give back a room slot: {:?}", error.code());
            }
        }
    }
    let outcome = match &restored {
        Ok((200, _)) => "done".to_string(),
        Ok((_, answer)) => answer["error"]["code"]
            .as_str()
            .unwrap_or("refused")
            .to_string(),
        Err(_) => "unknown".to_string(),
    };
    finish(env, seq, &outcome).await;
    if outcome == "done" {
        // Off the operators' list of deleted rooms (issue 892, ruling 93), with a tombstone so the room's alarm can't list it
        // again from a note sent before this restore. A read model: a removal that is lost leaves the room listed until its
        // 7 days end or its erasure, and a restore asked from it then answers `invalid_transition`.
        if let Err(error) = principal::deleted_rooms::call(
            env,
            principal::deleted_rooms::FORGET,
            &json!({ "workspace_id": workspace, "restored": true }),
        )
        .await
        {
            console_error!(
                "{}",
                json!({ "at": "deleted_rooms.forget_failed", "ws": workspace, "code": error.code() })
            );
        }
    }
    let (status, answer) = restored?;
    Ok(Response::from_json(&answer)?.with_status(status))
}

/// `GET /v1/moderation/deleted-workspaces` (`listDeletedWorkspaces`; issue 892, the architect's ruling 93): the rooms their
/// owners deleted that are still inside their 7 days, the most recently deleted first, at most 200, each by its ID, when
/// it was deleted and until when it may be restored. Operators only, everyone else `not_allowed`. A read model that
/// authorizes nothing: a restore asks the room itself. Never a name, an owner, an organization or anything the room held.
pub async fn list_deleted_rooms(env: &Env, caller: &Caller) -> R<Response> {
    require_operator(env, caller)?;
    let listed =
        principal::deleted_rooms::call(env, principal::deleted_rooms::LIST, &json!({})).await?;
    Ok(Response::from_json(
        &json!({ "workspaces": listed["workspaces"] }),
    )?)
}

/// `GET /v1/moderation/deleted-workspaces/owing` (`listOwingDeletedWorkspaces`; issue 892, the architect's ruling of
/// 2026-12-12): the rooms erased while their app's store or managed databases were still owed their deletion, the
/// longest owing first, at most 200, each `{ workspace_id, deleted_at, owed, oldest_owed_at }`. Operators only, everyone
/// else `not_allowed`, as every operators' route. IDs, counts and times only. A read model that authorizes nothing.
pub async fn list_owing_deleted_rooms(env: &Env, caller: &Caller) -> R<Response> {
    require_operator(env, caller)?;
    let listed =
        principal::deleted_rooms::call(env, principal::deleted_rooms::OWING_LIST, &json!({}))
            .await?;
    Ok(Response::from_json(
        &json!({ "workspaces": listed["workspaces"] }),
    )?)
}

/// Test builds only: each call of a reconcile pass counted in `test_reconcile_calls`, if a test made it, so a test can
/// show the scheduled handler calls this object only when a content provider is configured.
#[cfg(feature = "failpoints")]
fn test_count_reconcile_call(sql: &SqlStorage) -> R<()> {
    if !rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_reconcile_calls'",
        vec![],
    )?
    .is_empty()
    {
        exec(
            sql,
            "INSERT INTO test_reconcile_calls (x) VALUES (1)",
            vec![],
        )?;
    }
    Ok(())
}
