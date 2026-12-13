//! **The owner's cleanup window for a full database** (issue 892; the architect's ruling 93 of 2026-12-10;
//! `docs/spec/MANAGED-SERVICES.md` section 6). At 500 MB the content Worker refuses every write to a label's hosts, and an
//! app's own deletes are writes, so it can't make room itself. A cleanup window lets one full environment's writes through
//! for [`CLEANUP_WINDOW_MS`], so the app's code can delete data; then the room reads the environment's sizes again and
//! wants its key back if any database is still at the cap. What starts one is pure, in
//! `podster_core::app_storage::decide_cleanup`; here is what the room keeps and does.
//!
//! - **Who:** the room's owner or a human admin, as a person whose place still holds (`authorize_app_service_change`,
//!   the people who add and delete services), never an agent: [`handle_start`]. An operator, through the operators' route,
//!   as Podster (decision 158): [`Workspace::storage_cleanup_operator`], which the daily rule doesn't count.
//! - **When:** only while the environment's current label is full; once a day per environment for a person (an amendment to ruling 99: a new preview slot's label doesn't reset it); refused while the
//!   app is suspended and in an archived room; allowed while Ship is off (it publishes nothing). Only while `APP_SERVICES`
//!   is on, where the routes are answered at all.
//! - **How it reaches the content Worker:** the window only changes what the room wants (`service_size::wanted` leaves out
//!   a label inside an open window), so the size job deletes the key and, at the window's end, writes it back if still
//!   full, each confirmed by the provider, with its backoff. Nothing is deleted and nothing is published.
//! - **Recorded:** a person's start writes the window's row, an audit entry and the room event
//!   `app.storage_cleanup_started` (its reason is the environment, never a label or a database) to the room's owner and
//!   its admins who are people, in one transaction. The window's end is logged by code, with no event.
//!
//! Logs carry the room's ID and codes only.
use super::release_recheck::release_now;
use super::*;
use podster_core::app_services::environment_name;
use podster_core::app_storage::{
    cleanup_forgotten, decide_cleanup, CleanupRefusal, CleanupStart, CleanupWindow,
};
use podster_core::preview::Environment;

pub(crate) const INTERNAL_STORAGE_CLEANUP: &str = "/internal/app-storage-cleanup";

fn table(sql: &SqlStorage) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT 1 AS t FROM sqlite_master WHERE type = 'table' AND name = 'app_storage_cleanup'",
        vec![],
    )?
    .is_empty())
}

/// Whether the room keeps any window's row: the size job then has work, if only to forget it.
pub(super) fn has_rows(sql: &SqlStorage) -> R<bool> {
    Ok(table(sql)?
        && !rows(
            sql,
            "SELECT 1 AS w FROM app_storage_cleanup LIMIT 1",
            vec![],
        )?
        .is_empty())
}

/// A label's kept window, and when the last window a person started on it began.
fn kept(sql: &SqlStorage, label: &str) -> R<Option<(CleanupWindow, Option<i64>)>> {
    if !table(sql)? {
        return Ok(None);
    }
    Ok(rows(
        sql,
        "SELECT started_at, ends_at, person_started_at FROM app_storage_cleanup WHERE label = ?",
        vec![label.into()],
    )?
    .first()
    .map(|row| {
        (
            CleanupWindow {
                started_at: int(&row["started_at"]),
                ends_at: int(&row["ends_at"]),
            },
            row["person_started_at"].as_i64(),
        )
    }))
}

/// When the last window a person started on `environment` began, whichever of its labels it was on (the security review of
/// PR 1107, an amendment to ruling 99): deleting a preview and asking for a new one draws a fresh label, so the daily rule
/// counts by environment, never by label. Rows of earlier labels are kept until a day after their last start
/// ([`cleanup_forgotten`]), so the rule never forgets a start inside its day.
fn last_person_start(sql: &SqlStorage, environment: Environment) -> R<Option<i64>> {
    if !table(sql)? {
        return Ok(None);
    }
    Ok(rows(
        sql,
        "SELECT max(person_started_at) AS at FROM app_storage_cleanup WHERE environment = ?",
        vec![environment_name(environment).into()],
    )?
    .first()
    .and_then(|row| row["at"].as_i64()))
}

/// Whether a window is open on `label` at `now`.
pub(super) fn open(sql: &SqlStorage, label: &str, now: i64) -> R<bool> {
    Ok(kept(sql, label)?.is_some_and(|(window, _)| window.open_at(now)))
}

/// When the size job next has a window's work: an open window's end, or now for one over whose sizes weren't read again.
pub(super) fn next_due(sql: &SqlStorage, now: i64) -> R<Option<i64>> {
    if !table(sql)? {
        return Ok(None);
    }
    Ok(rows(
        sql,
        "SELECT ends_at FROM app_storage_cleanup WHERE reread_at IS NULL",
        vec![],
    )?
    .iter()
    .map(|row| int(&row["ends_at"]).max(now))
    .min())
}

/// The size job's part, in its transaction, before it reads sizes: each window over whose environment's sizes weren't read
/// again since has every database of that environment, and the label's `STORE`, made due now, so this pass reads them
/// before it decides the key; and each row the daily rule no longer needs goes.
pub(super) fn upkeep(sql: &SqlStorage, now: i64) -> R<()> {
    if !table(sql)? {
        return Ok(());
    }
    for row in rows(
        sql,
        "SELECT label, environment FROM app_storage_cleanup WHERE reread_at IS NULL AND ends_at <= ?",
        vec![now.into()],
    )? {
        let (Some(label), Some(environment)) = (text(&row["label"]), text(&row["environment"]))
        else {
            continue;
        };
        exec(
            sql,
            "UPDATE app_service_size SET next_at = ?1
              WHERE resource_id IN (SELECT resource_id FROM app_service_resource WHERE state = 'made' AND environment = ?2 AND resource_id IS NOT NULL)
                 OR resource_id IN (SELECT store_id FROM app_store WHERE label = ?3 AND store_id IS NOT NULL)",
            vec![now.into(), environment.into(), label.as_str().into()],
        )?;
        exec(
            sql,
            "UPDATE app_storage_cleanup SET reread_at = ?2 WHERE label = ?1",
            vec![label.into(), now.into()],
        )?;
        console_log!(
            "service size: room={} code=storage_cleanup_ended",
            release_driver::room_id(sql)
        );
    }
    for row in rows(
        sql,
        "SELECT label, started_at, ends_at, person_started_at FROM app_storage_cleanup WHERE reread_at IS NOT NULL",
        vec![],
    )? {
        let window = CleanupWindow {
            started_at: int(&row["started_at"]),
            ends_at: int(&row["ends_at"]),
        };
        if cleanup_forgotten(window, row["person_started_at"].as_i64(), now) {
            exec(
                sql,
                "DELETE FROM app_storage_cleanup WHERE label = ?",
                vec![row["label"].as_str().unwrap_or_default().into()],
            )?;
        }
    }
    Ok(())
}

/// The environment a path names: `production` or `preview`; anything else is an unknown path.
pub(super) fn environment(name: &str) -> Option<Environment> {
    match name {
        "production" => Some(Environment::Production),
        "preview" => Some(Environment::Preview),
        _ => None,
    }
}

/// Whether `label` is full now, whatever a window says: the size job's own test (`service_size::full_labels`).
fn full(sql: &SqlStorage, label: &str) -> R<bool> {
    Ok(super::service_size::full_labels(sql)?
        .iter()
        .any(|(full, _)| full == label))
}

/// Starts a window on `label`, `environment`'s current label, for `started_by` (a person's ID, or Podster for an
/// operator's), or answers the one open. Refused by core's decision. Answers the window and whether it is new.
fn start(
    sql: &SqlStorage,
    label: &str,
    environment: Environment,
    started_by: &str,
    by_operator: bool,
    now: i64,
) -> R<(CleanupWindow, bool)> {
    let last = kept(sql, label)?;
    let decided = decide_cleanup(
        full(sql, label)?,
        last.map(|(window, _)| window),
        last_person_start(sql, environment)?,
        by_operator,
        now,
    )
    .map_err(|refusal| {
        // error-codes: storage_not_full, storage_cleanup_too_soon
        let error = ApiError::api(refusal.status(), refusal.code());
        match refusal {
            CleanupRefusal::TooSoon { retry_after } => {
                error.with_details(json!({ "retry_after": retry_after }))
            }
            CleanupRefusal::NotFull => error,
        }
    })?;
    let window = match decided {
        CleanupStart::Running(window) => return Ok((window, false)),
        CleanupStart::Started(window) => window,
    };
    let person_started_at = if by_operator {
        last.and_then(|(_, person)| person)
    } else {
        Some(window.started_at)
    };
    exec(
        sql,
        "INSERT INTO app_storage_cleanup (label, environment, started_at, ends_at, started_by, person_started_at, reread_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL)
           ON CONFLICT (label) DO UPDATE SET environment = ?2, started_at = ?3, ends_at = ?4, started_by = ?5,
             person_started_at = ?6, reread_at = NULL",
        vec![
            label.into(),
            environment_name(environment).into(),
            window.started_at.into(),
            window.ends_at.into(),
            started_by.into(),
            person_started_at.map_or(V::Null, V::from),
        ],
    )?;
    Ok((window, true))
}

/// Refused while the app is suspended: nothing serves, so there is nothing to clean through it.
fn require_not_suspended(sql: &SqlStorage) -> R<()> {
    if super::takedown::app_suspended(sql)? {
        // error-codes: app_suspended
        return Err(ApiError::api(409, "app_suspended"));
    }
    Ok(())
}

/// The window's audit entry and event, in the caller's transaction. The event's reason is the environment, so it names no
/// label and no database; it goes to the room's owner and its admins who are people.
fn record(
    sql: &SqlStorage,
    actor: &str,
    actor_kind: &str,
    environment: Environment,
    window: CleanupWindow,
    now: i64,
) -> R<()> {
    let environment = environment_name(environment);
    audit_as(
        sql,
        actor,
        actor_kind,
        "app.storage_cleanup_started",
        "app_storage",
        None,
        Some(
            json!({ "environment": environment, "started_at": window.started_at, "ends_at": window.ends_at })
                .to_string(),
        ),
        now,
    )?;
    record_event(
        sql,
        "app.storage_cleanup_started",
        actor,
        None,
        &Transition {
            reason: Some(environment),
            ..Transition::NONE
        },
        roles::room_approvers(sql, actor)?,
        now,
    )
}

/// `POST app-storage/{environment}/cleanup` (`startStorageCleanup`), in the room's transaction, after the command's own
/// archive check (`command_guard`, so an archived room is answered before anything here): who, by the room's rows; the
/// body, which takes nothing; the caller's own record (`holds`); the app not suspended; then core's decision on the
/// environment's current label (too soon last). Ship off doesn't refuse it: it publishes nothing. Answers the room's
/// services read.
pub(super) fn handle_start(
    sql: &SqlStorage,
    who: &Participant,
    environment: Environment,
    body: &Value,
    holds: bool,
    runs: bool,
) -> R<Value> {
    let caller = &who.caller;
    super::app_services::may_change(who)?;
    if !body.as_object().is_some_and(|fields| fields.is_empty()) {
        return Err(ApiError::invalid_argument());
    }
    podster_policy::app_services::authorize_app_service_change(caller, holds).map_err(
        |denial| {
            // error-codes: not_a_participant, not_allowed
            ApiError::api(403, denial.code())
        },
    )?;
    require_not_suspended(sql)?;
    let now = release_now(sql);
    let Some(label) = super::service_size::current_label(sql, environment)? else {
        // error-codes: storage_not_full
        return Err(ApiError::api(
            409,
            podster_core::app_storage::STORAGE_NOT_FULL,
        ));
    };
    let (window, new) = start(sql, &label, environment, &caller.id, false, now)?;
    if new {
        record(sql, &caller.id, kind_name(caller), environment, window, now)?;
    }
    super::app_services::read_view(sql, runs)
}

/// What people read of the room's cleanup windows, beside the sizes (`getAppServices`'s `cleanup`): for each environment
/// whose current label has a kept window, when it started and ends, whether it is open, and when a person may start the
/// next on that environment; `null` otherwise. Never a label or who started it. People only, as the sizes are.
pub(super) fn view(sql: &SqlStorage) -> R<Value> {
    let now = release_now(sql);
    let side = |environment: Environment| -> R<Value> {
        let Some(label) = super::service_size::current_label(sql, environment)? else {
            return Ok(Value::Null);
        };
        let person = last_person_start(sql, environment)?;
        Ok(match kept(sql, &label)? {
            None => Value::Null,
            Some((window, _)) => json!({
                "started_at": window.started_at,
                "ends_at": window.ends_at,
                "open": window.open_at(now),
                "next_start_at": person.map(|at| at.saturating_add(podster_core::app_storage::CLEANUP_EVERY_MS)),
            }),
        })
    };
    Ok(json!({
        "production": side(Environment::Production)?,
        "preview": side(Environment::Preview)?,
    }))
}

impl Workspace {
    /// **An operator opens a cleanup window** (ruling 93's interim, as the same command): the operators' route found the
    /// room by the label and recorded the operator in its own log; here the room acts as Podster (decision 158), on the
    /// label if it is the current label of production or of the preview, under the same rules but the daily one, which an
    /// operator's window doesn't count. Answers `{ label, environment, started_at, ends_at, open }`. A label that isn't one
    /// of the room's current labels is `not_found`.
    pub(super) async fn storage_cleanup_operator(&self, mut req: Request) -> R<Value> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? || !crate::app_services::switched_on(&self.env).await {
            return Err(ApiError::not_found());
        }
        self.migrate_if_needed()?;
        let body: Value =
            serde_json::from_str(&req.text().await?).map_err(|_| ApiError::invalid_argument())?;
        let label = body["label"].as_str().unwrap_or_default().to_owned();
        body["reason"]
            .as_str()
            .and_then(podster_policy::moderation::Reason::from_name)
            .ok_or_else(ApiError::invalid_argument)?;
        if !podster_core::release::is_label(&label) {
            return Err(ApiError::not_found());
        }
        let out: Rc<RefCell<Option<Value>>> = Rc::new(RefCell::new(None));
        let (slot, store) = (out.clone(), sql.clone());
        transaction_sync(&self.state, move || {
            if room_delete::is_deleted(&store)? {
                return Err(ApiError::workspace_not_found());
            }
            let environment = [Environment::Production, Environment::Preview]
                .into_iter()
                .find(|environment| {
                    super::service_size::current_label(&store, *environment)
                        .ok()
                        .flatten()
                        .as_deref()
                        == Some(label.as_str())
                })
                .ok_or_else(ApiError::not_found)?;
            if room_archived(&store)? {
                return Err(ApiError::workspace_archived());
            }
            require_not_suspended(&store)?;
            let now = release_now(&store);
            let (window, new) = start(&store, &label, environment, moderation::PODSTER, true, now)?;
            if new {
                record(
                    &store,
                    moderation::PODSTER,
                    moderation::PODSTER_KIND,
                    environment,
                    window,
                    now,
                )?;
            }
            *slot.borrow_mut() = Some(json!({
                "label": label,
                "environment": environment_name(environment),
                "started_at": window.started_at,
                "ends_at": window.ends_at,
                "open": window.open_at(now),
            }));
            Ok(())
        })?;
        self.arm(false, false).await?;
        let answer = out.borrow_mut().take();
        answer.ok_or_else(|| ApiError::internal("a cleanup window answered nothing"))
    }
}
