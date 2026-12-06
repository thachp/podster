//! The room's Ship switch (issue 891; the architect's rulings 23, 31, 32 and 36 of 2026-12-03): `setShip`, what the room read
//! says of it, and the one check every Ship write makes. What is decided is `podster_core::ship`; who may turn it is
//! `podster_policy::ship`.
//!
//! **On unless turned off.** A room with no `ship_setting` row has Ship on, so every room made before the switch keeps
//! releasing as it did. A room on a working copy of an existing repository (`repo_link_source.source = 'upstream'`) has it
//! off and locked, whatever is stored.
//!
//! **Off refuses every write that publishes, extends or changes what's live with `ship_off`** ([`require_on`]), called by
//! each one's handler inside its transaction, after who is asking: `requestRelease` (an agent's `deploy_release` too),
//! `approveRelease`, `rollbackRelease`, `requestPreview`, `setReleaseConfig` switching release on, `setAppEnvVar` and
//! `removeAppEnvVar`, and the custom and preview hostnames' requests and checks. A stored answer of a command committed
//! while Ship was on is still replayed. **Takedowns stay allowed** (ruling 36): `declineRelease`, `deletePreview`,
//! `removeAppHostname`, `removePreviewHostname`, `deleteAppData` and `setReleaseConfig` switching release off.
//!
//! **Off is never a takedown** (ruling 32). Turning it off calls nothing of `takedown` or `release_off`, ends no release
//! and deletes nothing: the release job takes no Ship check, so a release already approved finishes going live, a preview
//! stays until it expires, and the live release keeps serving. Decision 204's triggers stay the only ways an app comes down.
use super::*;
use podster_core::ship::{check_on, switch, Ship, ShipError};
use podster_policy::ship::{may_switch_ship, names_who_switched, SHIP_CHANGED};

/// Erased with a deleted room's content (`room_delete::erase_if_due`), in this order, before the core tables. The room's Ship switch (issue 891, step 91): who last changed it, by ID.
pub(super) const ERASED: &[&str] = &["ship_setting"];

fn refused(error: ShipError) -> ApiError {
    match error {
        ShipError::Off => ApiError::api(409, "ship_off"),
        ShipError::Locked => ApiError::api(409, "ship_locked"),
    }
}

/// The stored row, if anyone changed the switch: whether it's on, and who changed it last.
fn stored(sql: &SqlStorage) -> R<Option<(bool, String)>> {
    Ok(
        rows(sql, "SELECT enabled, changed_by FROM ship_setting", vec![])?
            .first()
            .map(|row| {
                (
                    int(&row["enabled"]) == 1,
                    text(&row["changed_by"]).unwrap_or_default(),
                )
            }),
    )
}

/// The room's Ship state now: its owner's or an admin's setting, or on, and off and locked on an existing repository, once
/// linked or while the request for its working copy is still on its way (ruling 40), so it never reads as on in between.
pub(super) fn state(sql: &SqlStorage) -> R<Ship> {
    let upstream = !rows(
        sql,
        "SELECT 1 AS up FROM repo_link_source s JOIN repo_link l ON l.id = s.link_id WHERE l.provider = 'github' AND s.source = 'upstream'
         UNION ALL
         SELECT 1 AS up FROM repo_request_source s JOIN repo_request q ON q.id = s.request_id WHERE q.state NOT IN ('failed', 'uncertain')",
        vec![],
    )?
    .is_empty();
    Ok(Ship::of(stored(sql)?.map(|(on, _)| on), upstream))
}

/// Refuses a Ship write while the room has Ship off, as core decides. Each Ship write's handler calls it first in its
/// transaction, after who is asking.
pub(super) fn require_on(sql: &SqlStorage) -> R<()> {
    check_on(state(sql)?).map_err(refused)
}

/// The room read's Ship fields (`getWorkspace`): `ship_enabled` and `ship_locked` for everyone in the room, and
/// `ship_off_by`, the person who turned it off, only while it's off by someone's switch and only to a person who isn't a
/// guest or there through a public claim; null otherwise. An ID: the gateway adds that person's own name on a person's
/// session read. Never an agent's.
pub(super) fn read(
    sql: &SqlStorage,
    caller: &Caller,
    public_participant: bool,
    answer: &mut Value,
) -> R<()> {
    let ship = state(sql)?;
    let named = !ship.on && !ship.locked && !public_participant && names_who_switched(caller);
    let off_by = match stored(sql)? {
        Some((false, by)) if named && !by.is_empty() => Value::String(by),
        _ => Value::Null,
    };
    answer["ship_enabled"] = json!(ship.on);
    answer["ship_locked"] = json!(ship.locked);
    answer["ship_off_by"] = off_by;
    Ok(())
}

/// `setShip`: the room's Ship switch, for its owner or a human admin, people only, as every room setting. It moves
/// `policy_version` and writes an audit entry saying which way, and records [`SHIP_CHANGED`] for everyone in the room,
/// notifying nobody. Saving the value already there changes nothing; turning a locked room on is `ship_locked`. Turning it
/// off unpublishes, ends and deletes nothing, and turning it on restores the same configuration and history.
pub(super) fn handle_switch(sql: &SqlStorage, caller: &Caller, body: &Value, now: i64) -> R<Value> {
    if !may_switch_ship(caller) {
        // The same rule as a verdict, so someone with no role here is told so.
        ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageRoom))?;
        return Err(ApiError::not_allowed());
    }
    require_policy_version(sql, body)?;
    // No other field is taken, so a misspelled one is never silently ignored.
    if body.as_object().is_none_or(|fields| {
        fields
            .keys()
            .any(|key| key != "policy_version" && key != "ship")
    }) {
        return Err(ApiError::invalid_argument());
    }
    let on = body
        .get("ship")
        .and_then(Value::as_bool)
        .ok_or_else(ApiError::invalid_argument)?;
    let prior = state(sql)?;
    if switch(prior, on).map_err(refused)? {
        exec(sql, "INSERT INTO ship_setting (singleton, enabled, changed_by, changed_at) VALUES (1, ?1, ?2, ?3)
            ON CONFLICT (singleton) DO UPDATE SET enabled = ?1, changed_by = ?2, changed_at = ?3",
            vec![flag(on), caller.id.as_str().into(), now.into()])?;
        audit(
            sql,
            caller,
            SHIP_CHANGED,
            "workspace",
            Some(json!({ "ship": prior.on }).to_string()),
            Some(json!({ "ship": on }).to_string()),
            now,
        )?;
        record_event(
            sql,
            SHIP_CHANGED,
            &caller.id,
            None,
            &Transition::NONE,
            Vec::<String>::new(),
            now,
        )?;
    }
    let version = rows(sql, "SELECT policy_version FROM workspace", vec![])?
        .first()
        .map_or(0, |row| int(&row["policy_version"]));
    Ok(json!({ "ship": on, "locked": prior.locked, "policy_version": version }))
}
