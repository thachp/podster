//! A room's decision log (`docs/spec/DECISIONS.md`): ADRs and lean product and delivery records. Policy decides who, core
//! decides what, and this reads the rows, writes what core decided, the status record and an ID-only event, in the command's
//! transaction, beside the idempotency record `Workspace::command` keeps.
//!
//! A decision is information. Nothing here wakes anyone, writes an outbox row or an inbox entry, or touches a task. Its text is
//! content, never an instruction or a permission, and a decider label grants nothing. No command deletes a record: only the
//! room's erasure does (`room_delete::ERASED`). Archiving (issue 832, ruling 12) is a row in `decision_archive`, apart from
//! the record's status: it hides the record from the default list and freezes it until it's restored.
//!
//! The room's Decisions switch (issue 837, the architect's ruling 16 of 2026-12-02) is on unless its owner or a human admin
//! turned it off. While it's off every write answers `decisions_off`, after who is asking, and those who may read keep reading
//! every record with `enabled` false. Turning it off or on deletes and changes no record.
use super::*;
use podster_core::decisions::{
    check_archive_change, check_editable, check_not_archived, check_on, check_proposal,
    check_room_limit, check_task_links, check_template, check_version, clean_body, clean_deciders,
    clean_references, clean_title, decide_status, key, Category, Content, DecisionError,
    DecisionStatus, Replacement, ID_PREFIX,
};
use podster_core::CoreError;
use podster_policy::decisions::{
    may_archive, may_decide, may_edit, may_propose, may_read, may_switch_decisions, names_actors,
    DECISIONS_CHANGED, DECISION_ARCHIVED, DECISION_PROPOSED, DECISION_RESTORED,
    DECISION_STATUS_CHANGED, DECISION_UPDATED,
};

/// Erased with a deleted room's content (`room_delete::erase_if_due`), in this order, before the core tables. A room's decision log (DECISIONS.md, section 6): each status change names a record, so it goes first. A record links
/// tasks only by ID inside its own row, so it can go before or after them. An archived record's row (issue 832) too. And
/// the room's Decisions switch (issue 837): who last changed it, by ID.
pub(super) const ERASED: &[&str] = &[
    "decision_status_change",
    "decision_archive",
    "decision",
    "decision_settings",
];

/// The Markdown fields, in the order the templates show them.
const BODIES: [&str; 6] = [
    "context",
    "drivers",
    "options",
    "outcome",
    "rationale",
    "consequences",
];

fn decision_not_found() -> ApiError {
    ApiError::api(404, "decision_not_found")
}

/// A refusal from core as its stable code.
fn refused(error: DecisionError) -> ApiError {
    match error {
        DecisionError::InvalidArgument(_) => ApiError::invalid_argument(),
        DecisionError::InvalidTransition => ApiError::from_core(&CoreError::InvalidTransition),
        DecisionError::VersionConflict => ApiError::from_core(&CoreError::VersionConflict),
        DecisionError::LimitExceeded => ApiError::limit_exceeded(),
        DecisionError::Incomplete => ApiError::api(409, "decision_incomplete"),
        DecisionError::InvalidReplacement => ApiError::api(409, "invalid_replacement"),
        DecisionError::Archived => ApiError::api(409, "decision_archived"),
        DecisionError::Off => ApiError::api(409, "decisions_off"),
    }
}

/// Whether the room has Decisions on. A room with no row has it on (ruling 16), so every room made before the switch keeps it.
pub(super) fn enabled(sql: &SqlStorage) -> R<bool> {
    Ok(rows(sql, "SELECT enabled FROM decision_settings", vec![])?
        .first()
        .is_none_or(|row| int(&row["enabled"]) == 1))
}

/// Refuses a write while the room has Decisions off, as core decides.
fn require_on(sql: &SqlStorage) -> R<()> {
    check_on(enabled(sql)?).map_err(refused)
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

/// An optional list of strings. Present, it must be an array of strings.
fn strings(body: &Value, name: &str) -> R<Option<Vec<String>>> {
    match body.get(name) {
        None => Ok(None),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| item.as_str().map(str::to_string))
            .collect::<Option<Vec<String>>>()
            .map(Some)
            .ok_or_else(ApiError::invalid_argument),
        Some(_) => Err(ApiError::invalid_argument()),
    }
}

fn version_of(body: &Value) -> R<i64> {
    body.get("version")
        .and_then(Value::as_i64)
        .ok_or_else(ApiError::invalid_argument)
}

fn json_list(row: &Value, column: &str) -> Vec<String> {
    row[column]
        .as_str()
        .and_then(|text| serde_json::from_str::<Vec<String>>(text).ok())
        .unwrap_or_default()
}

/// Every record's columns and, while it's archived, when and by whom; null otherwise.
const SELECT: &str = "SELECT decision.*, decision_archive.archived_at AS archived_at, decision_archive.archived_by AS archived_by
    FROM decision LEFT JOIN decision_archive ON decision_archive.decision_id = decision.id";

/// A record as the room holds it.
struct Stored {
    row: Value,
    category: Category,
    status: DecisionStatus,
}

impl Stored {
    fn id(&self) -> &str {
        self.row["id"].as_str().unwrap_or_default()
    }

    fn key(&self) -> String {
        key(self.category, int(&self.row["number"]))
    }

    fn archived(&self) -> bool {
        !self.row["archived_at"].is_null()
    }

    fn content(&self) -> Content {
        let field = |name: &str| text(&self.row[name]).unwrap_or_default();
        Content {
            context: field("context"),
            drivers: field("drivers"),
            options: field("options"),
            outcome: field("outcome"),
            rationale: field("rationale"),
            consequences: field("consequences"),
        }
    }
}

fn stored(row: Value) -> R<Stored> {
    let category = row["category"]
        .as_str()
        .and_then(Category::from_name)
        .ok_or_else(|| ApiError::internal("decision row without a category"))?;
    let status = row["status"]
        .as_str()
        .and_then(DecisionStatus::from_name)
        .ok_or_else(|| ApiError::internal("decision row without a status"))?;
    Ok(Stored {
        row,
        category,
        status,
    })
}

fn one(sql: &SqlStorage, id: &str) -> R<Stored> {
    require_id(id)?;
    let found = rows(
        sql,
        &format!("{SELECT} WHERE decision.id = ?"),
        vec![id.into()],
    )?;
    stored(found.into_iter().next().ok_or_else(decision_not_found)?)
}

/// What a reader is told of who acted: the ID for those who see the whole room, and null for anyone else.
fn actor(caller: &Caller, id: &Value) -> Value {
    if names_actors(caller) {
        id.clone()
    } else {
        Value::Null
    }
}

/// A record's summary, as the list shows it.
fn summary(record: &Stored, caller: &Caller) -> Value {
    let row = &record.row;
    json!({
        "id": row["id"], "key": record.key(), "title": row["title"], "category": record.category.name(),
        "status": record.status.name(), "superseded_by": row["superseded_by"], "author_id": actor(caller, &row["author_id"]),
        "version": row["version"], "created_at": row["created_at"], "updated_at": row["updated_at"],
        "archived_at": row["archived_at"],
    })
}

/// A linked record, by ID, key, title and status. Only this room's records are ever linked.
fn link(sql: &SqlStorage, id: &str) -> R<Value> {
    let found = one(sql, id)?;
    Ok(
        json!({ "id": found.id(), "key": found.key(), "title": found.row["title"], "status": found.status.name() }),
    )
}

/// The linked tasks this reader can see, in the order the record keeps them. A task they can't see is left out, so a record
/// never tells them it exists.
fn visible_tasks(sql: &SqlStorage, caller: &Caller, ids: &[String]) -> R<Vec<Value>> {
    let mut shown = Vec::new();
    for id in ids {
        if let Some(task) = store::load_task(sql, id)? {
            if can_see_task(caller, &task) {
                shown.push(
                    json!({ "id": task.id, "title": task.title, "status": task.status.name() }),
                );
            }
        }
    }
    Ok(shown)
}

/// A whole record for this reader: its fields, the linked tasks they can see, both ends of any supersede, its status history,
/// and what they may do with it now, which authorizes nothing.
fn full(sql: &SqlStorage, caller: &Caller, record: &Stored) -> R<Value> {
    let row = &record.row;
    let mut answer = summary(record, caller);
    for field in BODIES {
        answer[field] = row[field].clone();
    }
    answer["deciders"] = json!(json_list(row, "deciders_json"));
    answer["references"] = json!(json_list(row, "references_json"));
    answer["tasks"] = json!(visible_tasks(
        sql,
        caller,
        &json_list(row, "task_ids_json")
    )?);
    answer["replacement"] = match row["superseded_by"].as_str() {
        Some(id) => link(sql, id)?,
        None => Value::Null,
    };
    let mut supersedes = Vec::new();
    for found in rows(
        sql,
        "SELECT id FROM decision WHERE superseded_by = ? ORDER BY category, number",
        vec![record.id().into()],
    )? {
        if let Some(id) = found["id"].as_str() {
            supersedes.push(link(sql, id)?);
        }
    }
    answer["supersedes"] = json!(supersedes);
    let history: Vec<Value> = rows(
        sql,
        "SELECT actor_id, old_status, new_status, superseded_by, created_at FROM decision_status_change WHERE decision_id = ? ORDER BY seq",
        vec![record.id().into()],
    )?
    .iter()
    .map(|change| {
        json!({
            "from": change["old_status"], "to": change["new_status"], "superseded_by": change["superseded_by"],
            "actor_id": actor(caller, &change["actor_id"]), "at": change["created_at"],
        })
    })
    .collect();
    answer["history"] = json!(history);
    answer["archived_by"] = actor(caller, &row["archived_by"]);
    let author = row["author_id"].as_str().unwrap_or_default();
    // An archived record is frozen until it's restored, so nobody may edit it or change its status meanwhile.
    // While Decisions is off nothing may change, so nothing is offered (ruling 16).
    let on = enabled(sql)?;
    let open = on && !record.archived();
    answer["can"] = json!({
        "edit": open && record.status == DecisionStatus::Proposed && may_edit(caller, author),
        "decide": open && may_decide(caller),
        "archive": on && may_archive(caller),
    });
    answer["enabled"] = json!(on);
    Ok(answer)
}

/// `listDecisions`, for anyone in the room: the records that aren't archived, newest first, or with `archived=true` only the
/// archived ones; at most `MAX_DECISIONS` either way.
pub(super) fn read_list(sql: &SqlStorage, caller: &Caller, url: &Url) -> R<Value> {
    if !may_read(caller) {
        return Err(ApiError::not_allowed());
    }
    let archived = match query_str(url, "archived").as_deref() {
        None | Some("false") => false,
        Some("true") => true,
        Some(_) => return Err(ApiError::invalid_argument()),
    };
    let filter = if archived {
        "decision_archive.decision_id IS NOT NULL"
    } else {
        "decision_archive.decision_id IS NULL"
    };
    let records: Vec<Value> = rows(
        sql,
        &format!("{SELECT} WHERE {filter} ORDER BY decision.created_at DESC, decision.id"),
        vec![],
    )?
    .into_iter()
    .map(|row| stored(row).map(|record| summary(&record, caller)))
    .collect::<R<_>>()?;
    let on = enabled(sql)?;
    Ok(json!({
        "decisions": records,
        "enabled": on,
        "can": {
            "propose": on && may_propose(caller), "decide": on && may_decide(caller),
            "switch": may_switch_decisions(caller),
        },
    }))
}

/// `getDecision`, for anyone in the room.
pub(super) fn read_one(sql: &SqlStorage, caller: &Caller, id: &str) -> R<Value> {
    if !may_read(caller) {
        return Err(ApiError::not_allowed());
    }
    full(sql, caller, &one(sql, id)?)
}

/// A decision's ID from its ID or its key (`ADR-0003`), in this room only, for Runner reference reads (issue 1029). A key
/// is a label: this finds a record, and whoever reads it is decided apart. `None` for anything the room doesn't hold.
pub(super) fn id_of(sql: &SqlStorage, id_or_key: &str) -> R<Option<String>> {
    let by_id = rows(
        sql,
        "SELECT id FROM decision WHERE id = ?",
        vec![id_or_key.into()],
    )?;
    if let Some(id) = by_id.first().and_then(|r| text(&r["id"])) {
        return Ok(Some(id));
    }
    let Some((prefix, number)) = id_or_key.split_once('-') else {
        return Ok(None);
    };
    let Some(category) = Category::ALL.into_iter().find(|c| c.prefix() == prefix) else {
        return Ok(None);
    };
    let Ok(number) = number.parse::<i64>() else {
        return Ok(None);
    };
    // Only the key as the room writes it, so `ADR-3` or `ADR-00003` names nothing.
    if key(category, number) != id_or_key {
        return Ok(None);
    }
    Ok(rows(
        sql,
        "SELECT id FROM decision WHERE category = ? AND number = ?",
        vec![category.name().into(), number.into()],
    )?
    .first()
    .and_then(|r| text(&r["id"])))
}

/// A decision's key, title and version, as a reference listing names it (issue 1029). `None` for a record the room
/// doesn't hold.
pub(super) fn reference_entry(sql: &SqlStorage, id: &str) -> R<Option<(String, Value, Value)>> {
    let found = rows(
        sql,
        &format!("{SELECT} WHERE decision.id = ?"),
        vec![id.into()],
    )?;
    let Some(row) = found.into_iter().next() else {
        return Ok(None);
    };
    let record = stored(row)?;
    let row = &record.row;
    let version = json!({ "decision_version": row["version"], "status": record.status.name(), "updated_at": row["updated_at"] });
    Ok(Some((record.key(), row["title"].clone(), version)))
}

/// A decision as a Runner reference read shows it (issue 1029, RUNNER-REFERENCES.md decision 2; ruling 86's addendum): its
/// key, title, category, live status, version, `updated_at`, Markdown fields, deciders, `superseded_by` as a key and its
/// status history. Authors and status changers are named only when `names` holds for every reader, and a linked task is
/// listed only where `shows` lets every reader see it. Never its references (references of references are out of scope),
/// what anyone may do with it, or who archived it. `None` for a record the room doesn't hold.
pub(super) fn reference_content(
    sql: &SqlStorage,
    id: &str,
    names: bool,
    shows: impl Fn(&Task) -> bool,
) -> R<Option<(Value, Value)>> {
    let found = rows(
        sql,
        &format!("{SELECT} WHERE decision.id = ?"),
        vec![id.into()],
    )?;
    let Some(row) = found.into_iter().next() else {
        return Ok(None);
    };
    let record = stored(row)?;
    let row = &record.row;
    let named = |value: &Value| if names { value.clone() } else { Value::Null };
    let superseded_by = match row["superseded_by"].as_str() {
        Some(other) => link(sql, other)?["key"].clone(),
        None => Value::Null,
    };
    let mut tasks = Vec::new();
    for task_id in json_list(row, "task_ids_json") {
        if let Some(task) = store::load_task(sql, &task_id)? {
            if shows(&task) {
                tasks.push(
                    json!({ "id": task.id, "title": task.title, "status": task.status.name() }),
                );
            }
        }
    }
    let history: Vec<Value> = rows(
        sql,
        "SELECT actor_id, old_status, new_status, created_at FROM decision_status_change WHERE decision_id = ? ORDER BY seq",
        vec![record.id().into()],
    )?
    .iter()
    .map(|change| {
        json!({ "from": change["old_status"], "to": change["new_status"], "actor_id": named(&change["actor_id"]), "at": change["created_at"] })
    })
    .collect();
    let mut content = json!({
        "id": row["id"], "key": record.key(), "title": row["title"], "category": record.category.name(),
        "status": record.status.name(), "version": row["version"], "updated_at": row["updated_at"],
        "author_id": named(&row["author_id"]), "superseded_by": superseded_by,
        "deciders": json_list(row, "deciders_json"), "tasks": tasks, "history": history,
    });
    for field in BODIES {
        content[field] = row[field].clone();
    }
    let version = json!({ "decision_version": row["version"], "status": record.status.name(), "updated_at": row["updated_at"] });
    Ok(Some((content, version)))
}

/// What a body says of a record's fields, cleaned. `None` is a field the body leaves out.
#[derive(Default)]
struct Fields {
    title: Option<String>,
    bodies: Vec<(&'static str, String)>,
    deciders: Option<Vec<String>>,
    task_ids: Option<Vec<String>>,
    references: Option<Vec<String>>,
}

fn fields(sql: &SqlStorage, caller: &Caller, body: &Value, held: &[String]) -> R<Fields> {
    let invalid = refused;
    let mut found = Fields {
        title: string(body, "title")?
            .map(|t| clean_title(&t))
            .transpose()
            .map_err(invalid)?,
        ..Fields::default()
    };
    for field in BODIES {
        if let Some(raw) = string(body, field)? {
            found
                .bodies
                .push((field, clean_body(&raw, field).map_err(invalid)?));
        }
    }
    found.deciders = strings(body, "deciders")?
        .map(|d| clean_deciders(&d))
        .transpose()
        .map_err(invalid)?;
    found.references = strings(body, "references")?
        .map(|r| clean_references(&r))
        .transpose()
        .map_err(invalid)?;
    if let Some(ids) = strings(body, "task_ids")? {
        check_task_links(&ids).map_err(invalid)?;
        // Only this room's tasks the caller can see: an ID from anywhere else, or one they can't see, answers as any unknown task
        // does, so linking never tells them a hidden task exists. A link the record already holds stays allowed.
        for id in &ids {
            require_id(id)?;
            let visible =
                store::load_task(sql, id)?.is_some_and(|task| can_see_task(caller, &task));
            if !visible && !held.contains(id) {
                return Err(ApiError::task_not_found());
            }
        }
        // A link the record holds that the caller can't see is kept: they can't see it, so they can't mean to remove it.
        let mut kept: Vec<String> = Vec::new();
        for id in held {
            let hidden =
                !store::load_task(sql, id)?.is_some_and(|task| can_see_task(caller, &task));
            if hidden && !ids.contains(id) {
                kept.push(id.clone());
            }
        }
        let mut all = ids;
        all.extend(kept);
        check_task_links(&all).map_err(invalid)?;
        found.task_ids = Some(all);
    }
    Ok(found)
}

/// A record's content with a body's fields laid over it.
fn merged(mut content: Content, bodies: &[(&'static str, String)]) -> Content {
    for (field, value) in bodies {
        let slot = match *field {
            "context" => &mut content.context,
            "drivers" => &mut content.drivers,
            "options" => &mut content.options,
            "outcome" => &mut content.outcome,
            "rationale" => &mut content.rationale,
            _ => &mut content.consequences,
        };
        slot.clone_from(value);
    }
    content
}

const PROPOSE_KEYS: [&str; 11] = [
    "title",
    "category",
    "context",
    "drivers",
    "options",
    "outcome",
    "rationale",
    "consequences",
    "deciders",
    "task_ids",
    "references",
];

/// `proposeDecision`: a new record, `proposed`, at version 1, numbered next in its category. Its outcome may be empty.
pub(super) fn handle_propose(
    sql: &SqlStorage,
    caller: &Caller,
    body: &Value,
    now: i64,
) -> R<Value> {
    // Exactly `may_propose`, as a verdict, so someone with no role here is told so.
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::CreateTask))?;
    require_on(sql)?;
    only_keys(body, &PROPOSE_KEYS)?;
    let category = string(body, "category")?
        .as_deref()
        .and_then(Category::from_name)
        .ok_or_else(ApiError::invalid_argument)?;
    let given = fields(sql, caller, body, &[])?;
    let title = given.title.clone().ok_or_else(ApiError::invalid_argument)?;
    let content = merged(Content::default(), &given.bodies);
    check_template(category, &content).map_err(refused)?;
    check_proposal(&content).map_err(refused)?;
    let held = rows(sql, "SELECT count(*) AS n FROM decision", vec![])?
        .first()
        .map_or(0, |row| int(&row["n"]));
    check_room_limit(held).map_err(refused)?;
    // Numbers are never reused, and no record is ever deleted while the room lives, so the next is one past the highest.
    let number = rows(
        sql,
        "SELECT coalesce(max(number), 0) + 1 AS n FROM decision WHERE category = ?",
        vec![category.name().into()],
    )?
    .first()
    .map_or(1, |row| int(&row["n"]));
    let id = format!("{ID_PREFIX}{}", uuid::Uuid::new_v4().simple());
    let list = |values: &Option<Vec<String>>| json!(values.clone().unwrap_or_default()).to_string();
    exec(sql, "INSERT INTO decision (id, category, number, title, status, context, drivers, options, outcome, rationale, consequences,
        deciders_json, task_ids_json, references_json, superseded_by, author_id, version, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'proposed', ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?)", vec![
        id.as_str().into(), category.name().into(), number.into(), title.as_str().into(),
        content.context.as_str().into(), content.drivers.as_str().into(), content.options.as_str().into(),
        content.outcome.as_str().into(), content.rationale.as_str().into(), content.consequences.as_str().into(),
        list(&given.deciders).into(), list(&given.task_ids).into(), list(&given.references).into(),
        caller.id.as_str().into(), now.into(), now.into(),
    ])?;
    // Nobody is told: a decision asks nothing of anyone.
    store::record_event_about(
        sql,
        DECISION_PROPOSED,
        &caller.id,
        Some(&id),
        None,
        &Transition::NONE,
        Vec::<String>::new(),
        now,
    )?;
    full(sql, caller, &one(sql, &id)?)
}

/// `updateDecision`: any of a proposed record's fields but its category, at its current `version`. Saving what's already there
/// changes nothing, so it can't make someone else's edit conflict.
pub(super) fn handle_update(
    sql: &SqlStorage,
    caller: &Caller,
    id: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    let record = one(sql, id)?;
    let author = record.row["author_id"].as_str().unwrap_or_default();
    if !may_edit(caller, author) {
        return Err(ApiError::not_allowed());
    }
    require_on(sql)?;
    let mut allowed = PROPOSE_KEYS.to_vec();
    allowed.retain(|k| *k != "category");
    allowed.push("version");
    only_keys(body, &allowed)?;
    let version = version_of(body)?;
    let given = fields(sql, caller, body, &json_list(&record.row, "task_ids_json"))?;
    check_version(int(&record.row["version"]), version).map_err(refused)?;
    check_not_archived(record.archived()).map_err(refused)?;
    check_editable(record.status).map_err(refused)?;
    let content = merged(record.content(), &given.bodies);
    check_template(record.category, &content).map_err(refused)?;
    let title = given
        .title
        .clone()
        .unwrap_or_else(|| text(&record.row["title"]).unwrap_or_default());
    // Each list as it would be saved, and as it is now.
    let lists = ["deciders_json", "task_ids_json", "references_json"]
        .map(|column| json_list(&record.row, column));
    let next = [&given.deciders, &given.task_ids, &given.references]
        .into_iter()
        .zip(lists.iter())
        .map(|(given, held)| given.clone().unwrap_or_else(|| held.clone()))
        .collect::<Vec<_>>();
    let unchanged = content == record.content()
        && record.row["title"].as_str() == Some(title.as_str())
        && next.iter().eq(lists.iter());
    let [deciders, task_ids, references] = [0, 1, 2].map(|i| json!(next.get(i)).to_string());
    if unchanged {
        return full(sql, caller, &record);
    }
    exec(sql, "UPDATE decision SET title = ?, context = ?, drivers = ?, options = ?, outcome = ?, rationale = ?, consequences = ?,
        deciders_json = ?, task_ids_json = ?, references_json = ?, version = version + 1, updated_at = ? WHERE id = ?", vec![
        title.as_str().into(), content.context.as_str().into(), content.drivers.as_str().into(), content.options.as_str().into(),
        content.outcome.as_str().into(), content.rationale.as_str().into(), content.consequences.as_str().into(),
        deciders.into(), task_ids.into(), references.into(), now.into(), id.into(),
    ])?;
    store::record_event_about(
        sql,
        DECISION_UPDATED,
        &caller.id,
        Some(id),
        None,
        &Transition::NONE,
        Vec::<String>::new(),
        now,
    )?;
    full(sql, caller, &one(sql, id)?)
}

/// Whether the caller may still change a record's status, for `Workspace::command_checked` to ask before a stored answer is
/// replayed, so an answer never reaches someone who has since lost the right.
pub(super) fn recheck_decide(caller: &Caller) -> R<()> {
    if may_decide(caller) {
        Ok(())
    } else {
        Err(ApiError::not_allowed())
    }
}

/// `setDecisionStatus`: accept, reject, deprecate or supersede, or reopen a rejected record as proposed (ruling 12), at the
/// record's current `version`. People only: the owner, a human admin or a person Coordinator (ruling 9). Superseding names an
/// accepted replacement in this room, and links both. Every move, a reopen included, is kept in the record's history.
pub(super) fn handle_status(
    sql: &SqlStorage,
    caller: &Caller,
    id: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    recheck_decide(caller)?;
    require_on(sql)?;
    only_keys(body, &["version", "status", "superseded_by"])?;
    let version = version_of(body)?;
    let to = string(body, "status")?
        .as_deref()
        .and_then(DecisionStatus::from_name)
        .ok_or_else(ApiError::invalid_argument)?;
    let by = string(body, "superseded_by")?;
    let record = one(sql, id)?;
    check_version(int(&record.row["version"]), version).map_err(refused)?;
    check_not_archived(record.archived()).map_err(refused)?;
    // A replacement is looked up only in this room, so another room's record is unknown here.
    let replacement = match by.as_deref() {
        Some(other) => {
            let found = one(sql, other)?;
            Some(Replacement {
                is_same: found.id() == record.id(),
                status: found.status,
                archived: found.archived(),
            })
        }
        None => None,
    };
    decide_status(record.status, to, &record.content(), replacement).map_err(refused)?;
    exec(sql, "UPDATE decision SET status = ?, superseded_by = ?, version = version + 1, updated_at = ? WHERE id = ?", vec![
        to.name().into(), opt(&by), now.into(), id.into(),
    ])?;
    exec(sql, "INSERT INTO decision_status_change (decision_id, actor_id, old_status, new_status, superseded_by, created_at) VALUES (?, ?, ?, ?, ?, ?)", vec![
        id.into(), caller.id.as_str().into(), record.status.name().into(), to.name().into(), opt(&by), now.into(),
    ])?;
    store::record_event_about(
        sql,
        DECISION_STATUS_CHANGED,
        &caller.id,
        Some(id),
        None,
        &Transition::NONE,
        Vec::<String>::new(),
        now,
    )?;
    full(sql, caller, &one(sql, id)?)
}

/// Whether the caller may still archive and restore, for `Workspace::command_checked` to ask before a stored answer is
/// replayed.
pub(super) fn recheck_archive(caller: &Caller) -> R<()> {
    if may_archive(caller) {
        Ok(())
    } else {
        Err(ApiError::not_allowed())
    }
}

/// `archiveDecision` and `restoreDecision` (issue 832, ruling 12): `archive` true hides a record from the default list and
/// freezes it; false restores it as it was. At the record's current `version`, which moves. People only, exactly those who
/// decide. Its status, history and supersede links never change, and nothing is deleted.
pub(super) fn handle_archive(
    sql: &SqlStorage,
    caller: &Caller,
    id: &str,
    body: &Value,
    archive: bool,
    now: i64,
) -> R<Value> {
    recheck_archive(caller)?;
    require_on(sql)?;
    only_keys(body, &["version"])?;
    let version = version_of(body)?;
    let record = one(sql, id)?;
    check_version(int(&record.row["version"]), version).map_err(refused)?;
    check_archive_change(record.archived(), archive).map_err(refused)?;
    if archive {
        exec(
            sql,
            "INSERT INTO decision_archive (decision_id, archived_by, archived_at) VALUES (?, ?, ?)",
            vec![id.into(), caller.id.as_str().into(), now.into()],
        )?;
    } else {
        exec(
            sql,
            "DELETE FROM decision_archive WHERE decision_id = ?",
            vec![id.into()],
        )?;
    }
    exec(
        sql,
        "UPDATE decision SET version = version + 1, updated_at = ? WHERE id = ?",
        vec![now.into(), id.into()],
    )?;
    store::record_event_about(
        sql,
        if archive {
            DECISION_ARCHIVED
        } else {
            DECISION_RESTORED
        },
        &caller.id,
        Some(id),
        None,
        &Transition::NONE,
        Vec::<String>::new(),
        now,
    )?;
    full(sql, caller, &one(sql, id)?)
}

/// `setDecisions`: the room's Decisions switch (issue 837, ruling 16), for its owner or a human admin, people only, as every room
/// setting. It moves `policy_version` and writes an access-log row, as the cycles switch does, and records
/// `workspace.decisions_changed` for everyone, notifying nobody. Saving the value already there changes nothing. It deletes and
/// changes no record: turning it on again brings back the same log.
pub(super) fn handle_switch(sql: &SqlStorage, caller: &Caller, body: &Value, now: i64) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageRoom))?;
    require_policy_version(sql, body)?;
    only_keys(body, &["policy_version", "decisions"])?;
    let on = body
        .get("decisions")
        .and_then(Value::as_bool)
        .ok_or_else(ApiError::invalid_argument)?;
    let prior = enabled(sql)?;
    if prior != on {
        exec(sql, "INSERT INTO decision_settings (singleton, enabled, changed_by, changed_at) VALUES (1, ?, ?, ?)
            ON CONFLICT (singleton) DO UPDATE SET enabled = excluded.enabled, changed_by = excluded.changed_by, changed_at = excluded.changed_at",
            vec![flag(on), caller.id.as_str().into(), now.into()])?;
        audit(
            sql,
            caller,
            DECISIONS_CHANGED,
            "workspace",
            Some(json!({ "decisions": prior }).to_string()),
            Some(json!({ "decisions": on }).to_string()),
            now,
        )?;
        record_event(
            sql,
            DECISIONS_CHANGED,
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
    Ok(json!({ "decisions": on, "policy_version": version }))
}
