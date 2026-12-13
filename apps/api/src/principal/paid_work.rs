//! A payee's index of their paid work (issue 846, slice P9b; PAID-TASKS-SCREENS.md section 6 and the owner's answer to its
//! question 4), in their own Principal: one row a payment record a room locked them to, so `GET /v1/me/payments` knows which
//! rooms to ask.
//!
//! - **IDs and a time only.** The record's ID, its room and its task, and when the row was written. Never an amount, a
//!   state, a name, a title or a Stripe ID: each room answers those, from its own record, every time the list is read.
//! - **Routing, never authority.** A room writes a row before it commits a checkout that locks this person as the payee, so
//!   a row can name a record that never locked them, or no longer does. That's harmless: the read asks the room, and the
//!   room answers an entry only while its record's payee is this person.
//! - **Persons only, made when first needed**, as this object's other tables are, so it has no numbered step. An agent's
//!   object, which holds a connection, refuses. At most [`CAPACITY`] rows; past that, the oldest goes first.
//! - **Filled once for records locked before it was kept** (slice P8c, [`backfill`]): on the person's first read, the
//!   Worker asks the pilot's ledger which records named them as payee and each record's room for its task, then hands the
//!   rows here with whether every room answered. Only a whole pass marks the index filled (`paid_work_backfill`); one that
//!   isn't is tried again on the next read. The rows are routing as any other: the read still asks each room.
use super::*;

pub(crate) const ADD: &str = "/internal/paid-work-add";
pub(crate) const LIST: &str = "/internal/paid-work-list";
pub(crate) const BACKFILL: &str = "/internal/paid-work-backfill";

/// Rows kept at most. The pilot allows 3 open funded tasks per payee, so this is years of work.
const CAPACITY: i64 = 500;
/// Rows one page answers, newest first; `next_before` reads the next (`GET /v1/me/payments`'s `before`).
pub(crate) const READ_MAX: i64 = 50;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS paid_work_owner (id INTEGER PRIMARY KEY CHECK (id = 1),
  person_id TEXT NOT NULL CHECK (length(person_id) BETWEEN 5 AND 128 AND substr(person_id, 1, 4) = 'per_'));
CREATE TABLE IF NOT EXISTS paid_work (payment_id TEXT PRIMARY KEY CHECK (length(payment_id) = 36 AND substr(payment_id, 1, 4) = 'pay_'),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 128),
  task_id TEXT NOT NULL CHECK (length(task_id) BETWEEN 1 AND 128),
  added_at INTEGER NOT NULL CHECK (typeof(added_at) = 'integer')) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS paid_work_added ON paid_work (added_at);
CREATE TABLE IF NOT EXISTS paid_work_backfill (id INTEGER PRIMARY KEY CHECK (id = 1),
  done_at INTEGER NOT NULL CHECK (typeof(done_at) = 'integer'));
";

pub(super) fn handles(path: &str) -> bool {
    matches!(path, ADD | LIST | BACKFILL)
}

/// Calls the person's own object.
pub(crate) async fn call(env: &Env, person: &str, path: &str, body: &Value) -> R<Response> {
    internal(env, person, path, body).await
}

fn id<'a>(body: &'a Value, name: &str) -> R<&'a str> {
    body[name]
        .as_str()
        .filter(|v| crate::valid_id(v))
        .ok_or_else(ApiError::invalid_argument)
}

/// The person whose object this is, and the row that says so, or a refusal for an agent's object or another person's.
fn owner_allowed(sql: &SqlStorage, person: &str) -> R<()> {
    if !crate::payouts::is_person_id(person) || is_initialized(sql)? {
        return Err(ApiError::not_found());
    }
    if has_table(sql, "paid_work_owner")? {
        let held = rows(sql, "SELECT person_id FROM paid_work_owner", vec![])?;
        if held
            .first()
            .is_some_and(|r| r["person_id"].as_str() != Some(person))
        {
            return Err(ApiError::internal("paid work of another person"));
        }
    }
    Ok(())
}

/// Adds a record's row, once. A row already there keeps its time.
pub(super) fn add(sql: &SqlStorage, body: &Value, now: i64) -> R<Value> {
    let person = body["person"].as_str().unwrap_or_default();
    owner_allowed(sql, person)?;
    let payment = id(body, "payment_id")?;
    let room = id(body, "workspace_id")?;
    let task = id(body, "task_id")?;
    if !payment.starts_with("pay_") || payment.len() != 36 {
        return Err(ApiError::invalid_argument());
    }
    exec(sql, SCHEMA, vec![])?;
    exec(
        sql,
        "INSERT OR IGNORE INTO paid_work_owner (id, person_id) VALUES (1, ?)",
        vec![person.into()],
    )?;
    exec(
        sql,
        "INSERT OR IGNORE INTO paid_work (payment_id, workspace_id, task_id, added_at) VALUES (?, ?, ?, ?)",
        vec![payment.into(), room.into(), task.into(), now.into()],
    )?;
    exec(
        sql,
        "DELETE FROM paid_work WHERE payment_id IN (SELECT payment_id FROM paid_work ORDER BY added_at DESC, payment_id DESC LIMIT -1 OFFSET ?)",
        vec![CAPACITY.into()],
    )?;
    Ok(json!({ "added": true }))
}

/// A page of rows, newest first, at most [`READ_MAX`], and whether the index was filled for records locked before it was
/// kept. `before`, when given, is the `next_before` of the page before: the row it names and every newer one are left out,
/// so pages never repeat or skip a row however rows are added meanwhile (a new row is always newer). `next_before` names the
/// page's last row while an older one follows, and is null once none does. A person with none, or no table yet, gets none,
/// and nothing is made.
pub(super) fn list(sql: &SqlStorage, body: &Value) -> R<Value> {
    let person = body["person"].as_str().unwrap_or_default();
    owner_allowed(sql, person)?;
    let before = match &body["before"] {
        Value::Null => None,
        cursor => Some(
            cursor
                .as_str()
                .and_then(parse_cursor)
                .ok_or_else(ApiError::invalid_argument)?,
        ),
    };
    let backfilled = has_table(sql, "paid_work_backfill")?
        && !rows(sql, "SELECT 1 FROM paid_work_backfill", vec![])?.is_empty();
    if !has_table(sql, "paid_work")? {
        return Ok(json!({ "items": [], "backfilled": backfilled, "next_before": null }));
    }
    let mut found = match before {
        None => rows(
            sql,
            "SELECT payment_id, workspace_id, task_id, added_at FROM paid_work ORDER BY added_at DESC, payment_id DESC LIMIT ?",
            vec![(READ_MAX + 1).into()],
        )?,
        Some((at, payment)) => rows(
            sql,
            "SELECT payment_id, workspace_id, task_id, added_at FROM paid_work WHERE added_at < ? OR (added_at = ? AND payment_id < ?)
               ORDER BY added_at DESC, payment_id DESC LIMIT ?",
            vec![at.into(), at.into(), payment.into(), (READ_MAX + 1).into()],
        )?,
    };
    let more = found.len() as i64 > READ_MAX;
    found.truncate(READ_MAX as usize);
    let next_before = match found.last() {
        Some(last) if more => Value::from(cursor_of(
            last["added_at"].as_i64().unwrap_or_default(),
            last["payment_id"].as_str().unwrap_or_default(),
        )),
        _ => Value::Null,
    };
    let items: Vec<Value> = found
        .into_iter()
        .map(|row| json!({ "payment_id": row["payment_id"], "workspace_id": row["workspace_id"], "task_id": row["task_id"] }))
        .collect();
    Ok(json!({ "items": items, "backfilled": backfilled, "next_before": next_before }))
}

/// A page cursor: a row's `added_at` and its record's ID, as `<added_at>_<payment_id>`. Opaque to readers.
pub(crate) fn cursor_of(added_at: i64, payment: &str) -> String {
    format!("{added_at}_{payment}")
}

/// The row a cursor names, or `None` for anything [`cursor_of`] wouldn't have made.
pub(crate) fn parse_cursor(cursor: &str) -> Option<(i64, String)> {
    let (at, payment) = cursor.split_once('_')?;
    let valid_at = !at.is_empty() && at.len() <= 16 && at.bytes().all(|b| b.is_ascii_digit());
    let valid_payment = payment.len() == 36
        && payment.starts_with("pay_")
        && payment[4..]
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    if !valid_at || !valid_payment {
        return None;
    }
    Some((at.parse().ok()?, payment.to_string()))
}

/// Slice P8c: the rows of records locked before this index was kept, as the Worker found them through the pilot's ledger and
/// each record's room, each added once at the time its record was reserved (a row already there keeps its own), the oldest
/// trimmed past [`CAPACITY`] as ever. `complete` says every room answered: only then is the index marked filled, so a pass
/// that missed a room is made again on the next read. At most [`CAPACITY`] rows a call.
pub(super) fn backfill(sql: &SqlStorage, body: &Value, now: i64) -> R<Value> {
    let person = body["person"].as_str().unwrap_or_default();
    owner_allowed(sql, person)?;
    let items = body["items"]
        .as_array()
        .filter(|items| items.len() as i64 <= CAPACITY)
        .ok_or_else(ApiError::invalid_argument)?;
    let complete = body["complete"]
        .as_bool()
        .ok_or_else(ApiError::invalid_argument)?;
    let mut checked = Vec::with_capacity(items.len());
    for item in items {
        let payment = id(item, "payment_id")?;
        let room = id(item, "workspace_id")?;
        let task = id(item, "task_id")?;
        if !payment.starts_with("pay_") || payment.len() != 36 {
            return Err(ApiError::invalid_argument());
        }
        let at = item["added_at"]
            .as_i64()
            .filter(|at| *at >= 0 && *at <= now)
            .ok_or_else(ApiError::invalid_argument)?;
        checked.push((payment, room, task, at));
    }
    exec(sql, SCHEMA, vec![])?;
    exec(
        sql,
        "INSERT OR IGNORE INTO paid_work_owner (id, person_id) VALUES (1, ?)",
        vec![person.into()],
    )?;
    for (payment, room, task, at) in checked {
        exec(
            sql,
            "INSERT OR IGNORE INTO paid_work (payment_id, workspace_id, task_id, added_at) VALUES (?, ?, ?, ?)",
            vec![payment.into(), room.into(), task.into(), at.into()],
        )?;
    }
    exec(
        sql,
        "DELETE FROM paid_work WHERE payment_id IN (SELECT payment_id FROM paid_work ORDER BY added_at DESC, payment_id DESC LIMIT -1 OFFSET ?)",
        vec![CAPACITY.into()],
    )?;
    if complete {
        exec(
            sql,
            "INSERT OR IGNORE INTO paid_work_backfill (id, done_at) VALUES (1, ?)",
            vec![now.into()],
        )?;
    }
    Ok(json!({ "backfilled": complete }))
}
