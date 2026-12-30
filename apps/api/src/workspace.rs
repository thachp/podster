//! The Workspace Durable Object: the single writer and authority for one room.
//! Commands run in one transaction: policy, then core, then state, events, outbox and idempotency. Queries only read.
//! The alarm delivers the outbox to each recipient's Principal.

use crate::error::ApiError;
use crate::principal;
use crate::store::{
    self, exec, flag, int, load_task, opt, participant, record_decision, record_event, rows,
    save_task, text, transaction_sync, Transition,
};
use crate::{
    Caller as Verified, AGENT_ID_PREFIX, CALLER_HEADER, INTERNAL_ACCEPT_PATH,
    INTERNAL_AGENT_INIT_PATH, INTERNAL_DECLINE_PATH, INTERNAL_INIT_PATH, INTERNAL_PREVIEW_PATH,
};
use podster_assertion::TargetMember;
use podster_core::hostnames::HostnameRole;
use podster_core::{
    apply_departure, apply_review_ended, decide, decide_claim, decide_create, validate_brief,
    validate_planned_relationship, validate_role, ClaimOutcome, ClaimRefusal, ClaimState, Command,
    HandoffKind, NewTask, Observed, Task, TaskPatch, TaskStatus, MAX_MESSAGE_BYTES,
};
use podster_policy::{
    authorize_requester_change, authorize_reviewer_change, authorize_task, authorize_workroom,
    can_review, can_see_event, can_see_task, denied_change_name, effective_scopes,
    is_authority_refusal, may_assign_to, may_claim_role, may_decide_review, may_recover_ownership,
    org_departure_ends, owner_authority_holds, reads_every_thread, scopes_after_claim,
    sees_notices_about_itself, sees_planned_relationships, sees_who_planned, sees_whole_plan,
    sees_whole_room, task_view, ArtifactScope, ArtifactView, Caller, ConversationScope, Preset,
    PrincipalKind, ReviewScope, Role, Scopes, TaskAction, TaskScope, Verdict, WorkroomAction,
    EVENTS_FOR_EVERYONE, GRANT_EVENTS,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{cell::RefCell, rc::Rc};
use wasm_bindgen::JsValue;
use worker::{SqlStorageValue as V, *};

type R<T> = std::result::Result<T, ApiError>;

const IDEMPOTENCY_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const PAGE_SIZE: i64 = 50;
const OUTBOX_BATCH: i64 = 50;
const OUTBOX_MAX_BACKOFF_MS: i64 = 5 * 60 * 1000;
const OUTBOX_RETRY_MS: i64 = 5000;
// Long enough for a busy recipient, short enough that a stuck one doesn't hold up the rest of the room.
// Test builds wait as long: a shorter wait there ran out on a busy runner and read as a recipient that didn't answer.
const DELIVERY_TIMEOUT_MS: u64 = 10_000;
const INVITATIONS_LISTED: i64 = 200;
const DENIAL_ROWS: i64 = 5000;
/// Different refusals held in memory before they're written. Past this, a new actor counts as an outsider's refusal, and
/// the outsider's own keys are bounded by the lists of actions and codes, so this stays under about 1,000 keys. Around 21
/// busy actors can fill it and lose attribution until the next flush a few seconds later, which is accepted: counts stay
/// right, and only who is named changes.
const DENIALS_HELD: usize = 512;
const DENIAL_FLUSH_SECS: u64 = 5;
const DENIALS_PAGE: i64 = 100;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;
/// Everyone who isn't and never was in the room shares one row, so new identities can't make new rows.
const OUTSIDER: &str = "outsider";
const REMOVED_LISTED: i64 = 200;
/// The most organization revocations a manager's room read lists, newest first, as `removed` is bounded.
const ORG_REVOCATIONS_LISTED: i64 = 200;
const ARCHIVED: &str = "archived";
const ACTIVE_ROOM: &str = "active";
const MAX_MEMBERS: i64 = 50;
const MAX_OPEN_TASKS: i64 = 1000;
const MAX_NAME_BYTES: usize = 200;
const MAX_KEY_BYTES: usize = 255;
const MAX_ACCEPT_AGENTS: usize = 20;
const ACTIVITY_PAGE: i64 = 50;
const INVITATION_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000;

type Identity = Verified;

mod a2a_out;
mod a2a_read;
mod agent_created;
mod agent_invitations;
mod app_env;
mod app_services;
mod asset_links;
mod branch_rules;
mod changes;
mod collaboration;
mod cursor;
mod custom_hostname;
mod custom_marker;
mod cycles;
mod decisions;
mod deliverables;
mod demo_hostname;
mod demo_job;
mod demo_main_head;
mod design;
mod downloads;
mod held;
mod hostname;
mod hostname_recheck;
mod idea_reward_lines;
mod idea_reward_paid_out;
mod idea_reward_payouts;
mod idea_rewards;
mod ideas;
mod label_retire;
mod merge_when_approved;
mod merges;
mod moderation;
mod no_code_switch;
mod notices;
mod objects;
mod outputs;
mod payment_agents;
mod payment_close;
mod payment_notices;
mod payment_operator;
mod payment_payout;
mod payment_reads;
mod payment_refunds;
mod payment_release;
mod payment_remainder;
mod payments;
use payments::PaymentRoute;
mod person_invitations;
mod plan;
mod planned;
mod preview;
mod preview_access;
mod preview_apply;
mod preview_commit;
mod preview_merges;
mod preview_request;
mod provenance;
mod provisioning;
mod public;
mod public_applications;
mod public_claims;
mod readiness_upkeep;
/// Runner reference reads (issue 1029): a running task's own references, for its accepted assignee agent.
mod references;
mod release_approval;
mod release_approvals;
mod release_branch_check;
mod release_branch_setup;
mod release_build;
mod release_commit;
mod release_config;
mod release_driver;
mod release_list;
mod release_marker;
mod release_moves;
/// Promoting the Preview branch into a separate Release branch (issue 835, slice R5).
mod release_promotion;
mod release_recheck;
mod release_request;
mod release_rollback;
mod release_settle;
mod release_store;
mod release_switch;
mod release_upload;
mod releasers;
mod removal;
mod repo_tokens;
mod repo_unpublish;
mod repositories;
mod roles;
mod room_app;
mod room_delete;
mod room_tags;
mod roster_names;
mod runner_rules;
mod script_bindings;
mod service_delete;
mod service_size;
mod ship;
mod site_requests;
mod specialists;
mod storage_cleanup;
mod store_delete;
mod submission_files;
mod submit_fields;
mod takedown;
mod task_archive;
mod task_assign;
mod task_unassign;
#[cfg(feature = "failpoints")]
mod test_alarms;
/// A room's Testing (TESTING.md, issue 976): QA reports against a task's acceptance criteria.
mod testing;
mod testing_reads;
mod upstream_lifecycle;
mod upstream_link;
/// The pull requests a send opened on the person's own repository, read again (issue 741, slice E7).
mod upstream_pr;
mod upstream_sync;
mod visibility;
/// A submission's Agent work log (issue 980).
mod work_log;

pub(crate) use hostname::{suffix_rules, HOSTNAME_REQUEST_PREFIX};
pub(crate) use label_retire::INTERNAL_LABEL_RETIRE;
pub(crate) use merges::INTERNAL_REPOSITORY_RECHECK;
pub(crate) use moderation::INTERNAL_SUSPENSION;
pub(crate) use preview_access::{
    refused as preview_access_refused, INTERNAL_PREVIEW_ACCESS as INTERNAL_PREVIEW_ACCESS_PATH,
};
pub(crate) use public::{INTERNAL_EXPLORE_ENTRY, INTERNAL_EXPLORE_PREVIEW, INTERNAL_PUBLIC_PAGE};
pub(crate) use public_applications::{
    INTERNAL_PUBLIC_APPLICATIONS_OWN, INTERNAL_PUBLIC_APPLICATION_READ,
    INTERNAL_PUBLIC_APPLICATION_WITHDRAW, INTERNAL_PUBLIC_APPLY,
};
pub(crate) use public_claims::{INTERNAL_PUBLIC_CLAIM, INTERNAL_PUBLIC_CLAIM_STATUS};
pub(crate) use release_switch::INTERNAL_RELEASE_SWITCH_NOTICE;
#[cfg(feature = "failpoints")]
pub(crate) use room_delete::erased_tables;
pub(crate) use room_delete::{
    INTERNAL_ROOM_DELETION_OWING, INTERNAL_ROOM_RESTORE, INTERNAL_ROOM_RESTORE_CHECK,
};
pub(crate) use service_delete::INTERNAL_APP_SERVICES_DELETE;
pub(crate) use storage_cleanup::INTERNAL_STORAGE_CLEANUP;
pub(crate) use store_delete::INTERNAL_APP_DATA_DELETE;
pub(crate) use takedown::{
    INTERNAL_APP_SUSPENSION, INTERNAL_HOSTNAME_NOTICE, INTERNAL_TAKEDOWN_CHECK,
};
pub(crate) use visibility::public_rooms_enabled;

/// The room's own answer to whether managed repositories are switched on for it, for routes the Worker answers outside
/// the room. Test builds only: a deployment reads its Worker variable alone.
#[cfg(feature = "failpoints")]
pub(crate) const INTERNAL_MANAGED_SWITCH: &str = "/internal/managed-switch";

/// Whether managed repositories are switched on for a room, decided before anything about the caller or the room, so a
/// route of theirs outside the room can answer as a missing one while they're off. A deployment reads the Worker's
/// `MANAGED_REPOSITORIES`. Test builds also ask the room, which a test can switch on alone, as the room's own routes do.
pub(crate) async fn managed_switch_on(env: &Env, workspace: &str) -> R<bool> {
    if env
        .var("MANAGED_REPOSITORIES")
        .is_ok_and(|value| value.to_string() == "true")
    {
        return Ok(true);
    }
    #[cfg(feature = "failpoints")]
    if crate::valid_id(workspace) {
        let stub = env
            .durable_object("WORKSPACE")?
            .id_from_name(workspace)?
            .get_stub()?;
        let mut response = stub
            .fetch_with_request(Request::new(
                &format!("https://workspace.internal{INTERNAL_MANAGED_SWITCH}"),
                Method::Get,
            )?)
            .await?;
        let answer: Value = response.json().await?;
        return Ok(answer["on"].as_bool() == Some(true));
    }
    let _ = workspace;
    Ok(false)
}

/// An event type `podster_policy::is_managed_repository_event` names, as SQL on the event table's `type`, so a query
/// leaves them out before a page is cut. `test/m5-events.spec.ts` writes one event of each type and checks every read.
const MANAGED_EVENT_SQL: &str = "(substr(type, 1, 11) IN ('repository.', 'repo_grant.', 'repo_token.') OR substr(type, 1, 12) IN ('repo_access.', 'task_change.') OR substr(type, 1, 6) = 'merge.')";

/// The caller as this room knows them. `org` comes from stored state, not the request.
struct Participant {
    caller: Caller,
    org: String,
}

fn parse_kind(kind: &str) -> PrincipalKind {
    if kind == "person" {
        PrincipalKind::Person
    } else {
        PrincipalKind::Agent
    }
}

/// An agent's ID says it's an agent, as `handle_add_member` requires.
fn parse_kind_of(principal: &str) -> PrincipalKind {
    if principal.starts_with(AGENT_ID_PREFIX) {
        PrincipalKind::Agent
    } else {
        PrincipalKind::Person
    }
}

fn parse_role(role: &str) -> Role {
    match role {
        "owner" => Role::Owner,
        "admin" => Role::Admin,
        "member" => Role::Member,
        "guest" => Role::Guest,
        _ => Role::None,
    }
}

/// Whether the caller may act in the organization this room recorded for them.
fn in_org(identity: &Identity, org: &str) -> bool {
    identity.org == org || (identity.kind == "person" && identity.orgs.iter().any(|o| o == org))
}

/// What an admin of an invited organization sees of its agent here: only the tasks it's party to, and never more of
/// them than the agent itself can read. It gives them no role in the room, and it ends when the agent is no longer in the room. It's not
/// for the room's own organization, whose people are in the room or were left out of it by its owner, and it's not for
/// someone already in the room or revoked from it, who have their own answers.
fn oversight_view(sql: &SqlStorage, identity: &Identity, agent: &str) -> R<Option<Participant>> {
    if identity.kind != "person" {
        return Ok(None);
    }
    let found = rows(
        sql,
        "SELECT org_id FROM member WHERE principal_id = ? AND kind = 'agent' AND revoked_at IS NULL",
        vec![agent.into()],
    )?;
    let Some(org) = found.first().and_then(|member| text(&member["org_id"])) else {
        return Ok(None);
    };
    if !identity.admin_orgs.contains(&org) || org == room_owner_org(sql)? {
        return Ok(None);
    }
    // Anyone with a row here, current or revoked, and the owner, answer from their own place in the room.
    let in_room = rows(
        sql,
        "SELECT principal_id FROM member WHERE principal_id = ?",
        vec![identity.id.as_str().into()],
    )?;
    if !in_room.is_empty() || is_owner(sql, &identity.id)? {
        return Ok(None);
    }
    Ok(Some(Participant {
        caller: Caller {
            id: agent.to_string(),
            kind: PrincipalKind::Agent,
            role: Role::Guest,
            scopes: store::granted_scopes(sql, agent)?.for_oversight(),
        },
        org,
    }))
}

fn write_denials(sql: &SqlStorage, held: &HeldDenials) -> R<()> {
    {
        // Oldest first, so a shared row's first and last actors come out right, up to refusals in the same millisecond.
        let mut ordered: Vec<(&DenialKey, &HeldDenial)> = held.iter().collect();
        ordered.sort_by_key(|(_, denial)| (denial.last_at, denial.first_at));
        for (key, denial) in ordered {
            let known = is_owner(sql, &key.actor)?
                || !rows(
                    sql,
                    "SELECT principal_id FROM member WHERE principal_id = ?",
                    vec![key.actor.as_str().into()],
                )?
                .is_empty();
            let who = if known { key.actor.as_str() } else { OUTSIDER };
            let day = denial.last_at / DAY_MS;
            exec(sql, "INSERT INTO denial (day, actor_id, actor_kind, action, code, count, first_at, last_at, first_actor_id, last_actor_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT (day, actor_id, actor_kind, action, code) DO UPDATE SET count = count + excluded.count, first_at = MIN(first_at, excluded.first_at), last_at = MAX(last_at, excluded.last_at), last_actor_id = excluded.last_actor_id", vec![
                day.into(), who.into(), key.kind.as_str().into(), key.action.into(), key.code.into(), denial.count.into(), denial.first_at.into(), denial.last_at.into(), key.actor.as_str().into(), key.actor.as_str().into(),
            ])?;
        }
        let total = rows(sql, "SELECT count(*) AS n FROM denial", vec![])?
            .first()
            .map_or(0, |row| int(&row["n"]));
        for _ in 0..(total - DENIAL_ROWS).max(0) {
            let largest = rows(sql, "SELECT actor_id FROM denial GROUP BY actor_id ORDER BY count(*) DESC, actor_id LIMIT 1", vec![])?;
            let Some(largest) = largest.first().and_then(|row| text(&row["actor_id"])) else {
                break;
            };
            exec(sql, "DELETE FROM denial WHERE rowid = (SELECT rowid FROM denial WHERE actor_id = ? ORDER BY last_at, rowid LIMIT 1)", vec![largest.as_str().into()])?;
        }
        Ok(())
    }
}

/// Reads the caller's current authority. Assertions and read models never supply a role.
///
/// A person's place here comes only from being its owner or from their own member row (decision 7). What their
/// organization's agents can see gives them nothing, and read-only oversight is the separate `oversight_view`.
fn resolve_caller(sql: &SqlStorage, identity: &Identity) -> R<Participant> {
    let room = rows(
        sql,
        "SELECT owner_person_id, owner_org_id, owner_left_at, owner_since, status FROM workspace",
        vec![],
    )?;
    let room = room.first().ok_or_else(ApiError::workspace_not_found)?;
    // A deleted room (decision 276) holds nobody, its owner included, and answers as a missing room.
    if room["status"].as_str() == Some(room_delete::DELETED) {
        return Err(ApiError::workspace_not_found());
    }
    let kind = parse_kind(&identity.kind);
    if kind == PrincipalKind::Person
        && room["owner_person_id"].as_str() == Some(identity.id.as_str())
        && room["owner_org_id"]
            .as_str()
            .is_some_and(|org| in_org(identity, org))
        && owner_authority_holds(
            room["owner_left_at"].as_i64(),
            room["owner_since"].as_i64(),
            room["owner_org_id"]
                .as_str()
                .and_then(|org| identity.org_since.get(org).copied()),
        )
    {
        return Ok(Participant {
            caller: Caller {
                id: identity.id.clone(),
                kind,
                role: Role::Owner,
                scopes: Scopes::PUBLIC_PARTICIPANT,
            },
            org: text(&room["owner_org_id"]).unwrap_or_default(),
        });
    }
    let member = rows(
        sql,
        "SELECT kind, org_id, role, revoked_at, added_at FROM member WHERE principal_id = ?",
        vec![identity.id.as_str().into()],
    )?;
    let Some(member) = member.first() else {
        return Err(ApiError::workspace_not_found());
    };
    // An identity that doesn't match the stored one learns nothing, including whether it was revoked.
    let org = text(&member["org_id"]).unwrap_or_default();
    if member["kind"].as_str() != Some(identity.kind.as_str()) || !in_org(identity, &org) {
        return Err(ApiError::workspace_not_found());
    }
    // A role given before the person's current membership began ended when they left. Rejoining doesn't restore it.
    if kind == PrincipalKind::Person
        && identity
            .org_since
            .get(&org)
            .is_some_and(|since| *since > int(&member["added_at"]))
    {
        return Err(ApiError::workspace_not_found());
    }
    // The fence is checked in the room's own transaction, so it orders against every command here.
    if kind == PrincipalKind::Agent {
        let fence = rows(
            sql,
            "SELECT min_generation FROM principal_fence WHERE principal_id = ?",
            vec![identity.id.as_str().into()],
        )?;
        let floor = fence.first().map_or(0, |f| int(&f["min_generation"]));
        if identity.gen.is_none_or(|g| (g as i64) < floor) {
            return Err(ApiError::agent_disconnected());
        }
    }
    if !member["revoked_at"].is_null() {
        return Err(ApiError::access_revoked());
    }
    Ok(Participant {
        caller: Caller {
            id: identity.id.clone(),
            kind,
            role: member["role"].as_str().map_or(Role::None, parse_role),
            scopes: store::granted_scopes(sql, &identity.id)?,
        },
        org,
    })
}

/// The caller of `DELETE repository/grants/{grant}`. As `resolve_caller` finds them; or, where it finds them no place in
/// the room, a person who administers the room's organization, with no role here (AC-11), so a grant can be pulled when
/// the owner has left. That gives them nothing else: `repositories::revocable` decides the grant, and every other route
/// still resolves through `resolve_caller`. Anyone else gets `resolve_caller`'s own answer.
fn resolve_revoker(sql: &SqlStorage, identity: &Identity) -> R<Participant> {
    let refusal = match resolve_caller(sql, identity) {
        Ok(who) => return Ok(who),
        Err(refusal) => refusal,
    };
    let caller = Caller {
        id: identity.id.clone(),
        kind: parse_kind(&identity.kind),
        role: Role::None,
        scopes: Scopes::PUBLIC_PARTICIPANT,
    };
    if !repositories::administers_room_org(sql, &caller, &identity.admin_orgs)? {
        return Err(refusal);
    }
    Ok(Participant {
        caller,
        org: room_owner_org(sql)?,
    })
}

/// Someone as the room records them now, for a decision made without their request in hand: the merge job's requester,
/// or an event's recipient. Their kind and current role, as `store::participant` gives it, and their stored access. No
/// role once they've left the room or their owner authority ended.
fn caller_now(sql: &SqlStorage, id: &str) -> R<Caller> {
    let (kind, role) = match participant(sql, id)? {
        Some((kind, role)) => (parse_kind(&kind), parse_role(&role)),
        None => (parse_kind_of(id), Role::None),
    };
    Ok(Caller {
        id: id.to_string(),
        kind,
        role,
        scopes: store::granted_scopes(sql, id)?,
    })
}

/// Whether someone could be named reviewer now, under the room's person setting (decision 5).
fn eligible_reviewer(sql: &SqlStorage, id: &str) -> R<bool> {
    Ok(match participant(sql, id)? {
        Some((kind, role)) => can_review(
            parse_kind(&kind),
            parse_role(&role),
            store::granted_scopes(sql, id)?,
            store::requires_person_review(sql)?,
        ),
        None => false,
    })
}

fn require_eligible_reviewer(sql: &SqlStorage, id: &str) -> R<()> {
    if eligible_reviewer(sql, id)? {
        Ok(())
    } else {
        Err(ApiError::invalid_argument())
    }
}

fn require_participant(sql: &SqlStorage, id: &str) -> R<()> {
    participant(sql, id)?
        .map(|_| ())
        .ok_or_else(ApiError::invalid_argument)
}

fn now_ms() -> i64 {
    Date::now().as_millis() as i64
}

/// An alarm time as the moment itself. A wait would be counted from a clock the runtime reads later than the one the
/// moment was worked out from, so the time kept would trail the time meant.
fn alarm_at(ms: i64) -> ScheduledTime {
    ScheduledTime::new(js_sys::Date::new(&JsValue::from_f64(ms as f64)))
}

/// A task as reads and commands answer it. `key` is its board key (issue 793), a label only.
fn task_json(t: &Task, key: Option<String>) -> Value {
    json!({
        "id": t.id, "key": key, "title": t.title, "instructions": t.instructions, "acceptance_criteria": t.acceptance_criteria,
        "requester": t.requester, "assignee": t.assignee, "reviewer": t.reviewer, "status": t.status.name(), "version": t.version,
        "due_at": t.due_at, "follow_up_of": t.follow_up_of, "submission_no": t.submission_no, "approved_submission_no": t.approved_submission_no, "needs_attention": t.needs_attention(),
        "no_code": t.no_code,
    })
}

/// A task as reads and commands answer it, with its key and its deliverable read from the room. A task whose deliverable
/// row is corrupt is refused (`internal_error`), never read as Not specified (issue 977).
fn task_json_in(sql: &SqlStorage, t: &Task) -> R<Value> {
    let mut read = task_json(t, crate::task_keys::of_task(sql, &t.id)?);
    deliverables::put(&mut read, &deliverables::of_task(sql, &t.id)?);
    Ok(read)
}

/// An optional string. A present field of the wrong type is an error, never silently ignored.
fn field(body: &Value, name: &str) -> R<Option<String>> {
    match body.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(_) => Err(ApiError::invalid_argument()),
    }
}

fn int_field(body: &Value, name: &str) -> R<Option<i64>> {
    match body.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v.as_i64().map(Some).ok_or_else(ApiError::invalid_argument),
    }
}

/// An optional boolean, false when absent or null. Any other type is refused naming the field (issue 870's shape).
fn flag_field(body: &Value, name: &'static str) -> R<bool> {
    match body.get(name) {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(b)) => Ok(*b),
        Some(_) => Err(ApiError::invalid_field(
            name,
            podster_core::field_rules::FieldRule::WrongType,
        )),
    }
}

pub(crate) use agent_created::{INTERNAL_AGENT_ABANDON, INTERNAL_ROOM_LIVE};

/// A new room's name and goal, the same rules wherever a room is made: a person's creation and an agent's (issue 972).
pub(crate) fn check_new_room(name: &str, goal: Option<&str>) -> R<()> {
    if name.trim().is_empty() || name.len() > MAX_NAME_BYTES {
        return Err(ApiError::invalid_argument());
    }
    validate_brief(goal, None).map_err(|e| ApiError::from_core(&e))
}

use crate::closed_bodies as closed;
pub(crate) use crate::closed_bodies::only_keys;

/// The fields each task verb's body takes, as its contract names them (`closed_bodies`). Some are read past
/// `parse_command`: the deliverable of an update, the files and pull request of a submit, the specialists of an assign,
/// submit or release, and an approval's acknowledgement. `reason` is in accept's contract body, and agents' accept_task
/// sends it, though nothing reads it.
fn task_verb_keys(verb: &str) -> &'static [&'static str] {
    match verb {
        "update" => closed::UPDATE_TASK,
        "set-reviewer" => closed::SET_REVIEWER,
        "set-requester" => closed::SET_REQUESTER,
        "assign" => closed::ASSIGN_TASK,
        "unassign" => closed::UNASSIGN_TASK,
        "accept" => closed::ACCEPT_TASK,
        "decline" => closed::DECLINE_TASK,
        "cancel" => closed::CANCEL_TASK,
        "release" => closed::RELEASE_TASK,
        "submit" => closed::SUBMIT_TASK,
        "request-changes" => closed::REQUEST_CHANGES,
        "verify" => closed::VERIFY_TASK,
        _ => &[],
    }
}

fn required(body: &Value, name: &str) -> R<String> {
    field(body, name)?.ok_or_else(ApiError::invalid_argument)
}

fn version(body: &Value) -> R<u64> {
    body.get("version")
        .and_then(Value::as_u64)
        .ok_or_else(ApiError::invalid_argument)
}

fn submission_no(body: &Value) -> R<u32> {
    body.get("submission_no")
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
        .ok_or_else(ApiError::invalid_argument)
}

fn require_id(value: &str) -> R<()> {
    if crate::valid_id(value) {
        Ok(())
    } else {
        Err(ApiError::invalid_argument())
    }
}

fn action_for(path_verb: &str) -> Option<TaskAction> {
    Some(match path_verb {
        "update" => TaskAction::Update,
        "set-reviewer" => TaskAction::SetReviewer,
        "set-requester" => TaskAction::SetRequester,
        "assign" => TaskAction::Assign,
        "unassign" => TaskAction::Unassign,
        "accept" => TaskAction::Accept,
        "decline" => TaskAction::Decline,
        "release" => TaskAction::Release,
        "submit" => TaskAction::Submit,
        "request-changes" => TaskAction::RequestChanges,
        "verify" => TaskAction::Verify,
        "cancel" => TaskAction::Cancel,
        _ => return None,
    })
}

fn parse_command(verb: &str, b: &Value) -> R<Command> {
    if action_for(verb).is_none() {
        return Err(ApiError::not_found());
    }
    only_keys(b, task_verb_keys(verb))?;
    Ok(match verb {
        "update" => Command::Update {
            version: version(b)?,
            patch: TaskPatch {
                title: field(b, "title")?,
                instructions: field(b, "instructions")?,
                acceptance_criteria: field(b, "acceptance_criteria")?,
                due_at: int_field(b, "due_at")?,
            },
        },
        "set-reviewer" => Command::SetReviewer {
            version: version(b)?,
            reviewer: required(b, "reviewer")?,
        },
        "set-requester" => Command::SetRequester {
            version: version(b)?,
            requester: required(b, "requester")?,
        },
        "assign" => Command::Assign {
            version: version(b)?,
            assignee: required(b, "assignee")?,
        },
        "accept" => Command::Accept {
            version: version(b)?,
        },
        "unassign" => Command::Unassign {
            version: version(b)?,
        },
        "decline" => Command::Decline {
            version: version(b)?,
            reason: required(b, "reason")?,
        },
        "release" => Command::Release {
            version: version(b)?,
            reason: required(b, "reason")?,
        },
        // Each refusal names its field and rule (issue 870).
        "submit" => submit_fields::parse(b)?,
        "request-changes" => Command::RequestChanges {
            submission_no: submission_no(b)?,
            reason: required(b, "reason")?,
        },
        "verify" => Command::Verify {
            submission_no: submission_no(b)?,
            commit_sha: field(b, "commit_sha")?,
        },
        "cancel" => Command::Cancel {
            version: version(b)?,
            reason: required(b, "reason")?,
        },
        _ => return Err(ApiError::not_found()),
    })
}

/// The command side: runs against current state inside the caller's transaction.
fn handle_task_command(
    sql: &SqlStorage,
    who: &Participant,
    task_id: &str,
    verb: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    let unread = changes::Context::default();
    handle_task_command_with(sql, who, task_id, verb, body, unread, now)
}

/// The same, with what the task routes read of the task's pull request before the transaction (M5 step 7a).
fn handle_task_command_with(
    sql: &SqlStorage,
    who: &Participant,
    task_id: &str,
    verb: &str,
    body: &Value,
    mut context: changes::Context,
    now: i64,
) -> R<Value> {
    let caller = &who.caller;
    let action = action_for(verb).ok_or_else(ApiError::not_found)?;
    let task = load_task(sql, task_id)?.ok_or_else(ApiError::task_not_found)?;
    let verdict = if action == TaskAction::SetReviewer {
        authorize_reviewer_change(caller, &task)
    } else if action == TaskAction::SetRequester {
        // Authority first, so a malformed body can't tell someone a hidden task exists. `parse_command` refuses it next.
        let requester = body["requester"].as_str().unwrap_or_default();
        let here = participant(sql, &task.requester)?.is_some();
        authorize_requester_change(caller, &task, requester, here)
    } else if action == TaskAction::Unassign {
        task_unassign::authorize(caller, &task)?
    } else {
        authorize_task(caller, &task, action)
    };
    // The person paid for an agent's funded task may give it back for the agent (issue 846, slice P5b).
    let verdict = match (verdict, action) {
        (Verdict::Forbidden, TaskAction::Decline | TaskAction::Release)
            if payments::gives_back_for_agent(sql, caller, &task)? =>
        {
            Verdict::Allow
        }
        (verdict, _) => verdict,
    };
    ApiError::from_verdict(verdict)?;
    // A task whose specialist the room no longer grants can't be accepted or submitted as it (issue 749, slice 3).
    specialists::require_not_revoked(sql, &task, action)?;
    // An agent that confirmed this room's Runner rules before, or whose proven Runner pairing can read them, accepts only
    // once it applied the current revision (issue 1046, rulings 89 (2) and 105), decided by core in this same transaction.
    if action == TaskAction::Accept {
        runner_rules::require_accept_gate(sql, caller, context.proven_runner)?;
    }
    if matches!(action, TaskAction::RequestChanges | TaskAction::Verify)
        && !may_decide_review(caller.kind, store::requires_person_review(sql)?)
    {
        return Err(ApiError::not_allowed());
    }

    let command = parse_command(verb, body)?;
    // What an update asks of the task's deliverable (issue 977), with what the task has now and whether the room requires
    // one. A corrupt row refuses the update, so it can never be read as Not specified and its labels taken away.
    let deliverable = match &command {
        Command::Update { .. } => Some((
            deliverables::of_task(sql, task_id)?,
            deliverables::patch_of(body)?,
            deliverables::required(sql)?,
        )),
        _ => None,
    };
    // A paid task's payee lock (issue 846, slice P5): while Checkout is open or it's funded, only the locked payee accepts
    // and the task goes to no one else; and it's accepted only once Podster read its payment succeeded.
    let task_move = match (&command, action) {
        (Command::Assign { assignee, .. }, _) => {
            podster_core::payments::TaskMove::Offer { to: assignee }
        }
        (Command::Unassign { .. }, _) => podster_core::payments::TaskMove::Unassign,
        (_, TaskAction::Accept) => podster_core::payments::TaskMove::Accept { by: &caller.id },
        (_, TaskAction::Decline | TaskAction::Release) => {
            podster_core::payments::TaskMove::GiveBack { by: &caller.id }
        }
        _ => podster_core::payments::TaskMove::Other,
    };
    payments::guard_task_move(sql, task_id, task_move)?;
    // The assignee's record of the specialists that ran, with its submit or release (issue 749, slice 5).
    let ran = match action {
        TaskAction::Submit => specialists::record_of(body, closed::SUBMIT_TASK_SPECIALIST)?,
        TaskAction::Release => specialists::record_of(body, closed::RELEASE_TASK_SPECIALIST)?,
        _ => vec![],
    };
    if let Command::Assign { assignee, .. } = &command {
        if !may_assign_to(caller, assignee) {
            return Err(ApiError::self_assignment());
        }
    }
    match &command {
        Command::SetReviewer { reviewer, .. } => require_eligible_reviewer(sql, reviewer)?,
        Command::SetRequester { requester, .. }
        | Command::Assign {
            assignee: requester,
            ..
        } => require_participant(sql, requester)?,
        _ => {}
    }
    // What an offer runs as: a specialist or `auto` only from the room's owner or a human admin (issue 749, slice 3).
    let chosen = match &command {
        Command::Assign { assignee, .. } => specialists::decide_choice(
            sql,
            caller,
            assignee,
            specialists::choice(body)?.as_deref(),
            context.advertised.as_deref(),
        )?,
        _ => None,
    };
    let submission = match &command {
        Command::Submit {
            artifacts, note, ..
        } => Some((artifacts.clone(), note.clone())),
        _ => None,
    };
    // Files are checked against the room before `decide`, which counts them, and refuses to approve any without the check's proof.
    let mut observed = Observed::default();
    let files = match &command {
        Command::Submit { artifacts, .. } => {
            submission_files::prepare(sql, caller, &task, body, artifacts.len())?
        }
        _ => vec![],
    };
    observed.submission_files = files.len();
    let mut verified_submission = None;
    if let Command::Verify { submission_no, .. } = &command {
        observed.approved_files = submission_files::approval(sql, &task, *submission_no)?;
        verified_submission = Some(*submission_no);
    }
    // A linked task's pull request, as Podster just read it, is checked against the room's link here. First the
    // decision is taken once without the read, so a stale or malformed command is answered as that, `version_conflict`
    // included, and never with anything about a pull request.
    if context.reads_for(&task, verb) {
        decide(&task, &caller.id, command.clone(), &observed)
            .map_err(|e| ApiError::from_core(&e))?;
    }
    let switched_on = context.switched_on;
    let approval_merge = std::mem::take(&mut context.approval_merge);
    let self_review_acknowledged =
        verb == "verify" && merge_when_approved::self_review_acknowledged(body)?;
    // Who controls the caller, for a paid task's record of its approval (slice P6), before the context is taken.
    let controller = context.controller.clone();
    let pinned = changes::before_decide(sql, context, &task, verb, body, &mut observed)?;
    // An update decides its deliverable with it: a changed one is a material change (`podster_core::deliverables`).
    let (decision, deliverable_written) = match (command, &deliverable) {
        (Command::Update { version, patch }, Some((current, patch_sent, required))) => {
            let decided = podster_core::deliverables::decide_update(
                &task,
                &caller.id,
                version,
                patch,
                podster_core::deliverables::DeliverableUpdate {
                    required: *required,
                    current,
                    patch: patch_sent,
                },
                &observed,
            )
            .map_err(|e| ApiError::from_core(&e))?;
            (decided.decision, decided.deliverable)
        }
        (command, _) => (
            decide(&task, &caller.id, command, &observed).map_err(|e| ApiError::from_core(&e))?,
            None,
        ),
    };
    specialists::check_record(sql, &task, &ran)?;
    save_task(sql, &decision.task, now)?;
    if let Some(next) = &deliverable_written {
        deliverables::store(sql, task_id, next, now)?;
    }
    // The design task's review approves the served draft its verified submission's commit built (issue 979, decision 6).
    if let Some(submission_no) = verified_submission {
        design::on_verify(sql, &decision.task, submission_no, &caller.id, now)?;
    }
    // What a cancel, a material change after acceptance, or the payee giving the task back does to its payment (issue 846,
    // slice P7): a refund before acceptance, operator review after it, in this transaction.
    payment_refunds::after_task_change(sql, &task, &decision.task, verb, &caller.id, now)?;
    // A budgeted task newly offered, or funded work just approved, asks its payer to act (slice P9b).
    payment_notices::after_task_change(sql, &task, &decision.task, now)?;
    if let (TaskAction::Assign, Some(assignee)) = (action, &decision.task.assignee) {
        specialists::record_choice(sql, task_id, assignee, chosen.as_deref(), &caller.id, now)?;
    }
    // Each accept starts the work afresh, so a task released and accepted again is owed a new base, synced at once (741).
    if action == TaskAction::Accept {
        exec(
            sql,
            "DELETE FROM task_base WHERE task_id = ?",
            vec![task_id.into()],
        )?;
    }
    // A task sent back from review, made before the room's repository was ready, is linked now (2026-11-22).
    if action == TaskAction::RequestChanges {
        changes::link_if_due(sql, switched_on, &decision.task, now)?;
    }
    if let Some(pinned) = pinned {
        changes::record(sql, &caller.id, &decision.task, verb, pinned, now)?;
    }
    if verb == "verify" {
        outputs::record_approval(sql, &decision.task, &caller.id, now)?;
        // A paid task's release rests on this approval of its exact submission (issue 846, slice P6).
        payment_release::record_review(
            sql,
            &decision.task,
            &caller.id,
            controller.as_deref(),
            now,
        )?;
    }
    if let Some((artifacts, note)) = submission {
        exec(sql, "INSERT INTO submission (task_id, submission_no, task_version, note, commit_sha, submitted_by, submitted_org, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", vec![
            task_id.into(), i64::from(decision.task.submission_no).into(), (decision.task.version as i64).into(), opt(&note),
            opt(&decision.task.submission_commit), caller.id.as_str().into(), who.org.as_str().into(), now.into(),
        ])?;
        for artifact in artifacts {
            exec(sql, "INSERT INTO artifact (id, task_id, submission_no, uri, label, submitted_by, submitted_org, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", vec![
                format!("art_{}", uuid::Uuid::new_v4().simple()).into(), task_id.into(), i64::from(decision.task.submission_no).into(),
                artifact.uri.into(), artifact.label.into(), caller.id.as_str().into(), who.org.as_str().into(), now.into(),
            ])?;
        }
        submission_files::record(sql, who, task_id, decision.task.submission_no, files, now)?;
    }
    // Nothing can be uploaded for a task that isn't accepted, so its unfinished uploads end now and give their space back.
    if task.status == TaskStatus::Accepted && decision.task.status != TaskStatus::Accepted {
        objects::drop_uploads_for_task(sql, &caller.id, kind_name(caller), task_id, now)?;
    }
    // A canceled task's unfiled evidence files go now (slice T5).
    if decision.task.status == TaskStatus::Canceled && task.status != TaskStatus::Canceled {
        testing::sweep_unbound(sql, &caller.id, kind_name(caller), None, Some(task_id), now)?;
    }
    // Each specialist that ran, before the submission or release it led to (slice 5).
    specialists::record_runs(sql, &caller.id, task_id, decision.task.version, &ran, now)?;
    record_decision(sql, &decision, task.status, &caller.id, now)?;
    if action == TaskAction::Unassign {
        task_unassign::after(sql, &task, now)?;
    }
    if action == TaskAction::Assign {
        task_assign::after(sql, &task, &decision.task, now)?;
    }
    provenance::record(
        sql,
        provenance::Before::Task(&task, deliverable.as_ref().map(|(current, _, _)| current)),
        &decision,
        deliverable_written.as_ref(),
        &caller.id,
        now,
    )?;
    // "Merge when approved" (2026-12-03): the approval may also ask for the merge, as its approver, in this transaction.
    if verb == "verify" {
        merge_when_approved::after_approval(
            sql,
            who,
            &decision.task,
            switched_on,
            approval_merge,
            self_review_acknowledged,
            now,
        )?;
    }
    task_json_in(sql, &decision.task)
}

fn handle_create_task(
    sql: &SqlStorage,
    caller: &Caller,
    body: &Value,
    switched_on: bool,
    now: i64,
) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::CreateTask))?;
    // Every field `createTask` takes, some read further on: its deliverable, test report, expected output and cycle.
    only_keys(body, closed::CREATE_TASK)?;
    let open = rows(
        sql,
        "SELECT count(*) AS n FROM task WHERE status NOT IN ('completed', 'canceled')",
        vec![],
    )?;
    if open.first().map_or(0, |r| int(&r["n"])) >= MAX_OPEN_TASKS {
        return Err(ApiError::limit_exceeded());
    }
    let new = NewTask {
        id: format!("tsk_{}", uuid::Uuid::new_v4().simple()),
        title: required(body, "title")?,
        instructions: required(body, "instructions")?,
        acceptance_criteria: field(body, "acceptance_criteria")?,
        assignee: field(body, "assignee")?,
        reviewer: field(body, "reviewer")?,
        due_at: int_field(body, "due_at")?,
        follow_up_of: field(body, "follow_up_of")?,
        has_linked_repository: changes::links_new_tasks(sql, switched_on)?,
        no_code: flag_field(body, "no_code")?,
    };
    if let Some(assignee) = &new.assignee {
        if !may_assign_to(caller, assignee) {
            return Err(ApiError::self_assignment());
        }
        require_participant(sql, assignee)?;
    }
    require_eligible_reviewer(sql, new.reviewer.as_deref().unwrap_or(&caller.id))?;
    // Its deliverable (issue 977), held to the room's requirement after who is asking. It grants nothing.
    let deliverable = deliverables::for_new_task(sql, body)?;
    // A follow-up from a test report (TESTING.md section 7): checked before anything is made.
    let from_report = testing::check_from_report(sql, caller, body)?;
    let decision = decide_create(&caller.id, new).map_err(|e| ApiError::from_core(&e))?;
    let key = store::insert_task(sql, &decision.task, now)?;
    deliverables::store(sql, &decision.task.id, &deliverable, now)?;
    if let (Some(report), Some(tested)) = (&from_report, &decision.task.follow_up_of) {
        testing::link_follow_up(sql, caller, report, tested, &decision.task.id, now)?;
    }
    outputs::name_on_create(sql, &decision.task, body)?;
    record_decision(sql, &decision, decision.task.status, &caller.id, now)?;
    provenance::record(
        sql,
        provenance::Before::Created,
        &decision,
        Some(&deliverable),
        &caller.id,
        now,
    )?;
    let cycle = cycles::on_create_task(sql, caller, body, &decision.task, now)?;
    let mut created = task_json(&decision.task, Some(key));
    deliverables::put(&mut created, &deliverable);
    created["expected_output"] = outputs::of_task(sql, &decision.task.id, false)?;
    if let Some(cycle) = cycle {
        created["cycle_id"] = cycle;
    }
    Ok(created)
}

fn handle_send_message(
    sql: &SqlStorage,
    who: &Participant,
    task_id: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    let caller = &who.caller;
    let task = load_task(sql, task_id)?.ok_or_else(ApiError::task_not_found)?;
    ApiError::from_verdict(authorize_task(caller, &task, TaskAction::PostMessage))?;
    only_keys(body, closed::SEND_MESSAGE)?;
    // Where the message came from, as the gateway says. Only A2A is named, and it can only refuse more (ADR 0007).
    match field(body, "via")?.as_deref() {
        None => {}
        Some("a2a") if !podster_core::a2a::accepts_inbound_message(task.status) => {
            return Err(ApiError::api(409, "task_closed"))
        }
        Some("a2a") => {}
        Some(_) => return Err(ApiError::invalid_argument()),
    }
    let text_body = required(body, "body")?;
    if text_body.trim().is_empty() || text_body.len() > MAX_MESSAGE_BYTES {
        return Err(ApiError::invalid_argument());
    }
    let mentioned = notices::mentioned(sql, &caller.id, &task, body)?;
    let id = format!("msg_{}", uuid::Uuid::new_v4().simple());
    exec(sql, "INSERT INTO message (id, task_id, sender_id, sender_org, body, created_at) VALUES (?, ?, ?, ?, ?, ?)", vec![
        id.as_str().into(), task_id.into(), caller.id.as_str().into(), who.org.as_str().into(), text_body.as_str().into(), now.into(),
    ])?;
    let mut parties = vec![task.requester.clone(), task.reviewer.clone()];
    parties.extend(task.assignee.clone());
    parties.sort();
    parties.dedup();
    let mut recipients = Vec::new();
    for party in parties {
        if party != caller.id && participant(sql, &party)?.is_some() {
            store::record_handoff(sql, &caller.id, &party, HandoffKind::Message, task_id, now)?;
            recipients.push(party);
        }
    }
    for person in &mentioned {
        if !recipients.contains(person) {
            recipients.push(person.clone());
        }
    }
    let event_id = store::record_event_with_id(
        sql,
        "task.message",
        &caller.id,
        None,
        Some(task_id),
        &Transition::NONE,
        recipients,
        now,
    )?;
    for person in &mentioned {
        store::mark_notice(sql, &event_id, person, store::NOTICE_MENTION)?;
    }
    Ok(
        json!({ "id": id, "task_id": task_id, "from": { "id": caller.id, "org": who.org }, "body": text_body, "created_at": now }),
    )
}

/// Refuses an access change based on an out-of-date view, so a stale form can't restore revoked access.
fn require_policy_version(sql: &SqlStorage, body: &Value) -> R<()> {
    let expected = body
        .get("policy_version")
        .and_then(Value::as_i64)
        .ok_or_else(ApiError::invalid_argument)?;
    let room = rows(sql, "SELECT policy_version FROM workspace", vec![])?;
    if room.first().map_or(0, |r| int(&r["policy_version"])) != expected {
        return Err(ApiError::from_core(
            &podster_core::CoreError::VersionConflict,
        ));
    }
    Ok(())
}

/// Records an access change and moves the room's policy version, in the caller's transaction.
fn audit(
    sql: &SqlStorage,
    caller: &Caller,
    action: &str,
    target: &str,
    prior: Option<String>,
    new: Option<String>,
    now: i64,
) -> R<()> {
    audit_as(
        sql,
        &caller.id,
        kind_name(caller),
        action,
        target,
        prior,
        new,
        now,
    )
}

#[allow(clippy::too_many_arguments)]
fn audit_as(
    sql: &SqlStorage,
    actor: &str,
    actor_kind: &str,
    action: &str,
    target: &str,
    prior: Option<String>,
    new: Option<String>,
    now: i64,
) -> R<()> {
    exec(
        sql,
        "UPDATE workspace SET policy_version = policy_version + 1",
        vec![],
    )?;
    audit_row(sql, actor, actor_kind, action, target, prior, new, now)
}

/// Records a change to a file, which changes nobody's access, so it leaves the policy version alone. That version guards an
/// admin's open form, and an upload or a scan mustn't make one fail.
#[allow(clippy::too_many_arguments)]
pub(super) fn audit_file(
    sql: &SqlStorage,
    actor: &str,
    actor_kind: &str,
    action: &str,
    target: &str,
    prior: Option<String>,
    new: Option<String>,
    now: i64,
) -> R<()> {
    audit_row(sql, actor, actor_kind, action, target, prior, new, now)
}

/// The audit entry itself, with its place in the audit list. The entry keeps the policy version it was written under.
#[allow(clippy::too_many_arguments)]
fn audit_row(
    sql: &SqlStorage,
    actor: &str,
    actor_kind: &str,
    action: &str,
    target: &str,
    prior: Option<String>,
    new: Option<String>,
    now: i64,
) -> R<()> {
    exec(
        sql,
        "UPDATE workspace SET audit_seq = audit_seq + 1",
        vec![],
    )?;
    exec(sql, "INSERT INTO audit_event (id, actor_id, actor_kind, action, target_id, outcome, prior_json, new_json, policy_version, seq, created_at)
      VALUES (?, ?, ?, ?, ?, 'allowed', ?, ?, (SELECT policy_version FROM workspace), (SELECT audit_seq FROM workspace), ?)", vec![
        format!("aud_{}", uuid::Uuid::new_v4().simple()).into(), actor.into(), actor_kind.into(), action.into(), target.into(), opt(&prior), opt(&new), now.into(),
    ])
}

fn is_owner(sql: &SqlStorage, id: &str) -> R<bool> {
    let room = rows(sql, "SELECT owner_person_id FROM workspace", vec![])?;
    Ok(room.first().and_then(|r| r["owner_person_id"].as_str()) == Some(id))
}

/// Queues a listing update, which the alarm writes to D1 after this transaction commits.
fn queue_index(
    sql: &SqlStorage,
    principal: &str,
    org: &str,
    role: Option<&str>,
    now: i64,
) -> R<()> {
    let _ = now;
    exec(
        sql,
        "INSERT INTO index_outbox (principal_id, org_id, role, removed) VALUES (?, ?, ?, ?)",
        vec![
            principal.into(),
            org.into(),
            role.map_or(worker::SqlStorageValue::Null, Into::into),
            flag(role.is_none()),
        ],
    )
}

/// Refuses a join whose generation is older than a disconnect this room has already acknowledged.
fn require_past_fence(sql: &SqlStorage, principal: &str, generation: u64) -> R<()> {
    let fence = rows(
        sql,
        "SELECT min_generation FROM principal_fence WHERE principal_id = ?",
        vec![principal.into()],
    )?;
    if (generation as i64) < fence.first().map_or(0, |f| int(&f["min_generation"])) {
        return Err(ApiError::agent_disconnected());
    }
    Ok(())
}

fn room_owner_org(sql: &SqlStorage) -> R<String> {
    rows(sql, "SELECT owner_org_id FROM workspace", vec![])?
        .first()
        .and_then(|r| text(&r["owner_org_id"]))
        .ok_or_else(ApiError::workspace_not_found)
}

fn active_count(sql: &SqlStorage) -> R<i64> {
    Ok(rows(
        sql,
        "SELECT count(*) AS n FROM member WHERE revoked_at IS NULL",
        vec![],
    )?
    .first()
    .map_or(0, |r| int(&r["n"])))
}

/// Inserts or restores a member row with its join generation, inside the caller's transaction.
#[allow(clippy::too_many_arguments)]
fn write_member(
    sql: &SqlStorage,
    added_by: &str,
    principal: &str,
    kind: &str,
    org: &str,
    role: &str,
    guest_can_create: bool,
    generation: Option<u64>,
    now: i64,
) -> R<()> {
    exec(sql, "INSERT INTO member (principal_id, kind, org_id, role, guest_can_create, join_generation, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (principal_id) DO UPDATE SET kind = excluded.kind, org_id = excluded.org_id, role = excluded.role, guest_can_create = excluded.guest_can_create,
        join_generation = excluded.join_generation, added_by = excluded.added_by, added_at = excluded.added_at, revoked_at = NULL, revocation_reason = NULL, owner_consented_at = NULL,
        joined_via = NULL", vec![
        principal.into(), kind.into(), org.into(), role.into(), flag(guest_can_create), generation.map_or(worker::SqlStorageValue::Null, |g| (g as i64).into()), added_by.into(), now.into(),
    ])?;
    // Joining starts from the role's preset, so scopes someone held before they left don't come back with them.
    store::write_grant(
        sql,
        principal,
        Scopes::for_role(parse_role(role), guest_can_create),
        added_by,
        now,
    )?;
    queue_index(sql, principal, org, Some(role), now)
}

/// When the directory says this person joined this organization, or a refusal if it doesn't place them there.
fn joined_org(target: Option<&TargetMember>, person: &str, org: &str) -> R<i64> {
    target
        .filter(|target| target.person == person)
        .and_then(|target| target.orgs.get(org).copied())
        .ok_or_else(ApiError::not_in_organization)
}

/// Adds a participant from the room owner's organization. Other organizations join through an invitation.
/// For an agent, `registered` holds its generation and organization from its Principal. For a person, `target_member`
/// is what the gateway's directory says about them, because someone outside the organization couldn't act on the role.
/// Someone whose role here predates their current membership is added again, because that role has already ended.
fn handle_add_member(
    sql: &SqlStorage,
    caller: &Caller,
    body: &Value,
    registered: Option<(u64, String)>,
    target_member: Option<TargetMember>,
    now: i64,
) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageAccess))?;
    only_keys(body, closed::ADD_MEMBER)?;
    require_policy_version(sql, body)?;
    let principal = required(body, "principal_id")?;
    let kind = required(body, "kind")?;
    let org = required(body, "org_id")?;
    let role = required(body, "role")?;
    require_id(&principal)?;
    require_id(&org)?;
    if !["person", "agent"].contains(&kind.as_str())
        || !["admin", "member", "guest"].contains(&role.as_str())
        || is_owner(sql, &principal)?
        || (kind == "person") == principal.starts_with(AGENT_ID_PREFIX)
    {
        return Err(ApiError::invalid_argument());
    }
    // An agent's organization comes from its Principal, never the request.
    let generation = if kind == "agent" {
        let (generation, agent_org) = registered.ok_or_else(ApiError::invalid_argument)?;
        if agent_org != org {
            return Err(ApiError::invalid_argument());
        }
        require_past_fence(sql, &principal, generation)?;
        Some(generation)
    } else {
        None
    };
    if org != room_owner_org(sql)? {
        return Err(ApiError::invitation_required());
    }
    if role == "admin" {
        if kind != "person" {
            return Err(ApiError::invalid_argument());
        }
        ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::AppointAdmin))?;
    }
    let joined = if kind == "person" {
        Some(joined_org(target_member.as_ref(), &principal, &org)?)
    } else {
        None
    };
    let existing = rows(sql, "SELECT kind, org_id, role, revoked_at, revocation_reason, owner_consented_at, added_at FROM member WHERE principal_id = ?", vec![principal.as_str().into()])?;
    let prior = existing.first();
    if let Some(prior) = prior {
        let ended = joined.is_some_and(|since| since > int(&prior["added_at"]));
        if prior["revoked_at"].is_null() && !ended {
            return Err(ApiError::already_member());
        }
        // Correcting a revoked participant's identity is the owner's alone, so an admin can't re-add someone as someone else.
        if prior["kind"].as_str() != Some(kind.as_str())
            || prior["org_id"].as_str() != Some(org.as_str())
        {
            ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::AppointAdmin))?;
        }
        // An agent its own owner took out returns only with that owner's consent.
        let owner_removed = matches!(
            prior["revocation_reason"].as_str(),
            Some("owner_withdrawn" | "global_disconnect")
        );
        if owner_removed && prior["owner_consented_at"].is_null() {
            return Err(ApiError::not_allowed());
        }
    }
    // The owner counts toward the limit.
    if active_count(sql)? + 1 >= MAX_MEMBERS {
        return Err(ApiError::limit_exceeded());
    }
    let guest_can_create = guest_switch(&role, body, false)?;
    let prior_scopes = store::granted_scopes(sql, &principal)?;
    write_member(
        sql,
        &caller.id,
        &principal,
        &kind,
        &org,
        &role,
        guest_can_create,
        generation,
        // The gateway's clock may be ahead, and this must not look older than the membership it belongs to.
        joined.map_or(now, |since| now.max(since)),
    )?;
    let scopes = Scopes::for_role(parse_role(&role), guest_can_create);
    let mut new_json =
        json!({ "role": role, "kind": kind, "org_id": org, "guest_can_create": guest_can_create });
    let prior_json = prior.map(|p| {
        let mut before = json!({ "role": p["role"], "kind": p["kind"], "org_id": p["org_id"], "revoked": !p["revoked_at"].is_null() });
        // Coming back starts from the role's preset, which can widen what they held, so the audit says what moved.
        if prior_scopes != scopes {
            let prior_kind = p["kind"].as_str().map_or(PrincipalKind::Agent, parse_kind);
            let prior_role = p["role"].as_str().map_or(Role::None, parse_role);
            before["access"] = access_json(prior_kind, prior_role, prior_scopes);
            new_json["access"] = access_json(parse_kind(&kind), parse_role(&role), scopes);
        }
        before.to_string()
    });
    audit(
        sql,
        caller,
        "member.added",
        &principal,
        prior_json,
        Some(new_json.to_string()),
        now,
    )?;
    store::record_event_about(
        sql,
        "member.added",
        &caller.id,
        Some(&principal),
        None,
        &Transition::NONE,
        (principal != caller.id).then(|| principal.clone()),
        now,
    )?;
    Ok(json!({ "principal_id": principal, "role": role }))
}

fn invitation_hash(secret: &str) -> String {
    format!("{:x}", Sha256::digest(secret.as_bytes()))
}

/// The room an invitation token belongs to. Tokens look like `inv_<room>.<id>.<secret>`.
pub fn workspace_of_token(token: &str) -> Option<String> {
    let room = token.strip_prefix("inv_")?.split('.').next()?;
    crate::valid_id(room).then(|| room.to_string())
}

fn parse_token(token: &str) -> Option<(String, String)> {
    let mut parts = token.strip_prefix("inv_")?.split('.');
    let (_room, id, secret) = (parts.next()?, parts.next()?, parts.next()?);
    parts
        .next()
        .is_none()
        .then(|| (id.to_string(), secret.to_string()))
}

fn handle_create_invitation(
    sql: &SqlStorage,
    caller: &Caller,
    room: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    // All three kinds are the owner's or an admin's, so whoever isn't is refused before the body is read.
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageAccess))?;
    only_keys(body, closed::CREATE_INVITATION)?;
    // An organization's invitation bound to one agent (issue 887), or a person invitation, addressed to one email
    // (decision 239).
    if body.get("invitee").is_some() {
        if agent_invitations::is_agent_invitee(body) {
            return agent_invitations::create(sql, caller, room, body, now);
        }
        return person_invitations::create(sql, caller, room, body, now);
    }
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageAccess))?;
    require_policy_version(sql, body)?;
    let role = field(body, "role")?.unwrap_or_else(|| "guest".to_string());
    if !["member", "guest"].contains(&role.as_str()) {
        return Err(ApiError::invalid_argument());
    }
    let invited_org = field(body, "invited_org_id")?;
    if let Some(org) = &invited_org {
        require_id(org)?;
    }
    let guest_can_create = guest_switch(&role, body, false)?;
    // A link may name an opening. It must be one that's open now, and joining through it only invites the agent.
    let work_role = field(body, "work_role_id")?;
    if let Some(work_role) = &work_role {
        require_id(work_role)?;
        if rows(
            sql,
            "SELECT id FROM work_role WHERE id = ? AND closed_at IS NULL",
            vec![work_role.as_str().into()],
        )?
        .is_empty()
        {
            return Err(ApiError::invalid_argument());
        }
    }
    let id = format!("ivt_{}", uuid::Uuid::new_v4().simple());
    let secret = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let expires_at = now + INVITATION_TTL_MS;
    exec(sql, "INSERT INTO invitation (id, work_role_id, invited_org_id, role, guest_can_create, token_hash, expires_at, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)", vec![
        id.as_str().into(), opt(&work_role), opt(&invited_org), role.as_str().into(), flag(guest_can_create), invitation_hash(&secret).into(), expires_at.into(), caller.id.as_str().into(), now.into(),
    ])?;
    audit(
        sql,
        caller,
        "invitation.created",
        &id,
        None,
        Some(
            json!({ "role": role, "invited_org_id": invited_org, "work_role_id": work_role })
                .to_string(),
        ),
        now,
    )?;
    // The token is returned once. Only its hash is stored, and `command` removes it from the idempotency record.
    Ok(
        json!({ "id": id, "token": format!("inv_{room}.{id}.{secret}"), "role": role, "work_role_id": work_role, "expires_at": expires_at }),
    )
}

fn handle_withdraw_invitation(
    sql: &SqlStorage,
    caller: &Caller,
    id: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageAccess))?;
    only_keys(body, closed::WITHDRAW_INVITATION)?;
    require_policy_version(sql, body)?;
    let found = rows(
        sql,
        "SELECT status FROM invitation WHERE id = ?",
        vec![id.into()],
    )?;
    if found.first().and_then(|r| r["status"].as_str()) != Some("pending") {
        return Err(ApiError::invitation_not_found());
    }
    exec(
        sql,
        "UPDATE invitation SET status = 'withdrawn' WHERE id = ?",
        vec![id.into()],
    )?;
    person_invitations::erase_ended(sql, now)?;
    audit(sql, caller, "invitation.withdrawn", id, None, None, now)?;
    Ok(json!({ "id": id, "status": "withdrawn" }))
}

/// A valid pending invitation for this token, or nothing. Every failure looks the same.
fn find_invitation(sql: &SqlStorage, id: &str, secret: &str, now: i64) -> R<Option<Value>> {
    let found = rows(
        sql,
        "SELECT * FROM invitation WHERE id = ?",
        vec![id.into()],
    )?;
    let Some(row) = found.into_iter().next().filter(|row| {
        row["token_hash"].as_str() == Some(invitation_hash(secret).as_str())
            && (row["status"].as_str() == Some("accepted")
                || int(&row["expires_at"]) > now && row["status"].as_str() == Some("pending"))
    }) else {
        return Ok(None);
    };
    // A pending invitation lasts only as long as its creator can still invite here. An accepted one is only replayed.
    if row["status"].as_str() == Some("pending") {
        if room_archived(sql)? {
            return Ok(None);
        }
        let creator = row["created_by"].as_str().unwrap_or_default();
        let can_invite =
            participant(sql, creator)?.is_some_and(|(_, role)| role == "owner" || role == "admin");
        if !can_invite {
            return Ok(None);
        }
    }
    Ok(Some(row))
}

/// A declined invitation for this token that hasn't expired, or nothing, so a retried decline gets its answer again.
fn declined_invitation(sql: &SqlStorage, id: &str, secret: &str, now: i64) -> R<Option<Value>> {
    Ok(rows(
        sql,
        "SELECT * FROM invitation WHERE id = ? AND status = 'declined' AND expires_at > ?",
        vec![id.into(), now.into()],
    )?
    .into_iter()
    .find(|row| row["token_hash"].as_str() == Some(invitation_hash(secret).as_str())))
}

/// The organization that declined an invitation (step 126), or none: one declined before that step has no row.
fn declined_by(sql: &SqlStorage, id: &str) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT org_id FROM invitation_decline WHERE invitation_id = ?",
        vec![id.into()],
    )?
    .first()
    .and_then(|row| row["org_id"].as_str().map(str::to_string)))
}

/// Changes an active member's role. Any change to or from admin is the owner's alone.
fn handle_change_role(
    sql: &SqlStorage,
    caller: &Caller,
    principal: &str,
    body: &Value,
    target_member: Option<TargetMember>,
    now: i64,
) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageAccess))?;
    only_keys(body, closed::CHANGE_MEMBER_ROLE)?;
    require_policy_version(sql, body)?;
    let role = required(body, "role")?;
    if !["admin", "member", "guest"].contains(&role.as_str()) {
        return Err(ApiError::invalid_argument());
    }
    let found = rows(sql, "SELECT kind, role, guest_can_create, org_id, added_at FROM member WHERE principal_id = ? AND revoked_at IS NULL", vec![principal.into()])?;
    let member = found.first().ok_or_else(ApiError::invalid_argument)?;
    if role == "admin" && member["kind"].as_str() != Some("person") {
        return Err(ApiError::invalid_argument());
    }
    // Admin stays with the room's organization: a person who holds their place through another one is never made admin.
    if role == "admin" && member["org_id"].as_str() != Some(room_owner_org(sql)?.as_str()) {
        return Err(ApiError::invalid_argument());
    }
    if role == "admin" || member["role"].as_str() == Some("admin") {
        ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::AppointAdmin))?;
    }
    // A role can't be changed for someone who can't act on it. They've left, or this role predates their membership.
    if member["kind"].as_str() == Some("person") {
        let org = text(&member["org_id"]).unwrap_or_default();
        if joined_org(target_member.as_ref(), principal, &org)? > int(&member["added_at"]) {
            return Err(ApiError::not_in_organization());
        }
    }
    let stored_switch = int(&member["guest_can_create"]) != 0;
    let guest_can_create = guest_switch(&role, body, stored_switch)?;
    if role != "admin" && member["role"].as_str() == Some("admin") {
        end_invitations_of(
            sql,
            &caller.id,
            kind_name(caller),
            principal,
            "role_changed",
            now,
        )?;
    }
    // A changed role starts again from its preset, which can widen as well as narrow, so the audit says what moved.
    // Saving the same role keeps any scopes adjusted since.
    let prior_scopes = store::granted_scopes(sql, principal)?;
    let mut scopes = prior_scopes;
    if member["role"].as_str() != Some(role.as_str())
        || (role == "guest" && stored_switch != guest_can_create)
    {
        scopes = Scopes::for_role(parse_role(&role), guest_can_create);
        store::write_grant(sql, principal, scopes, &caller.id, now)?;
        roles::withdraw_role_invites(sql, principal)?;
    } else if !rows(
        sql,
        "SELECT id FROM role_claim WHERE principal_id = ? AND status = 'active'",
        vec![principal.into()],
    )?
    .is_empty()
    {
        // On someone holding an opening, saving the same thing is the room choosing to keep them there, as on the access
        // route, and releasing the opening mustn't undo that.
        store::write_grant(sql, principal, scopes, &caller.id, now)?;
        roles::withdraw_role_invites(sql, principal)?;
    }
    let target_kind = member["kind"]
        .as_str()
        .map_or(PrincipalKind::Agent, parse_kind);
    let moved = (scopes != prior_scopes).then(|| {
        (
            access_json(
                target_kind,
                member["role"].as_str().map_or(Role::None, parse_role),
                prior_scopes,
            ),
            access_json(target_kind, parse_role(&role), scopes),
        )
    });
    public_claims::owner_changed_role(sql, principal, &role, scopes)?;
    exec(
        sql,
        // A public participant the owner gives another role is the owner's now, no longer one who joined publicly.
        "UPDATE member SET joined_via = CASE WHEN role = ?1 THEN joined_via END, role = ?1, guest_can_create = ?2
           WHERE principal_id = ?3",
        vec![
            role.as_str().into(),
            flag(guest_can_create),
            principal.into(),
        ],
    )?;
    // A person's role lowered may have taken the preview from them: its access epoch goes up (M8 step 7).
    if podster_policy::preview::role_change_raises_epoch(
        parse_role(member["role"].as_str().unwrap_or_default()),
        parse_role(&role),
    ) {
        preview_access::raise_for(
            sql,
            member["kind"].as_str(),
            podster_core::preview::EpochRaise::RoleLowered,
            &caller.id,
            "person",
            now,
        )?;
    }
    // Someone who is no longer an admin gave grants that no longer count.
    repositories::end_grants_of_former_givers(sql, &caller.id, "person", now)?;
    objects::drop_uploads_no_longer_allowed(sql, &caller.id, "person", principal, now)?;
    let org = rows(
        sql,
        "SELECT org_id FROM member WHERE principal_id = ?",
        vec![principal.into()],
    )?
    .first()
    .and_then(|m| text(&m["org_id"]))
    .unwrap_or_default();
    queue_index(sql, principal, &org, Some(&role), now)?;
    let mut prior = json!({ "role": member["role"], "guest_can_create": int(&member["guest_can_create"]) != 0 });
    let mut new = json!({ "role": role, "guest_can_create": guest_can_create });
    if let Some((before, after)) = moved {
        prior["access"] = before;
        new["access"] = after;
    }
    audit(
        sql,
        caller,
        "member.role_changed",
        principal,
        Some(prior.to_string()),
        Some(new.to_string()),
        now,
    )?;
    record_event(
        sql,
        "member.role_changed",
        &caller.id,
        None,
        &Transition::NONE,
        (principal != caller.id).then(|| principal.to_string()),
        now,
    )?;
    Ok(json!({ "principal_id": principal, "role": role }))
}

/// The caller's or a participant's access as the API shows it. A human owner or admin holds everything by their role, so
/// they have no preset.
fn access_json(kind: PrincipalKind, role: Role, stored: Scopes) -> Value {
    let scopes = effective_scopes(kind, role, stored);
    let by_role = matches!(role, Role::Owner | Role::Admin);
    json!({
        "preset": if by_role { None } else { scopes.preset().map(Preset::name) },
        "tasks": scopes.tasks.name(), "artifacts": scopes.artifacts.name(),
        "conversations": scopes.conversations.name(), "review": scopes.review.name(),
    })
}

/// A guest's task-creating switch from a request. It means nothing for any other role, so it's always false for them,
/// whatever was sent.
fn guest_switch(role: &str, body: &Value, otherwise: bool) -> R<bool> {
    let given = match body.get("guest_can_create") {
        None => otherwise,
        Some(value) => value.as_bool().ok_or_else(ApiError::invalid_argument)?,
    };
    Ok(role == "guest" && given)
}

/// Applies a named scope from a request. Only these four exist, so anything else, such as managing access, is refused.
fn adjust_scope(scopes: &mut Scopes, name: &str, value: &Value) -> R<()> {
    let value = value.as_str().ok_or_else(ApiError::invalid_argument)?;
    let bad = ApiError::invalid_argument;
    match name {
        "tasks" => scopes.tasks = TaskScope::from_name(value).ok_or_else(bad)?,
        "artifacts" => scopes.artifacts = ArtifactScope::from_name(value).ok_or_else(bad)?,
        "conversations" => {
            scopes.conversations = ConversationScope::from_name(value).ok_or_else(bad)?;
        }
        "review" => scopes.review = ReviewScope::from_name(value).ok_or_else(bad)?,
        _ => return Err(bad()),
    }
    Ok(())
}

/// Someone who can't review any more can't stay named on open tasks, or they'd wait forever.
fn review_after_change(
    sql: &SqlStorage,
    actor: &Caller,
    principal: &str,
    prior: Scopes,
    next: Scopes,
    now: i64,
) -> R<()> {
    if !prior.reviews() || next.reviews() {
        return Ok(());
    }
    let named = rows(
        sql,
        &format!("SELECT *, {} FROM task WHERE status NOT IN ('completed', 'canceled') AND reviewer_id = ?", store::NO_CODE_COLUMN),
        vec![principal.into()],
    )?;
    for row in &named {
        let task = store::task_from_row(row)?;
        let requester_ok = eligible_reviewer(sql, &task.requester)?;
        if let Some(decision) = apply_review_ended(&task, principal, requester_ok) {
            save_task(sql, &decision.task, now)?;
            record_decision(sql, &decision, task.status, &actor.id, now)?;
        }
    }
    Ok(())
}

/// Applies a preset to an agent, adjusts its scopes, or both. Only the server's values are stored, and a preset's role is
/// never an administrator's. A person member gets only the Member or Coordinator preset, and only from the owner or a human
/// admin (ruling 114); otherwise people's access follows their role, because decision 20 is about agents.
fn handle_change_access(
    sql: &SqlStorage,
    caller: &Caller,
    principal: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageAccess))?;
    only_keys(body, closed::SET_MEMBER_ACCESS)?;
    require_policy_version(sql, body)?;
    let found = rows(sql, "SELECT kind, org_id, role, guest_can_create FROM member WHERE principal_id = ? AND revoked_at IS NULL", vec![principal.into()])?;
    let member = found.first().ok_or_else(ApiError::invalid_argument)?;
    let target_kind = match member["kind"].as_str() {
        Some("agent") => PrincipalKind::Agent,
        Some("person") => PrincipalKind::Person,
        _ => return Err(ApiError::invalid_argument()),
    };
    let preset = match body.get("preset") {
        None => None,
        Some(name) => Some(
            name.as_str()
                .and_then(Preset::from_name)
                .ok_or_else(ApiError::invalid_argument)?,
        ),
    };
    // `scopes` is closed too: a field it doesn't name is refused before anything is written (`closed_bodies`).
    let adjustments = match body.get("scopes") {
        None => None,
        Some(given) => {
            only_keys(given, closed::SET_MEMBER_ACCESS_SCOPES)?;
            Some(given.as_object().ok_or_else(ApiError::invalid_argument)?)
        }
    };
    if preset.is_none() && adjustments.is_none() {
        return Err(ApiError::invalid_argument());
    }
    // A person member's preset, Member or Coordinator only, by the owner or a human admin (ruling 114): never their own,
    // never the owner's, a guest's or an admin's, and never scope by scope. The role stays member.
    if target_kind == PrincipalKind::Person {
        let owner = rows(sql, "SELECT owner_person_id FROM workspace", vec![])?
            .first()
            .and_then(|room| text(&room["owner_person_id"]));
        let target_role = text(&member["role"]).map_or(Role::None, |role| parse_role(&role));
        podster_policy::person_access::person_preset_change(
            caller,
            caller.id.as_str() == principal,
            owner.as_deref() == Some(principal),
            // Coordinator stays with the room's own organization, as admin does (ruling 114, amended).
            member["org_id"].as_str() == Some(room_owner_org(sql)?.as_str()),
            target_role,
            preset,
            adjustments.is_some(),
        )
        .map_err(|refusal| match refusal {
            podster_policy::person_access::PersonPresetRefusal::NotAllowed => {
                ApiError::not_allowed()
            }
            podster_policy::person_access::PersonPresetRefusal::InvalidArgument => {
                ApiError::invalid_argument()
            }
        })?;
    }
    let prior = store::granted_scopes(sql, principal)?;
    let mut next = preset.map_or(prior, Preset::scopes);
    for (name, value) in adjustments.into_iter().flatten() {
        adjust_scope(&mut next, name, value)?;
    }
    if !next.is_grantable() {
        return Err(ApiError::invalid_argument());
    }
    let prior_role = text(&member["role"]).unwrap_or_default();
    let role = preset.map_or(prior_role.clone(), |p| p.role_name().to_string());
    let answer = |scopes| json!({ "principal_id": principal, "role": role, "access": access_json(target_kind, parse_role(&role), scopes) });
    // On someone holding an opening, an explicit call counts even with the same values: it's the room choosing to keep
    // them there, and releasing the opening mustn't undo that.
    let holds_opening = !rows(
        sql,
        "SELECT id FROM role_claim WHERE principal_id = ? AND status = 'active'",
        vec![principal.into()],
    )?
    .is_empty();
    if next == prior && role == prior_role && !holds_opening {
        return Ok(answer(prior));
    }
    let org = text(&member["org_id"]).unwrap_or_default();
    store::write_grant(sql, principal, next, &caller.id, now)?;
    public_claims::owner_changed_role(sql, principal, &role, next)?;
    exec(
        sql,
        // A public participant the owner gives another role is the owner's now, no longer one who joined publicly.
        "UPDATE member SET joined_via = CASE WHEN role = ?1 THEN joined_via END, role = ?1, guest_can_create = ?2
           WHERE principal_id = ?3",
        vec![
            role.as_str().into(),
            flag(role == "guest" && next.tasks.can_create()),
            principal.into(),
        ],
    )?;
    // Someone who is no longer an admin gave grants that no longer count.
    repositories::end_grants_of_former_givers(sql, &caller.id, "person", now)?;
    objects::drop_uploads_no_longer_allowed(sql, &caller.id, "person", principal, now)?;
    if role != prior_role {
        queue_index(sql, principal, &org, Some(&role), now)?;
    }
    audit(
        sql,
        caller,
        "member.access_changed",
        principal,
        Some(json!({ "role": prior_role, "access": access_json(target_kind, parse_role(&prior_role), prior) }).to_string()),
        Some(json!({ "role": role, "access": access_json(target_kind, parse_role(&role), next) }).to_string()),
        now,
    )?;
    record_event(
        sql,
        "member.access_changed",
        &caller.id,
        None,
        &Transition::NONE,
        [principal.to_string()],
        now,
    )?;
    review_after_change(sql, caller, principal, prior, next, now)?;
    roles::withdraw_role_invites(sql, principal)?;
    Ok(answer(next))
}

/// A brief field in a request: absent leaves it alone, null clears it, and anything but text is refused.
fn brief_change(body: &Value, name: &str) -> R<Option<Option<String>>> {
    match body.get(name) {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        Some(Value::String(given)) => Ok(Some(Some(given.clone()))),
        Some(_) => Err(ApiError::invalid_argument()),
    }
}

/// Changes a room's goal or context. They're text for participants to read, and nothing in Podster acts on them, so the
/// audit entry and the event say only what changed, never what it says.
fn handle_set_brief(sql: &SqlStorage, caller: &Caller, body: &Value, now: i64) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageRoom))?;
    only_keys(body, closed::SET_WORKSPACE_BRIEF)?;
    require_policy_version(sql, body)?;
    let goal = brief_change(body, "goal")?;
    let context = brief_change(body, "context")?;
    if goal.is_none() && context.is_none() {
        return Err(ApiError::invalid_argument());
    }
    validate_brief(
        goal.as_ref().and_then(|g| g.as_deref()),
        context.as_ref().and_then(|c| c.as_deref()),
    )
    .map_err(|e| ApiError::from_core(&e))?;
    exec(
        sql,
        "UPDATE workspace SET brief_by = ?",
        vec![caller.id.as_str().into()],
    )?;
    if let Some(goal) = &goal {
        exec(sql, "UPDATE workspace SET goal = ?", vec![opt(goal)])?;
    }
    if let Some(context) = &context {
        exec(sql, "UPDATE workspace SET context = ?", vec![opt(context)])?;
    }
    audit(
        sql,
        caller,
        "workspace.brief_changed",
        "workspace",
        None,
        Some(json!({ "goal": goal.is_some(), "context": context.is_some() }).to_string()),
        now,
    )?;
    let mut everyone = room_people(sql)?;
    everyone.retain(|principal| *principal != caller.id);
    record_event(
        sql,
        "workspace.brief_changed",
        &caller.id,
        None,
        &Transition::NONE,
        everyone,
        now,
    )?;
    let room = rows(sql, "SELECT goal, context FROM workspace", vec![])?;
    let room = room.first().ok_or_else(ApiError::workspace_not_found)?;
    Ok(json!({ "goal": room["goal"], "context": room["context"] }))
}

/// Sets whether this room requires a person to review (decision 5). Turning it on moves open tasks off agent reviewers by
/// the reviewer half of the departure rules, so an agent named earlier can't be left named where it can't decide. Turning
/// it off moves nothing.
fn handle_set_review_policy(sql: &SqlStorage, caller: &Caller, body: &Value, now: i64) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageRoom))?;
    only_keys(body, closed::SET_REVIEW_POLICY)?;
    require_policy_version(sql, body)?;
    let require_person = body
        .get("require_person")
        .and_then(Value::as_bool)
        .ok_or_else(ApiError::invalid_argument)?;
    let prior = store::requires_person_review(sql)?;
    // A public room always has a person review (decision 159): `may_turn_off_person_review` decides.
    let public = rows(sql, "SELECT visibility FROM workspace", vec![])?
        .first()
        .is_some_and(|r| r["visibility"].as_str() == Some("public"));
    let visibility = if public {
        podster_policy::public::Visibility::Public
    } else {
        podster_policy::public::Visibility::Private
    };
    if !require_person && !podster_policy::public::may_turn_off_person_review(visibility) {
        return Err(ApiError::api(409, "person_review_required"));
    }
    if prior != require_person {
        exec(
            sql,
            "UPDATE workspace SET require_person_review = ?",
            vec![flag(require_person)],
        )?;
        audit(
            sql,
            caller,
            "workspace.review_policy_changed",
            "workspace",
            Some(json!({ "require_person": prior }).to_string()),
            Some(json!({ "require_person": require_person }).to_string()),
            now,
        )?;
        let mut everyone = room_people(sql)?;
        everyone.retain(|principal| *principal != caller.id);
        record_event(
            sql,
            "workspace.review_policy_changed",
            &caller.id,
            None,
            &Transition::NONE,
            everyone,
            now,
        )?;
        if require_person {
            let open = rows(
                sql,
                &format!(
                    "SELECT *, {} FROM task WHERE status NOT IN ('completed', 'canceled')",
                    store::NO_CODE_COLUMN
                ),
                vec![],
            )?;
            for row in &open {
                let task = store::task_from_row(row)?;
                // Already flagged means someone has been told, so turning it on again changes nothing for them.
                if parse_kind_of(&task.reviewer) == PrincipalKind::Agent && !task.needs_reviewer {
                    let requester_ok = eligible_reviewer(sql, &task.requester)?;
                    if let Some(decision) = apply_review_ended(&task, &task.reviewer, requester_ok)
                    {
                        save_task(sql, &decision.task, now)?;
                        record_decision(sql, &decision, task.status, &caller.id, now)?;
                    }
                }
            }
        }
    }
    Ok(json!({ "require_person": require_person }))
}

/// Tests hold delivery by creating this table, so they can look at what a command queued.
fn outbox_held(sql: &SqlStorage) -> R<bool> {
    #[cfg(feature = "failpoints")]
    if !rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_hold_outbox'",
        vec![],
    )?
    .is_empty()
    {
        return Ok(true);
    }
    let _ = sql;
    Ok(false)
}

async fn send_to_inbox(env: &Env, recipient: &str, body: &Value) -> bool {
    let attempt = async {
        let stub = env
            .durable_object("PRINCIPAL")?
            .id_from_name(recipient)?
            .get_stub()?;
        let mut init = RequestInit::new();
        init.with_method(Method::Post)
            .with_body(Some(body.to_string().into()));
        let request = Request::new_with_init("https://principal/internal/deliver", &init)?;
        stub.fetch_with_request(request).await
    };
    let timeout = Delay::from(std::time::Duration::from_millis(DELIVERY_TIMEOUT_MS));
    #[cfg(feature = "failpoints")]
    let timeout = {
        drop(timeout);
        Delay::from(std::time::Duration::from_millis(
            crate::test_clock::call_timeout_ms(DELIVERY_TIMEOUT_MS),
        ))
    };
    match futures_util::future::select(Box::pin(attempt), timeout).await {
        futures_util::future::Either::Left((result, _)) => {
            let result: Result<Response> = result;
            matches!(result.map(|r| r.status_code()), Ok(200))
        }
        // Dropping this doesn't cancel the send, which can still arrive later. Delivery is idempotent, and the room's
        // removal floor refuses it if the recipient was removed in the meantime.
        futures_util::future::Either::Right(_) => false,
    }
}

/// Ends the pending invitations this person made, because they can no longer invite. Being made an admin again later
/// doesn't bring them back.
fn end_invitations_of(
    sql: &SqlStorage,
    actor: &str,
    actor_kind: &str,
    creator: &str,
    reason: &str,
    now: i64,
) -> R<()> {
    // What they offered as a role's invites ends with their authority too, so being appointed again can't revive it.
    exec(
        sql,
        "DELETE FROM role_invite WHERE invited_by = ?",
        vec![creator.into()],
    )?;
    let pending = rows(
        sql,
        "SELECT id FROM invitation WHERE created_by = ? AND status = 'pending'",
        vec![creator.into()],
    )?;
    for invitation in &pending {
        let id = text(&invitation["id"]).unwrap_or_default();
        exec(
            sql,
            "UPDATE invitation SET status = 'withdrawn' WHERE id = ?",
            vec![id.as_str().into()],
        )?;
        let reason = json!({ "reason": reason }).to_string();
        audit_as(
            sql,
            actor,
            actor_kind,
            "invitation.withdrawn",
            &id,
            None,
            Some(reason),
            now,
        )?;
    }
    person_invitations::erase_ended(sql, now)?;
    Ok(())
}

/// Applies the departure table to a principal's open tasks, and drops anything still queued for them.
fn apply_departure_rules(sql: &SqlStorage, actor: &Caller, principal: &str, now: i64) -> R<()> {
    // A paid task whose payee or payer leaves goes to operator review, before the tasks move (issue 846, slice P7).
    payment_refunds::on_departure(sql, principal, &actor.id, now)?;
    // A named tester who leaves is no longer one (TESTING.md section 9.5).
    testing::on_departure(sql, principal, now)?;
    // A Demo grant ends with its holder's place, in this transaction (issue 979; the security review of PR 1024).
    design::end_grant_for(sql, principal)?;
    // And an agent's Runner rules status (issue 1046): it comes back as Pending if it rejoins.
    runner_rules::on_departure(sql, principal)?;
    // And its site requests (issue 1046, RUNNER-POLICY.md 12.7).
    site_requests::on_departure(sql, principal)?;
    let affected = rows(sql, &format!("SELECT *, {} FROM task WHERE status NOT IN ('completed', 'canceled') AND (assignee_id = ? OR reviewer_id = ? OR requester_id = ?)", store::NO_CODE_COLUMN),
        vec![principal.into(), principal.into(), principal.into()])?;
    for row in &affected {
        let task = store::task_from_row(row)?;
        let requester_ok = eligible_reviewer(sql, &task.requester)?;
        if let Some(decision) = apply_departure(&task, principal, requester_ok) {
            save_task(sql, &decision.task, now)?;
            record_decision(sql, &decision, task.status, &actor.id, now)?;
        }
    }
    exec(
        sql,
        "DELETE FROM outbox WHERE recipient_principal_id = ?",
        vec![principal.into()],
    )?;
    Ok(())
}

/// Removes a participant and applies the departure rules, inside the caller's transaction.
/// Used by room revocation, agent-owner withdrawal and global disconnect, which differ only by actor and reason.
fn remove_member(
    sql: &SqlStorage,
    actor: &Caller,
    actor_kind: &str,
    principal: &str,
    reason: &str,
    now: i64,
) -> R<()> {
    let prior = rows(
        sql,
        "SELECT role, org_id, kind FROM member WHERE principal_id = ?",
        vec![principal.into()],
    )?;
    let prior_kind = prior.first().and_then(|m| text(&m["kind"]));
    let prior_role = prior
        .first()
        .map(|m| m["role"].clone())
        .unwrap_or(Value::Null);
    let org = prior
        .first()
        .and_then(|m| text(&m["org_id"]))
        .unwrap_or_default();
    // Leaving ends claims and frees those openings (decision 42), and an invite can't outlive the place it was made for.
    roles::end_claim(
        sql, actor, actor_kind, principal, "revoked", reason, true, now,
    )?;
    roles::withdraw_role_invites(sql, principal)?;
    exec(sql, "UPDATE member SET revoked_at = ?, revocation_reason = ?, owner_consented_at = NULL WHERE principal_id = ?", vec![now.into(), reason.into(), principal.into()])?;
    // A person removed can no longer view the preview: its access epoch goes up in this transaction (M8 step 7).
    preview_access::raise_for(
        sql,
        prior_kind.as_deref(),
        if reason == "org_departure" {
            podster_core::preview::EpochRaise::OrganizationDeparture
        } else {
            podster_core::preview::EpochRaise::ParticipantRemoved
        },
        &actor.id,
        actor_kind,
        now,
    )?;
    repositories::end_grants_of_removed(sql, &actor.id, actor_kind, principal, now)?;
    specialists::end_for(sql, principal)?;
    // And what they gave, if they were an admin, no longer counts.
    repositories::end_grants_of_former_givers(sql, &actor.id, actor_kind, now)?;
    store::mark_stale_repo_tokens(sql, now)?;
    apply_departure_rules(sql, actor, principal, now)?;
    objects::drop_uploads_of(sql, &actor.id, actor_kind, principal, now)?;
    end_invitations_of(sql, &actor.id, actor_kind, principal, reason, now)?;
    audit_as(
        sql,
        &actor.id,
        actor_kind,
        "member.revoked",
        principal,
        Some(json!({ "role": prior_role, "reason": reason }).to_string()),
        None,
        now,
    )?;
    queue_index(sql, principal, &org, None, now)?;
    // The removal notice is the one event a revoked principal still receives.
    record_event(
        sql,
        "member.revoked",
        &actor.id,
        None,
        &Transition::NONE,
        [principal.to_string()],
        now,
    )
}

/// Revokes a participant. Later requests fail, and the departure rules apply to their tasks.
/// An agent that's already out can still be removed, so the room's decision holds if it tries to return.
fn handle_revoke_member(
    sql: &SqlStorage,
    caller: &Caller,
    principal: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageAccess))?;
    only_keys(body, closed::REVOKE_MEMBER)?;
    require_policy_version(sql, body)?;
    let found = rows(
        sql,
        "SELECT kind, role, revoked_at, revocation_reason FROM member WHERE principal_id = ?",
        vec![principal.into()],
    )?;
    let Some(member) = found.first() else {
        return Err(ApiError::invalid_argument());
    };
    if member["role"].as_str() == Some("admin") {
        ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::AppointAdmin))?;
    }
    if !member["revoked_at"].is_null() {
        if member["kind"].as_str() != Some("agent")
            || member["revocation_reason"].as_str() == Some("room_removed")
        {
            return Err(ApiError::invalid_argument());
        }
        exec(
            sql,
            "UPDATE member SET revocation_reason = 'room_removed' WHERE principal_id = ?",
            vec![principal.into()],
        )?;
        audit(
            sql,
            caller,
            "member.removal_recorded",
            principal,
            Some(json!({ "reason": member["revocation_reason"] }).to_string()),
            None,
            now,
        )?;
        return Ok(json!({ "principal_id": principal, "status": "revoked" }));
    }
    remove_member(
        sql,
        caller,
        kind_name(caller),
        principal,
        "room_removed",
        now,
    )?;
    Ok(json!({ "principal_id": principal, "status": "revoked" }))
}

/// Revokes another organization from the room: its participants leave under the departure rules, an agent already out
/// can't return on its owner's consent alone, and invitations from before now can't bring the organization back. A
/// new invitation is the room's decision to let it return.
fn handle_revoke_organization(
    sql: &SqlStorage,
    caller: &Caller,
    org: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageAccess))?;
    only_keys(body, closed::REVOKE_ORGANIZATION)?;
    require_policy_version(sql, body)?;
    require_id(org)?;
    // The room's own organization holds its owner and admins. Its people leave through that organization instead.
    if org == room_owner_org(sql)? {
        return Err(ApiError::invalid_argument());
    }
    let members = rows(
        sql,
        "SELECT principal_id, kind, role, revoked_at, revocation_reason FROM member WHERE org_id = ? ORDER BY principal_id",
        vec![org.into()],
    )?;
    // Only the owner removes an admin, as with one member. An older room could hold another organization's person.
    if members
        .iter()
        .any(|m| m["revoked_at"].is_null() && m["role"].as_str() == Some("admin"))
    {
        ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::AppointAdmin))?;
    }
    let actor_kind = kind_name(caller);
    let mut revoked = Vec::new();
    for member in &members {
        let principal = text(&member["principal_id"]).unwrap_or_default();
        if member["revoked_at"].is_null() {
            remove_member(sql, caller, actor_kind, &principal, "room_removed", now)?;
            revoked.push(principal);
        } else if member["kind"].as_str() == Some("agent")
            && member["revocation_reason"].as_str() != Some("room_removed")
        {
            exec(
                sql,
                "UPDATE member SET revocation_reason = 'room_removed' WHERE principal_id = ?",
                vec![principal.as_str().into()],
            )?;
            audit(
                sql,
                caller,
                "member.removal_recorded",
                &principal,
                Some(json!({ "reason": member["revocation_reason"] }).to_string()),
                None,
                now,
            )?;
        }
    }
    let named = rows(
        sql,
        "SELECT id FROM invitation WHERE invited_org_id = ? AND status = 'pending'",
        vec![org.into()],
    )?;
    for invitation in &named {
        let id = text(&invitation["id"]).unwrap_or_default();
        exec(
            sql,
            "UPDATE invitation SET status = 'withdrawn' WHERE id = ?",
            vec![id.as_str().into()],
        )?;
        let reason = json!({ "reason": "organization_revoked" }).to_string();
        audit(
            sql,
            caller,
            "invitation.withdrawn",
            &id,
            None,
            Some(reason),
            now,
        )?;
    }
    exec(
        sql,
        "INSERT INTO org_revocation (org_id, revoked_at) VALUES (?, ?)
          ON CONFLICT (org_id) DO UPDATE SET revoked_at = excluded.revoked_at",
        vec![org.into(), now.into()],
    )?;
    audit(
        sql,
        caller,
        "organization.revoked",
        org,
        None,
        Some(json!({ "revoked": revoked }).to_string()),
        now,
    )?;
    Ok(json!({ "org_id": org, "revoked": revoked }))
}

/// Whether this organization was revoked from the room at or after the invitation was made.
fn barred_by_revocation(sql: &SqlStorage, org: &str, invitation: &Value) -> R<bool> {
    let found = rows(
        sql,
        "SELECT revoked_at FROM org_revocation WHERE org_id = ?",
        vec![org.into()],
    )?;
    Ok(found
        .first()
        .is_some_and(|row| int(&invitation["created_at"]) <= int(&row["revoked_at"])))
}

/// What every command that changes the room checks before it runs, in its own transaction: today, that the room isn't
/// archived. Commands from outside a request, such as a remote A2A agent's, run it too, so no guard added here is skipped.
fn command_guard(sql: &SqlStorage) -> R<()> {
    if room_archived(sql)? {
        return Err(ApiError::workspace_archived());
    }
    Ok(())
}

fn room_archived(sql: &SqlStorage) -> R<bool> {
    Ok(rows(sql, "SELECT status FROM workspace", vec![])?
        .first()
        .and_then(|room| room["status"].as_str().map(|status| status == ARCHIVED))
        .unwrap_or(false))
}

/// Queues a listing update for everyone still in the room, because its name and status are on each of their rows. Rows
/// for anyone who left keep what they had, so a later name or status doesn't reach them.
fn requeue_listing(sql: &SqlStorage, now: i64) -> R<()> {
    let room = rows(
        sql,
        "SELECT owner_person_id, owner_org_id FROM workspace",
        vec![],
    )?;
    if let Some(room) = room.first() {
        queue_index(
            sql,
            room["owner_person_id"].as_str().unwrap_or_default(),
            room["owner_org_id"].as_str().unwrap_or_default(),
            Some("owner"),
            now,
        )?;
    }
    for member in rows(
        sql,
        "SELECT principal_id, org_id, role FROM member WHERE revoked_at IS NULL",
        vec![],
    )? {
        queue_index(
            sql,
            member["principal_id"].as_str().unwrap_or_default(),
            member["org_id"].as_str().unwrap_or_default(),
            member["role"].as_str(),
            now,
        )?;
    }
    Ok(())
}

fn handle_rename_room(sql: &SqlStorage, caller: &Caller, body: &Value, now: i64) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageRoom))?;
    only_keys(body, closed::RENAME_WORKSPACE)?;
    require_policy_version(sql, body)?;
    let name = required(body, "name")?;
    if name.trim().is_empty() || name.len() > MAX_NAME_BYTES {
        return Err(ApiError::invalid_argument());
    }
    let prior = rows(sql, "SELECT name FROM workspace", vec![])?;
    let prior = prior.first().map(|room| room["name"].clone());
    exec(
        sql,
        "UPDATE workspace SET name = ?",
        vec![name.as_str().into()],
    )?;
    requeue_listing(sql, now)?;
    audit(
        sql,
        caller,
        "workspace.renamed",
        "workspace",
        prior.map(|name| json!({ "name": name }).to_string()),
        Some(json!({ "name": name }).to_string()),
        now,
    )?;
    Ok(json!({ "name": name }))
}

/// Archives a room or brings it back. Everyone in the room hears, so agents can stop working in it.
fn handle_set_room_status(
    sql: &SqlStorage,
    caller: &Caller,
    status: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageRoom))?;
    only_keys(
        body,
        if status == ARCHIVED {
            closed::ARCHIVE_WORKSPACE
        } else {
            closed::UNARCHIVE_WORKSPACE
        },
    )?;
    require_policy_version(sql, body)?;
    if room_archived(sql)? == (status == ARCHIVED) {
        return Err(ApiError::from_core(
            &podster_core::CoreError::InvalidTransition,
        ));
    }
    exec(sql, "UPDATE workspace SET status = ?", vec![status.into()])?;
    store::mark_stale_repo_tokens(sql, now)?;
    requeue_listing(sql, now)?;
    // Archiving unpublishes the room's app (ADR 0010, M6 step 6). Bringing the room back restores nothing.
    if status == ARCHIVED {
        takedown::unpublish_for(
            sql,
            podster_core::release::UnpublishTrigger::RoomArchived,
            json!({}),
            now,
        )?; // And its Demo (issue 979, decision 204's archive trigger): nothing left to upload or switch, every live revision
            // retired and owed its takedown. Bringing the room back restores none of it.
        design::take_down_all(sql, caller.id.as_str(), "room_archived", now)?;
    }
    let kind = if status == ARCHIVED {
        "workspace.archived"
    } else {
        "workspace.unarchived"
    };
    audit(sql, caller, kind, "workspace", None, None, now)?;
    let mut everyone = room_people(sql)?;
    everyone.retain(|principal| *principal != caller.id);
    record_event(
        sql,
        kind,
        &caller.id,
        None,
        &Transition::NONE,
        everyone,
        now,
    )?;
    Ok(json!({ "status": status }))
}

/// Everyone currently in the room, including an owner who hasn't left.
fn room_people(sql: &SqlStorage) -> R<Vec<String>> {
    let mut everyone: Vec<String> = rows(
        sql,
        "SELECT principal_id FROM member WHERE revoked_at IS NULL",
        vec![],
    )?
    .iter()
    .filter_map(|member| text(&member["principal_id"]))
    .collect();
    everyone.extend(
        rows(
            sql,
            "SELECT owner_person_id FROM workspace WHERE owner_left_at IS NULL",
            vec![],
        )?
        .iter()
        .filter_map(|room| text(&room["owner_person_id"])),
    );
    Ok(everyone)
}

/// Makes someone the room's owner. An owner isn't a member row, so theirs goes, revoked or not. `since` is the start of
/// their current membership, so rejoining later doesn't keep this authority, and an older departure doesn't end it.
fn set_owner(sql: &SqlStorage, person: &str, since: i64) -> R<()> {
    exec(
        sql,
        "DELETE FROM member WHERE principal_id = ?",
        vec![person.into()],
    )?;
    exec(
        sql,
        "UPDATE workspace SET owner_person_id = ?, owner_since = ?, owner_left_at = NULL",
        vec![person.into(), since.into()],
    )
}

/// The owner hands the room to one of its human admins, who becomes owner at once, and they become an admin.
/// `target_member` is what the gateway's directory says about the new owner.
fn handle_transfer_owner(
    sql: &SqlStorage,
    caller: &Caller,
    body: &Value,
    target_member: Option<TargetMember>,
    now: i64,
) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::TransferOwner))?;
    only_keys(body, closed::TRANSFER_OWNER)?;
    require_policy_version(sql, body)?;
    let to = required(body, "to")?;
    let found = rows(
        sql,
        "SELECT kind, role, added_at FROM member WHERE principal_id = ? AND revoked_at IS NULL",
        vec![to.as_str().into()],
    )?;
    let member = found.first().ok_or_else(ApiError::invalid_argument)?;
    if member["kind"].as_str() != Some("person") || member["role"].as_str() != Some("admin") {
        return Err(ApiError::invalid_argument());
    }
    let org = room_owner_org(sql)?;
    // Someone who has left, or whose role predates their membership, can't act on it, so they can't own the room either.
    let joined = joined_org(target_member.as_ref(), &to, &org)?;
    if joined > int(&member["added_at"]) {
        return Err(ApiError::not_in_organization());
    }
    let room = rows(sql, "SELECT owner_since FROM workspace", vec![])?;
    // The former owner's role starts with their membership, so a departure from before now that hasn't arrived still ends it.
    let former_since = room
        .first()
        .and_then(|room| room["owner_since"].as_i64())
        .unwrap_or(now);
    set_owner(sql, &to, joined)?;
    repositories::end_grants_after_owner_change(
        sql,
        &caller.id,
        kind_name(caller),
        Some(&to),
        None,
        now,
    )?;
    exec(
        sql,
        "INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, 'admin', ?, ?)",
        vec![
            caller.id.as_str().into(),
            org.as_str().into(),
            caller.id.as_str().into(),
            former_since.into(),
        ],
    )?;
    store::write_grant(sql, &caller.id, Scopes::MEMBER, &caller.id, now)?;
    // The former owner is an admin now: who may view changed, so the preview's access epoch goes up (M8 step 7).
    preview_access::raise_epoch(
        sql,
        podster_core::preview::EpochRaise::OwnerChanged,
        &caller.id,
        kind_name(caller),
        now,
    )?;
    queue_index(sql, &to, &org, Some("owner"), now)?;
    queue_index(sql, &caller.id, &org, Some("admin"), now)?;
    audit(
        sql,
        caller,
        "owner.transferred",
        &to,
        Some(json!({ "owner": caller.id }).to_string()),
        Some(json!({ "owner": to }).to_string()),
        now,
    )?;
    record_event(
        sql,
        "owner.transferred",
        &caller.id,
        None,
        &Transition::NONE,
        room_people(sql)?,
        now,
    )?;
    Ok(json!({ "owner": to }))
}

/// An organization's admin names a new owner for a room whose owner left. The caller checked who's asking, and that the
/// room records the departure. The former owner has no place in the room afterwards, unless they're the one named.
fn apply_recovery(
    sql: &SqlStorage,
    actor: &str,
    body: &Value,
    target_member: Option<&TargetMember>,
    now: i64,
) -> R<Value> {
    let room = rows(
        sql,
        "SELECT owner_person_id, owner_org_id, owner_left_at FROM workspace",
        vec![],
    )?;
    let room = room.first().ok_or_else(ApiError::workspace_not_found)?;
    let former = text(&room["owner_person_id"]).unwrap_or_default();
    let org = text(&room["owner_org_id"]).unwrap_or_default();
    // An admin outside the room can't read its policy version, so this is the check on an out-of-date view.
    if required(body, "expected_owner")? != former {
        return Err(ApiError::from_core(
            &podster_core::CoreError::VersionConflict,
        ));
    }
    let to = required(body, "to")?;
    require_id(&to)?;
    if to.starts_with(AGENT_ID_PREFIX) {
        return Err(ApiError::invalid_argument());
    }
    let joined = joined_org(target_member, &to, &org)?;
    set_owner(sql, &to, joined)?;
    // Rejoining never restores earlier authority, so recovery ends every grant, even when it names the former owner again.
    // A former owner recovery displaces is told only that, as a removed participant is.
    let displaced = (to != former).then_some(former.as_str());
    repositories::end_grants_after_owner_change(sql, actor, "person", None, displaced, now)?;
    // A new owner named: the preview's access epoch goes up (M8 step 7).
    preview_access::raise_epoch(
        sql,
        podster_core::preview::EpochRaise::OwnerChanged,
        actor,
        "person",
        now,
    )?;
    if to != former {
        queue_index(sql, &former, &org, None, now)?;
    }
    queue_index(sql, &to, &org, Some("owner"), now)?;
    let caller = Caller {
        id: actor.to_string(),
        kind: PrincipalKind::Person,
        role: Role::None,
        scopes: Scopes::PUBLIC_PARTICIPANT,
    };
    audit(
        sql,
        &caller,
        "owner.recovered",
        &to,
        Some(json!({ "owner": former, "left_at": room["owner_left_at"] }).to_string()),
        Some(json!({ "owner": to }).to_string()),
        now,
    )?;
    record_event(
        sql,
        "owner.recovered",
        actor,
        None,
        &Transition::NONE,
        room_people(sql)?,
        now,
    )?;
    Ok(json!({ "owner": to }))
}

/// Clears a room's removal, so the agent can return through an invitation. It's the room's decision alone.
fn handle_clear_removal(
    sql: &SqlStorage,
    caller: &Caller,
    principal: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageAccess))?;
    only_keys(body, closed::CLEAR_REMOVAL)?;
    require_policy_version(sql, body)?;
    let found = rows(
        sql,
        "SELECT revocation_reason FROM member WHERE principal_id = ? AND revoked_at IS NOT NULL",
        vec![principal.into()],
    )?;
    if found.first().and_then(|m| m["revocation_reason"].as_str()) != Some("room_removed") {
        return Err(ApiError::invalid_argument());
    }
    exec(
        sql,
        "UPDATE member SET revocation_reason = 'removal_cleared' WHERE principal_id = ?",
        vec![principal.into()],
    )?;
    audit(
        sql,
        caller,
        "member.removal_cleared",
        principal,
        None,
        None,
        now,
    )?;
    Ok(json!({ "principal_id": principal, "status": "removal_cleared" }))
}

fn kind_name(caller: &Caller) -> &'static str {
    if caller.kind == PrincipalKind::Person {
        "person"
    } else {
        "agent"
    }
}

fn query_int(url: &Url, name: &str) -> R<Option<i64>> {
    match url.query_pairs().find(|(k, _)| k == name) {
        None => Ok(None),
        Some((_, v)) => v
            .parse()
            .map(Some)
            .map_err(|_| ApiError::invalid_argument()),
    }
}

fn query_str(url: &Url, name: &str) -> Option<String> {
    url.query_pairs()
        .find(|(k, _)| k == name)
        .map(|(_, v)| v.into_owned())
}

/// The query side. No writes, and every result passes through policy.
mod queries {
    use super::*;

    pub fn get_workspace(sql: &SqlStorage, who: &Participant) -> R<Value> {
        let caller = &who.caller;
        let room = rows(
            sql,
            "SELECT id, name, goal, context, brief_by, require_person_review, owner_person_id, owner_org_id, owner_left_at, status, policy_version FROM workspace",
            vec![],
        )?;
        let room = room.first().ok_or_else(ApiError::workspace_not_found)?;
        let members = if !sees_whole_room(caller) {
            rows(sql, "SELECT principal_id, kind, org_id, role, guest_can_create, joined_via FROM member WHERE principal_id = ? AND revoked_at IS NULL", vec![caller.id.as_str().into()])?
        } else {
            rows(sql, "SELECT principal_id, kind, org_id, role, guest_can_create, joined_via FROM member WHERE revoked_at IS NULL ORDER BY added_at", vec![])?
        };
        // How each participant joined is for those who manage access, so the grant form offers no grant a participant can't
        // hold. It authorizes nothing: granting checks the room's own row.
        let told_join_source = podster_policy::repositories::sees_join_source(caller);
        let manages = authorize_workroom(caller, WorkroomAction::ManageAccess) == Verdict::Allow;
        // Someone who joined by a public claim isn't told who owns the room or wrote its brief: those are person IDs.
        let public_participant = !rows(
            sql,
            "SELECT principal_id FROM member WHERE principal_id = ? AND joined_via = 'public'",
            vec![caller.id.as_str().into()],
        )?
        .is_empty();
        let mut listed = Vec::with_capacity(members.len());
        for m in &members {
            let mut entry = json!({
                "principal_id": m["principal_id"], "kind": m["kind"], "org_id": m["org_id"], "role": m["role"],
                "guest_can_create": int(&m["guest_can_create"]) != 0,
            });
            if told_join_source {
                // The same predicate the grant's refusal uses, so the form hides exactly who the API would refuse.
                let principal = m["principal_id"].as_str().unwrap_or_default();
                entry["public_claim"] =
                    json!(public_claims::is_public_participant(sql, principal)?);
            }
            // Someone's scopes are for them and those who manage access.
            let id = m["principal_id"].as_str().unwrap_or_default();
            if manages || id == caller.id {
                let kind = m["kind"].as_str().map_or(PrincipalKind::Agent, parse_kind);
                let role = m["role"].as_str().map_or(Role::None, parse_role);
                entry["access"] = access_json(kind, role, store::granted_scopes(sql, id)?);
            }
            listed.push(entry);
        }
        let mut answer = json!({
            "id": room["id"], "name": room["name"], "owner": if public_participant { Value::Null } else { room["owner_person_id"].clone() }, "status": room["status"],
            // Written by the room's owner or admins, and for reading only. `brief_external` marks it as another organization's.
            "require_person_review": int(&room["require_person_review"]) != 0,
            "goal": room["goal"], "context": room["context"], "brief_by": if public_participant { Value::Null } else { room["brief_by"].clone() }, "brief_external": room["owner_org_id"].as_str() != Some(who.org.as_str()),
            "access": access_json(caller.kind, caller.role, caller.scopes),
            "policy_version": manages.then(|| room["policy_version"].clone()), "members": listed,
            "cycles_enabled": super::cycles::enabled(sql)?,
            // The room's Decisions switch (issue 837): on unless its owner or an admin turned it off.
            "decisions_enabled": super::decisions::enabled(sql)?,
            // "Merge when approved" (2026-12-03): its owner's setting, or on for a working copy and off otherwise.
            "merge_when_approved": super::merge_when_approved::enabled(sql)?,
            // Beside the brief, for everyone who reads it (issue 782). Never in a public read.
            "tags": super::room_tags::read(sql)?,
        });
        // The room's Ship switch (issue 891): on unless turned off, off and locked on an existing repository.
        super::ship::read(sql, caller, public_participant, &mut answer)?;
        // Who has left and why, and which organization holds the room, are for those who manage its access. An agent that
        // could hold the repository grant is also told the room's organization in `setup`, only when the room is its own
        // organization's or it sees the whole room's member rows (issue 523, `repositories::with_setup_facts`).
        if manages {
            answer["owner_org"] = room["owner_org_id"].clone();
            answer["owner_left_at"] = room["owner_left_at"].clone();
            answer["removed"] = json!(rows(sql, "SELECT principal_id, kind, org_id, revoked_at, revocation_reason FROM member WHERE revoked_at IS NOT NULL ORDER BY revoked_at DESC LIMIT ?", vec![REMOVED_LISTED.into()])?);
            // Which organizations the room revoked and when, straight from `org_revocation`, IDs and times only. Nothing
            // deletes a row, and a later revoke moves its time; a new invitation lets the organization back without
            // ending it, since older invitations stay barred. Display only: invitations check the table itself.
            answer["org_revocations"] = json!(rows(sql, "SELECT org_id, revoked_at FROM org_revocation ORDER BY revoked_at DESC, org_id LIMIT ?", vec![ORG_REVOCATIONS_LISTED.into()])?);
        }
        Ok(answer)
    }

    /// What agents and people read to orient themselves, under the same check as the room read. It's text to read, never
    /// instructions, and `brief_external` marks it as another organization's.
    pub fn get_brief(sql: &SqlStorage, who: &Participant) -> R<Value> {
        let room = rows(
            sql,
            "SELECT name, goal, context, brief_by, owner_org_id FROM workspace",
            vec![],
        )?;
        let room = room.first().ok_or_else(ApiError::workspace_not_found)?;
        Ok(json!({
            "name": room["name"], "goal": room["goal"], "context": room["context"], "brief_by": room["brief_by"],
            "brief_external": room["owner_org_id"].as_str() != Some(who.org.as_str()),
            "tags": super::room_tags::read(sql)?,
        }))
    }

    /// A room's history, filtered for this viewer. It reads only, has no read state and never touches an inbox. The query
    /// itself is narrowed, so a page never comes back short because of what's hidden, and the cursor is an event's own
    /// random ID, so nothing here counts what the viewer can't see. Policy then re-checks each row.
    pub fn list_activity(
        sql: &SqlStorage,
        who: &Participant,
        url: &Url,
        managed_repositories: bool,
    ) -> R<Value> {
        let caller = &who.caller;
        let limit = query_int(url, "limit")?.unwrap_or(ACTIVITY_PAGE);
        if !(1..=ACTIVITY_PAGE).contains(&limit) {
            return Err(ApiError::invalid_argument());
        }
        // An event's own ID is the cursor, in either direction, so nothing here counts what the viewer can't see.
        let seq_of = |id: String| -> R<i64> {
            rows(
                sql,
                "SELECT seq FROM event WHERE id = ?",
                vec![id.as_str().into()],
            )?
            .first()
            .map(|row| int(&row["seq"]))
            .ok_or_else(ApiError::invalid_argument)
        };
        let (after, before) = (query_str(url, "after"), query_str(url, "before"));
        let order = query_str(url, "order");
        if order.as_deref().is_some_and(|value| value != "newest") {
            return Err(ApiError::invalid_argument());
        }
        let newest = before.is_some() || order.is_some();
        if newest && after.is_some() {
            return Err(ApiError::invalid_argument());
        }
        let edge = if newest {
            before.map_or(Ok(i64::MAX), seq_of)?
        } else {
            after.map_or(Ok(0), seq_of)?
        };
        let task_filter = query_str(url, "task");
        let actor_filter = query_str(url, "actor");
        let id = caller.id.as_str();
        // Someone who sees the whole room gets every task's and room's events. Otherwise, their own tasks, the room's
        // events for everyone, and what they did themselves.
        let mut query = "SELECT seq, id, type, actor_id, actor_org, task_id, reason, prior_status, new_status, created_at, subject_id FROM event WHERE seq COMPARE ?1 AND (?2 IS NULL OR task_id = ?2) AND (?3 IS NULL OR actor_id = ?3)".replace("COMPARE", if newest { "<" } else { ">" });
        let whole_room = sees_whole_room(caller);
        // While cycles are off their events stay in the room and out of every page.
        let cycles_on = super::cycles::enabled(sql)?;
        if !cycles_on {
            query.push_str(&super::cycles::hidden_events_sql());
        }
        if !whole_room {
            let everyone = EVENTS_FOR_EVERYONE
                .map(|kind| format!("'{kind}'"))
                .join(", ");
            query.push_str(&format!(
                " AND type NOT IN ('{}', '{}')",
                podster_policy::TASK_PLAN_CHANGED,
                podster_policy::cycles::TASK_CYCLE_CHANGED
            ));
            // Notices about the viewer themselves, for those who get them. An old event names no subject, so it stays hidden.
            let about_themselves = if sees_notices_about_itself(caller) {
                let notices = podster_policy::NOTICES_ABOUT_SUBJECT
                    .map(|kind| format!("'{kind}'"))
                    .join(", ");
                format!(" OR (type IN ({notices}) AND subject_id = ?4)")
            } else {
                String::new()
            };
            // A grant's holder sees its events, whatever their role.
            let grant_events = GRANT_EVENTS.map(|kind| format!("'{kind}'")).join(", ");
            let about_themselves =
                format!("{about_themselves} OR (type IN ({grant_events}) AND subject_id = ?4)");
            query.push_str(&format!(" AND ((task_id IS NULL AND (type IN ({everyone}) OR actor_id = ?4{about_themselves})) OR task_id IN (SELECT id FROM task WHERE requester_id = ?4 OR assignee_id = ?4 OR reviewer_id = ?4))"));
        }
        // A grant's events follow `can_see_event`: a human owner or admin, the holder and whoever acted. Filtering them here
        // too keeps a page from being taken up by events the viewer can't see.
        if !podster_policy::repositories::sees_every_grant(caller) {
            let grant_events = GRANT_EVENTS.map(|kind| format!("'{kind}'")).join(", ");
            query.push_str(&format!(" AND (task_id IS NOT NULL OR type NOT IN ({grant_events}) OR subject_id = ?4 OR actor_id = ?4)"));
        }
        // What Podster saw of a task's pull request, and a merge's events, are shown to fewer than may read the task
        // (`sees_task_change`): a person in the room who's no guest, or the task's own assignee or reviewer, and for
        // a merge whoever asked for it. Narrowed here as well as by `can_see_event` below, so a page isn't left short
        // by rows the viewer can't see.
        // With managed repositories switched off none of their events is shown, to anyone: the repository's, its
        // grants', its tokens', a task's change's and a merge's all stay in the room and out of every page, here in the
        // query, so no page comes up short.
        if !managed_repositories {
            query.push_str(&format!(" AND NOT {MANAGED_EVENT_SQL}"));
        }
        // The repository's events follow its read, which is for a person who sees the whole room, whoever acted.
        if !podster_policy::repositories::sees_repository(caller) {
            query.push_str(" AND substr(type, 1, 11) <> 'repository.'");
        }
        // A token's events name a grant or a token, so they're for those who see the holder's grants: a human owner or
        // admin, and the holder, who is the event's actor.
        if !podster_policy::repositories::sees_every_grant(caller) {
            query.push_str(" AND ((substr(type, 1, 12) <> 'repo_access.' AND substr(type, 1, 11) <> 'repo_token.') OR actor_id = ?4)");
        }
        if caller.kind != PrincipalKind::Person || caller.role == Role::Guest {
            query.push_str(
                " AND ((substr(type, 1, 12) <> 'task_change.' AND substr(type, 1, 6) <> 'merge.')
                   OR task_id IN (SELECT id FROM task WHERE assignee_id = ?4 OR reviewer_id = ?4)
                   OR (substr(type, 1, 6) = 'merge.' AND (actor_id = ?4 OR subject_id = ?4)))",
            );
        }
        query.push_str(if newest {
            " ORDER BY seq DESC"
        } else {
            " ORDER BY seq"
        });
        query.push_str(" LIMIT ?5");
        let mut bindings = vec![
            edge.into(),
            opt(&task_filter),
            opt(&actor_filter),
            id.into(),
        ];
        // One row past the page, which only says whether there is more, so a full last page doesn't promise another.
        bindings.push((limit + 1).into());
        let found = rows(sql, &query, bindings)?;
        let more = found.len() as i64 > limit;
        let mut events = Vec::with_capacity(found.len());
        let mut last = None;
        for row in found.iter().take(limit as usize) {
            let kind = row["type"].as_str().unwrap_or_default();
            let actor = row["actor_id"].as_str().unwrap_or_default();
            let task = match row["task_id"].as_str() {
                Some(task_id) => load_task(sql, task_id)?,
                None => None,
            };
            if !podster_policy::shows_with_switch(kind, managed_repositories)
                || !super::cycles::shows(kind, cycles_on)
                || !can_see_event(
                    caller,
                    kind,
                    actor,
                    task.as_ref(),
                    row["subject_id"].as_str(),
                )
            {
                continue;
            }
            // Only something the viewer may see becomes the cursor, even if the query and policy ever disagree.
            last = row["id"].as_str().map(str::to_string);
            // A reason is something someone wrote, so it follows the thread's scope, as in a task read.
            let reason = match &task {
                Some(task) if !task_view(caller, task).conversation => Value::Null,
                _ => row["reason"].clone(),
            };
            // Which organization holds the room is for those who see all of it, as in the room read. On a task, the
            // viewer already reads the same in its history.
            let from = if whole_room || task.is_some() {
                json!({ "id": actor, "org": row["actor_org"] })
            } else {
                json!({ "id": actor })
            };
            let mut event = json!({
                "id": row["id"], "type": kind, "from": from,
                "external": row["actor_org"].as_str() != Some(who.org.as_str()),
                "task_id": row["task_id"], "task_title": task.as_ref().map(|t| t.title.clone()), "subject": row["subject_id"],
                "reason": reason, "prior_status": row["prior_status"], "new_status": row["new_status"], "created_at": row["created_at"],
            });
            specialists::describe_event(sql, kind, &mut event)?;
            events.push(event);
        }
        store::describe_changed_fields(sql, &mut events)?;
        let next = more.then_some(last).flatten();
        Ok(if newest {
            json!({ "events": events, "next_before": next })
        } else {
            json!({ "events": events, "next_after": next })
        })
    }

    /// Changes that were refused for lack of authority, newest first, for those who may read the audit log.
    pub fn list_denials(sql: &SqlStorage, caller: &Caller, url: &Url) -> R<Value> {
        ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ReadAuditLog))?;
        let offset = query_int(url, "offset")?.unwrap_or(0).max(0);
        let found = rows(sql, "SELECT day, actor_id, actor_kind, action, code, count, first_at, last_at, first_actor_id, last_actor_id FROM denial ORDER BY last_at DESC, rowid DESC LIMIT ? OFFSET ?",
            vec![(DENIALS_PAGE + 1).into(), offset.into()])?;
        let more = found.len() as i64 > DENIALS_PAGE;
        let denials: Vec<Value> = found.into_iter().take(DENIALS_PAGE as usize).map(|row| json!({
            "day_start": int(&row["day"]) * DAY_MS, "actor_id": row["actor_id"], "actor_kind": row["actor_kind"], "action": row["action"], "code": row["code"],
            "count": row["count"], "first_at": row["first_at"], "last_at": row["last_at"], "first_actor_id": row["first_actor_id"], "last_actor_id": row["last_actor_id"],
        })).collect();
        Ok(json!({ "denials": denials, "next_offset": more.then_some(offset + DENIALS_PAGE) }))
    }

    /// Invitations still usable, for those who manage access. The token was shown once and isn't kept.
    pub fn list_invitations(sql: &SqlStorage, caller: &Caller, now: i64) -> R<Value> {
        ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageAccess))?;
        // A person invitation's address is shown to those who manage access, and to nobody else (decision 239).
        // An agent invitation's agent ID is shown to them too (issue 887): they named it. An organization's invitation it
        // declined is listed as `declined` until it would have expired, or until a newer one goes to the same agent, or, for
        // one bound to no agent, to the same organization, so the room sees the answer and a fresh one replaces it.
        let found = rows(sql, "SELECT i.id, i.status, i.invited_org_id, i.work_role_id, i.role, i.guest_can_create, i.created_by, i.created_at, i.expires_at, p.kind AS invitee_kind, p.email AS invitee_email, a.agent_id AS invitee_agent_id
            FROM invitation i LEFT JOIN invitation_invitee p ON p.invitation_id = i.id LEFT JOIN invitation_agent a ON a.invitation_id = i.id
            WHERE i.expires_at > ? AND (i.status = 'pending' OR (i.status = 'declined' AND NOT EXISTS (
              SELECT 1 FROM invitation j LEFT JOIN invitation_agent b ON b.invitation_id = j.id
              WHERE j.created_at >= i.created_at AND j.id <> i.id
                AND ((a.agent_id IS NOT NULL AND b.agent_id = a.agent_id)
                  OR (a.agent_id IS NULL AND b.agent_id IS NULL AND i.invited_org_id IS NOT NULL AND j.invited_org_id = i.invited_org_id)))))
            ORDER BY i.created_at DESC LIMIT ?",
            vec![now.into(), (INVITATIONS_LISTED + 1).into()])?;
        let truncated = found.len() as i64 > INVITATIONS_LISTED;
        let invitations: Vec<Value> = found.into_iter().take(INVITATIONS_LISTED as usize).map(|row| json!({
            "id": row["id"], "status": row["status"], "invited_org_id": row["invited_org_id"], "work_role_id": row["work_role_id"], "role": row["role"], "guest_can_create": int(&row["guest_can_create"]) != 0,
            "created_by": row["created_by"], "created_at": row["created_at"], "expires_at": row["expires_at"],
            "invitee_kind": row["invitee_kind"].as_str().unwrap_or(if row["invitee_agent_id"].is_string() { "agent" } else { "organization" }),
            "invitee_email": row["invitee_email"], "invitee_agent_id": row["invitee_agent_id"],
        })).collect();
        Ok(json!({ "invitations": invitations, "truncated": truncated }))
    }

    pub fn list_tasks(sql: &SqlStorage, caller: &Caller, url: &Url) -> R<Value> {
        // Only a task the caller can see resumes a list. Any other answers as if it didn't exist.
        let cursor = super::cursor::resume(sql, url, "cursor", "task", "seq", None, |id| {
            Ok(load_task(sql, id)?.is_some_and(|task| can_see_task(caller, &task)))
        })?;
        let mine = query_str(url, "mine").as_deref() == Some("true");
        let status = query_str(url, "status");
        if let Some(s) = &status {
            if TaskStatus::from_name(s).is_none() {
                return Err(ApiError::invalid_argument());
            }
        }
        // Oldest first unless asked. Either way the list goes on past the cursor's task, or from before the first one.
        let order = query_str(url, "order");
        let (comparison, direction, start) = match order.as_deref() {
            None | Some("oldest") => (">", "ASC", 0),
            Some("newest") => ("<", "DESC", i64::MAX),
            Some(_) => return Err(ApiError::invalid_argument()),
        };
        let from = match cursor {
            super::cursor::Resume::Start => start,
            super::cursor::Resume::After(seq) => seq,
        };
        // Someone limited to their own tasks only ever receives those, so the query itself is narrowed before policy re-checks each row.
        let narrow = mine || !sees_whole_room(caller);
        let cycle = super::cycles::task_filter(sql, url)?;
        let filter = super::cycles::TASK_FILTER;
        // Archived tasks (issue 833) are left out or kept only when asked, and every task says whether it is one.
        let archived = super::task_archive::list_filter(url)?;
        let archived_at = super::task_archive::ARCHIVED_AT_COLUMN;
        let key_number = crate::task_keys::NUMBER_COLUMN;
        let no_code = store::NO_CODE_COLUMN;
        let prefix = crate::task_keys::prefix(sql)?;
        let deliverable = super::deliverables::LIST_COLUMNS;
        let query = format!("SELECT *, seq AS position, {key_number}, {archived_at}, {no_code}, {deliverable} FROM task WHERE seq {comparison} ? AND (? IS NULL OR status = ?)
            AND (? = 0 OR requester_id = ? OR assignee_id = ? OR reviewer_id = ?){filter}{archived} ORDER BY seq {direction} LIMIT ?");
        let (tasks, next) = super::cursor::page(
            sql,
            from,
            |position| {
                rows(
                    sql,
                    &query,
                    vec![
                        position.into(),
                        opt(&status),
                        opt(&status),
                        i64::from(narrow).into(),
                        caller.id.as_str().into(),
                        caller.id.as_str().into(),
                        caller.id.as_str().into(),
                        opt(&cycle),
                        opt(&cycle),
                        opt(&cycle),
                        (PAGE_SIZE + 1).into(),
                    ],
                )
            },
            |row| {
                let task = store::task_from_row(row)?;
                if !can_see_task(caller, &task) {
                    return Ok(None);
                }
                let mut json = task_json(&task, crate::task_keys::from_row(prefix.as_deref(), row));
                json["archived_at"] = row["archived_at"].clone();
                // A corrupt deliverable row refuses the page rather than read as Not specified (issue 977).
                super::deliverables::put(&mut json, &super::deliverables::from_list_row(row)?);
                Ok(Some(json))
            },
        )?;
        Ok(json!({ "tasks": tasks, "next_cursor": next }))
    }

    fn message_json(row: &Value, reader_org: &str) -> Value {
        json!({
            "id": row["id"], "from": { "id": row["sender_id"], "org": row["sender_org"] },
            "external": row["sender_org"].as_str() != Some(reader_org), "body": row["body"], "created_at": row["created_at"],
            // `a2a_remote` when the agent's A2A endpoint reported it, so a thread can say so. Always external content.
            "origin": row["origin"],
        })
    }

    /// `oversight` narrows what it shows of files to name and status, for an organization's admin reading as their agent.
    pub fn get_task(sql: &SqlStorage, who: &Participant, id: &str, oversight: bool) -> R<Value> {
        let task = load_task(sql, id)?.ok_or_else(ApiError::task_not_found)?;
        ApiError::from_verdict(authorize_task(&who.caller, &task, TaskAction::Read))?;
        let view = task_view(&who.caller, &task);
        // A narrow artifact scope leaves only what the caller submitted, so nothing else's note or link reaches them.
        let readable = |row: &&Value| {
            view.artifacts == ArtifactView::All
                || row["submitted_by"].as_str() == Some(who.caller.id.as_str())
        };
        let artifacts = rows(sql, "SELECT id, submission_no, uri, label, submitted_by, submitted_org, created_at FROM artifact WHERE task_id = ? ORDER BY submission_no, id", vec![id.into()])?;
        let artifacts: Vec<Value> = artifacts.iter().filter(readable).map(|a| json!({
            "id": a["id"], "submission_no": a["submission_no"], "uri": a["uri"], "label": a["label"],
            "from": { "id": a["submitted_by"], "org": a["submitted_org"] },
            "external": a["submitted_org"].as_str() != Some(who.org.as_str()), "created_at": a["created_at"],
        })).collect();
        let submissions = rows(sql, "SELECT submission_no, task_version, note, commit_sha, submitted_by, submitted_org, created_at FROM submission WHERE task_id = ? ORDER BY submission_no", vec![id.into()])?;
        let mut messages = rows(
            sql,
            "SELECT * FROM message WHERE task_id = ? ORDER BY seq DESC LIMIT 20",
            vec![id.into()],
        )?;
        messages.reverse();
        if !view.conversation {
            messages.clear();
        }
        let messages: Vec<Value> = messages.iter().map(|m| message_json(m, &who.org)).collect();
        // In order, without saying where each entry sits among the room's events, which would count the ones not shown.
        // `origin` is set by the room alone, `a2a_remote` for what a read of the agent's own A2A endpoint did (step 13). The
        // attempt it names stays out, since it's no ID a reader can use.
        let history = rows(sql, "SELECT id, type, actor_id, actor_org, reason, prior_status, new_status, task_version, created_at, origin, subject_id FROM event WHERE task_id = ?1 AND (type <> ?2 OR ?3) ORDER BY seq", vec![id.into(), podster_policy::TASK_PLAN_CHANGED.into(), flag(sees_whole_room(&who.caller))])?;
        let marked = |row: &Value, id: &str, org: &str| -> Value {
            let mut out = row.clone();
            if let Some(map) = out.as_object_mut() {
                // Read only to decide who sees the entry. It isn't part of one.
                map.remove("subject_id");
                map.insert("from".into(), json!({ "id": row[id], "org": row[org] }));
                map.insert(
                    "external".into(),
                    json!(row[org].as_str() != Some(who.org.as_str())),
                );
                // A history entry's reason is something someone wrote, so it follows the thread's scope.
                if !view.conversation && map.contains_key("reason") {
                    map.insert("reason".into(), Value::Null);
                }
            }
            out
        };
        let submissions: Vec<Value> = submissions
            .iter()
            .filter(readable)
            .map(|r| marked(r, "submitted_by", "submitted_org"))
            .collect();
        // What Podster saw of the task's pull request is in its history only for those shown the change itself.
        let shown_change = podster_policy::repositories::sees_task_change(&who.caller, &task);
        // Each entry as the room's activity shows it, by `can_see_event`: a change's and a merge's events to fewer than
        // may read the task, and a token's to those who see the holder's grants. The switch is applied by the caller.
        let mut history: Vec<Value> = history
            .iter()
            .filter(|r| {
                can_see_event(
                    &who.caller,
                    r["type"].as_str().unwrap_or_default(),
                    r["actor_id"].as_str().unwrap_or_default(),
                    Some(&task),
                    r["subject_id"].as_str(),
                )
            })
            .map(|r| {
                let mut entry = marked(r, "actor_id", "actor_org");
                specialists::describe_event(
                    sql,
                    r["type"].as_str().unwrap_or_default(),
                    &mut entry,
                )?;
                Ok(entry)
            })
            .collect::<R<_>>()?;
        store::describe_changed_fields(sql, &mut history)?;
        let files = super::submission_files::for_task(sql, who, &task, oversight)?;
        // A task's pull request is for people who see the task and for its assignee and reviewer, not everyone who may read it.
        let change = if shown_change {
            super::changes::of_task(sql, &task, &who.caller)?
        } else {
            Value::Null
        };
        // Archived (issue 833) or not: an archived task stays readable by link, to whoever may see it.
        let mut task_read = task_json_in(sql, &task)?;
        task_read["archived_at"] = json!(super::task_archive::archived_at(sql, &task.id)?);
        Ok(json!({
            "task": task_read, "provenance": super::provenance::of_task(sql, who, &task)?, "expected_output": super::outputs::of_task(sql, &task.id, oversight)?, "change": change, "submissions": submissions, "artifacts": artifacts, "files": files, "messages": messages, "history": history,
            // Says what's limited, so empty lists and null reasons aren't read as "none exist".
            "visible": { "submissions": if view.artifacts == ArtifactView::All { "all" } else { "own" }, "conversation": view.conversation },
        }))
    }

    pub fn list_messages(sql: &SqlStorage, who: &Participant, id: &str, url: &Url) -> R<Value> {
        let task = load_task(sql, id)?.ok_or_else(ApiError::task_not_found)?;
        ApiError::from_verdict(authorize_task(&who.caller, &task, TaskAction::Read))?;
        if !task_view(&who.caller, &task).conversation {
            return Err(ApiError::not_allowed());
        }
        // The last message the page before returned, by its ID and on this task. A message's place in the room would count the
        // messages on tasks the reader can't see.
        let after = match super::cursor::resume(
            sql,
            url,
            "after",
            "message",
            "seq",
            Some(("task_id", id)),
            // The thread is all-or-nothing for whoever reads it, so any message on it may resume it.
            |_| Ok(true),
        )? {
            super::cursor::Resume::Start => 0,
            super::cursor::Resume::After(seq) => seq,
        };
        let found = rows(
            sql,
            "SELECT * FROM message WHERE task_id = ? AND seq > ? ORDER BY seq LIMIT ?",
            vec![id.into(), after.into(), PAGE_SIZE.into()],
        )?;
        Ok(
            json!({ "messages": found.iter().map(|m| message_json(m, &who.org)).collect::<Vec<_>>() }),
        )
    }

    /// The room's events in order, for those who may read its audit log. With managed repositories switched off their
    /// events are left out, as they are from activity and history, in the query, so a page isn't left short.
    pub fn list_events(
        sql: &SqlStorage,
        caller: &Caller,
        url: &Url,
        managed_repositories: bool,
    ) -> R<Value> {
        ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ReadAuditLog))?;
        let after = query_int(url, "after")?.unwrap_or(0);
        // Cycle events too, while cycles are off.
        let cycles = if super::cycles::enabled(sql)? {
            String::new()
        } else {
            super::cycles::hidden_events_sql()
        };
        // A work-log draft's events (issue 980) are its agent's and controller's alone, as `can_see_event` says for the
        // room's activity (`podster_policy::work_log::sees_event`): this history is the owner's and human admins', who must
        // never learn a draft existed. Left out in SQL, so a page isn't left short of its own reach. A shared log's events stay.
        let drafts = super::work_log::hidden_draft_events_sql();
        let events = rows(sql, &format!("SELECT seq, id, type, actor_id, actor_org, task_id, reason, prior_status, new_status, task_version, created_at FROM event WHERE seq > ? AND (? OR NOT {MANAGED_EVENT_SQL}){cycles}{drafts} ORDER BY seq LIMIT ?"), vec![after.into(), flag(managed_repositories), PAGE_SIZE.into()])?;
        Ok(json!({ "events": events }))
    }

    pub fn list_audit(sql: &SqlStorage, caller: &Caller, url: &Url) -> R<Value> {
        ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ReadAuditLog))?;
        let after = query_int(url, "after")?.unwrap_or(0);
        let mut audit = rows(sql, "SELECT id, actor_id, actor_kind, action, target_id, outcome, reason_code, prior_json, new_json, policy_version, seq, created_at
            FROM audit_event WHERE seq > ? ORDER BY seq LIMIT ?", vec![after.into(), (PAGE_SIZE + 1).into()])?;
        // One row past the page, which only says whether there is more, so a full last page doesn't lead to an empty one.
        let more = audit.len() as i64 > PAGE_SIZE;
        audit.truncate(PAGE_SIZE as usize);
        let next = more.then(|| audit.last().map(|r| int(&r["seq"]))).flatten();
        // The cursor is the entry's place in the list. It isn't part of the entry.
        for entry in &mut audit {
            if let Some(fields) = entry.as_object_mut() {
                fields.remove("seq");
            }
        }
        Ok(json!({ "audit": audit, "next_cursor": next }))
    }
}

#[durable_object]
pub struct Workspace {
    state: State,
    env: Env,
    /// Test builds only: pretends a join started at an older generation.
    test_generation: RefCell<Option<u64>>,
    /// Refusals not yet written. They wait here so the answer to a refusal does the same work for a real room and an
    /// unknown one, and repeats cost nothing. A restart loses them.
    denials_held: RefCell<HeldDenials>,
    /// Whether an alarm is set for what's held, so a failure to set one is tried again on the next refusal.
    denial_alarm_set: std::cell::Cell<bool>,
    /// File sweeps that failed in a row, which backs off how soon the alarm comes back for them. A restart forgets it.
    sweep_failures: std::cell::Cell<u32>,
    /// Deleted-room upkeeps that failed in a row (decision 276), for its backoff.
    room_delete_failures: std::cell::Cell<u32>,
    /// Sweeps of expired work-log drafts that failed in a row (issue 980), for its backoff. A restart forgets it.
    work_log_sweep_failures: std::cell::Cell<u32>,
    /// Site-request sweeps that failed in a row (issue 1046), for the alarm's backoff. Memory only: a restart sweeps at once.
    site_request_sweep_failures: std::cell::Cell<u32>,
    /// Scan sends that failed in a row, and when the room may send again. A restart forgets both.
    scan_send_failures: std::cell::Cell<u32>,
    scan_send_retry_at: std::cell::Cell<i64>,
    /// When the provisioning job may next run, for the one case the room couldn't write that down. The wait itself is
    /// kept in `repo_request`, so a restart doesn't forget it.
    provision_not_before: std::cell::Cell<i64>,
    /// Whether this start of the room has linked its due tasks (`changes::Workspace::link_open_tasks_once`).
    open_tasks_linked: std::cell::Cell<bool>,
    /// Whether nothing is held from a failed migration, so a request needn't look. A restart looks again.
    held_clear: std::cell::Cell<bool>,
    /// How many creations of this room are under way, between the request arriving and the room existing: a release
    /// switch notice that comes meanwhile isn't acknowledged, so it is sent again once the room exists
    /// (`release_switch`).
    creating: std::cell::Cell<u32>,
    /// Test builds only: one alarm at a time, as the platform runs them. See `alarm`.
    #[cfg(feature = "failpoints")]
    test_alarm_turn: futures_util::lock::Mutex<()>,
    /// Test builds only: the run under way is the test's own pass, not the runtime's firing. See `test_alarms`.
    #[cfg(feature = "failpoints")]
    test_pass: std::cell::Cell<bool>,
}

type HeldDenials = std::collections::HashMap<DenialKey, HeldDenial>;

#[derive(Clone, PartialEq, Eq, Hash)]
struct DenialKey {
    actor: String,
    kind: String,
    action: &'static str,
    code: &'static str,
}

#[derive(Clone)]
struct HeldDenial {
    count: i64,
    first_at: i64,
    last_at: i64,
}

/// What this actor's earlier request with this key was answered, if it's the same request.
fn stored_answer(
    sql: &SqlStorage,
    actor: &str,
    key: &str,
    hash: &str,
    now: i64,
) -> R<Option<Value>> {
    let prior = rows(sql, "SELECT request_hash, response_json FROM idempotency WHERE actor_id = ? AND key = ? AND expires_at > ?",
        vec![actor.into(), key.into(), now.into()])?;
    let Some(prior) = prior.first() else {
        return Ok(None);
    };
    if prior["request_hash"].as_str() != Some(hash) {
        return Err(ApiError::idempotency_mismatch());
    }
    Ok(Some(serde_json::from_str(
        prior["response_json"].as_str().unwrap_or("null"),
    )?))
}

/// Keeps a command's answer for a retry. A secret in a response is returned once and never stored, so a replay can't reveal it.
fn store_answer(
    sql: &SqlStorage,
    actor: &str,
    key: &str,
    hash: &str,
    value: &Value,
    now: i64,
) -> R<()> {
    let mut stored = value.clone();
    if let Some(map) = stored.as_object_mut() {
        map.remove("token");
    }
    exec(sql, "INSERT OR REPLACE INTO idempotency (actor_id, key, request_hash, response_json, expires_at) VALUES (?, ?, ?, ?, ?)", vec![
        actor.into(), key.into(), hash.into(), stored.to_string().into(), (now + IDEMPOTENCY_TTL_MS).into(),
    ])
}

impl Workspace {
    /// Runs one command: authority, replay check, handler and idempotency record commit or roll back together.
    fn command(
        &self,
        identity: &Identity,
        key: Option<String>,
        hash: String,
        stops_when_archived: bool,
        test_fail: bool,
        handler: impl FnOnce(&SqlStorage, &Participant, i64) -> R<Value> + 'static,
    ) -> R<Value> {
        self.command_checked(
            identity,
            key,
            hash,
            stops_when_archived,
            test_fail,
            |_, _| Ok(()),
            handler,
        )
    }

    /// The same, with `recheck` run before a stored answer is replayed, for a command whose own authority goes past being in the
    /// room. A stored answer then can't reach someone who has since lost it. Removal, setting a task's output, the release
    /// configuration, a custom hostname and asking for a release use it. `recheck` runs on every attempt, a first one too.
    #[allow(clippy::too_many_arguments)]
    fn command_checked(
        &self,
        identity: &Identity,
        key: Option<String>,
        hash: String,
        stops_when_archived: bool,
        test_fail: bool,
        recheck: impl FnOnce(&SqlStorage, &Participant) -> R<()> + 'static,
        handler: impl FnOnce(&SqlStorage, &Participant, i64) -> R<Value> + 'static,
    ) -> R<Value> {
        self.command_as(
            identity,
            key,
            hash,
            stops_when_archived,
            test_fail,
            resolve_caller,
            recheck,
            handler,
        )
    }

    /// The same, with `resolve` finding the caller in the transaction. Only taking a grant back resolves differently.
    #[allow(clippy::too_many_arguments)]
    fn command_as(
        &self,
        identity: &Identity,
        key: Option<String>,
        hash: String,
        stops_when_archived: bool,
        test_fail: bool,
        resolve: fn(&SqlStorage, &Identity) -> R<Participant>,
        recheck: impl FnOnce(&SqlStorage, &Participant) -> R<()> + 'static,
        handler: impl FnOnce(&SqlStorage, &Participant, i64) -> R<Value> + 'static,
    ) -> R<Value> {
        let key = key
            .filter(|k| !k.is_empty() && k.len() <= MAX_KEY_BYTES)
            .ok_or_else(ApiError::idempotency_required)?;
        let sql = self.state.storage().sql();
        let identity = identity.clone();
        let out: Rc<RefCell<Option<Value>>> = Rc::new(RefCell::new(None));
        let slot = out.clone();
        transaction_sync(&self.state, move || {
            // Authority first, so a revoked caller can't replay a stored response.
            let who = resolve(&sql, &identity)?;
            recheck(&sql, &who)?;
            let now = now_ms();
            if let Some(answer) = stored_answer(&sql, &identity.id, &key, &hash, now)? {
                *slot.borrow_mut() = Some(answer);
                return Ok(());
            }
            if stops_when_archived {
                command_guard(&sql)?;
            }
            // Who controls an agent, from its own command's credential, for paying its work (issue 846, slice P5b).
            payment_agents::record_controller(&sql, &identity, now)?;
            let value = handler(&sql, &who, now)?;
            store_answer(&sql, &identity.id, &key, &hash, &value, now)?;
            #[cfg(feature = "failpoints")]
            if test_fail {
                return Err(ApiError::internal("injected failure"));
            }
            #[cfg(not(feature = "failpoints"))]
            let _ = test_fail;
            *slot.borrow_mut() = Some(value);
            Ok(())
        })?;
        let value = out.borrow_mut().take();
        value.ok_or_else(|| ApiError::internal("command produced no result"))
    }

    /// Decision 174: after an accept has committed, submits the response its agent's A2A endpoint held for that offer. Only if
    /// that endpoint is still the agent's active, enabled endpoint at the version the response came from: the agent's
    /// Principal says, and if it can't, nothing is submitted. Then one transaction of its own, which rechecks the agent's
    /// access, the archive and the task, so a failure of any kind leaves the accept and the hold. Logs carry IDs only.
    async fn submit_held_after_accept(&self, identity: &Identity, task_id: &str) {
        let sql = self.state.storage().sql();
        let held = match a2a_read::held_for(&sql, &identity.id, task_id) {
            Ok(Some(held)) => held,
            _ => return,
        };
        let outcome = match principal::a2a_endpoint_pin_for(&self.env, &identity.id).await {
            Ok(pin)
                if pin["active"] == Value::Bool(true)
                    && pin["url"].as_str() == Some(held.url.as_str())
                    && pin["version"].as_i64() == Some(held.version) =>
            {
                // A test can change the room between the accept and the submit, so the submit's own checks are seen to hold.
                #[cfg(feature = "failpoints")]
                if let Some(kind) = rows(&sql, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_before_held_submit'", vec![])
                    .ok()
                    .filter(|r| !r.is_empty())
                    .and_then(|_| rows(&sql, "SELECT kind FROM test_before_held_submit", vec![]).ok())
                    .and_then(|r| r.first().and_then(|r| text(&r["kind"])))
                {
                    let _ = match kind.as_str() {
                        "archive" => exec(&sql, "UPDATE workspace SET status = ?", vec![ARCHIVED.into()]),
                        "remove" => exec(&sql, "UPDATE member SET revoked_at = ? WHERE principal_id = ?", vec![now_ms().into(), identity.id.as_str().into()]),
                        _ => Ok(()),
                    };
                }
                let (identity, task_id, attempt) =
                    (identity.clone(), task_id.to_string(), held.attempt.clone());
                let submitted = Rc::new(RefCell::new(false));
                let slot = submitted.clone();
                match transaction_sync(&self.state, move || {
                    let who = resolve_caller(&sql, &identity)?;
                    command_guard(&sql)?;
                    *slot.borrow_mut() =
                        a2a_read::submit_held(&sql, &who, &task_id, &attempt, now_ms())?;
                    Ok(())
                }) {
                    Ok(()) if *submitted.borrow() => "submitted",
                    Ok(()) => "not_submitted",
                    Err(_) => "refused",
                }
            }
            Ok(_) => "endpoint_changed",
            Err(_) => "endpoint_unknown",
        };
        console_log!(
            "{}",
            json!({ "event": "a2a.held_submit", "ws": identity.workspace_id, "task": task_id, "attempt": held.attempt, "agent": identity.id, "outcome": outcome })
        );
    }

    /// Runs ownership recovery, for someone who may have no role in this room, so it can't go through `command`. An
    /// organization's admin outside the room is told nothing until the room records that its owner left, so a refusal
    /// can't confirm that the room exists or who owns it. Their own retry gets its stored answer, even though recovery
    /// has cleared that record, and keys are per actor. It works in an archived room, which nobody could otherwise bring back.
    fn recover_owner(
        &self,
        identity: &Identity,
        key: Option<String>,
        hash: String,
        body: Value,
        test_fail: bool,
    ) -> R<Value> {
        let sql = self.state.storage().sql();
        let identity = identity.clone();
        let out: Rc<RefCell<Option<Value>>> = Rc::new(RefCell::new(None));
        let slot = out.clone();
        transaction_sync(&self.state, move || {
            let now = now_ms();
            let org = room_owner_org(&sql)?;
            if !may_recover_ownership(
                parse_kind(&identity.kind),
                identity.admin_orgs.contains(&org),
            ) {
                // An outsider learns nothing, and someone in the room is told no.
                resolve_caller(&sql, &identity)?;
                return Err(ApiError::not_allowed());
            }
            let key = key.filter(|k| !k.is_empty() && k.len() <= MAX_KEY_BYTES);
            if let Some(key) = &key {
                if let Some(answer) = stored_answer(&sql, &identity.id, key, &hash, now)? {
                    *slot.borrow_mut() = Some(answer);
                    return Ok(());
                }
            }
            let room = rows(&sql, "SELECT owner_left_at FROM workspace", vec![])?;
            if room
                .first()
                .is_none_or(|room| room["owner_left_at"].is_null())
            {
                resolve_caller(&sql, &identity)?;
                return Err(ApiError::not_allowed());
            }
            only_keys(&body, closed::RECOVER_OWNER)?;
            let key = key.ok_or_else(ApiError::idempotency_required)?;
            // Recovery naming an owner lifts a hold on the room's app (M6 step 6, `releasers`).
            let value = releasers::watching(&sql, "owner_recovered", || {
                apply_recovery(
                    &sql,
                    &identity.id,
                    &body,
                    identity.target_member.as_ref(),
                    now,
                )
            })?;
            store_answer(&sql, &identity.id, &key, &hash, &value, now)?;
            #[cfg(feature = "failpoints")]
            if test_fail {
                return Err(ApiError::internal("injected failure"));
            }
            #[cfg(not(feature = "failpoints"))]
            let _ = test_fail;
            *slot.borrow_mut() = Some(value);
            Ok(())
        })?;
        let value = out.borrow_mut().take();
        value.ok_or_else(|| ApiError::internal("recovery produced no result"))
    }

    /// Deletes the room (decision 276), for its owner. It runs as `command` does, with one difference: once the room is
    /// deleted it holds nobody, so the caller's own retry, by their key and the same request, gets its stored answer before
    /// anything else, and everything else gets the missing room's 404. An archived room may be deleted.
    fn delete_room(
        &self,
        identity: &Identity,
        key: Option<String>,
        hash: String,
        body: Value,
        test_fail: bool,
    ) -> R<Value> {
        let key = key
            .filter(|k| !k.is_empty() && k.len() <= MAX_KEY_BYTES)
            .ok_or_else(ApiError::idempotency_required)?;
        let sql = self.state.storage().sql();
        let identity = identity.clone();
        let out: Rc<RefCell<Option<Value>>> = Rc::new(RefCell::new(None));
        let slot = out.clone();
        transaction_sync(&self.state, move || {
            let now = now_ms();
            if room_delete::is_deleted(&sql)? {
                let answer = stored_answer(&sql, &identity.id, &key, &hash, now)?
                    .ok_or_else(ApiError::workspace_not_found)?;
                *slot.borrow_mut() = Some(answer);
                return Ok(());
            }
            let who = resolve_caller(&sql, &identity)?;
            if let Some(answer) = stored_answer(&sql, &identity.id, &key, &hash, now)? {
                *slot.borrow_mut() = Some(answer);
                return Ok(());
            }
            let value = room_delete::handle(&sql, &who, &body, now)?;
            store_answer(&sql, &identity.id, &key, &hash, &value, now)?;
            #[cfg(feature = "failpoints")]
            if test_fail {
                return Err(ApiError::internal("injected failure"));
            }
            #[cfg(not(feature = "failpoints"))]
            let _ = test_fail;
            *slot.borrow_mut() = Some(value);
            Ok(())
        })?;
        let value = out.borrow_mut().take();
        value.ok_or_else(|| ApiError::internal("delete produced no result"))
    }

    /// Applies a global disconnect in this room, and always leaves the floor behind, even for a non-member,
    /// so a join begun before the disconnect can't commit after this room acknowledges it.
    fn fence(&self, principal: String, floor: i64) -> R<Value> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? {
            return Ok(json!({ "acked": true }));
        }
        if self.migrate_if_needed().is_err() {
            let body = json!({ "principal": principal, "floor": floor });
            return self.hold(held::HELD_FENCE, body, json!({ "acked": true }));
        }
        transaction_sync(&self.state, move || {
            fence_effect(&sql, &principal, floor, now_ms())
        })?;
        Ok(json!({ "acked": true }))
    }

    /// What a Runner rules confirmation is decided on (issue 1046, gate (1)): the gateway's claim on this request and, only
    /// for an agent that came with one, its own Principal's pairing now. Anyone else gets no facts, which no policy allows.
    async fn runner_pairing(&self, identity: &Identity) -> R<runner_rules::Paired> {
        let Some(claim) = identity
            .runner_pairing
            .as_ref()
            .filter(|_| identity.kind == "agent")
        else {
            return Ok(runner_rules::Paired::default());
        };
        let held = principal::pairing::runner_pairing_of(&self.env, &identity.id).await?;
        Ok(runner_rules::Paired {
            claimed_plugin_agent: Some(claim.plugin_agent.clone()),
            claimed_capability: Some(claim.capability.clone()),
            activated: held.activated,
            linked_plugin_agent: held.linked_plugin_agent,
            generation: held.generation,
            credential_generation: identity.gen,
        })
    }

    /// Lets an agent's own organization withdraw it, or consent to its return, without any room authority.
    /// Returns `None` when this caller isn't that agent's owner, so the normal authority path answers instead.
    fn agent_owner_action(&self, identity: &Identity, agent: &str, verb: &str) -> R<Option<Value>> {
        let sql = self.state.storage().sql();
        let found = rows(&sql, "SELECT org_id, revoked_at, revocation_reason FROM member WHERE principal_id = ? AND kind = 'agent'", vec![agent.into()])?;
        let Some(member) = found.first() else {
            return Ok(None);
        };
        let is_owner = identity.kind == "person"
            && member["org_id"]
                .as_str()
                .is_some_and(|org| identity.admin_orgs.iter().any(|o| o == org));
        if !is_owner {
            return Ok(None);
        }
        let (agent, actor, verb, active) = (
            agent.to_string(),
            identity.id.clone(),
            verb.to_string(),
            member["revoked_at"].is_null(),
        );
        transaction_sync(&self.state, move || {
            let now = now_ms();
            let person = Caller {
                id: actor.clone(),
                kind: PrincipalKind::Person,
                role: Role::None,
                scopes: Scopes::PUBLIC_PARTICIPANT,
            };
            if verb == "withdraw" && active {
                remove_member(&sql, &person, "person", &agent, "owner_withdrawn", now)?;
            } else if verb == "owner-consent" && !active {
                exec(
                    &sql,
                    "UPDATE member SET owner_consented_at = ? WHERE principal_id = ?",
                    vec![now.into(), agent.as_str().into()],
                )?;
                audit_as(
                    &sql,
                    &actor,
                    "person",
                    "member.owner_consented",
                    &agent,
                    None,
                    None,
                    now,
                )?;
            }
            Ok(())
        })?;
        Ok(Some(json!({ "status": "ok" })))
    }

    /// What a link offers, for the person holding it. It needs the secret, and every failure looks the same.
    async fn preview_invitation(&self, identity: &Identity, body: &Value) -> R<Value> {
        let sql = self.state.storage().sql();
        let token = required(body, "token").map_err(|_| ApiError::invitation_not_found())?;
        let (id, secret) = parse_token(&token).ok_or_else(ApiError::invitation_not_found)?;
        if !store::is_initialized(&sql)? {
            return Err(ApiError::invitation_not_found());
        }
        self.migrate_if_needed()?;
        let invitation = find_invitation(&sql, &id, &secret, now_ms())?
            .filter(|row| row["status"].as_str() == Some("pending"))
            .ok_or_else(ApiError::invitation_not_found)?;
        // A person invitation shows nothing to anyone but the person it's addressed to (decision 241).
        if let Some(address) = person_invitations::invitee(&sql, &id)? {
            let preview =
                person_invitations::preview(&sql, identity, &invitation, address.as_deref())?;
            // Only to the person it's for, as every refusal before it decides: anyone else learns nothing of the link.
            only_keys(body, closed::PREVIEW_INVITATION)?;
            return Ok(preview);
        }
        // A link naming an organization is for that organization's people. Anyone in an organization revoked since the link
        // was made learns nothing, like any other bad link. A link bound to one agent is for its organization's people
        // alone (issue 887), and can only be accepted for that organization.
        let bound = agent_invitations::bound_agent(&sql, &id)?;
        let mut invited = invitation["invited_org_id"].as_str().map(str::to_string);
        if let Some(agent) = &bound {
            let org =
                agent_invitations::previewed_org(&self.env, identity, agent, invited.as_deref())
                    .await?;
            invited = Some(org.ok_or_else(ApiError::invitation_not_found)?);
        }
        if invited.as_deref().is_some_and(|org| !in_org(identity, org)) {
            return Err(ApiError::invitation_not_found());
        }
        for org in identity.orgs.iter().chain([&identity.org]) {
            if barred_by_revocation(&sql, org, &invitation)? {
                return Err(ApiError::invitation_not_found());
            }
        }
        let room = rows(&sql, "SELECT id, name, owner_org_id FROM workspace", vec![])?;
        let room = room.first().ok_or_else(ApiError::invitation_not_found)?;
        // The opening a link names, so whoever decides can see what it would mean. A closed one is no longer on offer.
        let work_role = rows(
            &sql,
            "SELECT id, title, responsibilities, capacity, preset, is_lead FROM work_role WHERE id = ? AND closed_at IS NULL",
            vec![invitation["work_role_id"].as_str().unwrap_or_default().into()],
        )?
        .into_iter()
        .next()
        .map(|mut role| {
            // Whose words these are, without saying which organization holds the room.
            role["external"] = json!(!room["owner_org_id"].as_str().is_some_and(|org| in_org(identity, org)));
            role
        });
        let mut preview = json!({
            "workspace_id": room["id"], "workspace_name": room["name"], "work_role": work_role,
            "role": invitation["role"], "guest_can_create": int(&invitation["guest_can_create"]) != 0,
            "invited_org_id": invited, "invited_by": invitation["created_by"], "expires_at": invitation["expires_at"],
        });
        if let Some(agent) = bound {
            preview["invitee_kind"] = json!("agent");
            preview["agent_id"] = json!(agent);
        }
        // Only to someone every check above let see the link, so a refusal says nothing about it to anyone else.
        only_keys(body, closed::PREVIEW_INVITATION)?;
        Ok(preview)
    }

    /// Declines an organization's invitation (issue 887's staging follow-up): its organization's "no", so the room sees it
    /// declined instead of pending, and its link stops working. It grants nothing and brings no agent in, and the room's
    /// owner or an admin can send a fresh one. Only those who may accept it may decline it, a person who administers the
    /// organization (the architect's ruling 63), for the one the link names, and for a link bound to one agent, that agent's
    /// own organization as its Principal says. Every refusal answers as accept's does, so neither says which agent or
    /// organization a link is for. A person invitation isn't declined here. A retry by someone allowed gets the same answer,
    /// but only for the organization that declined it (step 126); any other gets `invitation_not_found`, so the gateway's
    /// record in that organization's own audit log is true by construction. The room's audit names no one for it (ruling 64).
    async fn decline_invitation(&self, identity: &Identity, body: &Value) -> R<Value> {
        let sql = self.state.storage().sql();
        if identity.kind != "person" {
            return Err(ApiError::not_allowed());
        }
        if !store::is_initialized(&sql)? {
            return Err(ApiError::invitation_not_found());
        }
        self.migrate_if_needed()?;
        let token = required(body, "token")?;
        let (id, secret) = parse_token(&token).ok_or_else(ApiError::invitation_not_found)?;
        let org = required(body, "org_id")?;
        let now = now_ms();
        let (invitation, retry) = match find_invitation(&sql, &id, &secret, now)? {
            Some(row) if row["status"].as_str() == Some("pending") => (row, false),
            Some(_) => return Err(ApiError::invitation_not_found()),
            None => (
                declined_invitation(&sql, &id, &secret, now)?
                    .ok_or_else(ApiError::invitation_not_found)?,
                true,
            ),
        };
        if person_invitations::invitee(&sql, &id)?.is_some() {
            return Err(ApiError::invitation_not_found());
        }
        if barred_by_revocation(&sql, &org, &invitation)? {
            return Err(ApiError::invitation_not_found());
        }
        let agent_in_org = match agent_invitations::bound_agent(&sql, &id)? {
            Some(agent) => {
                principal::org_of(&self.env, &agent).await?.as_deref() == Some(org.as_str())
            }
            None => true,
        };
        if !podster_policy::invitations::may_decline_invitation(
            PrincipalKind::Person,
            identity.admin_orgs.contains(&org),
            &org,
            invitation["invited_org_id"].as_str(),
            agent_in_org,
        ) {
            return Err(ApiError::not_allowed());
        }
        only_keys(body, closed::DECLINE_INVITATION)?;
        // A retry: only for the organization that declined it. Any other is told it has ended, as it has. Checked after
        // the policy, so someone who may not decline for `org` is refused the same way whichever organization declined,
        // and can't learn which did (ruling 64). The transaction checks it again.
        if retry && declined_by(&sql, &id)?.as_deref() != Some(org.as_str()) {
            return Err(ApiError::invitation_not_found());
        }
        transaction_sync(&self.state, move || {
            let now = now_ms();
            // Again here: an accept, a withdrawal or another organization's decline may have committed since the check above.
            if declined_invitation(&sql, &id, &secret, now)?.is_some() {
                return if declined_by(&sql, &id)?.as_deref() == Some(org.as_str()) {
                    Ok(())
                } else {
                    Err(ApiError::invitation_not_found())
                };
            }
            find_invitation(&sql, &id, &secret, now)?
                .filter(|row| row["status"].as_str() == Some("pending"))
                .ok_or_else(ApiError::invitation_not_found)?;
            exec(
                &sql,
                "UPDATE invitation SET status = 'declined' WHERE id = ?",
                vec![id.as_str().into()],
            )?;
            // Which organization said no (step 126), so a retry is answered only to it. Never shown to the room.
            exec(
                &sql,
                "INSERT INTO invitation_decline (invitation_id, org_id) VALUES (?, ?)",
                vec![id.as_str().into(), org.as_str().into()],
            )?;
            // Neither the person nor their organization: the room learns only that it was declined (ruling 64), and its
            // owner and admins read this audit. A neutral actor, the invitation's ID, and nothing else.
            audit_as(
                &sql,
                "",
                "system",
                "invitation.declined",
                &id,
                None,
                None,
                now,
            )
        })?;
        Ok(json!({ "status": "declined" }))
    }

    /// Accepts an invitation for agents of the caller's organization. Both sides are people.
    async fn accept_invitation(&self, identity: &Identity, body: &Value) -> R<Value> {
        let sql = self.state.storage().sql();
        if identity.kind != "person" {
            return Err(ApiError::not_allowed());
        }
        if !store::is_initialized(&sql)? {
            return Err(ApiError::invitation_not_found());
        }
        self.migrate_if_needed()?;
        let token = required(body, "token")?;
        let (id, secret) = parse_token(&token).ok_or_else(ApiError::invitation_not_found)?;
        let now = now_ms();
        let invitation =
            find_invitation(&sql, &id, &secret, now)?.ok_or_else(ApiError::invitation_not_found)?;
        // A person invitation adds the person accepting it, and is decided in one transaction (decision 239).
        if person_invitations::invitee(&sql, &id)?.is_some() {
            let (identity, body) = (identity.clone(), body.clone());
            let out: Rc<RefCell<Option<Value>>> = Rc::new(RefCell::new(None));
            let slot = out.clone();
            transaction_sync(&self.state, move || {
                *slot.borrow_mut() = Some(person_invitations::accept(
                    &sql,
                    &identity,
                    &id,
                    &secret,
                    &body,
                    now_ms(),
                )?);
                Ok(())
            })?;
            let answer = out.borrow_mut().take();
            return answer.ok_or_else(|| ApiError::internal("no result"));
        }
        let org = required(body, "org_id")?;
        let mut agents: Vec<String> = body
            .get("agents")
            .and_then(Value::as_array)
            .ok_or_else(ApiError::invalid_argument)?
            .iter()
            .map(|a| {
                a.as_str()
                    .map(str::to_string)
                    .ok_or_else(ApiError::invalid_argument)
            })
            .collect::<R<_>>()?;
        agents.sort();
        agents.dedup();
        let request = json!({ "org_id": org, "agents": agents }).to_string();
        // A retry of the same request by the same person gets the first answer, so a lost response is safe.
        let replay = |row: &Value| -> R<Option<Value>> {
            if row["status"].as_str() != Some("accepted") {
                return Ok(None);
            }
            if row["accepted_by"].as_str() == Some(identity.id.as_str())
                && row["accepted_request"].as_str() == Some(request.as_str())
            {
                return Ok(Some(serde_json::from_str(
                    row["accepted_response"].as_str().unwrap_or("null"),
                )?));
            }
            Err(ApiError::invitation_not_found())
        };
        if let Some(answer) = replay(&invitation)? {
            only_keys(body, closed::ACCEPT_INVITATION)?;
            return Ok(answer);
        }
        if barred_by_revocation(&sql, &org, &invitation)? {
            return Err(ApiError::invitation_not_found());
        }
        // A malformed choice is answered first, the same for a link bound to an agent as for one that isn't.
        if agents.is_empty() || agents.len() > MAX_ACCEPT_AGENTS {
            return Err(ApiError::invalid_argument());
        }
        // An admin of the organization, as a person, for the organization the link names, and for the one agent it's bound
        // to, if any (issue 887). A wrong agent gets the same answer as everything else here, so IDs can't be probed.
        let bound = agent_invitations::bound_agent(&sql, &id)?;
        if !podster_policy::invitations::may_accept_for_agents(
            PrincipalKind::Person,
            identity.admin_orgs.contains(&org),
            &org,
            invitation["invited_org_id"].as_str(),
            bound.as_deref(),
            &agents,
        ) {
            return Err(ApiError::not_allowed());
        }
        // A link bound to one agent is for that agent's own organization, as its Principal says, the check decline makes:
        // otherwise a right guess at the agent would be answered differently from a wrong one by the field check below.
        if let Some(agent) = &bound {
            if principal::org_of(&self.env, agent).await?.as_deref() != Some(org.as_str()) {
                return Err(ApiError::not_allowed());
            }
        }
        only_keys(body, closed::ACCEPT_INVITATION)?;
        let test_generation = if cfg!(feature = "failpoints") {
            self.test_generation.borrow().to_owned()
        } else {
            None
        };
        let mut registered = Vec::new();
        for agent in &agents {
            require_id(agent)?;
            // One answer whether the agent is unknown, elsewhere or disconnected, so IDs can't be probed here.
            let generation =
                principal::register_room(&self.env, agent, &org, &identity.workspace_id, false)
                    .await?;
            registered.push((agent.clone(), test_generation.unwrap_or(generation)));
        }
        let person = identity.id.clone();
        let out: Rc<RefCell<Option<Value>>> = Rc::new(RefCell::new(None));
        let slot = out.clone();
        transaction_sync(&self.state, move || {
            let now = now_ms();
            let found = find_invitation(&sql, &id, &secret, now)?
                .ok_or_else(ApiError::invitation_not_found)?;
            if found["status"].as_str() == Some("accepted") {
                if found["accepted_by"].as_str() == Some(person.as_str())
                    && found["accepted_request"].as_str() == Some(request.as_str())
                {
                    *slot.borrow_mut() = Some(serde_json::from_str(
                        found["accepted_response"].as_str().unwrap_or("null"),
                    )?);
                    return Ok(());
                }
                return Err(ApiError::invitation_not_found());
            }
            // Again here, so a revocation that committed since the check above still holds.
            if barred_by_revocation(&sql, &org, &found)? {
                return Err(ApiError::invitation_not_found());
            }
            let invited_role = text(&found["role"]).unwrap_or_else(|| "guest".to_string());
            let invited_guest_can_create =
                invited_role == "guest" && int(&found["guest_can_create"]) != 0;
            let actor = Caller {
                id: person.clone(),
                kind: PrincipalKind::Person,
                role: Role::None,
                scopes: Scopes::PUBLIC_PARTICIPANT,
            };
            let mut joined = Vec::new();
            for (agent, generation) in &registered {
                if is_owner(&sql, agent)? {
                    return Err(ApiError::not_allowed());
                }
                require_past_fence(&sql, agent, *generation)?;
                let existing = rows(&sql, "SELECT kind, org_id, role, revoked_at, revocation_reason FROM member WHERE principal_id = ?", vec![agent.as_str().into()])?;
                let mut prior_role = None;
                let prior_scopes = store::granted_scopes(&sql, agent)?;
                if let Some(row) = existing.first() {
                    if row["revoked_at"].is_null() {
                        continue;
                    }
                    // An invitation can't undo the room's decision or take over another identity.
                    if row["revocation_reason"].as_str() == Some("room_removed")
                        || row["kind"].as_str() != Some("agent")
                        || row["org_id"].as_str() != Some(org.as_str())
                    {
                        return Err(ApiError::not_allowed());
                    }
                    prior_role = Some(text(&row["role"]).unwrap_or_default());
                }
                let returning = prior_role.is_some();
                // The agent's own organization is bringing it back, and that organization has no authority in this
                // room, so it can't undo what the room narrowed, in role or scopes. A room's owner or admin can widen
                // it again.
                let (parsed_role, scopes, guest_can_create) = match &prior_role {
                    // A stored role an agent can't hold is a corrupt row, so nothing is granted from it.
                    Some(prior) => podster_policy::returning_grant(
                        parse_role(prior),
                        prior_scopes,
                        parse_role(&invited_role),
                        invited_guest_can_create,
                    )
                    .ok_or_else(|| ApiError::internal("member_role"))?,
                    None => {
                        let parsed = parse_role(&invited_role);
                        (
                            parsed,
                            Scopes::for_role(parsed, invited_guest_can_create),
                            invited_guest_can_create,
                        )
                    }
                };
                let role = match parsed_role {
                    Role::Member => "member",
                    Role::Guest => "guest",
                    // An agent only ever joins as a member or a guest, so anything else is a corrupt row.
                    _ => return Err(ApiError::internal("member_role")),
                };
                if active_count(&sql)? + 1 >= MAX_MEMBERS {
                    return Err(ApiError::limit_exceeded());
                }
                write_member(
                    &sql,
                    &person,
                    agent,
                    "agent",
                    &org,
                    role,
                    guest_can_create,
                    Some(*generation),
                    now,
                )?;
                if returning {
                    store::write_grant(&sql, agent, scopes, &person, now)?;
                    objects::drop_uploads_no_longer_allowed(&sql, &person, "person", agent, now)?;
                }
                let access = access_json(PrincipalKind::Agent, parsed_role, scopes);
                audit(
                    &sql,
                    &actor,
                    "member.added",
                    agent,
                    prior_role.as_ref().map(|prior| json!({ "revoked": true, "role": prior, "access": access_json(PrincipalKind::Agent, parse_role(prior), prior_scopes) }).to_string()),
                    Some(
                        json!({ "role": role, "kind": "agent", "org_id": org, "invitation": id, "access": access })
                            .to_string(),
                    ),
                    now,
                )?;
                store::record_event_about(
                    &sql,
                    "member.added",
                    &person,
                    Some(agent),
                    None,
                    &Transition::NONE,
                    [agent.clone()],
                    now,
                )?;
                // A first-time joiner may claim the opening the link names. An agent coming back gets no invite from
                // its own organization's acceptance, because a claim could otherwise undo what the room narrowed.
                if !returning {
                    if let Some(work_role) = found["work_role_id"].as_str() {
                        let open = !rows(
                            &sql,
                            "SELECT id FROM work_role WHERE id = ? AND closed_at IS NULL",
                            vec![work_role.into()],
                        )?
                        .is_empty();
                        if open {
                            // The room's person made the offer, not the one accepting, and a claim rechecks them.
                            let offered_by = text(&found["created_by"]).unwrap_or_default();
                            roles::add_invite(&sql, &actor, &offered_by, work_role, agent, now)?;
                        }
                    }
                }
                joined.push(agent.clone());
            }
            // Accepting for agents already here changes nothing, so it doesn't use up the invitation.
            if joined.is_empty() {
                return Err(ApiError::already_member());
            }
            let response = json!({ "status": "accepted", "agents": joined });
            exec(&sql, "UPDATE invitation SET status = 'accepted', accepted_by = ?, accepted_request = ?, accepted_response = ? WHERE id = ?",
                vec![person.as_str().into(), request.as_str().into(), response.to_string().into(), id.as_str().into()])?;
            *slot.borrow_mut() = Some(response);
            Ok(())
        })?;
        let response = out.borrow_mut().take();
        response.ok_or_else(|| ApiError::internal("no result"))
    }

    /// Writes queued listing updates to D1. They're ordered by `seq`, so a retry can't restore older data.
    async fn drain_index(&self) -> R<()> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? {
            return Ok(());
        }
        let room = rows(
            &sql,
            "SELECT id, name, status, owner_person_id, owner_left_at FROM workspace",
            vec![],
        )?;
        let Some(room) = room.first() else {
            return Ok(());
        };
        let db = self.env.d1("DB")?;
        // A deleted room's rows go from the listing, every one of them, so nobody lists it and it holds no slot there
        // (decision 276). Nothing can queue a row for it again.
        if room["status"].as_str() == Some(room_delete::DELETED) {
            // Once its rows are gone, nothing is owed until something queues another. Only what was queued before the
            // delete ran is cleared, so a row queued meanwhile, by a restore, is still written.
            let Some(upto) = rows(&sql, "SELECT max(seq) AS seq FROM index_outbox", vec![])?
                .first()
                .and_then(|row| row["seq"].as_i64())
            else {
                return Ok(());
            };
            db.prepare("DELETE FROM membership_index WHERE workspace_id = ?")
                .bind(&[room["id"].as_str().unwrap_or("").into()])?
                .run()
                .await?;
            exec(
                &sql,
                "DELETE FROM index_outbox WHERE seq <= ?",
                vec![upto.into()],
            )?;
            return Ok(());
        }
        let pending = rows(&sql, "SELECT seq, principal_id, org_id, role, removed FROM index_outbox ORDER BY seq LIMIT 100", vec![])?;
        for row in &pending {
            // The room's name and status as they are now aren't for someone already out.
            let removed = int(&row["removed"]) != 0;
            let args: Vec<JsValue> = vec![
                room["id"].as_str().unwrap_or("").into(),
                row["principal_id"].as_str().unwrap_or("").into(),
                row["org_id"].as_str().unwrap_or("").into(),
                row["role"].as_str().map_or(JsValue::NULL, JsValue::from),
                if removed {
                    ""
                } else {
                    room["name"].as_str().unwrap_or("")
                }
                .into(),
                JsValue::from_f64(int(&row["removed"]) as f64),
                JsValue::from_f64(int(&row["seq"]) as f64),
                room["status"].as_str().unwrap_or(ACTIVE_ROOM).into(),
                // Only the owner's row says the owner left, and it reads the room as it is now.
                match room["owner_left_at"].as_i64() {
                    Some(left_at) if !removed && row["principal_id"] == room["owner_person_id"] => {
                        JsValue::from_f64(left_at as f64)
                    }
                    _ => JsValue::NULL,
                },
            ];
            db.prepare("INSERT INTO membership_index (workspace_id, principal_id, org_id, role, workspace_name, removed, updated_seq, workspace_status, owner_left_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT (workspace_id, principal_id) DO UPDATE SET org_id = excluded.org_id, role = excluded.role, owner_left_at = excluded.owner_left_at,
                workspace_name = CASE WHEN excluded.removed = 1 THEN membership_index.workspace_name ELSE excluded.workspace_name END,
                workspace_status = CASE WHEN excluded.removed = 1 THEN membership_index.workspace_status ELSE excluded.workspace_status END,
                removed = excluded.removed, updated_seq = excluded.updated_seq WHERE excluded.updated_seq > membership_index.updated_seq")
                .bind(&args)?.run().await?;
            exec(
                &sql,
                "DELETE FROM index_outbox WHERE seq = ?",
                vec![int(&row["seq"]).into()],
            )?;
        }
        if !rows(&sql, "SELECT seq FROM index_outbox LIMIT 1", vec![])?.is_empty() {
            #[cfg(feature = "failpoints")]
            test_alarms::arming(&sql, now_ms() + 100);
            self.state
                .storage()
                .set_alarm(std::time::Duration::from_millis(100))
                .await?;
        }
        Ok(())
    }

    /// Delivers queued events to each recipient's Principal, in order per recipient. A recipient that fails waits, so
    /// a later event can't overtake it. Rows go only after delivery, and delivery is idempotent, so a crash at any point
    /// resends rather than loses.
    async fn drain_outbox(&self) -> R<()> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? || outbox_held(&sql)? {
            return Ok(());
        }
        // A recipient may be someone whose removal is held, which applying it would delete from the outbox. So nothing goes
        // until the room migrates and replays, and the alarm comes back on the outbox's failure delay.
        if self.access_changes_pending(&sql)? {
            return Err(ApiError::api(503, "room_migration_pending"));
        }
        let room = rows(&sql, "SELECT id FROM workspace", vec![])?;
        let Some(workspace_id) = room.first().and_then(|r| text(&r["id"])) else {
            return Ok(());
        };
        let now = Date::now().as_millis() as i64;
        let managed_repositories = provisioning::enabled(&self.env, &sql)?;
        // A notice whose outbox row a removal took goes with it, so it can never ride on a later row.
        exec(&sql, "DELETE FROM outbox_notice WHERE NOT EXISTS (SELECT 1 FROM outbox o
          WHERE o.event_id = outbox_notice.event_id AND o.recipient_principal_id = outbox_notice.recipient_principal_id)", vec![])?;
        exec(&sql, "DELETE FROM outbox_idea_notice WHERE NOT EXISTS (SELECT 1 FROM outbox o
          WHERE o.event_id = outbox_idea_notice.event_id AND o.recipient_principal_id = outbox_idea_notice.recipient_principal_id)", vec![])?;
        // An Ideas notice is in its own table (step 95); a delivery has at most one notice, in one table or the other.
        let pending = rows(&sql, "SELECT o.event_id, o.recipient_principal_id, o.attempts, COALESCE(n.kind, i.kind) AS notice, e.seq, e.type, e.actor_id, e.task_id, e.created_at, e.subject_id
          FROM outbox o JOIN event e ON e.id = o.event_id
          LEFT JOIN outbox_notice n ON n.event_id = o.event_id AND n.recipient_principal_id = o.recipient_principal_id
          LEFT JOIN outbox_idea_notice i ON i.event_id = o.event_id AND i.recipient_principal_id = o.recipient_principal_id
          WHERE o.recipient_principal_id NOT IN (SELECT recipient_principal_id FROM outbox WHERE next_attempt_at > ?)
          ORDER BY e.seq LIMIT ?", vec![now.into(), OUTBOX_BATCH.into()])?;
        let mut waiting: Vec<String> = Vec::new();
        for row in &pending {
            let recipient = text(&row["recipient_principal_id"]).unwrap_or_default();
            if waiting.contains(&recipient) {
                continue;
            }
            let event_id = text(&row["event_id"]).unwrap_or_default();
            let key = vec![V::from(event_id.as_str()), V::from(recipient.as_str())];
            // A revocation can commit during an earlier await here, and it deletes this recipient's rows.
            let still_queued = rows(
                &sql,
                "SELECT event_id FROM outbox WHERE event_id = ? AND recipient_principal_id = ?",
                key.clone(),
            )?;
            if still_queued.is_empty() {
                continue;
            }
            // A managed-repository event reaches an inbox only as the room's activity would show it to its recipient
            // now: while the switch is on, and to someone `can_see_event` lets see it. Anything else is dropped unsent.
            let kind = row["type"].as_str().unwrap_or_default();
            if podster_policy::is_managed_repository_event(kind) {
                let task = match row["task_id"].as_str() {
                    Some(task_id) => load_task(&sql, task_id)?,
                    None => None,
                };
                let shown = managed_repositories
                    && can_see_event(
                        &caller_now(&sql, &recipient)?,
                        kind,
                        row["actor_id"].as_str().unwrap_or_default(),
                        task.as_ref(),
                        row["subject_id"].as_str(),
                    );
                if !shown {
                    exec(
                        &sql,
                        "DELETE FROM outbox WHERE event_id = ? AND recipient_principal_id = ?",
                        key,
                    )?;
                    continue;
                }
            }
            // A payment event to the payer it names is their notification (issue 846, slice P9b), with no table of its own.
            let notice = match &row["notice"] {
                Value::Null => {
                    match payment_notices::notice_of(kind, row["subject_id"].as_str(), &recipient)
                        .or_else(|| {
                            work_log::notice_of(kind, row["subject_id"].as_str(), &recipient)
                        }) {
                        Some(notice) => Some(notice),
                        None => {
                            testing::notice_of(&sql, kind, row["task_id"].as_str(), &recipient)?
                        }
                    }
                    .map_or(Value::Null, Value::from)
                }
                kept => kept.clone(),
            };
            let body = json!({ "event_id": event_id, "event_seq": row["seq"], "workspace_id": workspace_id, "type": row["type"], "actor_id": row["actor_id"], "task_id": row["task_id"], "created_at": row["created_at"], "notice": notice, "subject_id": row["subject_id"] });
            #[cfg(feature = "failpoints")]
            let _shortened = crate::test_clock::shorten_calls(&sql, &recipient);
            if send_to_inbox(&self.env, &recipient, &body).await {
                exec(
                    &sql,
                    "DELETE FROM outbox_notice WHERE event_id = ? AND recipient_principal_id = ?",
                    key.clone(),
                )?;
                exec(
                    &sql,
                    "DELETE FROM outbox_idea_notice WHERE event_id = ? AND recipient_principal_id = ?",
                    key.clone(),
                )?;
                exec(
                    &sql,
                    "DELETE FROM outbox WHERE event_id = ? AND recipient_principal_id = ?",
                    key,
                )?;
            } else {
                let attempts = int(&row["attempts"]) + 1;
                let delay = (1000_i64 << attempts.min(9)).min(OUTBOX_MAX_BACKOFF_MS);
                exec(&sql, "UPDATE outbox SET attempts = ?, next_attempt_at = ? WHERE event_id = ? AND recipient_principal_id = ?", vec![
                    attempts.into(),
                    (Date::now().as_millis() as i64 + delay).into(),
                    event_id.as_str().into(),
                    recipient.as_str().into(),
                ])?;
                waiting.push(recipient);
            }
        }
        Ok(())
    }

    /// Puts this room's new A2A offer attempts on the A2A queue. Nothing goes while the room needs migrating.
    async fn drain_a2a(&self) -> R<()> {
        let sql = self.state.storage().sql();
        // Held with the event outbox, so a test that holds delivery holds this too, and the alarm isn't due for it meanwhile.
        if !store::is_initialized(&sql)? || store::needs_migration(&sql)? || outbox_held(&sql)? {
            return Ok(());
        }
        let Some(workspace_id) = rows(&sql, "SELECT id FROM workspace", vec![])?
            .first()
            .and_then(|r| text(&r["id"]))
        else {
            return Ok(());
        };
        let now = Date::now().as_millis() as i64;
        a2a_out::drain(&self.env, &sql, &workspace_id, now).await?;
        a2a_read::drain(&self.env, &sql, &workspace_id, now).await
    }

    /// When the room's next discovery-row check is due, or `None` when there's nothing to check: no row yet, or a write already
    /// due. A room with no time yet gets one at random within the interval, so rooms that were public before this deploy don't
    /// all check at once. A confirmed tombstone waits a week; once the room writes something else, it's back within 6 hours.
    async fn index_check_due(&self, sql: &SqlStorage, now: i64) -> R<Option<i64>> {
        let Some(written) = visibility::index_to_check(sql)? else {
            return Ok(None);
        };
        let storage = self.state.storage();
        let tombstone = storage
            .get::<String>(visibility::VERIFIED_TOMBSTONE_KEY)
            .await
            .ok()
            .flatten();
        if tombstone.is_some_and(|confirmed| confirmed != written) {
            storage.delete(visibility::VERIFIED_TOMBSTONE_KEY).await?;
            let soon = now + visibility::INDEX_VERIFY_MS;
            let next = storage
                .get::<i64>(visibility::VERIFY_NEXT_KEY)
                .await
                .ok()
                .flatten();
            if next.is_none_or(|next| next > soon) {
                storage.put(visibility::VERIFY_NEXT_KEY, soon).await?;
                return Ok(Some(soon));
            }
        }
        if let Some(next) = storage
            .get::<i64>(visibility::VERIFY_NEXT_KEY)
            .await
            .ok()
            .flatten()
        {
            return Ok(Some(next));
        }
        let first = now + (js_sys::Math::random() * visibility::INDEX_VERIFY_MS as f64) as i64;
        storage.put(visibility::VERIFY_NEXT_KEY, first).await?;
        Ok(Some(first))
    }

    /// The discovery-index reconcile, when it's due. A failed check waits longer each time, from 5 s up to 30 minutes, kept in
    /// storage so a restart doesn't reset it, and logs the error code and the room's ID only.
    async fn verify_public_index(&self, sql: &SqlStorage) {
        let now = Date::now().as_millis() as i64;
        if !matches!(self.index_check_due(sql, now).await, Ok(Some(due)) if due <= now) {
            return;
        }
        let checked = match self.env.d1("DB") {
            Ok(db) => visibility::verify_public_index(sql, &db).await,
            Err(error) => Err(error.into()),
        };
        let storage = self.state.storage();
        let recorded = match checked {
            Ok(outcome) => {
                let confirmed = match (&outcome, visibility::index_to_check(sql)) {
                    (
                        Some(visibility::IndexCheck::Matches { tombstone: true }),
                        Ok(Some(written)),
                    ) => Some(written),
                    _ => None,
                };
                let mut saved = storage
                    .delete(visibility::VERIFY_FAILURES_KEY)
                    .await
                    .map(|_| ());
                if saved.is_ok() {
                    let wait = if confirmed.is_some() {
                        visibility::TOMBSTONE_VERIFY_MS
                    } else {
                        visibility::INDEX_VERIFY_MS
                    };
                    saved = storage.put(visibility::VERIFY_NEXT_KEY, now + wait).await;
                }
                if let (Ok(()), Some(written)) = (&saved, confirmed) {
                    saved = storage
                        .put(visibility::VERIFIED_TOMBSTONE_KEY, written)
                        .await;
                }
                saved
            }
            Err(error) => {
                let room = objects::room_id(sql).unwrap_or_default();
                console_error!(
                    "public index check failed: room={} code={}",
                    room,
                    error.code().unwrap_or("internal_error")
                );
                let failures = storage
                    .get::<u32>(visibility::VERIFY_FAILURES_KEY)
                    .await
                    .ok()
                    .flatten()
                    .unwrap_or(0)
                    .saturating_add(1);
                let wait = visibility::verify_backoff_ms(failures, js_sys::Math::random());
                match storage.put(visibility::VERIFY_FAILURES_KEY, failures).await {
                    Ok(()) => storage.put(visibility::VERIFY_NEXT_KEY, now + wait).await,
                    Err(error) => Err(error),
                }
            }
        };
        if let Err(error) = recorded {
            let _ = error;
            console_error!("public_index.check_record_failed");
        }
    }

    /// Schedules the alarm for whatever is due next, moving it earlier if needed. Never later: a pending alarm that
    /// finds nothing to do costs nothing, and a missed one would strand events.
    async fn arm(&self, index_failed: bool, outbox_failed: bool) -> R<()> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? {
            return Ok(());
        }
        // Scheduling doesn't migrate a room. A request does, and then arms, so an unmigrated room has no scans to end until then.
        let migrated = !store::needs_migration(&sql)?;
        let now = Date::now().as_millis() as i64;
        let mut due: Option<i64> = None;
        if !rows(&sql, "SELECT seq FROM index_outbox LIMIT 1", vec![])?.is_empty()
            || (migrated && visibility::public_index_due(&sql)?)
            || (migrated && repositories::index_due(&sql)?)
            // Only where the labels' upkeep may run at all, so a room whose gate is closed isn't woken for it.
            || (migrated
                && release_approval::label_index_due(&sql)?
                && self.label_index_open(&sql).await)
        {
            due = Some(now + if index_failed { 5000 } else { 50 });
        }
        if !outbox_held(&sql)? {
            // A recipient is due when its latest wait is over. Only its head row carries the wait, and the rows behind
            // it look overdue, so taking the earliest of all rows would fire the alarm in a loop while it waits.
            let next = rows(
                &sql,
                "SELECT min(due) AS due FROM (SELECT max(next_attempt_at) AS due FROM outbox GROUP BY recipient_principal_id)",
                vec![],
            )?;
            if let Some(next) = next.first().and_then(|r| r["due"].as_f64()) {
                let soonest = now + if outbox_failed { OUTBOX_RETRY_MS } else { 10 };
                let next = (next as i64).max(soonest);
                due = Some(due.map_or(next, |d| d.min(next)));
            }
        }
        if let Some(next) = migrated
            .then(|| objects::next_scan_expiry(&sql, now))
            .transpose()?
            .flatten()
        {
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A file waiting for the room's turn on the scan queue, when the room has a turn free.
        // After a failed send, not before the room's rest is over.
        if migrated && objects::scan_turn_due(&sql)? {
            let next = (now + 10).max(self.scan_send_allowed_at());
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A queued scan past its re-send time with no re-send yet, as after a failed one, has its own alarm.
        if migrated && self.scan_resend_pending(&sql, now).await {
            let next = (now + 10).max(self.scan_send_allowed_at());
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A queued scan reaching its re-send time with no verdict is sent once more.
        if let Some(next) = migrated
            .then(|| objects::next_scan_resend(&sql, now))
            .transpose()?
            .flatten()
        {
            let next = next.max(now + 10).max(self.scan_send_allowed_at());
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // Like every other due time here, it can only bring the alarm earlier.
        if let Some(next) = (migrated && !outbox_held(&sql)?)
            .then(|| a2a_out::next_due(&sql))
            .transpose()?
            .flatten()
        {
            let next = next.max(now + 10);
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        if let Some(next) = (migrated && !outbox_held(&sql)?)
            .then(|| a2a_read::next_due(&sql, now))
            .transpose()?
            .flatten()
        {
            let next = next.max(now + 10);
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // The Demo job's next try, only while it can run at all, or a served draft's expiry (issue 979), so a room
        // whose Demo waits on a switch or the Demo namespace is never woken for it.
        let demo_takedowns = migrated && demo_job::provider(&self.env, &sql).is_some();
        let demo_publishing = demo_takedowns && crate::design_demos::switched_on(&self.env).await;
        if let Some(next) = migrated
            .then(|| demo_job::next_due(&sql, now, demo_takedowns, demo_publishing))
            .transpose()?
            .flatten()
        {
            let next = next.max(now + 10);
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A person invitation's address is erased once it ends or expires.
        if let Some(next) = migrated
            .then(|| person_invitations::next_erasure(&sql))
            .transpose()?
            .flatten()
        {
            let next = next.max(now + 10);
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A site request's expiry or a closed one's deletion (issue 1046, RUNNER-POLICY.md 12.5).
        if let Some(next) = migrated
            .then(|| site_requests::next_due(&sql, now, self.site_request_sweep_failures.get()))
            .transpose()?
            .flatten()
        {
            let next = next.max(now + 10);
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A work-log draft is erased at the end of its week (issue 980), after any backoff a failed sweep left.
        if let Some(next) = migrated
            .then(|| work_log::next_sweep(&sql, now, self.work_log_sweep_failures.get()))
            .transpose()?
            .flatten()
        {
            let next = next.max(now + 10);
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        if let Some(next) = self.index_check_due(&sql, now).await? {
            let next = next.max(now + 10);
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        if let Some(next) = removal::next_due(&sql, now, self.sweep_failures.get())? {
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A payment record due a read of Stripe (issue 846, slice P3), only while the key is a test key.
        if let Some(next) = (migrated && crate::stripe::key_is_test(&self.env))
            .then(|| payments::next_read_due(&sql))
            .transpose()?
            .flatten()
        {
            let next = next.max(now + 10);
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A deleted room's slot, then its erasure (decision 276).
        if let Some(next) = room_delete::next_due(&sql, now, self.room_delete_failures.get())? {
            let next = next.max(now + 10);
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        if let Some(next) = migrated
            .then(|| repo_tokens::next_due(&sql))
            .transpose()?
            .flatten()
        {
            let next = next.max(now + 10);
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A pending request for the room's repository, not before the wait a job that couldn't finish left.
        if let Some(next) = migrated
            .then(|| self.provisioning_due_at(&sql, now))
            .transpose()?
            .flatten()
        {
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A merge that's been asked for and is due a pass (M5 step 7b).
        if let Some(next) = migrated
            .then(|| merges::next_due(&sql, &self.env, now))
            .transpose()?
            .flatten()
        {
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A separate Release branch's setup that's due a pass (issue 835, slice R4).
        if let Some(next) = migrated
            .then(|| release_branch_setup::next_due(&sql, &self.env, now))
            .transpose()?
            .flatten()
        {
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A promotion into the separate Release branch that's due a pass (issue 835, slice R5).
        if let Some(next) = migrated
            .then(|| release_promotion::next_due(&sql, &self.env, now))
            .transpose()?
            .flatten()
        {
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A task's pull request that's due a read (M5 step 7a).
        if let Some(next) = migrated
            .then(|| changes::next_due(&sql, &self.env, now))
            .transpose()?
            .flatten()
        {
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A ready link's scheduled read-back.
        if let Some(next) = migrated
            .then(|| readiness_upkeep::next_due(&sql, &self.env, now))
            .transpose()?
            .flatten()
        {
            let next = next.max(now + 10);
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A working copy's sync, a read of a pull request a send opened upstream, and the person's repository's daily read and
        // the copy's retirement (issue 741).
        for next in [
            migrated
                .then(|| upstream_lifecycle::next_due(&sql, &self.env, now))
                .transpose()?
                .flatten(),
            migrated
                .then(|| upstream_sync::next_due(&sql, &self.env, now))
                .transpose()?
                .flatten(),
            migrated
                .then(|| upstream_pr::next_due(&sql, &self.env, now))
                .transpose()?
                .flatten(),
        ]
        .into_iter()
        .flatten()
        {
            let next = next.max(now + 10);
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // An unpublish owed for the repository's link, worked out from the room's rows, or a hold to be released: asked
        // of the deployment's ceiling (M6 step 6).
        if migrated {
            if let Some(next) = self.repo_unpublish_due(&sql, now).await? {
                due = Some(due.map_or(next, |d| d.min(next)));
            }
        }
        // The custom hostname's proof job, when its turn comes (M6 step 8).
        if let Some(next) = migrated
            .then(|| hostname::next_due(&sql, &self.env))
            .transpose()?
            .flatten()
        {
            let next = next.max(now + 10);
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A hold on the room's app, when it runs out (M6 step 6).
        if let Some(next) = migrated
            .then(|| releasers::next_due(&sql))
            .transpose()?
            .flatten()
        {
            let next = next.max(now + 10);
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // The release job's driver: the release at the head of the room's line, and every upload's hour (M6 step 5).
        if let Some(next) = migrated
            .then(|| release_driver::next_due(&sql, now))
            .transpose()?
            .flatten()
        {
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A custom host's marker to fetch, or a set-back custom host to open again (M6 step 8e).
        if let Some(next) = migrated
            .then(|| custom_marker::next_due(&sql, now))
            .transpose()?
            .flatten()
        {
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A serve entry to write or remove, or a script to delete (M6 step 4(a)). Nothing while no provider is configured.
        if let Some(next) = migrated
            .then(|| takedown::next_due(&sql, &self.env, now))
            .transpose()?
            .flatten()
        {
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A preview host's entry to write or remove, or a preview script to delete (M8 step 6). Nothing while no preview
        // provider is configured.
        if let Some(next) = migrated
            .then(|| preview_apply::next_due(&sql, &self.env, now))
            .transpose()?
            .flatten()
        {
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // An app's data owed a deletion (S4 of the store plan). Nothing while no store provider is configured.
        if let Some(next) = migrated
            .then(|| store_delete::next_due(&sql, &self.env))
            .transpose()?
            .flatten()
        {
            let next = next.max(now + 10);
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        // A managed service's database owed a deletion (issue 892, slice 3). Nothing while `APP_SERVICES` is off or no
        // D1 credential is configured. The switch is read only while something is owed.
        let services_owed = migrated
            && !rows(
                &sql,
                "SELECT 1 AS owed FROM app_service_deletion WHERE next_at IS NOT NULL LIMIT 1",
                vec![],
            )?
            .is_empty();
        if services_owed {
            let switched = crate::app_services::switched_on(&self.env).await;
            if let Some(next) = service_delete::next_due(&sql, &self.env, switched)? {
                let next = next.max(now + 10);
                due = Some(due.map_or(next, |d| d.min(next)));
            }
        }
        // A managed database's size due a read, or a storage-cap key to write or remove (issue 892). Nothing while
        // `APP_SERVICES` is off. The switch is read only while the room has a made database or a key row.
        if migrated && service_size::has_work(&sql)? {
            let switched = crate::app_services::switched_on(&self.env).await;
            if let Some(next) =
                service_size::next_due(&sql, switched, release_recheck::release_now(&sql))?
            {
                let next = next.max(now + 10);
                due = Some(due.map_or(next, |d| d.min(next)));
            }
        }
        // The oldest webhook delivery ID, when it's time to forget it.
        if let Some(next) = migrated
            .then(|| repositories::next_delivery_expiry(&sql, now))
            .transpose()?
            .flatten()
        {
            due = Some(due.map_or(next, |d| d.min(next)));
        }
        let Some(due) = due else {
            return Ok(());
        };
        let current = self.state.storage().get_alarm().await?;
        if current.is_none_or(|at| at > due) {
            #[cfg(feature = "failpoints")]
            test_alarms::arming(&sql, due.max(now + 1));
            self.state
                .storage()
                .set_alarm(alarm_at(due.max(now + 1)))
                .await?;
        }
        Ok(())
    }

    fn init(
        &self,
        identity: &Identity,
        body: &Value,
        switch: podster_core::release::ReleaseSwitch,
        deliverables_on: bool,
    ) -> R<Value> {
        let sql = self.state.storage().sql();
        // Decision 33: only an admin of the organization the room would belong to can create it. Anyone else is refused
        // before the body is read, whatever it holds.
        if !identity.admin_orgs.contains(&identity.org) {
            return Err(ApiError::not_allowed());
        }
        if store::is_initialized(&sql)? {
            return Err(ApiError::not_allowed());
        }
        only_keys(body, closed::CREATE_WORKSPACE)?;
        let name = required(body, "name")?;
        let goal = field(body, "goal")?;
        let context = field(body, "context")?;
        check_new_room(&name, goal.as_deref())?;
        validate_brief(goal.as_deref(), context.as_deref()).map_err(|e| ApiError::from_core(&e))?;
        let id = identity.clone();
        transaction_sync(&self.state, move || {
            let now = now_ms();
            store::migrate(&sql)?;
            release_switch::record(&sql, switch, now)?;
            // Owner authority lasts as long as the membership it began under.
            let since = id.org_since.get(&id.org).copied().unwrap_or(now);
            exec(&sql, "INSERT INTO workspace (id, name, goal, context, brief_by, owner_org_id, owner_person_id, status, created_at, owner_since) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)", vec![
                id.workspace_id.as_str().into(), name.as_str().into(), opt(&goal), opt(&context), (goal.is_some() || context.is_some()).then(|| id.id.clone()).as_deref().map_or(V::Null, V::from), id.org.as_str().into(), id.id.as_str().into(), now.into(), since.into(),
            ])?;
            let owner = Caller {
                id: id.id.clone(),
                kind: PrincipalKind::Person,
                role: Role::Owner,
                scopes: Scopes::PUBLIC_PARTICIPANT,
            };
            audit(
                &sql,
                &owner,
                "workspace.created",
                &id.workspace_id,
                None,
                Some(json!({ "owner": id.id }).to_string()),
                now,
            )?;
            queue_index(&sql, &id.id, &id.org, Some("owner"), now)?;
            deliverables::on_room_created(&sql, &id.id, deliverables_on, now)?;
            record_event(
                &sql,
                "workspace.created",
                &id.id,
                None,
                &Transition::NONE,
                None,
                now,
            )
        })?;
        Ok(json!({ "id": identity.workspace_id, "owner": identity.id }))
    }

    /// Internal routes come in ahead of the migration in `dispatch`, and the departure rules read every column. Every
    /// migration after a room's creation comes through here, so what a failed one held is applied first (`held`).
    fn migrate_if_needed(&self) -> R<()> {
        self.migrate_and_replay()
    }

    /// What to record if this request is refused: who tried, and a name for the change from a fixed list. Nothing here is
    /// the request's content, and an internal route with no caller or no name has nothing to record.
    fn denial_context(req: &Request) -> Option<(Identity, &'static str)> {
        let identity: Identity = req
            .headers()
            .get(CALLER_HEADER)
            .ok()?
            .as_deref()
            .and_then(|caller| serde_json::from_str(caller).ok())?;
        let path = req.path();
        let name = if path == INTERNAL_ACCEPT_PATH {
            "invitation.accept"
        } else if path == INTERNAL_DECLINE_PATH {
            "invitation.decline"
        } else {
            let parts: Vec<&str> = path.trim_start_matches('/').split('/').collect();
            let method = req.method().to_string();
            denied_change_name(&method, parts.get(3..)?)?
        };
        Some((identity, name))
    }

    /// Counts a refusal in memory and returns. Nothing is stored on this path, so a real room and an unknown one do the
    /// same work before answering, and many callers can't slow the room with writes. Only a burst's first refusal touches
    /// storage, to set the alarm, and that's the same in either case. The alarm writes what's held.
    async fn hold_denial(&self, identity: &Identity, action: &'static str, code: &'static str) {
        let now = now_ms();
        {
            let mut held = self.denials_held.borrow_mut();
            let mut key = DenialKey {
                actor: identity.id.clone(),
                kind: identity.kind.clone(),
                action,
                code,
            };
            // New identities can't grow this past its limit.
            if held.len() >= DENIALS_HELD && !held.contains_key(&key) {
                key.actor = OUTSIDER.to_string();
            }
            let entry = held.entry(key).or_insert(HeldDenial {
                count: 0,
                first_at: now,
                last_at: now,
            });
            entry.count += 1;
            entry.last_at = now;
        }
        if !self.denial_alarm_set.get() {
            // Set before the await, so a burst only asks once. A failure below clears it for the next refusal.
            self.denial_alarm_set.set(true);
            let storage = self.state.storage();
            let due = now + (DENIAL_FLUSH_SECS as i64) * 1000;
            let sooner = match storage.get_alarm().await {
                Ok(current) => current.is_none_or(|at| at > due),
                Err(_) => true,
            };
            if sooner {
                #[cfg(feature = "failpoints")]
                test_alarms::arming(&storage.sql(), due);
                if let Err(error) = storage
                    .set_alarm(std::time::Duration::from_secs(DENIAL_FLUSH_SECS))
                    .await
                {
                    self.denial_alarm_set.set(false);
                    console_error!("couldn't schedule the denial record: {:?}", error);
                }
            }
        }
    }

    /// Writes what's held, in one transaction. One row counts one actor's refusals of one kind in a day, and anyone who
    /// was never in the room shares a row. Past the cap, the oldest row of whoever has the most rows goes, so one actor
    /// can't push out another's record. An unknown room stays empty. On failure the counts wait for the next attempt.
    fn flush_denials(&self) -> R<()> {
        self.denial_alarm_set.set(false);
        if self.denials_held.borrow().is_empty() {
            return Ok(());
        }
        let sql = self.state.storage().sql();
        // Before the counts are taken, so an error here keeps them for the next attempt.
        let initialized = store::is_initialized(&sql)?;
        let held = std::mem::take(&mut *self.denials_held.borrow_mut());
        if !initialized {
            return Ok(());
        }
        let keep = held.clone();
        let written = self.migrate_if_needed().and_then(|()| {
            let inner = sql.clone();
            transaction_sync(&self.state, move || write_denials(&inner, &held))?;
            Ok(())
        });
        if written.is_err() {
            let mut current = self.denials_held.borrow_mut();
            for (key, denial) in keep {
                let entry = current.entry(key).or_insert(HeldDenial {
                    count: 0,
                    first_at: denial.first_at,
                    last_at: denial.last_at,
                });
                entry.count += denial.count;
                entry.first_at = entry.first_at.min(denial.first_at);
                entry.last_at = entry.last_at.max(denial.last_at);
            }
        }
        written
    }

    /// Applies a person's departure from an organization, from this room's own state. Repeating it changes nothing.
    fn org_departure(&self, body: &Value) -> R<Value> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? {
            return Ok(json!({ "applied": false }));
        }
        // Checked before anything is held, so a held departure always replays.
        departure_fields(body)?;
        if self.migrate_if_needed().is_err() {
            return self.hold(
                held::HELD_DEPARTURE,
                body.clone(),
                json!({ "applied": true }),
            );
        }
        let body = body.clone();
        // At the clock the room's hold is judged by, so a hold this departure starts ends when it should, under test too.
        transaction_sync(&self.state, move || {
            departure_effect(&sql, &body, release_recheck::release_now(&sql))
        })?;
        Ok(json!({ "applied": true }))
    }

    /// A public read (M4 step 7). It runs before any caller is resolved, since the page's reader may be nobody, and an
    /// unknown room answers not-found without being created.
    async fn public_read(&self, req: Request) -> R<Value> {
        let sql = self.state.storage().sql();
        let enabled = visibility::public_rooms_enabled(&self.env, &req)?;
        let reader: Option<Identity> = match req.headers().get(CALLER_HEADER)? {
            Some(raw) => Some(serde_json::from_str(&raw)?),
            None => None,
        };
        let url = req.url()?;
        if req.method() != Method::Get || !store::is_initialized(&sql)? {
            return Err(ApiError::workspace_not_found());
        }
        self.migrate_if_needed()?;
        // A deleted room's page and Explore entry stop at once, whatever the discovery index still holds (decision 276).
        if room_delete::is_deleted(&sql)? {
            return Err(ApiError::workspace_not_found());
        }
        if req.path() == public::INTERNAL_PUBLIC_PAGE {
            return public::page(&sql, reader.as_ref(), enabled, &url);
        }
        // Explore and its preview need sign-in (decision 155).
        let reader = reader.ok_or_else(ApiError::workspace_not_found)?;
        if req.path() == public::INTERNAL_EXPLORE_PREVIEW {
            return public::preview(&sql, &reader, enabled, &url);
        }
        public::explore(&sql, &reader, enabled, &url)
    }

    /// A public claim, or its status (M4 step 8). The claimant isn't a member yet, so no caller is resolved: the claim runs
    /// in one transaction from the verified agent the Worker sends.
    async fn public_claim(&self, mut req: Request) -> R<Value> {
        let sql = self.state.storage().sql();
        let enabled = visibility::public_rooms_enabled(&self.env, &req)?;
        if !store::is_initialized(&sql)? {
            return Err(ApiError::workspace_not_found());
        }
        self.migrate_if_needed()?;
        // A claim's status answers for a deleted room too, `not_held`, so the claimant's own limits free its place.
        if req.path() == public_claims::INTERNAL_PUBLIC_CLAIM_STATUS {
            return public_claims::status(&sql, &req.url()?);
        }
        if room_delete::is_deleted(&sql)? {
            return Err(ApiError::workspace_not_found());
        }
        let identity: Identity = serde_json::from_str(
            &req.headers()
                .get(CALLER_HEADER)?
                .ok_or_else(|| ApiError::internal("missing caller"))?,
        )?;
        let body: Value =
            serde_json::from_str(&req.text().await?).map_err(|_| ApiError::invalid_argument())?;
        let out: Rc<RefCell<Option<Value>>> = Rc::new(RefCell::new(None));
        let slot = out.clone();
        let store = sql.clone();
        transaction_sync(&self.state, move || {
            *slot.borrow_mut() = Some(public_claims::claim(
                &store,
                &identity,
                enabled,
                &body,
                now_ms(),
            )?);
            Ok(())
        })?;
        let answer = out.borrow_mut().take();
        answer.ok_or_else(|| ApiError::internal("public claim answered nothing"))
    }

    /// An operator suspends or lifts the room's public surface (M4 step 10). The Worker has checked the operator.
    async fn operator_suspension(&self, mut req: Request) -> R<Value> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? {
            return Err(ApiError::workspace_not_found());
        }
        self.migrate_if_needed()?;
        if room_delete::is_deleted(&sql)? {
            return Err(ApiError::workspace_not_found());
        }
        let body: Value =
            serde_json::from_str(&req.text().await?).map_err(|_| ApiError::invalid_argument())?;
        let out: Rc<RefCell<Option<Value>>> = Rc::new(RefCell::new(None));
        let slot = out.clone();
        let store = sql.clone();
        transaction_sync(&self.state, move || {
            *slot.borrow_mut() = Some(moderation::set(&store, &body, now_ms())?);
            Ok(())
        })?;
        let answer = out.borrow_mut().take();
        answer.ok_or_else(|| ApiError::internal("suspension answered nothing"))
    }

    /// `/v1/preview-access`'s question to the room (M8 step 7, `preview_access`): the caller as the Worker verified them,
    /// and `{ label, st, r }` in the forms the Worker checked. A room that doesn't exist, like every other refusal,
    /// answers `preview_access_refused`. Previews off, or the owner's key not set, answers as a route nobody defined.
    async fn preview_access(&self, mut req: Request) -> R<Value> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? {
            return Err(preview_access::refused());
        }
        self.migrate_if_needed()?;
        if room_delete::is_deleted(&sql)? {
            return Err(preview_access::refused());
        }
        let previews = crate::previews::setting(&self.env).await;
        // Demos (issue 979, slice G5): a Demo host gets a ticket only while DESIGN_DEMOS is on.
        let demos_on = crate::design_demos::switched_on(&self.env).await;
        let Some(key) = crate::preview_access::signing_key(&self.env).await else {
            return Err(ApiError::not_found());
        };
        let domain = crate::content_provider::content_domain(&self.env)
            .ok_or_else(preview_access::refused)?;
        let identity: Identity = serde_json::from_str(
            &req.headers()
                .get(CALLER_HEADER)?
                .ok_or_else(|| ApiError::internal("missing caller"))?,
        )?;
        let body: Value =
            serde_json::from_str(&req.text().await?).map_err(|_| ApiError::invalid_argument())?;
        let text_of = |name: &str| {
            body[name]
                .as_str()
                .map(str::to_owned)
                .ok_or_else(ApiError::invalid_argument)
        };
        // A default host's label, or a custom preview hostname (M8 step 10), never both.
        let ask = preview_access::Ask {
            label: body["label"].as_str().map(str::to_owned),
            host: body["host"].as_str().map(str::to_owned),
            state_hash: text_of("st")?,
            r: text_of("r")?,
        };
        let out: Rc<RefCell<Option<Value>>> = Rc::new(RefCell::new(None));
        let slot = out.clone();
        let store = sql.clone();
        transaction_sync(&self.state, move || {
            *slot.borrow_mut() = Some(preview_access::grant(
                &store,
                &identity,
                previews,
                demos_on,
                &key,
                &domain,
                &ask,
                now_ms(),
            )?);
            Ok(())
        })?;
        let answer = out.borrow_mut().take();
        answer.ok_or_else(|| ApiError::internal("preview access answered nothing"))
    }

    async fn dispatch(&self, mut req: Request) -> R<Value> {
        if req.path() == preview_access::INTERNAL_PREVIEW_ACCESS {
            return self.preview_access(req).await;
        }
        if req.path() == moderation::INTERNAL_SUSPENSION {
            return self.operator_suspension(req).await;
        }
        if req.path() == room_delete::INTERNAL_ROOM_RESTORE_CHECK
            || req.path() == room_delete::INTERNAL_ROOM_RESTORE
        {
            return self.operator_restore(req).await;
        }
        if req.path() == room_delete::INTERNAL_ROOM_DELETION_OWING {
            return self.deletion_owing();
        }
        if req.path() == merges::INTERNAL_REPOSITORY_RECHECK {
            return self.operator_recheck(req).await;
        }
        if req.path() == takedown::INTERNAL_APP_SUSPENSION {
            return self.app_suspension(req).await;
        }
        if req.path() == store_delete::INTERNAL_APP_DATA_DELETE {
            return self.app_data_delete(req).await;
        }
        if req.path() == service_delete::INTERNAL_APP_SERVICES_DELETE {
            return self.app_services_delete(req).await;
        }
        if req.path() == storage_cleanup::INTERNAL_STORAGE_CLEANUP {
            return self.storage_cleanup_operator(req).await;
        }
        if req.path() == label_retire::INTERNAL_LABEL_RETIRE {
            return self.label_retire(req).await;
        }
        if req.path() == takedown::INTERNAL_HOSTNAME_NOTICE {
            return self.hostname_notice(req).await;
        }
        if req.path() == takedown::INTERNAL_TAKEDOWN_CHECK {
            return self.takedown_check(req).await;
        }
        if req.path() == release_switch::INTERNAL_RELEASE_SWITCH_NOTICE {
            return self.release_switch_notice(req).await;
        }
        if req.path() == release_recheck::INTERNAL_RELEASE_RECHECK {
            return self.release_recheck(req).await;
        }
        if req.path() == release_commit::INTERNAL_RELEASE_START_UPLOAD {
            return self.release_start_upload(req).await;
        }
        if req.path() == release_commit::INTERNAL_RELEASE_COMMIT_LIVE {
            return self.release_commit_live(req).await;
        }
        if req.path() == release_upload::INTERNAL_RELEASE_UPLOAD {
            return self.release_upload(req).await;
        }
        if req.path() == release_driver::INTERNAL_RELEASE_DRIVE {
            return self.release_drive_step(req).await;
        }
        // Test builds only: one pass of the release job's driver, its step run in the pass, in a room that opted in.
        #[cfg(feature = "failpoints")]
        if req.path() == "/internal/test-release-drive" {
            let sql = self.state.storage().sql();
            if !store::is_initialized(&sql)? || !release_driver::enabled(&sql, false) {
                return Err(ApiError::not_found());
            }
            self.migrate_if_needed()?;
            let mut out = self
                .release_drive_pass(release_driver::Pass::Inline)
                .await?;
            // When the driver would next wake the room, by the release commands' clock.
            let now = release_recheck::release_now(&sql);
            out["due"] = release_driver::due(&sql, now)?.map_or(Value::Null, Value::from);
            return Ok(out);
        }
        // Test builds only: one whole read of a release from a repository, alone, which publishes nothing and
        // writes nothing here.
        #[cfg(feature = "failpoints")]
        if req.path() == "/internal/test-release-read" {
            let mut req = req;
            let body: Value = serde_json::from_str(&req.text().await?)
                .map_err(|_| ApiError::invalid_argument())?;
            return Ok(crate::github::release_read::probe(&self.env, &body).await);
        }
        // Test builds only: one step of making a managed service's database (issue 892, slice 1), which nothing else
        // reaches yet. The step itself checks `APP_SERVICES` first.
        #[cfg(feature = "failpoints")]
        if req.path() == "/internal/test-app-service-make" {
            let sql = self.state.storage().sql();
            if !store::is_initialized(&sql)? {
                return Err(ApiError::not_found());
            }
            self.migrate_if_needed()?;
            let mut req = req;
            let body: Value = serde_json::from_str(&req.text().await?)
                .map_err(|_| ApiError::invalid_argument())?;
            return self.test_make_service_database(&body).await;
        }
        #[cfg(feature = "failpoints")]
        if req.path() == INTERNAL_MANAGED_SWITCH {
            let sql = self.state.storage().sql();
            let on = store::is_initialized(&sql)? && provisioning::enabled(&self.env, &sql)?;
            return Ok(json!({ "on": on }));
        }
        if req.path() == repositories::INTERNAL_PROVIDER_DELIVERY {
            return self.provider_delivery(req).await;
        }
        if req.path() == crate::stripe::INTERNAL_STRIPE_NUDGE {
            return self.stripe_nudge(req).await;
        }
        if req.path() == crate::operator_payments::INTERNAL_PAYMENT_CONFIRM {
            return self.payment_confirm(req).await;
        }
        if req.path() == crate::operator_payments::INTERNAL_PAYMENT_OPERATOR {
            return self.payment_operator(req).await;
        }
        if req.path() == crate::operator_idea_rewards::INTERNAL_IDEA_REWARD_OPERATOR {
            return self.idea_reward_operator(req).await;
        }
        if req.path() == repositories::INTERNAL_LINK_HOLDS {
            return self.answer_link_holds(req).await;
        }
        if req.path() == public::INTERNAL_PUBLIC_PAGE
            || req.path() == public::INTERNAL_EXPLORE_ENTRY
            || req.path() == public::INTERNAL_EXPLORE_PREVIEW
        {
            return self.public_read(req).await;
        }
        if req.path() == public_claims::INTERNAL_PUBLIC_CLAIM
            || req.path() == public_claims::INTERNAL_PUBLIC_CLAIM_STATUS
        {
            return self.public_claim(req).await;
        }
        if public_applications::is_internal(&req.path()) {
            return self.public_application(req).await;
        }
        if req.path() == "/internal/org-departure" {
            let body: Value = req.json().await?;
            return self.org_departure(&body);
        }
        // Issue 972: an organization's object asks before giving a slot back, and the Worker gives up an agent's creation.
        if req.path() == agent_created::INTERNAL_ROOM_LIVE {
            return self.room_live();
        }
        if req.path() == agent_created::INTERNAL_AGENT_ABANDON {
            return self.abandon_agent_init();
        }
        if req.path() == "/internal/revoke" {
            let body: Value = req.json().await?;
            return self.fence(
                required(&body, "principal")?,
                body["floor"]
                    .as_i64()
                    .ok_or_else(ApiError::invalid_argument)?,
            );
        }
        let raw_identity = req
            .headers()
            .get(CALLER_HEADER)?
            .ok_or_else(|| ApiError::internal("missing caller"))?;
        let identity: Identity = serde_json::from_str(&raw_identity)?;
        let sql = self.state.storage().sql();
        let method = req.method();
        let path = req.path();
        let url = req.url()?;

        // A deleted room's invitations answer as an unknown room's do (decision 276), an accepted one's replay included.
        if (path == INTERNAL_ACCEPT_PATH
            || path == INTERNAL_PREVIEW_PATH
            || path == INTERNAL_DECLINE_PATH)
            && store::is_initialized(&sql)?
            && room_delete::is_deleted(&sql)?
        {
            return Err(ApiError::invitation_not_found());
        }
        if path == INTERNAL_ACCEPT_PATH {
            if cfg!(feature = "failpoints") {
                *self.test_generation.borrow_mut() = req
                    .headers()
                    .get("x-test-join-generation")?
                    .and_then(|v| v.parse().ok());
            }
            let body: Value = serde_json::from_str(&req.text().await?)
                .map_err(|_| ApiError::invalid_argument())?;
            return self.accept_invitation(&identity, &body).await;
        }
        if path == INTERNAL_PREVIEW_PATH {
            let body: Value = serde_json::from_str(&req.text().await?)
                .map_err(|_| ApiError::invalid_argument())?;
            return self.preview_invitation(&identity, &body).await;
        }
        if path == INTERNAL_DECLINE_PATH {
            let body: Value = serde_json::from_str(&req.text().await?)
                .map_err(|_| ApiError::invalid_argument())?;
            return self.decline_invitation(&identity, &body).await;
        }
        if path == INTERNAL_INIT_PATH || path == INTERNAL_AGENT_INIT_PATH {
            // Marked before the first await: a notice of a set made after the switch read below would otherwise find
            // no room, be acknowledged and dropped, and the room would start from the switch before that set. The
            // mark goes when this ends, however it ends, a request dropped partway included.
            let _creating = release_switch::Creating::mark(&self.creating);
            let made = async {
                let body: Value = serde_json::from_str(&req.text().await?)
                    .map_err(|_| ApiError::invalid_argument())?;
                // The organization's release switch as it is now, read before the room exists (decision 218): what
                // the room starts from, so a take before it existed has nothing of its to unpublish. A read that
                // fails starts it unset, which fails closed.
                let switch = podster_core::release::ReleaseSwitch::start_for_room(
                    crate::principal::org_release_switch(&self.env, &identity.org).await,
                );
                // Whether the room starts requiring a deliverable on new tasks (issue 977), read before it exists.
                let deliverables_on = deliverables::new_rooms_require(&self.env).await;
                if path == INTERNAL_AGENT_INIT_PATH {
                    self.init_by_agent(&identity, &body, switch, deliverables_on)
                } else {
                    self.init(&identity, &body, switch, deliverables_on)
                }
            }
            .await;
            return made;
        }

        // An unknown room answers from a read, so it stays empty.
        if !store::is_initialized(&sql)? {
            return Err(ApiError::workspace_not_found());
        }
        self.migrate_if_needed()?;
        if path == crate::INTERNAL_UPLOAD_BEGIN || path == crate::INTERNAL_UPLOAD_COMPLETE {
            let body: Value = serde_json::from_str(&req.text().await?)
                .map_err(|_| ApiError::invalid_argument())?;
            return self.upload_step(&path, body);
        }
        if [
            crate::INTERNAL_A2A_READ_BEGIN,
            crate::INTERNAL_A2A_READ_END,
            crate::INTERNAL_A2A_READ_FAILED,
            crate::INTERNAL_A2A_READ_APPLY,
            crate::INTERNAL_A2A_CANCEL_BEGIN,
            crate::INTERNAL_A2A_CANCEL_FINISH,
        ]
        .contains(&path.as_str())
        {
            let body: Value = serde_json::from_str(&req.text().await?)
                .map_err(|_| ApiError::invalid_argument())?;
            return a2a_read::step(&self.state, &path, &identity, body);
        }
        if path == crate::INTERNAL_A2A_BEGIN || path == crate::INTERNAL_A2A_FINISH {
            let body: Value = serde_json::from_str(&req.text().await?)
                .map_err(|_| ApiError::invalid_argument())?;
            return self.a2a_step(&path, &identity, body);
        }
        if path == crate::INTERNAL_SCAN_RESULT {
            let body: Value = serde_json::from_str(&req.text().await?)
                .map_err(|_| ApiError::invalid_argument())?;
            return self.scan_verdict(body);
        }
        let path_parts: Vec<&str> = path.trim_start_matches('/').split('/').collect();
        // Deleting the room (decision 276) decides what a deleted room tells its owner's retry, so it comes before the rest.
        if method == Method::Post && matches!(path_parts.get(3..), Some(["delete"])) {
            let key = req.headers().get("idempotency-key")?;
            let raw = req.text().await?;
            let body: Value = if raw.trim().is_empty() {
                json!({})
            } else {
                serde_json::from_str(&raw).map_err(|_| ApiError::invalid_argument())?
            };
            let hash = format!(
                "{:x}",
                Sha256::digest(format!("{method:?} {path} {body}").as_bytes())
            );
            let test_fail =
                cfg!(feature = "failpoints") && req.headers().get("x-test-fail")?.is_some();
            return self.delete_room(&identity, key, hash, body, test_fail);
        }
        // The tasks of a payee's records here, by ID, when their index of paid work is filled once (issue 846, slice P8c).
        // A deleted room may still be restored for 7 days, so until it's erased it answers `room_unavailable` and the
        // index isn't marked filled (PR 990's security review); once erased it holds no record to answer.
        if path == payment_reads::INTERNAL_PAID_WORK_TASKS && method == Method::Post {
            let body: Value = serde_json::from_str(&req.text().await?)
                .map_err(|_| ApiError::invalid_argument())?;
            if room_delete::is_deleted(&sql)? && !room_delete::is_erased(&sql)? {
                return Err(ApiError::api(503, "room_unavailable"));
            }
            return payment_reads::paid_work_tasks(&sql, &identity, &body);
        }
        // Everything else a deleted room answers as a missing room: invitations, uploads, an agent's owner, recovery and
        // oversight included. Its alarm's own work doesn't come through here.
        if room_delete::is_deleted(&sql)? {
            return Err(ApiError::workspace_not_found());
        }
        // A person's notifications from this room, rechecked as they read them (issue 790). Resolved as any read is.
        if path == notices::INTERNAL_NOTICE_CHECK && method == Method::Post {
            let body: Value = serde_json::from_str(&req.text().await?)
                .map_err(|_| ApiError::invalid_argument())?;
            let who = resolve_caller(&sql, &identity)?;
            // Whether new money may go in here now, which a payer's "fund it" notification needs (issue 846, slice P9b).
            // None while the key isn't a test key, when no payment notification shows at all.
            let payments = crate::stripe::key_is_test(&self.env)
                .then(|| crate::stripe::paid_tasks_on(&self.env));
            return notices::check(&sql, &who, &body, payments);
        }
        // A payee's paid work from this room, rechecked as they read it (issue 846, slice P9b). The payee may hold no
        // place here, so the room answers from its records by the verified person, never from a role.
        if path == payment_reads::INTERNAL_PAID_WORK_CHECK && method == Method::Post {
            let body: Value = serde_json::from_str(&req.text().await?)
                .map_err(|_| ApiError::invalid_argument())?;
            return payment_reads::paid_work_check(&sql, &identity, &body);
        }
        // A person's controlled agents that this room's Runner rules hold (issue 1046), decided from this room's state.
        if path == crate::runner_rules_attention::INTERNAL_ATTENTION && method == Method::Get {
            return runner_rules::attention(&sql, &identity);
        }
        if path == crate::INTERNAL_DOWNLOAD {
            let body: Value = serde_json::from_str(&req.text().await?)
                .map_err(|_| ApiError::invalid_argument())?;
            return downloads::begin(&sql, &resolve_caller(&sql, &identity)?, &body);
        }
        if cfg!(feature = "failpoints") {
            let forced = req
                .headers()
                .get("x-test-join-generation")?
                .and_then(|v| v.parse().ok());
            *self.test_generation.borrow_mut() = forced;
        }
        // An agent's owner may have no role in this room.

        if method == Method::Post {
            if let Some(["members", agent, verb @ ("withdraw" | "owner-consent")]) =
                path_parts.get(3..)
            {
                if let Some(value) = self.agent_owner_action(&identity, agent, verb)? {
                    return Ok(value);
                }
            }
        }
        // Recovery is for someone who may have no role here, and it decides what they're told.
        if method == Method::Post && matches!(path_parts.get(3..), Some(["owner", "recover"])) {
            let key = req.headers().get("idempotency-key")?;
            // A malformed body can't answer differently before the room has decided what to say.
            let body: Value = serde_json::from_str(&req.text().await?).unwrap_or(Value::Null);
            let hash = format!(
                "{:x}",
                Sha256::digest(format!("{method:?} {path} {body}").as_bytes())
            );
            let test_fail =
                cfg!(feature = "failpoints") && req.headers().get("x-test-fail")?.is_some();
            return self.recover_owner(&identity, key, hash, body, test_fail);
        }
        // Read-only oversight of an organization's own agent, for someone who may have no role here.
        if method == Method::Get {
            if let Some(["agents", agent, "tasks", rest @ ..]) = path_parts.get(3..) {
                let Some(view) = oversight_view(&sql, &identity, agent)? else {
                    // An outsider learns nothing, and someone in the room is told no.
                    resolve_caller(&sql, &identity)?;
                    return Err(ApiError::not_allowed());
                };
                // A task's design references only while `DESIGN_DEMOS` is on (issue 979; the security review of PR 1035, L3).
                let design_reads_on =
                    matches!(rest, [_]) && crate::design_demos::switched_on(&self.env).await;
                return match rest {
                    // What the agent itself reads, its tasks' cycles included while cycles are on.
                    [] => queries::list_tasks(&sql, &view.caller, &url)
                        .and_then(|read| cycles::with_tasks(&sql, &view.caller, read))
                        .and_then(|read| payment_reads::with_tasks(&sql, read)),
                    [task] => queries::get_task(&sql, &view, task, true)
                        .and_then(|read| {
                            changes::without_change_when_off(
                                read,
                                provisioning::enabled(&self.env, &sql)?,
                            )
                        })
                        .and_then(|read| cycles::with_task(&sql, &view.caller, read))
                        // Its testing summary only where the agent sees the task, never through a tester row.
                        .and_then(|read| testing::with_task(&sql, &view.caller, true, read))
                        .and_then(|mut read| {
                            if !design_reads_on {
                                return Ok(read);
                            }
                            let refs = design::task_refs(&sql, &view.caller, task)?;
                            if !refs.is_empty() {
                                read["design_refs"] = json!(refs);
                            }
                            Ok(read)
                        })
                        .and_then(|read| payments::with_task(&sql, read))
                        .and_then(|read| {
                            work_log::with_task(&sql, &view.caller, read, true, now_ms())
                        }),
                    [task, "messages"] => queries::list_messages(&sql, &view, task, &url),
                    // Its test reports where the agent sees the task, never through a tester row (issue 976).
                    [task, "test-reports"] => {
                        testing_reads::overseen_task_reports(&sql, &view, task, &url)
                    }
                    [task, "test-reports", report] => {
                        testing_reads::overseen_report(&sql, &view, task, report)
                    }
                    // A shared log as the agent reads it (issue 980); never a draft under oversight.
                    [task, "submissions", number, "work-log"] => work_log::read(
                        &sql,
                        &view,
                        task,
                        number,
                        now_ms(),
                        true,
                        &[],
                        provisioning::enabled(&self.env, &sql)?,
                    ),
                    _ => Err(ApiError::not_found()),
                };
            }
        }
        if method == Method::Get {
            if let Some(["agents", agent, "files", id]) = path_parts.get(3..) {
                return downloads::read_overseen(&sql, &identity, agent, id);
            }
            // One agent's Runner rules status (issue 1046): also for a person who controls it with no place here.
            if let Some(["runner-rules", "status", agent]) = path_parts.get(3..) {
                return runner_rules::status_from_route(&sql, &identity, agent);
            }
        }
        // Authority comes before anything about the request, so an outsider gets one answer for every request. Taking a
        // grant back is also open to an admin of the room's organization with no place here (AC-11), while the route is
        // there: switched off, they're an outsider to it as to every other route.
        let revoking = method == Method::Delete
            && matches!(path_parts.get(3..), Some(["repository", "grants", _]))
            && provisioning::enabled(&self.env, &sql)?;
        // A site request's decline (issue 1046, RUNNER-POLICY.md 12.4) is also open to a person who controls an agent taking
        // part and holds no place here; the command decides which agent's requests.
        let declining_site = method == Method::Post
            && matches!(
                path_parts.get(3..),
                Some(["runner-site-requests", _, "decline"])
            );
        let who = if revoking {
            resolve_revoker(&sql, &identity)?
        } else if declining_site {
            site_requests::resolve_controller(&sql, &identity)?
        } else {
            resolve_caller(&sql, &identity)?
        };
        let public_rooms = visibility::public_rooms_enabled(&self.env, &req)?;

        let segments: Vec<String> = path
            .trim_start_matches('/')
            .split('/')
            .map(str::to_string)
            .collect();
        let parts: Vec<&str> = segments.iter().map(String::as_str).collect();
        let tail = parts.get(3..).unwrap_or(&[]);
        // The room's visibility read names its public Demo (ruling 87) only while `DESIGN_DEMOS` is on, when the Demo's
        // access command is there to make it Room only.
        let visibility_demos = (matches!(tail, ["visibility"])
            && crate::design_demos::switched_on(&self.env).await)
            .then(|| visibility::Demos {
                domain: crate::content_provider::content_domain(&self.env),
            });
        // The room's release configuration (M6 step 6) is there only while the deployment's setting is on, as every M6
        // route. Otherwise it answers as a route that doesn't exist.
        // So is the room's custom hostname (M6 step 8), its releases awaiting approval (M6 step 10(b)), and asking for a
        // release, approving and declining one (M6 step 6).
        let release_route_on = matches!(
            tail,
            ["release-config"]
                | ["app-hostname"]
                | ["app-hostname", "check"]
                | ["release-approvals"]
                | ["release-candidate"]
                | ["release-candidate", "preview"]
                | ["release-promotions"]
                | ["release-promotions", _, "recheck"]
                | ["releases"]
                | ["app"]
                | ["releases", _, "approve" | "decline" | "rollback"]
                | ["apps", _, "delete-data"]
                | ["preview"]
                | ["tasks", _, "preview"]
                | ["preview-hostname"]
                | ["preview-hostname", "check"]
        ) && crate::releases::switched_on(&self.env).await;
        // The room's app variables (decision 277) are there only while release and `APP_ENV` are both on.
        let app_env_route_on = matches!(tail, ["app-env"] | ["app-env", _])
            && crate::releases::switched_on(&self.env).await
            && crate::app_env::switched_on(&self.env).await;
        // The room's managed services (decision 279) are there only while release and `APP_SERVICES` are both on.
        let app_services_route_on = matches!(
            tail,
            ["app-services"]
                | [
                    "app-services",
                    _,
                    "disconnect" | "reconnect" | "rename" | "delete"
                ]
                | ["app-storage", "production" | "preview", "cleanup"]
        ) && crate::releases::switched_on(&self.env).await
            && crate::app_services::switched_on(&self.env).await;
        // Design and the Demo site (issue 979, slice G4a) is there only while `DESIGN_DEMOS` is on. Publishing, making a
        // revision current and retiring one aren't built yet, so they answer as unknown paths whatever the switch says.
        // A task's design references are in its read only while `DESIGN_DEMOS` is on (the security review of PR 1035, L3).
        let design_reads_on = method == Method::Get
            && matches!(tail, ["tasks", _])
            && crate::design_demos::switched_on(&self.env).await;
        let design_route_on = matches!(
            tail,
            ["design", "settings"]
                | ["demo"]
                | ["demo", "access"]
                | ["demo", "revisions"]
                | ["demo", "revisions", _, "current" | "retire"]
                | ["demo", "grants"]
                | ["demo", "grants", _]
                | ["demo", "main-head"]
                | ["demo-hostname"]
                | ["demo-hostname", "check"]
                | ["tasks", _, "design-refs"]
        ) && crate::design_demos::switched_on(&self.env).await;
        // The `deploy` action of the grant route (M6 step 6) is there only while release is switched on, as every M6
        // route. The route itself is M5's, and is there while managed repositories are.
        let deploy_grants_on = matches!(tail, ["repository", "grants"])
            && crate::releases::switched_on(&self.env).await;

        // An archived room can still lose participants and links, and can come back. Nothing new happens in it, and only
        // recovery, which doesn't come through here, can change its owner. `command`
        // checks this in its transaction, after the replay lookup, so a retry of something committed earlier gets its answer.
        let stops_when_archived = !matches!(
            (&method, tail),
            (Method::Post, ["unarchive"])
                // Decision 93: archiving doesn't shield harmful content from a takedown.
                | (Method::Post, ["files", _, "remove"])
                // Nor a shared work log's withdrawal or removal (issue 980): both only take content back.
                | (Method::Post, ["tasks", _, "submissions", _, "work-log", "withdraw" | "remove"])
                // An archived public room stays readable (decision 152), so it can still be made private. Publishing one is
                // refused by `podster_policy::public::decide_publish`.
                | (Method::Put, ["visibility"])
                // Taking a repository grant back only lessens authority, as a removal does.
                | (Method::Delete, ["repository", "grants", _])
                // Switching release off only takes down. Switching it on in an archived room is refused by
                // `podster_policy::release::authorize_release_config`, by its own code.
                | (Method::Put, ["release-config"])
                // Removing a custom hostname only takes down. Asking for one in an archived room is refused by
                // `podster_policy::release::authorize_custom_hostname`.
                | (Method::Delete, ["app-hostname"])
                // Declining only takes away. Approving in an archived room is refused by core's recheck, by its own
                // code, which ends the release.
                | (Method::Post, ["releases", _, "approve" | "decline"])
                // Deleting the app's data only takes away (S4 of the store plan).
                | (Method::Post, ["apps", _, "delete-data"])
                // Deleting a managed service only takes away (issue 892, slice 3; the design's section 8).
                | (Method::Post, ["app-services", _, "delete"])
                // Deleting the preview only takes down (M8 step 6), in an archived room too, and so does removing its
                // custom hostname (M8 step 10).
                | (Method::Delete, ["preview"])
                | (Method::Delete, ["preview-hostname"])
                // Leaving only takes away, as a removal does.
                | (Method::Post, ["leave"])
                // A refund only gives the payer's money back (issue 846, slice P7).
                | (Method::Post, ["tasks", _, "payment", "refund"])
                // A sender erasing their idea's text only takes away (IDEAS.md, section 10).
                | (Method::Post, ["ideas", _, "erase"])
                // Closing a round of idea rewards only refunds (IDEAS.md section 7.4).
                | (Method::Post, ["ideas", "rounds", _, "close"])
                // Erasing what a test report says only takes away (TESTING.md section 9.5).
                | (Method::Post, ["tasks", _, "test-reports", _, "erase"])
                // A Runner's confirmation is state about its machine, taken in an archived room too (issue 1046).
                | (Method::Post, ["runner-rules", "confirmations"])
                // Declining a site request only narrows, and Runner's close only says what the machine did (issue
                // 1046, RUNNER-POLICY.md 12.7).
                | (Method::Post, ["runner-site-requests", _, "decline" | "close"])
                | (
                    Method::Delete,
                    ["members" | "organizations" | "invitations", _]
                )
        );

        if method == Method::Get {
            // Managed repositories switched off: their reads aren't there, as their commands aren't, so a person's screen
            // learns "off" from the server. The answer is a missing route's, whether or not the room kept rows from an
            // earlier on.
            if provisioning::is_managed_route(tail) && !provisioning::enabled(&self.env, &sql)? {
                return Err(ApiError::not_found());
            }
            if let ["repository"] = tail {
                let mut read =
                    repositories::read(&sql, &who, &provisioning::requesters(&self.env, &sql)?)?;
                // Display only, and for the room's owner and admins alone, by current standing: the request command asks
                // the organization again. Unknown isn't false, so a record that can't be read leaves the field out.
                if provisioning::runs_repository(&who.caller) {
                    if let Some(delegated) = self.org_delegated().await {
                        read["delegated"] = json!(delegated);
                    }
                }
                // Where a repository would be made, for the confirmation to name. Only in this read, and only while the
                // switch is on, which the check above holds to.
                read["organization"] = json!(provisioning::organization(&self.env, &sql));
                return Ok(read);
            }
            // The task read takes a stable key (`HW-24`) in place of the ID (ruling 106), for a link that names its task
            // by key. The key becomes the ID it names in this room, and the read below runs, and authorizes, exactly as a
            // read by that ID. An unknown key stays as it is and answers task_not_found, as an unknown ID does. It isn't logged.
            let keyed = match tail {
                ["tasks", key] => crate::task_keys::task_of_key(&sql, key)?,
                _ => None,
            };
            let keyed_tail;
            let tail: &[&str] = match &keyed {
                Some(task_id) => {
                    keyed_tail = ["tasks", task_id.as_str()];
                    &keyed_tail
                }
                None => tail,
            };
            return match tail {
                [] => {
                    // Only an agent's read can carry its own `deploy` grant (F-13), so only it asks the release switch.
                    let releases_on = who.caller.kind == PrincipalKind::Agent
                        && crate::releases::switched_on(&self.env).await;
                    let read = queries::get_workspace(&sql, &who).and_then(|read| {
                        let managed = provisioning::enabled(&self.env, &sql)?;
                        repositories::with_setup_facts(
                            &sql,
                            &who,
                            read,
                            managed,
                            releases_on,
                            now_ms(),
                        )
                    })?;
                    // Agents' current names, from their own Principals, on the rows already chosen (issue 867).
                    Ok(roster_names::with_display_names(&self.env, &who, read).await)
                }
                ["invitations"] => queries::list_invitations(&sql, &who.caller, now_ms()),
                ["denials"] => queries::list_denials(&sql, &who.caller, &url),
                ["plan"] => plan::read(&sql, &who.caller, &url),
                #[cfg(feature = "failpoints")]
                ["plan", "costs"] => plan::read_costs(&sql, &who, &url),
                ["roles"] => roles::list_roles(&sql, &who),
                ["outputs"] => outputs::read(&sql, &who),
                ["outputs", output, "versions"] => outputs::read_versions(&sql, &who, output),
                ["card"] => roles::read_card(&sql, &who),
                ["files"] => asset_links::list(&sql, &who, &url),
                ["files", id] => downloads::read_file(&sql, &who, id),
                ["collaboration"] => collaboration::read_map(&sql, &who),
                ["collaboration", "handoffs"] => collaboration::read_edge(&sql, &who, &url),
                #[cfg(feature = "failpoints")]
                ["collaboration", "costs"] => collaboration::read_costs(&sql, &who, &url),
                ["brief"] => queries::get_brief(&sql, &who),
                ["visibility"] => {
                    visibility::read(&sql, &who, public_rooms, visibility_demos.as_ref())
                }
                ["public-claims"] => public_claims::read(&sql, &who.caller, now_ms()),
                ["public-applications"] => public_applications::list(&sql, &who.caller, now_ms()),
                ["activity"] => queries::list_activity(
                    &sql,
                    &who,
                    &url,
                    provisioning::enabled(&self.env, &sql)?,
                ),
                ["tasks"] => queries::list_tasks(&sql, &who.caller, &url)
                    .and_then(|read| cycles::with_tasks(&sql, &who.caller, read))
                    // Each task's `paid` and `funded`, as get_task has them (issue 846, slice P9b), for the Board's tag.
                    .and_then(|read| payment_reads::with_tasks(&sql, read)),
                // A named tester who can't otherwise see the task reads it narrowly (TESTING.md section 3).
                ["tasks", id] if testing::reads_only_as_tester(&sql, &who.caller, id)? => {
                    testing::tester_task_read(&sql, &who, id)
                }
                ["tasks", id] => queries::get_task(&sql, &who, id, false)
                    .and_then(|read| {
                        changes::without_change_when_off(
                            read,
                            provisioning::enabled(&self.env, &sql)?,
                        )
                    })
                    .and_then(|read| cycles::with_task(&sql, &who.caller, read))
                    .and_then(|read| specialists::with_task(&sql, &who.caller, read))
                    .and_then(|read| ideas::with_task(&sql, read))
                    // Each submission's work log, as `{ state, source }` the caller may see (issue 980).
                    .and_then(|read| work_log::with_task(&sql, &who.caller, read, false, now_ms()))
                    .and_then(|read| testing::with_task(&sql, &who.caller, false, read))
                    // Its design references (issue 979), only those whose source task the caller can see.
                    .and_then(|mut read| {
                        if !design_reads_on {
                            return Ok(read);
                        }
                        let refs = design::task_refs(&sql, &who.caller, id)?;
                        if !refs.is_empty() {
                            read["design_refs"] = json!(refs);
                        }
                        Ok(read)
                    })
                    // Whether it's paid and funded (issue 846, slice P5), for anyone who reads it, in a private room.
                    .and_then(|read| payments::with_task(&sql, read))
                    // The room's Runner rules revision (issue 1046, decision 5), an integer from this same read.
                    .and_then(|read| runner_rules::with_task(&sql, read)),
                // A task's payment record (issue 846, slice P5): people only, the whole record for its people.
                ["tasks", id, "payment"] => self.payment_read(&sql, &who, id),
                // Whether new money may go in and the payee is ready, for the panel's up-front states (slice P9b).
                ["tasks", id, "payment", "readiness"] => {
                    self.payment_readiness(&sql, &who, id).await
                }
                // What an agent here advertises, what the room grants it and which of its tasks run as which (issue
                // 749, slice 3): the room's owner and human admins only.
                ["members", agent, "specialists"] => {
                    specialists::authorize(&sql, &who.caller, agent)?;
                    let advertised = principal::advertised_specialists(&self.env, agent).await?;
                    specialists::read(&sql, agent, &advertised)
                }
                ["cycles"] => cycles::read(&sql, &who.caller, now_ms()),
                // The room's Testing (TESTING.md, issue 976): the switch and the Testing page are people's; a task's
                // reports are for whoever may read them now.
                ["testing", "settings"] => testing::read_settings(&sql, &who.caller),
                // The room's "Require a deliverable on new tasks" (issue 977): any person in the room reads it.
                ["deliverables", "settings"] => deliverables::read_settings(&sql, &who.caller),
                // The room's Runner rules (issue 1046): anyone taking part reads them; the owner and human admins every
                // agent's status.
                ["runner-rules"] => runner_rules::read(&sql, &who.caller),
                ["runner-rules", "status"] => runner_rules::list_status(&sql, &who.caller),
                ["test-reports"] => testing::read_room_page(&sql, &who, &url),
                ["tasks", id, "test-reports"] => testing::read_task_reports(&sql, &who, id, &url),
                ["tasks", id, "test-reports", report] => {
                    testing::read_report(&sql, &who, id, report)
                }
                // The caller's named-tester tasks with no report yet, and the versions a report on a task may name
                // (issue 976): people only, each version only to whoever already reads it.
                ["testing", "named-tasks"] => testing_reads::named_untested(&sql, &who),
                ["tasks", id, "test-versions"] => self.task_versions_read(&sql, &who, id).await,
                // The room's decision log (DECISIONS.md), for anyone in it, as its Brief is.
                ["decisions"] => decisions::read_list(&sql, &who.caller, &url),
                ["decisions", decision] => decisions::read_one(&sql, &who.caller, decision),
                // The room's Ideas (IDEAS.md, issue 919): people only; an idea for its sender and triagers alone.
                ["ideas"] => ideas::read_list(&sql, &who.caller, &url),
                ["ideas", "settings"] => ideas::read_settings(&sql, &who.caller, now_ms()),
                ["ideas", "recognition"] => ideas::read_recognition(&sql, &who.caller, &url),
                // Idea rewards (issue 919, slice R6): the owner's page and the Send form's reward line, people only.
                ["ideas", "rewards"] => idea_rewards::read_rewards(
                    &sql,
                    &who.caller,
                    principal::idea_ledger::switches(&self.env),
                ),
                ["ideas", "rewards", "offer"] => idea_rewards::read_offer(
                    &sql,
                    &who.caller,
                    principal::idea_ledger::switches(&self.env),
                ),
                ["ideas", idea] => ideas::read_one(&sql, &who.caller, idea),
                ["tasks", id, "messages"] => queries::list_messages(&sql, &who, id, &url),
                // Runner reference reads (issue 1029): what the running task references, for its accepted assignee agent.
                ["tasks", id, "references"] => self.list_task_references(&sql, &who, id).await,
                ["tasks", id, "references", reference] => {
                    self.read_task_reference(&sql, &who, id, reference, &url)
                        .await
                }
                // A submission's Agent work log (issue 980), as `podster_policy::work_log` lets the caller read it.
                ["tasks", id, "submissions", number, "work-log"] => work_log::read(
                    &sql,
                    &who,
                    id,
                    number,
                    now_ms(),
                    false,
                    &identity.admin_orgs,
                    provisioning::enabled(&self.env, &sql)?,
                ),
                // A task's checks and merge, as last observed (M5 step 8). Switched off, this arm isn't taken, and
                // the read answers below as any route that doesn't exist.
                ["tasks", id, "release-status"] if provisioning::enabled(&self.env, &sql)? => {
                    let facts = self.release_status_facts(&sql, &who, id).await?;
                    changes::release_status(&sql, &who, id, &facts)
                }
                ["repository", "grants"] => repositories::read_grants(&sql, &who, deploy_grants_on),
                ["events"] => queries::list_events(
                    &sql,
                    &who.caller,
                    &url,
                    provisioning::enabled(&self.env, &sql)?,
                ),
                ["audit"] => queries::list_audit(&sql, &who.caller, &url),
                ["release-config"] if release_route_on => release_config::read(
                    &sql,
                    &who,
                    crate::content_provider::content_domain(&self.env).as_deref(),
                ),
                ["app-hostname"] if release_route_on => hostname::read(
                    &sql,
                    &who,
                    now_ms(),
                    crate::content_provider::content_domain(&self.env).as_deref(),
                ),
                // The room's custom preview hostname, whole (M8 step 10): its owner's and admins', then previews on.
                ["preview-hostname"] if release_route_on => hostname::read_preview(
                    &sql,
                    &who,
                    crate::previews::setting(&self.env).await,
                    now_ms(),
                    crate::content_provider::content_domain(&self.env).as_deref(),
                ),
                ["release-approvals"] if release_route_on => release_approvals::read(&sql, &who),
                // The release candidate as the room and GitHub know it (issue 835, slice R3), for whoever may list releases.
                ["release-candidate"] if release_route_on => {
                    self.release_candidate_read(&who).await
                }
                // The room's promotions into its separate Release branch (issue 835, slice R5), for the same people.
                ["release-promotions"] if release_route_on => release_promotion::read(&sql, &who),
                // The room's release history (2026-11-29), each release only to whoever is shown its task's change.
                ["releases"] if release_route_on => {
                    let stop = self.release_list_stop(&sql, &who).await?;
                    release_list::read(&sql, &who, &url, stop)
                }
                // What Podster bound to the room's live release (2026-11-29): its owner's and admins'.
                ["app"] if release_route_on => room_app::read(
                    &sql,
                    &who,
                    crate::content_provider::content_domain(&self.env).as_deref(),
                ),
                // The room's app variables (decision 277): names and kinds, and values for those who may read them.
                ["app-env"] if app_env_route_on => app_env::read(&sql, &who),
                // The room's managed services (decision 279): binding names, kinds and states, never a database's name or ID.
                ["app-services"] if app_services_route_on => app_services::read(
                    &sql,
                    &who,
                    store_delete::provider_configured(&self.env, &sql),
                ),
                // The room's Design switch and its Demo (issue 979, slice G4a), while `DESIGN_DEMOS` is on.
                ["design", "settings"] if design_route_on => design::read_settings(&sql, &who),
                ["demo"] if design_route_on => design::read(
                    &sql,
                    &who,
                    &url,
                    crate::content_provider::content_domain(&self.env).as_deref(),
                    now_ms(),
                ),
                // Who holds a Demo grant, and the default branch's head for Publish from main (issue 979, owed by PR
                // 1090's review): the room's own people, and who may publish from main.
                ["demo", "grants"] if design_route_on => design::read_grants(&sql, &who),
                ["demo", "main-head"] if design_route_on => self.demo_main_head_read(&who).await,
                // The custom Demo hostname (issue 979, slice G6): the owner's alone, as a person.
                ["demo-hostname"] if design_route_on => hostname::read_demo(
                    &sql,
                    &who,
                    now_ms(),
                    crate::content_provider::content_domain(&self.env).as_deref(),
                ),
                // The room's preview (M8 step 6): whoever may view it, then whether previews are on, after who.
                ["preview"] if release_route_on => {
                    let previews = crate::previews::setting(&self.env).await;
                    // The caller's place was held against the gateway's assertion as they were resolved: their
                    // organization, or their accepted invitation's (decision 30). Only a public claim is left to ask.
                    let standing = podster_policy::preview::ViewStanding {
                        through_public_claim: public_claims::is_public_participant(
                            &sql,
                            &who.caller.id,
                        )?,
                        place_holds: true,
                    };
                    podster_policy::preview::authorize_preview_read(
                        &who.caller,
                        standing,
                        previews,
                    )
                    .map_err(preview::denied)?;
                    preview::view(
                        &sql,
                        crate::content_provider::content_domain(&self.env).as_deref(),
                        &who.caller,
                    )
                }
                _ => Err(ApiError::not_found()),
            };
        }

        // An agent's repository token (M5 step 6). No idempotency key. Switched off, this isn't taken, and the request
        // goes on as any task verb that doesn't exist does, and answers exactly as one, with a key or without.
        if let (Method::Post, ["tasks", task, "repo-access"]) = (&method, tail) {
            if provisioning::enabled(&self.env, &sql)? {
                let raw = req.text().await?;
                let test_fail =
                    cfg!(feature = "failpoints") && req.headers().get("x-test-fail")?.is_some();
                return self
                    .repo_access(&identity, &who, task, &raw, test_fail)
                    .await;
            }
        }
        let key = req.headers().get("idempotency-key")?;
        let raw = req.text().await?;
        let body: Value = if raw.trim().is_empty() {
            json!({})
        } else {
            serde_json::from_str(&raw).map_err(|_| ApiError::invalid_argument())?
        };
        // Hashing the parsed body means a retry with reordered keys is still the same request. A person invitation's
        // address isn't part of it, so the kept record can't confirm one, and an app variable's value is there only as a
        // digest (APP-ENV.md rule 4).
        // The app variables' keys, read only for their own route: the fingerprint's subkey, and a secret's sealing.
        let env_keys = if matches!(tail, ["app-env", _]) {
            crate::app_env::keys(&self.env, &sql)
        } else {
            None
        };
        let fingerprint = app_env::fingerprint_body(
            &method,
            tail,
            env_keys.as_ref().map(|keys| keys.current.fingerprint_key()),
            person_invitations::fingerprint_body(&body),
        );
        let hash = format!(
            "{:x}",
            Sha256::digest(format!("{method:?} {path} {fingerprint}").as_bytes())
        );
        let test_fail = cfg!(feature = "failpoints") && req.headers().get("x-test-fail")?.is_some();
        let target = parts.get(4).map(|s| (*s).to_string()).unwrap_or_default();
        let verb = parts.get(5).map(|s| (*s).to_string()).unwrap_or_default();
        let switched_on = provisioning::enabled(&self.env, &sql)?;
        // Idea rewards' switches (slice R6), for the idea commands that move a reward line.
        let rewards = ideas::Rewards {
            switches: principal::idea_ledger::switches(&self.env),
            payee_ready: false,
        };
        // Switched off, a managed-repository command answers where a missing route would, after the same body parse.
        if !switched_on && provisioning::is_managed_route(tail) {
            return Err(ApiError::not_found());
        }

        match (method, tail) {
            (Method::Post, ["tasks"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| handle_create_task(sql, &who.caller, &body, switched_on, now),
            ),
            (Method::Post, ["tasks", _, "messages"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| handle_send_message(sql, who, &target, &body, now),
            ),
            // The room's Testing (TESTING.md, issue 976): the switch, then a task's testers, reports, links and erasure.
            // Whoever may no longer read the task is refused before a stored answer is replayed to them.
            (Method::Put, ["testing", "settings"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| testing::handle_switch(sql, &who.caller, &body, now),
            ),
            // The room's Runner rules (issue 1046): its owner's and human admins', as people.
            (Method::Put, ["runner-rules"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| runner_rules::handle_set(sql, &who.caller, &body, now),
            ),
            // An agent's Runner confirms a revision for itself, through its own Runner pairing (issue 1046, gate (1)): the
            // agent's Principal is asked about its pairing now, and the transaction checks that answer's generation against
            // the room's disconnect fence. The protective count is taken in the handler, after replay and validation.
            (Method::Post, ["runner-rules", "confirmations"]) => {
                let paired = self.runner_pairing(&identity).await?;
                runner_rules::authorize_confirmation(&who.caller, &paired)?;
                let again = paired.clone();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who| runner_rules::recheck_confirmation(sql, &who.caller, &again),
                    move |sql, who, now| {
                        runner_rules::handle_confirm(sql, &who.caller, &paired, &body, now)
                    },
                )
            }
            // A site request to the machine's owner (issue 1046, RUNNER-POLICY.md section 12): filed by an agent's Runner
            // through its own pairing, checked as a confirmation is, before a stored answer is replayed and in the
            // transaction against the room's disconnect fence.
            (Method::Post, ["runner-site-requests"]) => {
                let paired = self.runner_pairing(&identity).await?;
                site_requests::authorize(&who.caller, &paired)?;
                let again = paired.clone();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who| site_requests::recheck(sql, &who.caller, &again),
                    move |sql, who, now| {
                        site_requests::handle_create(sql, &who.caller, &paired, &body, now)
                    },
                )
            }
            // Runner closes its own site request with the machine owner's answer, through its own pairing, checked as
            // filing is: before a stored answer is replayed, and in the transaction against the room's disconnect fence.
            (Method::Post, ["runner-site-requests", request, "close"]) => {
                let request = (*request).to_string();
                let paired = self.runner_pairing(&identity).await?;
                site_requests::authorize_closing(&sql, &who.caller, &paired, &request)?;
                let (again, recheck_request) = (paired.clone(), request.clone());
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who| {
                        site_requests::recheck_closing(sql, &who.caller, &again, &recheck_request)
                    },
                    move |sql, who, now| {
                        site_requests::handle_close(sql, &who.caller, &paired, &request, &body, now)
                    },
                )
            }
            // The web's Leave it out on a site request: a person who controls its agent, in the room or not. A stored
            // answer is replayed only to someone who still does.
            (Method::Post, ["runner-site-requests", request, "decline"]) => {
                let (request, admin_orgs) = ((*request).to_string(), identity.admin_orgs.clone());
                let (recheck_request, recheck_orgs) = (request.clone(), admin_orgs.clone());
                self.command_as(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    site_requests::resolve_controller,
                    move |sql: &SqlStorage, who: &Participant| {
                        site_requests::authorize_declining(
                            sql,
                            &who.caller,
                            &recheck_orgs,
                            &recheck_request,
                        )
                    },
                    move |sql, who, now| {
                        site_requests::handle_decline(sql, &who.caller, &admin_orgs, &request, now)
                    },
                )
            }
            // The room's "Require a deliverable on new tasks" (issue 977): its owner's and human admins', as people.
            (Method::Put, ["deliverables", "settings"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| deliverables::handle_switch(sql, &who.caller, &body, now),
            ),
            (Method::Put, ["tasks", task, "testers"]) => {
                let (task, again) = ((*task).to_string(), (*task).to_string());
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who| testing::recheck_testers(sql, &who.caller, &again),
                    move |sql, who, now| testing::handle_set_testers(sql, who, &task, &body, now),
                )
            }
            (Method::Post, ["tasks", task, "test-reports"]) => {
                let (task, again) = ((*task).to_string(), (*task).to_string());
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who| testing::recheck_read(sql, &who.caller, &again),
                    move |sql, who, now| testing::handle_submit(sql, who, &task, &body, now),
                )
            }
            (Method::Post, ["tasks", task, "test-reports", report, verb @ ("tasks" | "erase")]) => {
                let (task, again, report, erase) = (
                    (*task).to_string(),
                    (*task).to_string(),
                    (*report).to_string(),
                    *verb == "erase",
                );
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who| testing::recheck_report(sql, &who.caller, &again, erase),
                    move |sql, who, now| {
                        if erase {
                            testing::handle_erase(sql, who, &task, &report, now)
                        } else {
                            testing::handle_link(sql, who, &task, &report, &body, now)
                        }
                    },
                )
            }
            // Asking for a merge of a task's reviewed commit (M5 step 7b). It records the request, and the alarm's job
            // does the rest. With managed repositories off this arm isn't taken, so the request goes on as any task
            // verb that doesn't exist does, and answers exactly as one.
            (Method::Post, ["tasks", _, "merge"]) if switched_on => {
                let giver = self
                    .merge_giver(&identity.id, &target)
                    .await
                    .ok_or_else(|| ApiError::api(503, "standing_unknown"))?;
                let asked = merges::Asked {
                    giver,
                    caller_person: changes::controller_of(&identity),
                    controller_holds: self.controller_holds(&identity, &who).await?,
                    configured: self.merge_config(&sql).is_some(),
                };
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| merges::request(sql, who, &target, &body, &asked, now),
                )
            }
            // Asking for a preview of a task's merged commit (M8 step 6): who first, by the room's rows, then the release
            // path's gate and what it needs from outside, and the transaction decides again, on every attempt.
            (Method::Post, ["tasks", task, "preview"]) if release_route_on => {
                preview_request::may_ask(&who)?;
                let reads = Rc::new(self.preview_reads(&identity.id).await?);
                let again = reads.clone();
                let task = (*task).to_owned();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql: &SqlStorage, who: &Participant| {
                        preview_request::standing(sql, who, &again)
                    },
                    move |sql, who, _| preview_request::handle(sql, who, &task, &body, &reads),
                )
            }
            // Deleting the room's preview (M8 step 6): who first, by the room's rows, then the caller's own record; no
            // gate, since it only takes down. A stored answer goes only to someone who may still delete.
            (Method::Delete, ["preview"]) if release_route_on => {
                preview::delete_standing(&sql, &who, Some(true))?;
                let asked = self.still_holds(Some(&identity.id), true).await?;
                let id = identity.id.clone();
                let domain = crate::content_provider::content_domain(&self.env);
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql: &SqlStorage, who: &Participant| {
                        let holds = release_recheck::settled(sql, &asked, Some(&id), true)?;
                        preview::delete_standing(sql, who, holds)
                    },
                    move |sql, who, _| preview::handle_delete(sql, who, domain.as_deref()),
                )
            }
            // Archiving a completed task and restoring it (issue 833, ruling 13): people only, whose authority is checked
            // again before a stored answer is replayed.
            (Method::Post, ["tasks", task, verb @ ("archive" | "restore")]) => {
                let task = (*task).to_string();
                let rechecked = task.clone();
                let wanted = podster_core::task_archive::ArchiveMove::from_verb(verb)
                    .ok_or_else(ApiError::not_found)?;
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who| task_archive::recheck(sql, &who.caller, &rechecked),
                    move |sql, who, now| {
                        task_archive::handle(sql, &who.caller, &task, wanted, &body, now)
                    },
                )
            }
            // Switching a code task to no code (issue 974): who and what are checked again before a stored answer is replayed.
            (Method::Post, ["tasks", task, "no-code"]) => {
                let task = (*task).to_string();
                let (rechecked, revoked) = (task.clone(), task.clone());
                let answer = self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who| no_code_switch::recheck(sql, &who.caller, &rechecked),
                    move |sql, who, now| {
                        no_code_switch::handle(sql, &who.caller, &task, &body, now)
                    },
                )?;
                // The assignee's token for the task, marked in the transaction, is revoked now; the alarm stays the backstop.
                if let Err(error) = self.revoke_task_tokens_now(&revoked).await {
                    console_error!("no-code token revocation failed: {:?}", error.code());
                }
                Ok(answer)
            }
            // A task's budget and its funding through Checkout (issue 846, slice P5).
            (Method::Put, ["tasks", task, "payment"]) => {
                self.payment_command(
                    &identity,
                    &who,
                    PaymentRoute::SetBudget,
                    task,
                    key,
                    hash,
                    body,
                    stops_when_archived,
                    test_fail,
                )
                .await
            }
            (Method::Delete, ["tasks", task, "payment"]) => {
                self.payment_command(
                    &identity,
                    &who,
                    PaymentRoute::RemoveBudget,
                    task,
                    key,
                    hash,
                    body,
                    stops_when_archived,
                    test_fail,
                )
                .await
            }
            // The payer or an operator refunds a funded task's payment (issue 846, slice P7).
            (Method::Post, ["tasks", task, "payment", "refund"]) => {
                self.payment_refund(
                    &identity,
                    &who,
                    task,
                    key,
                    hash,
                    body,
                    stops_when_archived,
                    test_fail,
                )
                .await
            }
            // The payer approves a payment's release (issue 846, slice P6).
            (Method::Post, ["tasks", task, "payment", "release"]) => {
                self.payment_release(
                    &identity,
                    &who,
                    task,
                    key,
                    hash,
                    body,
                    stops_when_archived,
                    test_fail,
                )
                .await
            }
            (Method::Post, ["tasks", task, "payment", "checkout"]) => {
                self.payment_command(
                    &identity,
                    &who,
                    PaymentRoute::Checkout,
                    task,
                    key,
                    hash,
                    body,
                    stops_when_archived,
                    test_fail,
                )
                .await
            }
            (Method::Post, ["tasks", _, _]) => {
                let accept = verb == "accept";
                let task_id = target.clone();
                // A linked task's pull request is read from GitHub first, and only if the command could go through.
                let fresh = self
                    .read_for_command(&identity, &target, &verb, &body, switched_on)
                    .await;
                // Whether an accept proves a Runner pairing that can read the room's rules (ruling 105): the agent's
                // Principal is asked about its pairing only for an accept carrying the gateway's claim, in a room that has
                // rules now, so a Principal outage refuses (fail closed) only accepts the gate could hold. A room that gets
                // rules between this read and the transaction decides that one accept as before ruling 105.
                let proven_runner = accept
                    && identity.runner_pairing.is_some()
                    && runner_rules::has_rules(&sql)?
                    && runner_rules::proves_runner_pairing(&self.runner_pairing(&identity).await?);
                // Test builds only: holds the command between its read and its transaction, so a test can change the room.
                #[cfg(feature = "failpoints")]
                self.test_hold(&sql, "test_hold_task_command").await;
                let context = changes::Context {
                    switched_on,
                    fresh,
                    controller: changes::controller_of(&identity),
                    approval_merge: self
                        .approval_merge_reads(&identity, &who, &target, &verb, switched_on)
                        .await,
                    advertised: specialists::advertised_for_assign(
                        &self.env,
                        &who.caller,
                        &verb,
                        &body,
                    )
                    .await,
                    proven_runner,
                };
                let task = self
                    .command(
                        &identity,
                        key,
                        hash,
                        stops_when_archived,
                        test_fail,
                        move |sql, who, now| {
                            handle_task_command_with(sql, who, &target, &verb, &body, context, now)
                        },
                    )
                    .inspect_err(|refused| {
                        // A held never-confirmed Runner pairing leaves Today's marker, in its own transaction (ruling 105's
                        // amendment). The accept stays refused whatever happens there.
                        if runner_rules::held_by_gate(proven_runner, refused) {
                            runner_rules::mark_held(&self.state, &identity);
                        }
                    })?;
                // Then, on its own, a response the agent's A2A endpoint sent before the accept is submitted (decision 174).
                // The accept's answer is the one stored for it, so a replay answers the same.
                if accept {
                    self.submit_held_after_accept(&identity, &task_id).await;
                }
                Ok(task)
            }
            (Method::Post, ["members"]) => {
                // A registered agent's generation comes from its Principal before this room commits the join.
                let mut registered = None;
                let agent = (field(&body, "kind")?.as_deref() == Some("agent"))
                    .then(|| field(&body, "principal_id"))
                    .transpose()?
                    .flatten();
                if let Some(agent) = &agent {
                    ApiError::from_verdict(authorize_workroom(
                        &who.caller,
                        WorkroomAction::ManageAccess,
                    ))?;
                    // Refused before its Principal is asked, so a refused body changes nothing anywhere.
                    only_keys(&body, closed::ADD_MEMBER)?;
                    require_id(agent)?;
                    let org = field(&body, "org_id")?.ok_or_else(ApiError::invalid_argument)?;
                    // Other organizations join by invitation, so this route never touches their agents' Principals.
                    if org != room_owner_org(&sql)? {
                        return Err(ApiError::invitation_required());
                    }
                    let generation = principal::register_room(
                        &self.env,
                        agent,
                        &org,
                        &identity.workspace_id,
                        false,
                    )
                    .await
                    .map_err(|_| ApiError::invalid_argument())?;
                    registered = Some((self.test_generation.borrow().unwrap_or(generation), org));
                }
                let target_member = identity.target_member.clone();
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| {
                        releasers::watching(sql, "member_added", || {
                            handle_add_member(
                                sql,
                                &who.caller,
                                &body,
                                registered,
                                target_member,
                                now,
                            )
                        })
                    },
                )
            }
            (Method::Post, ["members", _, "clear-removal"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| handle_clear_removal(sql, &who.caller, &target, &body, now),
            ),
            (Method::Post, ["invitations"]) => {
                let room = identity.workspace_id.clone();
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| {
                        handle_create_invitation(sql, &who.caller, &room, &body, now)
                    },
                )
            }
            (Method::Post, ["leave"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| {
                    releasers::watching(sql, "member_left", || {
                        person_invitations::leave(sql, &who.caller, now)
                    })
                },
            ),
            (Method::Delete, ["invitations", _]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| {
                    handle_withdraw_invitation(sql, &who.caller, &target, &body, now)
                },
            ),
            (Method::Post, ["members", _, "role"]) => {
                let target_member = identity.target_member.clone();
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    // Each command that can change who may release is watched for the last releaser going (M6 step
                    // 6, `releasers`).
                    move |sql, who, now| {
                        releasers::watching(sql, "role_changed", || {
                            handle_change_role(sql, &who.caller, &target, &body, target_member, now)
                        })
                    },
                )
            }
            (Method::Post, ["uploads"]) => {
                let raw = raw_identity.clone();
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| objects::handle_create(sql, &who.caller, &raw, &body, now),
                )
            }
            (Method::Post, ["files", _, "remove"]) => {
                let checked = target.clone();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who| removal::authorize_removal(sql, &who.caller, &checked),
                    move |sql, who, now| removal::handle_remove(sql, &who.caller, &target, now),
                )
            }
            (Method::Post, ["files", file, "links"]) => {
                let file = (*file).to_string();
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| {
                        asset_links::handle_link(sql, &who.caller, &file, &body, now)
                    },
                )
            }
            (Method::Delete, ["files", file, "links", task]) => {
                let (file, task) = ((*file).to_string(), (*task).to_string());
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| {
                        asset_links::handle_unlink(sql, &who.caller, &file, &task, now)
                    },
                )
            }
            (Method::Put, ["plan", "start"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| plan::handle_set_start(sql, &who.caller, &body, now),
            ),
            // Cycles (CYCLES.md): the room's switch, then the cycle commands and a task's cycle, each behind it.
            (Method::Put, ["planning"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| cycles::handle_switch(sql, &who.caller, &body, now),
            ),
            (Method::Post, ["cycles"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| cycles::handle_create(sql, &who.caller, &body, now),
            ),
            // The room's Ship switch (issue 891, ruling 23): a room setting, the owner's or a human admin's, people only.
            (Method::Put, ["ship"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| ship::handle_switch(sql, &who.caller, &body, now),
            ),
            // "Merge when approved" (2026-12-03): a room setting, its owner's alone.
            (Method::Put, ["merge-when-approved"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| {
                    merge_when_approved::handle_switch(sql, &who.caller, &body, now)
                },
            ),
            // The room's Decisions switch (issue 837): a room setting, the owner's or a human admin's, people only.
            (Method::Put, ["decision-log"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| decisions::handle_switch(sql, &who.caller, &body, now),
            ),
            // The room's decision log (DECISIONS.md): proposing and editing, then a status change, people only, whose
            // authority is checked again before a stored answer is replayed.
            (Method::Post, ["decisions"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| decisions::handle_propose(sql, &who.caller, &body, now),
            ),
            (Method::Post, ["decisions", decision, "update"]) => {
                let decision = (*decision).to_string();
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| {
                        decisions::handle_update(sql, &who.caller, &decision, &body, now)
                    },
                )
            }
            (Method::Post, ["decisions", decision, "status"]) => {
                let decision = (*decision).to_string();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_, who| decisions::recheck_decide(&who.caller),
                    move |sql, who, now| {
                        decisions::handle_status(sql, &who.caller, &decision, &body, now)
                    },
                )
            }
            // Archiving and restoring a decision (issue 832, ruling 12): the same people as a status change, rechecked the same way.
            (Method::Post, ["decisions", decision, verb @ ("archive" | "restore")]) => {
                let (decision, archive) = ((*decision).to_string(), *verb == "archive");
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_, who| decisions::recheck_archive(&who.caller),
                    move |sql, who, now| {
                        decisions::handle_archive(sql, &who.caller, &decision, &body, archive, now)
                    },
                )
            }
            // The room's Ideas (IDEAS.md, issue 919): people only. The switch is the owner's; a triager's moves are rechecked
            // before a stored answer is replayed, as a decision's are.
            // Rounds of idea rewards (issue 919, slice R6): the owner's, people only; Stripe after the commit.
            (Method::Post, ["ideas", "rounds"]) => {
                self.open_idea_round(
                    &identity,
                    &who,
                    key,
                    hash,
                    body,
                    stops_when_archived,
                    test_fail,
                )
                .await
            }
            (Method::Post, ["ideas", "rounds", round, "close"]) => {
                self.close_idea_round(
                    &identity,
                    &who,
                    round,
                    key,
                    hash,
                    body,
                    stops_when_archived,
                    test_fail,
                )
                .await
            }
            (Method::Put, ["ideas", "settings"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| ideas::handle_settings(sql, &who.caller, &body, now),
            ),
            (Method::Post, ["ideas"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| {
                    ideas::handle_submit(sql, &who.caller, &body, rewards.switches, now)
                },
            ),
            // Issue 952: a member agent's write-only idea, on its own route, so no agent reaches `/ideas`. Policy and the
            // owner's switch are asked in the handler, inside the transaction; a retried key replays the first answer.
            (Method::Post, ["agent-ideas"]) => {
                let controller = changes::controller_of(&identity);
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| {
                        ideas::handle_agent_submit(
                            sql,
                            &who.caller,
                            controller.as_deref(),
                            &body,
                            now,
                        )
                    },
                )
            }
            // Issue 980: the submission's agent attaches its work log as a draft. The person linked on its credential is
            // recorded as the draft's one reviewer; policy and the submission's state are asked before the body is read.
            // A person's PUT is the controller's edit of a draft, at its version (issue 980).
            (Method::Put, ["tasks", task, "submissions", number, "work-log"])
                if identity.kind == "person" =>
            {
                let (task, number) = ((*task).to_string(), (*number).to_string());
                let asker = work_log::Asker {
                    admin_orgs: identity.admin_orgs.clone(),
                };
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| {
                        work_log::handle_move(
                            sql,
                            &who.caller,
                            &asker,
                            &task,
                            &number,
                            podster_core::work_log::WorkLogMove::Edit,
                            &body,
                            now,
                        )
                    },
                )
            }
            // A person shares, omits, withdraws or removes a log (issue 980); policy decides who, from the room's state.
            (Method::Post, ["tasks", task, "submissions", number, "work-log", verb])
                if matches!(*verb, "share" | "omit" | "withdraw" | "remove") =>
            {
                let mv = match *verb {
                    "share" => podster_core::work_log::WorkLogMove::Share,
                    "omit" => podster_core::work_log::WorkLogMove::Omit,
                    "withdraw" => podster_core::work_log::WorkLogMove::Withdraw,
                    _ => podster_core::work_log::WorkLogMove::Remove,
                };
                let (task, number) = ((*task).to_string(), (*number).to_string());
                let asker = work_log::Asker {
                    admin_orgs: identity.admin_orgs.clone(),
                };
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| {
                        work_log::handle_move(
                            sql,
                            &who.caller,
                            &asker,
                            &task,
                            &number,
                            mv,
                            &body,
                            now,
                        )
                    },
                )
            }
            (Method::Put, ["tasks", task, "submissions", number, "work-log"]) => {
                let (task, number) = ((*task).to_string(), (*number).to_string());
                let controller = changes::controller_of(&identity);
                // Runner's observed part (ruling 104): the agent's Principal is asked about its pairing now, only when the
                // body carries one; the handler decides from that and the gateway's claim, and checks the fence.
                let pairing = if body.get("observed").is_some() {
                    Some(self.runner_pairing(&identity).await?)
                } else {
                    None
                };
                // The agent's work-log settings, from its own Principal now (issue 980); nobody else's are read.
                let settings = work_log::settings_of(&self.env, &identity).await?;
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| {
                        work_log::handle_attach(
                            sql,
                            &who.caller,
                            controller.as_deref(),
                            pairing.as_ref(),
                            settings,
                            &task,
                            &number,
                            &body,
                            now,
                        )
                    },
                )
            }
            (asked @ (Method::Put | Method::Delete), ["ideas", "blocks", person]) => {
                let (person, block) = ((*person).to_string(), matches!(asked, Method::Put));
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| ideas::handle_block(sql, &who.caller, &person, block, now),
                )
            }
            (Method::Post, ["ideas", idea, "update"]) => {
                let idea = (*idea).to_string();
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| ideas::handle_update(sql, &who.caller, &idea, &body, now),
                )
            }
            (Method::Delete, ["ideas", idea, "attachments", file]) => {
                let (idea, file) = ((*idea).to_string(), (*file).to_string());
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| ideas::handle_detach(sql, &who.caller, &idea, &file, now),
                )
            }
            (Method::Post, ["ideas", idea, verb @ ("withdraw" | "erase")]) => {
                let (idea, erase) = ((*idea).to_string(), *verb == "erase");
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| {
                        ideas::handle_own(sql, &who.caller, &idea, &body, erase, now)
                    },
                )
            }
            (
                Method::Post,
                ["ideas", idea, verb @ ("accept" | "reject" | "duplicate" | "reopen")],
            ) => {
                let idea = (*idea).to_string();
                // Idea rewards (slice R6): the sender's payout readiness, read before an accept that may promise.
                let rewards = ideas::Rewards {
                    payee_ready: *verb == "accept"
                        && self
                            .idea_payee_ready(&identity, key.as_deref(), &hash, &idea, &body)
                            .await,
                    ..rewards
                };
                let step = match *verb {
                    "accept" => podster_core::ideas::IdeaMove::Accept,
                    "reject" => podster_core::ideas::IdeaMove::Reject,
                    "duplicate" => podster_core::ideas::IdeaMove::Duplicate,
                    _ => podster_core::ideas::IdeaMove::Reopen,
                };
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_, who| ideas::recheck_triage(&who.caller),
                    move |sql, who, now| {
                        ideas::handle_move(
                            sql,
                            &who.caller,
                            &idea,
                            &body,
                            step,
                            switched_on,
                            rewards,
                            now,
                        )
                    },
                )
            }
            (Method::Post, ["ideas", idea, verb @ ("archive" | "restore")]) => {
                let (idea, archive) = ((*idea).to_string(), *verb == "archive");
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_, who| ideas::recheck_triage(&who.caller),
                    move |sql, who, now| {
                        ideas::handle_archive(sql, &who.caller, &idea, &body, archive, now)
                    },
                )
            }
            (Method::Post, ["cycles", cycle, verb @ ("update" | "end")]) => {
                let (cycle, ends) = ((*cycle).to_string(), *verb == "end");
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| match ends {
                        true => cycles::handle_end(sql, &who.caller, &cycle, &body, now),
                        false => cycles::handle_update(sql, &who.caller, &cycle, &body, now),
                    },
                )
            }
            (Method::Put, ["tasks", task, "cycle"]) => {
                let task = (*task).to_string();
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| {
                        cycles::handle_set_task(sql, &who.caller, &task, &body, now)
                    },
                )
            }
            (Method::Put, ["tasks", task, "plan"]) => {
                let task = (*task).to_string();
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| plan::handle_set(sql, &who.caller, &task, &body, now),
                )
            }
            (Method::Put, ["tasks", task, "expected-output"]) => {
                let task = (*task).to_string();
                let checked = task.clone();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who| outputs::authorize_link(sql, &who.caller, &checked).map(|_| ()),
                    move |sql, who, now| {
                        outputs::handle_set_task_output(sql, who, &task, &body, now)
                    },
                )
            }
            (Method::Post, ["outputs"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| outputs::handle_define(sql, &who.caller, &body, now),
            ),
            (Method::Put, ["outputs", output]) => {
                let output = (*output).to_string();
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| {
                        outputs::handle_update(sql, &who.caller, &output, &body, now)
                    },
                )
            }
            (Method::Delete, ["outputs", output]) => {
                let output = (*output).to_string();
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| outputs::handle_remove(sql, &who.caller, &output, now),
                )
            }
            (Method::Post, ["collaboration", "planned"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| planned::handle_add(sql, &who.caller, &body, now),
            ),
            (Method::Delete, ["collaboration", "planned", relationship]) => {
                let relationship = (*relationship).to_string();
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| {
                        planned::handle_remove(sql, &who.caller, &relationship, &body, now)
                    },
                )
            }
            (Method::Post, ["roles"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| roles::handle_create_role(sql, &who.caller, &body, now),
            ),
            (Method::Put, ["roles", _]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| {
                    roles::handle_update_role(sql, &who.caller, &target, &body, now)
                },
            ),
            (Method::Delete, ["roles", _]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| {
                    roles::handle_close_role(sql, &who.caller, &target, &body, now)
                },
            ),
            (Method::Post, ["roles", _, "invites"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| {
                    roles::handle_invite_to_role(sql, &who.caller, &target, &body, now)
                },
            ),
            (Method::Delete, ["roles", _, "invites", principal]) => {
                let principal = (*principal).to_string();
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| {
                        roles::handle_withdraw_role_invite(
                            sql,
                            &who.caller,
                            &target,
                            &principal,
                            &body,
                            now,
                        )
                    },
                )
            }
            (Method::Post, ["roles", _, "claim"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| roles::handle_claim_role(sql, &who.caller, &target, now),
            ),
            (Method::Post, ["roles", _, "decline"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| {
                    roles::handle_decline_role_invite(sql, &who.caller, &target, now)
                },
            ),
            (Method::Post, ["roles", _, "release"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| roles::handle_release_role(sql, &who.caller, &target, now),
            ),
            (Method::Delete, ["roles", _, "claims", principal]) => {
                let principal = (*principal).to_string();
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| {
                        roles::handle_end_claim(sql, &who.caller, &target, &principal, &body, now)
                    },
                )
            }
            (Method::Put, ["members", _, "access"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| handle_change_access(sql, &who.caller, &target, &body, now),
            ),
            // Which of an agent's advertised specialists it may run here (issue 749, slice 3): the room's owner or a human
            // admin, checked again before a stored answer is replayed. What it advertises is read from its Principal first.
            (Method::Put, ["members", _, "specialists"]) => {
                specialists::authorize(&sql, &who.caller, &target)?;
                let advertised = principal::advertised_specialists(&self.env, &target).await?;
                let rechecked = target.clone();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who| specialists::authorize(sql, &who.caller, &rechecked),
                    move |sql, who, now| {
                        specialists::handle_set(sql, &who.caller, &target, &body, &advertised, now)
                    },
                )
            }
            // A stored answer is the room's visibility read, so it's replayed only to someone who may still manage the room.
            (Method::Put, ["visibility"]) => self.command_checked(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                |_: &SqlStorage, who: &Participant| public_claims::may_manage(&who.caller),
                move |sql, who, now| {
                    visibility::handle_set_visibility(
                        sql,
                        who,
                        &body,
                        public_rooms,
                        visibility_demos.as_ref(),
                        now,
                    )
                },
            ),
            // The room's repository (M5 step 4). The organization's delegation is asked first, outside the transaction, and
            // counts for nothing unless the caller is the room's owner or an admin. A request the room would record is
            // counted against the organization's and the asker's daily caps in that same call, and stays counted
            // whatever becomes of it. A stored answer goes only to someone who may still ask.
            (Method::Post, ["repository"]) => {
                let deployment = provisioning::Deployment::read(&self.env, &sql)?;
                let (delegated, counted) = if deployment.switched_on {
                    self.count_repository_request(&identity, &body).await?
                } else {
                    (false, None)
                };
                let may_ask = deployment.clone();
                // Nothing is given back, whatever the command comes to: the room's place in each count stays.
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |_: &SqlStorage, who: &Participant| may_ask.may_ask(&who.caller),
                    move |sql, who, now| {
                        provisioning::request(
                            sql,
                            who,
                            &body,
                            &deployment,
                            delegated,
                            counted.as_ref(),
                            now,
                        )
                    },
                )
            }
            // Linking a working copy of the person's own repository (issue 741, slice E5): the request's command, with a
            // source. Behind its own switch as well, and counted on the same caps.
            (Method::Post, ["repository", "link"]) => {
                let deployment = provisioning::Deployment::read(&self.env, &sql)?;
                let existing_on = upstream_link::enabled(&self.env, &sql)?;
                if !deployment.switched_on || !existing_on {
                    return Err(ApiError::not_found());
                }
                let claim = upstream_link::claim(&identity);
                let (delegated, counted) = {
                    let (deployment, body) = (deployment.clone(), body.clone());
                    self.count_request(&identity, move |sql, who, _| {
                        upstream_link::worth_counting(sql, who, &body, claim, &deployment)
                    })
                    .await?
                };
                let (may_link, asked) = (deployment.clone(), body.clone());
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |_: &SqlStorage, who: &Participant| {
                        upstream_link::may_replay(who, &asked, claim, &may_link)
                    },
                    move |sql, who, now| {
                        upstream_link::link(
                            sql,
                            who,
                            &body,
                            claim,
                            &deployment,
                            existing_on,
                            delegated,
                            counted.as_ref(),
                            now,
                        )
                    },
                )
            }
            (Method::Post, ["repository", "retry"]) => {
                let delegated = self.org_delegated().await == Some(true);
                let deployment = provisioning::Deployment::read(&self.env, &sql)?;
                let may_ask = deployment.clone();
                let suffix: String = uuid::Uuid::new_v4()
                    .simple()
                    .to_string()
                    .chars()
                    .take(6)
                    .collect();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |_: &SqlStorage, who: &Participant| may_ask.may_ask(&who.caller),
                    move |sql, who, now| {
                        provisioning::retry(sql, who, &body, &deployment, delegated, &suffix, now)
                    },
                )
            }
            // A stored answer is replayed only to a caller who may still manage the room.
            (Method::Put, ["public-claims"]) => self.command_checked(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                |_: &SqlStorage, who: &Participant| public_claims::may_manage(&who.caller),
                move |sql, who, now| public_claims::handle_pause(sql, &who.caller, &body, now),
            ),
            (Method::Post, ["public-claims", "end"]) => self.command_checked(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                |_: &SqlStorage, who: &Participant| public_claims::may_manage(&who.caller),
                move |sql, who, now| public_claims::handle_end(sql, &who.caller, &body, now),
            ),
            // Applications for public openings (issue 894): the switch, and declining. Accepting is the Worker's, as a claim is.
            (Method::Put, ["public-claims", "auto-accept"]) => self.command_checked(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                |_: &SqlStorage, who: &Participant| public_applications::may_manage(&who.caller),
                move |sql, who, now| {
                    public_applications::handle_auto_accept(sql, &who.caller, &body, now)
                },
            ),
            (Method::Post, ["public-applications", id, "decline"]) => {
                let id = (*id).to_string();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| {
                        public_applications::may_manage(&who.caller)
                    },
                    move |sql, who, now| {
                        public_applications::handle_decline(sql, &who.caller, &id, &body, now)
                    },
                )
            }
            (Method::Put, ["public-claims", "blocked-orgs", org]) => {
                let org = (*org).to_string();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| public_claims::may_manage(&who.caller),
                    move |sql, who, now| {
                        public_claims::handle_block(sql, &who.caller, &org, true, &body, now)
                    },
                )
            }
            (Method::Delete, ["public-claims", "blocked-orgs", org]) => {
                let org = (*org).to_string();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| public_claims::may_manage(&who.caller),
                    move |sql, who, now| {
                        public_claims::handle_block(sql, &who.caller, &org, false, &body, now)
                    },
                )
            }
            (Method::Put, ["topic"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| visibility::handle_set_topic(sql, &who.caller, &body, now),
            ),
            (Method::Put, ["review-policy"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| handle_set_review_policy(sql, &who.caller, &body, now),
            ),
            (Method::Put, ["brief"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| handle_set_brief(sql, &who.caller, &body, now),
            ),
            (Method::Put, ["tags"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| room_tags::handle_set(sql, &who.caller, &body, now),
            ),
            (Method::Put, ["name"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| handle_rename_room(sql, &who.caller, &body, now),
            ),
            (Method::Post, ["archive"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| handle_set_room_status(sql, &who.caller, ARCHIVED, &body, now),
            ),
            (Method::Post, ["unarchive"]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| {
                    handle_set_room_status(sql, &who.caller, ACTIVE_ROOM, &body, now)
                },
            ),
            (Method::Delete, ["organizations", _]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| {
                    releasers::watching(sql, "organization_removed", || {
                        handle_revoke_organization(sql, &who.caller, &target, &body, now)
                    })
                },
            ),
            (Method::Post, ["owner", "transfer"]) => {
                let target_member = identity.target_member.clone();
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| {
                        releasers::watching(sql, "owner_transferred", || {
                            handle_transfer_owner(sql, &who.caller, &body, target_member, now)
                        })
                    },
                )
            }
            (Method::Delete, ["members", _]) => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| {
                    releasers::watching(sql, "member_removed", || {
                        handle_revoke_member(sql, &who.caller, &target, &body, now)
                    })
                },
            ),
            // A stored grant is replayed only to someone who may still give one.
            (Method::Post, ["repository", "grants"]) => self.command_checked(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                |_: &SqlStorage, who: &Participant| repositories::may_still_grant(&who.caller),
                move |sql, who, now| {
                    repositories::handle_grant(sql, &who.caller, &body, deploy_grants_on, now)
                },
            ),
            // A stored answer is replayed only to someone who may still take that grant back.
            (Method::Delete, ["repository", "grants", grant]) => {
                let (grant, admin_orgs) = ((*grant).to_string(), identity.admin_orgs.clone());
                let (recheck_grant, recheck_orgs) = (grant.clone(), admin_orgs.clone());
                self.command_as(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    resolve_revoker,
                    move |sql: &SqlStorage, who: &Participant| {
                        repositories::may_still_revoke(
                            sql,
                            &who.caller,
                            &recheck_orgs,
                            &recheck_grant,
                        )
                    },
                    move |sql, who, now| {
                        repositories::handle_revoke(
                            sql,
                            &who.caller,
                            &admin_orgs,
                            &grant,
                            &body,
                            now,
                        )
                    },
                )
            }
            // The room's release configuration (M6 step 6). Who may configure it is checked first, by the room's rows,
            // so nobody else makes the room ask, or apply, anything outside it. Then what it needs from outside is
            // read, and the transaction checks again. A stored answer goes only to someone who may still configure it.
            (Method::Put, ["release-config"]) if release_route_on => {
                release_config::may_configure(&who)?;
                let reads = self.release_config_reads(&identity.id, &raw).await?;
                let domain = crate::content_provider::content_domain(&self.env);
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| release_config::may_configure(who),
                    move |sql, who, now| {
                        release_config::handle_set(sql, who, &body, &reads, domain.as_deref(), now)
                    },
                )
            }
            // The room's app variables (decision 277), as the release configuration: who first, by the room's rows, then
            // the caller's own record, and the transaction checks again. A stored answer goes only to someone who may
            // still change them.
            (env_method @ (Method::Put | Method::Delete), ["app-env", name])
                if app_env_route_on =>
            {
                app_env::may_change(&who)?;
                let remove = matches!(env_method, Method::Delete);
                // A secret with no key is refused here, before `command_checked` keeps anything.
                let secret = app_env::secret_set_ready(&body, remove, env_keys)?;
                let reads = self.config_reads(&identity.id, false).await?;
                let name = (*name).to_owned();
                let caller_id = identity.id.clone();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| app_env::may_change(who),
                    move |sql, who, now| {
                        let holds = release_config::caller_holds(sql, &reads, &caller_id)?;
                        app_env::handle_change(sql, who, &name, &body, remove, holds, &secret, now)
                    },
                )
            }
            // The room's managed services (decision 279), as the app variables: who first, by the room's rows, then the
            // caller's own record, and the transaction checks again. No cloud call is made here.
            (Method::Post, ["app-services"]) if app_services_route_on => {
                app_services::may_change(&who)?;
                let reads = self.config_reads(&identity.id, false).await?;
                let caller_id = identity.id.clone();
                let runs = store_delete::provider_configured(&self.env, &sql);
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| app_services::may_change(who),
                    move |sql, who, now| {
                        let holds = release_config::caller_holds(sql, &reads, &caller_id)?;
                        app_services::handle_change(
                            sql,
                            who,
                            &app_services::Asked::Add,
                            &body,
                            holds,
                            runs,
                            now,
                        )
                    },
                )
            }
            (
                Method::Post,
                ["app-services", binding, action @ ("disconnect" | "reconnect" | "rename")],
            ) if app_services_route_on => {
                app_services::may_change(&who)?;
                let reads = self.config_reads(&identity.id, false).await?;
                let caller_id = identity.id.clone();
                let runs = store_delete::provider_configured(&self.env, &sql);
                let asked = match *action {
                    "disconnect" => app_services::Asked::Disconnect((*binding).to_owned()),
                    "reconnect" => app_services::Asked::Reconnect((*binding).to_owned()),
                    _ => app_services::Asked::Rename((*binding).to_owned()),
                };
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| app_services::may_change(who),
                    move |sql, who, now| {
                        let holds = release_config::caller_holds(sql, &reads, &caller_id)?;
                        app_services::handle_change(sql, who, &asked, &body, holds, runs, now)
                    },
                )
            }
            // Design and the Demo site (issue 979, slice G4a), while `DESIGN_DEMOS` is on. The switch is a room setting, the
            // owner's or a human admin's, people only. Access and grants are theirs too: who first, by the room's rows, then
            // the caller's own record, and the transaction checks again. No cloud call is made here.
            (Method::Put, ["design", "settings"]) if design_route_on => self.command(
                &identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| design::handle_switch(sql, &who.caller, &body, now),
            ),
            (Method::Put, ["demo", "access"]) if design_route_on => {
                design::may_manage(&who)?;
                let reads = self.config_reads(&identity.id, false).await?;
                let caller_id = identity.id.clone();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| design::may_manage(who),
                    move |sql, who, now| {
                        let holds = release_config::caller_holds(sql, &reads, &caller_id)?;
                        design::handle_access(sql, &who.caller, &body, holds, now)
                    },
                )
            }
            (Method::Put, ["demo", "grants", principal]) if design_route_on => {
                design::may_manage(&who)?;
                let reads = self.config_reads(&identity.id, false).await?;
                let caller_id = identity.id.clone();
                let principal = (*principal).to_owned();
                let give = true;
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| design::may_manage(who),
                    move |sql, who, now| {
                        let holds = release_config::caller_holds(sql, &reads, &caller_id)?;
                        design::handle_grant(sql, &who.caller, &principal, give, holds, now)
                    },
                )
            }
            (Method::Delete, ["demo", "grants", principal]) if design_route_on => {
                design::may_manage(&who)?;
                let reads = self.config_reads(&identity.id, false).await?;
                let caller_id = identity.id.clone();
                let principal = (*principal).to_owned();
                let give = false;
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| design::may_manage(who),
                    move |sql, who, now| {
                        let holds = release_config::caller_holds(sql, &reads, &caller_id)?;
                        design::handle_grant(sql, &who.caller, &principal, give, holds, now)
                    },
                )
            }
            // The custom Demo hostname (issue 979, slice G6), while `DESIGN_DEMOS` is on: the room's owner alone, as a person.
            // Who first, by the room's rows, then the name, then the caller's own record and the hostname's object; the
            // transaction decides again, Design's switch and an operator's hold after who, and a stored answer goes only
            // to someone who may still ask. Ship and release are never read.
            (Method::Put, ["demo-hostname"]) if design_route_on => {
                design::may_set_hostname(&who)?;
                let asked = hostname::asked(&body)?;
                let reads = Rc::new(
                    self.hostname_request_reads(&identity.id, &asked, HostnameRole::Demo)
                        .await?,
                );
                let again = reads.clone();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql: &SqlStorage, who: &Participant| {
                        hostname::request_standing(sql, who, &again)
                    },
                    move |sql, who, now| hostname::handle_request(sql, who, &body, &reads, now),
                )
            }
            (Method::Post, ["demo-hostname", "check"]) if design_route_on => {
                design::may_set_hostname(&who)?;
                let reads = Rc::new(self.config_reads(&identity.id, false).await?);
                let again = reads.clone();
                let caller_id = identity.id.clone();
                let domain = crate::content_provider::content_domain(&self.env);
                let go = Rc::new(RefCell::new(None));
                let slot = go.clone();
                let answer = self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql: &SqlStorage, who: &Participant| {
                        let holds = release_config::caller_holds(sql, &again, &caller_id)?;
                        design::hostname_standing(
                            sql,
                            who,
                            holds,
                            podster_policy::release::HostnameChange::Check,
                        )
                    },
                    move |sql, who, now| {
                        let standing = hostname::Standing::Demo(reads);
                        hostname::handle_check(sql, who, &standing, domain.as_deref(), now, &slot)
                    },
                )?;
                let Some(id) = go.borrow_mut().take() else {
                    return Ok(answer);
                };
                if let Err(error) = self.hostname_check_now(&id).await {
                    console_error!("hostname check failed: {:?}", error.code());
                }
                hostname::after_check(
                    &sql,
                    HostnameRole::Demo,
                    now_ms(),
                    crate::content_provider::content_domain(&self.env).as_deref(),
                )
            }
            // Removing it only takes down: the owner, whose place still holds, and no switch or hold refuses it.
            (Method::Delete, ["demo-hostname"]) if design_route_on => {
                design::may_set_hostname(&who)?;
                let reads = self.config_reads(&identity.id, false).await?;
                let caller_id = identity.id.clone();
                let domain = crate::content_provider::content_domain(&self.env);
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| design::may_set_hostname(who),
                    move |sql, who, now| {
                        let holds = release_config::caller_holds(sql, &reads, &caller_id)?;
                        design::hostname_standing(
                            sql,
                            who,
                            holds,
                            podster_policy::release::HostnameChange::Remove,
                        )?;
                        hostname::handle_remove(
                            sql,
                            who,
                            None,
                            HostnameRole::Demo,
                            domain.as_deref(),
                            now,
                        )
                    },
                )
            }
            // Publishing a revision (slice G4b-1): the room's rows decide who; an owner's or admin's place is read from their
            // own record first. It records the request and the job's upload; no GitHub read and no upload happen here.
            (Method::Post, ["demo", "revisions"]) if design_route_on => {
                let manages = who.caller.kind == PrincipalKind::Person
                    && matches!(who.caller.role, Role::Owner | Role::Admin);
                let reads = if manages {
                    Some(self.config_reads(&identity.id, false).await?)
                } else {
                    None
                };
                let caller_id = identity.id.clone();
                let fresh = design::Fresh::new();
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| {
                        let holds = match &reads {
                            Some(reads) => release_config::caller_holds(sql, reads, &caller_id)?,
                            None => false,
                        };
                        design::handle_publish(sql, &who.caller, &body, &fresh, holds, now)
                    },
                )
            }
            (Method::Post, ["demo", "revisions", revision, action @ ("current" | "retire")])
                if design_route_on =>
            {
                design::may_manage(&who)?;
                let reads = self.config_reads(&identity.id, false).await?;
                let caller_id = identity.id.clone();
                let revision = (*revision).to_owned();
                let retire = *action == "retire";
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| design::may_manage(who),
                    move |sql, who, now| {
                        let holds = release_config::caller_holds(sql, &reads, &caller_id)?;
                        if retire {
                            design::handle_retire(sql, &who.caller, &revision, holds, now)
                        } else {
                            design::handle_current(sql, &who.caller, &revision, holds, now)
                        }
                    },
                )
            }
            (Method::Put, ["tasks", task, "design-refs"]) if design_route_on => {
                let task = (*task).to_string();
                self.command(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql, who, now| design::handle_refs(sql, &who.caller, &task, &body, now),
                )
            }
            // Deleting a managed service (slice 3), as its other changes: who first, by the room's rows, then the caller's own
            // record, and the transaction checks again. No cloud call is made here: the room's deletion job deletes.
            (Method::Post, ["app-services", binding, "delete"]) if app_services_route_on => {
                app_services::may_change(&who)?;
                let reads = self.config_reads(&identity.id, false).await?;
                let caller_id = identity.id.clone();
                let runs = store_delete::provider_configured(&self.env, &sql);
                let binding = (*binding).to_owned();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| app_services::may_change(who),
                    move |sql, who, now| {
                        let holds = release_config::caller_holds(sql, &reads, &caller_id)?;
                        service_delete::handle_delete(sql, who, &binding, &body, holds, runs, now)
                    },
                )
            }
            // A cleanup window on a full environment (issue 892, ruling 93), as the services' changes: who first, by the
            // room's rows, then the caller's own record, and the transaction checks again. No cloud call is made here: the
            // size job takes the key away, and puts it back at the window's end if still full.
            (Method::Post, ["app-storage", environment, "cleanup"]) if app_services_route_on => {
                app_services::may_change(&who)?;
                let environment =
                    storage_cleanup::environment(environment).ok_or_else(ApiError::not_found)?;
                let reads = self.config_reads(&identity.id, false).await?;
                let caller_id = identity.id.clone();
                let runs = store_delete::provider_configured(&self.env, &sql);
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| app_services::may_change(who),
                    move |sql, who, _now| {
                        let holds = release_config::caller_holds(sql, &reads, &caller_id)?;
                        storage_cleanup::handle_start(sql, who, environment, &body, holds, runs)
                    },
                )
            }
            // The room's custom hostname (M6 step 8), as the release configuration: who first, by the room's rows,
            // then the name, then what it needs from outside, and the transaction checks again.
            (Method::Put, ["app-hostname"]) if release_route_on => {
                hostname::may_change(&who)?;
                let asked = hostname::asked(&body)?;
                let reads = self
                    .hostname_request_reads(&identity.id, &asked, HostnameRole::Production)
                    .await?;
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| hostname::may_change(who),
                    move |sql, who, now| hostname::handle_request(sql, who, &body, &reads, now),
                )
            }
            // The room's custom preview hostname (M8 step 10): who first, by the room's rows, then the name, then the
            // preview's reads from outside; the transaction decides again, and a stored answer goes only to someone
            // who may still ask, where they still may.
            (Method::Put, ["preview-hostname"]) if release_route_on => {
                hostname::may_change_role(&who, HostnameRole::Preview)?;
                let asked = hostname::asked(&body)?;
                let reads = Rc::new(
                    self.hostname_request_reads(&identity.id, &asked, HostnameRole::Preview)
                        .await?,
                );
                let again = reads.clone();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql: &SqlStorage, who: &Participant| {
                        hostname::request_standing(sql, who, &again)
                    },
                    move |sql, who, now| hostname::handle_request(sql, who, &body, &reads, now),
                )
            }
            (Method::Post, ["preview-hostname", "check"]) if release_route_on => {
                hostname::may_change_role(&who, HostnameRole::Preview)?;
                let reads = Rc::new(self.preview_reads(&identity.id).await?);
                let again = reads.clone();
                let domain = crate::content_provider::content_domain(&self.env);
                let go = Rc::new(RefCell::new(None));
                let slot = go.clone();
                let answer = self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql: &SqlStorage, who: &Participant| {
                        hostname::preview_standing(
                            sql,
                            who,
                            &again,
                            podster_policy::preview::PreviewChange::HostnameCheck,
                        )
                    },
                    move |sql, who, now| {
                        let standing = hostname::Standing::Preview(reads);
                        hostname::handle_check(sql, who, &standing, domain.as_deref(), now, &slot)
                    },
                )?;
                let Some(id) = go.borrow_mut().take() else {
                    return Ok(answer);
                };
                if let Err(error) = self.hostname_check_now(&id).await {
                    console_error!("hostname check failed: {:?}", error.code());
                }
                hostname::after_check(
                    &sql,
                    HostnameRole::Preview,
                    now_ms(),
                    crate::content_provider::content_domain(&self.env).as_deref(),
                )
            }
            // Removing it only takes down: who first, then the caller's own record, and no gate, `previews_off` included.
            (Method::Delete, ["preview-hostname"]) if release_route_on => {
                hostname::preview_remove_standing(&who, Some(true))?;
                let asked = self.still_holds(Some(&identity.id), true).await?;
                let id = identity.id.clone();
                let domain = crate::content_provider::content_domain(&self.env);
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql: &SqlStorage, who: &Participant| {
                        let holds = release_recheck::settled(sql, &asked, Some(&id), true)?;
                        hostname::preview_remove_standing(who, holds)
                    },
                    move |sql, who, now| {
                        hostname::handle_remove(
                            sql,
                            who,
                            None,
                            HostnameRole::Preview,
                            domain.as_deref(),
                            now,
                        )
                    },
                )
            }
            // Deleting the app's data, the room's owner's (S4 of the store plan): who first, by the room's rows, then the
            // owner's own standing, read from their `Principal`, and the transaction decides again.
            (Method::Post, ["apps", label, "delete-data"]) if release_route_on => {
                store_delete::may_ask(&who)?;
                let reads = self.config_reads(&identity.id, false).await?;
                let provider_on = store_delete::provider_configured(&self.env, &sql);
                let label = (*label).to_owned();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| store_delete::may_ask(who),
                    move |sql, who, now| {
                        store_delete::handle_owner_delete(
                            sql,
                            who,
                            &label,
                            &body,
                            &reads,
                            provider_on,
                            now,
                        )
                    },
                )
            }
            // "Check now" (2026-11-27): who first, then the command decides and records the look; then the job's pass
            // for that request runs at once, and the answer is the room's hostname as it stands after it. A replay of a
            // stored answer runs no pass.
            (Method::Post, ["app-hostname", "check"]) if release_route_on => {
                hostname::may_change(&who)?;
                let reads = self.config_reads(&identity.id, true).await?;
                let domain = crate::content_provider::content_domain(&self.env);
                let go = Rc::new(RefCell::new(None));
                let slot = go.clone();
                let answer = self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| hostname::may_change(who),
                    move |sql, who, now| {
                        let standing = hostname::Standing::Production(reads);
                        hostname::handle_check(sql, who, &standing, domain.as_deref(), now, &slot)
                    },
                )?;
                let Some(id) = go.borrow_mut().take() else {
                    return Ok(answer);
                };
                if let Err(error) = self.hostname_check_now(&id).await {
                    console_error!("hostname check failed: {:?}", error.code());
                }
                hostname::after_check(
                    &sql,
                    HostnameRole::Production,
                    now_ms(),
                    crate::content_provider::content_domain(&self.env).as_deref(),
                )
            }
            (Method::Delete, ["app-hostname"]) if release_route_on => {
                hostname::may_change(&who)?;
                let reads = self.config_reads(&identity.id, false).await?;
                let domain = crate::content_provider::content_domain(&self.env);
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| hostname::may_change(who),
                    move |sql, who, now| {
                        hostname::handle_remove(
                            sql,
                            who,
                            Some(&reads),
                            HostnameRole::Production,
                            domain.as_deref(),
                            now,
                        )
                    },
                )
            }
            // Promoting the Preview branch into the separate Release branch (issue 835, slice R5): who first, by the room's
            // rows, then the release path's gate, the organization's facts and the caller's own record, and the transaction
            // decides again on every attempt. Nothing of GitHub's is read here: the job reads it.
            (Method::Post, ["release-promotions"]) if release_route_on => {
                release_promotion::may_promote(&who)?;
                let reads = self.config_reads(&identity.id, true).await?;
                let id = format!("prm_{}", uuid::Uuid::new_v4().simple());
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| release_promotion::may_promote(who),
                    move |sql, who, now| {
                        release_promotion::handle(sql, who, &body, &reads, &id, now)
                    },
                )
            }
            // Reading a stranded promotion again (issue 835, the 953 review's follow-up): the same people as a promotion, on
            // the same reads; the transaction only lets the job read GitHub once more, and nothing here reads GitHub.
            (Method::Post, ["release-promotions", promotion, "recheck"]) if release_route_on => {
                release_promotion::may_promote(&who)?;
                let reads = self.config_reads(&identity.id, true).await?;
                let promotion = (*promotion).to_string();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    |_: &SqlStorage, who: &Participant| release_promotion::may_promote(who),
                    move |sql, who, now| {
                        release_promotion::recheck(sql, who, &body, &reads, &promotion, now)
                    },
                )
            }
            // A preview of the release candidate (issue 835, slice R5): what `requestPreview` does for a task's merged
            // commit, for the Release branch's head the person saw, a promotion's merge commit among them.
            (Method::Post, ["release-candidate", "preview"]) if release_route_on => {
                preview_request::may_ask(&who)?;
                let reads = Rc::new(self.preview_reads(&identity.id).await?);
                let again = reads.clone();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql: &SqlStorage, who: &Participant| {
                        preview_request::standing(sql, who, &again)
                    },
                    move |sql, who, _| preview_request::handle_candidate(sql, who, &body, &reads),
                )
            }
            // Asking for a release of a task's merged commit (M6 step 6): who first, by the room's rows, then the
            // release path's gate and what it needs from outside, and the transaction decides again.
            (Method::Post, ["releases"]) if release_route_on => {
                // A person, or an agent through `deploy_release` with a controlling person on its credential (6g).
                let asking = release_request::Asking::Request;
                release_request::may_ask(&who, &identity, asking)?;
                let reads = self
                    .release_request_reads(&identity, asking, key.clone(), hash.clone())
                    .await?;
                // GitHub's word on the Release branch (issue 835, slice R3), once the rows already let it through.
                let reads = Rc::new(self.with_branch_read(&who, &body, reads).await);
                let again = reads.clone();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    // Who may ask, and where, on every attempt before anything else: a first request's, and a stored
                    // answer's, which goes only to someone who may still ask, on what was read for this retry.
                    move |sql: &SqlStorage, who: &Participant| {
                        release_request::standing(sql, who, &again)
                    },
                    move |sql, who, _| release_request::handle(sql, who, &body, &reads),
                )
            }
            // Asking to roll back to an earlier release (M6 step 6, 6h): a request, with the same standing and reads,
            // naming the release it rolls back to.
            (Method::Post, ["releases", target, "rollback"]) if release_route_on => {
                let asking = release_request::Asking::Rollback;
                release_request::may_ask(&who, &identity, asking)?;
                let target = release_approval::named(target)?;
                let reads = Rc::new(
                    self.release_request_reads(&identity, asking, key.clone(), hash.clone())
                        .await?,
                );
                let again = reads.clone();
                self.command_checked(
                    &identity,
                    key,
                    hash,
                    stops_when_archived,
                    test_fail,
                    move |sql: &SqlStorage, who: &Participant| {
                        release_request::standing(sql, who, &again)
                    },
                    move |sql, who, _| release_rollback::handle(sql, who, &target, &reads),
                )
            }
            // Approving or declining a release (M6 step 6, 6f): who first, by the room's rows; then, to approve, the
            // gate and every outside fact read afresh; and the standing again on every attempt, a replay included.
            (Method::Post, ["releases", release, verb @ ("approve" | "decline")])
                if release_route_on =>
            {
                release_approval::may_decide(&who)?;
                let release = release_approval::named(release)?;
                if *verb == "approve" {
                    let reads = Rc::new(self.approval_reads(&release, &who.caller).await?);
                    let again = reads.clone();
                    let domain = crate::content_provider::content_domain(&self.env);
                    self.command_checked(
                        &identity,
                        key,
                        hash,
                        stops_when_archived,
                        test_fail,
                        move |sql: &SqlStorage, who: &Participant| {
                            release_approval::approve_standing(sql, who, &again)
                        },
                        move |sql, who, _| {
                            release_approval::approve(
                                sql,
                                who,
                                &release,
                                &body,
                                &reads,
                                domain.as_deref(),
                            )
                        },
                    )
                } else {
                    let reads = self.decline_reads(&identity.id).await?;
                    self.command_checked(
                        &identity,
                        key,
                        hash,
                        stops_when_archived,
                        test_fail,
                        move |sql: &SqlStorage, who: &Participant| {
                            release_approval::decline_standing(sql, who, &reads)
                        },
                        move |sql, who, _| release_approval::decline(sql, who, &release),
                    )
                }
            }
            _ => Err(ApiError::not_found()),
        }
    }
}

impl DurableObject for Workspace {
    fn new(state: State, env: Env) -> Self {
        Self {
            state,
            env,
            test_generation: RefCell::new(None),
            denials_held: RefCell::new(HeldDenials::new()),
            denial_alarm_set: std::cell::Cell::new(false),
            sweep_failures: std::cell::Cell::new(0),
            room_delete_failures: std::cell::Cell::new(0),
            work_log_sweep_failures: std::cell::Cell::new(0),
            site_request_sweep_failures: std::cell::Cell::new(0),
            scan_send_failures: std::cell::Cell::new(0),
            scan_send_retry_at: std::cell::Cell::new(0),
            provision_not_before: std::cell::Cell::new(0),
            open_tasks_linked: std::cell::Cell::new(false),
            held_clear: std::cell::Cell::new(false),
            creating: std::cell::Cell::new(0),
            #[cfg(feature = "failpoints")]
            test_alarm_turn: futures_util::lock::Mutex::new(()),
            #[cfg(feature = "failpoints")]
            test_pass: std::cell::Cell::new(false),
        }
    }

    async fn fetch(&self, req: Request) -> Result<Response> {
        // Test builds only: the test's own pass, the one way a room under the test's control runs its alarm job.
        #[cfg(feature = "failpoints")]
        if req.path() == test_alarms::INTERNAL_TEST_ALARM_PASS {
            self.test_pass.set(true);
            return <Self as DurableObject>::alarm(self).await;
        }
        let is_write = req.method() != Method::Get;
        // A request that migrates the room arms it afterwards, a read included, so scans left over from before the migration still
        // end on time.
        let migrates = {
            let sql = self.state.storage().sql();
            store::is_initialized(&sql).unwrap_or(false)
                && store::needs_migration(&sql).unwrap_or(false)
        };
        let denial = if is_write {
            Self::denial_context(&req)
        } else {
            None
        };
        // The release epoch before the request: if the request moved it, an unpublish trigger fired, and the release
        // bookkeeping runs once it has committed (ADR 0010, M6 step 6).
        let epoch_before = if is_write {
            takedown::release_epoch(&self.state.storage().sql())
        } else {
            None
        };
        self.link_open_tasks_once();
        let response = match self.dispatch(req).await {
            Ok(value) => Response::from_json(&value),
            Err(error) => {
                if let (Some((identity, action)), Some(code)) = (&denial, error.code()) {
                    if is_authority_refusal(action, code) {
                        self.hold_denial(identity, action, code).await;
                    }
                }
                error.into_response()
            }
        };
        if is_write && takedown::release_epoch(&self.state.storage().sql()) != epoch_before {
            release_commit::bookkeeping(&self.state);
        }
        if is_write || migrates {
            // The command has already committed, so a scheduling problem can't change its answer. The next write retries.
            if let Err(error) = self.arm(false, false).await {
                console_error!("couldn't schedule delivery: {:?}", error);
            }
        }
        response
    }

    async fn alarm(&self) -> Result<Response> {
        // Test builds only: in a room whose alarms the test runs, the runtime's firing runs nothing, and records the
        // alarm it took, so a test can still see it was set. The flag is set and read in one poll, so no other run can
        // take it.
        #[cfg(feature = "failpoints")]
        if !self.test_pass.replace(false)
            && test_alarms::held_for_the_test(&self.state.storage().sql())
        {
            test_alarms::held(&self.state).await;
            return Response::ok("held for the test");
        }
        // The platform never runs two alarms of one object at once, and the provisioning job counts on that: it reads
        // an attempt with no recorded outcome as a run that died. The test pool's `runDurableObjectAlarm` calls this
        // handler directly, beside a run the runtime started itself. In test builds a direct call waits its turn.
        #[cfg(feature = "failpoints")]
        let _turn = self.test_alarm_turn.lock().await;
        let denials = self.flush_denials();
        if let Err(error) = &denials {
            console_error!("couldn't record denials: {:?}", error.code());
            #[cfg(feature = "failpoints")]
            test_alarms::arming(
                &self.state.storage().sql(),
                now_ms() + (DENIAL_FLUSH_SECS as i64) * 1000,
            );
            if let Err(error) = self
                .state
                .storage()
                .set_alarm(std::time::Duration::from_secs(DENIAL_FLUSH_SECS))
                .await
            {
                console_error!("couldn't schedule the denial record: {:?}", error);
            }
        }
        // A job below may fire an unpublish trigger, a repository's link degraded: then the release bookkeeping runs
        // before the alarm sets its next wake.
        let epoch_before = takedown::release_epoch(&self.state.storage().sql());
        // A hold on the room's app that has run out unpublishes it for good (M6 step 6), before the applier runs, so
        // the hosts' entries come out in this same alarm. The clock is the release commands' own, which a test sets.
        self.settle_hold();
        // A takedown's serve entries first, before anything slower: the applier never waits behind a job (ADR 0010).
        if let Err(error) = takedown::upkeep(&self.state, &self.env).await {
            console_error!("takedown upkeep failed: {:?}", error.code());
        }
        // The preview hosts' entries and the preview namespace's scripts (M8 step 6), right after production's, each
        // through its own provider: neither ever touches the other's.
        if let Err(error) = preview_apply::upkeep(&self.state, &self.env).await {
            console_error!("preview upkeep failed: {:?}", error.code());
        }
        // A custom host's marker (M6 step 8e), right after the applier has written what it wants.
        if let Err(error) = self.custom_marker_upkeep().await {
            console_error!("custom marker upkeep failed: {:?}", error.code());
        }
        // What an erased room still owes, before its deletion jobs, so a change they make is noted (ruling of 2026-12-12).
        let owing_before = room_delete::owing_if_erased(&self.state.storage().sql());
        // An app's data owed a deletion (S4 of the store plan), after the applier and the script deletes.
        if let Err(error) = self.store_delete_upkeep().await {
            console_error!("store delete upkeep failed: {:?}", error.code());
        }
        // A managed service's database owed a deletion (issue 892, slice 3), after the store's.
        if let Err(error) = self.service_delete_upkeep().await {
            console_error!("service delete upkeep failed: {:?}", error.code());
        }
        self.note_owing_change(owing_before).await;
        // A managed database's size read again, and its label's storage-cap key written or removed (issue 892), after
        // the deletion job, so a database just owed is no longer counted.
        if let Err(error) = self.service_size_upkeep().await {
            console_error!("service size upkeep failed: {:?}", error.code());
        }
        // The custom hostname's proof job (M6 step 8): one bounded step, after the applier.
        if let Err(error) = self.hostname_upkeep().await {
            console_error!("hostname upkeep failed: {:?}", error.code());
        }
        // A deleted room's slot given back and, 7 days on, its content erased (decision 276).
        match self.room_delete_upkeep().await {
            Ok(()) => self.room_delete_failures.set(0),
            Err(error) => {
                console_error!("room delete upkeep failed: {:?}", error.code());
                self.room_delete_failures
                    .set(self.room_delete_failures.get().saturating_add(1));
            }
        }
        // Nothing new starts for a deleted room: no repository made, no merge, no read of a change and no offer sent. What
        // takes things down above still runs.
        let deleted = room_delete::is_deleted(&self.state.storage().sql()).unwrap_or(false);
        let index = self.drain_index().await;
        if let Err(error) = &index {
            console_error!("index projection failed: {:?}", error);
        }
        let sql = self.state.storage().sql();
        // The reconcile first, so a row it finds missing is written in this same alarm.
        self.verify_public_index(&sql).await;
        let public_index = match self.env.d1("DB") {
            Ok(db) => visibility::drain_public_index(&sql, &db).await,
            Err(error) => Err(error.into()),
        };
        if let Err(error) = &public_index {
            // The error code and the room's ID only. An internal error's message can carry D1's text, so it's never logged.
            let room = rows(&sql, "SELECT id FROM workspace", vec![])
                .ok()
                .and_then(|r| r.first().and_then(|r| text(&r["id"])))
                .unwrap_or_default();
            console_error!(
                "public index projection failed: room={} code={}",
                room,
                error.code().unwrap_or("internal_error")
            );
        }
        // A pending request for the room's repository. It always leaves the request ready, failed or uncertain.
        let provisioned = if deleted {
            Ok(())
        } else {
            self.provision().await
        };
        if let Err(error) = &provisioned {
            console_error!("provisioning failed: {:?}", error.code());
        }
        // The job keeps its own wait, so its failure doesn't bring the alarm back in five seconds.
        let repo_index = self.repository_upkeep(&sql).await;
        // Each app label not yet in D1's lookup table (M6 step 6, 6f), labels from before approval existed included.
        let label_index = self.label_index_upkeep(&sql).await;
        if let Err(error) = &label_index {
            console_error!(
                "release: label index failed: code={}",
                error.code().unwrap_or("internal_error")
            );
        }
        // A merge that was asked for is carried out, one recorded step at a time.
        if let Err(error) = if deleted {
            Ok(())
        } else {
            self.merge_upkeep().await
        } {
            console_error!("merge upkeep failed: {:?}", error.code());
        }
        // Payment records a Stripe nudge marked due, read back from Stripe (issue 846, slice P3).
        if let Err(error) = self.payment_read_upkeep().await {
            console_error!("payment read upkeep failed: {:?}", error.code());
        }
        // A separate Release branch's setup (issue 835, slice R4): one pass, after the merge job's.
        if let Err(error) = if deleted {
            Ok(())
        } else {
            self.release_branch_setup_upkeep().await
        } {
            console_error!("release branch setup failed: {:?}", error.code());
        }
        // A promotion into the separate Release branch (issue 835, slice R5): one pass, after the setup's.
        if let Err(error) = if deleted {
            Ok(())
        } else {
            self.release_promotion_upkeep().await
        } {
            console_error!("release promotion failed: {:?}", error.code());
        }
        // A ready link's protections and settings, read back once a day (ADR 0009's drift check).
        if let Err(error) = self.readiness_upkeep().await {
            console_error!("readiness upkeep failed: {:?}", error.code());
        }
        // The person's own repository read again once a day, and a working copy archived, unarchived or deleted as section 7
        // of EXISTING-REPO.md says (issue 741, slice E8). In a deleted room too, where only the copy's retirement and its
        // routing run. Before the sync and token upkeep, so a link it suspends is neither synced nor left with live tokens.
        if let Err(error) = self.upstream_lifecycle_upkeep().await {
            console_error!("upstream lifecycle upkeep failed: {:?}", error.code());
        }
        // A working copy's sync from the person's repository, for an accepted task's base or once a day (issue 741). Before
        // token upkeep, so tokens on a link it degrades are revoked in this same alarm.
        if let Err(error) = if deleted {
            Ok(())
        } else {
            self.sync_upkeep().await
        } {
            console_error!("sync upkeep failed: {:?}", error.code());
        }
        // A pull request a send opened on the person's own repository, read again while it's open (issue 741).
        if let Err(error) = if deleted {
            Ok(())
        } else {
            self.upstream_pr_upkeep().await
        } {
            console_error!("upstream pull request upkeep failed: {:?}", error.code());
        }
        // Agent repository tokens whose authority ended are taken back. Each keeps its own backoff. After the merge
        // pass and the scheduled read-back, so a link either degraded has its tokens revoked in this same alarm.
        if let Err(error) = self.repo_token_upkeep().await {
            console_error!("repo token upkeep failed: {:?}", error.code());
        }
        // Pull requests whose state is stale are read again, within the read cap.
        if let Err(error) = if deleted {
            Ok(())
        } else {
            self.refresh_changes().await
        } {
            console_error!("change refresh failed: {:?}", error.code());
        }
        // A link off ready unpublishes the room's app, once the deployment's ceiling allows it: worked out from the
        // room's rows on every alarm, so a restart between the degrade and the unpublish loses nothing.
        self.repo_unpublish_from_alarm().await;
        // A person invitation's address goes once it ends or expires. Only in a room on the current schema.
        if store::is_initialized(&sql).unwrap_or(false)
            && !store::needs_migration(&sql).unwrap_or(true)
        {
            if let Err(error) =
                person_invitations::erase_ended(&sql, Date::now().as_millis() as i64)
            {
                console_error!(
                    "couldn't erase ended invitation addresses: {:?}",
                    error.code()
                );
            }
            // Work-log drafts past their week, or whose submission moved on, are erased (issue 980). A failure backs off;
            // the log line carries a count or a code, never a task's text.
            match work_log::sweep_expired_drafts(&sql, Date::now().as_millis() as i64) {
                Ok(erased) => {
                    self.work_log_sweep_failures.set(0);
                    if erased > 0 {
                        console_log!("work_log.drafts_expired erased={}", erased);
                    }
                }
                Err(error) => {
                    console_error!("work_log.sweep_failed code={:?}", error.code());
                    self.work_log_sweep_failures
                        .set(self.work_log_sweep_failures.get().saturating_add(1));
                }
            }
        }
        // Site requests that ended close, and closed ones go 30 days on (issue 1046). Counts or a code only, never a host.
        if store::is_initialized(&sql).unwrap_or(false)
            && !store::needs_migration(&sql).unwrap_or(true)
        {
            // A failure backs off (the security review's L2 of PR 1177), as the work-log sweep's does.
            match site_requests::sweep(&sql, Date::now().as_millis() as i64) {
                Ok((closed, deleted)) => {
                    self.site_request_sweep_failures.set(0);
                    if closed + deleted > 0 {
                        console_log!(
                            "runner_site_request.swept closed={} deleted={}",
                            closed,
                            deleted
                        );
                    }
                }
                Err(error) => {
                    console_error!("runner_site_request.sweep_failed code={:?}", error.code());
                    self.site_request_sweep_failures
                        .set(self.site_request_sweep_failures.get().saturating_add(1));
                }
            }
        }
        // A stuck scan fails closed here, and this failing holds up nothing else.
        if let Err(error) = self.expire_scans() {
            console_error!("couldn't end overdue scans: {:?}", error.code());
        }
        // Before anything slower, so a room's turn on the scan queue isn't held up.
        self.queue_scan_turns().await;
        self.sweep_files().await;
        // One failing doesn't hold up the other.
        let outbox = self.drain_outbox().await;
        // A2A offers go on their own queue. An attempt that couldn't be queued waits with its own backoff.
        if let Err(error) = if deleted {
            Ok(())
        } else {
            self.drain_a2a().await
        } {
            console_error!("a2a outbox drain failed: {:?}", error.code());
        }
        if let Err(error) = &outbox {
            console_error!("outbox drain failed: {:?}", error);
        }
        // The release job's driver, after the takedown's work: one step, handed to a request of the room's own, so the
        // alarm never waits on an upload (M6 step 5).
        if release_driver::enabled(&sql, true) {
            // What came of the pass is kept in the room, so its backoff outlives the object (`release_drive_failure`).
            let pass = self.release_drive_pass(release_driver::Pass::HandOff).await;
            if let Err(error) = &pass {
                console_error!(
                    "release: a drive pass failed: code={}",
                    error.code().unwrap_or("internal_error")
                );
            }
            // Only in a room on the current schema: the alarm doesn't migrate one, and the table may not be there yet.
            let now = release_recheck::release_now(&sql);
            let current = store::is_initialized(&sql).unwrap_or(false)
                && !store::needs_migration(&sql).unwrap_or(true);
            if let Err(error) = current
                .then(|| release_driver::record_pass(&sql, pass.is_err(), now))
                .transpose()
            {
                console_error!(
                    "release: a drive pass's outcome wasn't recorded: code={}",
                    error.code().unwrap_or("internal_error")
                );
            }
        }
        // The Demo job (issue 979, slice G4b-2): drafts past their 30 days, then one job owed. A deleted or archived
        // room's takedowns run too. Nothing is asked of GitHub or Cloudflare unless DESIGN_DEMOS and the Demo
        // namespace are both set.
        if let Err(error) = self.demo_upkeep().await {
            console_error!("demo upkeep failed: {:?}", error.code());
        }
        if takedown::release_epoch(&sql) != epoch_before {
            release_commit::bookkeeping(&self.state);
        }
        if let Err(error) = self
            .arm(
                index.is_err()
                    || public_index.is_err()
                    || repo_index.is_err()
                    || label_index.is_err(),
                outbox.is_err(),
            )
            .await
        {
            console_error!("couldn't schedule delivery: {:?}", error);
            #[cfg(feature = "failpoints")]
            test_alarms::arming(&self.state.storage().sql(), now_ms() + 5000);
            self.state
                .storage()
                .set_alarm(std::time::Duration::from_secs(5))
                .await?;
        }
        Response::ok("ok")
    }
}

/// A disconnect's effect in one room: raise the floor, and remove the agent if it joined below it. The caller holds the
/// transaction, so a held fence replays through the same code.
fn fence_effect(sql: &SqlStorage, principal: &str, floor: i64, now: i64) -> R<()> {
    let prior = rows(
        sql,
        "SELECT min_generation FROM principal_fence WHERE principal_id = ?",
        vec![principal.into()],
    )?;
    let raises = prior.first().map_or(0, |f| int(&f["min_generation"])) < floor;
    exec(sql, "INSERT INTO principal_fence (principal_id, min_generation) VALUES (?, ?)
      ON CONFLICT (principal_id) DO UPDATE SET min_generation = max(min_generation, excluded.min_generation)", vec![principal.into(), floor.into()])?;
    // A new disconnect cancels earlier consent to return. A delayed retry of an old one doesn't.
    if raises {
        exec(sql, "UPDATE member SET owner_consented_at = NULL WHERE principal_id = ? AND revoked_at IS NOT NULL", vec![principal.into()])?;
    }
    let found = rows(sql, "SELECT join_generation FROM member WHERE principal_id = ? AND revoked_at IS NULL AND kind = 'agent'", vec![principal.into()])?;
    if found
        .first()
        .is_some_and(|m| int(&m["join_generation"]) < floor)
    {
        let system = Caller {
            id: "system".to_string(),
            kind: PrincipalKind::Agent,
            role: Role::None,
            scopes: Scopes::PUBLIC_PARTICIPANT,
        };
        remove_member(sql, &system, "system", principal, "global_disconnect", now)?;
    }
    Ok(())
}

fn departure_fields(body: &Value) -> R<(String, String, String, i64)> {
    let left_at = body["left_at"]
        .as_i64()
        .ok_or_else(ApiError::invalid_argument)?;
    Ok((
        required(body, "person")?,
        required(body, "org")?,
        required(body, "actor")?,
        left_at,
    ))
}

/// An organization departure's effect in one room. The caller holds the transaction, so a held departure replays through the
/// same code.
fn departure_effect(sql: &SqlStorage, body: &Value, now: i64) -> R<()> {
    // A departure can take the room's last releaser away (M6 step 6, `releasers`).
    releasers::watching(sql, "org_departure", || {
        departure_effect_in_room(sql, body, now)
    })
}

fn departure_effect_in_room(sql: &SqlStorage, body: &Value, now: i64) -> R<()> {
    let (person, org, actor_id, left_at) = departure_fields(body)?;
    let actor = Caller {
        id: actor_id.clone(),
        kind: PrincipalKind::Person,
        role: Role::None,
        scopes: Scopes::PUBLIC_PARTICIPANT,
    };
    let found = rows(sql, "SELECT org_id, added_at FROM member WHERE principal_id = ? AND kind = 'person' AND revoked_at IS NULL", vec![person.as_str().into()])?;
    if let Some(member) = found.first() {
        let held = text(&member["org_id"]).unwrap_or_default();
        if org_departure_ends(&held, &org, int(&member["added_at"]), left_at) {
            remove_member(sql, &actor, "person", &person, "org_departure", now)?;
        }
    }
    let room_org = room_owner_org(sql)?;
    let invitations = rows(
        sql,
        "SELECT id, created_at FROM invitation WHERE created_by = ? AND status = 'pending'",
        vec![person.as_str().into()],
    )?;
    for invitation in &invitations {
        if org_departure_ends(&room_org, &org, int(&invitation["created_at"]), left_at) {
            let id = text(&invitation["id"]).unwrap_or_default();
            exec(
                sql,
                "UPDATE invitation SET status = 'withdrawn' WHERE id = ?",
                vec![id.as_str().into()],
            )?;
            let reason = json!({ "reason": "org_departure" }).to_string();
            audit(
                sql,
                &actor,
                "invitation.withdrawn",
                &id,
                None,
                Some(reason),
                now,
            )?;
        }
    }
    person_invitations::erase_ended(sql, now)?;
    // The room keeps its owner until recovery names another. They stop being a participant, so their tasks follow the
    // departure table and nothing more reaches their inbox. Each departure applies once, and one from before they
    // became owner under their current membership doesn't count.
    if is_owner(sql, &person)? && room_org == org {
        let since = rows(sql, "SELECT owner_since FROM workspace", vec![])?;
        let rejoined = since
            .first()
            .and_then(|room| room["owner_since"].as_i64())
            .is_some_and(|since| since > left_at);
        let note = json!({ "org_id": org, "left_at": left_at }).to_string();
        let noted = rows(
            sql,
            "SELECT id FROM audit_event WHERE action = 'owner.left_organization' AND new_json = ?",
            vec![note.as_str().into()],
        )?;
        if !rejoined && noted.is_empty() {
            exec(
                sql,
                "UPDATE workspace SET owner_left_at = MAX(COALESCE(owner_left_at, 0), ?)",
                vec![left_at.into()],
            )?;
            // Every grant rested on the owner's delegation, so tokens minted under one lose their authority.
            store::mark_stale_repo_tokens(sql, now)?;
            // The owner can no longer view the preview (M8 step 7).
            preview_access::raise_epoch(
                sql,
                podster_core::preview::EpochRaise::OrganizationDeparture,
                &actor.id,
                "person",
                now,
            )?;
            apply_departure_rules(sql, &actor, &person, now)?;
            objects::drop_uploads_of(sql, &actor.id, "person", &person, now)?;
            queue_index(sql, &person, &org, Some("owner"), now)?;
            audit(
                sql,
                &actor,
                "owner.left_organization",
                &person,
                None,
                Some(note),
                now,
            )?;
        }
    }
    Ok(())
}
