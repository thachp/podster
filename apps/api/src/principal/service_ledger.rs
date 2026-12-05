//! The deployment's ledger of managed service databases (issue 892; `docs/spec/MANAGED-SERVICES.md` sections 6 and 7,
//! decision 279; slice 1 of `docs/spec/MANAGED-SERVICES-BUILD.md`): one object for the whole deployment, named [`LEDGER`],
//! that holds the limits no single room can see. **Every create of a service database is reserved here first,** in one
//! transaction, so two rooms can't both take the last place: at most `DEPLOYMENT_DATABASES` databases, and at most the
//! owner's spend ceiling of 25 USD a month committed (`podster_core::app_services::ledger_allows`).
//!
//! - **A reservation per database name.** Asking again for a name already held is taken again without counting twice.
//! - **Released** only by the room that holds it, and only when no create was sent or D1 said in so many words that it
//!   made nothing. A create whose answer was lost keeps its place
//!   until a later slice settles it; a release that never arrives leaves it counting, which fails closed.
//! - **Database names and room IDs only,** never a binding name or a D1 ID.
use super::*;

/// The ledger's object, by name. Not a person's or an agent's ID, so no other route reaches it.
pub(crate) const LEDGER: &str = "app_services_ledger";
pub(crate) const RESERVE: &str = "/internal/service-ledger-reserve";
pub(crate) const RELEASE: &str = "/internal/service-ledger-release";

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS service_ledger (resource_name TEXT PRIMARY KEY CHECK (length(resource_name) BETWEEN 1 AND 64),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 128),
  reserved_at INTEGER NOT NULL) WITHOUT ROWID;
";

pub(super) fn handles(path: &str) -> bool {
    matches!(path, RESERVE | RELEASE)
}

fn field<'a>(body: &'a Value, name: &str) -> R<&'a str> {
    body[name]
        .as_str()
        .filter(|v| !v.is_empty() && v.len() <= 128)
        .ok_or_else(ApiError::invalid_argument)
}

/// Reserves the database's place under the deployment's limits, or answers `{ "reserved": false, "reason" }`.
pub(super) fn reserve(sql: &SqlStorage, body: &Value, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let name = field(body, "resource_name")?;
    let room = field(body, "workspace_id")?;
    if !podster_core::app_services::is_resource_name(name) {
        return Err(ApiError::invalid_argument());
    }
    let held = rows(
        sql,
        "SELECT workspace_id FROM service_ledger WHERE resource_name = ?",
        vec![name.into()],
    )?;
    if let Some(row) = held.first() {
        // A name is one room's: another room asking for it is refused, never counted twice.
        return Ok(json!({ "reserved": row["workspace_id"].as_str() == Some(room) }));
    }
    let count = rows(sql, "SELECT COUNT(*) AS n FROM service_ledger", vec![])?
        .first()
        .map_or(0, |row| int(&row["n"]).max(0) as u64);
    if let Err(refusal) = podster_core::app_services::ledger_allows(count) {
        return Ok(json!({ "reserved": false, "reason": refusal.code() }));
    }
    exec(
        sql,
        "INSERT INTO service_ledger (resource_name, workspace_id, reserved_at) VALUES (?, ?, ?)",
        vec![name.into(), room.into(), now.into()],
    )?;
    Ok(json!({ "reserved": true }))
}

/// Gives a database's place back, only to the room that holds it: another room naming it releases nothing. Releasing
/// twice is releasing once. Answers whether a place was given back.
pub(super) fn release(sql: &SqlStorage, body: &Value) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let name = field(body, "resource_name")?;
    let room = field(body, "workspace_id")?;
    let held = !rows(
        sql,
        "SELECT 1 AS h FROM service_ledger WHERE resource_name = ? AND workspace_id = ?",
        vec![name.into(), room.into()],
    )?
    .is_empty();
    exec(
        sql,
        "DELETE FROM service_ledger WHERE resource_name = ? AND workspace_id = ?",
        vec![name.into(), room.into()],
    )?;
    Ok(json!({ "released": held }))
}

/// Calls the ledger named `name`: [`LEDGER`], or in test builds a room's own.
pub(crate) async fn call(env: &Env, name: &str, path: &str, body: &Value) -> R<Value> {
    let mut answer = internal(env, name, path, body).await?;
    if answer.status_code() != 200 {
        return Err(ApiError::internal("the service ledger didn't answer"));
    }
    Ok(answer.json().await?)
}
