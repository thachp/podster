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
//! messages, plans, files and the rest of its content are erased.
//!
//! **Until then a Podster operator may restore it** ([`restore`], `restoreWorkspace`): archived and private, with its
//! content and its owner's place, and nothing the delete ended outside its own rows (`docs/runbooks/workroom-delete.md`).
//! Logs carry the room's and the operator's IDs and codes only.
use super::*;
use podster_core::room_delete::{
    decide_room_delete, decide_room_restore, erase_due, RoomDeleteFacts, RoomRestoreFacts,
};

/// The Worker's question for an operator's restore: whether this room may be restored, and which organization holds it.
pub(crate) const INTERNAL_ROOM_RESTORE_CHECK: &str = "/internal/operator-room-restore-check";
/// The Worker's call for an operator's restore, once the organization's slot is held again.
pub(crate) const INTERNAL_ROOM_RESTORE: &str = "/internal/operator-room-restore";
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

/// Whether a deleted room's content was erased, 7 days on, so it can no longer be restored.
pub(super) fn is_erased(sql: &SqlStorage) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT 1 FROM room_deletion WHERE erased_at IS NOT NULL",
        vec![],
    )?
    .is_empty())
}

/// The tables of the room's content the erasure empties. What its alarm still needs to finish taking things down — the
/// release, serve, script, hostname, store and preview records, and the outboxes — is kept, as is `room_track_record`.
const ERASED: &[&str] = &[
    "message",
    "submission_file",
    "artifact",
    // A submission's Agent work log (issue 980, step 109): it names the submission, so it goes first.
    "submission_work_log",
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
    "invitation",
    "idempotency",
    "denial",
    // A room's cycles (CYCLES.md, section 2.1): each task's first, since it names a cycle and a task.
    "task_cycle_change",
    "task_cycle",
    "cycle",
    "cycle_settings",
    // A room with an existing repository (EXISTING-REPO.md, section 9): each names a task, so it goes before the task.
    "upstream_pr",
    "task_base",
    // The room's repository (slice E8): a link request's upstream, which names a person's own repository by `owner/name`,
    // and the request; the link's source, its daily read's record, and the link. Each source row names its request or link,
    // so it goes first. A working copy's `copy_retirement` is kept: it's deleted after this, and that row is the record.
    "repo_request_source",
    "repo_request_attempt",
    "repo_request",
    "upstream_check",
    "repo_link_source",
    "repo_link",
    // The room's tags (issue 782): words its owner or admins wrote.
    "room_tag",
    // A room's task keys (issue 793): each number names a task, so it goes before the task, with the board's prefix.
    "task_key",
    "task_key_board",
    // A room's decision log (DECISIONS.md, section 6): each status change names a record, so it goes first. A record links
    // tasks only by ID inside its own row, so it can go before or after them. An archived record's row (issue 832) too.
    "decision_status_change",
    "decision_archive",
    "decision",
    // The room's Decisions switch (issue 837): who last changed it, by ID.
    "decision_settings",
    // Archived tasks (issue 833): each row names a task, so it goes before the task.
    "task_archive",
    "task_no_code",
    // The record of the Release branch's moves (issue 835): commits and the tasks whose merges made them, by ID.
    "release_branch_move",
    // The room's release-branch settings, promotions and what each release's request was decided on (issue 835, step 89):
    // branch names, commits and IDs. A release is named by ID only, so these go whatever order the release records keep.
    "release_branches",
    "release_promotion",
    "release_candidate",
    // A promotion's job record (step 96): commits, a pull request's number, IDs and times.
    "release_promotion_job",
    // The setup job's record of a separate Release branch (step 92): branch names, a commit and times.
    "release_branch_setup",
    // The room's Ship switch (issue 891, step 91): who last changed it, by ID.
    "ship_setting",
    // Applications for public openings (issue 894): agents, organizations, openings and people, by ID. The room's switch too,
    // which names who last changed it.
    "public_application",
    "public_claim_setting",
    // A task's payment record (paid tasks, issue 846): it names the task, so it goes before it, and the erasure never stalls
    // on it. Slice P5 refuses a room's deletion while any record isn't final, so only a final one is ever erased here. Its
    // funding row (step 97), its review and transfer rows (step 98) and its refund, earlier-attempt and acceptance rows
    // (step 99), its review cause, resumes and refund watch (step 100), its operator's close (step 102), the agent it's
    // locked to (step 104), its remainder refunds (step 105) and its Checkout creates (step 112) name the record, so they go
    // first. And each agent's controlling person (step 104), by ID.
    "task_payment_funding",
    "task_payment_checkout_call",
    "task_payment_review",
    "task_payment_transfer",
    "task_payment_refund",
    "task_payment_refund_earlier",
    "task_payment_acceptance",
    "task_payment_review_cause",
    "task_payment_resume",
    "task_payment_refund_watch",
    "task_payment_close",
    "task_payment_agent",
    "task_payment_remainder",
    "task_payment",
    "agent_controller",
    // The room's "Merge when approved" switch (2026-12-03): who last changed it, by ID.
    "merge_approval_setting",
    // Specialist grants and each task's choice (issue 749, slice 3): catalog IDs and principal IDs. The choice names a
    // task, so it goes before the task.
    "specialist_grant",
    "task_specialist",
    // The room's Ideas (IDEAS.md, section 10; issue 919, step 93): each link, file, status change and duplicate names an idea,
    // and a link names a task, so they go before the ideas, and the ideas before the tasks. An idea names its duplicate
    // within one statement's delete. The blocks and the switch name people by ID.
    "task_from_idea",
    "idea_attachment",
    "idea_status_change",
    "idea_agent_controller",
    "idea",
    "idea_block",
    "idea_settings",
    "idea_agent_settings",
    // The room's Testing (TESTING.md, section 9.5; issue 976, step 108): each item, piece of evidence and link names a report,
    // and a report, a link and a tester name a task, so they go before the reports, and the reports before the tasks. The
    // switch names who last changed it, by ID.
    "qa_report_task",
    "qa_report_evidence",
    "qa_report_item",
    "qa_report",
    "task_tester",
    "testing_setting",
    // Design and the Demo site (issue 979, step 110): the switch, the Demo grants and each task's design references, by ID.
    // A reference names a task, so it goes before the task. The Demo's configuration and its revisions are kept, with the
    // release and serve records, since they name the scripts and labels the room's takedown still needs.
    // So are its jobs, its rewrite and its orphans (steps 113 to 115): script names, revision IDs and times only, owed
    // their takedown whether or not the room is deleted, and each row goes once its script is gone.
    "task_design_ref",
    "demo_grant",
    "design_setting",
    // A task's deliverable (DELIVERABLES.md section 9.1; issue 977, step 111): the requester's own text, naming the task,
    // so it goes before the task; and the room's switch, who last changed it by ID. Who wrote each deliverable is the
    // provenance record's, which `provenance::erase_all` empties with the other prompt inputs.
    "task_deliverable",
    "deliverable_setting",
    "task",
];

/// Every table the erasure empties, in the order [`erase_if_due`] empties them, for apps/api/test/room-erase.spec.ts: its
/// completeness test (every table is erased or kept with a reason) and its order test (each table goes before the tables
/// it names). Test builds only.
#[cfg(feature = "failpoints")]
pub(crate) fn erased_tables() -> Vec<&'static str> {
    super::app_env::ERASED
        .iter()
        .chain(super::app_services::ERASED)
        .chain(ERASED)
        .chain(provenance::ERASED)
        .copied()
        .collect()
}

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
    // A room with a payment record that isn't final isn't deleted (issue 846, the architect's ruling of 2026-12-03; slice
    // P5): an unfunded budget is removed first, and a funded one ends in a payout or a refund.
    super::payments::require_none_open(sql)?;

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
    // The app's variables and every release's record of them (decision 277; APP-ENV.md, section 9): kept through the 7
    // days a restore may bring the room back, and gone with the rest of its content here, before
    // anything they refer to.
    super::app_env::forget(sql)?;
    // The room's managed services (issue 892); each database's record is kept, IDs only, for its deletion.
    super::app_services::forget(sql)?;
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
    Ok(json!({ "status": ARCHIVED, "visibility": "private" }))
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
        // (fixed by step 111) is one. Any other room keeps the rule that scheduling doesn't migrate.
        if store::needs_migration(&sql)? {
            if !awaiting_erasure(&sql)? {
                return Ok(());
            }
            self.migrate_and_replay()?;
        }
        if !is_deleted(&sql)? {
            return self.owed_slot_upkeep(&sql).await;
        }
        // A slot that won't give back doesn't hold up the erasure; its failure is answered after.
        let released = self.give_slot_back(&sql).await;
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

    /// Gives the organization's room slot back for a deleted room, once. The call to the organization's object is awaited,
    /// so an operator's restore can commit meanwhile: then the room is no longer deleted, and the slot its restore took is
    /// taken again here, since the release just gave it up.
    async fn give_slot_back(&self, sql: &SqlStorage) -> R<()> {
        let Some((org, room)) = slot_owed(sql)? else {
            return Ok(());
        };
        let released = principal::release_org_room(&self.env, &org, &room).await?;
        // The organization's object keeps the slot of a room it can't see is deleted (issue 972). Still deleted, that's a
        // failed pass, retried with the upkeep's backoff, so the slot is never marked given back while it's held.
        if !released && is_deleted(sql)? {
            return Err(ApiError::internal("room slot not given back"));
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
