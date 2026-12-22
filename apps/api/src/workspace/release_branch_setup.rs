//! A room's separate Release branch: setting it, and the job that sets it up (issue 835, slice R4;
//! `docs/spec/RELEASE-BRANCHES.md` sections 2 and 3.4, and spike R1's three changes in section 5).
//!
//! **The command** is `PUT release-config` with `release_branch` (`release_config::handle_set`), for the room's owner or
//! a human admin, as a person, where release is on and the room's repository is a ready managed one: policy decides who
//! (`authorize_release_config`, a change), then `core::release_branches::branch_change` what. A new branch is refused
//! `release_branch_exists` when GitHub already has one of that name (read before the transaction, [`Workspace::branch_on_github`]),
//! and every change is refused `branch_setup_in_flight` while a setup runs. A new name, or the same one after a failed
//! setup, writes `setting_up` and queues this job; going back writes `ready` with no branch, and the separate branch is
//! left on GitHub, still protected. Each raises the configuration's version, so every release asked under the old one
//! ends `release_config_changed`. Releases keep coming from the branch they came from (the Preview branch, or an earlier
//! separate branch that is ready) until the job reads the new one back (spec section 2).
//!
//! **The job** runs from the room's alarm, one pass at a time, each pass counted before anything is asked of GitHub:
//! 1. the room must still have release on and a ready managed repository, else it ends `room_not_ready`;
//! 2. the merge App reads the Release branch and the Preview branch: a Release branch already there, at any commit but the
//!    one this setup made it at, ends it `release_branch_exists`;
//! 3. the provisioning App moves both rulesets to cover the default branch and the Release branch, the update ruleset
//!    with `update`, `creation` and `deletion` bypassed by the merge App alone (`core::provisioning::cover_edits`). The room
//!    records the move before the first write, so readiness accepts either coverage until it is read back done;
//! 4. the Preview branch's head must be the newest merge the room confirmed (`core::release_branches::start_commit`);
//!    the merge App marks it `podster/review`, then creates the branch there with `POST /git/refs`, never moving one that
//!    is there (spike R1: creation is allowed only at a marked commit, and a refusal says only `422`);
//! 5. the branch is read back at that commit, and the rulesets are read back exactly on the new coverage. Then the room
//!    writes `ready` and records the branch's start as its first `release` move, the candidate's head from then on.
//!
//! A pass that can't read or write GitHub waits longer each time and tries again, up to `MAX_SETUP_PASSES`; anything
//! definite ends the setup `failed` with its reason code. **A failed setup moves the rulesets back** to what they covered
//! when it began, in passes of its own with the same backoff (ruling 39). Readiness accepts either coverage only while a
//! setup or that revert is under way; a revert that can't finish settles on the earlier coverage, so a ruleset still on
//! the new one then reads as a difference. The provisioning App's token is given back on every way out of a pass, and any
//! it couldn't revoke are counted in the log, by room ID. **Branch names never leave the room's rows and GitHub's calls:** events
//! carry reason codes, logs carry IDs and HTTP statuses, and only `getReleaseConfig` names a branch, to the same people.
use super::*;
use crate::github::{Config, GitHubApp, MergeApp, MergeConfig, Merger, Provider};
use podster_core::provisioning::{cover_edits, job_backoff_ms, verify_ready, Expected};
use podster_core::release_branches::{
    start_commit, BranchChange, BranchesState, SetupFailure, MAX_SETUP_PASSES,
};
use podster_core::upstream_send::RefStep;

/// Erased with a deleted room's content (`room_delete::erase_if_due`), in this order, before the core tables. The record of the Release branch's moves (issue 835): commits and the tasks whose merges made them, by ID. The room's
/// release-branch settings, promotions and what each release's request was decided on (issue 835, step 89): branch
/// names, commits and IDs. A promotion's job record (step 96): commits, a pull request's number, IDs and times. The setup
/// job's record of a separate Release branch (step 92): branch names, a commit and times. A release is named by ID only,
/// so these go whatever order the release records keep.
pub(super) const ERASED: &[&str] = &[
    "release_branch_move",
    "release_branches",
    "release_promotion",
    "release_candidate",
    "release_promotion_job",
    "release_branch_setup",
];

/// Who a job's events are from: nobody in the room.
const SYSTEM: &str = "system";

/// The Release branch the rulesets cover, as the room recorded it.
#[derive(Debug, Default)]
pub(super) struct Coverage {
    pub covered: Option<String>,
    covered_before: Option<String>,
    moving: bool,
}

impl Coverage {
    /// The coverage a move under way may still read back as, for `Expected::release_branch_before`.
    pub(super) fn before(&self) -> Option<Option<&str>> {
        self.moving.then_some(self.covered_before.as_deref())
    }
}

/// The room's record of what its rulesets cover. A room that never set a separate branch covers none.
pub(super) fn coverage(sql: &SqlStorage) -> R<Coverage> {
    Ok(rows(
        sql,
        "SELECT covered, covered_before, moving FROM release_branch_setup",
        vec![],
    )?
    .first()
    .map(|row| Coverage {
        covered: text(&row["covered"]),
        covered_before: text(&row["covered_before"]),
        moving: int(&row["moving"]) == 1,
    })
    .unwrap_or_default())
}

/// The separate Release branch releases come from now: the last one a setup read back ready and nobody went back from,
/// kept while another sets up or after it fails (spec section 2). `None` while releases come from the Preview branch.
pub(super) fn ready_branch(sql: &SqlStorage) -> R<Option<String>> {
    Ok(
        rows(sql, "SELECT releasing FROM release_branch_setup", vec![])?
            .first()
            .and_then(|row| text(&row["releasing"])),
    )
}

/// The branch and state the room holds now, for `core::release_branches::branch_change`. `None` with no row.
fn now_state(sql: &SqlStorage) -> R<Option<(Option<String>, BranchesState)>> {
    Ok(rows(
        sql,
        "SELECT release_branch, state FROM release_branches",
        vec![],
    )?
    .first()
    .map(|row| {
        (
            text(&row["release_branch"]),
            row["state"]
                .as_str()
                .and_then(BranchesState::parse)
                .unwrap_or(BranchesState::Ready),
        )
    }))
}

/// What the room holds now and the change a request asks for, as core decides it. The Preview branch is the linked
/// repository's default branch (phase one).
pub(super) fn decide(sql: &SqlStorage, asked: Option<&str>) -> R<OwnedChange> {
    let now = now_state(sql)?;
    let preview = default_branch(sql)?;
    let change = podster_core::release_branches::branch_change(
        now.as_ref()
            .map(|(branch, state)| (branch.as_deref(), *state)),
        preview.as_deref(),
        asked,
    )
    .map_err(|refusal| match refusal.code() {
        "branch_setup_in_flight" => ApiError::api(409, "branch_setup_in_flight"),
        _ => ApiError::invalid_argument(),
    })?;
    Ok(match change {
        BranchChange::Unchanged => OwnedChange::Unchanged,
        BranchChange::SetUp(name) => OwnedChange::SetUp(name.to_string()),
        BranchChange::Retry => OwnedChange::Retry,
        BranchChange::GoBack => OwnedChange::GoBack,
    })
}

/// [`BranchChange`], holding its name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum OwnedChange {
    Unchanged,
    SetUp(String),
    Retry,
    GoBack,
}

/// The linked managed repository's default branch, which is the Preview branch in phase one. `None` without a link.
fn default_branch(sql: &SqlStorage) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT default_branch FROM repo_link WHERE provider = 'github'",
        vec![],
    )?
    .first()
    .and_then(|row| text(&row["default_branch"])))
}

/// The room's ready managed repository, as the setup needs it: its ID, whether it's public and its default branch.
/// `None` for no link, one that isn't ready, or a working copy, where release is off (EXISTING-REPO.md question 9).
struct Managed {
    repo_id: i64,
    public: bool,
    default_branch: String,
}

fn managed(sql: &SqlStorage) -> R<Option<Managed>> {
    Ok(rows(
        sql,
        "SELECT l.provider_repo_id, l.visibility, l.default_branch FROM repo_link l
          WHERE l.provider = 'github' AND l.status = 'ready'
            AND NOT EXISTS (SELECT 1 FROM repo_link_source s WHERE s.link_id = l.id AND s.source = 'upstream')",
        vec![],
    )?
    .first()
    .and_then(|row| {
        Some(Managed {
            repo_id: row["provider_repo_id"].as_i64()?,
            public: row["visibility"].as_str() == Some("public"),
            default_branch: text(&row["default_branch"])?,
        })
    }))
}

/// Whether a branch change may happen in this room at all: a ready managed repository. A working copy's room is
/// answered `release_off`, since release is off there; any other room `repo_not_ready`. Release on is policy's.
pub(super) fn room_takes_branches(sql: &SqlStorage) -> R<()> {
    let copy = !rows(
        sql,
        "SELECT 1 AS copy FROM repo_link_source WHERE source = 'upstream'",
        vec![],
    )?
    .is_empty();
    if copy {
        return Err(ApiError::api(409, "release_off"));
    }
    if managed(sql)?.is_none() {
        return Err(ApiError::api(409, "repo_not_ready"));
    }
    Ok(())
}

/// Writes a change core accepted, in the caller's transaction: the branch row, the job's record, an audit entry and an
/// ID-only event to the room's owner and admins who are people. The caller raises the configuration's version.
pub(super) fn apply(sql: &SqlStorage, caller: &Caller, change: &OwnedChange, now: i64) -> R<()> {
    let (branch, kind) = match change {
        OwnedChange::Unchanged => return Ok(()),
        OwnedChange::SetUp(name) => (Some(name.clone()), "setting_up"),
        OwnedChange::Retry => (now_state(sql)?.and_then(|(branch, _)| branch), "setting_up"),
        OwnedChange::GoBack => (None, "ready"),
    };
    if kind == "setting_up" && branch.is_none() {
        return Err(ApiError::internal("no branch to set up"));
    }
    exec(
        sql,
        "INSERT INTO release_branches (singleton, release_branch, state, reason, set_by, set_at) VALUES (1, ?, ?, NULL, ?, ?)
           ON CONFLICT (singleton) DO UPDATE SET release_branch = excluded.release_branch, state = excluded.state, reason = NULL,
             set_by = excluded.set_by, set_at = excluded.set_at",
        vec![branch.as_deref().map_or(V::Null, V::from), kind.into(), caller.id.as_str().into(), now.into()],
    )?;
    if kind == "setting_up" {
        // A new name starts from nothing; the same name again keeps the commit an earlier pass made the branch at, so
        // the job finds the branch it made and not someone else's.
        // The setup starts from what the rulesets cover, or will once a move under way, a revert included, is finished:
        // that is `covered`, and what a failure moves them back to. A revert under way becomes this setup's first step.
        let fresh = matches!(change, OwnedChange::SetUp(_));
        exec(
            sql,
            "INSERT INTO release_branch_setup (singleton, covered, covered_before, moving, origin, reverting, releasing, start_sha, passes, next_at, updated_at)
               VALUES (1, NULL, NULL, 0, NULL, 0, NULL, NULL, 0, ?, ?)
             ON CONFLICT (singleton) DO UPDATE SET origin = covered, reverting = 0,
               start_sha = CASE WHEN ? THEN NULL ELSE start_sha END, passes = 0,
               next_at = excluded.next_at, updated_at = excluded.updated_at",
            vec![now.into(), now.into(), i64::from(fresh).into()],
        )?;
    } else {
        // Going back: no setup is owed, but a failed setup's revert still runs. The separate branch stays protected.
        exec(
            sql,
            "UPDATE release_branch_setup SET releasing = NULL, next_at = CASE WHEN reverting = 1 THEN next_at ELSE NULL END, updated_at = ?",
            vec![now.into()],
        )?;
        // Releases come from the Preview branch again: its newest move is the Release branch's head from now on, after a
        // ready branch or a failed move alike.
        super::release_moves::release_from_preview(sql, now)?;
    }
    audit(
        sql,
        caller,
        "release_branches.changed",
        "release_branches",
        None,
        Some(json!({ "state": kind }).to_string()),
        now,
    )?;
    record_event(
        sql,
        "release_branches.changed",
        &caller.id,
        None,
        &Transition {
            new_status: Some(kind),
            ..Transition::NONE
        },
        roles::room_approvers(sql, &caller.id)?,
        now,
    )
}

/// When the setup job, or a failed setup's revert, is next due, or `None` with neither owed.
pub(super) fn next_due(sql: &SqlStorage, env: &Env, now: i64) -> R<Option<i64>> {
    if !provisioning::enabled(env, sql)? {
        return Ok(None);
    }
    Ok(rows(
        sql,
        "SELECT s.next_at FROM release_branch_setup s JOIN release_branches b
          WHERE s.next_at IS NOT NULL AND (b.state = 'setting_up' OR s.reverting = 1)",
        vec![],
    )?
    .first()
    .and_then(|row| row["next_at"].as_i64())
    .map(|due| due.max(now + 10)))
}

/// How a step of a pass ended, other than going on.
enum Stop {
    /// GitHub couldn't be read or written: the next pass tries again.
    Wait,
    /// A definite answer: the setup ends `failed` with this reason code.
    Fail(&'static str),
}

impl From<SetupFailure> for Stop {
    fn from(failure: SetupFailure) -> Stop {
        Stop::Fail(failure.code())
    }
}

/// Ends the setup `failed`, or `ready`, in one transaction with its ID-only event.
fn finish(sql: &SqlStorage, outcome: Result<&str, &str>, now: i64) -> R<()> {
    let set = rows(
        sql,
        "SELECT state FROM release_branches WHERE state = 'setting_up'",
        vec![],
    )?;
    if set.is_empty() {
        return Ok(());
    }
    let (state, reason, kind) = match outcome {
        Ok(start) => {
            // The branch's first `release` move: the candidate's head from now on, until a promotion moves it.
            exec(
                sql,
                "INSERT INTO release_branch_move (branch_role, sha, kind, recorded_at) VALUES ('release', ?, 'start', ?)",
                vec![start.into(), now.into()],
            )?;
            exec(
                sql,
                "UPDATE release_branch_setup SET releasing = (SELECT release_branch FROM release_branches), next_at = NULL, updated_at = ?",
                vec![now.into()],
            )?;
            ("ready", None, "release_branches.ready")
        }
        Err(code) => {
            begin_revert(sql, now)?;
            ("failed", Some(code), "release_branches.failed")
        }
    };
    exec(
        sql,
        "UPDATE release_branches SET state = ?, reason = ?",
        vec![state.into(), reason.map_or(V::Null, V::from)],
    )?;
    record_event(
        sql,
        kind,
        SYSTEM,
        None,
        &Transition {
            reason,
            ..Transition::NONE
        },
        roles::room_approvers(sql, SYSTEM)?,
        now,
    )
}

/// A failed setup owes a move of the rulesets back to its `origin`, in the caller's transaction (ruling 39). A move under
/// way to the setup's branch is turned around; a finished one is started back; rulesets already on the origin owe
/// nothing. While moving back, readiness accepts the two coverages; once it's read back, only the origin.
fn begin_revert(sql: &SqlStorage, now: i64) -> R<()> {
    exec(
        sql,
        "UPDATE release_branch_setup SET
           covered_before = CASE WHEN moving = 1 AND covered IS NOT origin THEN covered
                                 WHEN moving = 0 AND covered IS NOT origin THEN covered ELSE covered_before END,
           moving = CASE WHEN covered IS NOT origin THEN 1 ELSE moving END,
           reverting = CASE WHEN covered IS NOT origin OR moving = 1 THEN 1 ELSE 0 END,
           covered = origin, passes = 0,
           next_at = CASE WHEN covered IS NOT origin OR moving = 1 THEN ? ELSE NULL END,
           updated_at = ?",
        vec![now.into(), now.into()],
    )
}

/// A revert that's done, or that can't go on: either way the rulesets settle on the origin alone, so readiness never again
/// accepts the failed setup's coverage. One still on it then reads as a difference and degrades the link.
fn settle_revert(sql: &SqlStorage, now: i64) -> R<()> {
    exec(
        sql,
        "UPDATE release_branch_setup SET moving = 0, covered_before = NULL, reverting = 0, next_at = NULL, updated_at = ?",
        vec![now.into()],
    )
}

impl Workspace {
    /// Whether a branch of this name is on the room's repository now, read with the merge App before a request's
    /// transaction: `Some(true)` refuses it `release_branch_exists`. `None` when it couldn't be read, or there's nothing to
    /// read it on; the job reads again before it makes anything, so this is never the last word.
    pub(super) async fn branch_on_github(&self, branch: &str) -> Option<bool> {
        let sql = self.state.storage().sql();
        let repo = managed(&sql).ok()??;
        let merger = MergeApp::new(MergeConfig::from_env(&self.env)?);
        let read = merger.branch_heads(repo.repo_id, &[branch]).await;
        self.note_unrevoked(read.revoked);
        read.answer.ok()?.first().map(Option::is_some)
    }

    fn note_unrevoked(&self, revoked: bool) {
        if !revoked {
            let room = rows(
                &self.state.storage().sql(),
                "SELECT id FROM workspace",
                vec![],
            )
            .ok()
            .and_then(|r| r.first().and_then(|r| text(&r["id"])))
            .unwrap_or_default();
            console_error!(
                "{}",
                json!({ "event": "branch_setup.token_unrevoked", "ws": room })
            );
        }
    }

    /// Gives the provisioning App's token back, and logs how many tokens this job couldn't revoke, by room ID only.
    async fn give_back(&self, provider: &GitHubApp) {
        let unrevoked = provider.release().await;
        if unrevoked > 0 {
            let room = rows(
                &self.state.storage().sql(),
                "SELECT id FROM workspace",
                vec![],
            )
            .ok()
            .and_then(|r| r.first().and_then(|r| text(&r["id"])))
            .unwrap_or_default();
            console_error!(
                "{}",
                json!({ "event": "branch_setup.provisioning_token_unrevoked", "ws": room, "count": unrevoked })
            );
        }
    }

    /// One pass of the setup job, or of a failed setup's revert, if one is due.
    pub(super) async fn release_branch_setup_upkeep(&self) -> R<()> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)?
            || store::needs_migration(&sql)?
            || !provisioning::enabled(&self.env, &sql)?
        {
            return Ok(());
        }
        let now = now_ms();
        if !rows(
            &sql,
            "SELECT 1 AS due FROM release_branch_setup WHERE reverting = 1 AND next_at IS NOT NULL AND next_at <= ?",
            vec![now.into()],
        )?
        .is_empty()
        {
            return self.revert_pass(now).await;
        }
        let due = rows(
            &sql,
            "SELECT b.release_branch, s.passes, s.start_sha FROM release_branches b JOIN release_branch_setup s
              WHERE b.state = 'setting_up' AND s.next_at IS NOT NULL AND s.next_at <= ?",
            vec![now.into()],
        )?;
        let Some(job) = due.first() else {
            return Ok(());
        };
        let Some(target) = text(&job["release_branch"]) else {
            return Ok(());
        };
        let passes = int(&job["passes"]);
        let recorded_start = text(&job["start_sha"]);
        // The pass is counted, with the time of the next, before anything is asked of GitHub.
        self.in_transaction(move |sql| {
            let wait = job_backoff_ms(u32::try_from(passes + 1).unwrap_or(u32::MAX));
            exec(
                sql,
                "UPDATE release_branch_setup SET passes = passes + 1, next_at = ?, updated_at = ?",
                vec![(now + wait).into(), now.into()],
            )
        })?;
        let outcome = if passes >= MAX_SETUP_PASSES {
            Err(Stop::Fail(SetupFailure::Unavailable.code()))
        } else {
            self.setup_pass(&target, recorded_start).await
        };
        let ended = match outcome {
            Ok(start) => Some(Ok(start)),
            Err(Stop::Fail(code)) => Some(Err(code)),
            Err(Stop::Wait) => None,
        };
        let room = rows(&sql, "SELECT id FROM workspace", vec![])?
            .first()
            .and_then(|r| text(&r["id"]))
            .unwrap_or_default();
        match ended {
            None => {
                console_log!(
                    "{}",
                    json!({ "event": "branch_setup.waits", "ws": room, "pass": passes + 1 })
                );
                Ok(())
            }
            Some(outcome) => {
                let code = outcome.as_ref().err().copied();
                console_log!(
                    "{}",
                    json!({ "event": "branch_setup.ended", "ws": room, "reason": code })
                );
                self.in_transaction(move |sql| {
                    finish(
                        sql,
                        outcome.as_ref().map(String::as_str).map_err(|c| *c),
                        now_ms(),
                    )
                })
            }
        }
    }

    /// One pass of a failed setup's revert: the rulesets moved back to the origin, then read back exactly on it. A pass
    /// that can't reach GitHub waits as a setup's does; one that finds anything else, or the last pass, settles on the
    /// origin anyway.
    async fn revert_pass(&self, now: i64) -> R<()> {
        let sql = self.state.storage().sql();
        let passes = rows(
            &sql,
            "SELECT passes, origin FROM release_branch_setup",
            vec![],
        )?;
        let Some(row) = passes.first() else {
            return Ok(());
        };
        let passes = int(&row["passes"]);
        let origin = text(&row["origin"]);
        self.in_transaction(move |sql| {
            let wait = job_backoff_ms(u32::try_from(passes + 1).unwrap_or(u32::MAX));
            exec(
                sql,
                "UPDATE release_branch_setup SET passes = passes + 1, next_at = ?, updated_at = ?",
                vec![(now + wait).into(), now.into()],
            )
        })?;
        let outcome = match (managed(&sql)?, Config::from_env(&self.env)) {
            (Some(repo), Some(config)) if passes < MAX_SETUP_PASSES => {
                let provider = GitHubApp::new(config);
                let moved = self
                    .move_rulesets(&provider, &repo, origin.as_deref())
                    .await;
                self.give_back(&provider).await;
                moved
            }
            (Some(_), None) if passes < MAX_SETUP_PASSES => Err(Stop::Wait),
            _ => Err(Stop::Fail(SetupFailure::Unavailable.code())),
        };
        let room = rows(&sql, "SELECT id FROM workspace", vec![])?
            .first()
            .and_then(|r| text(&r["id"]))
            .unwrap_or_default();
        match outcome {
            Err(Stop::Wait) => {
                console_log!(
                    "{}",
                    json!({ "event": "branch_setup.revert_waits", "ws": room, "pass": passes + 1 })
                );
                Ok(())
            }
            done => {
                let code = match &done {
                    Err(Stop::Fail(code)) => Some(*code),
                    _ => None,
                };
                console_log!(
                    "{}",
                    json!({ "event": "branch_setup.revert_ended", "ws": room, "reason": code })
                );
                self.in_transaction(|sql| settle_revert(sql, now_ms()))
            }
        }
    }

    /// Steps 1 to 5 of a pass. `Ok` with the commit the branch starts at once it and the rulesets read back right. The
    /// provisioning App's token, once there is one, is given back however the steps end.
    async fn setup_pass(
        &self,
        target: &str,
        recorded_start: Option<String>,
    ) -> Result<String, Stop> {
        let sql = self.state.storage().sql();
        let room_on = rows(&sql, "SELECT enabled FROM release_config", vec![])
            .map_err(|_| Stop::Wait)?
            .first()
            .is_some_and(|row| int(&row["enabled"]) == 1)
            && !room_delete::is_deleted(&sql).unwrap_or(true);
        let repo = managed(&sql).map_err(|_| Stop::Wait)?;
        let (Some(repo), true) = (repo, room_on) else {
            return Err(SetupFailure::RoomNotReady.into());
        };
        let (Some(config), Some(merge)) = (
            Config::from_env(&self.env),
            MergeConfig::from_env(&self.env),
        ) else {
            return Err(Stop::Wait);
        };
        let provider = GitHubApp::new(config);
        let outcome = self
            .setup_steps(
                &provider,
                &MergeApp::new(merge),
                &repo,
                target,
                recorded_start,
            )
            .await;
        self.give_back(&provider).await;
        outcome
    }

    /// Steps 2 to 5, with the provisioning App held by the caller, which gives its token back.
    async fn setup_steps(
        &self,
        provider: &GitHubApp,
        merger: &MergeApp,
        repo: &Managed,
        target: &str,
        recorded_start: Option<String>,
    ) -> Result<String, Stop> {
        let sql = self.state.storage().sql();
        // 2. Is it there already, and where is the Preview branch?
        let read = merger
            .branch_heads(repo.repo_id, &[target, &repo.default_branch])
            .await;
        self.note_unrevoked(read.revoked);
        let heads = read.answer.map_err(|_| Stop::Wait)?;
        let (release_head, preview_head) = match heads.as_slice() {
            [release, preview] => (release.clone(), preview.clone()),
            _ => return Err(Stop::Wait),
        };
        if let Some(head) = &release_head {
            if Some(head) != recorded_start.as_ref() {
                return Err(SetupFailure::BranchExists.into());
            }
        }
        // 3. Both rulesets onto the new coverage, before the branch exists, so it's never there uncovered.
        self.move_rulesets(provider, repo, Some(target)).await?;
        // 4. The start: the newest merge the room recorded, where GitHub still has it; marked, then made there.
        let start = match (&release_head, recorded_start) {
            (Some(_), Some(start)) => start,
            _ => {
                let recorded = super::release_moves::preview_head(&sql).map_err(|_| Stop::Wait)?;
                let start = start_commit(
                    recorded.as_deref(),
                    preview_head.as_deref().unwrap_or_default(),
                )?
                .to_string();
                let kept = start.clone();
                self.in_transaction(move |sql| {
                    exec(
                        sql,
                        "UPDATE release_branch_setup SET start_sha = ?",
                        vec![kept.as_str().into()],
                    )
                })
                .map_err(|_| Stop::Wait)?;
                let marked = merger.mark(repo.repo_id, &start).await;
                self.note_unrevoked(marked.revoked);
                marked.answer.map_err(|_| Stop::Wait)?;
                let made = merger
                    .make_release_branch(repo.repo_id, target, &start)
                    .await;
                self.note_unrevoked(made.revoked);
                match made.answer {
                    Ok(RefStep::Holds) => {}
                    Ok(RefStep::CommitChanged) => return Err(SetupFailure::BranchExists.into()),
                    Ok(RefStep::Create) => return Err(Stop::Wait),
                    Err(crate::github::Failure::Status(422)) => {
                        return Err(SetupFailure::CreateRefused.into())
                    }
                    Err(_) => return Err(Stop::Wait),
                }
                start
            }
        };
        // 5. Read back: the branch at its start, and the rulesets exactly on the new coverage.
        let read = merger.branch_heads(repo.repo_id, &[target]).await;
        self.note_unrevoked(read.revoked);
        match read.answer.map_err(|_| Stop::Wait)?.as_slice() {
            [Some(head)] if *head == start => {}
            _ => return Err(SetupFailure::BranchUnconfirmed.into()),
        }
        self.read_coverage(provider, repo, Some(target)).await?;
        Ok(start)
    }

    /// Reads the repository back and judges it ready exactly on `target`'s coverage (`None`: the default branch alone).
    async fn read_coverage(
        &self,
        provider: &GitHubApp,
        repo: &Managed,
        target: Option<&str>,
    ) -> Result<(), Stop> {
        let expected = Expected {
            repo_id: repo.repo_id,
            org_id: provider.config().org_id,
            merge_app_id: provider.config().merge_app_id,
            public: repo.public,
            upstream: false,
            release_branch: target,
            release_branch_before: None,
            // A link still being backfilled may move its two rulesets without F-6's three; one that is there is judged.
            // A record the room can't read waits, as a read that couldn't be made does: never judged as backfilling.
            backfill: super::branch_rules::backfill_due(&self.state.storage().sql(), repo.repo_id)
                .map_err(|_| Stop::Wait)?,
        };
        let (observed, _) = provider
            .read_back(repo.repo_id)
            .await
            .map_err(|_| Stop::Wait)?;
        verify_ready(&expected, &observed).map_err(|not_ready| Stop::Fail(not_ready.code()))
    }

    /// Step 3, and a revert: moves the rulesets until they cover `target` (`None`: the default branch alone), the update
    /// ruleset first. A move an earlier setup or revert left halfway is finished first, so the rulesets are only ever on one of two coverages. The room records each move before its
    /// first write and clears it once the rulesets read back done.
    async fn move_rulesets(
        &self,
        provider: &GitHubApp,
        repo: &Managed,
        target: Option<&str>,
    ) -> Result<(), Stop> {
        let sql = self.state.storage().sql();
        // Finishing an earlier move, starting this one, writing it and finding it done: four turns at most.
        for _ in 0..4 {
            let now_coverage = coverage(&sql).map_err(|_| Stop::Wait)?;
            if !now_coverage.moving {
                if now_coverage.covered.as_deref() == target {
                    return Ok(());
                }
                let target = target.map(str::to_string);
                self.in_transaction(move |sql| {
                    exec(
                        sql,
                        "UPDATE release_branch_setup SET moving = 1, covered_before = covered, covered = ?",
                        vec![target.as_deref().map_or(V::Null, V::from)],
                    )
                })
                .map_err(|_| Stop::Wait)?;
                continue;
            }
            let to = now_coverage.covered.clone();
            let expected = Expected {
                repo_id: repo.repo_id,
                org_id: provider.config().org_id,
                merge_app_id: provider.config().merge_app_id,
                public: repo.public,
                upstream: false,
                release_branch: to.as_deref(),
                release_branch_before: now_coverage.before(),
                backfill: super::branch_rules::backfill_due(&sql, repo.repo_id)
                    .map_err(|_| Stop::Wait)?,
            };
            let (observed, _) = provider
                .read_back(repo.repo_id)
                .await
                .map_err(|_| Stop::Wait)?;
            let edits = cover_edits(&expected, &observed)
                .map_err(|not_ready| Stop::Fail(not_ready.code()))?;
            for edit in edits {
                provider
                    .cover_release_branch(repo.repo_id, edit.ruleset_id, edit.review, to.as_deref())
                    .await
                    .map_err(|_| Stop::Wait)?;
            }
            self.read_coverage(provider, repo, to.as_deref()).await?;
            self.in_transaction(|sql| {
                exec(
                    sql,
                    "UPDATE release_branch_setup SET moving = 0, covered_before = NULL",
                    vec![],
                )
            })
            .map_err(|_| Stop::Wait)?;
        }
        Err(Stop::Wait)
    }
}
