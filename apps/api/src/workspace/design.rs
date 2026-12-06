//! Design and the Demo site, slice G4a (issue 979, `docs/spec/DESIGN-DEMO.md`; rulings 71, 72 and 78): the room's Design
//! switch, the Demo read, its access setting, Demo grants and a task's design references, behind `DESIGN_DEMOS`. What is
//! decided is `podster_core::demo`; who may is `podster_policy::demo`.
//!
//! **Nothing here calls Cloudflare or GitHub.** Publishing a revision, making one current, retiring one and approval
//! through `verify_task` need the Demo dispatch namespace and the release App's reads, and are slice G4b's.
//!
//! - **Off by default** (decision 1): a room with no `design_setting` row has Design off. A room on a working copy of an
//!   existing repository has it off and locked (decision 3), read from the room's own repository rows. **Ship is never
//!   read** (decision 2): nothing here asks the Ship switch.
//! - **Off refuses writes that publish or change what's served** (`design_off`, after who is asking): access, giving a
//!   grant and linking a reference. Taking a grant back and unlinking stay allowed. Off takes nothing down.
//! - Events carry IDs only: never a host, a label, a path or a file name.
use super::*;
use podster_core::demo::{
    check_design_refs, check_write, switch, DemoError, DemoWrite, Design, DesignError, RefTarget,
    RevisionSource, RevisionState,
};
use podster_policy::demo::{
    authorize_access, authorize_manage, host_shown, may_switch_design, DemoDenial,
};
use podster_policy::preview::ViewStanding;

/// The room's Design switch changed. Everyone in the room sees it, as Ship's; which way is in the audit log.
pub(crate) use podster_policy::demo::DESIGN_CHANGED;
/// The Demo's access setting changed. IDs only.
pub(super) const DEMO_ACCESS_CHANGED: &str = "demo.access_changed";
/// A Demo grant was given or taken. The event's subject is the holder. IDs only.
pub(super) const DEMO_GRANT_CHANGED: &str = "demo.grant_changed";
/// A task's design references changed. IDs only.
pub(super) const TASK_DESIGN_REFS_CHANGED: &str = "task.design_refs_changed";

/// Revisions a page of `getDemo` lists, newest first.
const PAGE: i64 = 50;

fn refused(error: DesignError) -> ApiError {
    match error {
        DesignError::Off => ApiError::api(409, "design_off"),
        DesignError::Locked => ApiError::api(409, "design_locked"),
    }
}

fn denied(denial: DemoDenial) -> ApiError {
    match denial {
        DemoDenial::NotParticipant => ApiError::api(403, "not_a_participant"),
        DemoDenial::NotAllowed => ApiError::not_allowed(),
    }
}

fn only_keys(body: &Value, allowed: &[&str]) -> R<()> {
    let object = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    if object.keys().all(|key| allowed.contains(&key.as_str())) {
        Ok(())
    } else {
        Err(ApiError::invalid_argument())
    }
}

/// The stored switch, if anyone changed it: whether it's on, who changed it last and when.
fn stored(sql: &SqlStorage) -> R<Option<(bool, String, i64)>> {
    Ok(rows(
        sql,
        "SELECT enabled, changed_by, changed_at FROM design_setting",
        vec![],
    )?
    .first()
    .map(|row| {
        (
            int(&row["enabled"]) == 1,
            text(&row["changed_by"]).unwrap_or_default(),
            int(&row["changed_at"]),
        )
    }))
}

/// Whether the room is on an existing repository: its link is a working copy of one, or the request for one is still on
/// its way. The same rows Ship's lock reads, read here on their own so Design never asks Ship.
fn existing_repository(sql: &SqlStorage) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT 1 AS up FROM repo_link_source s JOIN repo_link l ON l.id = s.link_id WHERE l.provider = 'github' AND s.source = 'upstream'
         UNION ALL
         SELECT 1 AS up FROM repo_request_source s JOIN repo_request q ON q.id = s.request_id WHERE q.state NOT IN ('failed', 'uncertain')",
        vec![],
    )?
    .is_empty())
}

/// The room's Design state now.
pub(super) fn state(sql: &SqlStorage) -> R<Design> {
    Ok(Design::of(
        stored(sql)?.map(|(on, _, _)| on),
        existing_repository(sql)?,
    ))
}

/// Whether the caller is in the room only through a public claim.
fn standing(sql: &SqlStorage, caller: &Caller) -> R<ViewStanding> {
    Ok(ViewStanding {
        through_public_claim: public_claims::is_public_participant(sql, &caller.id)?,
        // The caller's place was held against the gateway's assertion as they were resolved (decision 30).
        place_holds: true,
    })
}

/// `GET design/settings`: the switch, whether it's locked, and who last changed it and when. Anyone in the room, as a
/// person; `getDesignSettings` is person-only (ruling 78), so an agent never reaches it.
pub(super) fn read_settings(sql: &SqlStorage, who: &Participant) -> R<Value> {
    if who.caller.role == Role::None {
        return Err(ApiError::api(403, "not_a_participant"));
    }
    // People only (ruling 78), held here as well as by the gateway's person-only filter: an agent reads `get_demo`.
    if who.caller.kind != PrincipalKind::Person {
        return Err(ApiError::not_allowed());
    }
    let design = state(sql)?;
    let (changed_by, changed_at) = match stored(sql)? {
        Some((_, by, at)) => (json!(by), json!(at)),
        None => (Value::Null, Value::Null),
    };
    Ok(json!({
        "enabled": design.on,
        "locked": design.locked,
        "changed_by": changed_by,
        "changed_at": changed_at,
        "can": { "switch": may_switch_design(&who.caller) && !design.locked },
    }))
}

/// `PUT design/settings`: the owner or a human admin, people only. Turning it on in a locked room is `design_locked`.
/// Saving the value already there changes nothing. It moves no `policy_version`'s meaning beyond the check every room
/// setting makes, writes an audit entry saying which way, and records [`DESIGN_CHANGED`] for everyone in the room,
/// notifying nobody. Turning it off takes nothing down.
pub(super) fn handle_switch(sql: &SqlStorage, caller: &Caller, body: &Value, now: i64) -> R<Value> {
    if !may_switch_design(caller) {
        ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageRoom))?;
        return Err(ApiError::not_allowed());
    }
    require_policy_version(sql, body)?;
    only_keys(body, &["policy_version", "enabled"])?;
    let on = body
        .get("enabled")
        .and_then(Value::as_bool)
        .ok_or_else(ApiError::invalid_argument)?;
    let prior = state(sql)?;
    if switch(prior, on).map_err(refused)? {
        exec(sql, "INSERT INTO design_setting (singleton, enabled, changed_by, changed_at) VALUES (1, ?1, ?2, ?3)
            ON CONFLICT (singleton) DO UPDATE SET enabled = ?1, changed_by = ?2, changed_at = ?3",
            vec![flag(on), caller.id.as_str().into(), now.into()])?;
        audit(
            sql,
            caller,
            DESIGN_CHANGED,
            "workspace",
            Some(json!({ "design": prior.on }).to_string()),
            Some(json!({ "design": on }).to_string()),
            now,
        )?;
        record_event(
            sql,
            DESIGN_CHANGED,
            &caller.id,
            None,
            &Transition::NONE,
            Vec::<String>::new(),
            now,
        )?;
    }
    Ok(json!({ "enabled": on, "locked": prior.locked }))
}

/// The Demo's stored configuration: access, main label, current revision, access epoch and version. Room only, version 0,
/// before anyone set it.
struct Config {
    public: bool,
    main_label: Option<String>,
    current: Option<String>,
    epoch: i64,
    version: i64,
}

fn config(sql: &SqlStorage) -> R<Config> {
    Ok(match rows(
        sql,
        "SELECT access, main_label, current_revision_id, access_epoch, version FROM demo_config",
        vec![],
    )?
    .first()
    {
        Some(row) => Config {
            public: row["access"].as_str() == Some("public"),
            main_label: text(&row["main_label"]),
            current: text(&row["current_revision_id"]),
            epoch: int(&row["access_epoch"]),
            version: int(&row["version"]),
        },
        None => Config {
            public: false,
            main_label: None,
            current: None,
            epoch: 0,
            version: 0,
        },
    })
}

fn host(label: Option<&str>, domain: Option<&str>) -> Value {
    match (label, domain) {
        (Some(label), Some(domain)) => json!(format!("{label}.{domain}")),
        _ => Value::Null,
    }
}

/// `GET demo` (`get_demo`, hidden from agents until G4b): whether Design is on, the access setting, the current revision,
/// and a page of revisions, newest first. A draft of a task the caller can't see is left out. A host is named only as
/// `podster_policy::demo::host_shown` says: a draft's only to a person who may view it, another's or the main host to
/// anyone in the room while the Demo is public, and otherwise only to who may view.
pub(super) fn read(
    sql: &SqlStorage,
    who: &Participant,
    url: &Url,
    domain: Option<&str>,
) -> R<Value> {
    let caller = &who.caller;
    if caller.role == Role::None {
        return Err(ApiError::api(403, "not_a_participant"));
    }
    let design = state(sql)?;
    let config = config(sql)?;
    let standing = standing(sql, caller)?;
    let before = match query_str(url, "before") {
        Some(id) if podster_core::demo::is_revision_id(&id) => Some(id),
        Some(_) => return Err(ApiError::invalid_argument()),
        None => None,
    };
    let found = rows(
        sql,
        "SELECT id, commit_sha, mockup_tree_sha, build_id, label, task_id, submission_no, source, state, requested_at,
                served_at, approved_at, failure_code, expires_at, retired_at
           FROM demo_revision
          WHERE ?1 IS NULL OR requested_at < (SELECT requested_at FROM demo_revision WHERE id = ?1)
                OR (requested_at = (SELECT requested_at FROM demo_revision WHERE id = ?1) AND id < ?1)
          ORDER BY requested_at DESC, id DESC LIMIT ?2",
        vec![before.as_deref().into(), (PAGE + 1).into()],
    )?;
    let more = found.len() as i64 > PAGE;
    // The cursor is the last row this page scanned, shown or not, so a page whose rows were all left out still lets the
    // caller page on.
    let cursor = found.get(PAGE as usize - 1).map(|row| row["id"].clone());
    let mut revisions = Vec::new();
    for row in found.iter().take(PAGE as usize) {
        let source = row["source"]
            .as_str()
            .and_then(RevisionSource::parse)
            .ok_or_else(|| ApiError::internal("demo_revision source"))?;
        let state = row["state"]
            .as_str()
            .and_then(RevisionState::parse)
            .ok_or_else(|| ApiError::internal("demo_revision state"))?;
        let task = text(&row["task_id"]);
        if let Some(task_id) = task.as_deref() {
            match store::load_task(sql, task_id)? {
                Some(task) if can_see_task(caller, &task) => {}
                _ => continue,
            }
        }
        let draft = source == RevisionSource::Draft && state != RevisionState::Approved;
        let shown = state.serves() && host_shown(caller, standing, config.public, draft);
        revisions.push(json!({
            "id": row["id"],
            "commit_sha": row["commit_sha"],
            "mockup_tree_sha": row["mockup_tree_sha"],
            "build_id": row["build_id"],
            "source": source.as_str(),
            "state": state.as_str(),
            "task_id": task,
            "submission_no": row["submission_no"],
            "failure_code": row["failure_code"],
            "requested_at": row["requested_at"],
            "served_at": row["served_at"],
            "approved_at": row["approved_at"],
            "expires_at": row["expires_at"],
            "retired_at": row["retired_at"],
            "host": if shown { host(text(&row["label"]).as_deref(), domain) } else { Value::Null },
        }));
    }
    let main_shown = config.current.is_some() && host_shown(caller, standing, config.public, false);
    Ok(json!({
        "enabled": design.on,
        "locked": design.locked,
        "access": if config.public { "public" } else { "room" },
        "version": config.version,
        "current_revision_id": config.current,
        "host": if main_shown { host(config.main_label.as_deref(), domain) } else { Value::Null },
        "revisions": revisions,
        "next_before": if more { cursor.unwrap_or(Value::Null) } else { Value::Null },
    }))
}

/// `PUT demo/access` (Q3, ruling 72): `room` or `public`, with the Demo's `version`. Going public in a private room is the
/// owner's alone; in a public room the owner's or a human admin's; back to Room only either's. People only. Going back to
/// Room only raises the access epoch, so every ticket and session signed before is refused once the hosts' entries are
/// written. Records [`DEMO_ACCESS_CHANGED`] and an audit entry naming who set it. `design_off` while Design is off.
pub(super) fn handle_access(
    sql: &SqlStorage,
    caller: &Caller,
    body: &Value,
    holds: bool,
    now: i64,
) -> R<Value> {
    only_keys(body, &["version", "access"])?;
    let to_public = match body.get("access").and_then(Value::as_str) {
        Some("public") => true,
        Some("room") => false,
        _ => return Err(ApiError::invalid_argument()),
    };
    let version = body
        .get("version")
        .and_then(Value::as_i64)
        .ok_or_else(ApiError::invalid_argument)?;
    authorize_access(caller, to_public, payments::is_public(sql)?, holds).map_err(denied)?;
    check_write(state(sql)?, DemoWrite::SetAccess).map_err(refused)?;
    let prior = config(sql)?;
    if version != prior.version {
        return Err(ApiError::api(409, "version_conflict"));
    }
    if prior.public == to_public {
        return Ok(
            json!({ "access": if to_public { "public" } else { "room" }, "version": prior.version }),
        );
    }
    // Back to Room only can shrink who may view, so the epoch rises.
    let epoch = if to_public {
        prior.epoch
    } else {
        prior.epoch + 1
    };
    let next = prior.version + 1;
    exec(sql, "INSERT INTO demo_config (singleton, access, access_epoch, version, set_by, set_at) VALUES (1, ?1, ?2, ?3, ?4, ?5)
        ON CONFLICT (singleton) DO UPDATE SET access = ?1, access_epoch = ?2, version = ?3, set_by = ?4, set_at = ?5",
        vec![(if to_public { "public" } else { "room" }).into(), epoch.into(), next.into(), caller.id.as_str().into(), now.into()])?;
    audit(
        sql,
        caller,
        DEMO_ACCESS_CHANGED,
        "workspace",
        Some(json!({ "public": prior.public }).to_string()),
        Some(json!({ "public": to_public }).to_string()),
        now,
    )?;
    record_event(
        sql,
        DEMO_ACCESS_CHANGED,
        &caller.id,
        None,
        &Transition::NONE,
        Vec::<String>::new(),
        now,
    )?;
    Ok(json!({ "access": if to_public { "public" } else { "room" }, "version": next }))
}

/// `PUT` or `DELETE demo/grants/{principal}` (decision 8): the owner or a human admin, people only. A grant names one
/// current participant, person or agent, and authorizes only publishing drafts of their own accepted design task: nothing
/// else reads it. Giving one needs Design on (`design_off`); taking one back doesn't. Giving or taking what is already so
/// changes nothing. Records [`DEMO_GRANT_CHANGED`] about the holder, IDs only.
pub(super) fn handle_grant(
    sql: &SqlStorage,
    caller: &Caller,
    principal: &str,
    give: bool,
    holds: bool,
    now: i64,
) -> R<Value> {
    authorize_manage(caller, holds).map_err(denied)?;
    check_write(
        state(sql)?,
        if give {
            DemoWrite::GiveGrant
        } else {
            DemoWrite::TakeGrant
        },
    )
    .map_err(refused)?;
    if !crate::valid_id(principal) {
        return Err(ApiError::invalid_argument());
    }
    let held = !rows(
        sql,
        "SELECT 1 AS held FROM demo_grant WHERE principal_id = ?",
        vec![principal.into()],
    )?
    .is_empty();
    if give {
        // Only a current participant may hold one.
        if store::participant(sql, principal)?.is_none() {
            return Err(ApiError::not_found());
        }
        if !held {
            exec(
                sql,
                "INSERT INTO demo_grant (principal_id, granted_by, granted_at) VALUES (?, ?, ?)",
                vec![principal.into(), caller.id.as_str().into(), now.into()],
            )?;
        }
    } else if held {
        exec(
            sql,
            "DELETE FROM demo_grant WHERE principal_id = ?",
            vec![principal.into()],
        )?;
    }
    if held != give {
        audit(
            sql,
            caller,
            DEMO_GRANT_CHANGED,
            principal,
            Some(json!({ "granted": held }).to_string()),
            Some(json!({ "granted": give }).to_string()),
            now,
        )?;
        store::record_event_about(
            sql,
            DEMO_GRANT_CHANGED,
            &caller.id,
            Some(principal),
            None,
            &Transition::NONE,
            Vec::<String>::new(),
            now,
        )?;
    }
    Ok(json!({ "principal_id": principal, "granted": give }))
}

/// `PUT tasks/{t}/design-refs` (decision 10): the whole list of approved revisions a task names, at most 5, with the task's
/// `version`. Whoever may edit the task (`TaskAction::Update`). It changes neither the task's version nor its status.
/// Linking needs Design on (`design_off`); an empty list unlinks and doesn't. A revision that isn't approved is
/// `invalid_argument`; one the room doesn't have `demo_not_found`. Records [`TASK_DESIGN_REFS_CHANGED`], IDs only.
pub(super) fn handle_refs(
    sql: &SqlStorage,
    caller: &Caller,
    task_id: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    require_id(task_id)?;
    let task = store::load_task(sql, task_id)?.ok_or_else(ApiError::task_not_found)?;
    ApiError::from_verdict(authorize_task(caller, &task, TaskAction::Update))?;
    only_keys(body, &["version", "revision_ids"])?;
    let version = body
        .get("version")
        .and_then(Value::as_i64)
        .ok_or_else(ApiError::invalid_argument)?;
    let ids = body
        .get("revision_ids")
        .and_then(Value::as_array)
        .ok_or_else(ApiError::invalid_argument)?
        .iter()
        .map(|id| id.as_str().ok_or_else(ApiError::invalid_argument))
        .collect::<R<Vec<&str>>>()?;
    check_write(
        state(sql)?,
        if ids.is_empty() {
            DemoWrite::UnlinkReference
        } else {
            DemoWrite::LinkReference
        },
    )
    .map_err(refused)?;
    if version != task.version as i64 {
        return Err(ApiError::api(409, "version_conflict"));
    }
    let mut known = std::collections::BTreeMap::new();
    for id in &ids {
        if let Some(row) = rows(
            sql,
            "SELECT state, task_id FROM demo_revision WHERE id = ?",
            vec![(*id).into()],
        )?
        .first()
        {
            // A revision of a task the caller can't see is one they're never told exists.
            if let Some(source) = text(&row["task_id"]) {
                match store::load_task(sql, &source)? {
                    Some(source) if can_see_task(caller, &source) => {}
                    _ => continue,
                }
            }
            known.insert(
                (*id).to_string(),
                row["state"].as_str().and_then(RevisionState::parse),
            );
        }
    }
    check_design_refs(&ids, |id| match known.get(id) {
        None => RefTarget::Unknown,
        Some(Some(state)) => RefTarget::Known(*state),
        // A stored state the room doesn't recognise is never approved.
        Some(None) => RefTarget::Known(RevisionState::Failed),
    })
    .map_err(|error| match error {
        DemoError::NotFound => ApiError::api(404, "demo_not_found"),
        _ => ApiError::invalid_argument(),
    })?;
    let before: Vec<String> = rows(
        sql,
        "SELECT revision_id FROM task_design_ref WHERE task_id = ? ORDER BY revision_id",
        vec![task_id.into()],
    )?
    .iter()
    .filter_map(|row| text(&row["revision_id"]))
    .collect();
    let mut after: Vec<String> = ids.iter().map(|id| (*id).to_string()).collect();
    after.sort();
    if before != after {
        exec(
            sql,
            "DELETE FROM task_design_ref WHERE task_id = ?",
            vec![task_id.into()],
        )?;
        for id in &ids {
            exec(
                sql,
                "INSERT INTO task_design_ref (task_id, revision_id, linked_by, linked_at) VALUES (?, ?, ?, ?)",
                vec![task_id.into(), (*id).into(), caller.id.as_str().into(), now.into()],
            )?;
        }
        record_event(
            sql,
            TASK_DESIGN_REFS_CHANGED,
            &caller.id,
            Some(task_id),
            &Transition::NONE,
            Vec::<String>::new(),
            now,
        )?;
    }
    Ok(json!({ "task_id": task_id, "revision_ids": ids }))
}

/// Who may manage the Demo (access, grants), by the room's rows alone, before the caller's own record is read and again in
/// the transaction: the owner or a human admin, as people.
pub(super) fn may_manage(who: &Participant) -> R<()> {
    authorize_manage(&who.caller, true).map_err(denied)
}
