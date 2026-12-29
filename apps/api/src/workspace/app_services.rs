//! The room's managed app services, **D1 databases only** (`getAppServices`, `addAppService`, `disconnectAppService`,
//! `reconnectAppService`, and since slice 2 `renameAppService`; `docs/spec/MANAGED-SERVICES.md`, decision 279; the build
//! plan in `docs/spec/MANAGED-SERVICES-BUILD.md`).
//!
//! **Who** is `podster_policy::app_services`: the room's owner and admins, as people whose place still holds, add,
//! disconnect and reconnect; never an agent. People and agents with a role but a guest's read binding names, kinds, states
//! and where each environment's database stands; guests and public-claim participants nothing. **No read ever carries a
//! database's name or ID** (decision 267). **What** is `podster_core::app_services::app_service_change`.
//!
//! **One transaction** writes the row, the set's version, the change's time for the day's count, the audit record
//! (binding name, kind, state and version), the event `app_service.added`, `.disconnected` or `.reconnected` to the room's
//! owner and admins who are people (IDs only), and, through `command_checked`, the idempotency record. **No cloud call
//! happens in a command:** a database is made later, by [`Workspace::make_service_database`], from a release's or a
//! preview's upload (slice 2).
//!
//! **Releases** (slice 2; the design's section 4, as APP-ENV's section 5): a release or preview records the set's version
//! it was asked under ([`record_asked`]); the recheck fails it `release_services_changed` once the version moves; the
//! approval names the version ([`approval_check`]). **At the upload**, for a release that carries code, once its files
//! are read and its store made and before anything is sent to the provider, each connected service's database for the
//! release's own environment is made ([`Workspace::services_before_upload`]): a preview's from preview rows, production's
//! from production's, so a preview's starts empty and never reaches production's. Then, in the transaction just before the
//! script is written, the room's rows give the script its `d1` bindings and the release records them, binding name and
//! D1's ID, never in a read ([`upload_bindings`]); rule 3(b) judges the script by that record ([`recorded`]), and a
//! rollback switches back to a kept script only while its record still holds ([`kept_hold`]). A static release is
//! given none.
//!
//! **Switched** by `APP_SERVICES` and `RELEASES` both (`crate::app_services`); off, the routes answer as unknown routes.
//!
//! Logs carry IDs and codes only: never a binding name, a database's name or ID, or a token.
use super::release_store::StoreOutcome;
use super::*;
use crate::app_stores::StoreProvider;
use podster_core::app_services::{
    app_service_change, approval_services, environment_name, kept_services_hold, make_step,
    resource_name, upload_services, Change, MakeFacts, MakeStep, Outcome, ResourceFailure,
    ResourceRecord, ResourceState, Service, ServiceBinding, ServiceKind, ServiceRefusal,
    ServiceState, UploadService,
};
use podster_core::app_store::CreateAnswer;
use podster_core::preview::Environment;
use podster_policy::app_services::{
    app_services_view, authorize_app_service_change, ServiceDenial, ServicesView,
};

/// The ID prefix of a service.
const ID_PREFIX: &str = "svc_";

/// One service as the room's row holds it.
struct Row {
    id: String,
    binding: String,
    kind: ServiceKind,
    state: ServiceState,
    added_by: String,
    added_at: i64,
    updated_at: i64,
}

impl Row {
    fn service(&self) -> Service<'_> {
        Service {
            binding: &self.binding,
            kind: self.kind,
            state: self.state,
        }
    }
}

/// The set's version: 0 for a room that never added a service.
pub(super) fn version(sql: &SqlStorage) -> R<u64> {
    Ok(rows(sql, "SELECT version FROM app_service_state", vec![])?
        .first()
        .map_or(0, |row| int(&row["version"]).max(0) as u64))
}

fn stored(sql: &SqlStorage) -> R<Vec<Row>> {
    rows(
        sql,
        "SELECT id, binding, kind, state, added_by, added_at, updated_at FROM app_service ORDER BY binding",
        vec![],
    )?
    .iter()
    .map(|row| {
        let kind = row["kind"]
            .as_str()
            .and_then(|kind| ServiceKind::parse(kind).ok())
            .ok_or_else(|| ApiError::internal("an app service of no kind"))?;
        let state = row["state"]
            .as_str()
            .and_then(ServiceState::parse)
            .ok_or_else(|| ApiError::internal("an app service of no state"))?;
        Ok(Row {
            id: text(&row["id"]).unwrap_or_default(),
            binding: text(&row["binding"]).unwrap_or_default(),
            kind,
            state,
            added_by: text(&row["added_by"]).unwrap_or_default(),
            added_at: int(&row["added_at"]),
            updated_at: int(&row["updated_at"]),
        })
    })
    .collect()
}

/// The binding names of the room's services, for the app variables' shared-name check (`setAppEnvVar`).
pub(super) fn bindings(sql: &SqlStorage) -> R<Vec<String>> {
    Ok(stored(sql)?.into_iter().map(|row| row.binding).collect())
}

/// Where one environment's database stands, for the read: a state and, for a failure, its code. Never a name or an ID.
fn resource_view(sql: &SqlStorage, service_id: &str, environment: Environment) -> R<Value> {
    let found = rows(
        sql,
        "SELECT state, failure FROM app_service_resource WHERE service_id = ? AND environment = ?",
        vec![service_id.into(), environment_name(environment).into()],
    )?;
    Ok(match found.first() {
        None => json!({ "state": "none", "failure": null }),
        Some(row) => json!({ "state": row["state"], "failure": row["failure"] }),
    })
}

/// A person's view of one environment's database: where it stands, and its size as D1 last said it (issue 892's storage
/// cap), `null` until read. An agent's read never has the size (the design's section 3 matrix: names, kinds, states).
fn with_storage(sql: &SqlStorage, service_id: &str, environment: Environment) -> R<Value> {
    let mut view = resource_view(sql, service_id, environment)?;
    view["storage"] = super::service_size::storage_view(sql, service_id, environment)?;
    Ok(view)
}

/// `runs` is whether the deletion job can run on this deployment (the D1 credential configured; `APP_SERVICES` is on
/// wherever these routes answer), which decides the words each owed deletion carries.
fn view(sql: &SqlStorage, runs: bool) -> R<Value> {
    let services = stored(sql)?
        .iter()
        .map(|row| {
            Ok(json!({
                "id": row.id,
                "binding": row.binding,
                "kind": row.kind.name(),
                "state": row.state.name(),
                "added_by": row.added_by,
                "added_at": row.added_at,
                "updated_at": row.updated_at,
                "preview": with_storage(sql, &row.id, Environment::Preview)?,
                "production": with_storage(sql, &row.id, Environment::Production)?,
            }))
        })
        .collect::<R<Vec<Value>>>()?;
    Ok(json!({
        "version": version(sql)?,
        "services": services,
        "store": super::service_size::store_view(sql)?,
        "cleanup": super::storage_cleanup::view(sql)?,
        "deletions": super::service_delete::deletions_view(sql, runs)?,
        "limits": {
            "databases_per_app": podster_core::app_services::MAX_DATABASES_PER_APP,
            "store_counted": true,
            "changes_per_day": podster_core::app_services::MAX_CHANGES_PER_DAY,
            "database_bytes": podster_core::app_services::MAX_DATABASE_BYTES,
        },
    }))
}

/// The set as every read and change answers it.
pub(super) fn read_view(sql: &SqlStorage, runs: bool) -> R<Value> {
    view(sql, runs)
}

/// `GET app-services`: binding names, kinds and states. `not_allowed` to anyone who sees nothing. Nobody's `Principal` is
/// asked for a read, since a read grants nothing.
pub(super) fn read(sql: &SqlStorage, who: &Participant, runs: bool) -> R<Value> {
    let through_claim = public_claims::is_public_participant(sql, &who.caller.id)?;
    match app_services_view(&who.caller, through_claim) {
        ServicesView::Nothing => Err(ApiError::not_allowed()),
        ServicesView::Full => view(sql, runs),
        ServicesView::Names => names_view(sql),
    }
}

/// An agent's read (the architect's ruling on PR 1018; the design's section 3 matrix): binding names, kinds, states and
/// each environment's database state, with the set's version and limits. No service ID, no person, no time, no deletions.
fn names_view(sql: &SqlStorage) -> R<Value> {
    let services = stored(sql)?
        .iter()
        .map(|row| {
            Ok(json!({
                "binding": row.binding,
                "kind": row.kind.name(),
                "state": row.state.name(),
                "preview": resource_view(sql, &row.id, Environment::Preview)?,
                "production": resource_view(sql, &row.id, Environment::Production)?,
            }))
        })
        .collect::<R<Vec<Value>>>()?;
    Ok(json!({
        "version": version(sql)?,
        "services": services,
        "limits": {
            "databases_per_app": podster_core::app_services::MAX_DATABASES_PER_APP,
            "store_counted": true,
            "changes_per_day": podster_core::app_services::MAX_CHANGES_PER_DAY,
            "database_bytes": podster_core::app_services::MAX_DATABASE_BYTES,
        },
    }))
}

fn denial(denial: ServiceDenial) -> ApiError {
    let status = match denial {
        ServiceDenial::NotParticipant | ServiceDenial::NotAllowed => 403,
    };
    // error-codes: not_a_participant, not_allowed
    ApiError::api(status, denial.code())
}

fn refused(refusal: ServiceRefusal) -> ApiError {
    // error-codes: service_name_invalid, service_name_reserved, service_name_taken, service_limit, service_kind_unavailable, service_rate_limited, version_conflict, not_found, invalid_argument
    ApiError::api(refusal.status(), refusal.code())
}

/// Whether the caller may change the set, by the room's rows: the check before anything is read outside, and the one a
/// stored answer is replayed under.
pub(super) fn may_change(who: &Participant) -> R<()> {
    authorize_app_service_change(&who.caller, true).map_err(denial)
}

/// The body's `expected_version`, `binding` and `kind` for an add, `binding` for a rename, and nothing else.
fn parse(body: &Value, asked: &Asked) -> R<(Option<ServiceKind>, u64)> {
    let add = matches!(asked, Asked::Add);
    only_keys(
        body,
        match asked {
            Asked::Add => crate::closed_bodies::ADD_APP_SERVICE,
            Asked::Rename(_) => crate::closed_bodies::RENAME_APP_SERVICE,
            Asked::Disconnect(_) => crate::closed_bodies::DISCONNECT_APP_SERVICE,
            Asked::Reconnect(_) => crate::closed_bodies::RECONNECT_APP_SERVICE,
        },
    )?;
    let kind = if add {
        let kind = body["kind"]
            .as_str()
            .ok_or_else(ApiError::invalid_argument)?;
        Some(ServiceKind::parse(kind).map_err(refused)?)
    } else {
        None
    };
    let expected = body["expected_version"]
        .as_u64()
        .ok_or_else(ApiError::invalid_argument)?;
    Ok((kind, expected))
}

fn changes_today(sql: &SqlStorage, now: i64) -> R<Vec<i64>> {
    let since = now.saturating_sub(podster_core::app_services::CHANGE_WINDOW_MS);
    exec(
        sql,
        "DELETE FROM app_service_change WHERE at <= ?",
        vec![since.into()],
    )?;
    Ok(rows(sql, "SELECT at FROM app_service_change", vec![])?
        .iter()
        .map(|row| int(&row["at"]))
        .collect())
}

/// What a change asks.
pub(super) enum Asked {
    Add,
    Disconnect(String),
    Reconnect(String),
    /// The service's binding name now; the body's `binding` is the new one (slice 2).
    Rename(String),
}

/// `POST app-services`, `POST app-services/{binding}/disconnect`, `.../reconnect` and `.../rename`, in the room's
/// transaction. `holds`
/// is whether the caller's place still stands, by their own `Principal`'s answer about whoever the room's rows name now.
pub(super) fn handle_change(
    sql: &SqlStorage,
    who: &Participant,
    asked: &Asked,
    body: &Value,
    holds: bool,
    runs: bool,
    now: i64,
) -> R<Value> {
    let caller = &who.caller;
    // Who first, then the body: someone who can't change the set learns nothing of what their body should be, and that
    // includes someone whose own place no longer holds.
    may_change(who)?;
    // Ship off (issue 891, ruling 36) refuses this after who is asking: services change what a release carries.
    super::ship::require_on(sql)?;
    authorize_app_service_change(caller, holds).map_err(denial)?;
    let (kind, expected) = parse(body, asked)?;
    let named_binding;
    let change = match asked {
        Asked::Add => {
            named_binding = body["binding"]
                .as_str()
                .ok_or_else(ApiError::invalid_argument)?
                .to_owned();
            Change::Add {
                binding: &named_binding,
                kind: kind.unwrap_or(ServiceKind::D1),
            }
        }
        Asked::Disconnect(binding) => Change::Disconnect(binding),
        Asked::Reconnect(binding) => Change::Reconnect(binding),
        Asked::Rename(from) => {
            named_binding = body["binding"]
                .as_str()
                .ok_or_else(ApiError::invalid_argument)?
                .to_owned();
            Change::Rename {
                from,
                to: &named_binding,
            }
        }
    };
    let rows_now = stored(sql)?;
    let services: Vec<Service<'_>> = rows_now.iter().map(Row::service).collect();
    let variables: Vec<String> = rows(sql, "SELECT name FROM app_env", vec![])?
        .iter()
        .filter_map(|row| text(&row["name"]))
        .collect();
    let variables: Vec<&str> = variables.iter().map(String::as_str).collect();
    let version_now = version(sql)?;
    let recent = changes_today(sql, now)?;
    let outcome = app_service_change(
        &services,
        &variables,
        version_now,
        expected,
        &recent,
        now,
        &change,
    )
    .map_err(refused)?;
    if outcome == Outcome::Unchanged {
        return view(sql, runs);
    }
    let (binding, action) = match change {
        Change::Add { binding, kind } => {
            let id = format!("{ID_PREFIX}{}", uuid::Uuid::new_v4().simple());
            exec(
                sql,
                "INSERT INTO app_service (id, binding, kind, state, added_by, added_at, updated_at) VALUES (?, ?, ?, 'connected', ?, ?, ?)",
                vec![
                    id.into(),
                    binding.into(),
                    kind.name().into(),
                    caller.id.as_str().into(),
                    now.into(),
                    now.into(),
                ],
            )?;
            (binding, "app_service.added")
        }
        Change::Rename { from, to } => {
            exec(
                sql,
                "UPDATE app_service SET binding = ?, updated_at = ? WHERE binding = ?",
                vec![to.into(), now.into(), from.into()],
            )?;
            (from, "app_service.renamed")
        }
        Change::Disconnect(binding) | Change::Reconnect(binding) => {
            let (state, action) = if outcome == Outcome::Disconnected {
                (ServiceState::Disconnected, "app_service.disconnected")
            } else {
                (ServiceState::Connected, "app_service.reconnected")
            };
            exec(
                sql,
                "UPDATE app_service SET state = ?, updated_at = ? WHERE binding = ?",
                vec![state.name().into(), now.into(), binding.into()],
            )?;
            (binding, action)
        }
    };
    exec(
        sql,
        "INSERT INTO app_service_state (singleton, version) VALUES (1, 1)
           ON CONFLICT (singleton) DO UPDATE SET version = version + 1",
        vec![],
    )?;
    exec(
        sql,
        "INSERT INTO app_service_change (at) VALUES (?)",
        vec![now.into()],
    )?;
    let after = rows_now
        .iter()
        .find(|row| row.binding == binding)
        .map(|row| row.service());
    let prior = after.map(|service| record_of(&service).to_string());
    // The same service after the change, by its ID: a rename gives it another name.
    let changed_id = rows_now
        .iter()
        .find(|row| row.binding == binding)
        .map(|row| row.id.clone());
    let stored_after = stored(sql)?;
    let now_record = stored_after
        .iter()
        .find(|row| match &changed_id {
            Some(id) => &row.id == id,
            None => row.binding == binding,
        })
        .map(|row| {
            let mut record = record_of(&row.service());
            record["id"] = json!(row.id);
            record["version"] = json!(version_now + 1);
            record.to_string()
        });
    audit(sql, caller, action, "app_service", prior, now_record, now)?;
    // People only, as `app_env.set`: only a person may change a service, so an agent holding the admin role isn't told of
    // a change it could never make. IDs only: the binding name is in the audit record, never in the event.
    record_event(
        sql,
        action,
        &caller.id,
        None,
        &Transition::NONE,
        roles::room_approvers(sql, &caller.id)?,
        now,
    )?;
    view(sql, runs)
}

/// What the audit record keeps of a service: its binding name, kind and state.
fn record_of(service: &Service<'_>) -> Value {
    json!({ "binding": service.binding, "kind": service.kind.name(), "state": service.state.name() })
}

/// The tables [`forget`] empties, in order.
pub(super) const ERASED: &[&str] = &["app_service", "app_service_state", "app_service_change"];

/// The room's services and the day's changes, gone at a deleted room's erasure, in its transaction. **Each database's
/// record (`app_service_resource`, and `app_service_deletion` since slice 3) is kept,** IDs only, so a billed database is
/// never forgotten: the room's delete owed every one of them at once (`service_delete::on_room_deleted`), and the deletion
/// job deletes them after the erasure as before it.
///
/// **Every release's record of what it was bound to is kept too, without its binding names** (PR 994's review, item 3):
/// the room's text goes, but each entry's service ID and D1 ID stay, so the deletion job still holds a database while any
/// host, flight, kept script or preview the erasure leaves in place names a release bound to it
/// (`service_delete::reachable`). A record that isn't of the room's form is left as it is, and so still counts as binding.
pub(super) fn forget(sql: &SqlStorage) -> R<()> {
    for table in ERASED {
        exec(sql, &format!("DELETE FROM {table}"), vec![])?;
    }
    exec(
        sql,
        "UPDATE release_services SET bindings_json = (
             SELECT json_group_array(json_remove(value, '$.binding')) FROM json_each(release_services.bindings_json))
           WHERE bindings_json IS NOT NULL AND json_valid(bindings_json) AND json_type(bindings_json) = 'array'",
        vec![],
    )
}

// --- Releases (slice 2) ---------------------------------------------------------------------------------------------

/// A release or preview recorded, in the transaction that records it: the set's version it was asked under.
pub(super) fn record_asked(sql: &SqlStorage, release_id: &str) -> R<()> {
    exec(
        sql,
        "INSERT INTO release_services (release_id, services_version) VALUES (?, ?)",
        vec![release_id.into(), (version(sql)? as i64).into()],
    )
}

/// The set's version a release was asked under: 0 for one asked before services existed.
pub(super) fn asked(sql: &SqlStorage, release_id: &str) -> R<u64> {
    Ok(rows(
        sql,
        "SELECT services_version FROM release_services WHERE release_id = ?",
        vec![release_id.into()],
    )?
    .first()
    .map_or(0, |row| int(&row["services_version"]).max(0) as u64))
}

/// Whether the room has any service now, connected or not.
fn has_services(sql: &SqlStorage) -> R<bool> {
    Ok(!rows(sql, "SELECT 1 AS one FROM app_service LIMIT 1", vec![])?.is_empty())
}

/// `approveRelease`'s `services_version`: required while the room has any service, and exactly the version the release
/// was asked under. Whether that is still the room's is the recheck's, by the same code.
pub(super) fn approval_check(sql: &SqlStorage, release_id: &str, sent: Option<u64>) -> R<()> {
    approval_services(asked(sql, release_id)?, has_services(sql)?, sent).map_err(|refusal| {
        let status = match refusal {
            podster_core::app_services::ApprovalServicesRefusal::Missing => 400,
            podster_core::app_services::ApprovalServicesRefusal::Changed => 409,
        };
        // error-codes: invalid_argument, release_services_changed
        ApiError::api(status, refusal.code())
    })
}

/// The environment a release binds: a preview's or production's.
fn environment_of(sql: &SqlStorage, release_id: &str) -> R<Environment> {
    Ok(if super::preview::is_preview(sql, release_id)? {
        Environment::Preview
    } else {
        Environment::Production
    })
}

/// One of the room's services with its database for `environment`, as rule 3(a) reads them: its ID, binding name,
/// state, and D1's ID if the record says it was made.
struct Bound {
    id: String,
    binding: String,
    state: ServiceState,
    made_id: Option<String>,
}

fn bound_rows(sql: &SqlStorage, environment: Environment) -> R<Vec<Bound>> {
    rows(
        sql,
        "SELECT s.id, s.binding, s.state, CASE WHEN r.state = 'made' THEN r.resource_id END AS made_id
           FROM app_service s LEFT JOIN app_service_resource r ON r.service_id = s.id AND r.environment = ?
          ORDER BY s.binding",
        vec![environment_name(environment).into()],
    )?
    .iter()
    .map(|row| {
        Ok(Bound {
            id: text(&row["id"]).unwrap_or_default(),
            binding: text(&row["binding"]).unwrap_or_default(),
            state: row["state"]
                .as_str()
                .and_then(ServiceState::parse)
                .ok_or_else(|| ApiError::internal("an app service of no state"))?,
            made_id: text(&row["made_id"]),
        })
    })
    .collect()
}

/// **What the script is given,** in the transaction just before it is written: for a release that carries code, every
/// connected service bound by its name to its database for the release's own environment, from the room's rows now,
/// which the recheck in the same transaction has just held to the version the release was asked under; for a static
/// one, none. The release records what it was given (binding name, kind, the service's ID and D1's ID), never in a read.
/// `Err(code)` when a connected service has no database made, or a record isn't of the room's form: the release fails
/// by it, and nothing is written. Asked again, the record is written again from the same rows. Logged by codes only.
pub(super) fn upload_bindings(
    sql: &SqlStorage,
    release_id: &str,
    carries_code: bool,
) -> R<std::result::Result<Vec<(String, String)>, &'static str>> {
    let found = if carries_code {
        bound_rows(sql, environment_of(sql, release_id)?)?
    } else {
        vec![]
    };
    let services: Vec<UploadService<'_>> = found
        .iter()
        .map(|row| UploadService {
            binding: &row.binding,
            state: row.state,
            made_id: row.made_id.as_deref(),
        })
        .collect();
    let bound = match upload_services(&services) {
        Ok(bound) => bound,
        Err(refusal) => {
            console_log!(
                "{}",
                json!({ "at": "managed_db.bind", "release": release_id, "code": refusal.code() })
            );
            return Ok(Err(refusal.code()));
        }
    };
    let recorded: Vec<Value> = bound
        .iter()
        .map(|b| {
            let service = found
                .iter()
                .find(|row| row.binding == b.name)
                .map(|row| row.id.as_str());
            json!({ "binding": b.name, "kind": ServiceKind::D1.name(), "service_id": service, "resource_id": b.id })
        })
        .collect();
    exec(
        sql,
        "INSERT INTO release_services (release_id, services_version, bindings_json) VALUES (?, ?, ?)
           ON CONFLICT (release_id) DO UPDATE SET bindings_json = excluded.bindings_json",
        vec![
            release_id.into(),
            (version(sql)? as i64).into(),
            Value::Array(recorded).to_string().into(),
        ],
    )?;
    Ok(Ok(bound
        .iter()
        .map(|b| (b.name.to_owned(), b.id.to_owned()))
        .collect()))
}

/// What a release recorded it was bound to, as `(binding name, D1's ID)`: empty for one that recorded nothing, as every
/// release before slice 2 and every static one; `None` for a record not of the form the room writes.
pub(super) fn recorded(sql: &SqlStorage, release_id: &str) -> R<Option<Vec<(String, String)>>> {
    let found = rows(
        sql,
        "SELECT bindings_json FROM release_services WHERE release_id = ?",
        vec![release_id.into()],
    )?;
    let Some(json) = found.first().and_then(|row| row["bindings_json"].as_str()) else {
        return Ok(Some(vec![]));
    };
    let Ok(Value::Array(list)) = serde_json::from_str::<Value>(json) else {
        return Ok(None);
    };
    Ok(list
        .iter()
        .map(|entry| {
            (entry["kind"] == ServiceKind::D1.name())
                .then(|| Some((text(&entry["binding"])?, text(&entry["resource_id"])?)))
                .flatten()
        })
        .collect())
}

/// **The rollback rule** (the design's section 4): whether a rollback may switch back to the kept script, by the room's
/// rows now: every service database that script's own release `of` was bound to is still connected under the same name to
/// the same production database (`podster_core::app_services::kept_services_hold`). `of` is the release the script is
/// named after, never a rollback that switched back to it: that one uploaded nothing and recorded no bindings, which
/// would read as bound to nothing and always hold.
pub(super) fn kept_hold(sql: &SqlStorage, of: &str) -> R<bool> {
    let kept = recorded(sql, of)?;
    let now: Vec<Bound> = bound_rows(sql, Environment::Production)?
        .into_iter()
        .filter(|row| row.state == ServiceState::Connected && row.made_id.is_some())
        .collect();
    let now: Vec<ServiceBinding<'_>> = now
        .iter()
        .map(|row| ServiceBinding {
            name: &row.binding,
            id: row.made_id.as_deref().unwrap_or_default(),
        })
        .collect();
    let kept_bindings: Option<Vec<ServiceBinding<'_>>> = kept.as_ref().map(|kept| {
        kept.iter()
            .map(|(name, id)| ServiceBinding { name, id })
            .collect()
    });
    Ok(kept_services_hold(kept_bindings.as_deref(), &now))
}

/// **The approval dialog's part,** names only, never an ID: `services_version`, the set's version the release was asked
/// under, which approving sends back; and `services_changes`, which services' names what would go live is bound to that
/// the live release wasn't bound to (`added`), the other way round (`removed`), and which names both are bound to but to
/// a different database (`repointed`; the review of PR 1018, item 1: a rename swap such as ORDERS and CARTS keeps every
/// name and changes what each reaches), and which names what would go live has no made production database for, being
/// made or failed (`not_ready`; the 1018 delta review, L2, and the architect's ruling of 2026-12-12: every such name,
/// whether or not the live release bound it, since the release can't be given a database for it; such a name is never
/// `repointed`, and a new one is still `added` too). Databases are compared by D1's ID here, in the room, and only names
/// leave it. Null when a record it compares can't be read.
///
/// What would go live is, for a release that carries code, the room's connected services now, each with its production
/// database if one is made (one not made is `not_ready`);
/// **for a rollback that, by the room's rows now, switches back to the kept script** (`services_switch` true; slice 4,
/// owed from PR 991's security review, item 1), what that kept script's release recorded it was bound to, since the switch
/// uploads nothing and binds nothing new. A rollback that has to be uploaded again gets the room's connected services, as
/// any release.
pub(super) fn approval_view(sql: &SqlStorage, release_id: &str) -> R<Value> {
    let switch = super::release_rollback::switch_target(sql, release_id)?;
    let after: Option<Vec<(String, Option<String>)>> = match &switch {
        Some(target) => recorded(sql, target)?
            .map(|kept| kept.into_iter().map(|(n, id)| (n, Some(id))).collect()),
        None => Some(
            bound_rows(sql, Environment::Production)?
                .into_iter()
                .filter(|row| row.state == ServiceState::Connected)
                .map(|row| (row.binding, row.made_id))
                .collect(),
        ),
    };
    let live: Option<Vec<(String, String)>> = match live_release(sql)? {
        Some(live) => recorded(sql, &live)?,
        None => Some(vec![]),
    };
    let changes = after.zip(live).map(|(after, live)| {
        let mut added: Vec<&String> = after
            .iter()
            .filter(|(n, _)| !live.iter().any(|(l, _)| l == n))
            .map(|(n, _)| n)
            .collect();
        let mut removed: Vec<&String> = live
            .iter()
            .filter(|(n, _)| !after.iter().any(|(a, _)| a == n))
            .map(|(n, _)| n)
            .collect();
        let mut repointed: Vec<&String> = after
            .iter()
            .filter(|(n, id)| {
                id.as_ref().is_some_and(|id| {
                    live.iter()
                        .any(|(l, live_id)| l == n && id.as_str() != live_id.as_str())
                })
            })
            .map(|(n, _)| n)
            .collect();
        let mut not_ready: Vec<&String> = after
            .iter()
            .filter(|(_, id)| id.is_none())
            .map(|(n, _)| n)
            .collect();
        for list in [&mut added, &mut removed, &mut repointed, &mut not_ready] {
            list.sort();
            list.dedup();
        }
        json!({ "added": added, "removed": removed, "repointed": repointed, "not_ready": not_ready })
    });
    Ok(json!({
        "services_version": asked(sql, release_id)?,
        "services_changes": changes,
        "services_switch": switch.is_some(),
    }))
}

/// The production release the room serves now, if any.
fn live_release(sql: &SqlStorage) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT r.id FROM release r JOIN app_label l ON l.label = r.label AND l.kind = 'production'
          WHERE r.state IN ('live', 'served') ORDER BY r.seq DESC LIMIT 1",
        vec![],
    )?
    .first()
    .and_then(|row| text(&row["id"])))
}

// --- Making a database (behind `APP_SERVICES`) ----------------------------------------------------------------------

fn log(sql: &SqlStorage, service_id: &str, environment: Environment, code: &str) {
    let room = rows(sql, "SELECT id FROM workspace", vec![])
        .ok()
        .and_then(|found| found.first().and_then(|row| text(&row["id"])))
        .unwrap_or_default();
    console_log!(
        "{}",
        json!({ "at": "managed_db.make", "workspace": room, "service": service_id, "environment": environment_name(environment), "code": code })
    );
}

/// What the room knows before a step, read in one transaction.
fn facts(
    sql: &SqlStorage,
    service_id: &str,
    environment: Environment,
    switched_on: bool,
    provider_configured: bool,
    retry_failed: bool,
) -> R<(MakeFacts, Option<String>)> {
    let service = rows(
        sql,
        "SELECT state FROM app_service WHERE id = ?",
        vec![service_id.into()],
    )?
    .first()
    .and_then(|row| row["state"].as_str().and_then(ServiceState::parse));
    let status = rows(sql, "SELECT status FROM workspace", vec![])?
        .first()
        .and_then(|row| text(&row["status"]))
        .unwrap_or_default();
    let record = rows(
        sql,
        "SELECT state, resource_name, create_sent_at FROM app_service_resource WHERE service_id = ? AND environment = ?",
        vec![service_id.into(), environment_name(environment).into()],
    )?;
    let record = record.first();
    let name = record.and_then(|row| text(&row["resource_name"]));
    let record = record.and_then(|row| {
        Some(ResourceRecord {
            state: row["state"].as_str().and_then(ResourceState::parse)?,
            create_sent_at: row["create_sent_at"].as_i64(),
        })
    });
    Ok((
        MakeFacts {
            switched_on,
            provider_configured,
            service,
            room_open: status != ARCHIVED && status != super::room_delete::DELETED,
            app_unsuspended: !takedown::app_suspended(sql)?,
            ship_on: super::ship::require_on(sql).is_ok(),
            record,
            retry_failed,
        },
        name,
    ))
}

/// One transaction that answers a value: `transaction_sync` with the answer carried out.
fn in_txn<T: 'static>(state: &State, f: impl FnOnce() -> R<T> + 'static) -> R<T> {
    let slot: Rc<RefCell<Option<T>>> = Rc::new(RefCell::new(None));
    let out = slot.clone();
    transaction_sync(state, move || {
        *out.borrow_mut() = Some(f()?);
        Ok(())
    })?;
    let answer = slot.borrow_mut().take();
    answer.ok_or_else(|| ApiError::internal("a transaction answered nothing"))
}

impl Workspace {
    /// The deployment's ledger of service databases: [`crate::principal::service_ledger::LEDGER`], or in test builds a
    /// room's own, named by its `test_service_ledger` table, so a test can fill one without touching another's.
    fn service_ledger(&self, sql: &SqlStorage) -> R<String> {
        #[cfg(feature = "failpoints")]
        if !rows(
            sql,
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_service_ledger'",
            vec![],
        )?
        .is_empty()
        {
            if let Some(name) = rows(sql, "SELECT name FROM test_service_ledger", vec![])?
                .first()
                .and_then(|row| text(&row["name"]))
            {
                return Ok(name);
            }
        }
        let _ = sql;
        Ok(crate::principal::service_ledger::LEDGER.to_string())
    }

    /// **Makes one environment's database for one service, or says why not.** One step at a time, as
    /// `podster_core::app_services::make_step` decides, from facts read in the room's transaction:
    ///
    /// 1. `APP_SERVICES` off: nothing outside the room is asked, whatever else holds.
    /// 2. No record: a random name is drawn and recorded `creating` first, so a lost create is found by it.
    /// 3. **The ledger before any create** (`ledger_allows`): the deployment cap and the owner's 25 USD a month. Refused:
    ///    the record fails `service_quota_exceeded` and nothing is sent. No answer: nothing is sent, and it's asked again.
    /// 4. The create's time is recorded, then the create is sent with the D1-only credential, then its answer is read
    ///    strictly: made records the ID; refused fails the record `service_create_failed` and gives the ledger its place
    ///    back; anything else is settled by a whole list read by the name.
    /// 5. A create sent and not settled is only ever settled by the list, never sent again.
    /// 6. A failed record is tried again only when `retry_failed` (an upload, slice 2): back to `creating` under the same
    ///    name with no create sent, in the step's first transaction, then step 3 on.
    ///
    /// The answer is a reason code, or `"made"`. Logs carry IDs and codes only.
    pub(super) async fn make_service_database(
        &self,
        service_id: &str,
        environment: Environment,
        retry_failed: bool,
    ) -> R<&'static str> {
        let sql = self.state.storage().sql();
        let switched_on = crate::app_services::switched_on(&self.env).await;
        let provider = if switched_on {
            StoreProvider::from_env(&self.env)
        } else {
            None
        };
        // Step 1 and the draw, in one transaction.
        let drawn = super::hostname::random_32()?;
        let mut suffix = [0_u8; 16];
        suffix.copy_from_slice(drawn.get(..16).unwrap_or(&[0; 16]));
        let drawn = resource_name(u128::from_be_bytes(suffix));
        let configured = provider.is_some();
        let (store, id, now) = (sql.clone(), service_id.to_owned(), now_ms());
        let step = in_txn(&self.state, move || {
            let (facts, name) = facts(
                &store,
                &id,
                environment,
                switched_on,
                configured,
                retry_failed,
            )?;
            let step = make_step(&facts);
            if step == MakeStep::Retry {
                exec(
                    &store,
                    "UPDATE app_service_resource SET state = 'creating', failure = NULL, create_sent_at = NULL, updated_at = ?
                       WHERE service_id = ? AND environment = ? AND state = 'failed'",
                    vec![
                        now.into(),
                        id.as_str().into(),
                        environment_name(environment).into(),
                    ],
                )?;
                return Ok((MakeStep::Reserve, name));
            }
            if step == MakeStep::Draw {
                exec(
                    &store,
                    "INSERT INTO app_service_resource (service_id, environment, resource_name, state, updated_at) VALUES (?, ?, ?, 'creating', ?)",
                    vec![
                        id.as_str().into(),
                        environment_name(environment).into(),
                        drawn.as_str().into(),
                        now.into(),
                    ],
                )?;
                return Ok((step, Some(drawn)));
            }
            Ok((step, name))
        })?;
        let (step, name) = step;
        let (Some(provider), Some(name)) = (provider, name) else {
            let code = match step {
                MakeStep::Hold(hold) => hold.code(),
                MakeStep::Done => "made",
                _ => "service_record_missing",
            };
            log(&sql, service_id, environment, code);
            return Ok(code);
        };
        match step {
            MakeStep::Hold(hold) => {
                log(&sql, service_id, environment, hold.code());
                return Ok(hold.code());
            }
            MakeStep::Done => return Ok("made"),
            MakeStep::Settle => {
                return self
                    .settle_service_database(&provider, service_id, environment, &name)
                    .await;
            }
            MakeStep::Draw | MakeStep::Reserve | MakeStep::Retry => {}
        }
        // Step 3: the ledger, before anything is sent.
        let ledger = self.service_ledger(&sql)?;
        let room = self.room_id()?;
        let answer = crate::principal::service_ledger::call(
            &self.env,
            &ledger,
            crate::principal::service_ledger::RESERVE,
            &json!({ "resource_name": name, "workspace_id": room }),
        )
        .await;
        let reserved = match answer {
            // Ruling 117, F-2: the ledger can't count the deployment's stores yet, so nothing is reserved or sent, and the
            // record isn't failed: it waits, and is asked again, as an unanswered ledger is.
            Ok(answer)
                if answer["reason"].as_str()
                    == Some(podster_core::app_services::LedgerRefusal::StoresUncounted.code()) =>
            {
                log(&sql, service_id, environment, "service_ledger_unready");
                return Ok("service_ledger_unready");
            }
            Ok(answer) => answer["reserved"].as_bool() == Some(true),
            Err(_) => {
                log(&sql, service_id, environment, "service_ledger_unanswered");
                return Ok("service_ledger_unanswered");
            }
        };
        if !reserved {
            self.fail_service_database(
                service_id,
                environment,
                &name,
                ResourceFailure::QuotaExceeded,
            )?;
            log(
                &sql,
                service_id,
                environment,
                ResourceFailure::QuotaExceeded.code(),
            );
            return Ok(ResourceFailure::QuotaExceeded.code());
        }
        // Step 4: the facts again, and the create's time, in one transaction, then the create.
        let (store, id, owned, now) = (sql.clone(), service_id.to_owned(), name.clone(), now_ms());
        #[cfg(feature = "failpoints")]
        self.test_after_reserve(service_id)?;
        let still = in_txn(&self.state, move || {
            let (facts, held) = facts(
                &store,
                &id,
                environment,
                switched_on,
                configured,
                retry_failed,
            )?;
            if make_step(&facts) != MakeStep::Reserve || held.as_deref() != Some(owned.as_str()) {
                // Whether a create under this name was ever sent, or the database made: only then is the place still owed.
                let sent = !rows(
                    &store,
                    "SELECT 1 AS s FROM app_service_resource WHERE resource_name = ? AND (create_sent_at IS NOT NULL OR state = 'made')",
                    vec![owned.as_str().into()],
                )?
                .is_empty();
                return Ok((make_step(&facts), sent));
            }
            exec(
                &store,
                "UPDATE app_service_resource SET create_sent_at = ?1, updated_at = ?1 WHERE service_id = ?2 AND environment = ?3 AND state = 'creating' AND create_sent_at IS NULL",
                vec![now.into(), id.as_str().into(), environment_name(environment).into()],
            )?;
            Ok((MakeStep::Reserve, true))
        })?;
        let (still, sent) = still;
        if still != MakeStep::Reserve {
            // Held between the ledger and the create (disconnected, the room closed, Ship off, or the record failed by
            // another step): nothing was sent under this name, so the place goes back at once rather than counting until
            // a later slice settles it. A later step reserves again under the same name.
            if !sent {
                self.release_service_place(&ledger, &room, &name).await;
            }
            let code = match still {
                MakeStep::Hold(hold) => hold.code(),
                MakeStep::Done => "made",
                _ => "service_unsettled",
            };
            log(&sql, service_id, environment, code);
            return Ok(code);
        }
        let code = match provider.create_service(&name).await {
            CreateAnswer::Made(made) => {
                self.made_service_database(service_id, environment, &name, &made)?
            }
            CreateAnswer::Refused => {
                self.fail_service_database(
                    service_id,
                    environment,
                    &name,
                    ResourceFailure::CreateFailed,
                )?;
                // Nothing was made, so the ledger's place goes back. A release that never arrives leaves it counting,
                // which fails closed.
                self.release_service_place(&ledger, &room, &name).await;
                ResourceFailure::CreateFailed.code()
            }
            CreateAnswer::Unknown => {
                self.settle_service_database(&provider, service_id, environment, &name)
                    .await?
            }
        };
        log(&sql, service_id, environment, code);
        Ok(code)
    }

    /// **The upload's services step** (slice 2): for a release that carries code, after its files are read and its store
    /// made, and before anything is sent to the provider, each connected service's database for the release's own
    /// environment is made, one step each, by [`Workspace::make_service_database`] with a failed record tried again
    /// (the build plan's question 3). A static release, or a room with no connected service, goes on at once.
    ///
    /// - **`APP_SERVICES` off:** nothing outside the room is asked. A release whose every connected service already has
    ///   its database made goes on, so the write check binds what exists, as APP-ENV's rows bind while its switch is off;
    ///   one that would need a create fails `services_off`, and the earlier release keeps serving.
    /// - **Made:** the next. **A failure for good** (`service_quota_exceeded`, `service_create_failed`) or a hold that
    ///   won't pass by waiting (the room closed, the app suspended, Ship off): the release fails by that code, and the
    ///   earlier release keeps serving. **Anything else** (the ledger or the list gave no answer, a create unsettled, no
    ///   credential): the upload waits under that code and is asked again; a create is never sent twice.
    ///
    /// What is bound is decided again just before the write, from the rows then ([`upload_bindings`]).
    pub(super) async fn services_before_upload(
        &self,
        release_id: &str,
        carries_code: bool,
        lease: Option<&super::release_driver::StepLease>,
    ) -> R<StoreOutcome> {
        if !carries_code {
            return Ok(StoreOutcome::Go);
        }
        let sql = self.state.storage().sql();
        let environment = environment_of(&sql, release_id)?;
        let connected: Vec<Bound> = bound_rows(&sql, environment)?
            .into_iter()
            .filter(|row| row.state == ServiceState::Connected)
            .collect();
        if connected.is_empty() {
            return Ok(StoreOutcome::Go);
        }
        if !crate::app_services::switched_on(&self.env).await {
            if connected.iter().all(|row| row.made_id.is_some()) {
                return Ok(StoreOutcome::Go);
            }
            for row in connected.iter().filter(|row| row.made_id.is_none()) {
                log(
                    &sql,
                    &row.id,
                    environment,
                    podster_core::app_services::MakeHold::ServicesOff.code(),
                );
            }
            return Ok(StoreOutcome::Fail(
                podster_core::app_services::MakeHold::ServicesOff.code(),
            ));
        }
        for row in &connected {
            // The step's lease, before each service: once it has run out, nothing more is asked of the ledger or D1.
            if !super::release_driver::may_go_on(&sql, lease) {
                return Ok(StoreOutcome::Wait(super::release_driver::LEASE_LOST, None));
            }
            let code = self
                .make_service_database(&row.id, environment, true)
                .await?;
            match code {
                "made" => {}
                // Gone or disconnected meanwhile: the write check binds from the rows then.
                "service_not_found" | "service_disconnected" => {}
                "service_quota_exceeded"
                | "service_create_failed"
                | "service_failed"
                | "services_off"
                | "workspace_closed"
                | "app_suspended"
                | "ship_off" => return Ok(StoreOutcome::Fail(code)),
                other => return Ok(StoreOutcome::Wait(other, None)),
            }
        }
        Ok(StoreOutcome::Go)
    }

    /// A create sent and not settled: a whole list read by the name. Listed: recorded made. Anything else: still
    /// creating, and the ledger's place kept.
    async fn settle_service_database(
        &self,
        provider: &StoreProvider,
        service_id: &str,
        environment: Environment,
        name: &str,
    ) -> R<&'static str> {
        let Some(list) = provider.list().await else {
            return Ok("service_list_unknown");
        };
        match list.iter().find(|(_, listed)| listed == name) {
            Some((id, _)) => self.made_service_database(service_id, environment, name, id),
            None => Ok("service_unsettled"),
        }
    }

    /// Records a database made, by the ID D1 gave, only while the record is still creating under this name and the ID
    /// is of D1's form and no other record of the room holds it.
    pub(super) fn made_service_database(
        &self,
        service_id: &str,
        environment: Environment,
        name: &str,
        made: &str,
    ) -> R<&'static str> {
        if !podster_core::app_store::d1_id_form(made) {
            return Ok("service_unsettled");
        }
        let sql = self.state.storage().sql();
        let (id, name, made, now) = (
            service_id.to_owned(),
            name.to_owned(),
            made.to_owned(),
            now_ms(),
        );
        in_txn(&self.state, move || {
            let taken = !rows(
                &sql,
                "SELECT 1 AS t FROM app_service_resource WHERE resource_id = ?1
                 UNION ALL SELECT 1 AS t FROM app_service_deletion WHERE resource_id = ?1
                 UNION ALL SELECT 1 AS t FROM app_store WHERE store_id = ?1",
                vec![made.as_str().into()],
            )?
            .is_empty();
            if taken {
                return Ok("service_unsettled");
            }
            exec(
                &sql,
                "UPDATE app_service_resource SET state = 'made', resource_id = ?1, made_at = ?2, updated_at = ?2
                   WHERE service_id = ?3 AND environment = ?4 AND resource_name = ?5 AND state = 'creating'",
                vec![
                    made.as_str().into(),
                    now.into(),
                    id.as_str().into(),
                    environment_name(environment).into(),
                    name.as_str().into(),
                ],
            )?;
            Ok("made")
        })
    }

    /// Records a database failed, for good in this slice, only while the record is still creating under this name.
    fn fail_service_database(
        &self,
        service_id: &str,
        environment: Environment,
        name: &str,
        failure: ResourceFailure,
    ) -> R<()> {
        let sql = self.state.storage().sql();
        let (id, name, now) = (service_id.to_owned(), name.to_owned(), now_ms());
        in_txn(&self.state, move || {
            exec(
                &sql,
                "UPDATE app_service_resource SET state = 'failed', failure = ?1, updated_at = ?2
                   WHERE service_id = ?3 AND environment = ?4 AND resource_name = ?5 AND state = 'creating'",
                vec![
                    failure.code().into(),
                    now.into(),
                    id.as_str().into(),
                    environment_name(environment).into(),
                    name.as_str().into(),
                ],
            )
        })
    }

    /// Gives the ledger's place for `name` back, as the room that holds it. A release that never arrives leaves it
    /// counting, which fails closed.
    async fn release_service_place(&self, ledger: &str, room: &str, name: &str) {
        let _ = crate::principal::service_ledger::call(
            &self.env,
            ledger,
            crate::principal::service_ledger::RELEASE,
            &json!({ "resource_name": name, "workspace_id": room }),
        )
        .await;
    }

    /// Test builds only: a room a test gave `test_service_disconnect_after_reserve` has the service disconnected just
    /// after the ledger took its place and before the create's transaction, as a person's disconnect landing between
    /// the two would.
    #[cfg(feature = "failpoints")]
    fn test_after_reserve(&self, service_id: &str) -> R<()> {
        let sql = self.state.storage().sql();
        if rows(
            &sql,
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_service_disconnect_after_reserve'",
            vec![],
        )?
        .is_empty()
        {
            return Ok(());
        }
        exec(
            &sql,
            "UPDATE app_service SET state = 'disconnected' WHERE id = ?",
            vec![service_id.into()],
        )
    }

    /// Test builds only: one step of making a database, `{ "binding", "environment" }`, by the room's own service of
    /// that binding name. Production reaches [`Workspace::make_service_database`] from nowhere in this slice.
    #[cfg(feature = "failpoints")]
    pub(super) async fn test_make_service_database(&self, body: &Value) -> R<Value> {
        let sql = self.state.storage().sql();
        let environment = body["environment"]
            .as_str()
            .and_then(podster_core::app_services::parse_environment)
            .ok_or_else(ApiError::invalid_argument)?;
        let binding = body["binding"]
            .as_str()
            .ok_or_else(ApiError::invalid_argument)?;
        let id = rows(
            &sql,
            "SELECT id FROM app_service WHERE binding = ?",
            vec![binding.into()],
        )?
        .first()
        .and_then(|row| text(&row["id"]))
        .unwrap_or_else(|| format!("{ID_PREFIX}{}", "0".repeat(32)));
        let retry = body["retry_failed"] == true;
        let code = self.make_service_database(&id, environment, retry).await?;
        Ok(json!({ "code": code }))
    }
}
