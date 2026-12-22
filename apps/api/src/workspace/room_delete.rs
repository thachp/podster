//! Deleting a workroom (decision 276, the owner's ruling of 2026-11-29): `POST /v1/workspaces/{ws}/delete`, the room's
//! owner's alone, as a person. Who may is `podster_policy` (`WorkroomAction::DeleteRoom`); whether it may go ahead now is
//! `podster_core::room_delete`; here is what the room commits, in the command's one transaction, and what its alarm does
//! after.
//!
//! **In the command's transaction,** reusing each path that already takes those things down:
//! - `workspace.deleted`, IDs only, to everyone who was in the room, recorded last so it's the removal notice each inbox
//!   keeps and nothing lands after it (`principal::deliver` clears the room's earlier events from an inbox for it, as for
//!   `member.revoked`);
//! - the room's app unpublished, `UnpublishTrigger::RoomDeleted` through `takedown::unpublish_for`, which raises the
//!   release epoch, deletes the preview (M8 step 6) and retires the label, so its store is owed its deletion as
//!   `deleteAppData`'s job does it; the releases that hadn't gone live end in the bookkeeping that follows the commit;
//! - both custom hostnames removed, as `removeAppHostname` and `removePreviewHostname` remove them;
//! - every member's place ended: claims end, invites and invitations go, uploads still arriving are dropped, repository
//!   grants they held or gave end and their tokens are marked for revoking; every opening is closed and every pending
//!   invitation withdrawn;
//! - one ID-only line for each approved task (`room_track_record`), so approved work outlives the erasure;
//! - a working copy of a person's own repository suspended `room_deleted` and owed its archive, then deleted once the
//!   erasure has run (issue 741, slice E8, `upstream_lifecycle`); the person's repository and pull requests are untouched;
//! - the status `deleted`, and `room_deletion`'s row. From then every request answers 404 `workspace_not_found`, its public
//!   page and Explore entry too, and the listing drops the room's rows.
//!
//! **After it, from the alarm** ([`Workspace::room_delete_upkeep`]): the organization's room slot is given back, and 7 days on the room's tasks,
//! messages, plans, files and the rest of its content are erased. Just before the erasure its rows in D1's
//! `stripe_object_index` are deleted, and the erasure waits until they are; until then a restore still finds its payment
//! records' and idea rewards' objects routed to it.
//!
//! **Until then a Podster operator may restore it** ([`restore`], `restoreWorkspace`): archived and private, with its
//! content and its owner's place, and nothing the delete ended outside its own rows (`docs/runbooks/workroom-delete.md`).
//! **Past the erasure, while its app's deletions are still owed** (issue 892, the architect's ruling of 2026-12-12): the
//! erasure keeps the store and database records the deletion jobs need, and before it the room records itself as owing
//! in the deleted-rooms index (`principal::deleted_rooms::OWING`), waiting for that note; each later alarm that changes
//! what it owes notes it again, and the last confirmed delete removes it. The index's hourly wake asks such a room what
//! it owes ([`INTERNAL_ROOM_DELETION_OWING`]) only while `APP_SERVICES` is on, which arms its alarm.
//!
//! Logs carry the room's and the operator's IDs and codes only.
use super::*;
use podster_core::room_delete::{
    decide_room_delete, decide_room_restore, erase_due, RoomDeleteFacts, RoomRestoreFacts,
};

/// The Worker's question for an operator's restore: whether this room may be restored, and which organization holds it.
pub(crate) const INTERNAL_ROOM_RESTORE_CHECK: &str = "/internal/operator-room-restore-check";
/// The Worker's call for an operator's restore, once the organization's slot is held again.
pub(crate) const INTERNAL_ROOM_RESTORE: &str = "/internal/operator-room-restore";
/// The deleted-rooms index's wake (ruling of 2026-12-12): what the room still owes, `{ owed, oldest_owed_at }`. A POST,
/// so the room arms its alarm after it, and the deletion jobs run when they can.
pub(crate) const INTERNAL_ROOM_DELETION_OWING: &str = "/internal/room-deletion-owing";
/// What an operator's restore is kept under, beside the operator's key.
const RESTORE_HASH: &[u8] = b"POST workspace restore";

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

/// Whether the room was deleted and its content not yet erased, read so it holds at any schema a deleted room can be at:
/// one from before deletion existed has no `room_deletion` table, and isn't.
fn awaiting_erasure(sql: &SqlStorage) -> R<bool> {
    if rows(
        sql,
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'room_deletion'",
        vec![],
    )?
    .is_empty()
    {
        return Ok(false);
    }
    Ok(!rows(
        sql,
        "SELECT 1 FROM room_deletion WHERE erased_at IS NULL",
        vec![],
    )?
    .is_empty())
}

/// Whether a deleted room still owes its organization's room slot back, read so it holds at any schema a deleted room can
/// be at. The owed slot is the deletion's own row, which the erasure keeps, so it outlives the room's content: a room
/// erased while the release kept failing is still owed it, and its alarm keeps trying.
fn slot_release_owed(sql: &SqlStorage) -> R<bool> {
    if rows(
        sql,
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'room_deletion'",
        vec![],
    )?
    .is_empty()
    {
        return Ok(false);
    }
    Ok(!rows(
        sql,
        "SELECT 1 FROM room_deletion WHERE slot_released_at IS NULL",
        vec![],
    )?
    .is_empty())
}

/// Whether an erased room still owes its app's deletions, read so it holds at any schema a deleted room can be at (the
/// 2026-12-12 ruling; PR 1154's review): its store and database records outlive the erasure, and the deletion jobs skip an
/// unmigrated room, so its alarm must migrate it or a store's deletion, which needs no `APP_SERVICES`, stalls after a deploy.
fn erased_owing(sql: &SqlStorage) -> R<bool> {
    if rows(
        sql,
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'room_deletion'",
        vec![],
    )?
    .is_empty()
    {
        return Ok(false);
    }
    Ok(is_erased(sql)? && owed_deletions(sql)?.0 > 0)
}

/// Whether a restored room is still owed its organization's room slot back (`room_slot_owed`), read so it holds at any
/// schema: its alarm takes the slot again ([`Workspace::owed_slot_upkeep`]), so it must migrate the room as well, or a
/// deploy between the restore and the retake would leave the slot unretaken until the room's next request.
fn slot_retake_owed(sql: &SqlStorage) -> R<bool> {
    if rows(
        sql,
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'room_slot_owed'",
        vec![],
    )?
    .is_empty()
    {
        return Ok(false);
    }
    Ok(!rows(sql, "SELECT 1 FROM room_slot_owed", vec![])?.is_empty())
}

/// Whether a deleted room's content was erased, 7 days on, so it can no longer be restored.
pub(super) fn is_erased(sql: &SqlStorage) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT 1 FROM room_deletion WHERE erased_at IS NOT NULL",
        vec![],
    )?
    .is_empty())
}

/// Each feature's tables of the room's content, emptied by the erasure in this order, before [`ERASED`]. One line per
/// feature, sorted; a feature's own list is beside its code, where a migration that adds a table to it is made. Each
/// table goes before any table it names: a feature's tables name its own and the core tables, which go last. What the
/// room's alarm still needs to finish taking things down — the release, serve, script, hostname, store and preview
/// records, and the outboxes — is kept, as is `room_track_record`. apps/api/test/room-erase.spec.ts holds every table of
/// a fully migrated room to being erased or kept with a reason, and the order to the room's own references.
const FEATURE_ERASED: &[&[&str]] = &[
    super::branch_rules::ERASED,
    super::cycles::ERASED,
    super::decisions::ERASED,
    super::deliverables::ERASED,
    super::design::ERASED,
    super::idea_rewards::ERASED,
    super::ideas::ERASED,
    super::merge_when_approved::ERASED,
    super::no_code_switch::ERASED,
    super::payments::ERASED,
    super::preview_access::ERASED,
    super::public_applications::ERASED,
    super::release_branch_setup::ERASED,
    super::repo_tokens::ERASED,
    super::room_tags::ERASED,
    super::runner_rules::ERASED,
    super::service_size::ERASED,
    super::ship::ERASED,
    super::site_requests::ERASED,
    super::specialists::ERASED,
    super::task_archive::ERASED,
    crate::task_keys::ERASED,
    super::testing::ERASED,
    super::upstream_link::ERASED,
    super::work_log::ERASED,
];

/// The core tables of the room's content, emptied last: each feature's tables name them, so they go after those.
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
    // An opening's catalog ID (issue 749) names the opening, so it goes first.
    "work_role_catalog",
    "work_role",
    "expected_output_version",
    "expected_output",
    "asset_link",
    "invitation_invitee",
    // An invitation bound to one agent (issue 887, step 90): an agent ID, naming the invitation, so it goes first.
    "invitation_agent",
    // Which organization declined an invitation (step 126): names the invitation, so it goes first.
    "invitation_decline",
    "invitation",
    "idempotency",
    "denial",
    "task",
];

/// The feature lists, then the core list: the tables the erasure empties between the app's variables and services and
/// the tasks' provenance.
fn content_tables() -> impl Iterator<Item = &'static str> {
    FEATURE_ERASED
        .iter()
        .flat_map(|tables| tables.iter())
        .chain(ERASED)
        .copied()
}

/// Every table the erasure empties, in the order [`erase_if_due`] empties them, for apps/api/test/room-erase.spec.ts: its
/// completeness test (every table is erased or kept with a reason) and its order test (each table goes before the tables
/// it names). Test builds only.
#[cfg(feature = "failpoints")]
pub(crate) fn erased_tables() -> Vec<&'static str> {
    super::app_env::ERASED
        .iter()
        .chain(super::app_services::ERASED)
        .copied()
        .chain(content_tables())
        .chain(provenance::ERASED.iter().copied())
        .collect()
}

/// `POST delete`, in the room's transaction, for the caller as `resolve_caller` found them. Policy, then the form's version,
/// then core, then the effects. Answers `{ status: "deleted" }`.
pub(super) fn handle(sql: &SqlStorage, who: &Participant, body: &Value, now: i64) -> R<Value> {
    let caller = &who.caller;
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::DeleteRoom))?;
    only_keys(body, crate::closed_bodies::DELETE_WORKSPACE)?;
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
    // A room with a payment record that isn't final isn't deleted (issue 846, the architect's ruling of 2026-12-03; slice
    // P5): an unfunded budget is removed first, and a funded one ends in a payout or a refund.
    super::payments::require_none_open(sql)?;
    // Nor one whose payment has a dispute open, whatever its status (`paid_out` or `refunded` included): a later dispute
    // event must still find its record (the architect's ruling of 2026-12-13). Idea rewards already hold the room for a
    // round's disputed charge (`idea_round_hold`, in `require_none_open`).
    super::payments::require_no_open_dispute(sql)?;

    // Everyone in the room now, before any place ends. The owner hears it too: it ends their place as well.
    let everyone = room_people(sql)?;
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
    // Every managed service gone and its databases owed at once (issue 892, slice 3), before the label retires, so the
    // cause is the room's and an operator's restore brings the room back with none.
    super::service_delete::on_room_deleted(sql, now)?;
    // The room's Demo (issue 979): nothing left to upload or switch, and every live revision owed its takedown.
    super::design::on_room_deleted(sql, caller.id.as_str(), now)?;
    // The app, its preview and its label, in this transaction (ADR 0010; decision 204). A room with no release configuration
    // has nothing to unpublish there, and still has any current label retired, so a store is never left behind.
    takedown::unpublish_for(
        sql,
        podster_core::release::UnpublishTrigger::RoomDeleted,
        json!({}),
        now,
    )?;
    takedown::retire_current_label(sql, now)?;
    // A working copy of the person's own repository (issue 741, slice E8): the link suspended `room_deleted` and the copy
    // owed its archive, deleted once the room's 7 days end. The person's repository and their pull requests are theirs.
    upstream_lifecycle::on_room_deleted(sql, now)?;
    for role in [HostnameRole::Production, HostnameRole::Preview] {
        hostname::handle_remove(sql, who, None, role, None, now)?;
    }
    end_places(sql, caller, now)?;
    // Last, so it's the room's newest event: each inbox keeps it as its removal notice from the room, and nothing recorded
    // in this transaction lands after it (`principal::deliver` clears what came before).
    record_event(
        sql,
        "workspace.deleted",
        &caller.id,
        None,
        &Transition::NONE,
        everyone,
        now,
    )?;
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
        specialists::end_for(sql, &principal)?;
        // An agent's Runner rules status ends with its place, as a removal's does (issue 1046, gate (4)).
        super::runner_rules::on_departure(sql, &principal)?;
        // And its site requests (RUNNER-POLICY.md 12.7).
        super::site_requests::on_departure(sql, &principal)?;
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
    // A grant the owner holds ends too, since a person may hold one; then those given by anyone no longer here.
    if let Some(owner) = rows(sql, "SELECT owner_person_id FROM workspace", vec![])?
        .first()
        .and_then(|room| text(&room["owner_person_id"]))
    {
        repositories::end_grants_of_removed(sql, &caller.id, actor_kind, &owner, now)?;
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
pub(super) fn next_due(sql: &SqlStorage, now: i64, failures: u32) -> R<Option<i64>> {
    if store::needs_migration(sql)? {
        return Ok(None);
    }
    // After an upkeep that failed, nothing is due sooner than its backoff: a second, doubled for each failure in a row, up
    // to five minutes, so a slot release or an erasure that keeps failing can't spin the alarm.
    let not_before = if failures == 0 {
        now
    } else {
        now.saturating_add((1000_i64 << failures.min(9)).min(5 * 60 * 1000))
    };
    if !rows(sql, "SELECT id FROM room_slot_owed", vec![])?.is_empty() {
        return Ok(Some((now + 10).max(not_before)));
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
        return Ok(Some((now + 10).max(not_before)));
    }
    if row["erased_at"].is_null() {
        return Ok(Some(
            podster_core::room_delete::erase_at(int(&row["deleted_at"])).max(not_before),
        ));
    }
    Ok(None)
}

/// Erases a deleted room's content once it's due, in one transaction: the tables in [`FEATURE_ERASED`] and [`ERASED`] are
/// emptied, every file is removed so the sweep purges its bytes, and the room's own text is cleared. Answers whether it
/// erased.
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
    // The app's variables and every release's record of them (decision 277; APP-ENV.md, section 9): kept through the 7
    // days a restore may bring the room back, and gone with the rest of its content here, before
    // anything they refer to.
    super::app_env::forget(sql)?;
    // The room's managed services (issue 892); each database's record is kept, IDs only, for its deletion.
    super::app_services::forget(sql)?;
    for table in content_tables() {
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

/// Test builds only: whether a test made the deleted-rooms index unreachable for this room, by its
/// `test_deleted_rooms_down` table. Always false in a deployed build.
fn deleted_rooms_down(sql: &SqlStorage) -> bool {
    #[cfg(feature = "failpoints")]
    if rows(
        sql,
        "SELECT 1 AS t FROM sqlite_master WHERE type = 'table' AND name = 'test_deleted_rooms_down'",
        vec![],
    )
    .is_ok_and(|found| !found.is_empty())
    {
        return true;
    }
    let _ = sql;
    false
}

/// Test builds only: whether a test made D1's `stripe_object_index` unreachable for this room, by its
/// `test_stripe_index_down` table. Always false in a deployed build.
fn stripe_index_down(sql: &SqlStorage) -> bool {
    #[cfg(feature = "failpoints")]
    if rows(
        sql,
        "SELECT 1 AS t FROM sqlite_master WHERE type = 'table' AND name = 'test_stripe_index_down'",
        vec![],
    )
    .is_ok_and(|found| !found.is_empty())
    {
        return true;
    }
    let _ = sql;
    false
}

/// Rows of D1's `stripe_object_index` one statement of the erasure deletes, and the statements one pass sends: a pilot room
/// holds far fewer, and a room holding more finishes on later passes.
const STRIPE_INDEX_BATCH: usize = 200;
const STRIPE_INDEX_BATCHES: usize = 10;

/// Test builds only: whether a test made the organization's object refuse this room's slot release, by its
/// `test_slot_release_down` table. Always false in a deployed build.
fn slot_release_down(sql: &SqlStorage) -> bool {
    #[cfg(feature = "failpoints")]
    if rows(
        sql,
        "SELECT 1 AS t FROM sqlite_master WHERE type = 'table' AND name = 'test_slot_release_down'",
        vec![],
    )
    .is_ok_and(|found| !found.is_empty())
    {
        return true;
    }
    let _ = sql;
    false
}

/// Whether the room's erasure is due now: deleted, not yet erased, and its 7 days passed on the erasure's own clock.
fn erasure_due(sql: &SqlStorage) -> R<bool> {
    Ok(rows(
        sql,
        "SELECT deleted_at FROM room_deletion WHERE erased_at IS NULL",
        vec![],
    )?
    .first()
    .is_some_and(|row| erase_due(int(&row["deleted_at"]), deletion_now(sql))))
}

/// What the room still owes its app's deletion jobs: how many records, and the oldest owed time. A managed database's
/// record counts until the deployment's ledger has its place back (the job's last step), a store's until it is gone.
/// A room at a schema from before either table counts none of it.
pub(super) fn owed_deletions(sql: &SqlStorage) -> R<(i64, Option<i64>)> {
    let mut owed = 0;
    let mut oldest: Option<i64> = None;
    for (table, query) in [
        (
            "app_service_deletion",
            "SELECT count(*) AS n, min(owed_at) AS at FROM app_service_deletion WHERE place_released_at IS NULL",
        ),
        (
            "app_store",
            "SELECT count(*) AS n, min(delete_owed_at) AS at FROM app_store WHERE delete_owed_at IS NOT NULL AND gone_at IS NULL",
        ),
    ] {
        if rows(
            sql,
            "SELECT 1 AS t FROM sqlite_master WHERE type = 'table' AND name = ?",
            vec![table.into()],
        )?
        .is_empty()
        {
            continue;
        }
        if let Some(row) = rows(sql, query, vec![])?.first() {
            owed += int(&row["n"]);
            if let Some(at) = row["at"].as_i64() {
                oldest = Some(oldest.map_or(at, |o| o.min(at)));
            }
        }
    }
    Ok((owed, oldest.filter(|_| owed > 0)))
}

/// What an erased room owes, read before its deletion jobs run in an alarm; `None` for any other room, or on a failed read.
pub(super) fn owing_if_erased(sql: &SqlStorage) -> Option<(i64, Option<i64>)> {
    if !store::is_initialized(sql).ok()? || store::needs_migration(sql).ok()? {
        return None;
    }
    if !is_deleted(sql).ok()? || !is_erased(sql).ok()? {
        return None;
    }
    owed_deletions(sql).ok()
}

/// The room's ID and when it was deleted, for the index.
fn deletion_ids(sql: &SqlStorage) -> R<(String, i64)> {
    let deleted_at = rows(sql, "SELECT deleted_at FROM room_deletion", vec![])?
        .first()
        .map(|row| int(&row["deleted_at"]))
        .unwrap_or_default();
    Ok((objects::room_id(sql).unwrap_or_default(), deleted_at))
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

/// Records that the restored room is owed its organization's room slot, for the alarm to take again.
fn owe_slot(sql: &SqlStorage, now: i64) -> R<()> {
    exec(
        sql,
        "INSERT OR IGNORE INTO room_slot_owed (id, since) VALUES (1, ?)",
        vec![now.into()],
    )
}

/// Whether the room may be restored now, read from its rows: core's rule, on the erasure's own clock.
fn restorable(sql: &SqlStorage, now: i64) -> R<()> {
    let deletion = rows(
        sql,
        "SELECT deleted_at, erased_at FROM room_deletion",
        vec![],
    )?;
    let deletion = deletion.first();
    decide_room_restore(
        &RoomRestoreFacts {
            deleted: is_deleted(sql)?,
            deleted_at: deletion.map(|row| int(&row["deleted_at"])),
            erased: deletion.is_some_and(|row| !row["erased_at"].is_null()),
        },
        now,
    )
    .map_err(|refusal| ApiError::api(refusal.status(), refusal.code()))
}

/// Restores a deleted room, in the caller's transaction, for a Podster operator the Worker verified (decision 276). It
/// comes back **archived and private**, so nothing runs and nothing is public until its owner acts. What was kept comes
/// back as it was: its name, goal, context, tasks, messages, plans and files. Its owner's place comes back with it, since
/// the owner is the room's own row. Nothing the delete ended outside those rows comes back: members and agents, their
/// claims, grants and tokens, invitations, custom hostnames, the app, its label and store are the owner's to redo. The
/// listing gets the owner's row again; the Worker took the organization's slot back first. `workspace.restored`, IDs only,
/// goes to the owner. The room records the act as Podster's (decision 158); the operator is named only in the operators'
/// own record, which the Worker writes.
fn restore(sql: &SqlStorage, now: i64) -> R<Value> {
    restorable(sql, now)?;
    // A slot the alarm already gave back, or is giving back as this runs, is owed again: the Worker's reserve may have found
    // the room still holding the slot it was about to give up. The alarm takes it again (`owed_slot_upkeep`).
    let released = !rows(
        sql,
        "SELECT id FROM room_deletion WHERE slot_released_at IS NOT NULL",
        vec![],
    )?
    .is_empty();
    exec(
        sql,
        "UPDATE workspace SET status = ?, visibility = 'private'",
        vec![ARCHIVED.into()],
    )?;
    exec(sql, "DELETE FROM room_deletion", vec![])?;
    // A working copy archived for the deletion comes back with the room: unarchived, read back and ready again.
    upstream_lifecycle::on_room_restored(sql)?;
    if released {
        owe_slot(sql, now)?;
    }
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
            Some("owner"),
            now,
        )?;
    }
    audit_as(
        sql,
        moderation::PODSTER,
        moderation::PODSTER_KIND,
        "workspace.restored",
        "workspace",
        None,
        None,
        now,
    )?;
    record_event(
        sql,
        "workspace.restored",
        moderation::PODSTER,
        None,
        &Transition::NONE,
        room_people(sql)?,
        now,
    )?;
    // The room's app, if it ever had one, comes back without its data (the design's section 8, decision 279, question 5):
    // the delete retired its label, so its store and its managed databases were owed their deletion at once. The answer
    // says so whenever the room ever had an app's label.
    let had_app = !rows(sql, "SELECT 1 AS a FROM app_label LIMIT 1", vec![])?.is_empty();
    Ok(json!({
        "status": ARCHIVED,
        "visibility": "private",
        "notice": had_app.then_some(podster_core::room_delete::ROOM_RESTORED_WITHOUT_APP_DATA),
    }))
}

impl Workspace {
    /// The Worker's two calls for an operator's restore. The first only reads: a stored answer for the operator's key, or the
    /// room's organization once the room may be restored. The second restores, deciding again in its own transaction.
    pub(super) async fn operator_restore(&self, mut req: Request) -> R<Value> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? {
            return Err(ApiError::workspace_not_found());
        }
        self.migrate_if_needed()?;
        let body: Value =
            serde_json::from_str(&req.text().await?).map_err(|_| ApiError::invalid_argument())?;
        // The Worker's question, after a restore that didn't succeed, of whether the room is still deleted.
        if req.path() == INTERNAL_ROOM_RESTORE_CHECK && body["probe"] == Value::Bool(true) {
            return Ok(json!({ "deleted": is_deleted(&sql)? }));
        }
        let (Some(operator), Some(key)) = (text(&body["operator"]), text(&body["key"])) else {
            return Err(ApiError::invalid_argument());
        };
        let hash = format!("{:x}", Sha256::digest(RESTORE_HASH));
        if req.path() == INTERNAL_ROOM_RESTORE_CHECK {
            if let Some(answer) = stored_answer(&sql, &operator, &key, &hash, now_ms())? {
                return Ok(json!({ "replay": answer }));
            }
            restorable(&sql, deletion_now(&sql))?;
            return Ok(json!({ "org": room_owner_org(&sql)? }));
        }
        let out: Rc<RefCell<Option<Value>>> = Rc::new(RefCell::new(None));
        let slot = out.clone();
        let store = sql.clone();
        transaction_sync(&self.state, move || {
            let now = deletion_now(&store);
            let value = match stored_answer(&store, &operator, &key, &hash, now_ms())? {
                Some(answer) => answer,
                None => {
                    let value = restore(&store, now)?;
                    store_answer(&store, &operator, &key, &hash, &value, now_ms())?;
                    value
                }
            };
            *slot.borrow_mut() = Some(value);
            Ok(())
        })?;
        let value = out.borrow_mut().take();
        if let Some(room) = rows(&sql, "SELECT id FROM workspace", vec![])?
            .first()
            .and_then(|row| text(&row["id"]))
        {
            console_log!("{}", json!({ "at": "workspace.restored", "ws": room }));
        }
        value.ok_or_else(|| ApiError::internal("restore produced no result"))
    }

    /// A deleted room's upkeep, from its alarm: the organization's slot given back, then the erasure once it's due. Each
    /// failure is logged by code and tried on the next alarm.
    pub(super) async fn room_delete_upkeep(&self) -> R<()> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? {
            return Ok(());
        }
        // A deleted room awaiting its erasure gets no request, every one answering 404, so nothing else would ever migrate
        // it: its alarm does, as a request would, and then erases. A room whose erasure aborted under step 54's trigger
        // (fixed by step 111) is one. So is an erased room still owed its slot back: left unmigrated after a deploy, its
        // upkeep would stop and `next_due` would never wake it again, and its organization would count the slot forever.
        // So is an erased room still owing its app's deletions ([`erased_owing`]): its next alarm then arms the deletion
        // jobs. So is a restored room still owed its slot again ([`slot_retake_owed`]). Any other room keeps the rule that
        // scheduling doesn't migrate.
        if store::needs_migration(&sql)? {
            if !awaiting_erasure(&sql)?
                && !slot_release_owed(&sql)?
                && !erased_owing(&sql)?
                && !slot_retake_owed(&sql)?
            {
                return Ok(());
            }
            self.migrate_and_replay()?;
        }
        if !is_deleted(&sql)? {
            return self.owed_slot_upkeep(&sql).await;
        }
        // A slot that won't give back doesn't hold up the erasure, which keeps its 7 days; its failure is answered after,
        // and the deletion's row, which the erasure keeps, goes on owing the slot, so the alarm keeps trying with its
        // backoff after the erasure until the organization's object confirms it.
        let released = self.give_slot_back(&sql).await;
        // Off the operators' list before the erasure (issue 892, ruling 93; PR 1093's reviews), best effort: the erasure
        // never waits on the index. A removal that fails is logged by the room's ID and a code, and the index's own 7-day
        // pruning, which runs before every list, drops the row, so an operator never sees it.
        if erasure_due(&sql)? {
            let room = objects::room_id(&sql).unwrap_or_default();
            // Still owing its app's deletions (ruling of 2026-12-12): listed as owing, past its 7 days, and the erasure
            // waits for that note, retried with the upkeep's backoff, so what is owed is never only a log line.
            let (owed, oldest) = owed_deletions(&sql)?;
            if owed > 0 {
                let (_, deleted_at) = deletion_ids(&sql)?;
                let noted = if deleted_rooms_down(&sql) {
                    Err(ApiError::internal("deleted rooms index down (test)"))
                } else {
                    principal::deleted_rooms::call(
                        &self.env,
                        principal::deleted_rooms::OWING,
                        &json!({ "workspace_id": room, "deleted_at": deleted_at, "owed": owed, "oldest_owed_at": oldest }),
                    )
                    .await
                    .map(|_| ())
                };
                if let Err(error) = noted {
                    console_error!(
                        "{}",
                        json!({ "at": "workspace.erase", "ws": room, "code": "deleted_rooms_owing_failed" })
                    );
                    return Err(error);
                }
            }
        }
        // Owing nothing: the forget also clears an owing row an earlier pass noted before an erasure that didn't commit.
        if erasure_due(&sql)? && owed_deletions(&sql)?.0 == 0 {
            let room = objects::room_id(&sql).unwrap_or_default();
            let forgotten = if deleted_rooms_down(&sql) {
                Err(ApiError::internal("deleted rooms index down (test)"))
            } else {
                principal::deleted_rooms::call(
                    &self.env,
                    principal::deleted_rooms::FORGET,
                    &json!({ "workspace_id": room }),
                )
                .await
                .map(|_| ())
            };
            if forgotten.is_err() {
                console_error!(
                    "{}",
                    json!({ "at": "workspace.erase", "ws": room, "code": "deleted_rooms_forget_failed" })
                );
            }
        }
        // The room's rows in D1's `stripe_object_index` go before its erasure, which waits for them, as it waits for the
        // owing note: once the 7 days are up no restore can bring the room back, and a room with any payment record or idea
        // reward not final was never deleted (`payments_open`), so no money still moving needs them.
        if erasure_due(&sql)? {
            self.forget_stripe_objects(&sql).await?;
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
        released
    }

    /// Deletes the room's rows from D1's `stripe_object_index`, the read model that routes a Stripe nudge or an operator's
    /// payment command to a room (PAID-TASKS.md section 4.3; IDEAS.md), in bounded batches, before the room's erasure. A
    /// person's own rows (their connected account, kind `account`) name no room and stay. Anything left after the pass, or
    /// a D1 that doesn't answer, fails the pass, logged by the room's ID and a code, and the erasure waits for the next
    /// one with the upkeep's backoff, so the room is never marked erased with its rows still routed to it. Deleting again
    /// changes nothing.
    async fn forget_stripe_objects(&self, sql: &SqlStorage) -> R<()> {
        let room = objects::room_id(sql)?;
        let forgotten = async {
            if stripe_index_down(sql) {
                return Err(ApiError::internal("stripe object index down (test)"));
            }
            let db = self.env.d1("DB")?;
            for _ in 0..STRIPE_INDEX_BATCHES {
                let done = db
                    .prepare("DELETE FROM stripe_object_index WHERE object_id IN (SELECT object_id FROM stripe_object_index WHERE workspace_id = ? LIMIT ?)")
                    .bind(&[room.as_str().into(), JsValue::from_f64(STRIPE_INDEX_BATCH as f64)])?
                    .run()
                    .await?;
                if done
                    .meta()?
                    .and_then(|meta| meta.changes)
                    .is_some_and(|changes| changes < STRIPE_INDEX_BATCH)
                {
                    break;
                }
            }
            let left = db
                .prepare("SELECT 1 AS n FROM stripe_object_index WHERE workspace_id = ? LIMIT 1")
                .bind(&[room.as_str().into()])?
                .first::<Value>(None)
                .await?;
            match left {
                Some(_) => Err(ApiError::internal("stripe object index rows left")),
                None => Ok(()),
            }
        }
        .await;
        if forgotten.is_err() {
            console_error!(
                "{}",
                json!({ "at": "workspace.erase", "ws": room, "code": "stripe_index_forget_failed" })
            );
        }
        forgotten
    }

    /// The index's wake (ruling of 2026-12-12): what the room still owes. A room never made owes nothing. One at an older
    /// schema is migrated first, as a request would, so its deletion jobs, which skip an unmigrated room, can run; the
    /// room's fetch arms its alarm after this answer.
    pub(super) fn deletion_owing(&self) -> R<Value> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? {
            return Ok(json!({ "owed": 0, "oldest_owed_at": null }));
        }
        self.migrate_if_needed()?;
        let (owed, oldest) = owed_deletions(&sql)?;
        Ok(json!({ "owed": owed, "oldest_owed_at": oldest }))
    }

    /// After an erased room's deletion jobs ran in an alarm: when what it owes changed, the index is told, and the last
    /// confirmed delete tells it nothing is owed, which removes the room. Best effort: a note that fails is logged by the
    /// room's ID and a code, and the hourly wake, which asks the room itself, corrects the row while it can run.
    pub(super) async fn note_owing_change(&self, before: Option<(i64, Option<i64>)>) {
        let Some(before) = before else {
            return;
        };
        let sql = self.state.storage().sql();
        let Ok(after) = owed_deletions(&sql) else {
            return;
        };
        if after == before {
            return;
        }
        let Ok((room, deleted_at)) = deletion_ids(&sql) else {
            return;
        };
        let noted = if deleted_rooms_down(&sql) {
            Err(ApiError::internal("deleted rooms index down (test)"))
        } else {
            principal::deleted_rooms::call(
                &self.env,
                principal::deleted_rooms::OWING,
                &json!({ "workspace_id": room, "deleted_at": deleted_at, "owed": after.0, "oldest_owed_at": after.1 }),
            )
            .await
            .map(|_| ())
        };
        if noted.is_err() {
            console_error!(
                "{}",
                json!({ "at": "workspace.owing", "ws": room, "code": "deleted_rooms_owing_failed" })
            );
        }
    }

    /// Lists the deleted room for the operators (issue 892, ruling 93), then gives the organization's room slot back, once. The call to the organization's object is awaited,
    /// so an operator's restore can commit meanwhile: then the room is no longer deleted, and the slot its restore took is
    /// taken again here, since the release just gave it up.
    async fn give_slot_back(&self, sql: &SqlStorage) -> R<()> {
        let Some((org, room)) = slot_owed(sql)? else {
            return Ok(());
        };
        let failed = |error: ApiError| {
            console_error!(
                "{}",
                json!({ "at": "workspace.slot_release_failed", "ws": room, "org": org, "code": error.code().unwrap_or("internal_error") })
            );
            error
        };
        // Listed for the operators first (issue 892, ruling 93), so a room is never marked given back unlisted: an index
        // that doesn't answer fails the pass, which the upkeep's backoff tries again. IDs and the time only. Once the
        // room is erased it is never listed again: no restore could succeed, its erasure took it off, and an index that
        // doesn't answer then mustn't hold the slot up.
        if !is_erased(sql)? {
            let deleted_at = rows(sql, "SELECT deleted_at FROM room_deletion", vec![])?
                .first()
                .map(|row| int(&row["deleted_at"]))
                .unwrap_or_default();
            principal::deleted_rooms::call(
                &self.env,
                principal::deleted_rooms::NOTE,
                &json!({ "workspace_id": room, "deleted_at": deleted_at }),
            )
            .await
            .map_err(failed)?;
        }
        // Giving back twice can't free a second slot: the organization's object holds its rooms by ID, and a release
        // deletes this room's row only. This room asks again only until it records the release below.
        let released = if slot_release_down(sql) {
            Err(ApiError::internal("room slot release down (test)"))
        } else {
            principal::release_org_room(&self.env, &org, &room).await
        }
        .map_err(failed)?;
        // The organization's object keeps the slot of a room it can't see is deleted (issue 972). Still deleted, that's a
        // failed pass, retried with the upkeep's backoff, so the slot is never marked given back while it's held.
        if !released && is_deleted(sql)? {
            return Err(failed(ApiError::internal("room slot not given back")));
        }
        if !is_deleted(sql)? {
            // Restored while the release was on its way: the slot is owed again, taken by the same retrying upkeep.
            owe_slot(sql, now_ms())?;
            return self.owed_slot_upkeep(sql).await;
        }
        exec(
            sql,
            "UPDATE room_deletion SET slot_released_at = ? WHERE slot_released_at IS NULL",
            vec![now_ms().into()],
        )?;
        console_log!(
            "{}",
            json!({ "at": "workspace.slot_released", "ws": room, "org": org })
        );
        Ok(())
    }
}

impl Workspace {
    /// Takes the organization's room slot again for a restored room that is owed it. While the organization has none free,
    /// the row stays with its attempts and the refusal's code, and the upkeep fails, so the alarm retries with its backoff
    /// and the room is never silently left without its slot.
    async fn owed_slot_upkeep(&self, sql: &SqlStorage) -> R<()> {
        if rows(sql, "SELECT id FROM room_slot_owed", vec![])?.is_empty() {
            return Ok(());
        }
        let room = rows(sql, "SELECT id, owner_org_id FROM workspace", vec![])?;
        let Some(room) = room.first() else {
            return Ok(());
        };
        let (id, org) = (
            text(&room["id"]).unwrap_or_default(),
            text(&room["owner_org_id"]).unwrap_or_default(),
        );
        let taken = if crate::room_limit_applies(&org) {
            principal::reserve_org_room(&self.env, &org, &id)
                .await
                .map(|_| ())
        } else {
            Ok(())
        };
        match taken {
            Ok(()) => {
                exec(sql, "DELETE FROM room_slot_owed", vec![])?;
                console_log!(
                    "{}",
                    json!({ "at": "workspace.slot_retaken", "ws": id, "org": org })
                );
                Ok(())
            }
            Err(refusal) => {
                let code = refusal.code().unwrap_or("internal_error");
                exec(
                    sql,
                    "UPDATE room_slot_owed SET attempts = attempts + 1, last_code = ?",
                    vec![code.into()],
                )?;
                console_error!(
                    "{}",
                    json!({ "at": "workspace.slot_owed", "ws": id, "org": org, "code": code })
                );
                Err(refusal)
            }
        }
    }
}

/// The clock the erasure and a restore read: now, or in test builds a room's `test_deletion_now (at)`, so a test can stand 7 days on.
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
