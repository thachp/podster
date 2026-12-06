//! A task's Deliverable and the room's "Require a deliverable on new tasks" switch (issue 977, `docs/spec/DELIVERABLES.md`;
//! slice V3, the architect's ruling 81). What a deliverable may be, whether the room requires one and what an update does
//! to it are `podster_core::deliverables`; who may switch the room is `podster_policy::deliverables`. This module reads and
//! writes the rows (room step 111) and nothing else.
//!
//! - `task_deliverable` holds a task's labels and text, one row for a task that has a deliverable; no row is Not specified.
//!   A row the rules can't have written is corrupt: every read and command that meets it fails closed (`internal_error`),
//!   never reading it as Not specified, which would let an update take away the labels of a task in a room that requires
//!   them (the review of PR 1022).
//! - `deliverable_setting` holds the room's switch. A room with no row has it off, which is every room made before this
//!   slice. A room made from now on starts with it on ([`NEW_ROOM_REQUIRES`]) only while the deployment's
//!   `NEW_ROOMS_REQUIRE_DELIVERABLES` is exactly `true`: until Runner reads a deliverable (DL-09) and the web can write one,
//!   requiring one would stop new rooms' tasks. Staging alone sets it, since Runner 0.0.1-test.28 and the web part shipped
//!   (ruling 81's addendum); it's read only when a room is made, so existing rooms keep no row and stay off.
//!
//! A deliverable grants nothing. Its text is the requester's own Markdown, never in an event, a log or anything that
//! authorizes, and is a prompt input with provenance (`provenance.rs`).
use super::*;
use podster_core::deliverables::{
    check_create, room_requires, settings_change, Deliverable, DeliverablePatch, NEW_ROOM_REQUIRES,
    SETTINGS_CHANGED,
};
use podster_policy::deliverables::{may_read_settings, may_switch_deliverables};

/// Erased with a deleted room's content (`room_delete::erase_if_due`), in this order, before the core tables. A task's deliverable (DELIVERABLES.md section 9.1; issue 977, step 111): the requester's own text, naming the task,
/// so it goes before the task; and the room's switch, who last changed it by ID. Who wrote each deliverable is the
/// provenance record's, which `provenance::erase_all` empties with the other prompt inputs.
pub(super) const ERASED: &[&str] = &["task_deliverable", "deliverable_setting"];

/// The Worker variable that starts each new room with the requirement on.
const NEW_ROOMS_VAR: &str = "NEW_ROOMS_REQUIRE_DELIVERABLES";

/// Whether a room made now starts requiring a deliverable: [`NEW_ROOM_REQUIRES`], while `NEW_ROOMS_REQUIRE_DELIVERABLES` is
/// exactly `true`. Anything else, unset included, starts it off, as every room made before deliverables. Test builds are
/// switched on while D1 holds a table named `test_new_rooms_require_deliverables`, which a test makes and drops.
pub(crate) async fn new_rooms_require(env: &Env) -> bool {
    #[cfg(feature = "failpoints")]
    if let Ok(db) = env.d1("DB") {
        if let Ok(statement) = db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
            .bind(&["test_new_rooms_require_deliverables".into()])
        {
            if matches!(
                statement.first::<serde_json::Value>(None).await,
                Ok(Some(_))
            ) {
                return NEW_ROOM_REQUIRES;
            }
        }
    }
    NEW_ROOM_REQUIRES
        && matches!(crate::setting(env, NEW_ROOMS_VAR), crate::Setting::Text(value) if value == "true")
}

/// Writes a new room's switch in its creation's transaction: on, naming the room's creator, when `on`; nothing otherwise,
/// so the room reads as off, as every room made before this slice does.
pub(crate) fn on_room_created(sql: &SqlStorage, creator: &str, on: bool, now: i64) -> R<()> {
    if !on {
        return Ok(());
    }
    exec(
        sql,
        "INSERT INTO deliverable_setting (singleton, required, changed_by, changed_at) VALUES (1, 1, ?, ?)",
        vec![creator.into(), now.into()],
    )
}

/// Whether the room requires a deliverable on new tasks now.
pub(super) fn required(sql: &SqlStorage) -> R<bool> {
    let row = rows(sql, "SELECT required FROM deliverable_setting", vec![])?;
    Ok(room_requires(
        row.first().map(|row| int(&row["required"]) == 1),
    ))
}

/// A corrupt row: a fixed sentence, logged and answered as `internal_error`. Nothing of the row is in it.
fn unreadable() -> ApiError {
    ApiError::internal("a task's deliverable row is unreadable")
}

/// A task's deliverable from its row's two columns: both null for no row, which is Not specified. A row the rules can't
/// have written is refused (`internal_error`), never read as Not specified.
pub(super) fn from_columns(types: &Value, text: &Value) -> R<Deliverable> {
    match (types, text) {
        (Value::Null, Value::Null) => Ok(Deliverable::default()),
        (Value::String(types), Value::Null) => Deliverable::from_stored(types, None)
            .filter(Deliverable::is_specified)
            .ok_or_else(unreadable),
        (Value::String(types), Value::String(text)) => Deliverable::from_stored(types, Some(text))
            .filter(Deliverable::is_specified)
            .ok_or_else(unreadable),
        _ => Err(unreadable()),
    }
}

/// A task's deliverable as the room holds it now: Not specified without a row, refused when its row is corrupt.
pub(super) fn of_task(sql: &SqlStorage, task_id: &str) -> R<Deliverable> {
    let row = rows(
        sql,
        "SELECT types, text FROM task_deliverable WHERE task_id = ?",
        vec![task_id.into()],
    )?;
    match row.first() {
        None => Ok(Deliverable::default()),
        Some(row) if row["types"].is_null() => Err(unreadable()),
        Some(row) => from_columns(&row["types"], &row["text"]),
    }
}

/// The two columns a task list reads beside each task, so a page reads its deliverables in its own query.
pub(super) const LIST_COLUMNS: &str = "(SELECT types FROM task_deliverable d WHERE d.task_id = task.id) AS deliverable_types_stored, (SELECT text FROM task_deliverable d WHERE d.task_id = task.id) AS deliverable_text_stored";

/// A listed task's deliverable, from [`LIST_COLUMNS`].
pub(super) fn from_list_row(row: &Value) -> R<Deliverable> {
    from_columns(
        &row["deliverable_types_stored"],
        &row["deliverable_text_stored"],
    )
}

/// Puts a deliverable in a task read: its codes in the list's order, `[]` for Not specified, and its text or null.
pub(super) fn put(read: &mut Value, deliverable: &Deliverable) {
    read["deliverable_types"] = json!(deliverable.codes());
    read["deliverable_text"] = json!(deliverable.text);
}

/// Stores a task's deliverable, in the command's transaction: its row, or none for Not specified.
pub(super) fn store(sql: &SqlStorage, task_id: &str, deliverable: &Deliverable, now: i64) -> R<()> {
    if !deliverable.is_specified() {
        return exec(
            sql,
            "DELETE FROM task_deliverable WHERE task_id = ?",
            vec![task_id.into()],
        );
    }
    exec(
        sql,
        "INSERT INTO task_deliverable (task_id, types, text, written_at) VALUES (?, ?, ?, ?)
          ON CONFLICT (task_id) DO UPDATE SET types = excluded.types, text = excluded.text, written_at = excluded.written_at",
        vec![
            task_id.into(),
            deliverable.stored_types().into(),
            opt(&deliverable.text),
            now.into(),
        ],
    )
}

/// A list of codes a body sent: each a string. Anything else is `invalid_argument` naming the field.
fn codes(value: &Value) -> R<Vec<String>> {
    let wrong = || {
        ApiError::invalid_field(
            "deliverable_types",
            podster_core::field_rules::FieldRule::WrongType,
        )
    };
    value
        .as_array()
        .ok_or_else(wrong)?
        .iter()
        .map(|code| code.as_str().map(str::to_string).ok_or_else(wrong))
        .collect()
}

/// A text a body sent: a string, or none for absent or null.
fn text_of(body: &Value) -> R<Option<Option<String>>> {
    match body.get("deliverable_text") {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        Some(Value::String(text)) => Ok(Some(Some(text.clone()))),
        Some(_) => Err(ApiError::invalid_field(
            "deliverable_text",
            podster_core::field_rules::FieldRule::WrongType,
        )),
    }
}

/// A new task's deliverable, from `createTask`'s `deliverable_types` and `deliverable_text` (absent or null is none), held
/// to the room's requirement. Called after who is asking.
pub(super) fn for_new_task(sql: &SqlStorage, body: &Value) -> R<Deliverable> {
    let types = match body.get("deliverable_types") {
        None | Some(Value::Null) => Vec::new(),
        Some(value) => codes(value)?,
    };
    let text = text_of(body)?.flatten();
    check_create(required(sql)?, &types, text.as_deref()).map_err(|e| ApiError::from_core(&e))
}

/// What an `updateTask` body asks of the deliverable. `deliverable_types` replaces the whole list, and null for it is
/// refused, as the contract doesn't take one; `deliverable_text` null clears the text.
pub(super) fn patch_of(body: &Value) -> R<DeliverablePatch> {
    let types = match body.get("deliverable_types") {
        None => None,
        Some(value) => Some(codes(value)?),
    };
    Ok(DeliverablePatch {
        types,
        text: text_of(body)?,
    })
}

/// The person-only refusal for the switch: an agent credential is refused before anything else.
fn person_only(caller: &Caller) -> R<()> {
    if caller.kind == PrincipalKind::Person {
        Ok(())
    } else {
        Err(ApiError::api(403, "person_only"))
    }
}

/// `getDeliverableSettings`: the switch, for any person in the room. `policy_version` only to those who may change it.
pub(super) fn read_settings(sql: &SqlStorage, caller: &Caller) -> R<Value> {
    person_only(caller)?;
    if !may_read_settings(caller) {
        return Err(ApiError::not_found());
    }
    let change = may_switch_deliverables(caller);
    let mut answer = json!({ "enabled": required(sql)?, "can": { "change": change } });
    if change {
        answer["policy_version"] =
            json!(rows(sql, "SELECT policy_version FROM workspace", vec![])?
                .first()
                .map_or(0, |row| int(&row["policy_version"])));
    }
    Ok(answer)
}

/// `setDeliverableSettings`: the room's switch, for its owner or a human admin, as a person (`ManageRoom`). A change moves
/// the policy version with an access-log row and records `deliverables.settings_changed`, IDs only, notifying nobody.
/// Saving what's there changes nothing. It never touches an existing task.
pub(super) fn handle_switch(sql: &SqlStorage, caller: &Caller, body: &Value, now: i64) -> R<Value> {
    person_only(caller)?;
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageRoom))?;
    if !may_switch_deliverables(caller) {
        return Err(ApiError::not_allowed());
    }
    let object = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    if !object
        .keys()
        .all(|key| key == "policy_version" || key == "enabled")
    {
        return Err(ApiError::invalid_argument());
    }
    require_policy_version(sql, body)?;
    let on = body
        .get("enabled")
        .and_then(Value::as_bool)
        .ok_or_else(ApiError::invalid_argument)?;
    let prior = required(sql)?;
    if settings_change(prior, on) {
        exec(sql, "INSERT INTO deliverable_setting (singleton, required, changed_by, changed_at) VALUES (1, ?, ?, ?)
            ON CONFLICT (singleton) DO UPDATE SET required = excluded.required, changed_by = excluded.changed_by, changed_at = excluded.changed_at",
            vec![flag(on), caller.id.as_str().into(), now.into()])?;
        audit(
            sql,
            caller,
            SETTINGS_CHANGED,
            "workspace",
            Some(json!({ "deliverables_required": prior }).to_string()),
            Some(json!({ "deliverables_required": on }).to_string()),
            now,
        )?;
        record_event(
            sql,
            SETTINGS_CHANGED,
            &caller.id,
            None,
            &Transition::NONE,
            Vec::<String>::new(),
            now,
        )?;
    }
    read_settings(sql, caller)
}
