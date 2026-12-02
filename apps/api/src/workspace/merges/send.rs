//! "Send to GitHub": `merge_task`'s job in a room whose link is a working copy of the person's own repository (issue 741,
//! EXISTING-REPO.md section 5, which is proposed; slice E7).
//!
//! The request is `merge_task`'s, unchanged: the same grant, decision 195's independent review and decision 186's
//! self-reviewed cases, decided by the same code. The job's pass begins as a merge's does, counted, with authority decided
//! again, and the copy's protections read back with its third ruleset. Then, in place of the mark and the merge:
//!
//! 1. authority is decided again and the intent recorded, in one transaction; then the merge App, with a token narrowed to
//!    the copy and to Contents write, makes `podster/pr/<task_id>` at the reviewed commit, and only that commit. A branch
//!    already there at another commit ends the send `commit_changed`, and moves nothing;
//! 2. authority is decided again and the intent recorded; then the upstream App, with a token from the person's
//!    installation narrowed to their repository and to Pull requests write, opens a pull request from that branch into the
//!    upstream's default branch, with a title and body Podster fixes and `maintainer_can_modify: false`;
//! 3. the pull request is recorded in `upstream_pr`, the merge is `sent`, and `upstream_pr.opened` follows
//!    `merge.requested`, in one transaction. Or it ends `merge.failed` with a reason.
//!
//! Every pass starts from what the room holds and what GitHub shows: a pass that dies after the branch finds it at the
//! reviewed commit, and one that dies after the pull request opened finds it by its head. Nothing is ever merged into the
//! copy or pushed to the person's repository. Logs carry IDs, a pull request's number and fixed words.
use super::*;
use crate::github::upstream::{send_pull, SendAnswer, SendRequest, UpstreamConfig};
use podster_core::upstream_send::{
    pr_branch, pull_body, pull_title, FoundPull, RefStep, UpstreamPrState, UPSTREAM_ACCESS_LOST,
    UPSTREAM_ARCHIVED, UPSTREAM_GONE, UPSTREAM_PR_CONFLICT,
};

/// The room's link when it is a working copy: the copy, the person's repository, the installation that reaches it, and
/// its default branch as the link recorded it. Whatever the link's status: the pass's own decision refuses one that
/// isn't ready.
#[derive(Clone)]
pub(super) struct SendLink {
    copy_id: i64,
    upstream_id: i64,
    installation_id: i64,
    base: String,
}

/// The room's link of `upstream` source, if it has one.
pub(super) fn send_link(sql: &SqlStorage) -> R<Option<SendLink>> {
    Ok(rows(
        sql,
        "SELECT l.provider_repo_id, s.upstream_repo_id, s.upstream_installation_id, s.upstream_default_branch
         FROM repo_link l JOIN repo_link_source s ON s.link_id = l.id WHERE l.provider = 'github' AND s.source = 'upstream'",
        vec![],
    )?
    .first()
    .and_then(|row| {
        Some(SendLink {
            copy_id: row["provider_repo_id"].as_i64()?,
            upstream_id: row["upstream_repo_id"].as_i64()?,
            installation_id: row["upstream_installation_id"].as_i64()?,
            base: text(&row["upstream_default_branch"])?,
        })
    }))
}

/// The application's address, from the Worker's own `APP_URL`, for the pull request's links. `None` without one.
fn app_url(env: &Env) -> Option<String> {
    let base = env.var("APP_URL").ok()?.to_string();
    let base = base.trim_end_matches('/').to_string();
    (base.starts_with("https://") || base.starts_with("http://")).then_some(base)
}

/// Records the pull request a send opened or found, ends the merge `sent`, and says so: `upstream_pr.opened` after
/// `merge.requested`, and, for one an earlier pass opened that a read now shows merged or closed, that too. Only from
/// `requested`: a merge that ended meanwhile is left as it is.
fn record_sent(sql: &SqlStorage, room: &str, task_id: &str, pull: &FoundPull, now: i64) -> R<()> {
    let from = merge_state_of(sql, task_id)?;
    let Some(MergeState::Sent) =
        from.and_then(|from| merge_transition(task_id, from, &MergeEvent::Sent))
    else {
        return Ok(());
    };
    exec(
        sql,
        "INSERT INTO upstream_pr (task_id, submission_no, pr_number, commit_sha, state, opened_at, observed_at)
         SELECT task_id, submission_no, ?2, ?3, ?4, ?5, ?5 FROM task_change WHERE task_id = ?1
         ON CONFLICT (task_id) DO NOTHING",
        vec![
            task_id.into(),
            pull.number.into(),
            pull.head_sha.as_str().into(),
            pull.state.name().into(),
            now.into(),
        ],
    )?;
    exec(
        sql,
        "UPDATE task_change SET merge_state = 'sent', merge_reason = NULL, merge_finished_at = ?1, merge_next_at = NULL,
           merge_step = 'sent', updated_at = ?1 WHERE task_id = ?2",
        vec![now.into(), task_id.into()],
    )?;
    let requester = requester_of(sql, task_id)?;
    let self_reviewed = rows(
        sql,
        "SELECT * FROM task_change WHERE task_id = ?",
        vec![task_id.into()],
    )?
    .first()
    .is_some_and(self_reviewed_request);
    let told = told_of_outcome(sql, &requester)?;
    store::record_event_about(
        sql,
        MergeEvent::Sent.name(),
        SYSTEM,
        Some(&requester),
        Some(task_id),
        &Transition {
            reason: self_reviewed.then_some(SELF_REVIEWED),
            ..Transition::NONE
        },
        told.clone(),
        now,
    )?;
    if pull.state != UpstreamPrState::Open {
        store::record_event_about(
            sql,
            pull.state.event(),
            SYSTEM,
            Some(&requester),
            Some(task_id),
            &Transition::NONE,
            told,
            now,
        )?;
    }
    console_log!(
        "{}",
        json!({ "event": MergeEvent::Sent.name(), "ws": room, "task": task_id, "pr": pull.number })
    );
    Ok(())
}

impl Workspace {
    /// Ends a send when existing repositories were switched off after it was asked for: nothing is ever merged into a
    /// working copy, so nothing is done at all. Answers whether it ended.
    pub(super) async fn send_switched_off(&self, room: &str, task_id: &str) -> R<bool> {
        let sql = self.state.storage().sql();
        if super::super::upstream_link::enabled(&self.env, &sql)? {
            return Ok(false);
        }
        let (room, task) = (room.to_string(), task_id.to_string());
        self.in_transaction(move |sql| {
            finish_failed(sql, &room, &task, MergeFailure::ExistingOff, now_ms())
        })?;
        Ok(true)
    }

    /// The send, once the pass has begun, authority held and the copy read back ready. See the module's description.
    pub(super) async fn send_pass(
        &self,
        room: &str,
        task_id: &str,
        pass: &Pass,
        merge_config: MergeConfig,
        link: SendLink,
    ) -> R<()> {
        let sql = self.state.storage().sql();
        let target = &pass.target;
        let commit = pass.authorized.commit_sha().to_string();
        // The upstream App and the organization the copy is in are the Worker's configuration. Without them the pass waits,
        // counted, as one without the merge App does.
        let Some(upstream) = UpstreamConfig::from_env(&self.env) else {
            self.log_waiting(room, task_id, "upstream_configuration", 0);
            return Ok(());
        };
        let Some(org) = Config::from_env(&self.env).map(|config| config.org_login().to_string())
        else {
            self.log_waiting(room, task_id, "configuration", 0);
            return Ok(());
        };
        let Some(branch) = pr_branch(task_id) else {
            self.log_waiting(room, task_id, "branch", 0);
            return Ok(());
        };
        // The branch: authority again and the intent, in one transaction; then the merge App, on the copy alone.
        if !self.send_intent(room, task_id, pass, "send_branch").await? {
            return Ok(());
        }
        if dies(&sql, "before_send_branch") {
            return Ok(());
        }
        let made = MergeApp::new(merge_config)
            .send_branch(target.repo_id, task_id, &commit)
            .await;
        self.log_unrevoked(&made, room, task_id);
        match made.answer {
            Ok(RefStep::Holds) => {}
            Ok(RefStep::CommitChanged) => {
                return self
                    .end(room, task_id, target, false, MergeFailure::CommitChanged)
                    .await
            }
            Ok(RefStep::Create) => {
                self.log_waiting(room, task_id, "send_branch", 0);
                return Ok(());
            }
            Err(failure) => {
                self.log_waiting(room, task_id, "send_branch", failure.status());
                return Ok(());
            }
        }
        if dies(&sql, "after_send_branch") {
            return Ok(());
        }
        // The pull request: authority again and the intent; then the upstream App, on the person's repository alone.
        if !self.send_intent(room, task_id, pass, "send_open").await? {
            return Ok(());
        }
        let title = load_task(&sql, task_id)?
            .map(|task| pull_title(&task.title))
            .unwrap_or_else(|| pull_title(""));
        let base_url = app_url(&self.env);
        let body = pull_body(
            base_url
                .as_deref()
                .map(|base| format!("{base}/w/{room}"))
                .as_deref(),
            base_url
                .as_deref()
                .map(|base| format!("{base}/w/{room}/tasks/{task_id}"))
                .as_deref(),
        );
        let head = format!("{org}:{branch}");
        let (answer, revoked) = send_pull(
            &upstream,
            &SendRequest {
                installation_id: link.installation_id,
                upstream_id: link.upstream_id,
                copy_id: link.copy_id,
                head: &head,
                branch: &branch,
                base: &link.base,
                commit: &commit,
                title: &title,
                body: &body,
            },
        )
        .await;
        if !revoked {
            console_error!(
                "{}",
                json!({ "event": "merge.token_unrevoked", "ws": room, "task": task_id })
            );
        }
        let failure = match answer {
            SendAnswer::Opened(pull) => {
                let (room, task) = (room.to_string(), task_id.to_string());
                return self
                    .in_transaction(move |sql| record_sent(sql, &room, &task, &pull, now_ms()));
            }
            SendAnswer::AccessLost(status) => {
                console_log!(
                    "{}",
                    json!({ "event": "merge.upstream_access_lost", "ws": room, "task": task_id, "status": status })
                );
                MergeFailure::Upstream(UPSTREAM_ACCESS_LOST)
            }
            SendAnswer::Gone => MergeFailure::Upstream(UPSTREAM_GONE),
            SendAnswer::Archived => MergeFailure::Upstream(UPSTREAM_ARCHIVED),
            // Someone else's pull request from the send's head: never adopted, and no second one beside it.
            SendAnswer::Conflict => MergeFailure::Upstream(UPSTREAM_PR_CONFLICT),
            SendAnswer::Failed(failure) => {
                self.log_waiting(room, task_id, "send_open", failure.status());
                return Ok(());
            }
        };
        // What the send ran into moves the link too (slice E8, EXISTING-REPO.md section 7): access lost suspends it and
        // has the copy archived; archived degrades it; gone is a first sighting, which the daily read looks at again a
        // minute on, since gone takes two looks.
        if let MergeFailure::Upstream(code) = failure {
            let copy = link.copy_id;
            self.in_transaction(move |sql| {
                let now = now_ms();
                match code {
                    UPSTREAM_ACCESS_LOST => {
                        upstream_lifecycle::suspend(sql, UPSTREAM_ACCESS_LOST, now)?;
                    }
                    UPSTREAM_ARCHIVED => degrade(sql, copy, UPSTREAM_ARCHIVED, now)?,
                    UPSTREAM_GONE => upstream_lifecycle::gone_sighted(sql, now)?,
                    _ => {}
                }
                Ok(())
            })?;
        }
        self.end(room, task_id, target, false, failure).await
    }

    /// Decides authority again from the rows as they are now and records the step about to be taken, in one transaction,
    /// as the merge's intents do. Answers whether the pass goes on: a merge no longer asked for, a standing that can't
    /// be read, or authority lost (which ends the merge here) all stop it.
    async fn send_intent(
        &self,
        room: &str,
        task_id: &str,
        pass: &Pass,
        step: &'static str,
    ) -> R<bool> {
        let Some(reads) = self.requester_reads(task_id).await else {
            self.log_waiting(room, task_id, "standing", 0);
            return Ok(false);
        };
        let intent = self.in_transaction({
            let (task, pass) = (task_id.to_string(), pass.clone_for_intent());
            move |sql| {
                intend(
                    sql,
                    &task,
                    &pass,
                    &reads,
                    step,
                    "updated_at = ?2",
                    "",
                    now_ms(),
                )
            }
        })?;
        match intent {
            Intent::Go => Ok(true),
            Intent::Gone => Ok(false),
            Intent::Wait => {
                self.log_waiting(room, task_id, "standing", 0);
                Ok(false)
            }
            Intent::Lost(failure) => {
                self.end(room, task_id, &pass.target, false, failure)
                    .await?;
                Ok(false)
            }
        }
    }
}
