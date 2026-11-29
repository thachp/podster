//! What Podster itself bound to the room's live release (`getRoomApp`, `GET /v1/workspaces/{ws}/app`; the architect's
//! ruling of 2026-11-29), for Ship's Infrastructure.
//!
//! **Who** is `podster_policy::release::authorize_room_app`: exactly who reads the room's release configuration, a person
//! who is the room's owner or an admin. Everyone else in the room gets `not_allowed`; an agent never gets here, since
//! the Worker refuses it by its kind first. Nobody's `Principal` is asked, since a read grants nothing.
//!
//! **What** is only Podster's own record, by the room's rows: whether the default host is set to serve a release now,
//! that release, whether its script was recorded static or with code (`podster_core::serve_entry::recorded_kind`, so a
//! script with no record reads as code, the fail-closed side), whether Podster bound it to the app's store and where
//! that store's deletion stands, and the app's hosts exactly as `getReleaseConfig` names them. **Never** the
//! repository's own Worker configuration (decision 220), and never a store's name or ID, a provider's name, a row
//! count or any binding's internals (decision 267). Podster never reads the app's database. "Live" is what the room
//! set its default host to, not a check that the host answers: whether a release is served is `listReleases` and a
//! task's release status. A read: nothing is written or logged.
use super::*;
use podster_core::app_requests::HostKind;
use podster_policy::release::authorize_room_app;

/// The app's hosts, as `getReleaseConfig` names them to the same people: the default host while a content domain is
/// configured, and the claimed custom hostname.
fn hosts(sql: &SqlStorage, domain: Option<&str>) -> R<Vec<Value>> {
    let config = super::release_config::view(sql, domain)?;
    let mut hosts = Vec::new();
    if let Some(host) = config["default_host"].as_str() {
        hosts.push(json!({ "host": host, "kind": "default" }));
    }
    if let Some(host) = config["custom_host"].as_str() {
        hosts.push(json!({ "host": host, "kind": "custom" }));
    }
    Ok(hosts)
}

/// Where the store a release was bound to stands, from the room's own record of it: `deleted` once its deletion was
/// counted done, `deleting` while one is owed, `ready` otherwise, and null if the room's record can't name it.
fn store_state(sql: &SqlStorage, label: &str) -> R<Value> {
    let record = rows(
        sql,
        "SELECT delete_owed_at, gone_at FROM app_store WHERE label = ?",
        vec![label.into()],
    )?;
    Ok(match record.first() {
        Some(row) if !row["gone_at"].is_null() => json!("deleted"),
        Some(row) if !row["delete_owed_at"].is_null() => json!("deleting"),
        Some(_) => json!("ready"),
        None => Value::Null,
    })
}

/// `GET app`.
pub(super) fn read(sql: &SqlStorage, who: &Participant, domain: Option<&str>) -> R<Value> {
    authorize_room_app(&who.caller).map_err(super::release_config::denial)?;
    let hosts = hosts(sql, domain)?;
    let set = rows(
        sql,
        "SELECT release_id, script_name FROM serve_state
          WHERE kind = 'default' AND script_name IS NOT NULL AND host NOT IN (SELECT host FROM serve_retired)",
        vec![],
    )?;
    let (Some(owner), Some(script)) = (
        set.first().and_then(|row| text(&row["release_id"])),
        set.first().and_then(|row| text(&row["script_name"])),
    ) else {
        return Ok(json!({
            "live": false, "release_id": Value::Null, "kind": Value::Null,
            "store": { "exists": false, "state": Value::Null }, "hosts": hosts,
        }));
    };
    // The release that put the script there: the newest of production's recorded live or served on it, which for a
    // rollback onto a kept script is the rollback's own record; otherwise the script's own release.
    let release_id = rows(
        sql,
        &format!(
            "SELECT id FROM release WHERE script_name = ? AND state IN ('live', 'served') AND {} ORDER BY seq DESC LIMIT 1",
            super::preview::NOT_PREVIEW
        ),
        vec![script.as_str().into()],
    )?
    .first()
    .and_then(|row| text(&row["id"]))
    .unwrap_or_else(|| owner.clone());
    let kind = match super::release_commit::script_kind(sql, &script)? {
        HostKind::Static => "static",
        HostKind::Code => "code",
    };
    // Bound before the script was written, under the script's own release.
    let bound = rows(
        sql,
        "SELECT label FROM release_store_binding WHERE release_id = ?",
        vec![owner.as_str().into()],
    )?;
    let store = match bound.first().and_then(|row| text(&row["label"])) {
        Some(label) => json!({ "exists": true, "state": store_state(sql, &label)? }),
        None => json!({ "exists": false, "state": Value::Null }),
    };
    Ok(json!({
        "live": true, "release_id": release_id, "kind": kind, "store": store, "hosts": hosts,
    }))
}
