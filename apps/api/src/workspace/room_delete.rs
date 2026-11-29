//! Deleting a workroom (decision 276, the owner's ruling of 2026-11-29): `POST /v1/workspaces/{ws}/delete`, the room's
//! owner's alone, as a person. Who may is `podster_policy` (`WorkroomAction::DeleteRoom`); whether it may go ahead now is
//! `podster_core::room_delete`; here is what the room commits, in the command's one transaction, and what its alarm does
//! after.
//!
//! **In the command's transaction,** reusing each path that already takes those things down:
//! - `workspace.deleted`, IDs only, to everyone in the room, recorded first so it's the removal notice each inbox keeps
//!   (`principal::deliver` clears the room's earlier events from an inbox for it, as for `member.revoked`);
//! - the room's app unpublished, `UnpublishTrigger::RoomDeleted` through `takedown::unpublish_for`, which raises the
//!   release epoch, deletes the preview (M8 step 6) and retires the label, so its store is owed its deletion as
//!   `deleteAppData`'s job does it; the releases that hadn't gone live end in the bookkeeping that follows the commit;
//! - both custom hostnames removed, as `removeAppHostname` and `removePreviewHostname` remove them;
//! - every member's place ended: claims end, invites and invitations go, uploads still arriving are dropped, repository
//!   grants they held or gave end and their tokens are marked for revoking; every opening is closed and every pending
//!   invitation withdrawn;
//! - one ID-only line for each approved task (`room_track_record`), so approved work outlives the erasure;
//! - the status `deleted`, and `room_deletion`'s row. From then every request answers 404 `workspace_not_found`, its public
//!   page and Explore entry too, and the listing drops the room's rows.
//!
//! **After it, from the alarm** ([`upkeep`]): the organization's room slot is given back, and 7 days on the room's tasks,
//! messages, plans, files and the rest of its content are erased. Restoring a deleted room isn't built: see
//! `docs/runbooks/workroom-delete.md`. Logs carry the room's ID and codes only.
use super::*;
use podster_core::room_delete::{decide_room_delete, erase_due, RoomDeleteFacts};

/// The status a deleted room holds.
pub(super) const DELETED: &str = "deleted";

/// The reason recorded on every place a delete ends.
const REASON: &str = "workspace_deleted";

/// Whether the room is deleted. A room on an older schema can't be: deleting migrates it first.
pub(super) fn is_deleted(sql: &SqlStorage) -> R<bool> {
    Ok(rows(sql, "SELECT status FROM workspace", vec![])?
        .first()
        .is_some_and(|room| room["status"].as_str() == Some(DELETED)))
}

/// The tables of the room's content the erasure empties. What its alarm still needs to finish taking things down — the
/// release, serve, script, hostname, store and preview records, and the outboxes — is kept, as is `room_track_record`.
const ERASED: &[&str] = &[
    "message",
    "submission_file",
    "artifact",
    "submission",
    "task_dependency",
    "task_plan_change",
    "task_change",
    "merge_request",
    "a2a_held",
    "a2a_attempt",
    "handoff",
    "relationship",
    "role_invite",
    "role_claim",
    "work_role",
    "expected_output_version",
    "expected_output",
    "asset_link",
    "invitation_invitee",
    "invitation",
    "idempotency",
    "denial",
    "task",
];

/// `POST delete`, in the room's transaction, for the caller as `resolve_caller` found them. Policy, then the form's version,
/// then core, then the effects. Answers `{ status: "deleted" }`.
pub(super) fn handle(sql: &SqlStorage, who: &Participant, body: &Value, now: i64) -> R<Value> {
    let caller = &who.caller;
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::DeleteRoom))?;
    require_policy_version(sql, body)?;
    let confirm_name = body
        .get("confirm_name")
        .and_then(Value::as_str)
        .ok_or_else(ApiError::invalid_argument)?;
    let room = rows(
        sql,
        "SELECT name, status, suspended_at FROM workspace",
        vec![],
    )?;
    let room = room.first().ok_or_else(ApiError::workspace_not_found)?;
    decide_room_delete(&RoomDeleteFacts {
        name: room["name"].as_str().unwrap_or_default(),
        confirm_name,
        suspended: !room["suspended_at"].is_null(),
        deleted: room["status"].as_str() == Some(DELETED),
    })
    .map_err(|refusal| ApiError::api(refusal.status(), refusal.code()))?;

    // First, so it's the notice each inbox keeps, while everyone is still in the room. The owner hears it too: it ends their
    // place as well.
    let everyone = room_people(sql)?;
    record_event(
        sql,
        "workspace.deleted",
        &caller.id,
        None,
        &Transition::NONE,
        everyone,
        now,
    )?;
    exec(sql, "UPDATE workspace SET status = ?", vec![DELETED.into()])?;
    exec(
        sql,
        "INSERT INTO room_deletion (id, deleted_at, deleted_by) VALUES (1, ?, ?)",
        vec![now.into(), caller.id.as_str().into()],
    )?;
    // Approved work, as ID-only lines, before anything ends.
    exec(
        sql,
        "INSERT OR IGNORE INTO room_track_record (task_id, contributor_id, approved_at)
           SELECT id, assignee_id, updated_at FROM task WHERE status = 'completed' AND assignee_id IS NOT NULL",
        vec![],
    )?;
    // The app, its preview and its label, in this transaction (ADR 0010; decision 204). A room with no release configuration
    // has nothing to unpublish there, and still has any current label retired, so a store is never left behind.
    takedown::unpublish_for(
        sql,
        podster_core::release::UnpublishTrigger::RoomDeleted,
        json!({}),
        now,
    )?;
    takedown::retire_current_label(sql, now)?;
    for role in [HostnameRole::Production, HostnameRole::Preview] {
        hostname::handle_remove(sql, who, None, role, None, now)?;
    }
    end_places(sql, caller, now)?;
    audit(
        sql,
        caller,
        "workspace.deleted",
        "workspace",
        None,
        None,
        now,
    )?;
    Ok(json!({ "status": DELETED }))
}

/// Ends every place in the room: each member's, as a removal ends it but without the departure rules, which would hand
/// their tasks on in a room nobody can enter; then every opening, invite and pending invitation; then the listing.
fn end_places(sql: &SqlStorage, caller: &Caller, now: i64) -> R<()> {
    let actor_kind = kind_name(caller);
    let members = rows(
        sql,
        "SELECT principal_id, org_id, kind, role FROM member WHERE revoked_at IS NULL",
        vec![],
    )?;
    for member in &members {
        let principal = text(&member["principal_id"]).unwrap_or_default();
        let org = text(&member["org_id"]).unwrap_or_default();
        roles::end_claim(
            sql, caller, actor_kind, &principal, "revoked", REASON, true, now,
        )?;
        roles::withdraw_role_invites(sql, &principal)?;
        exec(
            sql,
            "UPDATE member SET revoked_at = ?, revocation_reason = ?, owner_consented_at = NULL WHERE principal_id = ?",
            vec![now.into(), REASON.into(), principal.as_str().into()],
        )?;
        repositories::end_grants_of_removed(sql, &caller.id, actor_kind, &principal, now)?;
        objects::drop_uploads_of(sql, &caller.id, actor_kind, &principal, now)?;
        end_invitations_of(sql, &caller.id, actor_kind, &principal, REASON, now)?;
        audit_as(
            sql,
            &caller.id,
            actor_kind,
            "member.revoked",
            &principal,
            Some(json!({ "role": member["role"], "reason": REASON }).to_string()),
            None,
            now,
        )?;
        queue_index(sql, &principal, &org, None, now)?;
    }
    repositories::end_grants_of_former_givers(sql, &caller.id, actor_kind, now)?;
    store::mark_stale_repo_tokens(sql, now)?;
    exec(
        sql,
        "UPDATE work_role SET closed_at = ? WHERE closed_at IS NULL",
        vec![now.into()],
    )?;
    exec(sql, "DELETE FROM role_invite", vec![])?;
    exec(
        sql,
        "UPDATE invitation SET status = 'withdrawn' WHERE status = 'pending'",
        vec![],
    )?;
    person_invitations::erase_ended(sql, now)?;
    // The owner's own listing row goes too: the drain drops every row of a deleted room.
    let owner = rows(
        sql,
        "SELECT owner_person_id, owner_org_id FROM workspace",
        vec![],
    )?;
    if let Some(owner) = owner.first() {
        queue_index(
            sql,
            owner["owner_person_id"].as_str().unwrap_or_default(),
            owner["owner_org_id"].as_str().unwrap_or_default(),
            None,
            now,
        )?;
    }
    Ok(())
}

/// What a deleted room's alarm owes, if anything: its slot given back, at once, or its erasure, when it's due.
pub(super) fn next_due(sql: &SqlStorage, now: i64) -> R<Option<i64>> {
    if store::needs_migration(sql)? {
        return Ok(None);
    }
    let Some(row) = rows(
        sql,
        "SELECT deleted_at, slot_released_at, erased_at FROM room_deletion",
        vec![],
    )?
    .into_iter()
    .next() else {
        return Ok(None);
    };
    if row["slot_released_at"].is_null() {
        return Ok(Some(now + 10));
    }
    if row["erased_at"].is_null() {
        return Ok(Some(podster_core::room_delete::erase_at(int(
            &row["deleted_at"]
        ))));
    }
    Ok(None)
}

/// Erases a deleted room's content once it's due, in one transaction: the tables in [`ERASED`] are emptied, every file is
/// removed so the sweep purges its bytes, and the room's own text is cleared. Answers whether it erased.
pub(super) fn erase_if_due(sql: &SqlStorage, now: i64) -> R<bool> {
    let Some(row) = rows(
        sql,
        "SELECT deleted_at FROM room_deletion WHERE erased_at IS NULL",
        vec![],
    )?
    .into_iter()
    .next() else {
        return Ok(false);
    };
    if !erase_due(int(&row["deleted_at"]), now) {
        return Ok(false);
    }
    for id in rows(
        sql,
        "SELECT id FROM stored_object WHERE state != 'removed'",
        vec![],
    )?
    .iter()
    .filter_map(|row| text(&row["id"]))
    {
        removal::remove(sql, &removal::SYSTEM, &id, now)?;
    }
    exec(sql, "UPDATE stored_object SET name = ''", vec![])?;
    // The storage sweep is the backstop for any bytes nothing refers to now.
    removal::sweep_after(sql, now)?;
    for table in ERASED {
        exec(sql, &format!("DELETE FROM {table}"), vec![])?;
    }
    provenance::erase_all(sql)?;
    // Events are IDs only, and stay as the room's record. What the audit kept beside an entry can hold the room's own text,
    // a name before a rename for one, so it goes, but for the handle a public room was published under, which the discovery
    // index's tombstone is checked against.
    exec(
        sql,
        "UPDATE audit_event SET prior_json = NULL, new_json = NULL WHERE action != 'visibility.published'",
        vec![],
    )?;
    exec(
        sql,
        "UPDATE workspace SET name = '', goal = NULL, context = NULL",
        vec![],
    )?;
    exec(
        sql,
        "UPDATE room_deletion SET erased_at = ?",
        vec![now.into()],
    )?;
    Ok(true)
}

/// The room's owner organization and ID, for the slot, while it's still owed.
fn slot_owed(sql: &SqlStorage) -> R<Option<(String, String)>> {
    let owed = !rows(
        sql,
        "SELECT id FROM room_deletion WHERE slot_released_at IS NULL",
        vec![],
    )?
    .is_empty();
    if !owed {
        return Ok(None);
    }
    let room = rows(sql, "SELECT id, owner_org_id FROM workspace", vec![])?;
    Ok(room.first().map(|room| {
        (
            text(&room["owner_org_id"]).unwrap_or_default(),
            text(&room["id"]).unwrap_or_default(),
        )
    }))
}

impl Workspace {
    /// A deleted room's upkeep, from its alarm: the organization's slot given back, then the erasure once it's due. Each
    /// failure is logged by code and tried on the next alarm.
    pub(super) async fn room_delete_upkeep(&self) -> R<()> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? || store::needs_migration(&sql)? || !is_deleted(&sql)? {
            return Ok(());
        }
        if let Some((org, room)) = slot_owed(&sql)? {
            principal::release_org_room(&self.env, &org, &room).await?;
            let at = now_ms();
            exec(
                &sql,
                "UPDATE room_deletion SET slot_released_at = ? WHERE slot_released_at IS NULL",
                vec![at.into()],
            )?;
            console_log!(
                "{}",
                json!({ "at": "workspace.slot_released", "ws": room, "org": org })
            );
        }
        let erasing = sql.clone();
        let erased = Rc::new(RefCell::new(false));
        let slot = erased.clone();
        transaction_sync(&self.state, move || {
            *slot.borrow_mut() = erase_if_due(&erasing, deletion_now(&erasing))?;
            Ok(())
        })?;
        if *erased.borrow() {
            let room = objects::room_id(&sql).unwrap_or_default();
            console_log!("{}", json!({ "at": "workspace.erased", "ws": room }));
        }
        Ok(())
    }
}

/// The clock the erasure reads: now, or in test builds a room's `test_deletion_now (at)`, so a test can stand 7 days on.
fn deletion_now(sql: &SqlStorage) -> i64 {
    #[cfg(feature = "failpoints")]
    if let Some(at) = rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_deletion_now'",
        vec![],
    )
    .ok()
    .filter(|found| !found.is_empty())
    .and_then(|_| rows(sql, "SELECT at FROM test_deletion_now", vec![]).ok())
    .and_then(|found| found.first().and_then(|row| row["at"].as_i64()))
    {
        return at;
    }
    let _ = sql;
    now_ms()
}
