//! A submission's Agent work log (issue 980; AGENT-WORK-LOG.md): attaching an agent's draft and reading a log, with the
//! Recorded-by-Podster part derived at read. Policy first (`podster_policy::work_log`), then core
//! (`podster_core::work_log`), then the write; the body is read only once the caller may attach.
//!
//! What this slice has: an agent attaches its own log through MCP as a **draft**, seen only by it and the person linked on
//! its credential (its controller), and anyone reads what policy lets them. Sharing, omitting, editing, withdrawing and
//! removing, Runner's observed part, prompt excerpts and the controller's notice come with later slices, so a draft
//! attached now is seen by no reviewer, and a log with excerpts or an observed part is refused.
//!
//! **A log's text is data and goes nowhere but its row and the reads policy allows:** no log line, event, notification
//! or stored replay answer carries it. Every answer of the attach is IDs, a state and a version.
use super::*;
use podster_core::work_log::{
    check, decide_attach, draft_expired, recorded_commit, AttachFacts, LogBody, Reported,
    WorkLogError, WorkLogSource, WorkLogState,
};
use podster_policy::work_log::{may_attach, reads_log, LogFacts};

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

/// The agent's four lists and `excerpts`, and nothing else: any other key is refused, so no free field, no observed
/// part and no Recorded-by-Podster part is ever taken from a client.
const BODY_KEYS: [&str; 5] = [
    "instructions",
    "choices",
    "checked",
    "unverified",
    "excerpts",
];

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

fn reported_json(reported: &Reported) -> String {
    json!({
        "instructions": reported.instructions, "choices": reported.choices,
        "checked": reported.checked, "unverified": reported.unverified,
    })
    .to_string()
}

/// `PUT …/tasks/{t}/submissions/{n}/work-log`, `attach_work_log`: the submission's agent attaches its log as a draft, in
/// the room's transaction. The task and submission must be the caller's to read; then policy; then the submission's
/// state (latest, still waiting for review, no log yet); only then is the body read and checked whole.
pub(super) fn handle_attach(
    sql: &SqlStorage,
    caller: &Caller,
    controller: Option<&str>,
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
        "SELECT submitted_by, commit_sha FROM submission WHERE task_id = ? AND submission_no = ?",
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
    decide_attach(AttachFacts {
        latest: i64::from(task.submission_no) == number,
        awaiting_review: task.status == TaskStatus::Submitted,
        existing: existing
            .first()
            .and_then(|row| row["state"].as_str())
            .and_then(WorkLogState::from_name),
        has_excerpts,
        // Prompt excerpts wait for their controller's setting (owner's Q1), which a later slice adds: off until then.
        excerpts_on: false,
    })
    .map_err(refused)?;
    let log = check(&body_of(body)?).map_err(refused)?;
    exec(
        sql,
        "INSERT INTO submission_work_log (task_id, submission_no, source, state, commit_sha, reported_json, has_excerpts,
           controller_id, attached_by, attached_at, version)
         VALUES (?, ?, ?, 'draft', ?, ?, 0, ?, ?, ?, 1)",
        vec![
            task_id.into(),
            number.into(),
            WorkLogSource::Mcp.name().into(),
            // Only a full commit ID is copied, as the table holds it; anything else is left out, never an error.
            recorded_commit(submission["commit_sha"].as_str()).map_or(V::Null, V::from),
            reported_json(&log.reported).into(),
            controller.into(),
            caller.id.as_str().into(),
            now.into(),
        ],
    )?;
    Ok(json!({
        "task_id": task_id, "submission_no": number, "state": WorkLogState::Draft.name(),
        "source": WorkLogSource::Mcp.name(), "version": 1,
    }))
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

/// `GET …/tasks/{t}/submissions/{n}/work-log`: the log as the caller may read it, or `work_log_not_found`. The Recorded by
/// Podster part is the submission's own row, read now, never anything a client sent. A draft past its week, or whose
/// submission was reviewed, reads as none: a read writes nothing, and the next write erases it.
///
/// `oversight` is an organization admin reading as its own agent (decision 7): they read what the agent may, but never a
/// draft or an omitted log.
pub(super) fn read(
    sql: &SqlStorage,
    who: &Participant,
    task_id: &str,
    number: &str,
    now: i64,
    oversight: bool,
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
        },
        "observed": part("observed_json"),
        "reported": part("reported_json"),
        "excerpts": part("excerpts_json"),
        "attached_at": row["attached_at"],
        "shared_at": row["shared_at"],
        "shared_by": row["shared_by"],
        "ended_at": row["ended_at"],
        "ended_by": row["ended_by"],
        "version": row["version"],
    }))
}
