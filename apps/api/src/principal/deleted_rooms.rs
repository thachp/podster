//! **The operators' list of deleted rooms awaiting restore** (issue 892; the architect's ruling 93 of 2026-12-10;
//! decision 276): one object for the whole deployment, named [`INDEX`], that lists each room its owner deleted, by ID and
//! when, while its 7 days last, so an operator can find a room to restore without being told its ID. Before it, nothing
//! listed them: each room is its own object.
//!
//! - **A read model, IDs and times only.** It never authorizes: `restoreWorkspace` asks the room itself whether it may be
//!   restored, as before. A row that is stale (a restore whose removal here was lost) only lists a room whose restore then
//!   answers `invalid_transition`.
//! - **Noted by the room's own alarm,** before it gives its organization's room slot back (`room_delete`), and asked again
//!   with the upkeep's backoff until this object answers, so a deleted room is listed before its slot is marked given back.
//!   Noting again is noting once; a room deleted again after a restore is noted with its new time.
//! - **Removed** by the operator's restore once the room answered it, and by the room's own alarm before it erases the
//!   room, best effort: the erasure never waits on this object. Every note, removal and read also drops rows past their 7
//!   days (`podster_core::room_delete::erase_at`), so a row whose removal failed is gone before any list shows it.
//! - **A restore wins over a late note** (PR 1093's review): a restore's removal leaves a tombstone, the time of the
//!   restore, and a note of a delete at or before it is refused, so an alarm that noted a room while it was being
//!   restored can't list it again. A room deleted again after its restore has a later time, and is listed. Tombstones go
//!   after 7 days, when no note they could refuse can still be listed.
//! - Nothing else is kept: no name, no owner, no organization, nothing the room held.
use super::*;

/// The index's object, by name. Not a person's or an agent's ID, so no other route reaches it.
pub(crate) const INDEX: &str = "deleted_rooms_index";
pub(crate) const NOTE: &str = "/internal/deleted-rooms-note";
pub(crate) const FORGET: &str = "/internal/deleted-rooms-forget";
pub(crate) const LIST: &str = "/internal/deleted-rooms-list";

/// The most rooms one read lists, the most recently deleted first.
pub(crate) const LIST_LIMIT: i64 = 200;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS deleted_room (workspace_id TEXT PRIMARY KEY CHECK (length(workspace_id) BETWEEN 1 AND 128),
  deleted_at INTEGER NOT NULL CHECK (typeof(deleted_at) = 'integer'),
  noted_at INTEGER NOT NULL CHECK (typeof(noted_at) = 'integer')) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS restored_room (workspace_id TEXT PRIMARY KEY CHECK (length(workspace_id) BETWEEN 1 AND 128),
  restored_at INTEGER NOT NULL CHECK (typeof(restored_at) = 'integer')) WITHOUT ROWID;
";

/// Drops every row past its 7 days at `now`: a room's whose erasure is due, and a tombstone no listed note can predate.
fn prune(sql: &SqlStorage, now: i64) -> R<()> {
    let oldest = now.saturating_sub(podster_core::room_delete::DELETED_ROOM_KEPT_MS);
    exec(
        sql,
        "DELETE FROM deleted_room WHERE deleted_at <= ?",
        vec![oldest.into()],
    )?;
    exec(
        sql,
        "DELETE FROM restored_room WHERE restored_at <= ?",
        vec![oldest.into()],
    )
}

pub(super) fn handles(path: &str) -> bool {
    matches!(path, NOTE | FORGET | LIST)
}

fn room(body: &Value) -> R<&str> {
    body["workspace_id"]
        .as_str()
        .filter(|id| crate::valid_id(id))
        .ok_or_else(ApiError::invalid_argument)
}

/// Lists a deleted room, or moves its time to a later delete. Answers `{ noted }`: false for a delete a restore already
/// undid (at or before the room's tombstone), or one already past its 7 days. Either way the room's upkeep goes on.
pub(super) fn note(sql: &SqlStorage, body: &Value, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let room = room(body)?;
    let deleted_at = body["deleted_at"]
        .as_i64()
        .filter(|at| *at > 0)
        .ok_or_else(ApiError::invalid_argument)?;
    prune(sql, now)?;
    let undone = !rows(
        sql,
        "SELECT 1 AS r FROM restored_room WHERE workspace_id = ? AND restored_at >= ?",
        vec![room.into(), deleted_at.into()],
    )?
    .is_empty();
    if undone || deleted_at <= now.saturating_sub(podster_core::room_delete::DELETED_ROOM_KEPT_MS) {
        return Ok(json!({ "noted": false }));
    }
    exec(
        sql,
        "INSERT INTO deleted_room (workspace_id, deleted_at, noted_at) VALUES (?1, ?2, ?3)
           ON CONFLICT (workspace_id) DO UPDATE SET deleted_at = max(deleted_at, ?2), noted_at = ?3",
        vec![room.into(), deleted_at.into(), now.into()],
    )?;
    Ok(json!({ "noted": true }))
}

/// Takes a room off the list: after its restore (`restored: true`), leaving a tombstone at `now` so a late note of the
/// delete it undid is refused; and before its erasure, with none. Forgetting one not listed changes nothing.
pub(super) fn forget(sql: &SqlStorage, body: &Value, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let room = room(body)?;
    exec(
        sql,
        "DELETE FROM deleted_room WHERE workspace_id = ?",
        vec![room.into()],
    )?;
    if body["restored"] == Value::Bool(true) {
        exec(
            sql,
            "INSERT INTO restored_room (workspace_id, restored_at) VALUES (?1, ?2)
               ON CONFLICT (workspace_id) DO UPDATE SET restored_at = max(restored_at, ?2)",
            vec![room.into(), now.into()],
        )?;
    }
    prune(sql, now)?;
    Ok(json!({ "forgotten": true }))
}

/// The rooms still inside their 7 days at `now`, the most recently deleted first, at most [`LIST_LIMIT`]. Rows past their
/// window are dropped first: their rooms' erasure is due, so no restore can succeed.
pub(super) fn list(sql: &SqlStorage, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    prune(sql, now)?;
    let listed = rows(
        sql,
        "SELECT workspace_id, deleted_at FROM deleted_room ORDER BY deleted_at DESC, workspace_id LIMIT ?",
        vec![LIST_LIMIT.into()],
    )?
    .iter()
    .map(|row| {
        let deleted_at = int(&row["deleted_at"]);
        json!({
            "workspace_id": row["workspace_id"],
            "deleted_at": deleted_at,
            "restorable_until": podster_core::room_delete::erase_at(deleted_at),
        })
    })
    .collect::<Vec<Value>>();
    Ok(json!({ "workspaces": listed }))
}

/// Calls the deployment's one index, [`INDEX`].
pub(crate) async fn call(env: &Env, path: &str, body: &Value) -> R<Value> {
    let mut answer = internal(env, INDEX, path, body).await?;
    if answer.status_code() != 200 {
        return Err(ApiError::internal("the deleted rooms index didn't answer"));
    }
    Ok(answer.json().await?)
}
