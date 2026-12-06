//! Specialist grants in a room, and the specialist a task runs as (slice 3 of issue 749, `docs/spec/RUNNER-DEEP-AGENTS.md`
//! sections 4 and 6, answers A3 and A5, and PR 912's design decisions).
//!
//! - **The grant** (`specialist_grant`, step 88): which of the specialists an agent advertises it may run in this room, one
//!   row a catalog ID, set by the room's owner or a human admin (`podster_policy::specialists::may_manage_specialists`)
//!   within what the agent advertises now (`podster_core::specialist_grants::decide_grant`). It ends with the agent's place.
//! - **The choice** (`task_specialist`, step 88): what a task offered to an agent runs as, a catalog ID or `auto`, set only
//!   by that offer and only by the same people. A task's choice is never changed while the agent holds it: assigning the
//!   same assignee again is refused, so changing it means unassigning and assigning again.
//! - **Revocation:** once the task's specialist is no longer granted, the assignee's accept and submit are refused with
//!   `specialist_revoked`. Nothing falls back to another specialist, to `auto` or to a plain run. Release and decline
//!   still work, so the task comes back.
//!
//! - **The record** (`task.specialist_ran`, step 94, slice 5, section 5 and answer A6): the assignee's submit or release
//!   may carry `specialists`, Runner's report of each specialist that ran, built from its gate's own observations. Each
//!   entry is checked against the task's assignment and the room's grant (`podster_core::specialist_grants::decide_record`)
//!   and refused whole with `specialist_record_invalid` otherwise, then recorded as one ID-only event with its codes and
//!   counts in `task_specialist_run`, in the command's transaction. It is a report: nothing reads it to decide anything.
//!
//! What the agent advertises lives on its Principal and is read from there before a command's transaction, as a fact; the
//! transaction decides on it with the room's current state. A specialist grants nothing: no row here is read by any
//! decision about what an agent may do in the room, only by these. Events carry IDs only, never the lists.
use super::*;
use podster_core::field_rules::FieldRule;
use podster_core::role_catalog::ROLE_CATALOG_IDS;
use podster_core::specialist_grants::{
    decide_assignment, decide_grant, decide_record, is_revoked, SpecialistMode, SpecialistOutcome,
    SpecialistRefusal, SpecialistRun, MAX_SPECIALIST_RUNS,
};
use podster_policy::specialists::{
    may_choose_specialist, may_manage_specialists, sees_task_specialist, SPECIALISTS_GRANTED,
    SPECIALIST_RAN,
};

/// Erased with a deleted room's content (`room_delete::erase_if_due`), in this order, before the core tables. Specialist grants and each task's choice (issue 749, slice 3): catalog IDs and principal IDs. The choice names a task,
/// so it goes before the task.
pub(super) const ERASED: &[&str] = &["specialist_grant", "task_specialist"];

fn refused(refusal: SpecialistRefusal) -> ApiError {
    // error-codes: type SpecialistRefusal
    ApiError::api(refusal.status(), refusal.code())
}

/// The room's grant to this principal, in catalog order.
fn granted(sql: &SqlStorage, principal: &str) -> R<Vec<String>> {
    let found = rows(
        sql,
        "SELECT catalog_id FROM specialist_grant WHERE principal_id = ?",
        vec![principal.into()],
    )?;
    let mut ids: Vec<String> = found
        .iter()
        .filter_map(|r| text(&r["catalog_id"]))
        .collect();
    // Catalog order, so every read and comparison sees the same list; an ID the catalog no longer offers goes last.
    let position = |id: &str| {
        ROLE_CATALOG_IDS
            .iter()
            .position(|known| *known == id)
            .unwrap_or(ROLE_CATALOG_IDS.len())
    };
    ids.sort_by_key(|id| position(id));
    Ok(ids)
}

/// Whether this agent holds a place in the room now.
fn holds_place(sql: &SqlStorage, agent: &str) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT 1 AS here FROM member WHERE principal_id = ? AND kind = 'agent' AND revoked_at IS NULL",
        vec![agent.into()],
    )?
    .is_empty())
}

/// Who may read and change an agent's specialists here: the room's owner or a human admin, and only for an agent that
/// holds a place in the room. Anyone else in the room is refused before anything about the agent is said.
pub(super) fn authorize(sql: &SqlStorage, caller: &Caller, agent: &str) -> R<()> {
    if !may_manage_specialists(caller) {
        return Err(ApiError::not_allowed());
    }
    if !crate::valid_id(agent) || !holds_place(sql, agent)? {
        return Err(ApiError::agent_not_found());
    }
    Ok(())
}

/// `GET members/{agent}/specialists`, after [`authorize`] and a read of what the agent advertises: `advertised` (catalog
/// order), `granted` (the room's grant, which can hold an ID no longer advertised, unusable until it is again) and `tasks`,
/// the agent's open tasks here that run as a specialist, each `{ task_id, specialist }`, so a change can say which run it
/// stops.
pub(super) fn read(sql: &SqlStorage, agent: &str, advertised: &[String]) -> R<Value> {
    let tasks: Vec<Value> = rows(
        sql,
        "SELECT s.task_id, s.specialist FROM task_specialist s JOIN task t ON t.id = s.task_id
           WHERE s.assignee_id = ?1 AND t.assignee_id = ?1 AND t.status NOT IN ('completed', 'canceled') ORDER BY t.seq",
        vec![agent.into()],
    )?
    .iter()
    .map(|r| json!({ "task_id": r["task_id"], "specialist": r["specialist"] }))
    .collect();
    Ok(json!({
        "agent_id": agent,
        "advertised": advertised,
        "granted": granted(sql, agent)?,
        "tasks": tasks,
    }))
}

/// `PUT members/{agent}/specialists { specialists: [catalog_id...] }`, in the room's transaction, with what the agent
/// advertised when it was read just before. It replaces the whole grant. A change writes an audit entry and records
/// [`SPECIALISTS_GRANTED`], IDs only, which the agent's inbox carries to its organization's admins; saving the same list
/// changes nothing. Answers as [`read`].
pub(super) fn handle_set(
    sql: &SqlStorage,
    caller: &Caller,
    agent: &str,
    body: &Value,
    advertised: &[String],
    now: i64,
) -> R<Value> {
    authorize(sql, caller, agent)?;
    let fields = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    if fields.keys().any(|k| k != "specialists") {
        return Err(ApiError::invalid_argument());
    }
    let requested: Vec<&str> = fields
        .get("specialists")
        .and_then(Value::as_array)
        .ok_or_else(ApiError::invalid_argument)?
        .iter()
        .map(|v| v.as_str().ok_or_else(ApiError::invalid_argument))
        .collect::<R<_>>()?;
    let current = granted(sql, agent)?;
    let list = decide_grant(&requested, advertised, &current).map_err(refused)?;
    if list != current {
        exec(
            sql,
            "DELETE FROM specialist_grant WHERE principal_id = ?",
            vec![agent.into()],
        )?;
        for id in &list {
            exec(
                sql,
                "INSERT INTO specialist_grant (principal_id, catalog_id, granted_by, granted_at) VALUES (?, ?, ?, ?)",
                vec![agent.into(), id.as_str().into(), caller.id.as_str().into(), now.into()],
            )?;
        }
        audit(
            sql,
            caller,
            "specialists.granted",
            agent,
            Some(json!(current).to_string()),
            Some(json!(list).to_string()),
            now,
        )?;
        store::record_event_about(
            sql,
            SPECIALISTS_GRANTED,
            &caller.id,
            Some(agent),
            None,
            &Transition::NONE,
            [agent.to_string()],
            now,
        )?;
    }
    read(sql, agent, advertised)
}

/// Ends a principal's grant, with its place in the room.
pub(super) fn end_for(sql: &SqlStorage, principal: &str) -> R<()> {
    exec(
        sql,
        "DELETE FROM specialist_grant WHERE principal_id = ?",
        vec![principal.into()],
    )
}

/// An assignment's `specialist`: absent or null for none, a string otherwise. Any other type is `invalid_argument`.
pub(super) fn choice(body: &Value) -> R<Option<String>> {
    field(body, "specialist")
}

/// Before an assignment's transaction: what its assignee advertises, read from its Principal, only when the assignment
/// names a specialist and the caller is one who may (the transaction refuses anyone else without it). A person advertises
/// nothing. `None` when it isn't read or the read fails, which refuses a named specialist.
pub(super) async fn advertised_for_assign(
    env: &Env,
    caller: &Caller,
    verb: &str,
    body: &Value,
) -> Option<Vec<String>> {
    if verb != "assign" || !may_choose_specialist(caller) {
        return None;
    }
    choice(body).ok().flatten()?;
    let assignee = body["assignee"].as_str().filter(|id| crate::valid_id(id))?;
    if !assignee.starts_with(crate::AGENT_ID_PREFIX) {
        return Some(vec![]);
    }
    principal::advertised_specialists(env, assignee).await.ok()
}

/// Decides an assignment's specialist before the offer is made: only the room's owner or a human admin may name one, and
/// it must be advertised (`advertised`, read from the assignee's Principal before the transaction; `None` when nothing was
/// read, which refuses) and granted, or `auto` with something both. `None` is a plain run, open to anyone who may assign.
pub(super) fn decide_choice(
    sql: &SqlStorage,
    caller: &Caller,
    assignee: &str,
    chosen: Option<&str>,
    advertised: Option<&[String]>,
) -> R<Option<String>> {
    if chosen.is_none() {
        return Ok(None);
    }
    if !may_choose_specialist(caller) {
        return Err(ApiError::not_allowed());
    }
    let advertised =
        advertised.ok_or_else(|| ApiError::internal("advertised specialists not read"))?;
    decide_assignment(chosen, advertised, &granted(sql, assignee)?).map_err(refused)
}

/// Records what the task now offered to `assignee` runs as, replacing whatever an earlier offer chose.
pub(super) fn record_choice(
    sql: &SqlStorage,
    task_id: &str,
    assignee: &str,
    chosen: Option<&str>,
    actor: &str,
    now: i64,
) -> R<()> {
    exec(
        sql,
        "DELETE FROM task_specialist WHERE task_id = ?",
        vec![task_id.into()],
    )?;
    if let Some(chosen) = chosen {
        exec(
            sql,
            "INSERT INTO task_specialist (task_id, assignee_id, specialist, set_by, set_at) VALUES (?, ?, ?, ?, ?)",
            vec![task_id.into(), assignee.into(), chosen.into(), actor.into(), now.into()],
        )?;
    }
    Ok(())
}

/// What the task runs as for its current assignee, or `None`. A row left from an earlier assignee says nothing.
fn of_task(sql: &SqlStorage, task: &Task) -> R<Option<String>> {
    let Some(assignee) = &task.assignee else {
        return Ok(None);
    };
    Ok(rows(
        sql,
        "SELECT specialist FROM task_specialist WHERE task_id = ? AND assignee_id = ?",
        vec![task.id.as_str().into(), assignee.as_str().into()],
    )?
    .first()
    .and_then(|r| text(&r["specialist"])))
}

/// Refuses the assignee's accept or submit on a task whose specialist is no longer granted, with `specialist_revoked`.
/// Release and decline go on, so the task comes back, and nothing falls back to another way of running it.
pub(super) fn require_not_revoked(sql: &SqlStorage, task: &Task, action: TaskAction) -> R<()> {
    if !matches!(action, TaskAction::Accept | TaskAction::Submit) {
        return Ok(());
    }
    let (Some(assignee), Some(specialist)) = (&task.assignee, of_task(sql, task)?) else {
        return Ok(());
    };
    if is_revoked(&specialist, &granted(sql, assignee)?) {
        return Err(refused(SpecialistRefusal::Revoked));
    }
    Ok(())
}

/// A task read with, for its assignee agent only and only when it runs as a specialist, `task.specialist` (a catalog ID or
/// `auto`) and
/// `task.granted_specialists`, the room's grant to it now, which `auto` chooses among with what it advertises. Nobody else's
/// read carries either.
pub(super) fn with_task(sql: &SqlStorage, caller: &Caller, mut read: Value) -> R<Value> {
    let Some(task) = load_task(sql, read["task"]["id"].as_str().unwrap_or_default())? else {
        return Ok(read);
    };
    if !sees_task_specialist(caller, &task) {
        return Ok(read);
    }
    // A plain run reads exactly as before this slice, the same record everyone else reads.
    if let Some(specialist) = of_task(sql, &task)? {
        read["task"]["specialist"] = json!(specialist);
        read["task"]["granted_specialists"] = json!(granted(sql, &caller.id)?);
    }
    Ok(read)
}

// ---- The record of the specialists that ran (slice 5) ----

/// The keys one entry of `specialists` has, all required.
const RUN_KEYS: [&str; 6] = [
    "catalog_id",
    "mode",
    "seq",
    "outcome",
    "tool_calls",
    "refusals",
];

/// A submit's or release's `specialists`: absent, null or empty for none. Anything not exactly a list of entries with
/// the six keys, a catalog-ID-shaped string, a known mode and outcome and whole numbers is `invalid_argument` naming the
/// field and never what was sent.
pub(super) fn record_of(body: &Value) -> R<Vec<SpecialistRun>> {
    let wrong = || ApiError::invalid_field("specialists", FieldRule::WrongType);
    let items = match body.get("specialists") {
        None | Some(Value::Null) => return Ok(vec![]),
        Some(Value::Array(items)) => items,
        Some(_) => return Err(wrong()),
    };
    if items.len() > MAX_SPECIALIST_RUNS {
        return Err(ApiError::invalid_argument());
    }
    let number = |v: &Value| v.as_u64().and_then(|n| u32::try_from(n).ok());
    items
        .iter()
        .map(|item| {
            let fields = item.as_object().ok_or_else(wrong)?;
            if fields.len() != RUN_KEYS.len()
                || fields.keys().any(|k| !RUN_KEYS.contains(&k.as_str()))
            {
                return Err(wrong());
            }
            let catalog_id = fields["catalog_id"]
                .as_str()
                .filter(|id| is_catalog_shaped(id))
                .ok_or_else(wrong)?;
            Ok(SpecialistRun {
                catalog_id: catalog_id.to_string(),
                mode: fields["mode"]
                    .as_str()
                    .and_then(SpecialistMode::parse)
                    .ok_or_else(wrong)?,
                seq: number(&fields["seq"]).ok_or_else(wrong)?,
                outcome: fields["outcome"]
                    .as_str()
                    .and_then(SpecialistOutcome::parse)
                    .ok_or_else(wrong)?,
                tool_calls: number(&fields["tool_calls"]).ok_or_else(wrong)?,
                refusals: number(&fields["refusals"]).ok_or_else(wrong)?,
            })
        })
        .collect()
}

/// The shape the room's tables hold a catalog ID in: 2 to 48 of `a-z`, `0-9` and `_`, starting with a letter.
fn is_catalog_shaped(id: &str) -> bool {
    (2..=48).contains(&id.len())
        && id.starts_with(|c: char| c.is_ascii_lowercase())
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

/// Before the submit's or release's decision: the record against what the task runs as for its assignee, what the room
/// grants that assignee now, and, for an Auto record that says a specialist lost its grant, what the room granted it at
/// any time since the task was offered to it. Refused whole, so nothing of a record that doesn't hold is kept.
pub(super) fn check_record(sql: &SqlStorage, task: &Task, record: &[SpecialistRun]) -> R<()> {
    if record.is_empty() {
        return Ok(());
    }
    let assigned = of_task(sql, task)?;
    let (granted, since) = match &task.assignee {
        Some(assignee) => {
            let now = granted(sql, assignee)?;
            let revoked = record
                .iter()
                .any(|r| r.mode == SpecialistMode::Auto && r.outcome == SpecialistOutcome::Revoked);
            let since = if revoked {
                granted_since_offer(sql, task, assignee, &now)?
            } else {
                now.clone()
            };
            (now, since)
        }
        None => (vec![], vec![]),
    };
    decide_record(assigned.as_deref(), &granted, &since, record).map_err(refused)
}

/// Every specialist the room granted `assignee` at any time since `task` was offered to it: what it grants now, and each
/// catalog ID a grant change since the offer took away, read from that change's audit entry (`specialists.granted`,
/// whose prior list [`handle_set`] writes). A grant removed before the offer isn't in it. The audit entry is read only to
/// check a report's wording (945 review, L1): nothing about what the agent may do reads it.
fn granted_since_offer(
    sql: &SqlStorage,
    task: &Task,
    assignee: &str,
    now: &[String],
) -> R<Vec<String>> {
    let mut ids = now.to_vec();
    let offered = rows(
        sql,
        "SELECT set_at FROM task_specialist WHERE task_id = ? AND assignee_id = ?",
        vec![task.id.as_str().into(), assignee.into()],
    )?
    .first()
    .and_then(|r| r["set_at"].as_i64());
    let Some(offered) = offered else {
        return Ok(ids);
    };
    let removed = rows(
        sql,
        "SELECT DISTINCT j.value AS id FROM audit_event a,
           json_each(CASE WHEN json_valid(a.prior_json) THEN a.prior_json ELSE '[]' END) j
           WHERE a.action = 'specialists.granted' AND a.target_id = ? AND a.created_at >= ?",
        vec![assignee.into(), offered.into()],
    )?;
    for id in removed.iter().filter_map(|r| text(&r["id"])) {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    Ok(ids)
}

/// Records each entry as its own `task.specialist_ran` event, the assignee as actor, at the task version the command
/// made, and its codes and counts beside it. To nobody's inbox: the task's history and the room's activity show it to
/// whoever may see the task.
pub(super) fn record_runs(
    sql: &SqlStorage,
    actor: &str,
    task_id: &str,
    task_version: u64,
    record: &[SpecialistRun],
    now: i64,
) -> R<()> {
    for run in record {
        let event_id = store::record_event_with_id(
            sql,
            SPECIALIST_RAN,
            actor,
            None,
            Some(task_id),
            &Transition {
                task_version: Some(task_version),
                ..Transition::NONE
            },
            Vec::<String>::new(),
            now,
        )?;
        exec(
            sql,
            "INSERT INTO task_specialist_run (event_id, catalog_id, mode, seq, outcome, tool_calls, refusals) VALUES (?, ?, ?, ?, ?, ?, ?)",
            vec![
                event_id.as_str().into(),
                run.catalog_id.as_str().into(),
                run.mode.code().into(),
                i64::from(run.seq).into(),
                run.outcome.code().into(),
                i64::from(run.tool_calls).into(),
                i64::from(run.refusals).into(),
            ],
        )?;
    }
    Ok(())
}

/// Adds what a `task.specialist_ran` event says to its entry, for a read that already decided the viewer may see it:
/// `specialist_run`, `{ catalog_id, mode, seq, outcome, tool_calls, refusals }`. Any other event is left as it was.
pub(super) fn describe_event(sql: &SqlStorage, kind: &str, entry: &mut Value) -> R<()> {
    if kind != SPECIALIST_RAN {
        return Ok(());
    }
    let id = entry["id"].as_str().unwrap_or_default().to_string();
    entry["specialist_run"] = rows(
        sql,
        "SELECT catalog_id, mode, seq, outcome, tool_calls, refusals FROM task_specialist_run WHERE event_id = ?",
        vec![id.into()],
    )?
    .into_iter()
    .next()
    .unwrap_or(Value::Null);
    Ok(())
}
