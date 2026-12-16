//! **Deleting managed services and their databases** (issue 892, slice 3 of `docs/spec/MANAGED-SERVICES-BUILD.md`;
//! `docs/spec/MANAGED-SERVICES.md` section 8, decision 279), built against `docs/security/lifecycle-checklist.md`. What it
//! decides is pure, in `podster_core::app_services` ([`app_service_delete`], [`deletion_step`]) and, for reads of D1's
//! answers, `podster_core::app_store`; here is what the room reads, owes, asks and writes.
//!
//! **Owing.** A database is owed its deletion by moving its record from `app_service_resource` into
//! `app_service_deletion`, in the transaction that owes it, with a cause ([`owe`]). From then no upload can make it again
//! or bind it (rule 3(a) reads only `app_service_resource`), and the service's environment may have a new one. Four ways:
//!
//! - **`deleteAppService`** ([`handle_delete`]), the room's owner or an admin as a person, the binding name typed again:
//!   refused `service_still_bound` while anything can still reach one of its databases ([`reachable`]); then the service
//!   is gone from the room, the version rises, and both its environments' databases are owed, `owner_deleted`.
//! - **The operator's delete** ([`Workspace::app_services_delete`]): for the room's current label, the app is suspended
//!   first, in its own transaction, exactly as an operator's suspension; then every service is gone and owed,
//!   `operator_takedown`, audited and told as Podster's act. A retired label's databases were owed at its retirement.
//! - **Label retirement** ([`owe_environment`]): an unpublish for good owes production's databases, a preview deleted
//!   owes the preview's, `label_retired`, exactly as the label's store is owed. The services stay; the next release makes
//!   new, empty databases.
//! - **Room deletion** ([`on_room_deleted`]): every service is gone and every database owed at once, `room_deleted`, so an
//!   operator's restore brings the room back with none.
//!
//! **The job** ([`Workspace::service_delete_upkeep`], from the room's alarm, after the store's deletion job), **behind
//! `APP_SERVICES` and the D1-only credential**, which no deployment sets: with either missing, nothing is asked outside the
//! room, and the work stays owed. **It settles first:** one whole list, then every live record still `creating` whose
//! create was sent is recorded made if listed; every owed record with no ID and a create sent is found by its name
//! (listed: its ID recorded, then deleted as any; not listed on two whole lists ten minutes apart, the first no sooner than
//! ten minutes after the create: never made, so gone); and every owed record that never sent a create is gone at once.
//! **Only then** are the records with an ID deleted, each only while nothing can reach it: deleted by its ID, **the
//! delete's answer never trusted,** then read; gone only on D1's own not-found read twice at least ten minutes apart. **A
//! confirmed delete, or a name no create was sent under, gives the deployment's ledger its place back,** and the record
//! keeps when the ledger answered, so a lost answer is asked again. A try that decides nothing waits longer each time, up
//! to five minutes, and never gives up. **Only a name and an ID the room's own record holds are ever acted on:** a
//! database the reconcile tells as an orphan is never this job's.
//!
//! Logs carry the room's ID and codes only: never a binding name, a database's name or ID, or a token.
use super::release_recheck::release_now;
use super::*;
use crate::app_stores::StoreProvider;
use podster_core::app_services::{
    app_service_delete, deletion_step, environment_name, DeletionCause, DeletionRecord,
    DeletionStep,
};
use podster_core::app_store::{after_list, after_read, delete_wait_ms, DeleteOutcome};
use podster_core::preview::Environment;
use podster_core::release::{script_owner, ScriptOwner};

/// The Worker's call, for a verified operator: delete an app's services. Nothing outside the Worker reaches it.
pub(crate) const INTERNAL_APP_SERVICES_DELETE: &str = "/internal/app-services-delete";

/// Records the job takes in one alarm. A room has at most two services, each with two environments, and what earlier
/// labels left.
const BATCH: i64 = 8;
/// How long one alarm's pass may go on starting a new record's step.
const PASS_BUDGET_MS: i64 = 10_000;

fn log(sql: &SqlStorage, code: &str) {
    console_log!(
        "service delete: room={} code={}",
        release_driver::room_id(sql),
        code
    );
}

// --- What can still reach a service's databases -------------------------------------------------------------------

/// Whether a release's record (`release_services.bindings_json`) binds the service or one of these databases. A record
/// not of the form the room writes is `None`: the room can't tell, so it counts as binding.
fn record_binds(json: &str, service_id: Option<&str>, ids: &[String]) -> Option<bool> {
    let Ok(Value::Array(list)) = serde_json::from_str::<Value>(json) else {
        return None;
    };
    Some(list.iter().any(|entry| {
        service_id.is_some_and(|id| entry["service_id"].as_str() == Some(id))
            || entry["resource_id"]
                .as_str()
                .is_some_and(|id| ids.iter().any(|held| held == id))
    }))
}

/// **Whether anything can still reach the service or one of these databases** (the design's section 8, "the same
/// nothing-can-reach-it test as `deleteAppData`"). Only a release that recorded binding it counts, by its record; one whose
/// record can't be read counts as binding it. Reachable when any such release:
///
/// - is queued, uploading, uncertain, live or served;
/// - is named by any production host's wanted or last-written script or a flight in progress, by the kept script for a
///   rollback or a commit in flight, or by any preview slot's host or flight;
///
/// or, once any release ever bound it, when a production host's entry isn't confirmed at its current version, or a preview
/// host's entry isn't confirmed: such an entry may still route to an earlier script. **Unsure is reachable,** so a delete
/// is refused and the job holds.
pub(super) fn reachable(sql: &SqlStorage, service_id: Option<&str>, ids: &[String]) -> R<bool> {
    let mut binding: Vec<String> = Vec::new();
    for row in rows(
        sql,
        "SELECT s.release_id, s.bindings_json, r.state FROM release_services s JOIN release r ON r.id = s.release_id
          WHERE s.bindings_json IS NOT NULL",
        vec![],
    )? {
        let json = row["bindings_json"].as_str().unwrap_or_default();
        if record_binds(json, service_id, ids) == Some(false) {
            continue;
        }
        let state = row["state"].as_str().unwrap_or_default();
        if matches!(
            state,
            "queued" | "uploading" | "uncertain" | "live" | "served"
        ) {
            return Ok(true);
        }
        if let Some(id) = text(&row["release_id"]) {
            binding.push(id);
        }
    }
    if binding.is_empty() {
        return Ok(false);
    }
    let bound_script = |script: &Value| {
        script.as_str().is_some_and(|script| {
            matches!(script_owner(script), ScriptOwner::Podster { release_id, .. } if binding.iter().any(|b| b == release_id))
        })
    };
    for row in rows(
        sql,
        "SELECT s.script_name, s.flight_before, s.version, a.host AS apply_host, a.applied_script, a.applied_version, a.refused_version
           FROM serve_state s LEFT JOIN serve_apply a ON a.host = s.host",
        vec![],
    )? {
        if bound_script(&row["script_name"])
            || bound_script(&row["flight_before"])
            || bound_script(&row["applied_script"])
        {
            return Ok(true);
        }
        let version = row["version"].as_i64();
        let confirmed = row["apply_host"].is_null()
            || (row["applied_version"].as_i64() == version
                && row["applied_script"] == row["script_name"])
            || row["refused_version"].as_i64() == version;
        if !confirmed {
            return Ok(true);
        }
    }
    for row in rows(
        sql,
        "SELECT kept_previous, in_flight_script FROM release_config",
        vec![],
    )? {
        if bound_script(&row["kept_previous"]) || bound_script(&row["in_flight_script"]) {
            return Ok(true);
        }
    }
    for row in rows(
        sql,
        "SELECT default_release_id, default_flight_before, custom_release_id, custom_flight_before, in_flight_release FROM preview_slot",
        vec![],
    )? {
        for column in [
            "default_release_id",
            "default_flight_before",
            "custom_release_id",
            "custom_flight_before",
            "in_flight_release",
        ] {
            if row[column]
                .as_str()
                .is_some_and(|id| binding.iter().any(|b| b == id))
            {
                return Ok(true);
            }
        }
    }
    Ok(!rows(
        sql,
        "SELECT 1 AS open FROM preview_apply WHERE confirmed <> 1",
        vec![],
    )?
    .is_empty())
}

/// The D1 IDs of a service's databases the room recorded made, in either environment.
fn made_ids(sql: &SqlStorage, service_id: &str) -> R<Vec<String>> {
    Ok(rows(
        sql,
        "SELECT resource_id FROM app_service_resource WHERE service_id = ? AND resource_id IS NOT NULL",
        vec![service_id.into()],
    )?
    .iter()
    .filter_map(|row| text(&row["resource_id"]))
    .collect())
}

// --- Owing --------------------------------------------------------------------------------------------------------

/// Moves the records of `service_id` (any service when `None`) in `environment` (both when `None`) from
/// `app_service_resource` to `app_service_deletion`, owed now for `cause`, in the caller's transaction. A record already
/// owed keeps its first cause. Answers how many were moved.
fn owe(
    sql: &SqlStorage,
    service_id: Option<&str>,
    environment: Option<Environment>,
    cause: DeletionCause,
    now: i64,
) -> R<usize> {
    let filter = "(?1 IS NULL OR service_id = ?1) AND (?2 IS NULL OR environment = ?2)";
    let keys = || -> Vec<V> {
        vec![
            service_id.map_or(V::Null, V::from),
            environment.map_or(V::Null, |env| V::from(environment_name(env))),
        ]
    };
    let moved = rows(
        sql,
        &format!("SELECT resource_name FROM app_service_resource WHERE {filter}"),
        keys(),
    )?
    .len();
    if moved == 0 {
        return Ok(0);
    }
    let count = || -> R<usize> {
        Ok(rows(
            sql,
            "SELECT count(*) AS n FROM app_service_deletion",
            vec![],
        )?
        .first()
        .map_or(0, |row| int(&row["n"]).max(0) as usize))
    };
    let before = count()?;
    let mut bind = keys();
    bind.extend([V::from(cause.code()), V::from(now)]);
    exec(
        sql,
        &format!(
            "INSERT INTO app_service_deletion (resource_name, service_id, environment, resource_id, create_sent_at, cause, owed_at, attempts, next_at, updated_at)
               SELECT resource_name, service_id, environment, resource_id, create_sent_at, ?3, ?4, 0, ?4, ?4
                 FROM app_service_resource WHERE {filter}
               ON CONFLICT (resource_name) DO NOTHING"
        ),
        bind,
    )?;
    exec(
        sql,
        &format!("DELETE FROM app_service_resource WHERE {filter} AND resource_name IN (SELECT resource_name FROM app_service_deletion)"),
        keys(),
    )?;
    // Only the rows this call inserted: a record already owed keeps its first cause and isn't counted again.
    Ok(count()?.saturating_sub(before))
}

/// A label retired (an unpublish for good, or a preview deleted), in its transaction: its environment's databases are
/// owed, `label_retired`, as its store is, audited as Podster's act. The services stay; a later release makes new ones.
pub(super) fn owe_environment(sql: &SqlStorage, environment: Environment, now: i64) -> R<()> {
    let moved = owe(
        sql,
        None,
        Some(environment),
        DeletionCause::LabelRetired,
        now,
    )?;
    if moved > 0 {
        audit_as(
            sql,
            moderation::PODSTER,
            moderation::PODSTER_KIND,
            "app_service.delete_owed",
            "app_service",
            None,
            Some(
                json!({ "cause": DeletionCause::LabelRetired.code(), "environment": environment_name(environment), "databases": moved })
                    .to_string(),
            ),
            now,
        )?;
    }
    Ok(())
}

/// Every service gone and every database owed for `cause`, the version raised, in the caller's transaction. Answers the
/// services' IDs.
fn delete_all(sql: &SqlStorage, cause: DeletionCause, now: i64) -> R<Vec<String>> {
    let services: Vec<String> = rows(sql, "SELECT id FROM app_service ORDER BY id", vec![])?
        .iter()
        .filter_map(|row| text(&row["id"]))
        .collect();
    let moved = owe(sql, None, None, cause, now)?;
    if services.is_empty() && moved == 0 {
        return Ok(services);
    }
    exec(sql, "DELETE FROM app_service", vec![])?;
    if !services.is_empty() {
        // The version rises, so a release asked under the earlier set ends `release_services_changed`. Not a person's
        // change, so the day's count isn't touched.
        exec(
            sql,
            "INSERT INTO app_service_state (singleton, version) VALUES (1, 1)
               ON CONFLICT (singleton) DO UPDATE SET version = version + 1",
            vec![],
        )?;
    }
    audit_as(
        sql,
        moderation::PODSTER,
        moderation::PODSTER_KIND,
        "app_service.delete_owed",
        "app_service",
        None,
        Some(
            json!({ "cause": cause.code(), "services": services, "databases": moved }).to_string(),
        ),
        now,
    )?;
    Ok(services)
}

/// The room deleted (decision 276), in the delete's transaction: every service gone and every database owed at once,
/// `room_deleted`, so an operator's restore brings the room back with none.
pub(super) fn on_room_deleted(sql: &SqlStorage, now: i64) -> R<()> {
    delete_all(sql, DeletionCause::RoomDeleted, now).map(|_| ())
}

fn raise_version(sql: &SqlStorage, now: i64) -> R<()> {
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
    )
}

/// The body of `deleteAppService`: `{ confirm, expected_version }`, and nothing else.
fn parse(body: &Value) -> R<(String, u64)> {
    only_keys(body, crate::closed_bodies::DELETE_APP_SERVICE)?;
    let confirm = body["confirm"]
        .as_str()
        .ok_or_else(ApiError::invalid_argument)?
        .to_owned();
    let expected = body["expected_version"]
        .as_u64()
        .ok_or_else(ApiError::invalid_argument)?;
    Ok((confirm, expected))
}

/// `POST app-services/{binding}/delete`, the room's owner's or an admin's, as a person, in the room's transaction. Who
/// first, then the caller's own record, then the body, then core: the name's form, the name typed again, the version,
/// the service, and whether anything can still reach its databases (`service_still_bound`). **Not refused while Ship is
/// off** (ruling 117's addendum on F-10): deleting only takes away, a removal as ruling 36 allows the others, so an
/// existing-repository room, where Ship is locked off, can still delete a service added before the lock. Then the service is
/// gone, both its environments' databases are owed `owner_deleted`, the version rises, the change is counted, the audit
/// keeps its binding name and kind, and `app_service.deleted` goes to the room's owner and admins who are people, IDs only.
pub(super) fn handle_delete(
    sql: &SqlStorage,
    who: &Participant,
    binding: &str,
    body: &Value,
    holds: bool,
    runs: bool,
    now: i64,
) -> R<Value> {
    let caller = &who.caller;
    super::app_services::may_change(who)?;
    podster_policy::app_services::authorize_app_service_change(caller, holds).map_err(
        |denial| {
            // error-codes: not_a_participant, not_allowed
            ApiError::api(403, denial.code())
        },
    )?;
    // Only someone who may delete it is told about the body.
    let (confirm, expected) = parse(body)?;
    let found = rows(
        sql,
        "SELECT id, binding, kind, state FROM app_service ORDER BY binding",
        vec![],
    )?;
    let services: Vec<(String, String, String, String)> = found
        .iter()
        .map(|row| {
            (
                text(&row["id"]).unwrap_or_default(),
                text(&row["binding"]).unwrap_or_default(),
                text(&row["kind"]).unwrap_or_default(),
                text(&row["state"]).unwrap_or_default(),
            )
        })
        .collect();
    let stored: Vec<podster_core::app_services::Service<'_>> = services
        .iter()
        .filter_map(|(_, name, kind, state)| {
            Some(podster_core::app_services::Service {
                binding: name,
                kind: podster_core::app_services::ServiceKind::parse(kind).ok()?,
                state: podster_core::app_services::ServiceState::parse(state)?,
            })
        })
        .collect();
    let target = services.iter().find(|(_, name, _, _)| name == binding);
    let bound = match target {
        Some((id, _, _, _)) => reachable(sql, Some(id), &made_ids(sql, id)?)?,
        None => false,
    };
    app_service_delete(
        &stored,
        binding,
        &confirm,
        super::app_services::version(sql)?,
        expected,
        bound,
    )
    .map_err(|refusal| {
        // error-codes: service_name_invalid, invalid_argument, version_conflict, not_found, service_still_bound
        ApiError::api(refusal.status(), refusal.code())
    })?;
    let Some((id, name, kind, state)) = target else {
        return Err(ApiError::not_found());
    };
    let moved = owe(sql, Some(id), None, DeletionCause::OwnerDeleted, now)?;
    exec(
        sql,
        "DELETE FROM app_service WHERE id = ?",
        vec![id.as_str().into()],
    )?;
    raise_version(sql, now)?;
    let version = super::app_services::version(sql)?;
    audit(
        sql,
        caller,
        "app_service.deleted",
        "app_service",
        Some(json!({ "id": id, "binding": name, "kind": kind, "state": state }).to_string()),
        Some(
            json!({ "id": id, "cause": DeletionCause::OwnerDeleted.code(), "databases": moved, "version": version })
                .to_string(),
        ),
        now,
    )?;
    record_event(
        sql,
        "app_service.deleted",
        &caller.id,
        None,
        &Transition::NONE,
        roles::room_approvers(sql, &caller.id)?,
        now,
    )?;
    super::app_services::read_view(sql, runs)
}

/// Where the room's owed databases stand, for the read: each by its service's ID and environment, `deleting` or
/// `deleted`, with its cause and times. Never a database's name or ID.
///
/// **The notice** (the design's section 8, checklist item 7): the owner's words of 2026-11-17 for deleted app data,
/// `podster_core::app_store::DATA_DELETED_NOTICE`, exactly, once nothing can reach the database: D1 said it gone, or
/// nothing the room serves or keeps is bound to it ([`reachable`]). Spike S (PR 1065, 2026-12-07) re-read D1's undelete
/// window as 7 days, citing Cloudflare's API reference and its changelog of 2026-10-23, so the words are true for a
/// deleted service database. **Only when the deletion can run** (`runs`: the D1 credential configured, as
/// `store_delete`'s answer requires its store provider; `APP_SERVICES` is on wherever this is answered): otherwise the
/// words would be false, and the record says instead that the deletion is owed and runs once managed services are
/// available (`SERVICE_DELETE_OWED_NOTICE`). `null` while anything may still reach it.
pub(super) fn deletions_view(sql: &SqlStorage, runs: bool) -> R<Value> {
    rows(
        sql,
        "SELECT service_id, environment, resource_id, cause, owed_at, gone_at FROM app_service_deletion ORDER BY owed_at, service_id, environment",
        vec![],
    )?
    .iter()
    .map(|row| {
        let gone = !row["gone_at"].is_null();
        let ids: Vec<String> = text(&row["resource_id"]).into_iter().collect();
        let notice = if gone {
            Some(podster_core::app_store::DATA_DELETED_NOTICE)
        } else if !runs {
            Some(podster_core::app_services::SERVICE_DELETE_OWED_NOTICE)
        } else if !reachable(sql, None, &ids)? {
            Some(podster_core::app_store::DATA_DELETED_NOTICE)
        } else {
            None
        };
        Ok(json!({
            "service_id": row["service_id"],
            "environment": row["environment"],
            "state": if gone { "deleted" } else { "deleting" },
            "cause": row["cause"],
            "owed_at": row["owed_at"],
            "deleted_at": row["gone_at"],
            "notice": notice,
        }))
    })
    .collect::<R<Vec<Value>>>()
    .map(Value::Array)
}

// --- The job --------------------------------------------------------------------------------------------------------

/// One owed record as its row holds it.
struct Owed {
    name: String,
    id: Option<String>,
    create_sent_at: Option<i64>,
    first_gone_at: Option<i64>,
    gone_at: Option<i64>,
    place_released: bool,
    attempts: i64,
}

impl Owed {
    fn record(&self) -> DeletionRecord<'_> {
        DeletionRecord {
            name: &self.name,
            id: self.id.as_deref(),
            create_sent_at: self.create_sent_at,
            first_gone_at: self.first_gone_at,
            gone_at: self.gone_at,
            place_released: self.place_released,
        }
    }
}

fn owed_row(row: &Value) -> Owed {
    Owed {
        name: text(&row["resource_name"]).unwrap_or_default(),
        id: text(&row["resource_id"]),
        create_sent_at: row["create_sent_at"].as_i64(),
        first_gone_at: row["first_gone_at"].as_i64(),
        gone_at: row["gone_at"].as_i64(),
        place_released: !row["place_released_at"].is_null(),
        attempts: int(&row["attempts"]),
    }
}

const OWED_COLUMNS: &str = "resource_name, resource_id, create_sent_at, first_gone_at, gone_at, place_released_at, attempts";

fn owed_now(sql: &SqlStorage, name: &str) -> R<Option<Owed>> {
    Ok(rows(
        sql,
        &format!("SELECT {OWED_COLUMNS} FROM app_service_deletion WHERE resource_name = ?"),
        vec![name.into()],
    )?
    .first()
    .map(owed_row))
}

/// What one step writes to a record, only while it is as the step read it (its ID, its first read of gone, and gone).
enum Write {
    /// Tried again after a wait that grows with each try that decided nothing.
    Retry,
    /// Due again at `next`, the count of tries set back.
    Until(i64),
    /// The first read of gone that counts, due again at `next`.
    NoteGone(i64),
    /// D1 described it: still there. Any note of gone forgotten, and deleted again after a wait.
    Present,
    /// Found by its name under this ID: recorded, and due at once.
    Found(String),
    /// Gone, by two reads of D1's own not-found, or never made.
    Gone,
    /// The ledger answered the place's release.
    Released,
}

fn write(sql: &SqlStorage, before: &Owed, step: &Write, now: i64) -> R<bool> {
    let wait = now.saturating_add(delete_wait_ms(before.attempts));
    let (set, bind): (&str, Vec<V>) = match step {
        Write::Retry => ("attempts = attempts + 1, next_at = ?1", vec![wait.into()]),
        Write::Until(next) => ("attempts = 0, next_at = ?1", vec![(*next).into()]),
        Write::NoteGone(next) => (
            "attempts = 0, first_gone_at = ?2, next_at = ?1",
            vec![(*next).into(), now.into()],
        ),
        Write::Present => (
            "attempts = attempts + 1, first_gone_at = NULL, next_at = ?1",
            vec![wait.into()],
        ),
        Write::Found(id) => {
            let taken = !rows(
                sql,
                "SELECT 1 AS t FROM app_service_deletion WHERE resource_id = ?1
                 UNION ALL SELECT 1 AS t FROM app_service_resource WHERE resource_id = ?1
                 UNION ALL SELECT 1 AS t FROM app_store WHERE store_id = ?1",
                vec![id.as_str().into()],
            )?
            .is_empty();
            if taken || !podster_core::app_store::d1_id_form(id) {
                return Ok(false);
            }
            (
                "attempts = 0, resource_id = ?2, first_gone_at = NULL, next_at = ?1",
                vec![now.into(), id.as_str().into()],
            )
        }
        Write::Gone => (
            "attempts = 0, gone_at = ?2, next_at = ?1",
            vec![now.into(), now.into()],
        ),
        Write::Released => (
            "attempts = 0, place_released_at = ?2, next_at = NULL",
            vec![now.into(), now.into()],
        ),
    };
    let mut bind = bind;
    while bind.len() < 2 {
        bind.push(V::Null);
    }
    bind.extend([
        now.into(),
        before.name.as_str().into(),
        before.id.as_deref().map_or(V::Null, V::from),
        before.first_gone_at.map_or(V::Null, V::from),
        before.gone_at.map_or(V::Null, V::from),
    ]);
    exec(
        sql,
        &format!(
            "UPDATE app_service_deletion SET {set}, updated_at = ?3 WHERE resource_name = ?4 AND resource_id IS ?5
               AND first_gone_at IS ?6 AND gone_at IS ?7"
        ),
        bind,
    )?;
    let after = owed_now(sql, &before.name)?;
    Ok(after.is_some_and(|after| {
        after.id != before.id
            || after.first_gone_at != before.first_gone_at
            || after.gone_at != before.gone_at
            || after.place_released != before.place_released
            || after.attempts != before.attempts
    }))
}

/// When the job next has something to do, or `None`: nothing owed and due, or `APP_SERVICES` off, or no D1 credential,
/// in which case the work waits, recorded as owed, without waking the room.
pub(super) fn next_due(sql: &SqlStorage, env: &Env, switched_on: bool) -> R<Option<i64>> {
    if !switched_on || StoreProvider::from_env(env).is_none() {
        return Ok(None);
    }
    Ok(rows(
        sql,
        "SELECT min(next_at) AS due FROM app_service_deletion WHERE next_at IS NOT NULL",
        vec![],
    )?
    .first()
    .and_then(|row| row["due"].as_i64()))
}

impl Workspace {
    fn service_ledger_name(&self, sql: &SqlStorage) -> R<String> {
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

    /// **A store in the deployment's ledger, from the room** (PR 994's review, item 2): noted when its create is about to
    /// be sent, as a service database is reserved before its create, and dropped once its deletion counted it gone.
    /// **Whether or not `APP_SERVICES` is on** (ruling 117, F-2 of the managed services review): the ledger is Podster's
    /// own object, not a provider, and a store made while the switch is off must still count once it goes on. Best
    /// effort: the store's own path is never refused or held by it, and the store reconcile's hourly walk notes and drops
    /// the same names again, so an answer lost here is made right within a walk.
    pub(super) async fn store_in_ledger(&self, name: &str, gone: bool) {
        if !podster_core::app_store::is_store_name(name) {
            return;
        }
        let sql = self.state.storage().sql();
        let (Ok(ledger), Ok(room)) = (self.service_ledger_name(&sql), self.room_id()) else {
            return;
        };
        let path = if gone {
            crate::principal::service_ledger::RELEASE
        } else {
            crate::principal::service_ledger::NOTE_STORE
        };
        let _ = crate::principal::service_ledger::call(
            &self.env,
            &ledger,
            path,
            &json!({ "resource_name": name, "workspace_id": room }),
        )
        .await;
    }

    /// Gives the ledger the place back for a record gone, and records that it answered. No answer: tried again later.
    async fn give_back_place(&self, sql: &SqlStorage, owed: &Owed) -> R<&'static str> {
        let ledger = self.service_ledger_name(sql)?;
        let room = self.room_id()?;
        let answer = crate::principal::service_ledger::call(
            &self.env,
            &ledger,
            crate::principal::service_ledger::RELEASE,
            &json!({ "resource_name": owed.name, "workspace_id": room }),
        )
        .await;
        let now = release_now(sql);
        Ok(match answer {
            Ok(_) => {
                write(sql, owed, &Write::Released, now)?;
                "service_place_released"
            }
            Err(_) => {
                write(sql, owed, &Write::Retry, now)?;
                "service_ledger_unanswered"
            }
        })
    }

    /// One owed record's step, from the pass's one whole list where it needs one.
    async fn delete_service_one(
        &self,
        sql: &SqlStorage,
        provider: &StoreProvider,
        list: Option<&[(String, String)]>,
        name: &str,
    ) -> R<()> {
        let Some(owed) = owed_now(sql, name)? else {
            return Ok(());
        };
        let step = deletion_step(&owed.record());
        let now = release_now(sql);
        let code = match &step {
            DeletionStep::Nothing => return Ok(()),
            DeletionStep::Malformed => {
                write(sql, &owed, &Write::Retry, now)?;
                "service_record_malformed"
            }
            DeletionStep::GiveBackPlace => self.give_back_place(sql, &owed).await?,
            DeletionStep::NeverSent => {
                // Nothing was ever sent under this name, so nothing was made: gone now, then its place goes back.
                write(sql, &owed, &Write::Gone, now)?;
                match owed_now(sql, name)? {
                    Some(gone) => self.give_back_place(sql, &gone).await?,
                    None => "service_record_changed",
                }
            }
            DeletionStep::List => {
                match after_list(
                    list,
                    &owed.name,
                    owed.create_sent_at,
                    owed.first_gone_at,
                    now,
                ) {
                    DeleteOutcome::Found(id) => {
                        if write(sql, &owed, &Write::Found(id), now)? {
                            "service_found_by_name"
                        } else {
                            write(sql, &owed, &Write::Retry, now)?;
                            "service_record_changed"
                        }
                    }
                    DeleteOutcome::TooSoon { at } => {
                        write(sql, &owed, &Write::Until(at), now)?;
                        "service_list_too_soon"
                    }
                    DeleteOutcome::NoteGone { at } => {
                        write(sql, &owed, &Write::NoteGone(at), now)?;
                        "service_not_listed_noted"
                    }
                    DeleteOutcome::WaitGone { at } => {
                        write(sql, &owed, &Write::Until(at), now)?;
                        "service_not_listed_wait"
                    }
                    DeleteOutcome::Gone => {
                        write(sql, &owed, &Write::Gone, now)?;
                        match owed_now(sql, name)? {
                            Some(gone) => self.give_back_place(sql, &gone).await?,
                            None => "service_record_changed",
                        }
                    }
                    DeleteOutcome::Present | DeleteOutcome::Unknown => {
                        write(sql, &owed, &Write::Retry, now)?;
                        "service_list_unknown"
                    }
                }
            }
            DeletionStep::Delete(id) | DeletionStep::Read(id) => {
                let ids = vec![id.clone()];
                // By the database's own ID only (PR 994's review, item 1): the service's ID would also match a release
                // bound to the service's other database, or to the new one a later label made, and hold this one for good.
                // Only `deleteAppService`'s pre-check matches by the service, since it deletes them all.
                if reachable(sql, None, &ids)? {
                    // Held, whatever the cause: never deleted while anything may still reach it.
                    write(sql, &owed, &Write::Retry, now)?;
                    "service_delete_held"
                } else {
                    // Ruling 117, F-5: sent only if D1 describes this ID under exactly the recorded name. An ID that
                    // names another database is never deleted: the job stops on it, records it and tries again later.
                    let names_another = matches!(step, DeletionStep::Delete(_))
                        && provider.delete_named(id, &owed.name).await
                            == podster_core::app_store::BeforeDelete::NamesAnother;
                    if names_another {
                        write(sql, &owed, &Write::Retry, release_now(sql))?;
                        log(sql, "service_delete_names_another");
                        return Ok(());
                    }
                    // Its answer isn't trusted: only the read says gone.
                    let read = provider.read_service(id, &owed.name).await;
                    let now = release_now(sql);
                    match after_read(read, owed.first_gone_at, now) {
                        DeleteOutcome::NoteGone { at } => {
                            write(sql, &owed, &Write::NoteGone(at), now)?;
                            "service_gone_noted"
                        }
                        DeleteOutcome::WaitGone { at } => {
                            write(sql, &owed, &Write::Until(at), now)?;
                            "service_gone_wait"
                        }
                        DeleteOutcome::Gone => {
                            write(sql, &owed, &Write::Gone, now)?;
                            match owed_now(sql, name)? {
                                Some(gone) => self.give_back_place(sql, &gone).await?,
                                None => "service_record_changed",
                            }
                        }
                        DeleteOutcome::Present => {
                            write(sql, &owed, &Write::Present, now)?;
                            "service_still_there"
                        }
                        _ => {
                            write(sql, &owed, &Write::Retry, now)?;
                            "service_read_unknown"
                        }
                    }
                }
            }
        };
        log(sql, code);
        Ok(())
    }

    /// **The deletion job**, from the room's alarm. Behind `APP_SERVICES` and the D1-only credential. Settles first, then
    /// deletes (the module's header).
    pub(super) async fn service_delete_upkeep(&self) -> R<()> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? || store::needs_migration(&sql)? {
            return Ok(());
        }
        let now = release_now(&sql);
        let due: Vec<Owed> = rows(
            &sql,
            &format!("SELECT {OWED_COLUMNS} FROM app_service_deletion WHERE next_at IS NOT NULL AND next_at <= ? ORDER BY next_at, resource_name LIMIT ?"),
            vec![now.into(), BATCH.into()],
        )?
        .iter()
        .map(owed_row)
        .collect();
        if due.is_empty() {
            return Ok(());
        }
        if !crate::app_services::switched_on(&self.env).await {
            log(
                &sql,
                podster_core::app_services::MakeHold::ServicesOff.code(),
            );
            return Ok(());
        }
        let Some(provider) = StoreProvider::from_env(&self.env) else {
            log(&sql, podster_core::app_store::STORE_PROVIDER_MISSING);
            return Ok(());
        };
        let deadline = now_ms() + PASS_BUDGET_MS;
        // Settle first: one whole list for the pass, if any record here needs one.
        let lists = due
            .iter()
            .any(|owed| deletion_step(&owed.record()) == DeletionStep::List);
        let list = if lists { provider.list().await } else { None };
        if let Some(list) = list.as_deref() {
            self.settle_live_creates(&sql, list)?;
        }
        let (first, then): (Vec<&Owed>, Vec<&Owed>) = due
            .iter()
            .partition(|owed| deletion_step(&owed.record()).settles());
        for owed in first.into_iter().chain(then) {
            if now_ms() > deadline {
                break;
            }
            if let Err(error) = self
                .delete_service_one(&sql, &provider, list.as_deref(), &owed.name)
                .await
            {
                log(&sql, error.code().unwrap_or("internal_error"));
                if let Some(now_owed) = owed_now(&sql, &owed.name)? {
                    write(&sql, &now_owed, &Write::Retry, release_now(&sql))?;
                }
            }
        }
        Ok(())
    }

    /// Settle first, for the room's live records too: a record still `creating` whose create was sent, listed by its
    /// name, is recorded made, as the make step's own settling would, so a database whose answer was lost is never
    /// forgotten. One not listed stays as it is: only the make step's later settling decides it, never by sending again.
    fn settle_live_creates(&self, sql: &SqlStorage, list: &[(String, String)]) -> R<()> {
        for row in rows(
            sql,
            "SELECT service_id, environment, resource_name FROM app_service_resource WHERE state = 'creating' AND create_sent_at IS NOT NULL",
            vec![],
        )? {
            let (Some(service), Some(environment), Some(name)) = (
                text(&row["service_id"]),
                row["environment"]
                    .as_str()
                    .and_then(podster_core::app_services::parse_environment),
                text(&row["resource_name"]),
            ) else {
                continue;
            };
            if let Some((id, _)) = list.iter().find(|(_, listed)| *listed == name) {
                let code = self.made_service_database(&service, environment, &name, id)?;
                log(sql, if code == "made" { "service_settled" } else { code });
            }
        }
        Ok(())
    }

    /// An operator deletes the app's managed services (slice 3). The Worker has checked the operator. **For the room's
    /// current label the app is suspended first,** in a transaction of its own, exactly as an operator's suspension, so
    /// nothing serves or writes; then, in a second transaction, every service is gone and every database owed,
    /// `operator_takedown`, audited and told as Podster's act. **A retired label** owes nothing more here: its databases
    /// were owed when it retired, and the room's current app is never touched for it. Asking again changes nothing.
    /// Answers `{ label, services, deletions }`.
    pub(super) async fn app_services_delete(&self, mut req: Request) -> R<Value> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? || !crate::app_services::switched_on(&self.env).await {
            return Err(ApiError::not_found());
        }
        self.migrate_if_needed()?;
        let body: Value =
            serde_json::from_str(&req.text().await?).map_err(|_| ApiError::invalid_argument())?;
        let label = body["label"].as_str().unwrap_or_default().to_owned();
        let reason = body["reason"]
            .as_str()
            .and_then(podster_policy::moderation::Reason::from_name)
            .ok_or_else(ApiError::invalid_argument)?;
        if !podster_core::release::is_label(&label)
            || rows(
                &sql,
                "SELECT label FROM app_label WHERE label = ? AND kind = 'production'",
                vec![label.as_str().into()],
            )?
            .is_empty()
        {
            return Err(ApiError::not_found());
        }
        let current = release_commit::label_current(&sql, &label)?;
        if current {
            let (store, suspended) = (sql.clone(), label.clone());
            transaction_sync(&self.state, move || {
                takedown::set(
                    &store,
                    &json!({ "label": suspended, "suspended": true, "reason": reason.name() }),
                    now_ms(),
                )
                .map(|_| ())
            })?;
            release_commit::bookkeeping(&self.state);
        }
        let runs = super::store_delete::provider_configured(&self.env, &sql);
        let out: Rc<RefCell<Option<Value>>> = Rc::new(RefCell::new(None));
        let (slot, store, answered_label) = (out.clone(), sql.clone(), label.clone());
        transaction_sync(&self.state, move || {
            let now = release_now(&store);
            let services = if current {
                delete_all(&store, DeletionCause::OperatorTakedown, now)?
            } else {
                vec![]
            };
            if !services.is_empty() {
                record_event(
                    &store,
                    "app_service.deleted",
                    moderation::PODSTER,
                    None,
                    &Transition::NONE,
                    roles::room_approvers(&store, moderation::PODSTER)?,
                    now,
                )?;
            }
            *slot.borrow_mut() = Some(json!({
                "label": answered_label,
                "services": services.len(),
                "deletions": deletions_view(&store, runs)?,
            }));
            Ok(())
        })?;
        self.arm(false, false).await?;
        let answer = out.borrow_mut().take();
        answer.ok_or_else(|| ApiError::internal("an app's services deletion answered nothing"))
    }
}
