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
//!
//! **Rooms erased while still owing deletions** (issue 892; the architect's ruling of 2026-12-12, option a, after PR
//! 1142): a room whose 7 days end while its app's store or managed databases are still owed their deletion isn't
//! forgotten. Before its erasure its alarm records it here as **owing** ([`OWING`]): its ID, when it was deleted, how
//! many deletions it owes and since when, in `owing_room`, apart from the restorable rooms so no restore list shows it.
//! The erasure waits for that note, retried with the upkeep's backoff, so what is owed is never only in a log line. Each
//! later alarm of the erased room that changes what it owes notes it again, and its last confirmed delete (databases and
//! stores both count) notes nothing owed, which removes it.
//!
//! - **The wake source** ([`wake_owing`]): nothing else would wake an erased room whose deletions wait on
//!   `APP_SERVICES`, since its alarm arms only while the job can run. The Worker's hourly schedule reads the rooms due a
//!   wake here ([`OWING_DUE`]) and asks each room what it owes, which arms its alarm; then records the answers here
//!   ([`OWING_WOKEN`]): a room that owes nothing is removed, one that didn't answer waits longer each time. **Only while
//!   `APP_SERVICES` is on and a D1 credential is configured;** while off, nothing is called, not even this object.
//! - **Operators read it** (`listOwingDeletedWorkspaces`, [`OWING_LIST`]): IDs, counts and times only. A read model: it
//!   authorizes nothing, and a stale row only wakes a room that answers it owes nothing, which removes the row.
use super::*;

/// The index's object, by name. Not a person's or an agent's ID, so no other route reaches it.
pub(crate) const INDEX: &str = "deleted_rooms_index";
pub(crate) const NOTE: &str = "/internal/deleted-rooms-note";
pub(crate) const FORGET: &str = "/internal/deleted-rooms-forget";
pub(crate) const LIST: &str = "/internal/deleted-rooms-list";
pub(crate) const OWING: &str = "/internal/deleted-rooms-owing";
pub(crate) const OWING_LIST: &str = "/internal/deleted-rooms-owing-list";
pub(crate) const OWING_DUE: &str = "/internal/deleted-rooms-owing-due";
pub(crate) const OWING_WOKEN: &str = "/internal/deleted-rooms-owing-woken";

/// The most owing rooms one wake pass asks, the longest waiting first.
pub(crate) const WAKE_BATCH: i64 = 50;
/// How long after a room answered it is due its next wake: a little under the hourly schedule, so each pass asks it.
pub(crate) const WAKE_EVERY_MS: i64 = 55 * 60 * 1000;
/// The longest a room that keeps not answering waits for its next wake.
pub(crate) const WAKE_MAX_WAIT_MS: i64 = 24 * 60 * 60 * 1000;
/// The most deletions one room can owe, a bound on what a note may say: a room has one store a label and at most a
/// handful of databases.
const OWED_MAX: i64 = 10_000;

/// The most rooms one read lists, the most recently deleted first.
pub(crate) const LIST_LIMIT: i64 = 200;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS deleted_room (workspace_id TEXT PRIMARY KEY CHECK (length(workspace_id) BETWEEN 1 AND 128),
  deleted_at INTEGER NOT NULL CHECK (typeof(deleted_at) = 'integer'),
  noted_at INTEGER NOT NULL CHECK (typeof(noted_at) = 'integer')) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS restored_room (workspace_id TEXT PRIMARY KEY CHECK (length(workspace_id) BETWEEN 1 AND 128),
  restored_at INTEGER NOT NULL CHECK (typeof(restored_at) = 'integer')) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS owing_room (workspace_id TEXT PRIMARY KEY CHECK (length(workspace_id) BETWEEN 1 AND 128),
  deleted_at INTEGER NOT NULL CHECK (typeof(deleted_at) = 'integer'),
  owed INTEGER NOT NULL CHECK (typeof(owed) = 'integer' AND owed >= 1),
  oldest_owed_at INTEGER NOT NULL CHECK (typeof(oldest_owed_at) = 'integer'),
  noted_at INTEGER NOT NULL CHECK (typeof(noted_at) = 'integer'),
  wake_attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(wake_attempts) = 'integer' AND wake_attempts >= 0),
  next_wake_at INTEGER NOT NULL CHECK (typeof(next_wake_at) = 'integer')) WITHOUT ROWID;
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
    matches!(
        path,
        NOTE | FORGET | LIST | OWING | OWING_LIST | OWING_DUE | OWING_WOKEN
    )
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
/// delete it undid is refused; and before its erasure, with none. Forgetting one not listed changes nothing. An owing row
/// goes too (PR 1154's review): a room is forgotten only when it owes nothing, so this clears one left by an erasure that
/// noted owing and then didn't commit, without waiting for a wake.
pub(super) fn forget(sql: &SqlStorage, body: &Value, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let room = room(body)?;
    exec(
        sql,
        "DELETE FROM deleted_room WHERE workspace_id = ?",
        vec![room.into()],
    )?;
    exec(
        sql,
        "DELETE FROM owing_room WHERE workspace_id = ?",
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

/// A count of deletions owed, as a note or a room's answer says it: an integer from 0 to [`OWED_MAX`].
fn owed_count(value: &Value) -> Option<i64> {
    value.as_i64().filter(|owed| (0..=OWED_MAX).contains(owed))
}

/// What a room owes and since when, as a note or its answer says it: `None` when it isn't of that form. Nothing owed
/// carries no time; anything owed carries a positive one.
fn owed_of(body: &Value) -> Option<(i64, Option<i64>)> {
    let owed = owed_count(&body["owed"])?;
    let oldest = body["oldest_owed_at"].as_i64().filter(|at| *at > 0);
    match (owed, oldest) {
        (0, _) => Some((0, None)),
        (_, Some(at)) => Some((owed, Some(at))),
        _ => None,
    }
}

/// An erased room records what it still owes (ruling of 2026-12-12): off the restorable list, and listed as owing with
/// its count and oldest owed time, due a wake at once. Nothing owed removes it. Noting again is idempotent: the room's
/// latest note is what it owes now, read from its own records, so it replaces the last; a wake already due stays due.
/// Answers `{ owing }`.
pub(super) fn owing(sql: &SqlStorage, body: &Value, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let room = room(body)?;
    let deleted_at = body["deleted_at"]
        .as_i64()
        .filter(|at| *at > 0)
        .ok_or_else(ApiError::invalid_argument)?;
    let (owed, oldest) = owed_of(body).ok_or_else(ApiError::invalid_argument)?;
    exec(
        sql,
        "DELETE FROM deleted_room WHERE workspace_id = ?",
        vec![room.into()],
    )?;
    let Some(oldest) = oldest else {
        exec(
            sql,
            "DELETE FROM owing_room WHERE workspace_id = ?",
            vec![room.into()],
        )?;
        prune(sql, now)?;
        return Ok(json!({ "owing": false }));
    };
    exec(
        sql,
        "INSERT INTO owing_room (workspace_id, deleted_at, owed, oldest_owed_at, noted_at, wake_attempts, next_wake_at)
           VALUES (?1, ?2, ?3, ?4, ?5, 0, ?5)
           ON CONFLICT (workspace_id) DO UPDATE SET owed = ?3, oldest_owed_at = ?4, noted_at = ?5",
        vec![
            room.into(),
            deleted_at.into(),
            owed.into(),
            oldest.into(),
            now.into(),
        ],
    )?;
    prune(sql, now)?;
    Ok(json!({ "owing": true }))
}

/// The rooms erased while owing deletions, the longest owing first, at most [`LIST_LIMIT`]: `{ workspace_id,
/// deleted_at, owed, oldest_owed_at }` each. IDs, counts and times only.
pub(super) fn owing_list(sql: &SqlStorage) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let listed = rows(
        sql,
        "SELECT workspace_id, deleted_at, owed, oldest_owed_at FROM owing_room ORDER BY oldest_owed_at, workspace_id LIMIT ?",
        vec![LIST_LIMIT.into()],
    )?
    .iter()
    .map(|row| {
        json!({
            "workspace_id": row["workspace_id"],
            "deleted_at": int(&row["deleted_at"]),
            "owed": int(&row["owed"]),
            "oldest_owed_at": int(&row["oldest_owed_at"]),
        })
    })
    .collect::<Vec<Value>>();
    Ok(json!({ "workspaces": listed }))
}

/// The owing rooms due a wake at `now`, the longest waiting first, at most [`WAKE_BATCH`], by ID only.
pub(super) fn owing_due(sql: &SqlStorage, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let due = rows(
        sql,
        "SELECT workspace_id FROM owing_room WHERE next_wake_at <= ? ORDER BY next_wake_at, workspace_id LIMIT ?",
        vec![now.into(), WAKE_BATCH.into()],
    )?
    .iter()
    .filter_map(|row| text(&row["workspace_id"]))
    .collect::<Vec<String>>();
    Ok(json!({ "workspaces": due }))
}

/// How long a room that didn't answer `attempts` wakes in a row waits for the next: [`WAKE_EVERY_MS`] doubled for each,
/// up to [`WAKE_MAX_WAIT_MS`].
pub(crate) fn wake_wait_ms(attempts: i64) -> i64 {
    let doublings = attempts.clamp(0, 16) as u32;
    WAKE_EVERY_MS
        .saturating_mul(1_i64 << doublings)
        .min(WAKE_MAX_WAIT_MS)
}

/// Records a wake pass's answers, `{ results: [{ workspace_id, owed, oldest_owed_at } | { workspace_id, failed: true }] }`.
/// A room that answered it owes nothing is removed; one that answered has its count and time, read from its own
/// records, and is due again after [`WAKE_EVERY_MS`]; one that didn't answer waits longer each time. Only a row still here is changed: a
/// room its own note removed meanwhile stays removed. Answers `{ recorded }`.
pub(super) fn owing_woken(sql: &SqlStorage, body: &Value, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let results = body["results"]
        .as_array()
        .filter(|list| list.len() as i64 <= WAKE_BATCH)
        .ok_or_else(ApiError::invalid_argument)?;
    let mut recorded = 0;
    for result in results {
        let room = room(result)?;
        let failed = result["failed"] == Value::Bool(true);
        let answer = if failed {
            None
        } else {
            Some(owed_of(result).ok_or_else(ApiError::invalid_argument)?)
        };
        let Some(attempts) = rows(
            sql,
            "SELECT wake_attempts FROM owing_room WHERE workspace_id = ?",
            vec![room.into()],
        )?
        .first()
        .map(|row| int(&row["wake_attempts"])) else {
            continue;
        };
        let Some(answer) = answer else {
            let next = now.saturating_add(wake_wait_ms(attempts.saturating_add(1)));
            exec(
                sql,
                "UPDATE owing_room SET wake_attempts = wake_attempts + 1, next_wake_at = ? WHERE workspace_id = ?",
                vec![next.into(), room.into()],
            )?;
            recorded += 1;
            continue;
        };
        match answer {
            (_, None) => exec(
                sql,
                "DELETE FROM owing_room WHERE workspace_id = ?",
                vec![room.into()],
            )?,
            (owed, Some(oldest)) => exec(
                sql,
                "UPDATE owing_room SET owed = ?1, oldest_owed_at = ?2, wake_attempts = 0,
                   next_wake_at = ?3 WHERE workspace_id = ?4",
                vec![
                    owed.into(),
                    oldest.into(),
                    now.saturating_add(WAKE_EVERY_MS).into(),
                    room.into(),
                ],
            )?,
        }
        recorded += 1;
    }
    Ok(json!({ "recorded": recorded }))
}

/// Asks one room what it still owes, by its own route, which arms its alarm for the deletion job: `None` when it gave
/// no answer of the expected form.
async fn wake_room(env: &Env, room: &str) -> Option<Value> {
    let asked = async {
        let stub = env
            .durable_object("WORKSPACE")?
            .id_from_name(room)?
            .get_stub()?;
        let mut init = RequestInit::new();
        init.with_method(Method::Post).with_body(Some("{}".into()));
        let mut answer = stub
            .fetch_with_request(Request::new_with_init(
                &format!(
                    "https://workspace{}",
                    crate::workspace::INTERNAL_ROOM_DELETION_OWING
                ),
                &init,
            )?)
            .await?;
        if answer.status_code() != 200 {
            return Err(ApiError::internal("room didn't answer"));
        }
        Ok::<Value, ApiError>(answer.json().await?)
    };
    let answer = asked.await.ok()?;
    let (owed, oldest) = owed_of(&answer)?;
    Some(json!({ "owed": owed, "oldest_owed_at": oldest }))
}

/// **The wake source** for erased rooms owing deletions (ruling of 2026-12-12), from the Worker's hourly schedule. Only
/// while `APP_SERVICES` is on and a D1 credential is configured: otherwise it returns before it calls any object, so
/// while off nothing runs. Each room due a wake is asked what it owes, which arms its alarm; the answers are recorded in
/// the index, one that didn't answer waiting longer each time. Logs carry room IDs and counts only.
pub(crate) async fn wake_owing(env: &Env) {
    if !crate::app_services::switched_on(env).await
        || crate::app_stores::StoreProvider::from_env(env).is_none()
    {
        return;
    }
    let due = match call(env, OWING_DUE, &json!({})).await {
        Ok(due) => due,
        Err(error) => {
            console_error!(
                "{}",
                json!({ "at": "deleted_rooms.wake", "code": error.code().unwrap_or("internal_error") })
            );
            return;
        }
    };
    let rooms = due["workspaces"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if rooms.is_empty() {
        return;
    }
    let mut results = Vec::with_capacity(rooms.len());
    let mut failed = 0;
    for room in &rooms {
        match wake_room(env, room).await {
            Some(answer) => results.push(json!({
                "workspace_id": room,
                "owed": answer["owed"],
                "oldest_owed_at": answer["oldest_owed_at"],
            })),
            None => {
                failed += 1;
                console_error!(
                    "{}",
                    json!({ "at": "deleted_rooms.wake_failed", "ws": room })
                );
                results.push(json!({ "workspace_id": room, "failed": true }));
            }
        }
    }
    if let Err(error) = call(env, OWING_WOKEN, &json!({ "results": results })).await {
        console_error!(
            "{}",
            json!({ "at": "deleted_rooms.wake", "code": error.code().unwrap_or("internal_error") })
        );
        return;
    }
    console_log!(
        "{}",
        json!({ "at": "deleted_rooms.wake", "asked": rooms.len(), "failed": failed })
    );
}

/// Calls the deployment's one index, [`INDEX`].
pub(crate) async fn call(env: &Env, path: &str, body: &Value) -> R<Value> {
    let mut answer = internal(env, INDEX, path, body).await?;
    if answer.status_code() != 200 {
        return Err(ApiError::internal("the deleted rooms index didn't answer"));
    }
    Ok(answer.json().await?)
}
