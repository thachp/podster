//! Linking the room to a working copy of a person's own GitHub repository (issue 741, EXISTING-REPO.md sections 3, 4 and
//! 9, which are proposed; slice E5).
//!
//! - **One person command**, `link_existing_repository(upstream_repo_id, installation_id)`, with an idempotency key. It is
//!   `requestRepository` with a source: the same people (decision 194), the same `REPOSITORY_REQUESTERS`, the same
//!   delegation, the same one request a room and the same five-in-24-hours counters, recorded the same way. Right after who
//!   is asking, it refuses `upstream_link_unverified` unless the gateway's signed assertion states both IDs from its own
//!   read with the person's token (`podster_policy::repositories::authorize_link_existing`). It records the request and
//!   the two IDs (room step 73) in one transaction with its audit entry, event and stored answer, and calls nothing.
//! - **The job** is the provisioning job's, for a request with a source row (`provisioning::run_provisioning`). Each run
//!   rechecks authority; reads the upstream again by its ID with the upstream App's own token and judges it
//!   (`podster_core::upstream_link::judge_upstream`: public first, the room's visibility, archived, a fork, size, empty);
//!   then follows `next_upstream_step`: `ForkUpstream` with the fork App's token, `AwaitFork` until the copy shows with a
//!   commit, `VerifyParent`; then sets the copy up as a managed repository, with a copy's rulesets (`podster-update` and
//!   `podster-pr`, and no review ruleset), reads it all back and links it `ready` with its source row, in one transaction. A request that ends `failed` holding a copy has it
//!   deleted at once (question 6), by [`Workspace::discard_failed_copy`].
//!
//! Existing repositories have a switch of their own, `EXISTING_REPOSITORIES`, off unless exactly `true`, that counts only
//! while managed repositories are on. Off, the command answers as a route that doesn't exist, and a request recorded
//! before ends `existing_repositories_off`. The fork App is the Worker's `FORK_APP`; unset, a request ends
//! `fork_app_not_configured` and nothing is read or forked. Logs and events carry IDs, reason codes and statuses only.
use super::provisioning::{failed, failed_call, gone_at_setup, Counted, Deployment, Ended};
use super::*;
use crate::github::upstream::{read_upstream, ForkAnswer, UpstreamAnswer, UpstreamConfig};
use crate::github::{Config, GitHubApp, Provider};
use podster_core::provisioning::{missing_steps, verify_ready, Expected};
use podster_core::repositories::{RepoVisibility, RequestState};
use podster_core::upstream_lifecycle::delete_gives_up;
use podster_core::upstream_link::{
    attempt_name, classify_fork, copy_name, delete_retry_at, discard_fork, fallback_name,
    fork_deleted, fork_is_ours, forks_listed, judge_upstream, next_upstream_step, verify_fork,
    Fork, ForkApp, ForkExpected, UpstreamRefusal, UpstreamStep, EXISTING_REPOSITORIES_OFF,
    FORK_APP_NOT_CONFIGURED, PRIVATE_UPSTREAMS,
};
use podster_policy::repositories::{authorize_repository_admin, UpstreamPick};

/// Erased with a deleted room's content (`room_delete::erase_if_due`), in this order, before the core tables. A room with an existing repository (EXISTING-REPO.md, section 9): a task's upstream pull request and base, each naming
/// the task, so they go before it. The room's repository (slice E8): a link request's upstream, which names a person's own
/// repository by `owner/name`, and the request; the link's source, its daily read's record, and the link. Each source row
/// names its request or link, so it goes first. A working copy's `copy_retirement` is kept: it's deleted after this, and
/// that row is the record.
pub(super) const ERASED: &[&str] = &[
    "upstream_pr",
    "task_base",
    "repo_request_source",
    "repo_request_attempt",
    "repo_request",
    "upstream_check",
    "repo_link_source",
    "repo_link",
];

const EXISTING_VAR: &str = "EXISTING_REPOSITORIES";
const FORK_APP_VAR: &str = "FORK_APP";
const STARTED: &str = "started";
const NOT_SENT: &str = "not_sent";

/// Whether existing repositories are switched on for this deployment: only if the binding is the string `true`, exactly.
/// Test builds can switch them on for one room, by a table only a test can make.
pub(super) fn enabled(env: &Env, sql: &SqlStorage) -> R<bool> {
    #[cfg(feature = "failpoints")]
    if has_table(sql, "test_existing_repositories_on")? {
        return Ok(true);
    }
    #[cfg(not(feature = "failpoints"))]
    let _ = sql;
    Ok(matches!(crate::setting(env, EXISTING_VAR), crate::Setting::Text(value) if value == "true"))
}

/// Which App forks, by the Worker's `FORK_APP` (the owner's open question 2), or `None`. A test build can name one for a
/// room, by a table holding the value.
fn fork_app(env: &Env, sql: &SqlStorage) -> R<Option<ForkApp>> {
    #[cfg(feature = "failpoints")]
    if has_table(sql, "test_fork_app")? {
        let value = rows(sql, "SELECT name FROM test_fork_app", vec![])?
            .first()
            .and_then(|row| text(&row["name"]));
        return Ok(ForkApp::read(value.as_deref()));
    }
    #[cfg(not(feature = "failpoints"))]
    let _ = sql;
    Ok(match crate::setting(env, FORK_APP_VAR) {
        crate::Setting::Text(value) => ForkApp::read(Some(&value)),
        _ => None,
    })
}

#[cfg(feature = "failpoints")]
fn has_table(sql: &SqlStorage, table: &str) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
        vec![table.into()],
    )?
    .is_empty())
}

/// The link's body: exactly `upstream_repo_id` and `installation_id`, each a positive integer. Anything else is
/// `invalid_argument`.
fn pick(body: &Value) -> R<UpstreamPick> {
    let fields = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    if fields.len() != 2 {
        return Err(ApiError::invalid_argument());
    }
    let id = |name: &str| {
        fields
            .get(name)
            .and_then(Value::as_u64)
            .filter(|n| *n >= 1 && i64::try_from(*n).is_ok())
            .ok_or_else(ApiError::invalid_argument)
    };
    Ok(UpstreamPick {
        installation_id: id("installation_id")?,
        upstream_repo_id: id("upstream_repo_id")?,
    })
}

/// What the gateway's assertion states, if anything.
pub(super) fn claim(identity: &Identity) -> Option<UpstreamPick> {
    identity.upstream_link.map(|link| UpstreamPick {
        installation_id: link.installation_id,
        upstream_repo_id: link.upstream_repo_id,
    })
}

/// For the count before the command's transaction: whether the room would record this link, as far as it alone can tell.
pub(super) fn worth_counting(
    sql: &SqlStorage,
    who: &Participant,
    body: &Value,
    claim: Option<UpstreamPick>,
    deployment: &Deployment,
) -> R<Option<provisioning::Opening>> {
    let pick = pick(body)?;
    deployment
        .requesters
        .authorize_link(&who.caller, claim, pick)?;
    Ok(provisioning::opening(sql)?.ok())
}

/// Whether a stored answer may be replayed to this caller: someone who may still link, with the same claim.
pub(super) fn may_replay(
    who: &Participant,
    body: &Value,
    claim: Option<UpstreamPick>,
    deployment: &Deployment,
) -> R<()> {
    deployment.may_ask(&who.caller)?;
    if deployment.switched_on {
        deployment
            .requesters
            .authorize_link(&who.caller, claim, pick(body)?)?;
    }
    Ok(())
}

/// `POST repository/link { upstream_repo_id, installation_id }`: records the room's one request, for a working copy of
/// the person's own repository. In `requestRepository`'s order, with the claim right after who is asking.
#[allow(clippy::too_many_arguments)]
pub(super) fn link(
    sql: &SqlStorage,
    who: &Participant,
    body: &Value,
    claim: Option<UpstreamPick>,
    deployment: &Deployment,
    existing_on: bool,
    delegated: bool,
    counted: Option<&Counted>,
    now: i64,
) -> R<Value> {
    authorize_repository_admin(&who.caller).map_err(repositories::denied)?;
    if !deployment.switched_on || !existing_on {
        return Err(ApiError::not_found());
    }
    let pick = pick(body)?;
    deployment
        .requesters
        .authorize_link(&who.caller, claim, pick)?;
    if !delegated {
        return Err(ApiError::api(403, "not_delegated"));
    }
    // One request a room, whichever its source, unless it ended `failed` holding nothing live, which this one replaces.
    let opening = provisioning::open_for_request(sql)?;
    if !provisioning::counted_for(sql, who, &opening, counted)? {
        return Err(ApiError::api(503, "delegation_unavailable"));
    }
    let upstream_id =
        i64::try_from(pick.upstream_repo_id).map_err(|_| ApiError::invalid_argument())?;
    let installation_id =
        i64::try_from(pick.installation_id).map_err(|_| ApiError::invalid_argument())?;
    // The name until the job reads the upstream's own: public, since only a public upstream can be linked for now.
    let name = fallback_name(upstream_id);
    let id = format!("rr_{}", uuid::Uuid::new_v4().simple());
    if let Some(replaced) = &opening.replaces {
        provisioning::replace_failed(sql, who, replaced, &id, now)?;
    }
    exec(
        sql,
        "INSERT INTO repo_request (id, state, name, visibility, attempt, provider_name, requested_by, requested_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)",
        vec![
            id.as_str().into(),
            RequestState::Pending.name().into(),
            name.as_str().into(),
            RepoVisibility::Public.name().into(),
            name.as_str().into(),
            who.caller.id.as_str().into(),
            now.into(),
            now.into(),
        ],
    )?;
    exec(
        sql,
        "INSERT INTO repo_request_source (request_id, upstream_repo_id, upstream_installation_id) VALUES (?, ?, ?)",
        vec![id.as_str().into(), upstream_id.into(), installation_id.into()],
    )?;
    audit(
        sql,
        &who.caller,
        "repository.requested",
        &id,
        None,
        Some(json!({ "source": "upstream", "upstream_repo_id": upstream_id }).to_string()),
        now,
    )?;
    record_event(
        sql,
        "repository.requested",
        &who.caller.id,
        None,
        &Transition::NONE,
        roles::room_managers(sql, &who.caller.id)?,
        now,
    )?;
    repositories::read(sql, who, &deployment.requesters)
}

/// A request's upstream, if it is one: the IDs the command recorded.
#[derive(Clone, Copy, Debug)]
pub(super) struct Source {
    upstream_id: i64,
    installation_id: i64,
}

pub(super) fn source(sql: &SqlStorage, request_id: &str) -> R<Option<Source>> {
    Ok(rows(
        sql,
        "SELECT upstream_repo_id, upstream_installation_id FROM repo_request_source WHERE request_id = ?",
        vec![request_id.into()],
    )?
    .first()
    .map(|row| Source {
        upstream_id: int(&row["upstream_repo_id"]),
        installation_id: int(&row["upstream_installation_id"]),
    }))
}

/// What the job learned of the upstream on this run, kept for the link.
struct Upstream {
    owner_id: i64,
    default_branch: String,
    private: bool,
}

impl Workspace {
    /// One run of the job for an upstream request, after the provisioning job's own checks: the switch, the requester
    /// list and the provisioning App. `Ok(None)` means the copy is linked and ready.
    pub(super) async fn link_upstream(
        &self,
        provider: &GitHubApp,
        source: Source,
        request: &Value,
        request_id: &str,
    ) -> R<Option<Ended>> {
        let sql = self.state.storage().sql();
        if !enabled(&self.env, &sql)? {
            return Ok(Some(failed(EXISTING_REPOSITORIES_OFF, 0)));
        }
        let Some(app) = fork_app(&self.env, &sql)? else {
            return Ok(Some(failed(FORK_APP_NOT_CONFIGURED, 0)));
        };
        let Some(upstream_app) = UpstreamConfig::from_env(&self.env) else {
            return Ok(Some(failed("provisioning_not_configured", 0)));
        };
        match self.org_delegated().await {
            Some(true) => {}
            Some(false) => return Ok(Some(failed("not_delegated", 0))),
            None => return Ok(Some(failed("delegation_unavailable", 0))),
        }
        let held = request["provider_repo_id"].as_i64();
        let requester = text(&request["requested_by"]).unwrap_or_default();
        let (id, asker) = (request_id.to_string(), requester.clone());
        // Authority from current state, and this run counted, before anything goes to GitHub.
        let begun: Option<&'static str> = self.in_transaction(move |sql| {
            let runs = rows(
                sql,
                "SELECT runs FROM repo_request WHERE id = ?",
                vec![id.as_str().into()],
            )?
            .first()
            .map_or(0, |r| int(&r["runs"]));
            if runs >= podster_core::provisioning::MAX_SETUP_RUNS {
                return Ok(Some("retry_limit_reached"));
            }
            exec(
                sql,
                "UPDATE repo_request SET runs = runs + 1 WHERE id = ?",
                vec![id.as_str().into()],
            )?;
            if room_archived(sql)? {
                return Ok(Some("room_archived"));
            }
            if !repositories::still_runs_repository(sql, &asker)? {
                return Ok(Some("requester_lost_authority"));
            }
            Ok(None)
        })?;
        if let Some(reason) = begun {
            return Ok(Some(failed(reason, 0)));
        }

        // The upstream, read again by its ID with the upstream App's own token, every run: before the fork, and while the
        // copy is awaited, so a change in between is seen.
        let (answer, revoked) = read_upstream(
            &upstream_app,
            source.installation_id,
            source.upstream_id,
            held.is_none(),
        )
        .await;
        if !revoked {
            console_error!(
                "{}",
                json!({ "at": "link.upstream_token_not_revoked", "request": request_id })
            );
        }
        let read = match answer {
            UpstreamAnswer::Read(read) => read,
            UpstreamAnswer::AccessLost(status) => {
                return Ok(Some(failed(UpstreamRefusal::AccessLost.code(), status)))
            }
            UpstreamAnswer::Failed(failure) => {
                return Ok(Some(failed_call("read_back_failed", failure)))
            }
        };
        let room_public = rows(&sql, "SELECT visibility FROM workspace", vec![])?
            .first()
            .is_some_and(|room| room["visibility"].as_str() == Some("public"));
        if let Err(refusal) = judge_upstream(
            source.upstream_id,
            &read.seen,
            room_public,
            PRIVATE_UPSTREAMS,
        ) {
            // A copy made while the upstream was public, whose upstream isn't now, is the network changing under it.
            let refusal = match refusal {
                UpstreamRefusal::PrivateNotSupported if held.is_some() => {
                    UpstreamRefusal::NetworkChanged
                }
                other => other,
            };
            return Ok(Some(failed(refusal.code(), 0)));
        }
        // `ForkUpstream`'s first check: a fork of this network already in Podster's organization is never adopted, so
        // the fork call isn't made (the architect's ruling of 2026-12-01 on PR 809).
        if held.is_none() {
            let (owners, complete) = read.forks.clone().unwrap_or_default();
            if let Err(refusal) = forks_listed(&owners, complete, provider.config().org_id) {
                return Ok(Some(failed(refusal.code(), 0)));
            }
        }
        let upstream = Upstream {
            owner_id: read.owner_id,
            default_branch: read.default_branch.clone(),
            private: read.seen.private,
        };

        let fork_id = match held {
            Some(fork_id) => fork_id,
            None => match self
                .fork(
                    provider,
                    app,
                    source,
                    request,
                    request_id,
                    &read.name,
                    &read.full_name,
                )
                .await?
            {
                Ok(fork_id) => fork_id,
                Err(ended) => return Ok(Some(ended)),
            },
        };

        // `AwaitFork`: forking is asynchronous, so the copy may not show by its ID, or have its commit, yet.
        let config = provider.config();
        let expected = Expected {
            repo_id: fork_id,
            org_id: config.org_id,
            merge_app_id: config.merge_app_id,
            public: !upstream.private,
            upstream: true,
            // A working copy never covers a separate Release branch (issue 835): release is off in its room.
            release_branch: None,
            release_branch_before: None,
            // Setup makes F-6's three with the rest, and the link is ready only once they read back exactly.
            backfill: false,
        };
        let (observed, _) = match provider.read_back(fork_id).await {
            Ok(read) => read,
            Err(failure) => return Ok(Some(failed_call("read_back_failed", failure))),
        };
        let ready = observed.present && observed.default_branch_has_commit;
        if next_upstream_step(true, ready) == UpstreamStep::AwaitFork {
            return Ok(Some(gone_at_setup()));
        }
        // `VerifyParent`: the copy is the upstream's, in Podster's organization, as visible.
        let fork = match provider.read_fork(fork_id).await {
            Ok(fork) => fork,
            Err(failure) => return Ok(Some(failed_call("read_back_failed", failure))),
        };
        let wanted = ForkExpected {
            fork_id,
            org_id: config.org_id,
            upstream_id: source.upstream_id,
            upstream_private: upstream.private,
        };
        if let Err(refusal) = verify_fork(&wanted, &fork) {
            return Ok(Some(failed(refusal.code(), 0)));
        }
        // Then a managed repository's setup with a copy's rulesets: the update ruleset and the `podster/pr/*` one, and no
        // review ruleset, since the copy's default branch only mirrors the upstream's. Only what's missing is added.
        let steps = match missing_steps(&expected, &observed) {
            Ok(steps) => steps,
            Err(not_ready) => return Ok(Some(failed(not_ready.code(), 0))),
        };
        for step in steps {
            if let Err(failure) = provider.apply(fork_id, step).await {
                return Ok(Some(failed_call("setup_call_failed", failure)));
            }
        }
        let (observed, described) = match provider.read_back(fork_id).await {
            Ok(read) => read,
            Err(failure) => return Ok(Some(failed_call("read_back_failed", failure))),
        };
        if !observed.present {
            return Ok(Some(gone_at_setup()));
        }
        if let Err(not_ready) = verify_ready(&expected, &observed) {
            return Ok(Some(failed(not_ready.code(), 0)));
        }
        match self.org_delegated().await {
            Some(true) => {}
            Some(false) => return Ok(Some(failed("not_delegated", 0))),
            None => return Ok(Some(failed("delegation_unavailable", 0))),
        }

        let id = request_id.to_string();
        let org_id = config.org_id;
        let linked: bool = self.in_transaction(move |sql| {
            let now = now_ms();
            let still = rows(
                sql,
                "SELECT 1 AS ok FROM repo_request WHERE id = ? AND state = ? AND provider_repo_id = ?",
                vec![id.as_str().into(), RequestState::Pending.name().into(), fork_id.into()],
            )?;
            if still.is_empty()
                || !rows(sql, "SELECT id FROM repo_link", vec![])?.is_empty()
                || room_archived(sql)?
                || !repositories::still_runs_repository(sql, &requester)?
            {
                return Ok(false);
            }
            let visibility = if upstream.private {
                RepoVisibility::Private
            } else {
                RepoVisibility::Public
            };
            let link = format!("rl_{}", uuid::Uuid::new_v4().simple());
            exec(
                sql,
                "INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at)
                 VALUES (?, ?, 'github', ?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?)",
                vec![
                    link.as_str().into(), id.as_str().into(), fork_id.into(), org_id.into(),
                    described.full_name.as_str().into(), visibility.name().into(), described.default_branch.as_str().into(),
                    requester.as_str().into(), now.into(), now.into(), now.into(),
                ],
            )?;
            // Its F-6 rulesets read back exactly just now (`verify_ready` above): nothing to backfill.
            super::branch_rules::mark_set(sql, &link, now)?;
            // The fork counts as the first sync (slice E6): its head, as the read-back just found it, is what an accepted
            // task starts from until a sync records another.
            let head = podster_core::upstream_sync::synced_head(
                podster_core::upstream_sync::SyncAnswer::Current,
                described.head.as_deref(),
            );
            exec(
                sql,
                "INSERT INTO repo_link_source (link_id, source, upstream_repo_id, upstream_owner_id, upstream_installation_id, upstream_default_branch, upstream_visibility, last_synced_sha, synced_at)
                 VALUES (?, 'upstream', ?, ?, ?, ?, ?, ?, ?)",
                vec![
                    link.as_str().into(), source.upstream_id.into(), upstream.owner_id.into(), source.installation_id.into(),
                    upstream.default_branch.as_str().into(), visibility.name().into(),
                    head.into(), head.map(|_| now).into(),
                ],
            )?;
            exec(
                sql,
                "UPDATE repo_request SET state = ?, reason = NULL, job_failures = 0, job_not_before = NULL, limited_since = NULL, limited_call = NULL, updated_at = ? WHERE id = ?",
                vec![RequestState::Ready.name().into(), now.into(), id.as_str().into()],
            )?;
            audit_as(
                sql,
                &requester,
                "person",
                "repository.linked",
                &link,
                None,
                Some(json!({ "provider_repo_id": fork_id, "source": "upstream", "upstream_repo_id": source.upstream_id }).to_string()),
                now,
            )?;
            record_event(
                sql,
                "repository.ready",
                &requester,
                None,
                &Transition::NONE,
                roles::room_managers(sql, "")?,
                now,
            )?;
            changes::link_open_tasks(sql, true, now)?;
            Ok(true)
        })?;
        Ok((!linked).then(|| failed("authority_lost", 0)))
    }

    /// `ForkUpstream`: on the request's first run names the copy after the upstream; for every attempt asks for that name
    /// with a suffix the server generates for this attempt alone; records the attempt and its start before the call goes
    /// out; forks; and records the answer as this request's copy only if [`fork_is_ours`] says this attempt made it. The ID
    /// it records is also kept as the one copy this request may ever delete. `Ok(Ok(id))` is that copy's ID.
    #[allow(clippy::too_many_arguments)]
    async fn fork(
        &self,
        provider: &GitHubApp,
        app: ForkApp,
        source: Source,
        request: &Value,
        request_id: &str,
        upstream_name: &str,
        full_name: &str,
    ) -> R<std::result::Result<i64, Ended>> {
        let attempt = int(&request["attempt"]);
        let suffix: String = uuid::Uuid::new_v4()
            .simple()
            .to_string()
            .chars()
            .take(podster_core::provisioning::RETRY_SUFFIX_DIGITS)
            .collect();
        let (id, derived, shown) = (
            request_id.to_string(),
            copy_name(upstream_name, source.upstream_id),
            full_name.to_string(),
        );
        let begun: std::result::Result<(String, i64), Ended> = self.in_transaction(move |sql| {
            exec(
                sql,
                "UPDATE repo_request_source SET upstream_full_name = ? WHERE request_id = ?",
                vec![shown.as_str().into(), id.as_str().into()],
            )?;
            if !rows(
                sql,
                "SELECT 1 AS open FROM repo_request_attempt WHERE request_id = ? AND attempt = ?",
                vec![id.as_str().into(), attempt.into()],
            )?
            .is_empty()
            {
                // This attempt's call may already have gone out, and nobody recorded how it ended.
                return Ok(Err(Ended {
                    state: RequestState::Uncertain,
                    ..failed("creation_outcome_unknown", 0)
                }));
            }
            // The first run of the request names the copy after the upstream. A retry keeps that name.
            let first = rows(
                sql,
                "SELECT 1 AS any FROM repo_request_attempt WHERE request_id = ?",
                vec![id.as_str().into()],
            )?
            .is_empty();
            if first {
                exec(
                    sql,
                    "UPDATE repo_request SET name = ? WHERE id = ?",
                    vec![derived.as_str().into(), id.as_str().into()],
                )?;
            }
            let base = rows(
                sql,
                "SELECT name FROM repo_request WHERE id = ?",
                vec![id.as_str().into()],
            )?
            .first()
            .and_then(|r| text(&r["name"]))
            .unwrap_or_default();
            let Some(name) = attempt_name(&base, &suffix) else {
                return Ok(Err(failed("internal_error", 0)));
            };
            let started = now_ms();
            exec(
                sql,
                "UPDATE repo_request SET provider_name = ? WHERE id = ?",
                vec![name.as_str().into(), id.as_str().into()],
            )?;
            exec(
                sql,
                "INSERT INTO repo_request_attempt (request_id, attempt, provider_name, outcome, at) VALUES (?, ?, ?, ?, ?)",
                vec![id.as_str().into(), attempt.into(), name.as_str().into(), STARTED.into(), started.into()],
            )?;
            Ok(Ok((name, started)))
        })?;
        let (name, started) = match begun {
            Ok(begun) => begun,
            Err(ended) => return Ok(Err(ended)),
        };
        let answer = provider.fork_upstream(app, source.upstream_id, &name).await;
        let id = request_id.to_string();
        if let ForkAnswer::RateLimited { failure, at_mint } = answer {
            // Refused for the rate alone: nothing was made, so the record that a call may have gone out is taken back.
            self.in_transaction(move |sql| {
                exec(
                    sql,
                    "DELETE FROM repo_request_attempt WHERE request_id = ? AND attempt = ? AND outcome = ?",
                    vec![id.as_str().into(), attempt.into(), STARTED.into()],
                )
            })?;
            let otherwise = if at_mint {
                "token_refused"
            } else {
                "provider_refused"
            };
            return Ok(Err(failed_call(otherwise, failure)));
        }
        let org_id = provider.config().org_id;
        let unknown = || {
            (
                "uncertain",
                Some(Ended {
                    state: RequestState::Uncertain,
                    ..failed("creation_outcome_unknown", 0)
                }),
                None,
            )
        };
        let (outcome, ended, made) = match answer {
            ForkAnswer::Answered {
                fork_id,
                owner_id,
                name: answered,
                created_at_ms,
            } => {
                // Whether another room's link records this repository: the routing lookup. If it can't be read, nobody
                // knows whose the answer is, so the attempt is uncertain and nothing is recorded.
                let elsewhere = match fork_id {
                    Some(fork_id) => self.claimed_elsewhere(fork_id).await,
                    None => Some(false),
                };
                match elsewhere {
                    None => unknown(),
                    Some(elsewhere) => {
                        let ours = fork_id.is_some()
                            && fork_is_ours(
                                &name,
                                answered.as_deref(),
                                created_at_ms,
                                started,
                                elsewhere,
                            );
                        match (
                            classify_fork(Some(202), fork_id.is_some(), ours, false),
                            fork_id,
                        ) {
                            (Fork::Accepted, Some(_)) if owner_id != Some(org_id) => {
                                ("wrong_owner", Some(failed("wrong_owner", 202)), None)
                            }
                            (Fork::Accepted, Some(fork_id)) => ("created", None, Some(fork_id)),
                            _ => (
                                "existing",
                                Some(failed(UpstreamRefusal::ForkExists.code(), 202)),
                                None,
                            ),
                        }
                    }
                }
            }
            ForkAnswer::NotAllowed(status) => (
                "refused",
                Some(failed(UpstreamRefusal::ForkNotAllowed.code(), status)),
                None,
            ),
            ForkAnswer::Refused(status) => {
                ("refused", Some(failed("provider_refused", status)), None)
            }
            ForkAnswer::NotSent(status) => (NOT_SENT, Some(failed("token_refused", status)), None),
            ForkAnswer::Unknown | ForkAnswer::RateLimited { .. } => unknown(),
        };
        self.in_transaction(move |sql| {
            let now = now_ms();
            exec(
                sql,
                "UPDATE repo_request_attempt SET outcome = ?, at = ? WHERE request_id = ? AND attempt = ?",
                vec![outcome.into(), now.into(), id.as_str().into(), attempt.into()],
            )?;
            if let Some(fork_id) = made {
                exec(
                    sql,
                    "UPDATE repo_request SET provider_repo_id = ?, updated_at = ? WHERE id = ? AND state = ?",
                    vec![fork_id.into(), now.into(), id.as_str().into(), RequestState::Pending.name().into()],
                )?;
                // The one copy this request may ever delete.
                exec(
                    sql,
                    "UPDATE repo_request_source SET created_repo_id = ?, delete_attempts = 0, delete_next_at = NULL WHERE request_id = ?",
                    vec![fork_id.into(), id.as_str().into()],
                )?;
            }
            Ok(())
        })?;
        Ok(match (ended, made) {
            (Some(ended), _) => Err(ended),
            (None, Some(fork_id)) => Ok(fork_id),
            (None, None) => Err(failed("internal_error", 0)),
        })
    }

    /// Whether another room's link records this repository in the routing lookup: `None` if that can't be read.
    async fn claimed_elsewhere(&self, repo_id: i64) -> Option<bool> {
        let sql = self.state.storage().sql();
        let room = objects::room_id(&sql).ok()?;
        let db = self.env.d1("DB").ok()?;
        let found = db
            .prepare("SELECT workspace_id FROM repo_room_index WHERE provider = 'github' AND provider_repo_id = ?")
            .bind(&[JsValue::from_f64(repo_id as f64)])
            .ok()?
            .all()
            .await
            .ok()?
            .results::<Value>()
            .ok()?;
        Some(
            found
                .iter()
                .any(|row| row["workspace_id"].as_str() != Some(room.as_str())),
        )
    }

    /// When a failed request's copy is next due a delete that wasn't done, if one is owed.
    pub(super) fn copy_delete_due_at(sql: &SqlStorage) -> R<Option<i64>> {
        Ok(rows(
            sql,
            "SELECT s.delete_next_at AS due FROM repo_request r JOIN repo_request_source s ON s.request_id = r.id
             WHERE r.state = ? AND r.provider_repo_id = s.created_repo_id AND s.delete_next_at IS NOT NULL",
            vec![RequestState::Failed.name().into()],
        )?
        .first()
        .and_then(|row| row["due"].as_i64()))
    }

    /// Deletes the copy a request that ended `failed` holds, only when it is exactly the one this request's own accepted
    /// fork recorded (question 6, decided by the architect on 2026-11-30; provenance by the ruling of 2026-12-01 on PR
    /// 809), with the provisioning App, the one App holding Administration write on Podster's organization. Once GitHub
    /// says it's gone the request holds no copy, so a retry forks again. Otherwise the request keeps the copy's ID, the
    /// delete is tried again later ([`delete_retry_at`]), a retry of setup resumes on it, and the log says so. A request
    /// that is `uncertain`, or answered with a fork that was already there, holds no ID, and nothing is deleted or
    /// adopted. After `MAX_COPY_DELETE_ATTEMPTS` failed tries the delete stops and is left for an operator (slice E8).
    /// Logs carry IDs and a status only.
    pub(super) async fn discard_failed_copy(&self, request_id: &str, room: &str) {
        let sql = self.state.storage().sql();
        let held = rows(
            &sql,
            "SELECT r.state, r.provider_repo_id, s.request_id AS upstream, s.created_repo_id, s.delete_attempts
             FROM repo_request r LEFT JOIN repo_request_source s ON s.request_id = r.id WHERE r.id = ?",
            vec![request_id.into()],
        )
        .ok()
        .and_then(|found| found.into_iter().next());
        let Some(held) = held else {
            return;
        };
        let fork_id = held["provider_repo_id"].as_i64();
        let failed = held["state"].as_str() == Some(RequestState::Failed.name());
        let (true, Some(fork_id)) = (
            discard_fork(
                !held["upstream"].is_null(),
                failed,
                fork_id,
                held["created_repo_id"].as_i64(),
            ),
            fork_id,
        ) else {
            return;
        };
        let status = match Config::from_env(&self.env) {
            Some(config) => {
                let provider = GitHubApp::new(config);
                let deleted = provider.delete_copy(fork_id).await;
                if provider.release().await > 0 {
                    console_error!(
                        "{}",
                        json!({ "at": "link.delete_token_not_revoked", "room": room, "request": request_id })
                    );
                }
                match deleted {
                    Ok(status) => status,
                    Err(failure) => failure.status(),
                }
            }
            None => 0,
        };
        let id = request_id.to_string();
        let done = fork_deleted(status);
        let attempts = int(&held["delete_attempts"]) + 1;
        // A delete that keeps failing, a `403` that never changes above all, stops here and is left for an operator
        // (slice E8): the request keeps the copy's ID and its count, with no next try.
        let gives_up = !done && delete_gives_up(attempts);
        let recorded = self.in_transaction(move |sql| {
            if done {
                exec(
                    sql,
                    "UPDATE repo_request SET provider_repo_id = NULL WHERE id = ? AND state = ? AND provider_repo_id = ?",
                    vec![id.as_str().into(), RequestState::Failed.name().into(), fork_id.into()],
                )?;
                exec(
                    sql,
                    "UPDATE repo_request_source SET delete_attempts = 0, delete_next_at = NULL WHERE request_id = ?",
                    vec![id.as_str().into()],
                )
            } else if gives_up {
                exec(
                    sql,
                    "UPDATE repo_request_source SET delete_attempts = ?, delete_next_at = NULL WHERE request_id = ?",
                    vec![attempts.into(), id.as_str().into()],
                )
            } else {
                exec(
                    sql,
                    "UPDATE repo_request_source SET delete_attempts = ?, delete_next_at = ? WHERE request_id = ?",
                    vec![attempts.into(), delete_retry_at(attempts, now_ms()).into(), id.as_str().into()],
                )
            }
        });
        if done {
            console_log!(
                "{}",
                json!({ "at": "link.copy_deleted", "room": room, "request": request_id, "repository": fork_id, "status": status, "recorded": recorded.is_ok() })
            );
        } else if gives_up {
            console_error!(
                "{}",
                json!({ "at": "link.copy_needs_operator", "room": room, "request": request_id, "repository": fork_id, "status": status, "attempts": attempts })
            );
        } else {
            console_error!(
                "{}",
                json!({ "at": "link.copy_not_deleted", "room": room, "request": request_id, "repository": fork_id, "status": status, "attempts": attempts })
            );
        }
    }
}
