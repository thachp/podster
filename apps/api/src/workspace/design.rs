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
    authorize_access, authorize_manage, host_shown, may_switch_design, DemoDenial, PublishOf,
};
use podster_policy::preview::ViewStanding;

/// Erased with a deleted room's content (`room_delete::erase_if_due`), in this order, before the core tables. Design and the Demo site (issue 979, step 110): each task's design references, the Demo grants and the switch, by ID.
/// A reference names a task, so it goes before the task. The Demo's configuration and its revisions are kept, with the
/// release and serve records, since they name the scripts and labels the room's takedown still needs. So are its jobs,
/// its rewrite and its orphans (steps 113 to 115): script names, revision IDs and times only, owed their takedown whether
/// or not the room is deleted, and each row goes once its script is gone. The custom Demo hostname's `demo_custom_host`
/// (step 119) is kept too, as the hostname records are: the long end frees the claim only once its entry is confirmed gone.
pub(super) const ERASED: &[&str] = &["task_design_ref", "demo_grant", "design_setting"];

/// The room's Design switch changed. Everyone in the room sees it, as Ship's; which way is in the audit log. Told to the
/// owner and human admins (section 9.4).
pub(crate) use podster_policy::demo::DESIGN_CHANGED;
/// The Demo's access setting changed. IDs only.
pub(super) const DEMO_ACCESS_CHANGED: &str = "demo.access_changed";
/// A Demo grant was given or taken. The event's subject is the holder. IDs only.
pub(super) const DEMO_GRANT_CHANGED: &str = "demo.grant_changed";
/// A task's design references changed. IDs only; told to the owner and human admins (section 9.4).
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
/// setting makes, writes an audit entry saying which way, and records [`DESIGN_CHANGED`] for everyone in the room, told
/// to the owner and human admins but whoever switched it, as every Demo event is (section 9.4). Turning it off takes
/// nothing down.
pub(super) fn handle_switch(sql: &SqlStorage, caller: &Caller, body: &Value, now: i64) -> R<Value> {
    if !may_switch_design(caller) {
        ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageRoom))?;
        return Err(ApiError::not_allowed());
    }
    require_policy_version(sql, body)?;
    only_keys(body, crate::closed_bodies::SET_DESIGN_SETTINGS)?;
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
            managers(sql, &caller.id)?,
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
    /// Who last changed the access setting, and when; the first Make current's asker before anyone has.
    set_by: Option<String>,
    set_at: Option<i64>,
}

fn config(sql: &SqlStorage) -> R<Config> {
    Ok(match rows(
        sql,
        "SELECT access, main_label, current_revision_id, access_epoch, version, set_by, set_at FROM demo_config",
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
            set_by: text(&row["set_by"]),
            set_at: (!row["set_at"].is_null()).then(|| int(&row["set_at"])),
        },
        None => Config {
            public: false,
            main_label: None,
            current: None,
            epoch: 0,
            version: 0,
            set_by: None,
            set_at: None,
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
    now: i64,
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
        // The task a draft came from, by its title and board key, for the revision's "From" (a label only, agent content
        // shown as data). Only a task the caller can see; otherwise the revision is left out.
        let (task_title, task_key) = match task.as_deref() {
            Some(task_id) => match store::load_task(sql, task_id)? {
                Some(found) if can_see_task(caller, &found) => (
                    json!(found.title),
                    json!(crate::task_keys::of_task(sql, task_id)?),
                ),
                _ => continue,
            },
            None => (Value::Null, Value::Null),
        };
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
            "task_title": task_title,
            "task_key": task_key,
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
    // Who made the Demo public and when (follow-up of PR 1090's review), to people only, and only while it is public: the
    // config's `set_by` is the last access change's, so it names who set it public.
    let person = caller.kind == PrincipalKind::Person;
    // Only the room's own people (owner, admins, members), never a guest, a public-claim participant or an agent (PR 1094's
    // review).
    let insider = person
        && matches!(caller.role, Role::Owner | Role::Admin | Role::Member)
        && !standing.through_public_claim;
    let (access_set_by, access_set_at) = match (config.public, insider, &config.set_by) {
        (true, true, Some(by)) => (json!(by), json!(config.set_at)),
        _ => (Value::Null, Value::Null),
    };
    // The room's limits as they stand (section 4): publishes asked for this UTC day, and revisions kept (failed and retired
    // left out, decision 78's count), the same counts publishing checks. People other than guests, who see no revisions.
    let (published_today, kept) = if person && caller.role != Role::Guest {
        let (today, kept) = counts(sql, now)?;
        (json!(today), json!(kept))
    } else {
        (Value::Null, Value::Null)
    };
    // The custom Demo hostname (slice G6): its name and setup status only, to whoever is shown the main host, since it
    // serves exactly what the main host serves. Its challenge and setup facts are the owner's, on `getDemoHostname`.
    let custom_host = if host_shown(caller, standing, config.public, false) {
        super::hostname::demo_host_view(sql, now)?
    } else {
        Value::Null
    };
    Ok(json!({
        "enabled": design.on,
        "locked": design.locked,
        "access": if config.public { "public" } else { "room" },
        "version": config.version,
        "current_revision_id": config.current,
        "host": if main_shown { host(config.main_label.as_deref(), domain) } else { Value::Null },
        "custom_hostname": custom_host,
        "revisions": revisions,
        "next_before": if more { cursor.unwrap_or(Value::Null) } else { Value::Null },
        "access_set_by": access_set_by,
        "access_set_at": access_set_at,
        "published_today": published_today,
        "kept": kept,
    }))
}

/// Publishes asked for since the start of `now`'s UTC day, and revisions kept (requested, uploading, served or approved):
/// what [`podster_core::demo::check_publish`] judges, and what `getDemo` shows.
fn counts(sql: &SqlStorage, now: i64) -> R<(i64, i64)> {
    let count = |query: &str, values: Vec<V>| -> R<i64> {
        Ok(rows(sql, query, values)?
            .first()
            .map_or(0, |row| int(&row["n"])))
    };
    let today = count(
        "SELECT count(*) AS n FROM demo_revision WHERE requested_at >= ?",
        vec![day_start(now).into()],
    )?;
    let kept = count(
        "SELECT count(*) AS n FROM demo_revision WHERE state IN ('requested', 'uploading', 'served', 'approved')",
        vec![],
    )?;
    Ok((today, kept))
}

/// `PUT demo/access` (Q3, ruling 72): `room` or `public`, with the Demo's `version`. Going public in a private room is the
/// owner's alone; in a public room the owner's or a human admin's; back to Room only either's. People only. Going back to
/// Room only raises the access epoch, so every ticket and session signed before is refused once the hosts' entries are
/// written. Records [`DEMO_ACCESS_CHANGED`] and an audit entry naming who set it. Going public is `design_off` while Design
/// is off; going back to Room only is a takedown, never refused for the switch or a suspension (ruling 87).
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
    // Back to Room only narrows who may open it: a takedown, allowed while Design is off or the room is suspended, so a
    // room going private can always take its public Demo with it (ruling 87).
    let write = if to_public {
        DemoWrite::SetAccess
    } else {
        DemoWrite::MakeRoomOnly
    };
    check_write(state(sql)?, write).map_err(refused)?;
    not_suspended(sql, write)?;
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
    // Every live entry carries the access and epoch it was written with: they're rewritten (H2).
    owe_rewrite(sql, now)?;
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
        managers(sql, &caller.id)?,
        now,
    )?;
    Ok(json!({ "access": if to_public { "public" } else { "room" }, "version": next }))
}

/// **The room's public Demos, for its visibility read** (ruling 87): a public Demo stays public when its room goes private,
/// since visibility never changes as a side effect, so the confirmation lists them and offers to make each Room only in
/// the same step, each through `PUT demo/access`. A room has one Demo, so this is empty or holds one: its `version`, for
/// that command, and its main host, or `null` while nothing is current. Only the visibility read's full level, the owner's
/// and human admins', who may also make it Room only, calls this. Empty while the Demo is Room only.
pub(super) fn public_demos(sql: &SqlStorage, domain: Option<&str>) -> R<Vec<Value>> {
    let config = config(sql)?;
    if !config.public {
        return Ok(Vec::new());
    }
    let main = if config.current.is_some() {
        host(config.main_label.as_deref(), domain)
    } else {
        Value::Null
    };
    // The custom Demo hostname once it is proved (slice G6; ruling 87): it serves what the main host serves, so making the
    // Demo Room only gates it too.
    let custom = super::hostname::demo_claimed_host(sql)?;
    Ok(vec![
        json!({ "version": config.version, "host": main, "custom_hostname": custom }),
    ])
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
            managers(sql, &caller.id)?,
            now,
        )?;
    }
    Ok(json!({ "principal_id": principal, "granted": give }))
}

/// `PUT tasks/{t}/design-refs` (decision 10): the whole list of approved revisions a task names that the caller can see,
/// at most 5 in all, with the task's `version`. Whoever may edit the task (`TaskAction::Update`). It never changes the
/// task's status; a change raises its version, so two editors saving at once can't overwrite each other
/// (`version_conflict` for the second; PR 1094's review). **Stored references the caller can't see are kept:** only the
/// visible ones are replaced. Linking needs Design on (`design_off`); a list that only takes away from the visible ones is
/// an unlink and doesn't (section 7, ruling 87). A revision that isn't approved is `invalid_argument`; one the room doesn't
/// have `demo_not_found`. Records [`TASK_DESIGN_REFS_CHANGED`], IDs only, told to the owner and human admins but whoever
/// linked.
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
    only_keys(body, crate::closed_bodies::SET_TASK_DESIGN_REFS)?;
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
    // What the task names now, split by whether the caller can see the revision's source task. Those it can't are never
    // shown to it, so a save keeps them as they are and replaces only the visible ones.
    let mut visible = Vec::new();
    let mut hidden = Vec::new();
    for row in rows(
        sql,
        "SELECT d.revision_id, r.task_id FROM task_design_ref d JOIN demo_revision r ON r.id = d.revision_id
          WHERE d.task_id = ? ORDER BY d.revision_id",
        vec![task_id.into()],
    )? {
        let Some(id) = text(&row["revision_id"]) else {
            continue;
        };
        let seen = match text(&row["task_id"]) {
            Some(source) => {
                matches!(store::load_task(sql, &source)?, Some(source) if can_see_task(caller, &source))
            }
            None => true,
        };
        if seen {
            visible.push(id);
        } else {
            hidden.push(id);
        }
    }
    // Taking away only, or saving what's there, is an unlink: a takedown, allowed while Design is off.
    let unlink = ids.iter().all(|id| visible.iter().any(|seen| seen == id));
    check_write(
        state(sql)?,
        if unlink {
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
            "SELECT state, task_id, source FROM demo_revision WHERE id = ?",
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
            let state = row["state"].as_str().and_then(RevisionState::parse);
            let target = match (
                row["source"].as_str().and_then(RevisionSource::parse),
                state,
            ) {
                (Some(RevisionSource::Draft), Some(state)) => RefTarget::Known(state),
                (Some(RevisionSource::DefaultBranch), Some(state)) => {
                    RefTarget::DefaultBranch(state)
                }
                // A stored source or state the room doesn't recognise is never approved.
                _ => RefTarget::Known(RevisionState::Failed),
            };
            known.insert((*id).to_string(), target);
        }
    }
    check_design_refs(&ids, |id| {
        known.get(id).copied().unwrap_or(RefTarget::Unknown)
    })
    .map_err(|error| match error {
        DemoError::NotFound => ApiError::api(404, "demo_not_found"),
        _ => ApiError::invalid_argument(),
    })?;
    // The hidden ones count toward the task's 5 too, refused with their own code so an editor who sees fewer than 5
    // isn't told only that the list is malformed (PR 1094's review). It names neither which nor how many are kept.
    podster_core::demo::check_design_ref_room(hidden.len(), ids.len()).map_err(demo_refused)?;
    let mut after: Vec<String> = ids.iter().map(|id| (*id).to_string()).collect();
    after.sort();
    let mut next = task.version as i64;
    if visible != after {
        for id in &visible {
            if !after.contains(id) {
                exec(
                    sql,
                    "DELETE FROM task_design_ref WHERE task_id = ? AND revision_id = ?",
                    vec![task_id.into(), id.as_str().into()],
                )?;
            }
        }
        for id in &ids {
            if !visible.iter().any(|seen| seen == id) {
                exec(
                    sql,
                    "INSERT INTO task_design_ref (task_id, revision_id, linked_by, linked_at) VALUES (?, ?, ?, ?)",
                    vec![task_id.into(), (*id).into(), caller.id.as_str().into(), now.into()],
                )?;
            }
        }
        next += 1;
        // Only the version and time move, never through `store::save_task`: its side effects all follow a status or a
        // submission change (`left_accepted_at`, the work log's drafts), and this changes neither. Nor is it an
        // `updateTask`: a reference isn't instructions or criteria, so no material change, no payment rule 8, no
        // provenance. The version still rises, so an assignee acting on an older read gets `version_conflict` and
        // reads the task again (PR 1094's review).
        exec(
            sql,
            "UPDATE task SET version = ?, updated_at = ? WHERE id = ?",
            vec![next.into(), now.into(), task_id.into()],
        )?;
        record_event(
            sql,
            TASK_DESIGN_REFS_CHANGED,
            &caller.id,
            Some(task_id),
            &Transition {
                task_version: Some(next as u64),
                ..Transition::NONE
            },
            managers(sql, &caller.id)?,
            now,
        )?;
    }
    Ok(json!({ "task_id": task_id, "revision_ids": ids, "version": next }))
}

/// `GET demo/grants` (owed by the review of PR 1090; the demo's "Demo grants" list): who holds a Demo grant now, who gave
/// it and when, IDs and times only, oldest first. The room's own people (`may_list_grants`): the owner, human admins and
/// members, as people, not through a public claim. Only a holder who is still a participant is listed; a departure drops
/// the row in its own transaction anyway (section 5). A read grants nothing, so nobody's `Principal` is asked. Design being
/// off doesn't hide it: taking a grant back stays allowed then (ruling 95).
pub(super) fn read_grants(sql: &SqlStorage, who: &Participant) -> R<Value> {
    let standing = standing(sql, &who.caller)?;
    podster_policy::demo::may_list_grants(&who.caller, standing).map_err(denied)?;
    let mut grants = Vec::new();
    for row in rows(
        sql,
        "SELECT principal_id, granted_by, granted_at FROM demo_grant ORDER BY granted_at, principal_id",
        vec![],
    )? {
        let Some(principal) = text(&row["principal_id"]) else {
            continue;
        };
        if store::participant(sql, &principal)?.is_none() {
            continue;
        }
        grants.push(json!({
            "principal_id": principal,
            "granted_by": row["granted_by"],
            "granted_at": row["granted_at"],
        }));
    }
    Ok(json!({ "grants": grants }))
}

/// **Who and where for reading the default branch's head** (`GET demo/main-head`, owed by the review of PR 1090), by the
/// room's rows, before anything is read from GitHub: who may publish from the default branch (`authorize_main_head`), then
/// the Design switch (`design_off`, `design_locked`) and an operator's hold, each as publishing would be refused, so the
/// release App's shared read budget is never spent for an answer nobody could use.
pub(super) fn main_head_standing(sql: &SqlStorage, who: &Participant) -> R<()> {
    podster_policy::demo::authorize_main_head(&who.caller, true).map_err(denied)?;
    check_write(state(sql)?, DemoWrite::Publish).map_err(refused)?;
    not_suspended(sql, DemoWrite::Publish)
}

/// Who may manage the Demo (access, grants), by the room's rows alone, before the caller's own record is read and again in
/// the transaction: the owner or a human admin, as people.
pub(super) fn may_manage(who: &Participant) -> R<()> {
    authorize_manage(&who.caller, true).map_err(denied)
}

// ── Slice G6: the custom Demo hostname ─────────────────────────────────────────────────────────────────────────────

/// Who may read, ask for, check or remove the room's custom Demo hostname, by the room's rows alone, before the caller's
/// own record is read and again in the transaction: the owner alone, as a person (`authorize_hostname`; G6 decision 1).
pub(super) fn may_set_hostname(who: &Participant) -> R<()> {
    podster_policy::demo::authorize_hostname(&who.caller, true).map_err(denied)
}

/// **Who and where for a custom Demo hostname command**, in the room's transaction (slice G6): the owner, as a person
/// whose place still `holds` (`authorize_hostname`); then, for an ask or a check, the Design switch (`design_off`,
/// `design_locked`) and an operator's hold (`public_surface_suspended`, `app_suspended`), each after who. A removal only
/// takes down: no switch and no hold refuses it. Ship and release are never read (DESIGN-DEMO.md section 2).
pub(super) fn hostname_standing(
    sql: &SqlStorage,
    who: &Participant,
    holds: bool,
    change: podster_policy::release::HostnameChange,
) -> R<()> {
    use podster_policy::release::HostnameChange;
    podster_policy::demo::authorize_hostname(&who.caller, holds).map_err(denied)?;
    let write = match change {
        HostnameChange::Request => DemoWrite::RequestHostname,
        HostnameChange::Check => DemoWrite::CheckHostname,
        HostnameChange::Remove => DemoWrite::RemoveHostname,
    };
    check_write(state(sql)?, write).map_err(refused)?;
    not_suspended(sql, write)
}

/// **The Demo's custom hostname goes with the Demo** (slice G6), in the caller's transaction, by `code`: whenever the
/// whole Demo is taken down ([`take_down_all`]: the room deleted or archived, an operator's suspension of its public
/// surface, its app or a Demo label), the room's open Demo request ends as a preview's does when the preview goes. One
/// whose proof was never taken to the hostname's object is over at once; one whose proof was is set `ending`, and the job
/// withdraws it there or, claimed, ends it the long way: its host closed now, so the applier takes the entry down, the
/// custom hostname deleted at Cloudflare and read until gone, and only then the claim freed. Told as
/// `demo_hostname.refused` or `demo_hostname.ending`, IDs and codes only.
fn end_hostname(sql: &SqlStorage, code: &str, now: i64) -> R<()> {
    use podster_core::hostnames::HostnameRole;
    let Some(row) = rows(
        sql,
        "SELECT id, hostname, state, proved_at FROM hostname_request WHERE open = 1 AND role = 'demo'",
        vec![],
    )?
    .into_iter()
    .next() else {
        return Ok(());
    };
    let id = text(&row["id"]).unwrap_or_default();
    let hostname = text(&row["hostname"]).unwrap_or_default();
    match row["state"].as_str() {
        Some("claimed") => {
            super::custom_hostname::end_committed(sql, &id, &hostname, code, now)?;
        }
        Some("pending") => {
            let state = if row["proved_at"].is_null() {
                exec(
                    sql,
                    "UPDATE hostname_request SET state = 'ended', open = NULL, end_reason = ?, ended_at = ?, updated_at = ? WHERE id = ?",
                    vec![code.into(), now.into(), now.into(), id.as_str().into()],
                )?;
                "ended"
            } else {
                exec(
                    sql,
                    "UPDATE hostname_request SET state = 'ending', end_reason = ?, updated_at = ? WHERE id = ?",
                    vec![code.into(), now.into(), id.as_str().into()],
                )?;
                "ending"
            };
            let role = HostnameRole::Demo;
            let kind = super::hostname::kind_for(role, super::hostname::HostnameEvent::Refused);
            audit_as(
                sql,
                moderation::PODSTER,
                moderation::PODSTER_KIND,
                kind,
                super::hostname::subject(role),
                None,
                Some(json!({ "request_id": id, "state": state, "reason": code }).to_string()),
                now,
            )?;
            record_event(
                sql,
                kind,
                moderation::PODSTER,
                None,
                &Transition::NONE,
                roles::room_managers(sql, moderation::PODSTER)?,
                now,
            )?;
        }
        _ => {}
    }
    Ok(())
}

/// What a custom Demo host's entry should be now, as `podster_core::demo::demo_custom_host_entry` decides it from the
/// room's own rows: the main host's gate, gate ID, epoch and current script, in the custom form for `host`, while routing
/// holds it open, nothing holds the room down and its marker hasn't set it back; otherwise `None`.
pub(super) fn custom_host_wanted(sql: &SqlStorage, host: &str, open: bool) -> R<Option<String>> {
    // A name its marker set back serves nothing until its wait is over (G6 decision 8).
    if super::demo_hostname::set_back(sql, host, super::release_recheck::release_now(sql))? {
        return Ok(None);
    }
    let config = config(sql)?;
    let gate_id = super::demo_job::gate_id(sql)?;
    let script = match (&config.main_label, &config.current) {
        (Some(label), Some(current)) => podster_core::demo::demo_script_name(label, current),
        _ => None,
    };
    Ok(podster_core::demo::demo_custom_host_entry(
        &podster_core::demo::DemoCustomHost {
            host,
            open,
            held: serving_held(sql)?,
            public: config.public,
            gate_id: &gate_id,
            epoch: u64::try_from(config.epoch).unwrap_or(0),
            current_script: script.as_deref(),
        },
    ))
}

// ── Slice G4b-1: publishing, making current, retiring, approval, departures and the task read ──────────────────────

/// A revision was asked for. IDs only; told to the owner and human admins.
pub(super) const DEMO_REVISION_REQUESTED: &str = "demo.revision_requested";
/// The design task's review approved a served draft. Told to the owner, human admins and the task's assignee.
pub(super) const DEMO_REVISION_APPROVED: &str = "demo.revision_approved";
/// A revision was retired: its host stops serving and its label is never used again. Told to the owner and human admins.
pub(super) const DEMO_REVISION_RETIRED: &str = "demo.revision_retired";

/// Who hears of the Demo's events: the owner and human admins, people only, but whoever acted.
fn managers(sql: &SqlStorage, except: &str) -> R<Vec<String>> {
    roles::room_approvers(sql, except)
}

/// Whether a label is one of the room's Demo labels: a revision's own, or the Demo's main label. A revision that failed
/// `demo_label_taken` never held its label. Labels are never reused, so a label here is never a preview's or an app's.
pub(super) fn is_demo_label(sql: &SqlStorage, label: &str) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT 1 AS demo FROM demo_revision WHERE label = ?1 AND (failure_code IS NULL OR failure_code <> 'demo_label_taken')
         UNION ALL SELECT 1 AS demo FROM demo_config WHERE main_label = ?1",
        vec![label.into()],
    )?
    .is_empty())
}

/// Whether an operator suspended one of the room's Demo labels (step 116), which holds the whole Demo down.
pub(super) fn demo_suspended(sql: &SqlStorage) -> R<bool> {
    Ok(!rows(sql, "SELECT 1 AS held FROM demo_suspension LIMIT 1", vec![])?.is_empty())
}

/// Whether the room's app is held down for the Demo: the app suspended (`takedown::app_suspended`), or a Demo label.
fn app_held(sql: &SqlStorage) -> R<bool> {
    Ok(super::takedown::app_suspended(sql)? || demo_suspended(sql)?)
}

/// Whether the room is held down by an operator now: its public surface, its app, or one of its Demo labels.
pub(super) fn serving_held(sql: &SqlStorage) -> R<bool> {
    let surface = rows(sql, "SELECT suspended_at FROM workspace", vec![])?
        .first()
        .is_some_and(|row| !row["suspended_at"].is_null());
    Ok(podster_core::demo::serving_held(surface, app_held(sql)?))
}

/// When a Demo label was suspended, and the reason's code, if it is.
pub(super) type DemoSuspensionRow = Option<(i64, String)>;
/// Whether the label was suspended before, and its row after.
pub(super) type DemoSuspensionSet = (bool, DemoSuspensionRow);

/// **An operator suspends one of the room's Demo labels, or lifts that** (step 116), in the caller's transaction, for
/// `takedown::set` when the label isn't one of the room's app labels. Suspending takes the whole Demo down
/// ([`take_down_all`]) and holds it; lifting serves nothing again by itself. `None` when the label isn't a Demo label of
/// this room. Answers whether it was suspended before, and the row after.
pub(super) fn set_suspension(
    sql: &SqlStorage,
    label: &str,
    suspended: bool,
    reason: &str,
    now: i64,
) -> R<Option<DemoSuspensionSet>> {
    if !is_demo_label(sql, label)? {
        return Ok(None);
    }
    let read = |sql: &SqlStorage| -> R<DemoSuspensionRow> {
        Ok(rows(
            sql,
            "SELECT suspended_at, reason FROM demo_suspension WHERE label = ?",
            vec![label.into()],
        )?
        .first()
        .and_then(|row| Some((row["suspended_at"].as_i64()?, text(&row["reason"])?))))
    };
    let was = read(sql)?.is_some();
    if was != suspended {
        if suspended {
            exec(
                sql,
                "INSERT INTO demo_suspension (label, suspended_at, reason) VALUES (?, ?, ?)",
                vec![label.into(), now.into(), reason.into()],
            )?;
            take_down_all(sql, "system", "app_suspended", now)?;
        } else {
            exec(
                sql,
                "DELETE FROM demo_suspension WHERE label = ?",
                vec![label.into()],
            )?;
        }
    }
    Ok(Some((was, read(sql)?)))
}

/// **An operator's suspension sticks** (the security review of PR 1041, HIGH): a write that may serve something is
/// refused 409 `public_surface_suspended` or `app_suspended` while either holds (`podster_core::demo::check_suspension`).
fn not_suspended(sql: &SqlStorage, write: DemoWrite) -> R<()> {
    let surface = rows(sql, "SELECT suspended_at FROM workspace", vec![])?
        .first()
        .is_some_and(|row| !row["suspended_at"].is_null());
    podster_core::demo::check_suspension(write, surface, app_held(sql)?)
        .map_err(|held| ApiError::api(409, held.code()))
}

fn demo_refused(error: DemoError) -> ApiError {
    match error {
        DemoError::InvalidTransition => ApiError::api(409, "invalid_transition"),
        DemoError::InvalidArgument => ApiError::invalid_argument(),
        DemoError::NotFound => ApiError::api(404, "demo_not_found"),
        DemoError::Referenced => ApiError::api(409, "demo_revision_referenced"),
        DemoError::RevisionsFull => ApiError::api(429, "demo_revisions_full"),
        DemoError::Limit => ApiError::api(429, "demo_limit"),
        DemoError::RefsFull => ApiError::api(409, "design_refs_full"),
    }
}

/// Randomness read before the transaction, for a revision's ID and its label.
pub(super) struct Fresh {
    pub(super) id: String,
    pub(super) labels: Vec<[u8; 16]>,
}

impl Fresh {
    pub(super) fn new() -> Self {
        Fresh {
            id: format!("drv_{}", uuid::Uuid::new_v4().simple()),
            labels: (0..4).map(|_| uuid::Uuid::new_v4().into_bytes()).collect(),
        }
    }
}

/// A new label for a Demo revision: the release labels' space and rule (`podster_core::release::label_from_random`),
/// never one the room ever had, of any kind. The deployment-wide index takes it when the job uploads (slice G4b-2).
pub(super) fn new_label(sql: &SqlStorage, candidates: &[[u8; 16]]) -> R<String> {
    for random in candidates {
        let label = podster_core::release::label_from_random(*random);
        let used = !rows(
            sql,
            "SELECT 1 AS used FROM app_label WHERE label = ?1
             UNION ALL SELECT 1 AS used FROM demo_revision WHERE label = ?1
             UNION ALL SELECT 1 AS used FROM demo_config WHERE main_label = ?1",
            vec![label.as_str().into()],
        )?
        .is_empty();
        if podster_core::release::label_acceptable(&label, &[]) && !used {
            return Ok(label);
        }
    }
    Err(ApiError::internal("no demo label"))
}

/// Start of the UTC day `now` (milliseconds) is in.
fn day_start(now: i64) -> i64 {
    now - now.rem_euclid(86_400_000)
}

/// `POST demo/revisions` (`publishDemoRevision`, `publish_demo_revision`): `{ task_id, commit_sha }` for a draft of a
/// design task, or `{ default_branch_commit }`. Who may is `podster_policy::demo::authorize_publish`, from the room's
/// current state: a Demo grant held now, the task's accepted assignee now, the reviewer of the waiting submission that
/// names this commit. Then Design on (`design_off`), a 40-character commit and the room's limits. It records the revision
/// as `requested` and the job's upload, and nothing else: **no GitHub read and no upload happen here.** Only `mockup/` is
/// ever read, by the job, never a folder the caller names.
pub(super) fn handle_publish(
    sql: &SqlStorage,
    caller: &Caller,
    body: &Value,
    fresh: &Fresh,
    holds: bool,
    now: i64,
) -> R<Value> {
    if caller.role == Role::None {
        return Err(ApiError::api(403, "not_a_participant"));
    }
    let fields = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    let draft = fields.contains_key("task_id") || fields.contains_key("commit_sha");
    let (task, commit) = if draft {
        only_keys(body, &["task_id", "commit_sha"])?;
        let task_id = body
            .get("task_id")
            .and_then(Value::as_str)
            .ok_or_else(ApiError::invalid_argument)?;
        let commit = body
            .get("commit_sha")
            .and_then(Value::as_str)
            .ok_or_else(ApiError::invalid_argument)?;
        require_id(task_id)?;
        let task = store::load_task(sql, task_id)?
            .filter(|task| can_see_task(caller, task))
            .ok_or_else(ApiError::task_not_found)?;
        (Some(task), commit.to_string())
    } else {
        only_keys(body, &["default_branch_commit"])?;
        let commit = body
            .get("default_branch_commit")
            .and_then(Value::as_str)
            .ok_or_else(ApiError::invalid_argument)?;
        (None, commit.to_string())
    };
    let of = match &task {
        None => PublishOf::DefaultBranch,
        Some(task) => {
            let grant_holder = !rows(
                sql,
                "SELECT 1 AS held FROM demo_grant WHERE principal_id = ?",
                vec![caller.id.as_str().into()],
            )?
            .is_empty();
            let accepted_assignee = task.assignee.as_deref() == Some(caller.id.as_str())
                && matches!(task.status, TaskStatus::Accepted | TaskStatus::Submitted);
            let reviewer_of_submission = task.reviewer == caller.id
                && task.status == TaskStatus::Submitted
                && task.submission_commit.as_deref() == Some(commit.as_str());
            PublishOf::TaskCommit {
                grant_holder,
                accepted_assignee,
                reviewer_of_submission,
            }
        }
    };
    podster_policy::demo::authorize_publish(caller, of, holds).map_err(denied)?;
    check_write(state(sql)?, DemoWrite::Publish).map_err(refused)?;
    not_suspended(sql, DemoWrite::Publish)?;
    let (today, kept) = counts(sql, now)?;
    podster_core::demo::check_publish(
        &commit,
        podster_core::demo::PublishCounts {
            today: u32::try_from(today).unwrap_or(u32::MAX),
            kept: usize::try_from(kept).unwrap_or(usize::MAX),
        },
    )
    .map_err(demo_refused)?;
    let label = new_label(sql, &fresh.labels)?;
    let task_id = task.as_ref().map(|task| task.id.clone());
    // A draft of the reviewer's waiting submission names that submission.
    let submission = task
        .as_ref()
        .filter(|task| task.submission_commit.as_deref() == Some(commit.as_str()))
        .map(|task| i64::from(task.submission_no));
    exec(
        sql,
        "INSERT INTO demo_revision (id, commit_sha, label, task_id, submission_no, source, state, requested_by, requested_at)
         VALUES (?, ?, ?, ?, ?, ?, 'requested', ?, ?)",
        vec![
            fresh.id.as_str().into(),
            commit.as_str().into(),
            label.as_str().into(),
            task_id.as_deref().into(),
            submission.into(),
            (if task.is_some() { "draft" } else { "default_branch" }).into(),
            caller.id.as_str().into(),
            now.into(),
        ],
    )?;
    exec(
        sql,
        "INSERT INTO demo_job (revision_id, kind, requested_by, requested_at) VALUES (?, 'upload', ?, ?)",
        vec![fresh.id.as_str().into(), caller.id.as_str().into(), now.into()],
    )?;
    store::record_event_about(
        sql,
        DEMO_REVISION_REQUESTED,
        &caller.id,
        Some(&fresh.id),
        task_id.as_deref(),
        &Transition::NONE,
        managers(sql, &caller.id)?,
        now,
    )?;
    Ok(json!({ "revision_id": fresh.id, "state": "requested" }))
}

/// A revision as the commands read it.
struct Revision {
    source: RevisionSource,
    state: RevisionState,
}

fn revision(sql: &SqlStorage, id: &str) -> R<Revision> {
    if !podster_core::demo::is_revision_id(id) {
        return Err(ApiError::api(404, "demo_not_found"));
    }
    let row = rows(
        sql,
        "SELECT source, state FROM demo_revision WHERE id = ?",
        vec![id.into()],
    )?;
    let row = row
        .first()
        .ok_or_else(|| ApiError::api(404, "demo_not_found"))?;
    Ok(Revision {
        source: row["source"]
            .as_str()
            .and_then(RevisionSource::parse)
            .ok_or_else(|| ApiError::internal("demo_revision source"))?,
        state: row["state"]
            .as_str()
            .and_then(RevisionState::parse)
            .ok_or_else(|| ApiError::internal("demo_revision state"))?,
    })
}

/// `POST demo/revisions/{r}/current` (decision 7): the owner or a human admin, as people. Only an approved revision, or
/// one of the default branch that's served (`invalid_transition` otherwise). It records the job's switch, replacing any
/// switch still waiting; the job re-uploads that commit's `mockup/` under the main label and switches only on a matching
/// build ID (slice G4b-2), so the current revision changes only then, and a failed switch leaves the earlier one serving.
pub(super) fn handle_current(
    sql: &SqlStorage,
    caller: &Caller,
    id: &str,
    holds: bool,
    now: i64,
) -> R<Value> {
    authorize_manage(caller, holds).map_err(denied)?;
    check_write(state(sql)?, DemoWrite::MakeCurrent).map_err(refused)?;
    not_suspended(sql, DemoWrite::MakeCurrent)?;
    let found = revision(sql, id)?;
    podster_core::demo::may_be_current(found.source, found.state).map_err(demo_refused)?;
    if config(sql)?.current.as_deref() == Some(id) {
        return Ok(json!({ "revision_id": id, "state": "current" }));
    }
    exec(sql, "DELETE FROM demo_job WHERE kind = 'current'", vec![])?;
    exec(
        sql,
        "INSERT INTO demo_job (revision_id, kind, requested_by, requested_at) VALUES (?, 'current', ?, ?)",
        vec![id.into(), caller.id.as_str().into(), now.into()],
    )?;
    Ok(json!({ "revision_id": id, "state": "switching" }))
}

/// `POST demo/revisions/{r}/retire`: the owner or a human admin, as people; a takedown, so allowed while Design is off.
/// A served or approved revision no task references (`demo_revision_referenced`); it's `retired` at once, stops being
/// current if it was, and the job owes its takedown: the script deleted, the serve entry cleared, the label retired.
pub(super) fn handle_retire(
    sql: &SqlStorage,
    caller: &Caller,
    id: &str,
    holds: bool,
    now: i64,
) -> R<Value> {
    authorize_manage(caller, holds).map_err(denied)?;
    check_write(state(sql)?, DemoWrite::Retire).map_err(refused)?;
    let found = revision(sql, id)?;
    let referenced = !rows(
        sql,
        "SELECT 1 AS used FROM task_design_ref WHERE revision_id = ?",
        vec![id.into()],
    )?
    .is_empty();
    podster_core::demo::retire(found.state, referenced).map_err(demo_refused)?;
    exec(
        sql,
        "UPDATE demo_revision SET state = 'retired', retired_at = ?, retired_by = ? WHERE id = ?",
        vec![now.into(), caller.id.as_str().into(), id.into()],
    )?;
    exec(
        sql,
        "UPDATE demo_config SET current_revision_id = NULL WHERE current_revision_id = ?",
        vec![id.into()],
    )?;
    exec(
        sql,
        "DELETE FROM demo_job WHERE revision_id = ? AND kind <> 'retire'",
        vec![id.into()],
    )?;
    exec(
        sql,
        "INSERT OR IGNORE INTO demo_job (revision_id, kind, requested_by, requested_at) VALUES (?, 'retire', ?, ?)",
        vec![id.into(), caller.id.as_str().into(), now.into()],
    )?;
    store::record_event_about(
        sql,
        DEMO_REVISION_RETIRED,
        &caller.id,
        Some(id),
        None,
        &Transition::NONE,
        managers(sql, &caller.id)?,
        now,
    )?;
    Ok(json!({ "revision_id": id, "state": "retired" }))
}

/// In `verify_task`'s transaction (decision 6): the served draft of this task built from exactly the verified
/// submission's commit is approved, the newest if there are several, and no longer expires. Nothing else approves one,
/// and approving merges, releases and deploys nothing.
pub(super) fn on_verify(
    sql: &SqlStorage,
    task: &Task,
    submission_no: u32,
    actor: &str,
    now: i64,
) -> R<()> {
    let commit = rows(
        sql,
        "SELECT commit_sha FROM submission WHERE task_id = ? AND submission_no = ?",
        vec![task.id.as_str().into(), i64::from(submission_no).into()],
    )?
    .first()
    .and_then(|row| text(&row["commit_sha"]));
    let found = rows(
        sql,
        "SELECT id, commit_sha, source, state, served_at, expires_at FROM demo_revision WHERE task_id = ? AND state = 'served'",
        vec![task.id.as_str().into()],
    )?;
    let ids: Vec<(String, String, Option<i64>, String)> = found
        .iter()
        // A draft whose 30 days have passed is owed its expiry, never an approval (the security review of PR 1035, L1).
        .filter(|row| {
            !podster_core::demo::draft_expired(
                RevisionState::Served,
                row["expires_at"].as_i64(),
                now,
            )
        })
        .filter_map(|row| {
            Some((
                text(&row["id"])?,
                text(&row["commit_sha"])?,
                row["served_at"].as_i64(),
                text(&row["source"])?,
            ))
        })
        .collect();
    let candidates: Vec<podster_core::demo::TaskRevision> = ids
        .iter()
        .filter_map(|(id, commit, served_at, source)| {
            Some(podster_core::demo::TaskRevision {
                id,
                task_id: Some(task.id.as_str()),
                commit_sha: commit,
                source: RevisionSource::parse(source)?,
                state: RevisionState::Served,
                served_at: *served_at,
            })
        })
        .collect();
    let Some(approved) =
        podster_core::demo::approved_by_verify(&candidates, &task.id, commit.as_deref())
    else {
        return Ok(());
    };
    exec(
        sql,
        "UPDATE demo_revision SET state = 'approved', approved_at = ?, expires_at = NULL, submission_no = ? WHERE id = ?",
        vec![now.into(), i64::from(submission_no).into(), approved.into()],
    )?;
    let mut told = managers(sql, actor)?;
    if let Some(assignee) = task.assignee.as_ref().filter(|a| a.as_str() != actor) {
        if !told.contains(assignee) {
            told.push(assignee.clone());
        }
    }
    store::record_event_about(
        sql,
        DEMO_REVISION_APPROVED,
        actor,
        Some(approved),
        Some(&task.id),
        &Transition::NONE,
        told,
        now,
    )
}

/// A Demo grant ends with its holder's place in the room (the security review of PR 1024): dropped in the departure's own
/// transaction, so a participant added again never regains it.
pub(super) fn end_grant_for(sql: &SqlStorage, principal: &str) -> R<()> {
    exec(
        sql,
        "DELETE FROM demo_grant WHERE principal_id = ?",
        vec![principal.into()],
    )
}

/// The task read's `design_refs` (decision 10): each linked revision's ID, commit, build ID and the path `mockup/`, only
/// where the caller can see the task it came from (a default-branch revision has none). No host: who may view a Demo
/// reads its hosts from `getDemo`.
pub(super) fn task_refs(sql: &SqlStorage, caller: &Caller, task_id: &str) -> R<Vec<Value>> {
    let found = rows(
        sql,
        "SELECT r.id, r.commit_sha, r.build_id, r.task_id FROM task_design_ref d JOIN demo_revision r ON r.id = d.revision_id
          WHERE d.task_id = ? ORDER BY d.linked_at, r.id",
        vec![task_id.into()],
    )?;
    let mut refs = Vec::new();
    for row in &found {
        if let Some(source) = text(&row["task_id"]) {
            match store::load_task(sql, &source)? {
                Some(source) if can_see_task(caller, &source) => {}
                _ => continue,
            }
        }
        refs.push(json!({
            "revision_id": row["id"],
            "commit_sha": row["commit_sha"],
            "build_id": row["build_id"],
            "path": format!("{}/", podster_core::demo::MOCKUP_DIRECTORY),
        }));
    }
    Ok(refs)
}

/// What deleting the room does to its Demo, in the delete's own transaction (the security review of PR 1035, M1): no
/// upload or switch is left waiting, so nothing is ever uploaded for a deleted room; a revision still only asked for fails
/// `room_deleted`; every live revision, served or approved, is retired with a retire row owed to the job, which takes its
/// script, serve entry and label down; and the Demo has no current revision.
pub(super) fn on_room_deleted(sql: &SqlStorage, actor: &str, now: i64) -> R<()> {
    take_down_all(sql, actor, "room_deleted", now)
}

/// The Demo's whole takedown, in the caller's transaction, by `reason` (`room_deleted` or `room_archived`): no upload or
/// switch is left waiting, a revision still only asked for fails `reason`, and every served or approved revision is
/// retired with its takedown owed to the job, the main host's included.
pub(super) fn take_down_all(sql: &SqlStorage, actor: &str, reason: &str, now: i64) -> R<()> {
    // The custom Demo hostname goes with it (slice G6), as an unpublish ends a production one.
    end_hostname(
        sql,
        podster_core::hostnames::ClaimEnd::Unpublished.code(),
        now,
    )?;
    exec(
        sql,
        "DELETE FROM demo_job WHERE kind IN ('upload', 'current')",
        vec![],
    )?;
    // An upload under way may finish after this (the security review of PR 1039, H1): its revision is owed a cleanup of
    // whatever it wrote, which the retire job does for a failed revision too.
    exec(
        sql,
        "INSERT OR IGNORE INTO demo_job (revision_id, kind, requested_by, requested_at)
           SELECT id, 'retire', ?1, ?2 FROM demo_revision WHERE state = 'uploading'",
        vec![actor.into(), now.into()],
    )?;
    exec(
        sql,
        "UPDATE demo_revision SET state = 'failed', failure_code = ? WHERE state IN ('requested', 'uploading')",
        vec![reason.into()],
    )?;
    exec(
        sql,
        "INSERT OR IGNORE INTO demo_job (revision_id, kind, requested_by, requested_at)
           SELECT id, 'retire', ?1, ?2 FROM demo_revision WHERE state IN ('served', 'approved')",
        vec![actor.into(), now.into()],
    )?;
    exec(
        sql,
        "UPDATE demo_revision SET state = 'retired', retired_at = ?1, retired_by = ?2 WHERE state IN ('served', 'approved')",
        vec![now.into(), actor.into()],
    )?;
    exec(
        sql,
        "UPDATE demo_config SET current_revision_id = NULL",
        vec![],
    )
}

/// Owes a rewrite of every live Demo entry (the security review of PR 1039, H2): an access change or an epoch raise must
/// reach the hosts' entries, so a host that went back to Room only, or whose people changed, is gated again. One row; a
/// newer owing starts its tries afresh.
pub(super) fn owe_rewrite(sql: &SqlStorage, now: i64) -> R<()> {
    exec(
        sql,
        "INSERT INTO demo_rewrite (singleton, owed_at, attempts, next_at) VALUES (1, ?1, 0, NULL)
         ON CONFLICT (singleton) DO UPDATE SET owed_at = ?1, attempts = 0, next_at = NULL",
        vec![now.into()],
    )
}

/// Raises the Demo's access epoch, as the preview's is raised, whenever who may view can shrink, and owes the rewrite.
/// A room that never set its Demo's access, nor made a revision current, has no row yet and its entries carry epoch 0:
/// once it has any revision, the row is made here at epoch 1, so the raise reaches its entries and a removed person's
/// open session ends at once rather than at the end of its hour (PR 1039's re-review: an organization departure, or any
/// removal, raised nothing in such a room). A room with no revision has never served a Demo host, so there is no session
/// to end, and no row is made.
pub(super) fn raise_epoch(sql: &SqlStorage, now: i64) -> R<()> {
    exec(
        sql,
        "INSERT INTO demo_config (singleton, access_epoch, version, set_by, set_at)
           SELECT 1, 1, 1, ?1, ?2 WHERE EXISTS (SELECT 1 FROM demo_revision)
         ON CONFLICT (singleton) DO UPDATE SET access_epoch = access_epoch + 1",
        vec!["system".into(), now.into()],
    )?;
    exec(
        sql,
        "UPDATE demo_config SET access_epoch = access_epoch + 1 WHERE NOT EXISTS (SELECT 1 FROM demo_revision)",
        vec![],
    )?;
    let live = !rows(
        sql,
        "SELECT 1 AS live FROM demo_revision WHERE state IN ('served', 'approved') LIMIT 1",
        vec![],
    )?
    .is_empty();
    if live {
        owe_rewrite(sql, now)?;
    }
    Ok(())
}
