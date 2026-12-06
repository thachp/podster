//! A room's cycles (`docs/spec/CYCLES.md`): named, dated boxes of work, behind the room's own switch. Policy decides who, core
//! decides what, and this reads the rows, writes what core decided and records the event, in the command's transaction.
//!
//! Cycles are planning information. Nothing here wakes anyone, writes an outbox row or an inbox entry, moves `task.version` or
//! the plan's revision, or gates any lifecycle command. While the switch is off, reads leave cycles out and every cycle write
//! answers `cycles_off`, and every row stays (the architect's ruling 2 of 2026-11-29). Names and goals are content, never
//! instructions or permissions, and events carry IDs only.
use super::*;
use podster_core::baseline::CalendarDate;
use podster_core::cycles::{
    check_new, check_version, clean_goal, clean_name, decide_dates, decide_end, is_unsettled,
    parse_date, parse_ending, state, CycleDates, CycleError, Target, Unfinished, ID_PREFIX,
};
use podster_core::CoreError;
use podster_policy::cycles::{
    counts_whole_room, may_manage_cycles, may_switch_cycles, shows_with_cycles, CYCLES_CHANGED,
    CYCLE_CREATED, CYCLE_ENDED, CYCLE_EVENTS, CYCLE_UPDATED, TASK_CYCLE_CHANGED,
};
use std::collections::HashMap;
use wasm_bindgen::JsCast;

/// Erased with a deleted room's content (`room_delete::erase_if_due`), in this order, before the core tables. A room's cycles (CYCLES.md, section 2.1): each task's first, since it names a cycle and a task.
pub(super) const ERASED: &[&str] = &["task_cycle_change", "task_cycle", "cycle", "cycle_settings"];

const UNFINISHED: &str = "('open', 'offered', 'accepted', 'submitted')";

/// `listTasks`'s `cycle`, three bindings of the same value: a cycle's ID, `none` for No cycle, or null for every task.
pub(super) const TASK_FILTER: &str = " AND (? IS NULL OR (? = 'none' AND NOT EXISTS (SELECT 1 FROM task_cycle c WHERE c.task_id = task.id)) OR EXISTS (SELECT 1 FROM task_cycle c WHERE c.task_id = task.id AND c.cycle_id = ?))";

fn cycles_off() -> ApiError {
    ApiError::api(409, "cycles_off")
}

fn cycle_not_found() -> ApiError {
    ApiError::api(404, "cycle_not_found")
}

/// Whether the room has cycles on. A room with no row has them off.
pub(super) fn enabled(sql: &SqlStorage) -> R<bool> {
    Ok(rows(sql, "SELECT enabled FROM cycle_settings", vec![])?
        .first()
        .is_some_and(|row| int(&row["enabled"]) == 1))
}

fn require_on(sql: &SqlStorage) -> R<()> {
    if enabled(sql)? {
        Ok(())
    } else {
        Err(cycles_off())
    }
}

/// The SQL that leaves cycle events out of a page while cycles are off, so a page isn't left short by rows the policy drops.
pub(super) fn hidden_events_sql() -> String {
    let kinds = CYCLE_EVENTS.map(|kind| format!("'{kind}'")).join(", ");
    format!(" AND type NOT IN ({kinds})")
}

/// Whether an event may be shown with the room's switch as it is.
pub(super) fn shows(kind: &str, cycles_on: bool) -> bool {
    shows_with_cycles(kind, cycles_on)
}

/// A cycle row, with its dates as core reads them.
struct Stored {
    row: Value,
    dates: CycleDates,
    ended: bool,
}

fn stored(row: Value) -> R<Stored> {
    let date = |column: &str| {
        row[column]
            .as_str()
            .and_then(CalendarDate::parse)
            .ok_or_else(|| ApiError::internal("cycle row without a date"))
    };
    let dates = CycleDates {
        id: text(&row["id"]).unwrap_or_default(),
        start: date("start_date")?,
        end: date("end_date")?,
    };
    let ended = !row["ended_at"].is_null();
    Ok(Stored { row, dates, ended })
}

/// Every cycle in the room, oldest start first. The room holds at most `MAX_CYCLES`.
fn all(sql: &SqlStorage) -> R<Vec<Stored>> {
    rows(sql, "SELECT * FROM cycle ORDER BY start_date, id", vec![])?
        .into_iter()
        .map(stored)
        .collect()
}

fn one(sql: &SqlStorage, id: &str) -> R<Stored> {
    require_id(id)?;
    let found = rows(sql, "SELECT * FROM cycle WHERE id = ?", vec![id.into()])?;
    stored(found.into_iter().next().ok_or_else(cycle_not_found)?)
}

/// A refusal from core as its stable code. An overlap names the cycle it clashes with, by ID and dates, never its name.
fn refused(error: CycleError, held: &[Stored]) -> ApiError {
    match error {
        CycleError::InvalidArgument(_) => ApiError::invalid_argument(),
        CycleError::InvalidTransition => ApiError::from_core(&CoreError::InvalidTransition),
        CycleError::VersionConflict => ApiError::from_core(&CoreError::VersionConflict),
        CycleError::LimitExceeded => ApiError::limit_exceeded(),
        CycleError::Overlap(id) => {
            let clash = held.iter().find(|c| c.dates.id == id);
            ApiError::api(409, "cycle_overlap").with_details(json!({
                "cycle_id": id,
                "start_date": clash.map(|c| c.dates.start.to_string()),
                "end_date": clash.map(|c| c.dates.end.to_string()),
            }))
        }
    }
}

/// The date in `timezone` at `now`, from the runtime's timezone database, or `None` if it can't say.
fn local_date(timezone: &str, now: i64) -> Option<CalendarDate> {
    let options = js_sys::Object::new();
    for (key, value) in [
        ("timeZone", timezone),
        ("year", "numeric"),
        ("month", "2-digit"),
        ("day", "2-digit"),
    ] {
        js_sys::Reflect::set(&options, &key.into(), &value.into()).ok()?;
    }
    let intl = js_sys::Reflect::get(&js_sys::global(), &"Intl".into()).ok()?;
    let constructor: js_sys::Function = js_sys::Reflect::get(&intl, &"DateTimeFormat".into())
        .ok()?
        .dyn_into()
        .ok()?;
    let arguments = js_sys::Array::new();
    arguments.push(&"en-US".into());
    arguments.push(&options);
    let format = js_sys::Reflect::construct(&constructor, &arguments).ok()?;
    let to_parts: js_sys::Function = js_sys::Reflect::get(&format, &"formatToParts".into())
        .ok()?
        .dyn_into()
        .ok()?;
    let moment = js_sys::Date::new(&JsValue::from_f64(now as f64));
    let parts: js_sys::Array = to_parts.call1(&format, &moment).ok()?.dyn_into().ok()?;
    let mut found: HashMap<String, String> = HashMap::new();
    for part in parts.iter() {
        let kind = js_sys::Reflect::get(&part, &"type".into())
            .ok()?
            .as_string()?;
        let value = js_sys::Reflect::get(&part, &"value".into())
            .ok()?
            .as_string()?;
        found.insert(kind, value);
    }
    CalendarDate::parse(&format!(
        "{}-{}-{}",
        found.get("year")?,
        found.get("month")?,
        found.get("day")?
    ))
}

/// The room's today: the date in its planning timezone when it has one, UTC otherwise (ruling 6), with the zone it's in.
fn today(sql: &SqlStorage, now: i64) -> R<(CalendarDate, String)> {
    let zone = rows(sql, "SELECT plan_timezone FROM workspace", vec![])?
        .first()
        .and_then(|row| text(&row["plan_timezone"]));
    Ok(
        match zone.and_then(|z| local_date(&z, now).map(|d| (d, z))) {
            Some(found) => found,
            None => (CalendarDate::from_unix_ms(now), "UTC".to_string()),
        },
    )
}

/// Each cycle's tasks, completed and unfinished, counting only tasks this caller can see. Canceled tasks count in none.
fn counts(sql: &SqlStorage, caller: &Caller) -> R<HashMap<String, (i64, i64)>> {
    let found = if counts_whole_room(caller) {
        rows(sql, "SELECT c.cycle_id, t.status, count(*) AS n FROM task_cycle c JOIN task t ON t.id = c.task_id GROUP BY c.cycle_id, t.status", vec![])?
    } else {
        rows(sql, "SELECT c.cycle_id, t.status, count(*) AS n FROM task_cycle c JOIN task t ON t.id = c.task_id
            WHERE t.requester_id = ?1 OR t.assignee_id = ?1 OR t.reviewer_id = ?1 GROUP BY c.cycle_id, t.status", vec![caller.id.as_str().into()])?
    };
    let mut counted: HashMap<String, (i64, i64)> = HashMap::new();
    for row in &found {
        let Some(id) = text(&row["cycle_id"]) else {
            continue;
        };
        let entry = counted.entry(id).or_default();
        match row["status"].as_str().and_then(TaskStatus::from_name) {
            Some(TaskStatus::Completed) => entry.0 += int(&row["n"]),
            Some(TaskStatus::Canceled) | None => {}
            Some(_) => entry.1 += int(&row["n"]),
        }
    }
    Ok(counted)
}

fn cycle_json(cycle: &Stored, today: CalendarDate, counted: (i64, i64), whole: bool) -> Value {
    let (completed, unfinished) = counted;
    let now = state(&cycle.dates, cycle.ended, today);
    json!({
        "id": cycle.dates.id, "name": cycle.row["name"], "goal": cycle.row["goal"],
        "start_date": cycle.dates.start.to_string(), "end_date": cycle.dates.end.to_string(),
        "state": now.name(), "ended_at": cycle.row["ended_at"],
        // Only someone who sees the whole room is told a cycle is unsettled, since only they may end one.
        "unsettled": whole && is_unsettled(now, cycle.ended, unfinished),
        "version": cycle.row["version"],
        "counts": { "tasks": completed + unfinished, "completed": completed, "unfinished": unfinished },
    })
}

/// One cycle as the caller is told it, after a command.
fn answer(sql: &SqlStorage, caller: &Caller, id: &str, now: i64) -> R<Value> {
    let cycle = one(sql, id)?;
    let (today, _) = today(sql, now)?;
    let counted = counts(sql, caller)?.get(id).copied().unwrap_or_default();
    Ok(cycle_json(
        &cycle,
        today,
        counted,
        counts_whole_room(caller),
    ))
}

/// `getCycles`, for anyone in the room. While cycles are off it's `{ enabled: false }` and nothing else.
pub(super) fn read(sql: &SqlStorage, caller: &Caller, now: i64) -> R<Value> {
    if !enabled(sql)? {
        return Ok(json!({ "enabled": false }));
    }
    let (today, timezone) = today(sql, now)?;
    let whole = counts_whole_room(caller);
    let counted = counts(sql, caller)?;
    let cycles: Vec<Value> = all(sql)?
        .iter()
        .map(|c| {
            let of = counted.get(&c.dates.id).copied().unwrap_or_default();
            cycle_json(c, today, of, whole)
        })
        .collect();
    Ok(json!({
        "enabled": true, "today": today.to_string(), "timezone": timezone, "complete": whole,
        "can": { "manage": may_manage_cycles(caller), "switch": may_switch_cycles(caller) },
        "cycles": cycles,
    }))
}

/// Refuses a key the command doesn't take, so a misspelled field is never silently ignored.
fn only_keys(body: &Value, allowed: &[&str]) -> R<()> {
    let object = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    if object.keys().all(|key| allowed.contains(&key.as_str())) {
        Ok(())
    } else {
        Err(ApiError::invalid_argument())
    }
}

/// An optional string. Present, it must be a string.
fn string(body: &Value, name: &str) -> R<Option<String>> {
    match body.get(name) {
        None => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.clone())),
        Some(_) => Err(ApiError::invalid_argument()),
    }
}

fn required_string(body: &Value, name: &str) -> R<String> {
    string(body, name)?.ok_or_else(ApiError::invalid_argument)
}

fn cycle_version(body: &Value) -> R<i64> {
    body.get("version")
        .and_then(Value::as_i64)
        .ok_or_else(ApiError::invalid_argument)
}

fn invalid(error: CycleError) -> ApiError {
    refused(error, &[])
}

/// `setCycles`: the room's switch, for its owner or a human admin, people only (ruling 1). It moves `policy_version` and
/// writes an access-log row, as the review policy does, and records `workspace.cycles_changed` for everyone, notifying nobody
/// (ruling 9). Saving the value already there changes nothing. It touches no cycle and no task.
pub(super) fn handle_switch(sql: &SqlStorage, caller: &Caller, body: &Value, now: i64) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageRoom))?;
    require_policy_version(sql, body)?;
    only_keys(body, &["policy_version", "cycles"])?;
    let on = body
        .get("cycles")
        .and_then(Value::as_bool)
        .ok_or_else(ApiError::invalid_argument)?;
    let prior = enabled(sql)?;
    if prior != on {
        exec(sql, "INSERT INTO cycle_settings (singleton, enabled, changed_by, changed_at) VALUES (1, ?, ?, ?)
            ON CONFLICT (singleton) DO UPDATE SET enabled = excluded.enabled, changed_by = excluded.changed_by, changed_at = excluded.changed_at",
            vec![flag(on), caller.id.as_str().into(), now.into()])?;
        audit(
            sql,
            caller,
            CYCLES_CHANGED,
            "workspace",
            Some(json!({ "cycles": prior }).to_string()),
            Some(json!({ "cycles": on }).to_string()),
            now,
        )?;
        record_event(
            sql,
            CYCLES_CHANGED,
            &caller.id,
            None,
            &Transition::NONE,
            Vec::<String>::new(),
            now,
        )?;
    }
    let version = rows(sql, "SELECT policy_version FROM workspace", vec![])?
        .first()
        .map_or(0, |row| int(&row["policy_version"]));
    Ok(json!({ "cycles": on, "policy_version": version }))
}

/// `createCycle`: a new cycle that overlaps none, in a room under its limit, at version 1.
pub(super) fn handle_create(sql: &SqlStorage, caller: &Caller, body: &Value, now: i64) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageCycles))?;
    require_on(sql)?;
    only_keys(body, &["name", "goal", "start_date", "end_date"])?;
    let name = clean_name(&required_string(body, "name")?).map_err(invalid)?;
    let goal = clean_goal(&string(body, "goal")?.unwrap_or_default()).map_err(invalid)?;
    let start = parse_date(&required_string(body, "start_date")?, "start_date").map_err(invalid)?;
    let end = parse_date(&required_string(body, "end_date")?, "end_date").map_err(invalid)?;
    let held = all(sql)?;
    let dates: Vec<CycleDates> = held.iter().map(|c| c.dates.clone()).collect();
    check_new(start, end, &dates).map_err(|e| refused(e, &held))?;
    let id = format!("{ID_PREFIX}{}", uuid::Uuid::new_v4().simple());
    exec(sql, "INSERT INTO cycle (id, name, goal, start_date, end_date, version, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)", vec![
        id.as_str().into(), name.as_str().into(), goal.as_str().into(), start.to_string().as_str().into(), end.to_string().as_str().into(),
        caller.id.as_str().into(), now.into(), now.into(),
    ])?;
    // Nobody is told, because a cycle asks nothing of anyone.
    store::record_event_about(
        sql,
        CYCLE_CREATED,
        &caller.id,
        Some(&id),
        None,
        &Transition::NONE,
        Vec::<String>::new(),
        now,
    )?;
    answer(sql, caller, &id, now)
}

/// `updateCycle`: any of name, goal and dates, at the cycle's current `version`. An ended cycle keeps its dates.
pub(super) fn handle_update(
    sql: &SqlStorage,
    caller: &Caller,
    id: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageCycles))?;
    require_on(sql)?;
    only_keys(body, &["version", "name", "goal", "start_date", "end_date"])?;
    let version = cycle_version(body)?;
    let name = string(body, "name")?
        .map(|n| clean_name(&n))
        .transpose()
        .map_err(invalid)?;
    let goal = string(body, "goal")?
        .map(|g| clean_goal(&g))
        .transpose()
        .map_err(invalid)?;
    let start = string(body, "start_date")?
        .map(|d| parse_date(&d, "start_date"))
        .transpose()
        .map_err(invalid)?;
    let end = string(body, "end_date")?
        .map(|d| parse_date(&d, "end_date"))
        .transpose()
        .map_err(invalid)?;
    let cycle = one(sql, id)?;
    check_version(int(&cycle.row["version"]), version).map_err(invalid)?;
    let held = all(sql)?;
    let dates: Vec<CycleDates> = held.iter().map(|c| c.dates.clone()).collect();
    let (start, end) = decide_dates(&cycle.dates, cycle.ended, start, end, &dates)
        .map_err(|e| refused(e, &held))?;
    let name = name.unwrap_or_else(|| text(&cycle.row["name"]).unwrap_or_default());
    let goal = goal.unwrap_or_else(|| text(&cycle.row["goal"]).unwrap_or_default());
    let unchanged = cycle.row["name"].as_str() == Some(name.as_str())
        && cycle.row["goal"].as_str() == Some(goal.as_str())
        && (start, end) == (cycle.dates.start, cycle.dates.end);
    // Saving what's already there changes nothing, so it can't make someone else's edit conflict.
    if unchanged {
        return answer(sql, caller, id, now);
    }
    exec(sql, "UPDATE cycle SET name = ?, goal = ?, start_date = ?, end_date = ?, version = version + 1, updated_at = ? WHERE id = ?", vec![
        name.as_str().into(), goal.as_str().into(), start.to_string().as_str().into(), end.to_string().as_str().into(), now.into(), id.into(),
    ])?;
    store::record_event_about(
        sql,
        CYCLE_UPDATED,
        &caller.id,
        Some(id),
        None,
        &Transition::NONE,
        Vec::<String>::new(),
        now,
    )?;
    answer(sql, caller, id, now)
}

/// Replaces a task's cycle, `None` for No cycle, recording the per-task change. Answers whether anything changed. `event` is
/// false for an ending, which records one `cycle.ended` however many tasks it moves.
fn place(
    sql: &SqlStorage,
    actor: &str,
    task_id: &str,
    wanted: Option<&str>,
    via: &str,
    event: bool,
    now: i64,
) -> R<bool> {
    let old = rows(
        sql,
        "SELECT cycle_id FROM task_cycle WHERE task_id = ?",
        vec![task_id.into()],
    )?
    .first()
    .and_then(|row| text(&row["cycle_id"]));
    if old.as_deref() == wanted {
        return Ok(false);
    }
    match wanted {
        Some(cycle) => exec(sql, "INSERT INTO task_cycle (task_id, cycle_id, set_by, set_at) VALUES (?, ?, ?, ?)
            ON CONFLICT (task_id) DO UPDATE SET cycle_id = excluded.cycle_id, set_by = excluded.set_by, set_at = excluded.set_at",
            vec![task_id.into(), cycle.into(), actor.into(), now.into()])?,
        None => exec(sql, "DELETE FROM task_cycle WHERE task_id = ?", vec![task_id.into()])?,
    }
    exec(sql, "INSERT INTO task_cycle_change (task_id, actor_id, old_cycle_id, new_cycle_id, via, created_at) VALUES (?, ?, ?, ?, ?, ?)", vec![
        task_id.into(), actor.into(), opt(&old), wanted.map_or(V::Null, V::from), via.into(), now.into(),
    ])?;
    if event {
        store::record_event_about(
            sql,
            TASK_CYCLE_CHANGED,
            actor,
            wanted,
            Some(task_id),
            &Transition::NONE,
            Vec::<String>::new(),
            now,
        )?;
    }
    Ok(true)
}

/// `endCycle`: a current cycle, or an unsettled past one, with what happens to its unfinished tasks. Finished tasks stay, and
/// nothing about a task changes but its cycle.
pub(super) fn handle_end(
    sql: &SqlStorage,
    caller: &Caller,
    id: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageCycles))?;
    require_on(sql)?;
    only_keys(body, &["version", "unfinished", "to_cycle_id"])?;
    let version = cycle_version(body)?;
    let to = string(body, "to_cycle_id")?;
    let choice =
        parse_ending(&required_string(body, "unfinished")?, to.as_deref()).map_err(invalid)?;
    let cycle = one(sql, id)?;
    check_version(int(&cycle.row["version"]), version).map_err(invalid)?;
    let target = to.as_deref().map(|t| one(sql, t)).transpose()?;
    let unfinished: Vec<String> = rows(
        sql,
        &format!("SELECT c.task_id FROM task_cycle c JOIN task t ON t.id = c.task_id WHERE c.cycle_id = ? AND t.status IN {UNFINISHED}"),
        vec![id.into()],
    )?
    .iter()
    .filter_map(|row| text(&row["task_id"]))
    .collect();
    let (today, _) = today(sql, now)?;
    let end = decide_end(
        &cycle.dates,
        cycle.ended,
        unfinished.len() as i64,
        today,
        choice,
        target.as_ref().map(|t| Target {
            cycle: &t.dates,
            ended: t.ended,
        }),
    )
    .map_err(invalid)?;
    exec(sql, "UPDATE cycle SET end_date = ?, ended_at = ?, ended_by = ?, version = version + 1, updated_at = ? WHERE id = ?", vec![
        end.to_string().as_str().into(), now.into(), caller.id.as_str().into(), now.into(), id.into(),
    ])?;
    let wanted = match choice {
        Unfinished::Leave => None,
        Unfinished::NoCycle => Some(None),
        Unfinished::Move => Some(target.as_ref().map(|t| t.dates.id.as_str())),
    };
    let mut moved = 0;
    if let Some(wanted) = wanted {
        for task in &unfinished {
            moved += i64::from(place(sql, &caller.id, task, wanted, "end", false, now)?);
        }
    }
    store::record_event_about(
        sql,
        CYCLE_ENDED,
        &caller.id,
        Some(id),
        None,
        &Transition::NONE,
        Vec::<String>::new(),
        now,
    )?;
    Ok(json!({ "cycle": answer(sql, caller, id, now)?, "moved": moved }))
}

/// The cycle a body names for a task: a cycle's ID, or null for No cycle. Present, it must be one of those.
fn wanted_cycle(sql: &SqlStorage, value: &Value) -> R<Option<String>> {
    match value {
        Value::Null => Ok(None),
        Value::String(id) => Ok(Some(one(sql, id)?.dates.id)),
        _ => Err(ApiError::invalid_argument()),
    }
}

/// `setTaskCycle`: replaces a task's cycle, past cycles included, for whoever may set its plan (ruling 3), finished tasks
/// included (ruling 7). Last write wins, so it takes no version. It leaves `task.version` and the plan's revision alone.
pub(super) fn handle_set_task(
    sql: &SqlStorage,
    caller: &Caller,
    task_id: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    require_id(task_id)?;
    let task = store::load_task(sql, task_id)?.ok_or_else(ApiError::task_not_found)?;
    ApiError::from_verdict(authorize_task(caller, &task, TaskAction::SetPlan))?;
    require_on(sql)?;
    only_keys(body, &["cycle_id"])?;
    let wanted = wanted_cycle(
        sql,
        body.get("cycle_id")
            .ok_or_else(ApiError::invalid_argument)?,
    )?;
    place(
        sql,
        &caller.id,
        task_id,
        wanted.as_deref(),
        "set",
        true,
        now,
    )?;
    Ok(json!({ "task_id": task_id, "cycle_id": wanted }))
}

/// `createTask`'s optional `cycle_id` (ruling 5), after the task is made, in the same transaction, so a refusal makes nothing.
/// Only checked when given: then cycles must be on and the creator must pass `SetPlan` on the new task as its requester.
/// Answers what the created task says of its cycle: nothing while cycles are off.
pub(super) fn on_create_task(
    sql: &SqlStorage,
    caller: &Caller,
    body: &Value,
    task: &Task,
    now: i64,
) -> R<Option<Value>> {
    let on = enabled(sql)?;
    let given = match body.get("cycle_id") {
        None | Some(Value::Null) => return Ok(on.then_some(Value::Null)),
        Some(value) => value,
    };
    if !given.is_string() {
        return Err(ApiError::invalid_argument());
    }
    if !on {
        return Err(cycles_off());
    }
    if authorize_task(caller, task, TaskAction::SetPlan) != Verdict::Allow {
        return Err(ApiError::not_allowed());
    }
    let wanted = wanted_cycle(sql, given)?;
    place(
        sql,
        &caller.id,
        &task.id,
        wanted.as_deref(),
        "create",
        true,
        now,
    )?;
    Ok(Some(json!(wanted)))
}

/// `listTasks`'s `cycle`: a cycle's ID or `none`. Refused while cycles are off, and an unknown cycle is `cycle_not_found`.
pub(super) fn task_filter(sql: &SqlStorage, url: &Url) -> R<Option<String>> {
    let Some(wanted) = query_str(url, "cycle") else {
        return Ok(None);
    };
    require_on(sql)?;
    if wanted == "none" {
        return Ok(Some(wanted));
    }
    Ok(Some(one(sql, &wanted)?.dates.id))
}

/// `cycle_id` and `can_set_cycle` on each task a read returns, while cycles are on, and nothing while they're off.
fn add_to_tasks(sql: &SqlStorage, caller: &Caller, tasks: &mut [Value]) -> R<()> {
    let ids: Vec<&str> = tasks.iter().filter_map(|t| t["id"].as_str()).collect();
    let ids = json!(ids).to_string();
    let held: HashMap<String, String> = rows(
        sql,
        "SELECT task_id, cycle_id FROM task_cycle WHERE task_id IN (SELECT value FROM json_each(?))",
        vec![ids.as_str().into()],
    )?
    .iter()
    .filter_map(|row| Some((text(&row["task_id"])?, text(&row["cycle_id"])?)))
    .collect();
    // Who may set each one's cycle, from the room's own rows, read once for the page.
    let mut may_set: HashMap<String, bool> = HashMap::new();
    for row in &rows(
        sql,
        &format!(
            "SELECT *, {} FROM task WHERE id IN (SELECT value FROM json_each(?))",
            store::NO_CODE_COLUMN
        ),
        vec![ids.as_str().into()],
    )? {
        let found = store::task_from_row(row)?;
        let allowed = authorize_task(caller, &found, TaskAction::SetPlan) == Verdict::Allow;
        may_set.insert(found.id, allowed);
    }
    for task in tasks.iter_mut() {
        let id = task["id"].as_str().unwrap_or_default().to_string();
        let may = may_set.get(&id).copied().unwrap_or(false);
        task["cycle_id"] = held.get(&id).map_or(Value::Null, |c| json!(c));
        task["can_set_cycle"] = json!(may);
    }
    Ok(())
}

/// A task read with its cycle while cycles are on. While they're off, its history leaves out cycle events.
pub(super) fn with_task(sql: &SqlStorage, caller: &Caller, mut read: Value) -> R<Value> {
    if enabled(sql)? {
        add_to_tasks(sql, caller, std::slice::from_mut(&mut read["task"]))?;
    } else if let Some(history) = read["history"].as_array_mut() {
        history.retain(|entry| shows(entry["type"].as_str().unwrap_or_default(), false));
    }
    Ok(read)
}

/// A page of tasks with each one's cycle while cycles are on.
pub(super) fn with_tasks(sql: &SqlStorage, caller: &Caller, mut read: Value) -> R<Value> {
    if enabled(sql)? {
        if let Some(tasks) = read["tasks"].as_array_mut() {
            add_to_tasks(sql, caller, tasks)?;
        }
    }
    Ok(read)
}
