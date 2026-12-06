//! A room's tags (issue 782; the architect's ruling 3 of 2026-12-01): free-text keywords beside its brief. Policy says who
//! may change them (`WorkroomAction::SetTags`, those who may change the brief), core how each is kept
//! (`podster_core::tags`), and this stores the set in the room's transaction.
//!
//! They're read with the brief, by everyone in the room. The public view is built from its own fixed fields, which don't
//! include them, so the public page never shows them. Explore does, only while the room is public and listed (issue 838,
//! ruling 10 of 2026-12-02): `podster_policy::public::listed_tags` decides, the change's event marks the discovery index
//! due, and the index's row carries them only while listed. They're text to read, so the audit entry and the event say only how many there
//! were and are, never what they say.
use super::*;
use podster_core::tags::{normalize_tags, TagError};

/// Erased with a deleted room's content (`room_delete::erase_if_due`), in this order, before the core tables. The room's tags (issue 782): words its owner or admins wrote.
pub(super) const ERASED: &[&str] = &["room_tag"];

/// The room's tags, in the order they were given.
pub(super) fn read(sql: &SqlStorage) -> R<Vec<String>> {
    Ok(
        rows(sql, "SELECT tag FROM room_tag ORDER BY position", vec![])?
            .iter()
            .filter_map(|row| text(&row["tag"]))
            .collect(),
    )
}

/// `PUT tags`: replaces the room's tags with the set given, `{ policy_version, tags: [..] }`. Policy, then the form's version,
/// then core, then the rows. An unchanged set writes nothing and tells no one. Answers `{ tags }` as the room now keeps them.
pub(super) fn handle_set(sql: &SqlStorage, caller: &Caller, body: &Value, now: i64) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::SetTags))?;
    require_policy_version(sql, body)?;
    let fields = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    if fields.keys().any(|k| k != "tags" && k != "policy_version") {
        return Err(ApiError::invalid_argument());
    }
    let given = body["tags"]
        .as_array()
        .ok_or_else(ApiError::invalid_argument)?;
    let given = given
        .iter()
        .map(|tag| tag.as_str().ok_or_else(ApiError::invalid_argument))
        .collect::<R<Vec<&str>>>()?;
    let tags = normalize_tags(given).map_err(|error| match error {
        TagError::InvalidArgument => ApiError::invalid_argument(),
        TagError::LimitExceeded => ApiError::limit_exceeded(),
    })?;
    let prior = read(sql)?;
    if prior != tags {
        exec(sql, "DELETE FROM room_tag", vec![])?;
        for (position, tag) in tags.iter().enumerate() {
            exec(
                sql,
                "INSERT INTO room_tag (tag, position) VALUES (?, ?)",
                vec![tag.as_str().into(), (position as i64).into()],
            )?;
        }
        audit(
            sql,
            caller,
            "workspace.tags_changed",
            "workspace",
            Some(json!({ "count": prior.len() }).to_string()),
            Some(json!({ "count": tags.len() }).to_string()),
            now,
        )?;
        let mut everyone = room_people(sql)?;
        everyone.retain(|principal| *principal != caller.id);
        record_event(
            sql,
            "workspace.tags_changed",
            &caller.id,
            None,
            &Transition::NONE,
            everyone,
            now,
        )?;
    }
    Ok(json!({ "tags": tags }))
}
