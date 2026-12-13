//! Promoting the Preview branch into the room's separate Release branch (issue 835, slice R5; `docs/spec/RELEASE-BRANCHES.md`
//! 3.4 and 4.2, recommendations accepted by the owner 2026-12-03, and spike R1).
//!
//! **The command** is `promoteRelease` (`POST release-promotions`, `{ expected_sha }`): the room's owner or a human admin,
//! as a person, while that authority holds, where release may happen now (`podster_policy::release::authorize_promotion`,
//! the approvers' rule; never an agent). Ship off refuses it (`ship_off`, rulings 32 and 36), then a room on a working copy
//! (`release_off`) or without a ready managed repository (`repo_not_ready`). What is
//! `podster_core::release_promotion::promotion_request`, **on the room's rows only**: a separate Release branch releases
//! now (`release_branch_same`), no setup or revert moves it (`branch_setup_in_flight`), no other promotion is on its way
//! (`promotion_in_flight`), `expected_sha` is the Preview branch's head the room recorded (`promotion_source_moved`), and
//! the Release branch doesn't already come from it (`promotion_up_to_date`). Nothing outside the room is read but the
//! caller's own standing and the organization's facts, as every release command reads them; GitHub isn't asked. It writes
//! the promotion `pending`, its job's record, an audit entry and `release_promotion.requested` to the room's owner and
//! admins who are people. A promotion publishes nothing: a release of its merge commit still needs its request and approval.
//!
//! **The job** runs from the room's alarm, one pass at a time, each counted before anything is asked of GitHub, and
//! **every pass checks the room's rows before it reads anything outside**: the promotion still pending, release on and the
//! room not deleted, the same ready managed repository, the configuration's version unchanged (`release_config_changed`:
//! the Release branch may be another), a separate Release branch still releasing, and Ship on. Then the requester's
//! standing, read from their own `Principal` and decided again by policy on the room's rows now (`not_allowed`). Then:
//! 1. the repository's protections, read back with the provisioning App exactly as the merge job reads them
//!    (`Workspace::readiness`); a difference degrades the link and ends the promotion `room_not_ready`;
//! 2. both heads, with the merge App: the Release branch's must be the head the room recorded, or it ends
//!    `release_branch_unexpected` (the review of PR 940: a failed move of the rulesets may have left it uncovered); the
//!    Preview branch's must still be `expected_sha`, or `promotion_source_moved`;
//! 3. the pull request, base the Release branch and head the Preview branch, found open or opened by the merge App, which
//!    must be exactly that at `expected_sha`;
//! 4. `marked_at` written, then `expected_sha` marked `podster/review`; `called_at` written, then the merge called with
//!    `sha: expected_sha` and the `merge` method; then the pull request, the Release branch's head and its parents read
//!    back, and core decides: merged only when the merge commit is the head and its parents are the recorded head and
//!    `expected_sha`. Then the promotion is `merged`, and its merge commit is the Release branch's newest move, the
//!    room's release candidate, in the same transaction, with `release_promotion.merged`.
//!
//! **Unknown fails closed.** A pass that can't read or write GitHub waits longer each time, up to
//! `MAX_PROMOTION_PASSES` before the call, then ends `promotion_unavailable`. Once the merge was called, nothing is
//! called again: later passes only read, and a read that settles nothing leaves the promotion `outcome_unknown`, read
//! again up to `MAX_UNKNOWN_PROMOTION_READS` times and then left so, never recorded as merged. While a promotion's merge is
//! called and unsettled, a release that finds GitHub's head elsewhere is unverified, not unexpected, as for a task merge.
//!
//! **Tokens.** The provisioning App's token is given back by the read-back on every way out of it; each merge App call
//! mints its own token for the one repository and revokes it before it returns. Any that couldn't be revoked are logged
//! by room ID. **Branch names never leave the room's rows and GitHub's calls**: events carry the promotion's ID and reason
//! codes, logs carry IDs and statuses.
use super::release_config::{caller_holds, on_room, ConfigReads};
use super::*;
use crate::github::promotion::PromotionSeen;
use crate::github::{MergeApp, MergeStepRead, Merger};
use podster_core::provisioning::job_backoff_ms;
use podster_core::release_promotion::{
    decide_landed, heads_before, promotion_request, pull_fits, PromotionAsk, PromotionFailure,
    PromotionStep, PromotionTarget, MAX_PROMOTION_PASSES, MAX_UNKNOWN_PROMOTION_READS,
};
use podster_policy::release::{authorize_promotion, authorize_release_list, ReleaseRoom};

/// Who a job's events are from: nobody in the room.
const SYSTEM: &str = "system";
/// The most promotions `listReleasePromotions` answers, newest first.
const MAX_LISTED: i64 = 20;

/// Whether the caller may promote at all, by the room's rows alone, before anything outside is read: the approvers'
/// rule, with the room's facts taken as allowing, so only who is asking refuses here. A stored answer goes only to
/// someone who may still promote.
pub(super) fn may_promote(who: &Participant) -> R<()> {
    authorize_promotion(&who.caller, true, &ReleaseRoom::OPEN)
        .map_err(super::release_config::denial)
}

/// The body's `expected_sha`, a full commit ID in lower-case hex. That it names nothing else is asked once the caller's
/// authority was checked (`promoteRelease`'s list in closed_bodies.rs).
fn expected_named(body: &Value) -> R<String> {
    body.as_object().ok_or_else(ApiError::invalid_argument)?;
    body["expected_sha"]
        .as_str()
        .filter(|sha| {
            sha.len() == 40 && sha.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        })
        .map(str::to_owned)
        .ok_or_else(ApiError::invalid_argument)
}

/// Whether a setup of a Release branch, or a failed setup's move of the rulesets back, is under way.
fn setup_in_flight(sql: &SqlStorage) -> R<bool> {
    let setting_up = !rows(
        sql,
        "SELECT 1 AS found FROM release_branches WHERE state = 'setting_up'",
        vec![],
    )?
    .is_empty();
    let reverting = !rows(
        sql,
        "SELECT 1 AS found FROM release_branch_setup WHERE reverting = 1",
        vec![],
    )?
    .is_empty();
    Ok(setting_up || reverting)
}

/// Whether a promotion is on its way: pending, or its outcome unknown while the job still reads it.
fn in_flight(sql: &SqlStorage) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT 1 AS found FROM release_promotion p JOIN release_promotion_job j ON j.promotion_id = p.id
          WHERE p.state = 'pending' OR (p.state = 'outcome_unknown' AND j.next_at IS NOT NULL) LIMIT 1",
        vec![],
    )?
    .is_empty())
}

/// Whether a promotion's merge was called on GitHub and isn't settled: the Release branch's head on GitHub may be ahead
/// of the room's record until it is, as a task merge's is (`release_branch_check::merge_in_flight`).
pub(super) fn called_in_flight(sql: &SqlStorage) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT 1 AS found FROM release_promotion p JOIN release_promotion_job j ON j.promotion_id = p.id
          WHERE j.called_at IS NOT NULL AND (p.state = 'pending' OR (p.state = 'outcome_unknown' AND j.next_at IS NOT NULL)) LIMIT 1",
        vec![],
    )?
    .is_empty())
}

/// The Preview branch commit the Release branch's newest move came from: its start, a promotion's `expected_sha`, or, on
/// the same branch, the merge itself. `None` when the newest move is ambiguous or the room has none.
pub(super) fn release_source(sql: &SqlStorage) -> R<Option<String>> {
    let newest = rows(
        sql,
        "SELECT m.kind, m.sha, p.expected_sha FROM release_branch_move m LEFT JOIN release_promotion p ON p.id = m.promotion_id
          WHERE m.branch_role = 'release' ORDER BY m.seq DESC LIMIT 1",
        vec![],
    )?;
    Ok(newest.first().and_then(|row| match row["kind"].as_str() {
        Some("promotion") => text(&row["expected_sha"]),
        Some("start" | "merge") => text(&row["sha"]),
        _ => None,
    }))
}

/// The room's record of a merged promotion whose merge commit is `sha`, in the repository it was made in: a second way a
/// commit is Podster's (RELEASE-BRANCHES.md 4.4). `None` for any other commit.
pub(super) fn promoted(sql: &SqlStorage, sha: &str) -> R<Option<(String, i64)>> {
    Ok(rows(
        sql,
        "SELECT p.merge_sha, j.provider_repo_id FROM release_promotion p JOIN release_promotion_job j ON j.promotion_id = p.id
          WHERE p.state = 'merged' AND p.merge_sha = ? LIMIT 1",
        vec![sha.into()],
    )?
    .first()
    .and_then(|row| Some((text(&row["merge_sha"])?, row["provider_repo_id"].as_i64()?))))
}

/// Whether the room's reviewer rule, as it is now, holds for the task whose confirmed merge is `sha`, as `commit_of` asks
/// it of a task (ruling 46): the room doesn't require a person as reviewer, or that task's reviewer was one. A commit no
/// confirmed merge names fails closed when the room requires a person, and so does one that **any** confirmed merge naming
/// it fails (the 953 delta review): every one must have had a person reviewer, never only the first the rows happen to
/// give. `merge_task` never checks the rule, so a promotion carries its source's.
pub(super) fn source_rule_holds(sql: &SqlStorage, sha: &str) -> R<bool> {
    if !store::requires_person_review(sql)? {
        return Ok(true);
    }
    let reviewers = rows(
        sql,
        "SELECT reviewer_id FROM task_change WHERE merge_sha = ? AND merge_state = 'succeeded'",
        vec![sha.into()],
    )?;
    Ok(!reviewers.is_empty()
        && reviewers.iter().all(|row| {
            row["reviewer_id"]
                .as_str()
                .is_some_and(|reviewer| parse_kind_of(reviewer) == PrincipalKind::Person)
        }))
}

/// [`source_rule_holds`] for a promotion's merge commit: the rule of the Preview branch commit it promoted. False for a
/// commit no merged promotion names.
pub(super) fn promoted_rule_holds(sql: &SqlStorage, merge_sha: &str) -> R<bool> {
    let expected = rows(
        sql,
        "SELECT expected_sha FROM release_promotion WHERE state = 'merged' AND merge_sha = ? LIMIT 1",
        vec![merge_sha.into()],
    )?
    .first()
    .and_then(|row| text(&row["expected_sha"]));
    match expected {
        Some(expected) => source_rule_holds(sql, &expected),
        None => Ok(false),
    }
}

/// The Preview branch commit a released commit came from: a promotion's `expected_sha` for its merge commit, the commit
/// itself otherwise. For the tasks a candidate holds since what's live.
pub(super) fn source_of(sql: &SqlStorage, sha: &str) -> R<String> {
    Ok(rows(
        sql,
        "SELECT expected_sha FROM release_promotion WHERE state = 'merged' AND merge_sha = ? LIMIT 1",
        vec![sha.into()],
    )?
    .first()
    .and_then(|row| text(&row["expected_sha"]))
    .unwrap_or_else(|| sha.to_string()))
}

/// The room's ready managed repository: its ID, whether it's public, its default branch, the Preview branch, and its
/// owner's login (from the link's `full_name`), which the promotion's pull request search names.
struct Managed {
    repo_id: i64,
    public: bool,
    preview: String,
    owner: String,
}

fn managed(sql: &SqlStorage) -> R<Option<Managed>> {
    Ok(rows(
        sql,
        "SELECT l.provider_repo_id, l.visibility, l.default_branch, l.full_name FROM repo_link l
          WHERE l.provider = 'github' AND l.status = 'ready'
            AND NOT EXISTS (SELECT 1 FROM repo_link_source s WHERE s.link_id = l.id AND s.source = 'upstream')",
        vec![],
    )?
    .first()
    .and_then(|row| {
        Some(Managed {
            repo_id: row["provider_repo_id"].as_i64()?,
            public: row["visibility"].as_str() == Some("public"),
            preview: text(&row["default_branch"])?,
            owner: text(&row["full_name"])?.split('/').next()?.to_string(),
        })
    }))
}

/// A promotion as the contract's `ReleasePromotion` gives it: IDs, commits, a pull request's number, a state, a reason
/// code and times. Never a branch name.
fn view(row: &Value) -> Value {
    json!({
        "id": row["id"],
        "expected_sha": row["expected_sha"],
        "merge_sha": row["merge_sha"],
        "pr_number": row["pr_number"],
        "state": row["state"],
        "reason": row["reason"],
        "requested_by": row["requested_by"],
        "requested_at": row["requested_at"],
        "updated_at": row["updated_at"],
    })
}

const COLUMNS: &str =
    "id, expected_sha, merge_sha, pr_number, state, reason, requested_by, requested_at, updated_at";

fn one(sql: &SqlStorage, id: &str) -> R<Value> {
    rows(
        sql,
        &format!("SELECT {COLUMNS} FROM release_promotion WHERE id = ?"),
        vec![id.into()],
    )?
    .into_iter()
    .next()
    .map(|row| view(&row))
    .ok_or_else(|| ApiError::internal("a promotion just written isn't there"))
}

/// `listReleasePromotions`: the room's promotions, newest first, for whoever may list its releases (a person in the room
/// who isn't a guest). `{ promotions }`.
pub(super) fn read(sql: &SqlStorage, who: &Participant) -> R<Value> {
    authorize_release_list(&who.caller).map_err(super::release_config::denial)?;
    let promotions: Vec<Value> = rows(
        sql,
        &format!(
            "SELECT {COLUMNS} FROM release_promotion ORDER BY requested_at DESC, id DESC LIMIT ?"
        ),
        vec![MAX_LISTED.into()],
    )?
    .iter()
    .map(view)
    .collect();
    Ok(json!({ "promotions": promotions }))
}

/// A refusal of core's, as the API answers it: each 409.
fn refused(refusal: podster_core::release_promotion::PromotionRefusal) -> ApiError {
    // error-codes: type PromotionRefusal
    ApiError::api(409, refusal.code())
}

/// `promoteRelease`, in the room's transaction, after [`Workspace::config_reads`] with the organization's facts. **Run
/// only as the handler of `command_checked` whose recheck is [`may_promote`].**
pub(super) fn handle(
    sql: &SqlStorage,
    who: &Participant,
    body: &Value,
    reads: &ConfigReads,
    id: &str,
    now: i64,
) -> R<Value> {
    let caller = &who.caller;
    may_promote(who)?;
    let expected = expected_named(body)?;
    // Ship off refuses it after who is asking and the body's form (rulings 32 and 36): a promotion changes the branch
    // customers' releases come from.
    super::ship::require_on(sql)?;
    let holds = caller_holds(sql, reads, &caller.id)?;
    let room = on_room(sql, reads)?;
    authorize_promotion(caller, holds, &room).map_err(super::release_config::denial)?;
    // Only someone whose authority holds is told about the body's other fields.
    only_keys(body, crate::closed_bodies::PROMOTE_RELEASE)?;
    super::release_branch_setup::room_takes_branches(sql)?;
    let preview_head = super::release_moves::preview_head(sql)?;
    let source = release_source(sql)?;
    promotion_request(&PromotionAsk {
        separate_branch: super::release_branch_setup::ready_branch(sql)?.is_some(),
        setup_in_flight: setup_in_flight(sql)?,
        in_flight: in_flight(sql)?,
        expected_sha: &expected,
        preview_head: preview_head.as_deref(),
        release_source: source.as_deref(),
    })
    .map_err(refused)?;
    // The reviewer rule of the task whose merge is promoted, as the room has it now (ruling 46), as the task form asks it.
    if !source_rule_holds(sql, &expected)? {
        // error-codes: reviewer_rule_changed
        return Err(ApiError::api(409, "reviewer_rule_changed"));
    }
    // The head the merge commit's first parent must be. A ready separate branch always has its start recorded; one that
    // names no head fails closed, as GitHub's head elsewhere would.
    let Some(before) = super::release_moves::release_head(sql)? else {
        return Err(ApiError::api(409, "release_branch_unexpected"));
    };
    let repo = managed(sql)?.ok_or_else(|| ApiError::api(409, "repo_not_ready"))?;
    let version = rows(sql, "SELECT version FROM release_config", vec![])?
        .first()
        .map_or(0, |row| int(&row["version"]));
    exec(
        sql,
        "INSERT INTO release_promotion (id, expected_sha, state, requested_by, requested_at, updated_at) VALUES (?, ?, 'pending', ?, ?, ?)",
        vec![id.into(), expected.as_str().into(), caller.id.as_str().into(), now.into(), now.into()],
    )?;
    exec(
        sql,
        "INSERT INTO release_promotion_job (promotion_id, provider_repo_id, config_version, release_before, passes, next_at, updated_at)
           VALUES (?, ?, ?, ?, 0, ?, ?)",
        vec![
            id.into(),
            repo.repo_id.into(),
            version.into(),
            before.as_str().into(),
            now.into(),
            now.into(),
        ],
    )?;
    audit(
        sql,
        caller,
        "release_promotion.requested",
        id,
        None,
        Some(json!({ "state": "pending", "expected_sha": expected }).to_string()),
        now,
    )?;
    store::record_event_about(
        sql,
        "release_promotion.requested",
        &caller.id,
        Some(id),
        None,
        &Transition::NONE,
        roles::room_approvers(sql, &caller.id)?,
        now,
    )?;
    one(sql, id)
}

/// `recheckReleasePromotion` (the 953 review's follow-up, ruling 46's "recovery path"), in the room's transaction, after
/// [`Workspace::config_reads`] with the organization's facts. **Run only as the handler of `command_checked` whose
/// recheck is [`may_promote`].** A promotion whose merge was called and whose job gave up reading it, `outcome_unknown`
/// for good, may have merged on GitHub all the same: then the Release branch's head is its merge commit, which the room
/// never recorded, and every release fails closed `release_branch_unexpected` until someone acts. This lets the same
/// people who may promote have the job **read it once more**, exactly as its own reads after the call do: nothing is
/// called on GitHub again, and only a read that shows the merge commit as the Release branch's head, with the recorded
/// head and `expected_sha` as its parents, records it merged ([`decide_landed`]); a definite answer otherwise ends it
/// `failed`, and a read that settles nothing leaves it `outcome_unknown`, given up again. So it fails closed as before.
/// The body is `{}`. Refusals: who as [`handle`], then `not_found` for a promotion the room hasn't,
/// `promotion_not_unknown` (409) for one that isn't `outcome_unknown` with its reads given up, and
/// `promotion_in_flight` (409) while another promotion is on its way. One asked for under an earlier configuration
/// version is ended `release_config_changed` instead of being read again. Ship off doesn't refuse
/// it: it publishes nothing and changes nothing customers get, it only records what GitHub already shows. Writes the
/// job's next read and an audit entry, by the caller; no event.
pub(super) fn recheck(
    sql: &SqlStorage,
    who: &Participant,
    body: &Value,
    reads: &ConfigReads,
    id: &str,
    now: i64,
) -> R<Value> {
    let caller = &who.caller;
    may_promote(who)?;
    let holds = caller_holds(sql, reads, &caller.id)?;
    let room = on_room(sql, reads)?;
    authorize_promotion(caller, holds, &room).map_err(super::release_config::denial)?;
    // Only someone whose authority holds is told about the body, which names nothing.
    only_keys(body, crate::closed_bodies::RECHECK_RELEASE_PROMOTION)?;
    let Some(stuck) = job(sql, id)? else {
        return Err(ApiError::not_found());
    };
    // Only one the job gave up on: called, never settled, and no read left owed. One still being read is the job's.
    let stranded = !rows(
        sql,
        "SELECT 1 AS found FROM release_promotion p JOIN release_promotion_job j ON j.promotion_id = p.id
          WHERE p.id = ? AND p.state = 'outcome_unknown' AND p.pr_number IS NOT NULL AND j.called_at IS NOT NULL
            AND j.next_at IS NULL",
        vec![id.into()],
    )?
    .is_empty();
    if !stranded {
        // error-codes: promotion_not_unknown
        return Err(ApiError::api(409, "promotion_not_unknown"));
    }
    // One promotion on its way at a time (the 965 review): another one pending, or still being read, refuses this. The
    // stranded one isn't on its way itself, since no read of it is owed.
    if in_flight(sql)? {
        return Err(refused(
            podster_core::release_promotion::PromotionRefusal::InFlight,
        ));
    }
    // The configuration moved since it was asked for (the 965 review): the Release branch may be another, so the read
    // would be against the wrong branch. It ends `release_config_changed`, as the job's own rows check ends a pending one,
    // and the room's candidate stays where it was. Answered as it now is.
    let version = rows(sql, "SELECT version FROM release_config", vec![])?
        .first()
        .map_or(-1, |row| int(&row["version"]));
    if version != stuck.config_version {
        fail(sql, id, PromotionFailure::ConfigChanged, now)?;
        return one(sql, id);
    }
    // One read: the job's pass counts it, reads at one short of the cap, and gives up again if it settles nothing.
    exec(
        sql,
        "UPDATE release_promotion_job SET passes = ?, next_at = ?, updated_at = ? WHERE promotion_id = ?",
        vec![
            (MAX_UNKNOWN_PROMOTION_READS - 1).into(),
            now.into(),
            now.into(),
            id.into(),
        ],
    )?;
    audit(
        sql,
        caller,
        "release_promotion.rechecked",
        id,
        Some(json!({ "state": "outcome_unknown" }).to_string()),
        Some(json!({ "state": "outcome_unknown", "read_again": true }).to_string()),
        now,
    )?;
    one(sql, id)
}

/// When a promotion's job is next due, or `None` with none owed.
pub(super) fn next_due(sql: &SqlStorage, env: &Env, now: i64) -> R<Option<i64>> {
    if !provisioning::enabled(env, sql)? {
        return Ok(None);
    }
    Ok(rows(
        sql,
        "SELECT min(j.next_at) AS due FROM release_promotion_job j JOIN release_promotion p ON p.id = j.promotion_id
          WHERE j.next_at IS NOT NULL AND p.state IN ('pending', 'outcome_unknown')",
        vec![],
    )?
    .first()
    .and_then(|row| row["due"].as_i64())
    .map(|due| due.max(now + 10)))
}

/// A promotion's job record and its promotion, as a pass reads them.
#[derive(Clone)]
struct Job {
    id: String,
    expected: String,
    state: String,
    requested_by: String,
    repo_id: i64,
    config_version: i64,
    before: String,
    pr_number: Option<i64>,
    called: bool,
    passes: i64,
}

fn job(sql: &SqlStorage, id: &str) -> R<Option<Job>> {
    Ok(rows(
        sql,
        "SELECT p.id, p.expected_sha, p.state, p.requested_by, p.pr_number, j.provider_repo_id, j.config_version,
           j.release_before, j.called_at, j.passes
         FROM release_promotion p JOIN release_promotion_job j ON j.promotion_id = p.id WHERE p.id = ?",
        vec![id.into()],
    )?
    .first()
    .and_then(|row| {
        Some(Job {
            id: text(&row["id"])?,
            expected: text(&row["expected_sha"])?,
            state: text(&row["state"])?,
            requested_by: text(&row["requested_by"])?,
            repo_id: row["provider_repo_id"].as_i64()?,
            config_version: int(&row["config_version"]),
            before: text(&row["release_before"])?,
            pr_number: row["pr_number"].as_i64(),
            called: !row["called_at"].is_null(),
            passes: int(&row["passes"]),
        })
    }))
}

/// What a pass works on once the rows let it through: the repository and both branches by name, for GitHub's calls only.
struct Target {
    repo: Managed,
    release: String,
}

/// The rows' checks, inside or outside a transaction: the promotion still pending, the room as it was asked in. A
/// failure ends the promotion with its code; nothing outside the room has been asked yet.
fn rows_check(sql: &SqlStorage, job: &Job) -> R<Result<Target, PromotionFailure>> {
    if job.state != "pending" {
        return Err(ApiError::internal("a promotion that isn't pending"));
    }
    let release_on = rows(sql, "SELECT enabled, version FROM release_config", vec![])?
        .first()
        .map(|row| (int(&row["enabled"]) == 1, int(&row["version"])));
    let (on, version) = release_on.unwrap_or((false, -1));
    if !on || room_delete::is_deleted(sql)? {
        return Ok(Err(PromotionFailure::RoomNotReady));
    }
    let Some(repo) = managed(sql)?.filter(|repo| repo.repo_id == job.repo_id) else {
        return Ok(Err(PromotionFailure::RoomNotReady));
    };
    if version != job.config_version {
        return Ok(Err(PromotionFailure::ConfigChanged));
    }
    let Some(release) = super::release_branch_setup::ready_branch(sql)? else {
        return Ok(Err(PromotionFailure::ConfigChanged));
    };
    if !super::ship::state(sql)?.on {
        return Ok(Err(PromotionFailure::ShipOff));
    }
    Ok(Ok(Target { repo, release }))
}

/// Whether the requester may still promote, by policy on the room's rows now and their own `Principal`'s answer. `None`
/// when a fact couldn't be read, which settles nothing.
fn authority(sql: &SqlStorage, requester: &str, reads: &ConfigReads) -> R<Option<bool>> {
    let record = repositories::recorded_giver(sql, requester)?;
    let caller = Caller {
        id: requester.to_string(),
        kind: record.as_ref().map_or(parse_kind_of(requester), |r| r.kind),
        role: record.as_ref().map_or(Role::None, |r| r.role),
        scopes: Scopes::PUBLIC_PARTICIPANT,
    };
    let holds = match caller_holds(sql, reads, requester) {
        Ok(holds) => holds,
        Err(_) => return Ok(None),
    };
    let room = match on_room(sql, reads) {
        Ok(room) => room,
        Err(_) => return Ok(None),
    };
    Ok(Some(authorize_promotion(&caller, holds, &room).is_ok()))
}

/// Ends a promotion `failed` with its reason, in one transaction with its ID-only event. A promotion already settled is
/// left as it is.
fn fail(sql: &SqlStorage, id: &str, failure: PromotionFailure, now: i64) -> R<()> {
    let open = rows(
        sql,
        "SELECT 1 AS open FROM release_promotion WHERE id = ? AND state IN ('pending', 'outcome_unknown')",
        vec![id.into()],
    )?;
    if open.is_empty() {
        return Ok(());
    }
    let code = failure.code();
    exec(
        sql,
        "UPDATE release_promotion SET state = 'failed', reason = ?, updated_at = ? WHERE id = ?",
        vec![code.into(), now.into(), id.into()],
    )?;
    exec(
        sql,
        "UPDATE release_promotion_job SET next_at = NULL, updated_at = ? WHERE promotion_id = ?",
        vec![now.into(), id.into()],
    )?;
    store::record_event_about(
        sql,
        "release_promotion.failed",
        SYSTEM,
        Some(id),
        None,
        &Transition {
            reason: Some(code),
            ..Transition::NONE
        },
        roles::room_approvers(sql, SYSTEM)?,
        now,
    )
}

/// Records a promotion GitHub showed merged, in one transaction: the promotion `merged` with its merge commit and the
/// Release branch's new move, the room's candidate from now on, with `release_promotion.merged`. The move is recorded
/// only while the room's record still holds the head the merge was made on and a separate branch still releases:
/// otherwise the promotion is merged on GitHub, and the room's candidate stays as it is, failing closed.
fn merged(sql: &SqlStorage, job: &Job, number: i64, merge_sha: &str, now: i64) -> R<()> {
    let open = rows(
        sql,
        "SELECT 1 AS open FROM release_promotion WHERE id = ? AND state IN ('pending', 'outcome_unknown')",
        vec![job.id.as_str().into()],
    )?;
    if open.is_empty() {
        return Ok(());
    }
    exec(
        sql,
        "UPDATE release_promotion SET state = 'merged', merge_sha = ?, pr_number = ?, reason = NULL, updated_at = ? WHERE id = ?",
        vec![merge_sha.into(), number.into(), now.into(), job.id.as_str().into()],
    )?;
    exec(
        sql,
        "UPDATE release_promotion_job SET next_at = NULL, updated_at = ? WHERE promotion_id = ?",
        vec![now.into(), job.id.as_str().into()],
    )?;
    let head_holds = super::release_moves::release_head(sql)?.as_deref() == Some(&job.before);
    if head_holds && super::release_branch_setup::ready_branch(sql)?.is_some() {
        exec(
            sql,
            "INSERT INTO release_branch_move (branch_role, sha, kind, promotion_id, recorded_at) VALUES ('release', ?, 'promotion', ?, ?)",
            vec![merge_sha.into(), job.id.as_str().into(), now.into()],
        )?;
    }
    store::record_event_about(
        sql,
        "release_promotion.merged",
        SYSTEM,
        Some(&job.id),
        None,
        &Transition::NONE,
        roles::room_approvers(sql, SYSTEM)?,
        now,
    )
}

/// What a read that settled nothing after the call leaves: `outcome_unknown`, read again on the job's next turns until
/// [`MAX_UNKNOWN_PROMOTION_READS`], then left so, never merged.
fn unknown(sql: &SqlStorage, id: &str, now: i64) -> R<()> {
    exec(
        sql,
        "UPDATE release_promotion SET state = 'outcome_unknown', updated_at = ? WHERE id = ? AND state = 'pending'",
        vec![now.into(), id.into()],
    )
}

/// How a step of a pass ended, other than going on.
enum Stop {
    /// GitHub couldn't be read or written, or a fact couldn't: the next pass tries again.
    Wait,
    /// A definite answer: the promotion ends with this reason.
    Fail(PromotionFailure),
}

impl Workspace {
    /// One pass of the oldest promotion that's due, if any.
    pub(super) async fn release_promotion_upkeep(&self) -> R<()> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)?
            || store::needs_migration(&sql)?
            || !provisioning::enabled(&self.env, &sql)?
        {
            return Ok(());
        }
        let now = now_ms();
        let due = rows(
            &sql,
            "SELECT p.id FROM release_promotion_job j JOIN release_promotion p ON p.id = j.promotion_id
              WHERE j.next_at IS NOT NULL AND j.next_at <= ? AND p.state IN ('pending', 'outcome_unknown')
              ORDER BY j.next_at LIMIT 1",
            vec![now.into()],
        )?;
        let Some(id) = due.first().and_then(|row| text(&row["id"])) else {
            return Ok(());
        };
        let Some(job) = job(&sql, &id)? else {
            return Ok(());
        };
        // The pass is counted, with the time of the next, before anything is asked of anyone.
        let counted = job.clone();
        self.in_transaction(move |sql| {
            let wait = job_backoff_ms(u32::try_from(counted.passes + 1).unwrap_or(u32::MAX));
            exec(
                sql,
                "UPDATE release_promotion_job SET passes = passes + 1, next_at = ?, updated_at = ? WHERE promotion_id = ?",
                vec![(now + wait).into(), now.into(), counted.id.as_str().into()],
            )
        })?;
        let room = super::release_driver::room_id(&sql);
        if job.called || job.state == "outcome_unknown" {
            return self.observe(&room, &job).await;
        }
        let outcome = if job.passes >= MAX_PROMOTION_PASSES {
            Err(Stop::Fail(PromotionFailure::Unavailable))
        } else {
            self.promotion_pass(&room, &job).await
        };
        match outcome {
            Ok(()) => Ok(()),
            Err(Stop::Wait) => {
                console_log!(
                    "{}",
                    json!({ "event": "promotion.waits", "ws": room, "promotion": job.id, "pass": job.passes + 1 })
                );
                Ok(())
            }
            Err(Stop::Fail(failure)) => {
                // GitHub's Release branch isn't where Podster left it: operators are told, as a release's check tells them.
                if failure == PromotionFailure::BranchUnexpected {
                    self.file_unexpected_finding().await;
                }
                console_log!(
                    "{}",
                    json!({ "event": "promotion.ended", "ws": room, "promotion": job.id, "reason": failure.code() })
                );
                let id = job.id.clone();
                self.in_transaction(move |sql| fail(sql, &id, failure, now_ms()))
            }
        }
    }

    /// Logs a merge App token this job couldn't revoke, by room and promotion ID only.
    fn note_promotion_token<T>(&self, read: &MergeStepRead<T>, room: &str, id: &str) {
        if !read.revoked {
            console_error!(
                "{}",
                json!({ "event": "promotion.token_unrevoked", "ws": room, "promotion": id })
            );
        }
    }

    /// The rows again, in a transaction, with `then` written when they still hold: the intent before a call to GitHub.
    fn intend(&self, job: &Job, column: &'static str) -> Result<(), Stop> {
        let job = job.clone();
        let decided = self
            .in_transaction(move |sql| {
                let Some(now_job) = self::job(sql, &job.id)? else {
                    return Ok(Err(None));
                };
                match rows_check(sql, &now_job) {
                    Err(_) => Ok(Err(None)),
                    Ok(Err(failure)) => Ok(Err(Some(failure))),
                    Ok(Ok(_)) => {
                        exec(
                            sql,
                            &format!("UPDATE release_promotion_job SET {column} = ?, updated_at = ? WHERE promotion_id = ?"),
                            vec![now_ms().into(), now_ms().into(), job.id.as_str().into()],
                        )?;
                        Ok(Ok(()))
                    }
                }
            })
            .map_err(|_| Stop::Wait)?;
        match decided {
            Ok(()) => Ok(()),
            Err(Some(failure)) => Err(Stop::Fail(failure)),
            Err(None) => Err(Stop::Wait),
        }
    }

    /// Steps 1 to 4 of a pass whose merge hasn't been called.
    async fn promotion_pass(&self, room: &str, job: &Job) -> Result<(), Stop> {
        let sql = self.state.storage().sql();
        // The room's rows first: nothing outside is asked about a promotion they already end.
        let target = match rows_check(&sql, job) {
            Ok(Ok(target)) => target,
            Ok(Err(failure)) => return Err(Stop::Fail(failure)),
            Err(_) => return Err(Stop::Wait),
        };
        // The requester's standing, from their own `Principal` and the organization's facts, decided on the rows now.
        let Ok(reads) = self.config_reads(&job.requested_by, true).await else {
            return Err(Stop::Wait);
        };
        let requester = job.requested_by.clone();
        match self
            .in_transaction(move |sql| authority(sql, &requester, &reads))
            .map_err(|_| Stop::Wait)?
        {
            Some(true) => {}
            Some(false) => return Err(Stop::Fail(PromotionFailure::NotAllowed)),
            None => return Err(Stop::Wait),
        }
        // 1. The repository's protections, with the provisioning App, whose token the read gives back on every way out.
        match self
            .readiness(
                target.repo.repo_id,
                target.repo.public,
                &target.repo.preview,
                room,
            )
            .await
        {
            super::merges::Readiness::Ready => {}
            super::merges::Readiness::CouldNotRead(_) => return Err(Stop::Wait),
            super::merges::Readiness::Mismatch(code) => {
                let repo_id = target.repo.repo_id;
                self.in_transaction(move |sql| {
                    super::merges::degrade(sql, repo_id, code, now_ms())
                })
                .map_err(|_| Stop::Wait)?;
                return Err(Stop::Fail(PromotionFailure::RoomNotReady));
            }
        }
        let Some(config) = self.merge_config(&sql) else {
            return Err(Stop::Wait);
        };
        let merger = MergeApp::new(config);
        let repo_id = target.repo.repo_id;
        // 2. Both heads, against the room's record.
        let read = merger
            .branch_heads(repo_id, &[&target.release, &target.repo.preview])
            .await;
        self.note_promotion_token(&read, room, &job.id);
        let heads = read.answer.map_err(|_| Stop::Wait)?;
        let [release_head, preview_head] = heads.as_slice() else {
            return Err(Stop::Wait);
        };
        heads_before(
            Some(&job.before),
            release_head.as_deref(),
            &job.expected,
            preview_head.as_deref(),
        )
        .map_err(Stop::Fail)?;
        // 3. The pull request: found open, or opened, and exactly the promotion's.
        let opened = merger
            .open_promotion(
                repo_id,
                &target.repo.owner,
                &target.release,
                &target.repo.preview,
                &job.id,
            )
            .await;
        self.note_promotion_token(&opened, room, &job.id);
        let pull = match opened.answer {
            Ok(Some(pull)) => pull,
            Ok(None) => return Err(Stop::Fail(PromotionFailure::OpenRefused)),
            Err(_) => return Err(Stop::Wait),
        };
        let promotion_target = PromotionTarget {
            repo_id,
            release_branch: &target.release,
            preview_branch: &target.repo.preview,
            expected_sha: &job.expected,
        };
        pull_fits(&pull.view(), &promotion_target).map_err(Stop::Fail)?;
        let (id, number) = (job.id.clone(), pull.number);
        self.in_transaction(move |sql| {
            exec(
                sql,
                "UPDATE release_promotion SET pr_number = ? WHERE id = ? AND state = 'pending'",
                vec![number.into(), id.as_str().into()],
            )
        })
        .map_err(|_| Stop::Wait)?;
        // 4. Mark, then merge, each written down first.
        self.intend(job, "marked_at")?;
        let mark = merger.mark(repo_id, &job.expected).await;
        self.note_promotion_token(&mark, room, &job.id);
        mark.answer.map_err(|_| Stop::Wait)?;
        self.intend(job, "called_at")?;
        let call = merger
            .merge_promotion(repo_id, number, &job.expected, &target.release, &job.id)
            .await;
        self.note_promotion_token(&call, room, &job.id);
        if call.failed_at_mint {
            // No token, so nothing was asked: this pass's call is taken off again.
            let id = job.id.clone();
            self.in_transaction(move |sql| {
                exec(
                    sql,
                    "UPDATE release_promotion_job SET called_at = NULL WHERE promotion_id = ?",
                    vec![id.as_str().into()],
                )
            })
            .map_err(|_| Stop::Wait)?;
            return Err(Stop::Wait);
        }
        // Once called, the job only reads: its passes count the reads from here.
        let id = job.id.clone();
        self.in_transaction(move |sql| {
            exec(
                sql,
                "UPDATE release_promotion_job SET passes = 0 WHERE promotion_id = ?",
                vec![id.as_str().into()],
            )
        })
        .map_err(|_| Stop::Wait)?;
        let (status, seen) = call.answer;
        match seen {
            Ok(seen) => self
                .settle(room, job, number, &promotion_target, Some(status), &seen)
                .await
                .map_err(|_| Stop::Wait),
            // The answer alone decides nothing: the next pass reads first.
            Err(_) => {
                let id = job.id.clone();
                self.in_transaction(move |sql| unknown(sql, &id, now_ms()))
                    .map_err(|_| Stop::Wait)
            }
        }
    }

    /// What core makes of a read after the call, recorded.
    async fn settle(
        &self,
        room: &str,
        job: &Job,
        number: i64,
        target: &PromotionTarget<'_>,
        call: Option<Option<u16>>,
        seen: &PromotionSeen,
    ) -> R<()> {
        let step = decide_landed(target, &job.before, call, &seen.view());
        let job = job.clone();
        match step {
            PromotionStep::Merged(merge_sha) => {
                let merge_sha = merge_sha.to_string();
                console_log!(
                    "{}",
                    json!({ "event": "promotion.merged", "ws": room, "promotion": job.id })
                );
                self.in_transaction(move |sql| merged(sql, &job, number, &merge_sha, now_ms()))
            }
            PromotionStep::Failed(failure) => {
                if failure == PromotionFailure::BranchUnexpected {
                    self.file_unexpected_finding().await;
                }
                console_log!(
                    "{}",
                    json!({ "event": "promotion.ended", "ws": room, "promotion": job.id, "reason": failure.code() })
                );
                self.in_transaction(move |sql| fail(sql, &job.id, failure, now_ms()))
            }
            PromotionStep::ReadAgain => {
                self.in_transaction(move |sql| unknown(sql, &job.id, now_ms()))
            }
        }
    }

    /// A pass at a promotion whose merge was called: it only reads, and the read settles it, or doesn't. After
    /// [`MAX_UNKNOWN_PROMOTION_READS`] reads it stops, `outcome_unknown`, never merged.
    async fn observe(&self, room: &str, job: &Job) -> R<()> {
        let sql = self.state.storage().sql();
        if job.passes >= MAX_UNKNOWN_PROMOTION_READS {
            console_error!(
                "{}",
                json!({ "event": "promotion.outcome_unknown_final", "ws": room, "promotion": job.id })
            );
            let id = job.id.clone();
            return self.in_transaction(move |sql| {
                unknown(sql, &id, now_ms())?;
                exec(
                    sql,
                    "UPDATE release_promotion_job SET next_at = NULL WHERE promotion_id = ?",
                    vec![id.as_str().into()],
                )
            });
        }
        let (Some(number), Some(repo), Some(release)) = (
            job.pr_number,
            managed(&sql)?.filter(|repo| repo.repo_id == job.repo_id),
            super::release_branch_setup::ready_branch(&sql)?,
        ) else {
            // Nothing to read it on any more: the outcome stays unknown, read again at the next turn until the cap.
            let id = job.id.clone();
            return self.in_transaction(move |sql| unknown(sql, &id, now_ms()));
        };
        let Some(config) = self.merge_config(&sql) else {
            return Ok(());
        };
        let read = MergeApp::new(config)
            .observe_promotion(job.repo_id, number, &release)
            .await;
        self.note_promotion_token(&read, room, &job.id);
        let Ok(seen) = read.answer else {
            let id = job.id.clone();
            return self.in_transaction(move |sql| unknown(sql, &id, now_ms()));
        };
        let target = PromotionTarget {
            repo_id: job.repo_id,
            release_branch: &release,
            preview_branch: &repo.preview,
            expected_sha: &job.expected,
        };
        self.settle(room, job, number, &target, None, &seen).await
    }
}
