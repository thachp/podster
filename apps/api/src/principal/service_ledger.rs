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
//! - **Since slice 3, app stores count too** (the build plan's question 4): `store_ledger` notes each `podster-store-` name
//!   a room records, from the store reconcile's hourly walk and from the room as its create is sent, whether or not
//!   `APP_SERVICES` is on (ruling 117), and drops it once the room's record says it is gone. A store is never refused
//!   here, only counted: a reservation counts service databases and stores together against the deployment cap and the
//!   owner's ceiling (`ledger_allows_with_stores`).
//! - **No reservation until the stores are counted** (ruling 117, F-2 of the managed services review): stores made
//!   before the ledger counted them are noted only as the walk reaches them, so until one whole walk has noted every
//!   room's store, `stores_counted` holds no row and every reservation answers `stores_uncounted`, sending nothing
//!   (`podster_core::app_services::reserve_allows`). The store reconcile writes the row at the end of such a walk
//!   ([`STORES_COUNTED`]). It is never taken away: stores are noted from then on as they are made.
//! - **What D1 lists counts too** (ruling 117's addendum on F-2): each pass of the store reconcile sends the
//!   `podster-store-` names on its whole list of D1's databases ([`LISTED_STORES`]), and the ledger keeps the latest
//!   such list. A reservation counts the stores the rooms record and the stores D1 lists together, each name once, so
//!   an orphan store no room records still takes its place under the deployment cap and the owner's ceiling. Until a
//!   list has arrived, nothing is reserved (`stores_uncounted`), as before a whole walk.
//! - **A confirmed delete gives a place back** (slice 3): the room's deletion job releases a service database's name
//!   once D1 said gone twice, ten minutes apart, or at once for a name no create was ever sent under.
//! - **Database names and room IDs only,** never a binding name or a D1 ID.
use super::*;

/// The ledger's object, by name. Not a person's or an agent's ID, so no other route reaches it.
pub(crate) const LEDGER: &str = "app_services_ledger";
pub(crate) const RESERVE: &str = "/internal/service-ledger-reserve";
pub(crate) const RELEASE: &str = "/internal/service-ledger-release";
pub(crate) const NOTE_STORE: &str = "/internal/service-ledger-note-store";
pub(crate) const STORES_COUNTED: &str = "/internal/service-ledger-stores-counted";
pub(crate) const LISTED_STORES: &str = "/internal/service-ledger-listed-stores";
/// The most names one list may send: the longest whole list the reconcile reads.
const LISTED_MAX: usize =
    podster_core::app_store::LIST_PAGE * podster_core::app_store::MAX_LIST_PAGES;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS service_ledger (resource_name TEXT PRIMARY KEY CHECK (length(resource_name) BETWEEN 1 AND 64),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 128),
  reserved_at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS store_ledger (resource_name TEXT PRIMARY KEY CHECK (length(resource_name) BETWEEN 1 AND 64),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 128),
  noted_at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS stores_counted (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  walk INTEGER NOT NULL CHECK (typeof(walk) = 'integer' AND walk >= 1), counted_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS listed_store (resource_name TEXT PRIMARY KEY CHECK (length(resource_name) BETWEEN 1 AND 64))
  WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS stores_listed (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  listed_at INTEGER NOT NULL);
";

pub(super) fn handles(path: &str) -> bool {
    matches!(
        path,
        RESERVE | RELEASE | NOTE_STORE | STORES_COUNTED | LISTED_STORES
    )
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
    let count = |table: &str| -> R<u64> {
        Ok(
            rows(sql, &format!("SELECT COUNT(*) AS n FROM {table}"), vec![])?
                .first()
                .map_or(0, |row| int(&row["n"]).max(0) as u64),
        )
    };
    // Counted only once a whole walk noted every room's store and a whole list of D1's has arrived (ruling 117 and its
    // addendum on F-2).
    let stores_counted = !rows(sql, "SELECT 1 AS c FROM stores_counted", vec![])?.is_empty()
        && !rows(sql, "SELECT 1 AS c FROM stores_listed", vec![])?.is_empty();
    // The stores the rooms record and the ones D1 lists, each name once: an orphan no room records counts too.
    let stores = count(
        "(SELECT resource_name FROM store_ledger UNION SELECT resource_name FROM listed_store)",
    )?;
    if let Err(refusal) =
        podster_core::app_services::reserve_allows(count("service_ledger")?, stores, stores_counted)
    {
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
/// twice is releasing once. A store's name is dropped from `store_ledger` the same way. Answers whether a place was
/// given back.
pub(super) fn release(sql: &SqlStorage, body: &Value) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let name = field(body, "resource_name")?;
    let room = field(body, "workspace_id")?;
    let table = if podster_core::app_store::is_store_name(name) {
        "store_ledger"
    } else {
        "service_ledger"
    };
    let held = !rows(
        sql,
        &format!("SELECT 1 AS h FROM {table} WHERE resource_name = ? AND workspace_id = ?"),
        vec![name.into(), room.into()],
    )?
    .is_empty();
    exec(
        sql,
        &format!("DELETE FROM {table} WHERE resource_name = ? AND workspace_id = ?"),
        vec![name.into(), room.into()],
    )?;
    Ok(json!({ "released": held }))
}

/// Notes an app store's name as one more database the deployment holds (slice 3). Never refused for a limit: a store's
/// own path makes it, and the ledger only counts it, so the 200 databases and the owner's ceiling are real for service
/// databases. A name another room noted stays that room's. Noting twice is noting once. Answers whether it is noted
/// for this room.
pub(super) fn note_store(sql: &SqlStorage, body: &Value, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let name = field(body, "resource_name")?;
    let room = field(body, "workspace_id")?;
    if !podster_core::app_store::is_store_name(name) {
        return Err(ApiError::invalid_argument());
    }
    exec(
        sql,
        "INSERT INTO store_ledger (resource_name, workspace_id, noted_at) VALUES (?, ?, ?) ON CONFLICT (resource_name) DO NOTHING",
        vec![name.into(), room.into(), now.into()],
    )?;
    let noted = !rows(
        sql,
        "SELECT 1 AS h FROM store_ledger WHERE resource_name = ? AND workspace_id = ?",
        vec![name.into(), room.into()],
    )?
    .is_empty();
    Ok(json!({ "noted": noted }))
}

/// Records that a whole walk of the store reconcile, `walk`, noted every store the rooms record (ruling 117, F-2), so
/// reservations may be counted from now on. The first walk to say so is kept; saying it again changes nothing. Answers
/// `{ "counted": true }`.
pub(super) fn stores_counted(sql: &SqlStorage, body: &Value, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let walk = body["walk"]
        .as_i64()
        .filter(|walk| *walk >= 1)
        .ok_or_else(ApiError::invalid_argument)?;
    exec(
        sql,
        "INSERT INTO stores_counted (singleton, walk, counted_at) VALUES (1, ?, ?) ON CONFLICT (singleton) DO NOTHING",
        vec![walk.into(), now.into()],
    )?;
    Ok(json!({ "counted": true }))
}

/// **The `podster-store-` names on a whole list of D1's databases** (ruling 117's addendum on F-2), `{ names }`, from
/// the store reconcile's pass: kept in place of the list before, so a reservation counts every store D1 lists, orphans
/// no room records among them, as well as those the rooms record. A name not of a store's form, or a list longer than
/// the reconcile reads, is refused whole and the list before is kept. Answers `{ listed }`, how many are kept.
pub(super) fn listed_stores(sql: &SqlStorage, body: &Value, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let names = body["names"]
        .as_array()
        .filter(|names| names.len() <= LISTED_MAX)
        .ok_or_else(ApiError::invalid_argument)?;
    let names: Vec<&str> = names
        .iter()
        .map(|name| {
            name.as_str()
                .filter(|name| podster_core::app_store::is_store_name(name))
                .ok_or_else(ApiError::invalid_argument)
        })
        .collect::<R<_>>()?;
    exec(sql, "DELETE FROM listed_store", vec![])?;
    for name in &names {
        exec(
            sql,
            "INSERT INTO listed_store (resource_name) VALUES (?) ON CONFLICT (resource_name) DO NOTHING",
            vec![(*name).into()],
        )?;
    }
    exec(
        sql,
        "INSERT INTO stores_listed (singleton, listed_at) VALUES (1, ?) ON CONFLICT (singleton) DO UPDATE SET listed_at = excluded.listed_at",
        vec![now.into()],
    )?;
    let listed = rows(sql, "SELECT COUNT(*) AS n FROM listed_store", vec![])?
        .first()
        .map_or(0, |row| int(&row["n"]));
    Ok(json!({ "listed": listed }))
}

/// Calls the ledger named `name`: [`LEDGER`], or in test builds a room's own.
pub(crate) async fn call(env: &Env, name: &str, path: &str, body: &Value) -> R<Value> {
    let mut answer = internal(env, name, path, body).await?;
    if answer.status_code() != 200 {
        return Err(ApiError::internal("the service ledger didn't answer"));
    }
    Ok(answer.json().await?)
}
