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
use super::*;

pub(crate) const ADD: &str = "/internal/paid-work-add";
pub(crate) const LIST: &str = "/internal/paid-work-list";

/// Rows kept at most. The pilot allows 3 open funded tasks per payee, so this is years of work.
const CAPACITY: i64 = 500;
/// Rows one read answers, newest first.
pub(crate) const READ_MAX: i64 = 50;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS paid_work_owner (id INTEGER PRIMARY KEY CHECK (id = 1),
  person_id TEXT NOT NULL CHECK (length(person_id) BETWEEN 5 AND 128 AND substr(person_id, 1, 4) = 'per_'));
CREATE TABLE IF NOT EXISTS paid_work (payment_id TEXT PRIMARY KEY CHECK (length(payment_id) = 36 AND substr(payment_id, 1, 4) = 'pay_'),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 128),
  task_id TEXT NOT NULL CHECK (length(task_id) BETWEEN 1 AND 128),
  added_at INTEGER NOT NULL CHECK (typeof(added_at) = 'integer')) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS paid_work_added ON paid_work (added_at);
";

pub(super) fn handles(path: &str) -> bool {
    matches!(path, ADD | LIST)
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

/// The newest rows, at most [`READ_MAX`]. A person with none, or no table yet, gets none, and nothing is made.
pub(super) fn list(sql: &SqlStorage, body: &Value) -> R<Value> {
    let person = body["person"].as_str().unwrap_or_default();
    owner_allowed(sql, person)?;
    if !has_table(sql, "paid_work")? {
        return Ok(json!({ "items": [] }));
    }
    let found = rows(
        sql,
        "SELECT payment_id, workspace_id, task_id FROM paid_work ORDER BY added_at DESC, payment_id DESC LIMIT ?",
        vec![READ_MAX.into()],
    )?;
    Ok(json!({ "items": found }))
}
