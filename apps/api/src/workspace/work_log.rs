//! A submission's Agent work log (issue 980; AGENT-WORK-LOG.md): attaching an agent's draft and reading a log, with the
//! Recorded-by-Podster part derived at read. Policy first (`podster_policy::work_log`), then core
//! (`podster_core::work_log`), then the write; the body is read only once the caller may attach.
//!
//! An agent attaches its own log through MCP as a **draft**, seen only by it and the person linked on its credential (its
//! controller), who is told by a `work_log_review` notification. The controller edits, shares or omits the draft
//! ([`handle_move`]); a shared log never changes again, and is withdrawn by its controller or removed by the room's owner or
//! a human admin. Omitting, withdrawing and removing erase the text and keep an ID-only row. Anyone reads what policy lets
//! them. The agent's work-log settings, on its own Principal and set by its controller or its organization's admins, let
//! it send prompt excerpts (MCP only, always a draft) and share a log with none at once, without review
//! ([`settings_of`]). Runner's observed part is taken only from an agent whose request proves its Runner pairing (ruling
//! 104), which makes the log's source `runner`.
//!
//! **A log's text is data and goes nowhere but its row and the reads policy allows:** no log line, event, notification
//! or stored replay answer carries it. Every answer of the attach is IDs, a state and a version.
use super::*;
use podster_core::work_log::{
    check_observed, check_with_observed, decide_attach, decide_move, draft_expired, edit_marks,
    excerpts_only_removed, recorded_commit, sweep_due, AttachFacts, EditMarks, LogBody, MoveFacts,
    Observed, ObservedFacts, RefusedCount, Reported, ToolCount, WorkLogError, WorkLogMove,
    WorkLogSource, WorkLogState, DRAFT_TTL_MS,
};
use podster_policy::work_log::{
    may_attach, may_attach_observed, may_remove, may_review, may_withdraw, reads_log, LogFacts,
    WORK_LOG_DRAFTED, WORK_LOG_OMITTED, WORK_LOG_REMOVED, WORK_LOG_SHARED, WORK_LOG_WITHDRAWN,
};
use podster_policy::work_log_settings::{excerpts_on, share_without_review_on};

/// Erased with a deleted room's content (`room_delete::erase_if_due`), in this order, before the core tables. A submission's Agent work log (issue 980, step 109): it names the submission, so it goes before it.
pub(super) const ERASED: &[&str] = &["submission_work_log"];

/// `work_log_not_found`: no log the caller may read. One answer whether there's none or the caller may not see it.
fn not_found() -> ApiError {
    ApiError::api(404, "work_log_not_found")
}

fn refused(error: WorkLogError) -> ApiError {
    match error {
        WorkLogError::InvalidArgument(_) => ApiError::invalid_argument(),
        WorkLogError::Secret => ApiError::api(422, "work_log_secret"),
        WorkLogError::Closed => ApiError::api(409, "work_log_closed"),
        WorkLogError::Exists => ApiError::api(409, "work_log_exists"),
        WorkLogError::ExcerptsOff => ApiError::not_allowed(),
        WorkLogError::VersionConflict => {
            ApiError::from_core(&podster_core::CoreError::VersionConflict)
        }
        WorkLogError::InvalidTransition => {
            ApiError::from_core(&podster_core::CoreError::InvalidTransition)
        }
    }
}

/// A submission number from the path: a whole number from 1.
fn submission_no(raw: &str) -> R<i64> {
    raw.parse::<i64>()
        .ok()
        .filter(|n| *n >= 1)
        .ok_or_else(ApiError::invalid_argument)
}

/// A list of strings: absent or null is empty; present, an array of strings.
fn strings(object: &serde_json::Map<String, Value>, name: &str) -> R<Vec<String>> {
    match object.get(name) {
        None | Some(Value::Null) => Ok(vec![]),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| {
                item.as_str()
                    .map(str::to_string)
                    .ok_or_else(ApiError::invalid_argument)
            })
            .collect(),
        Some(_) => Err(ApiError::invalid_argument()),
    }
}

/// The agent's four lists, `excerpts` and Runner's `observed` part, and nothing else: any other key is refused, so no
/// free field and no Recorded-by-Podster part is ever taken from a client. `observed` is read only once policy found the
/// request proves a Runner pairing ([`handle_attach`]), and a person's edit is refused it. `attachWorkLog`'s list in
/// closed_bodies.rs also names `version`, which only a person's edit takes (and removes before this): an agent's attach is
/// refused it here.
const BODY_KEYS: [&str; 6] = [
    "instructions",
    "choices",
    "checked",
    "unverified",
    "excerpts",
    "observed",
];

/// An object with exactly these keys, all required (the observed part's lists in closed_bodies.rs), or `invalid_argument`.
fn exactly<'a>(value: &'a Value, keys: &[&str]) -> R<&'a serde_json::Map<String, Value>> {
    let object = value.as_object().ok_or_else(ApiError::invalid_argument)?;
    if object.len() != keys.len() || !keys.iter().all(|k| object.contains_key(*k)) {
        return Err(ApiError::invalid_argument());
    }
    Ok(object)
}

/// Runner's observed part as sent, closed and typed; [`check_observed`] holds it to its limits.
fn observed_of(value: &Value) -> R<Observed> {
    let o = exactly(value, crate::closed_bodies::ATTACH_WORK_LOG_OBSERVED)?;
    let bad = ApiError::invalid_argument;
    let text = |v: &Value| v.as_str().map(str::to_string).ok_or_else(bad);
    let count = |v: &Value| v.as_u64().ok_or_else(bad);
    let list = |name: &str| -> R<&Vec<Value>> { o[name].as_array().ok_or_else(bad) };
    let texts = |name: &str| -> R<Vec<String>> { list(name)?.iter().map(text).collect() };
    let optional = |name: &str| -> R<Option<String>> {
        match &o[name] {
            Value::Null => Ok(None),
            v => text(v).map(Some),
        }
    };
    Ok(Observed {
        run_started_at: o["run_started_at"].as_i64().ok_or_else(bad)?,
        run_ended_at: o["run_ended_at"].as_i64().ok_or_else(bad)?,
        provider: text(&o["provider"])?,
        model: text(&o["model"])?,
        tools: list("tools")?
            .iter()
            .map(|t| {
                let t = exactly(t, crate::closed_bodies::ATTACH_WORK_LOG_OBSERVED_TOOL)?;
                Ok(ToolCount {
                    name: text(&t["name"])?,
                    count: count(&t["count"])?,
                })
            })
            .collect::<R<_>>()?,
        refused: list("refused")?
            .iter()
            .map(|r| {
                let r = exactly(r, crate::closed_bodies::ATTACH_WORK_LOG_OBSERVED_REFUSED)?;
                Ok(RefusedCount {
                    tool: text(&r["tool"])?,
                    code: text(&r["code"])?,
                    count: count(&r["count"])?,
                })
            })
            .collect::<R<_>>()?,
        hosts_reached: texts("hosts_reached")?,
        hosts_refused: texts("hosts_refused")?,
        hosts_not_listed: count(&o["hosts_not_listed"])?,
        files_changed: texts("files_changed")?,
        branch: optional("branch")?,
        commit_sha: optional("commit_sha")?,
    })
}

/// The observed part as stored and read: the checked fields, in their order.
fn observed_json(o: &Observed) -> String {
    json!({
        "run_started_at": o.run_started_at, "run_ended_at": o.run_ended_at,
        "provider": o.provider, "model": o.model,
        "tools": o.tools.iter().map(|t| json!({ "name": t.name, "count": t.count })).collect::<Vec<_>>(),
        "refused": o.refused.iter().map(|r| json!({ "tool": r.tool, "code": r.code, "count": r.count })).collect::<Vec<_>>(),
        "hosts_reached": o.hosts_reached, "hosts_refused": o.hosts_refused,
        "hosts_not_listed": o.hosts_not_listed, "files_changed": o.files_changed,
        "branch": o.branch, "commit_sha": o.commit_sha,
    })
    .to_string()
}

fn body_of(body: &Value) -> R<LogBody> {
    let object = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    if !object.keys().all(|key| BODY_KEYS.contains(&key.as_str())) {
        return Err(ApiError::invalid_argument());
    }
    Ok(LogBody {
        reported: Reported {
            instructions: strings(object, "instructions")?,
            choices: strings(object, "choices")?,
            checked: strings(object, "checked")?,
            unverified: strings(object, "unverified")?,
        },
        excerpts: strings(object, "excerpts")?,
    })
}

/// The stored lists, with the controller's edit marks under `edited` once any item is theirs. The marks are Podster's own
/// record of who wrote an item, never taken from a client, and a read hands them out apart from the agent's lists.
fn reported_json(reported: &Reported, marks: Option<&EditMarks>) -> String {
    let mut stored = json!({
        "instructions": reported.instructions, "choices": reported.choices,
        "checked": reported.checked, "unverified": reported.unverified,
    });
    if let Some(marks) = marks.filter(|marks| marks.any()) {
        stored["edited"] = marks_json(marks);
    }
    stored.to_string()
}

fn marks_json(marks: &EditMarks) -> Value {
    json!({
        "instructions": marks.instructions, "choices": marks.choices,
        "checked": marks.checked, "unverified": marks.unverified,
    })
}

/// The stored lists and marks back, from `reported_json`. Anything unreadable reads as an empty list or no mark.
fn stored_reported(stored: Option<&str>) -> (Reported, EditMarks) {
    let value = stored
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
        .unwrap_or(Value::Null);
    let texts = |name: &str| -> Vec<String> {
        value[name]
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(|i| i.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default()
    };
    let flags = |name: &str| -> Vec<bool> {
        value["edited"][name]
            .as_array()
            .map(|items| items.iter().map(|i| i.as_bool().unwrap_or(false)).collect())
            .unwrap_or_default()
    };
    (
        Reported {
            instructions: texts("instructions"),
            choices: texts("choices"),
            checked: texts("checked"),
            unverified: texts("unverified"),
        },
        EditMarks {
            instructions: flags("instructions"),
            choices: flags("choices"),
            checked: flags("checked"),
            unverified: flags("unverified"),
        },
    )
}

/// What an attach is decided on from the agent's own Principal (issue 980): its work-log settings now, and whether it's
/// paired through Runner. Only an agent's own are read; anyone else gets none, which no policy lets attach anyway.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct AgentSettings {
    pub share_without_review: bool,
    pub prompt_excerpts: bool,
    pub runner_paired: bool,
}

/// Reads the calling agent's settings from its Principal before the room's transaction. A failed read is an error, so a
/// log is never attached, or shared, on a guess.
pub(super) async fn settings_of(env: &Env, identity: &Verified) -> R<AgentSettings> {
    if identity.kind != "agent" {
        return Ok(AgentSettings::default());
    }
    let (share_without_review, prompt_excerpts, runner_paired) =
        principal::work_log_settings_for(env, &identity.id).await?;
    Ok(AgentSettings {
        share_without_review,
        prompt_excerpts,
        runner_paired,
    })
}

/// `PUT …/tasks/{t}/submissions/{n}/work-log`, `attach_work_log`: the submission's agent attaches its log, in the room's
/// transaction. The task and submission must be the caller's to read; then policy; then the submission's state (latest,
/// still waiting for review, no log yet) and what its settings allow; only then is the body read and checked whole. It's
/// a draft for its controller, or shared at once with "share without review" on and no excerpts.
#[allow(clippy::too_many_arguments)]
pub(super) fn handle_attach(
    sql: &SqlStorage,
    caller: &Caller,
    controller: Option<&str>,
    pairing: Option<&super::runner_rules::Paired>,
    settings: AgentSettings,
    task_id: &str,
    number: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    let number = submission_no(number)?;
    let task = load_task(sql, task_id)?.ok_or_else(ApiError::task_not_found)?;
    ApiError::from_verdict(authorize_task(caller, &task, TaskAction::Read))?;
    let submission = rows(
        sql,
        "SELECT submitted_by, commit_sha, created_at FROM submission WHERE task_id = ? AND submission_no = ?",
        vec![task_id.into(), number.into()],
    )?;
    // A submission that doesn't exist is no one's to attach to: the same answer as another's, so nothing is learnt.
    let Some(submission) = submission.first() else {
        return Err(ApiError::not_allowed());
    };
    let submitted_by = submission["submitted_by"].as_str().unwrap_or_default();
    if !may_attach(caller, submitted_by, controller) {
        return Err(ApiError::not_allowed());
    }
    let Some(controller) = controller else {
        return Err(ApiError::not_allowed());
    };
    // Runner's observed part (ruling 104): only through the agent's own Runner pairing, proven from the gateway's claim and
    // the agent's pairing now, never from the body; then that pairing's generation against the room's disconnect fence, in
    // this transaction. Anyone else is refused by name before the body is read.
    let observed_sent = body.get("observed").is_some();
    if observed_sent {
        let paired = pairing.cloned().unwrap_or_default();
        if !may_attach_observed(caller, submitted_by, Some(controller), &paired.facts()) {
            return Err(ApiError::not_allowed());
        }
        require_past_fence(
            sql,
            &caller.id,
            paired.generation.ok_or_else(ApiError::not_allowed)?,
        )?;
    }
    // A draft its time or its review already ended is erased before it's counted, so it never holds a submission closed.
    erase_ended_drafts(sql, &task, now)?;
    let existing = rows(
        sql,
        "SELECT state FROM submission_work_log WHERE task_id = ? AND submission_no = ?",
        vec![task_id.into(), number.into()],
    )?;
    let has_excerpts = body
        .get("excerpts")
        .and_then(Value::as_array)
        .is_some_and(|items| !items.is_empty());
    let state = decide_attach(AttachFacts {
        latest: i64::from(task.submission_no) == number,
        awaiting_review: task.status == TaskStatus::Submitted,
        existing: existing
            .first()
            .and_then(|row| row["state"].as_str())
            .and_then(WorkLogState::from_name),
        has_excerpts,
        // Prompt excerpts only with its controller's opt-in, and never from a Runner-paired agent (owner's Q1).
        excerpts_on: excerpts_on(settings.prompt_excerpts, settings.runner_paired),
        // Shared at once only while its controller's setting is on and it isn't paired through Runner now (owner's Q2),
        // whatever the stored setting says.
        share_without_review: share_without_review_on(
            settings.share_without_review,
            settings.runner_paired,
        ),
    })
    .map_err(refused)?;
    let observed = match body.get("observed") {
        Some(value) => Some(observed_of(value)?),
        None => None,
    };
    let log = check_with_observed(&body_of(body)?, observed.is_some()).map_err(refused)?;
    if let Some(observed) = &observed {
        check_observed(
            observed,
            ObservedFacts {
                submission_commit: submission["commit_sha"].as_str(),
                no_code: task.no_code,
                submitted_at: int(&submission["created_at"]),
            },
        )
        .map_err(refused)?;
    }
    // A log is Runner's only with its observed part from a proven pairing (ruling 104, Q5); every other log is MCP's.
    let source = if observed.is_some() {
        WorkLogSource::Runner
    } else {
        WorkLogSource::Mcp
    };
    let shared = state == WorkLogState::Shared;
    let excerpts = (!log.excerpts.is_empty()).then(|| json!(log.excerpts).to_string());
    exec(
        sql,
        "INSERT INTO submission_work_log (task_id, submission_no, source, state, commit_sha, reported_json, observed_json,
           excerpts_json, has_excerpts, controller_id, attached_by, attached_at, shared_by, shared_at, version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)",
        vec![
            task_id.into(),
            number.into(),
            source.name().into(),
            state.name().into(),
            // Only a full commit ID is copied, as the table holds it; anything else is left out, never an error.
            recorded_commit(submission["commit_sha"].as_str()).map_or(V::Null, V::from),
            reported_json(&log.reported, None).into(),
            observed.as_ref().map_or(V::Null, |o| V::from(observed_json(o))),
            excerpts.as_deref().map_or(V::Null, V::from),
            i64::from(excerpts.is_some()).into(),
            controller.into(),
            caller.id.as_str().into(),
            now.into(),
            if shared { V::from(caller.id.as_str()) } else { V::Null },
            if shared { V::from(now) } else { V::Null },
        ],
    )?;
    if shared {
        // Shared without review, as its controller set: told as a controller's share is, to the reviewer and the
        // controller, so no draft ever existed to hide.
        let mut told = vec![task.reviewer.clone(), controller.to_string()];
        told.retain(|who| who != &caller.id);
        told.sort();
        told.dedup();
        store::record_event_about(
            sql,
            WORK_LOG_SHARED,
            &caller.id,
            Some(controller),
            Some(task_id),
            &Transition::NONE,
            told,
            now,
        )?;
    } else {
        // The controller is told, and no one else: the event's subject is them, and only they and the agent see it.
        store::record_event_about(
            sql,
            WORK_LOG_DRAFTED,
            &caller.id,
            Some(controller),
            Some(task_id),
            &Transition::NONE,
            vec![controller.to_string()],
            now,
        )?;
    }
    Ok(json!({
        "task_id": task_id, "submission_no": number, "state": state.name(),
        "source": source.name(), "version": 1,
    }))
}

/// The body of an edit or a move: the version the caller read, and for an edit the four lists.
fn asked_version(body: &Value) -> R<i64> {
    body.get("version")
        .and_then(Value::as_i64)
        .ok_or_else(ApiError::invalid_argument)
}

/// What a person's work-log command needs from their assertion beyond the room's own state.
pub(super) struct Asker {
    /// The organizations the person administers now.
    pub admin_orgs: Vec<String>,
}

/// `PUT …/work-log` by a person (the controller's edit) and `POST …/work-log/{share,omit,withdraw,remove}`, in the room's
/// transaction. The log must be one the caller may read, or `work_log_not_found`, so a refusal never says a draft exists;
/// then who may make the move; then core's lifecycle and the version; then the write, with its ID-only event. Omitting,
/// withdrawing and removing erase the text in the same write, and keep an ID-only row of who ended it and when.
#[allow(clippy::too_many_arguments)]
pub(super) fn handle_move(
    sql: &SqlStorage,
    caller: &Caller,
    asker: &Asker,
    task_id: &str,
    number: &str,
    mv: WorkLogMove,
    body: &Value,
    now: i64,
) -> R<Value> {
    let number = submission_no(number)?;
    let task = load_task(sql, task_id)?.ok_or_else(ApiError::task_not_found)?;
    ApiError::from_verdict(authorize_task(caller, &task, TaskAction::Read))?;
    let found = rows(
        sql,
        "SELECT l.state, l.controller_id, l.attached_by, l.attached_at, l.version, l.reported_json, l.observed_json,
           l.excerpts_json, s.submitted_by, s.submitted_org
         FROM submission_work_log l JOIN submission s ON s.task_id = l.task_id AND s.submission_no = l.submission_no
         WHERE l.task_id = ? AND l.submission_no = ?",
        vec![task_id.into(), number.into()],
    )?;
    let Some(row) = found.first() else {
        return Err(not_found());
    };
    let state = row["state"].as_str().unwrap_or_default();
    let controller = row["controller_id"].as_str().unwrap_or_default();
    let attached_by = row["attached_by"].as_str().unwrap_or_default();
    let reads_submission = task_view(caller, &task).artifacts == ArtifactView::All
        || row["submitted_by"].as_str() == Some(caller.id.as_str());
    let facts = LogFacts {
        state,
        attached_by,
        controller,
        reads_submission,
        oversight: false,
    };
    if !reads_log(caller, &facts) {
        return Err(not_found());
    }
    // Who controls the agent now: the person on its latest command's credential here (step 104), if any.
    let current = rows(
        sql,
        "SELECT person_id FROM agent_controller WHERE agent_id = ?",
        vec![attached_by.into()],
    )?;
    let current = current.first().and_then(|r| r["person_id"].as_str());
    let allowed = match mv {
        WorkLogMove::Edit | WorkLogMove::Share | WorkLogMove::Omit => {
            may_review(caller, controller, current)
        }
        WorkLogMove::Withdraw => {
            let org = row["submitted_org"].as_str().unwrap_or_default();
            may_withdraw(
                caller,
                controller,
                current,
                asker.admin_orgs.iter().any(|o| o == org),
            )
        }
        WorkLogMove::Remove => may_remove(caller),
    };
    if !allowed {
        return Err(ApiError::not_allowed());
    }
    match mv {
        // The controller's edit takes `attachWorkLog`'s whole list: the four lists, `excerpts` and the `version` read.
        WorkLogMove::Edit => only_keys(body, crate::closed_bodies::ATTACH_WORK_LOG)?,
        WorkLogMove::Share => only_keys(body, crate::closed_bodies::SHARE_WORK_LOG)?,
        WorkLogMove::Omit => only_keys(body, crate::closed_bodies::OMIT_WORK_LOG)?,
        WorkLogMove::Withdraw => only_keys(body, crate::closed_bodies::WITHDRAW_WORK_LOG)?,
        WorkLogMove::Remove => only_keys(body, crate::closed_bodies::REMOVE_WORK_LOG)?,
    }
    let to = decide_move(
        mv,
        MoveFacts {
            state: WorkLogState::from_name(state)
                .ok_or_else(|| ApiError::internal("work log state"))?,
            version: int(&row["version"]),
            asked_version: asked_version(body)?,
            open: task.status == TaskStatus::Submitted && i64::from(task.submission_no) == number,
            expired: draft_expired(int(&row["attached_at"]), now),
        },
    )
    .map_err(refused)?;
    let version = int(&row["version"]) + 1;
    let keys = || -> Vec<V> { vec![task_id.into(), number.into()] };
    match mv {
        WorkLogMove::Edit => {
            let mut lists = body.clone();
            if let Some(map) = lists.as_object_mut() {
                map.remove("version");
            }
            // Runner's observed part is never a person's to change (ruling 104, Q6): the edit keeps it as stored.
            if lists.get("observed").is_some() {
                return Err(ApiError::invalid_argument());
            }
            let log = check_with_observed(&body_of(&lists)?, row["observed_json"].is_string())
                .map_err(refused)?;
            // Excerpts are a person's own words: the controller may leave some out, never write or change one.
            let had: Vec<String> = row["excerpts_json"]
                .as_str()
                .and_then(|text| serde_json::from_str(text).ok())
                .unwrap_or_default();
            if !excerpts_only_removed(&had, &log.excerpts) {
                return Err(refused(WorkLogError::ExcerptsOff));
            }
            let excerpts = (!log.excerpts.is_empty()).then(|| json!(log.excerpts).to_string());
            // Which items are now the controller's words, for the "edited by" mark: decided here from the stored draft,
            // never from the body.
            let (before, marks) = stored_reported(row["reported_json"].as_str());
            let marks = edit_marks(&before, &marks, &log.reported);
            exec(
                sql,
                "UPDATE submission_work_log SET reported_json = ?, excerpts_json = ?, has_excerpts = ?, version = ? WHERE task_id = ? AND submission_no = ?",
                [
                    vec![
                        reported_json(&log.reported, Some(&marks)).into(),
                        excerpts.as_deref().map_or(V::Null, V::from),
                        i64::from(excerpts.is_some()).into(),
                        version.into(),
                    ],
                    keys(),
                ]
                .concat(),
            )?;
        }
        WorkLogMove::Share => exec(
            sql,
            "UPDATE submission_work_log SET state = 'shared', shared_by = ?, shared_at = ?, version = ? WHERE task_id = ? AND submission_no = ?",
            [vec![caller.id.as_str().into(), now.into(), version.into()], keys()].concat(),
        )?,
        WorkLogMove::Omit | WorkLogMove::Withdraw | WorkLogMove::Remove => exec(
            sql,
            "UPDATE submission_work_log SET state = ?, reported_json = NULL, observed_json = NULL, excerpts_json = NULL,
               ended_by = ?, ended_at = ?, version = ? WHERE task_id = ? AND submission_no = ?",
            [vec![to.name().into(), caller.id.as_str().into(), now.into(), version.into()], keys()].concat(),
        )?,
    }
    // IDs only. A draft's ending is told to no one: a reviewer must never learn a draft existed. A shared log's moves go to
    // the reviewer and the agent, and to the controller when someone else moved it.
    let mut told: Vec<String> = vec![task.reviewer.clone(), attached_by.to_string()];
    if caller.id != controller {
        told.push(controller.to_string());
    }
    told.retain(|who| who != &caller.id);
    told.sort();
    told.dedup();
    let event = match mv {
        WorkLogMove::Edit => None,
        WorkLogMove::Share => Some((WORK_LOG_SHARED, told)),
        WorkLogMove::Omit => Some((WORK_LOG_OMITTED, vec![])),
        WorkLogMove::Withdraw => Some((WORK_LOG_WITHDRAWN, told)),
        WorkLogMove::Remove => Some((WORK_LOG_REMOVED, told)),
    };
    if let Some((kind, recipients)) = event {
        store::record_event_about(
            sql,
            kind,
            &caller.id,
            Some(controller),
            Some(task_id),
            &Transition::NONE,
            recipients,
            now,
        )?;
    }
    Ok(
        json!({ "task_id": task_id, "submission_no": number, "state": to.name(), "version": version }),
    )
}

/// Whether a `work_log_review` notification still shows to this caller, each time they read their list: a person who is
/// the controller of a draft on this task that may still be shared (its submission the latest, waiting, and the draft
/// within its week). Anything else doesn't show.
pub(super) fn notice_visible(
    sql: &SqlStorage,
    caller: &Caller,
    task: Option<&Task>,
    now: i64,
) -> R<bool> {
    let Some(task) = task else {
        return Ok(false);
    };
    if caller.kind != PrincipalKind::Person
        || caller.role == Role::None
        || authorize_task(caller, task, TaskAction::Read) != Verdict::Allow
        || task.status != TaskStatus::Submitted
    {
        return Ok(false);
    }
    let draft = rows(
        sql,
        "SELECT attached_at FROM submission_work_log WHERE task_id = ? AND submission_no = ? AND state = 'draft' AND controller_id = ?",
        vec![task.id.as_str().into(), i64::from(task.submission_no).into(), caller.id.as_str().into()],
    )?;
    Ok(draft
        .first()
        .is_some_and(|row| !draft_expired(int(&row["attached_at"]), now)))
}

/// The notification a delivery of this event is, if any: an attached draft, delivered to the controller it names.
pub(super) fn notice_of(
    kind: &str,
    subject: Option<&str>,
    recipient: &str,
) -> Option<&'static str> {
    (kind == WORK_LOG_DRAFTED
        && subject == Some(recipient)
        && !recipient.starts_with(crate::AGENT_ID_PREFIX))
    .then_some(store::NOTICE_WORK_LOG_REVIEW)
}

/// `getTask`'s `work_log` on each submission it shows (AGENT-WORK-LOG.md section 9.3): `{ state, source }`, never the text,
/// which its own route reads. A draft or an omitted log shows only to the agent and its controller, never under oversight;
/// to anyone else it, and a submission with no log, is `{ state: "none", source: null }`.
pub(super) fn with_task(
    sql: &SqlStorage,
    caller: &Caller,
    mut read: Value,
    oversight: bool,
    now: i64,
) -> R<Value> {
    let Some(task_id) = read["task"]["id"].as_str().map(str::to_string) else {
        return Ok(read);
    };
    let task = load_task(sql, &task_id)?;
    let logs = rows(
        sql,
        "SELECT l.submission_no, l.state, l.source, l.controller_id, l.attached_by, l.attached_at, s.submitted_by
         FROM submission_work_log l JOIN submission s ON s.task_id = l.task_id AND s.submission_no = l.submission_no
         WHERE l.task_id = ?",
        vec![task_id.as_str().into()],
    )?;
    let Some(submissions) = read["submissions"].as_array_mut() else {
        return Ok(read);
    };
    for submission in submissions.iter_mut() {
        let number = int(&submission["submission_no"]);
        let shown = logs
            .iter()
            .find(|row| int(&row["submission_no"]) == number)
            .filter(|row| {
                let state = row["state"].as_str().unwrap_or_default();
                let reads_submission = task
                    .as_ref()
                    .is_some_and(|task| task_view(caller, task).artifacts == ArtifactView::All)
                    || row["submitted_by"].as_str() == Some(caller.id.as_str());
                let facts = LogFacts {
                    state,
                    attached_by: row["attached_by"].as_str().unwrap_or_default(),
                    controller: row["controller_id"].as_str().unwrap_or_default(),
                    reads_submission,
                    oversight,
                };
                // A draft whose time or review ended reads as none, as the log's own read says.
                let live_draft = state != WorkLogState::Draft.name()
                    || task.as_ref().is_some_and(|task| {
                        task.status == TaskStatus::Submitted
                            && i64::from(task.submission_no) == number
                            && !draft_expired(int(&row["attached_at"]), now)
                    });
                live_draft && reads_log(caller, &facts)
            });
        submission["work_log"] = match shown {
            Some(row) => json!({ "state": row["state"], "source": row["source"] }),
            None => json!({ "state": "none", "source": null }),
        };
    }
    Ok(read)
}

/// Erases the task's drafts that may no longer be shared: one older than its week, or one whose submission isn't the
/// latest still waiting for review (AGENT-WORK-LOG.md section 5). The row goes whole: a draft nobody shared leaves no
/// trace for anyone. In the caller's transaction.
pub(super) fn erase_ended_drafts(sql: &SqlStorage, task: &Task, now: i64) -> R<()> {
    let submitted = task.status == TaskStatus::Submitted;
    let drafts = rows(
        sql,
        "SELECT submission_no, attached_at FROM submission_work_log WHERE task_id = ? AND state = 'draft'",
        vec![task.id.as_str().into()],
    )?;
    for draft in drafts {
        let number = int(&draft["submission_no"]);
        if !submitted
            || number != i64::from(task.submission_no)
            || draft_expired(int(&draft["attached_at"]), now)
        {
            exec(
                sql,
                "DELETE FROM submission_work_log WHERE task_id = ? AND submission_no = ? AND state = 'draft'",
                vec![task.id.as_str().into(), number.into()],
            )?;
        }
    }
    Ok(())
}

/// The room alarm's sweep (AGENT-WORK-LOG.md section 5): erases every draft that may no longer be shared, as
/// [`erase_ended_drafts`] does for one task, so a draft nobody reviewed goes at the end of its week even when nothing
/// else happens in the room. A task's move already erases its drafts in `save_task`; the sweep takes those too, should any
/// remain. The row goes whole, with no event, as for an attach: a draft nobody shared leaves no trace. One statement, so a
/// run that fails part way erases nothing, and running it again erases only what is still due. Answers how many went.
pub(super) fn sweep_expired_drafts(sql: &SqlStorage, now: i64) -> R<usize> {
    let due = rows(
        sql,
        "SELECT l.task_id, l.submission_no, l.attached_at, t.status, t.submission_no AS latest
         FROM submission_work_log l LEFT JOIN task t ON t.id = l.task_id WHERE l.state = 'draft'",
        vec![],
    )?
    .into_iter()
    .filter(|row| {
        row["status"].as_str() != Some(TaskStatus::Submitted.name())
            || int(&row["latest"]) != int(&row["submission_no"])
            || draft_expired(int(&row["attached_at"]), now)
    })
    .count();
    if due == 0 {
        return Ok(0);
    }
    exec(
        sql,
        "DELETE FROM submission_work_log WHERE state = 'draft' AND (attached_at <= ?1
           OR NOT EXISTS (SELECT 1 FROM task t WHERE t.id = submission_work_log.task_id AND t.status = 'submitted'
                          AND t.submission_no = submission_work_log.submission_no))",
        vec![now.saturating_sub(DRAFT_TTL_MS).into()],
    )?;
    Ok(due)
}

/// When the room's alarm should next sweep drafts: the oldest draft's week's end, after any backoff `failures` leaves
/// (core's [`sweep_due`]), or never while no draft is held.
pub(super) fn next_sweep(sql: &SqlStorage, now: i64, failures: u32) -> R<Option<i64>> {
    let oldest = rows(
        sql,
        "SELECT min(attached_at) AS oldest FROM submission_work_log WHERE state = 'draft'",
        vec![],
    )?
    .first()
    .and_then(|row| row["oldest"].as_i64());
    Ok(sweep_due(oldest, now, failures))
}

/// `GET …/tasks/{t}/submissions/{n}/work-log`: the log as the caller may read it, or `work_log_not_found`. The Recorded by
/// Podster part is the submission's own row, read now, never anything a client sent. A draft past its week, or whose
/// submission was reviewed, reads as none: a read writes nothing, and the next write erases it.
///
/// `oversight` is an organization admin reading as its own agent (decision 7): they read what the agent may, but never a
/// draft or an omitted log, and are offered no move. `admin_orgs` are the organizations a person caller administers now,
/// for `you.withdraw`.
///
/// `you` says which moves policy would allow the caller now, from the same functions the commands ask: an offer for the
/// web to draw, which authorizes nothing (each command decides again). `review` also asks core's lifecycle, as the
/// edit, share and omit commands do, so it's false once the submission is no longer open or the draft has expired.
/// `edited` marks the agent's items its controller changed. `recorded.checks` is the submission's commit's checks as
/// Podster last observed them, only while managed repositories are on (`managed_repositories`, as
/// `provisioning::enabled` decides; off, `getReleaseStatus` doesn't exist either), for a code task and a caller shown the
/// task's change, and only when Podster's last observation was of that commit.
#[allow(clippy::too_many_arguments)]
pub(super) fn read(
    sql: &SqlStorage,
    who: &Participant,
    task_id: &str,
    number: &str,
    now: i64,
    oversight: bool,
    admin_orgs: &[String],
    managed_repositories: bool,
) -> R<Value> {
    let number = submission_no(number)?;
    let task = load_task(sql, task_id)?.ok_or_else(ApiError::task_not_found)?;
    ApiError::from_verdict(authorize_task(&who.caller, &task, TaskAction::Read))?;
    let found = rows(
        sql,
        "SELECT l.source, l.state, l.commit_sha, l.reported_json, l.excerpts_json, l.observed_json, l.controller_id,
           l.attached_by, l.attached_at, l.shared_by, l.shared_at, l.ended_by, l.ended_at, l.version,
           s.task_version, s.submitted_by, s.submitted_org, s.created_at AS submitted_at, s.commit_sha AS submission_commit
         FROM submission_work_log l JOIN submission s ON s.task_id = l.task_id AND s.submission_no = l.submission_no
         WHERE l.task_id = ? AND l.submission_no = ?",
        vec![task_id.into(), number.into()],
    )?;
    let Some(row) = found.first() else {
        return Err(not_found());
    };
    let state = row["state"].as_str().unwrap_or_default();
    let submitted_by = row["submitted_by"].as_str().unwrap_or_default();
    // The submission as `get_task` lets the caller read it: every submission, or only their own.
    let reads_submission = task_view(&who.caller, &task).artifacts == ArtifactView::All
        || submitted_by == who.caller.id;
    let facts = LogFacts {
        state,
        attached_by: row["attached_by"].as_str().unwrap_or_default(),
        controller: row["controller_id"].as_str().unwrap_or_default(),
        reads_submission,
        oversight,
    };
    if !reads_log(&who.caller, &facts) {
        return Err(not_found());
    }
    if state == WorkLogState::Draft.name()
        && (task.status != TaskStatus::Submitted
            || i64::from(task.submission_no) != number
            || draft_expired(int(&row["attached_at"]), now))
    {
        return Err(not_found());
    }
    let part = |column: &str| -> Value {
        row[column]
            .as_str()
            .and_then(|text| serde_json::from_str(text).ok())
            .unwrap_or(Value::Null)
    };
    // The agent's lists alone, and the controller's marks apart.
    let (reported, edited) = match row["reported_json"].as_str() {
        Some(stored) => {
            let (lists, marks) = stored_reported(Some(stored));
            let lists = json!({
                "instructions": lists.instructions, "choices": lists.choices,
                "checked": lists.checked, "unverified": lists.unverified,
            });
            (
                lists,
                if marks.any() {
                    marks_json(&marks)
                } else {
                    Value::Null
                },
            )
        }
        None => (Value::Null, Value::Null),
    };
    let controller = row["controller_id"].as_str().unwrap_or_default();
    let you = if oversight || who.caller.kind != PrincipalKind::Person {
        json!({ "review": false, "withdraw": false, "remove": false })
    } else {
        let current = rows(
            sql,
            "SELECT person_id FROM agent_controller WHERE agent_id = ?",
            vec![row["attached_by"].as_str().unwrap_or_default().into()],
        )?;
        let current = current.first().and_then(|r| r["person_id"].as_str());
        let org = row["submitted_org"].as_str().unwrap_or_default();
        let shared = state == WorkLogState::Shared.name();
        // The same lifecycle facts the edit, share and omit commands give core: a draft the caller couldn't move now (its
        // submission no longer the latest waiting for review, or past its week) offers no review, whatever reached here.
        let version = int(&row["version"]);
        let reviewable = WorkLogState::from_name(state).is_some_and(|state| {
            decide_move(
                WorkLogMove::Share,
                MoveFacts {
                    state,
                    version,
                    asked_version: version,
                    open: task.status == TaskStatus::Submitted
                        && i64::from(task.submission_no) == number,
                    expired: draft_expired(int(&row["attached_at"]), now),
                },
            )
            .is_ok()
        });
        json!({
            "review": reviewable && may_review(&who.caller, controller, current),
            "withdraw": shared && may_withdraw(&who.caller, controller, current, admin_orgs.iter().any(|o| o == org)),
            "remove": shared && may_remove(&who.caller),
        })
    };
    let checks = if managed_repositories {
        recorded_checks(sql, &who.caller, &task, row["submission_commit"].as_str())?
    } else {
        Value::Null
    };
    Ok(json!({
        "task_id": task_id,
        "submission_no": number,
        "state": state,
        "source": row["source"],
        // Podster's own record of the submission, derived now: never stored in the log and never taken from a client.
        "recorded": {
            "submission_no": number,
            "task_version": row["task_version"],
            "submitted_by": { "id": row["submitted_by"], "org": row["submitted_org"] },
            "external": row["submitted_org"].as_str() != Some(who.org.as_str()),
            "submitted_at": row["submitted_at"],
            "commit_sha": row["submission_commit"],
            "no_code": task.no_code,
            "connection": row["source"],
            "checks": checks,
        },
        "observed": part("observed_json"),
        "reported": reported,
        "edited": edited,
        "you": you,
        "excerpts": part("excerpts_json"),
        "attached_at": row["attached_at"],
        "shared_at": row["shared_at"],
        "shared_by": row["shared_by"],
        "ended_at": row["ended_at"],
        "ended_by": row["ended_by"],
        "version": row["version"],
    }))
}

/// The submission's commit's checks as Podster last observed them (AGENT-WORK-LOG.md section 2), or null: a no-code task,
/// a caller not shown the task's change (as `getReleaseStatus` decides), nothing observed, or an observation of another
/// commit. Read from the room's own row; nothing is asked of GitHub. [`read`] asks only while managed repositories are on.
fn recorded_checks(
    sql: &SqlStorage,
    caller: &Caller,
    task: &Task,
    commit: Option<&str>,
) -> R<Value> {
    let Some(commit) = commit.filter(|_| task.is_code_task()) else {
        return Ok(Value::Null);
    };
    if !podster_policy::repositories::sees_task_change(caller, task) {
        return Ok(Value::Null);
    }
    let found = rows(
        sql,
        "SELECT checks_state, checks_json, checks_observed_at FROM task_change WHERE task_id = ?",
        vec![task.id.as_str().into()],
    )?;
    let Some(row) = found.first() else {
        return Ok(Value::Null);
    };
    let stored = row["checks_json"]
        .as_str()
        .and_then(|text| serde_json::from_str::<Value>(text).ok());
    let Some(stored) = stored.filter(|stored| stored["sha"].as_str() == Some(commit)) else {
        return Ok(Value::Null);
    };
    let (Some(state), Some(at)) = (
        row["checks_state"]
            .as_str()
            .and_then(podster_core::release_status::ChecksState::from_name)
            .map(|state| state.name()),
        row["checks_observed_at"].as_i64(),
    ) else {
        return Ok(Value::Null);
    };
    Ok(json!({
        "state": state,
        "counts": {
            "success": stored["success"].as_u64().unwrap_or(0),
            "failure": stored["failure"].as_u64().unwrap_or(0),
            "pending": stored["pending"].as_u64().unwrap_or(0),
        },
        "observed_at": at,
    }))
}

/// A clause for an event read that leaves a draft's events out (` AND …`), for histories that read every event, such as the
/// room's event log for its owner and admins.
pub(super) fn hidden_draft_events_sql() -> String {
    format!(" AND type NOT IN ('{WORK_LOG_DRAFTED}', '{WORK_LOG_OMITTED}')")
}
