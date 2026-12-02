//! Observing the pull requests a send opened on the person's own repository (issue 741, EXISTING-REPO.md section 5, which
//! is proposed; slice E7).
//!
//! - **Podster's own read is the truth.** GitHub's `pull_request` webhooks would only nudge this; the upstream App's token,
//!   narrowed to the person's repository and to Pull requests read, reads each open pull request once an hour, counted
//!   against the repository's hourly read cap (ADR 0009) as `repo_read` kind `job`, caller `upstream_pr`.
//! - **What's recorded** is `podster_core::upstream_send`'s decision: `merged` or `closed` when a read first finds it so,
//!   with `upstream_pr.merged` or `upstream_pr.closed`, and otherwise only the time of the read. A closed pull request is
//!   final for its task, and so is a merged one: neither is read again. A merge on GitHub reaches the copy with the next sync.
//! - **The room's repository read** lists them, as `upstream_pull_requests`: numbers, commit IDs, states and times only.
//!
//! Behind both switches, managed repositories and `EXISTING_REPOSITORIES`, and never in an archived or deleted room. Logs
//! carry IDs, a pull request's number and a status.
use super::upstream_sync::{count_read, switched_on};
use super::*;
use crate::github::upstream::{read_pull, UpstreamConfig, UpstreamPullRead};
use crate::github::Failure;
use podster_core::upstream_send::{
    observe_due_at, observe_transition, UpstreamPrState, MAX_OBSERVED_PER_ALARM,
    OBSERVE_INTERVAL_MS,
};

/// The caller recorded in `repo_read` for a read of a sent pull request.
const OBSERVE_CALLER: &str = "upstream_pr";
const HOUR_MS: i64 = 60 * 60 * 1000;
const SYSTEM: &str = "system";

/// The person's repository and the installation that reaches it, from the room's link of `upstream` source, unless the
/// link is suspended (slice E8): access lost, the repository gone or the room deleted, when nothing more is read.
fn upstream_of(sql: &SqlStorage) -> R<Option<(i64, i64)>> {
    Ok(rows(
        sql,
        "SELECT s.upstream_repo_id, s.upstream_installation_id FROM repo_link l JOIN repo_link_source s ON s.link_id = l.id
         WHERE l.provider = 'github' AND s.source = 'upstream' AND l.status != 'suspended'",
        vec![],
    )?
    .first()
    .and_then(|row| {
        Some((
            row["upstream_repo_id"].as_i64()?,
            row["upstream_installation_id"].as_i64()?,
        ))
    }))
}

/// The most recent read attempt within the hour.
fn last_attempt(sql: &SqlStorage, now: i64) -> R<Option<i64>> {
    Ok(rows(
        sql,
        "SELECT max(at) AS at FROM repo_read WHERE kind = 'job' AND caller = ? AND at > ?",
        vec![OBSERVE_CALLER.into(), (now - HOUR_MS).into()],
    )?
    .first()
    .and_then(|row| row["at"].as_i64()))
}

/// When the room's oldest open pull request upstream is next due a read, or `None`: none open, a switch off, an archived
/// or deleted room, no link of `upstream` source, or no upstream App.
pub(super) fn next_due(sql: &SqlStorage, env: &Env, now: i64) -> R<Option<i64>> {
    if !switched_on(env, sql)? || room_archived(sql)? || room_delete::is_deleted(sql)? {
        return Ok(None);
    }
    if upstream_of(sql)?.is_none() || UpstreamConfig::from_env(env).is_none() {
        return Ok(None);
    }
    let Some(oldest) = rows(
        sql,
        "SELECT min(observed_at) AS at FROM upstream_pr WHERE state = 'open'",
        vec![],
    )?
    .first()
    .and_then(|row| row["at"].as_i64()) else {
        return Ok(None);
    };
    let due = observe_due_at(oldest, last_attempt(sql, now)?);
    Ok(Some(match changes::read_cap_frees_at(sql, now)? {
        Some(frees) => due.max(frees),
        None => due,
    }))
}

/// Records what a read found, in one transaction: the new state and its event when it moved, and the time of the read
/// either way. Only a row still open is touched.
fn record_observed(
    sql: &SqlStorage,
    room: &str,
    task_id: &str,
    number: i64,
    seen: UpstreamPrState,
    now: i64,
) -> R<()> {
    let Some(from) = rows(
        sql,
        "SELECT state FROM upstream_pr WHERE task_id = ? AND pr_number = ?",
        vec![task_id.into(), number.into()],
    )?
    .first()
    .and_then(|row| row["state"].as_str().and_then(UpstreamPrState::from_name)) else {
        return Ok(());
    };
    if from != UpstreamPrState::Open {
        return Ok(());
    }
    let moved = observe_transition(from, seen);
    exec(
        sql,
        "UPDATE upstream_pr SET state = ?1, observed_at = max(observed_at, ?2) WHERE task_id = ?3 AND pr_number = ?4 AND state = 'open'",
        vec![
            moved.unwrap_or(from).name().into(),
            now.into(),
            task_id.into(),
            number.into(),
        ],
    )?;
    let Some(state) = moved else {
        return Ok(());
    };
    let requester = rows(
        sql,
        "SELECT merge_requested_by FROM task_change WHERE task_id = ?",
        vec![task_id.into()],
    )?
    .first()
    .and_then(|row| text(&row["merge_requested_by"]));
    let mut told = store::room_admins(sql)?;
    if let Some(requester) = requester.as_deref() {
        if participant(sql, requester)?.is_some() {
            told.push(requester.to_string());
        }
    }
    told.sort();
    told.dedup();
    store::record_event_about(
        sql,
        state.event(),
        SYSTEM,
        requester.as_deref(),
        Some(task_id),
        &Transition::NONE,
        told,
        now,
    )?;
    console_log!(
        "{}",
        json!({ "event": state.event(), "ws": room, "task": task_id, "pr": number })
    );
    Ok(())
}

/// `RoomRepository.upstream_pull_requests`: each task's pull request upstream, as last read. Empty for a managed link.
pub(super) fn listed(sql: &SqlStorage) -> R<Value> {
    let upstream = !rows(
        sql,
        "SELECT 1 AS up FROM repo_link_source WHERE source = 'upstream'",
        vec![],
    )?
    .is_empty();
    if !upstream {
        return Ok(json!([]));
    }
    Ok(Value::Array(
        rows(
            sql,
            "SELECT task_id, submission_no, pr_number, commit_sha, state, opened_at, observed_at FROM upstream_pr ORDER BY opened_at, task_id",
            vec![],
        )?
        .into_iter()
        .map(|row| {
            json!({
                "task_id": row["task_id"], "submission_no": row["submission_no"], "pr_number": row["pr_number"],
                "commit_sha": row["commit_sha"], "state": row["state"], "opened_at": row["opened_at"],
                "observed_at": row["observed_at"],
            })
        })
        .collect(),
    ))
}

impl Workspace {
    /// The alarm's part: a read of each open pull request upstream that's due, a couple an alarm, within the read cap.
    pub(super) async fn upstream_pr_upkeep(&self) -> R<()> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? || store::needs_migration(&sql)? {
            return Ok(());
        }
        let now = now_ms();
        match next_due(&sql, &self.env, now)? {
            Some(due) if due <= now => {}
            _ => return Ok(()),
        }
        let (Some((upstream_id, installation_id)), Some(config)) =
            (upstream_of(&sql)?, UpstreamConfig::from_env(&self.env))
        else {
            return Ok(());
        };
        let room = objects::room_id(&sql).unwrap_or_default();
        let due: Vec<(String, i64)> = rows(
            &sql,
            "SELECT task_id, pr_number FROM upstream_pr WHERE state = 'open' AND observed_at <= ? ORDER BY observed_at, task_id LIMIT ?",
            vec![(now - OBSERVE_INTERVAL_MS).into(), (MAX_OBSERVED_PER_ALARM as i64).into()],
        )?
        .iter()
        .filter_map(|row| Some((text(&row["task_id"])?, row["pr_number"].as_i64()?)))
        .collect();
        for (task_id, number) in due {
            // Counted first, in its own transaction, so the hourly cap holds whatever the read comes to.
            if !self.in_transaction(move |sql| count_read(sql, OBSERVE_CALLER, now_ms()))? {
                break;
            }
            let (read, revoked) = read_pull(&config, installation_id, upstream_id, number).await;
            if !revoked {
                console_error!(
                    "{}",
                    json!({ "event": "upstream_pr.token_unrevoked", "ws": room, "task": task_id })
                );
            }
            match read {
                UpstreamPullRead::Read(pull) => {
                    let (room, task) = (room.clone(), task_id.clone());
                    self.in_transaction(move |sql| {
                        record_observed(sql, &room, &task, number, pull.state, now_ms())
                    })?;
                }
                UpstreamPullRead::AccessLost(status) => {
                    // The installation no longer reaches the person's repository: the link is suspended and the copy
                    // archived, as the daily read would (slice E8). Nothing about the pull request is concluded.
                    console_error!(
                        "{}",
                        json!({ "event": "upstream_pr.unread", "ws": room, "task": task_id, "status": status })
                    );
                    self.in_transaction(move |sql| {
                        super::upstream_lifecycle::suspend(
                            sql,
                            podster_core::upstream_send::UPSTREAM_ACCESS_LOST,
                            now_ms(),
                        )
                    })?;
                    break;
                }
                UpstreamPullRead::Failed(Failure::Status(status)) => {
                    console_error!(
                        "{}",
                        json!({ "event": "upstream_pr.unread", "ws": room, "task": task_id, "status": status })
                    );
                }
                UpstreamPullRead::Failed(failure) => {
                    console_error!(
                        "{}",
                        json!({ "event": "upstream_pr.unread", "ws": room, "task": task_id, "status": failure.status() })
                    );
                }
            }
        }
        Ok(())
    }
}
