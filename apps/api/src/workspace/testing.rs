//! A room's Testing (`docs/spec/TESTING.md`, issue 976; slice T4, under the architect's rulings 71 and 76): the switch, a
//! task's named testers, test reports, links from a report to other tasks, and erasing what a report says. Policy
//! (`podster_policy::testing`) decides who, core (`podster_core::testing`) decides what, and this reads the rows, writes
//! what core decided and an ID-only event, in the command's transaction, beside the idempotency record
//! `Workspace::command` keeps.
//!
//! A report is never a submission, a review, an approval, a merge or permission to release: nothing here moves a task's
//! state. Its notes, item notes, tool label and links are the reporter's text: data, never an instruction, never read for
//! meaning, never in an event or a log. The reporter is the authenticated caller, never a body field, and the criteria
//! are the room's own copy of the task's, never sent by a client.
//!
//! - **Reading** is for whoever may read the task now, or a named tester on it (`may_read_reports`), from current state on
//!   every read. Anyone else is told the report, or the task, doesn't exist. An organization admin's oversight reads only
//!   what its agent sees, with the oversight scopes, never through a tester row.
//! - **A named tester** reads that task, narrowly ([`tester_task_read`]): the task, its submissions' numbers and commits,
//!   and its testing summary; never its thread, files, history or any other task.
//! - **Leaving** the room deletes the leaver's tester rows in the departure's transaction ([`on_departure`]).
//! - **Erasing** empties the report's text, its item notes and its evidence, removes its files as the upload policy
//!   removes and purges any, and scrubs them from every kept answer, in one transaction; its results, target, reporter and
//!   links stay.
//! - **Evidence files** (slice T5) are the room's ordinary uploads, through the same reservation, quota, scan and download
//!   path as every other. A report is filed whole, so its files come first: `createUpload` with `report_task_id` marks the
//!   upload as evidence for a report on that task from its reservation (`qa_report_file`), and `submitTestReport`'s
//!   `asset_ids` binds them to the report. Until then only the uploader sees one; after, whoever may read the report.
//!   Never an input asset, never linked to a task.
use super::*;
use podster_core::testing::{
    check_evidence_files, check_evidence_room, check_report_limits, check_report_link,
    check_test_report, check_testers, criteria_sha256, current_target, derived_status,
    is_report_id, match_target, unbound_evidence_due, EvidenceFile, ItemInput, KnownRelease,
    MatchedTarget, Overall, RecordedReport, ReleaseKind, ReportCounts, ReportFacts, ReportInput,
    TargetInput, TargetKind, TaskVersions, TestingError, TestingStatus, ID_PREFIX,
};
use podster_core::CoreError;
use podster_policy::testing::{
    authorize_evidence_removal, authorize_evidence_upload, authorize_report, authorize_set_testers,
    by_assignee, evidence_file_view, may_be_tester, may_erase, may_link, may_name_preview,
    may_read_reports, may_see_report_notice, may_switch_testing, EvidenceFacts,
    TASK_TESTERS_CHANGED, TESTING_SETTINGS_CHANGED, TEST_REPORT_ERASED, TEST_REPORT_LINKED,
    TEST_REPORT_SUBMITTED,
};

/// Erased with a deleted room's content (`room_delete::erase_if_due`), in this order, before the core tables. The room's Testing (TESTING.md, section 9.5; issue 976, step 108): each item, piece of evidence, evidence file and link names a
/// report, and a report, a link and a tester name a task, so they go before the reports, and the reports before the
/// tasks. The switch names who last changed it, by ID.
pub(super) const ERASED: &[&str] = &[
    "qa_report_task",
    "qa_report_file",
    "qa_report_evidence",
    "qa_report_item",
    "qa_report",
    "task_tester",
    "testing_setting",
];

/// The newest releases a task's versions are read from. A release named by ID is read whatever its age.
const RELEASES_READ: i64 = 500;
/// A page of reports or of the Testing page, when the caller names none.
const PAGE: i64 = 50;
/// The largest page a caller may ask for.
const MAX_PAGE: i64 = 100;
/// The tasks the Testing page looks at in one request, whatever its filter.
const MAX_EXAMINED: usize = 200;
/// A UTC day, in milliseconds.
const DAY_MS: i64 = 86_400_000;

pub(super) fn report_not_found() -> ApiError {
    ApiError::api(404, "report_not_found")
}

/// A refusal from core as its stable code.
fn refused(error: TestingError) -> ApiError {
    match error {
        TestingError::Off => ApiError::api(409, "testing_off"),
        TestingError::InvalidArgument(_) => ApiError::invalid_argument(),
        TestingError::InvalidTransition => ApiError::from_core(&CoreError::InvalidTransition),
        TestingError::VersionConflict => ApiError::from_core(&CoreError::VersionConflict),
        TestingError::VersionUnknown => ApiError::api(409, "version_unknown"),
        TestingError::VersionNotViewable => ApiError::api(403, "version_not_viewable"),
        TestingError::Inconsistent => ApiError::api(422, "report_inconsistent"),
        TestingError::Limit => ApiError::api(429, "report_limit"),
        TestingError::FileNotFound => super::downloads::file_not_found(),
        TestingError::FileNotAvailable => ApiError::api(409, "file_not_available"),
        TestingError::FilesFull => ApiError::limit_exceeded(),
    }
}

/// The switch, the room's Testing page and erasure are people's: an agent credential is refused before anything else.
pub(super) fn person_only(caller: &Caller) -> R<()> {
    if caller.kind == PrincipalKind::Person {
        Ok(())
    } else {
        Err(ApiError::api(403, "person_only"))
    }
}

/// Whether the room has Testing on. A room nobody switched has it off (section 2).
pub(super) fn enabled(sql: &SqlStorage) -> R<bool> {
    Ok(rows(sql, "SELECT enabled FROM testing_setting", vec![])?
        .first()
        .is_some_and(|row| int(&row["enabled"]) == 1))
}

/// Whether anyone ever switched the room's Testing, on or off: until then a task carries no testing summary.
fn ever_switched(sql: &SqlStorage) -> R<bool> {
    Ok(!rows(sql, "SELECT singleton FROM testing_setting", vec![])?.is_empty())
}

/// An optional string: absent or null is none, anything but a string refused.
fn string(body: &Value, name: &str) -> R<Option<String>> {
    match body.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.clone())),
        Some(_) => Err(ApiError::invalid_argument()),
    }
}

/// An optional list of strings: absent is empty.
fn strings(body: &Value, name: &str) -> R<Vec<String>> {
    match body.get(name) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| item.as_str().map(str::to_string))
            .collect::<Option<Vec<String>>>()
            .ok_or_else(ApiError::invalid_argument),
        Some(_) => Err(ApiError::invalid_argument()),
    }
}

/// A task's acceptance criteria as a report copies them: absent or blank is none, stored as NULL (ruling 76).
fn criteria_of(task: &Task) -> Option<&str> {
    task.acceptance_criteria
        .as_deref()
        .filter(|c| !c.trim().is_empty())
}

/// The principals named tester on a task, sorted.
fn testers_of(sql: &SqlStorage, task_id: &str) -> R<Vec<String>> {
    Ok(rows(
        sql,
        "SELECT principal_id FROM task_tester WHERE task_id = ? ORDER BY principal_id",
        vec![task_id.into()],
    )?
    .iter()
    .filter_map(|row| text(&row["principal_id"]))
    .collect())
}

/// Whether the caller is a named tester on the task now: a row naming them, and a current place in the room
/// (`may_be_tester`, from current state at every read and report).
fn is_named_tester(sql: &SqlStorage, caller: &Caller, task_id: &str) -> R<bool> {
    if !may_be_tester(caller.role) {
        return Ok(false);
    }
    Ok(!rows(
        sql,
        "SELECT principal_id FROM task_tester WHERE task_id = ? AND principal_id = ?",
        vec![task_id.into(), caller.id.as_str().into()],
    )?
    .is_empty())
}

/// A task the caller may read the reports of, or `task_not_found`, as for any task they can't see.
pub(super) fn readable_task(sql: &SqlStorage, caller: &Caller, task_id: &str) -> R<(Task, bool)> {
    let task = load_task(sql, task_id)?.ok_or_else(ApiError::task_not_found)?;
    let named = is_named_tester(sql, caller, task_id)?;
    if !may_read_reports(caller, &task, named) {
        return Err(ApiError::task_not_found());
    }
    Ok((task, named))
}

/// Deletes a leaver's tester rows, in the departure's transaction (TESTING.md section 9.5, "T4 must"): a named tester who
/// comes back isn't named again, and nobody reads a task through a row left behind.
pub(super) fn on_departure(sql: &SqlStorage, principal: &str, now: i64) -> R<()> {
    exec(
        sql,
        "DELETE FROM task_tester WHERE principal_id = ?",
        vec![principal.into()],
    )?;
    // The evidence files they uploaded that no report holds go with them, removed and purged by the system (the
    // security review of PR 1345), so nothing they left holds the room's space.
    let theirs = rows(
        sql,
        "SELECT f.asset_id FROM qa_report_file f JOIN stored_object o ON o.id = f.asset_id
           WHERE f.report_id IS NULL AND o.uploaded_by = ? AND o.state NOT IN ('removed', 'uploading')",
        vec![principal.into()],
    )?;
    for row in &theirs {
        remove_by_system(sql, row["asset_id"].as_str().unwrap_or_default(), now)?;
    }
    Ok(())
}

// ---- What the room knows of a task's versions ----

/// One of the room's releases, as read once for every task a request looks at.
struct RawRelease {
    id: String,
    commit: String,
    task_id: Option<String>,
    preview: bool,
    reached: bool,
    build_id: Option<String>,
    /// The preview a production release was made from: its ID, task and commit.
    parent: Option<(String, Option<String>, String)>,
}

/// The room's releases and merges, read once a request (TESTING.md section 5): at most [`RELEASES_READ`] of the newest
/// releases and the one named, newest first; each task's merge commit; and which merges the job found in which preview.
/// A release contains a task's change when it was made for the task, its commit is the task's merge, or the job found the
/// merge in it (`preview_merge_check`, as `getPreview`'s merges are read); a production release made from a preview
/// contains what that preview does.
struct RoomVersions {
    releases: Vec<RawRelease>,
    merges: std::collections::HashMap<String, String>,
    found: std::collections::HashSet<(String, String, String)>,
}

impl RoomVersions {
    fn read(sql: &SqlStorage, named: Option<&str>) -> R<RoomVersions> {
        let chosen = format!(
            "(SELECT id FROM release WHERE seq IN (SELECT seq FROM release ORDER BY seq DESC LIMIT {RELEASES_READ}) OR id = ?1)"
        );
        let named_value = opt(&named.map(str::to_string));
        let releases = rows(
            sql,
            &format!(
                "SELECT r.id, r.commit_sha, r.task_id, r.state, r.served_at, b.build_id,
                   EXISTS (SELECT 1 FROM release_environment e WHERE e.release_id = r.id AND e.environment = 'preview') AS preview,
                   p.id AS parent_id, p.task_id AS parent_task, p.commit_sha AS parent_commit
                 FROM release r LEFT JOIN release_build b ON b.release_id = r.id
                   LEFT JOIN release_from_preview f ON f.release_id = r.id LEFT JOIN release p ON p.id = f.preview_release_id
                 WHERE r.id IN {chosen} ORDER BY r.seq DESC"
            ),
            vec![named_value.clone()],
        )?
        .iter()
        .filter_map(|row| {
            let preview = int(&row["preview"]) == 1;
            let state = row["state"].as_str().unwrap_or_default();
            let ever_served = !row["served_at"].is_null();
            Some(RawRelease {
                id: text(&row["id"])?,
                commit: text(&row["commit_sha"])?,
                task_id: text(&row["task_id"]),
                preview,
                // A preview that reached `served`; a production release that was or is live.
                reached: if preview {
                    state == "served" || ever_served
                } else {
                    matches!(state, "live" | "served") || ever_served
                },
                build_id: text(&row["build_id"]),
                parent: match (text(&row["parent_id"]), text(&row["parent_commit"])) {
                    (Some(id), Some(commit)) => Some((id, text(&row["parent_task"]), commit)),
                    _ => None,
                },
            })
        })
        .collect();
        let merges = rows(
            sql,
            "SELECT task_id, merge_sha FROM task_change WHERE merge_state = 'succeeded' AND merge_sha IS NOT NULL",
            vec![],
        )?
        .iter()
        .filter_map(|row| Some((text(&row["task_id"])?, text(&row["merge_sha"])?)))
        .collect();
        let found = rows(
            sql,
            &format!(
                "SELECT release_id, task_id, merge_sha FROM preview_merge_check WHERE contains = 1 AND (release_id IN {chosen}
                   OR release_id IN (SELECT preview_release_id FROM release_from_preview WHERE release_id IN {chosen}))"
            ),
            vec![named_value],
        )?
        .iter()
        .filter_map(|row| Some((text(&row["release_id"])?, text(&row["task_id"])?, text(&row["merge_sha"])?)))
        .collect();
        Ok(RoomVersions {
            releases,
            merges,
            found,
        })
    }

    /// Whether one release (by its ID, task and commit) contains the task's change.
    fn holds(
        &self,
        id: &str,
        made_for: Option<&str>,
        commit: &str,
        task: &str,
        merge: Option<&str>,
    ) -> bool {
        made_for == Some(task)
            || merge == Some(commit)
            || merge.is_some_and(|m| {
                self.found
                    .contains(&(id.to_string(), task.to_string(), m.to_string()))
            })
    }

    /// Everything the room records of one task's versions.
    fn of_task(&self, sql: &SqlStorage, task_id: &str) -> R<TaskVersions> {
        let submissions = rows(
            sql,
            "SELECT submission_no, commit_sha FROM submission WHERE task_id = ? ORDER BY submission_no",
            vec![task_id.into()],
        )?
        .iter()
        .filter_map(|row| {
            let no = u32::try_from(int(&row["submission_no"])).ok()?;
            Some((no, text(&row["commit_sha"])))
        })
        .collect();
        let merge = self.merges.get(task_id).cloned();
        let releases = self
            .releases
            .iter()
            .map(|r| KnownRelease {
                id: r.id.clone(),
                kind: if r.preview {
                    ReleaseKind::Preview
                } else {
                    ReleaseKind::Production
                },
                reached: r.reached,
                build_id: r.build_id.clone(),
                commit_sha: r.commit.clone(),
                contains_task: self.holds(
                    &r.id,
                    r.task_id.as_deref(),
                    &r.commit,
                    task_id,
                    merge.as_deref(),
                ) || r.parent.as_ref().is_some_and(|(id, made_for, commit)| {
                    self.holds(id, made_for.as_deref(), commit, task_id, merge.as_deref())
                }),
            })
            .collect();
        Ok(TaskVersions {
            submissions,
            merge_sha: merge,
            releases,
        })
    }
}

/// Everything the room records of a task's versions (section 5).
pub(super) fn task_versions(
    sql: &SqlStorage,
    task_id: &str,
    named: Option<&str>,
) -> R<TaskVersions> {
    RoomVersions::read(sql, named)?.of_task(sql, task_id)
}

// ---- Reads ----

/// A stored report as core's status reads it.
fn recorded(row: &Value) -> Option<RecordedReport> {
    Some(RecordedReport {
        overall: Overall::from_name(row["overall"].as_str()?)?,
        build_id: text(&row["build_id"]),
        commit_sha: text(&row["commit_sha"]),
        kind: TargetKind::from_name(row["target_kind"].as_str()?)?,
        submission_no: row["submission_no"]
            .as_i64()
            .and_then(|n| u32::try_from(n).ok()),
        criteria_sha256: text(&row["criteria_sha256"])?,
    })
}

/// A task's testing status, worked out now and never stored, from its newest report on its current target with its current
/// criteria; the report that status comes from (for `stale`, the newest); and how many reports it has.
fn status_of(
    sql: &SqlStorage,
    task: &Task,
    room: &RoomVersions,
) -> R<(TestingStatus, Option<String>, usize)> {
    let found = rows(
        sql,
        "SELECT id, overall, build_id, commit_sha, target_kind, submission_no, criteria_sha256 FROM qa_report
           WHERE task_id = ? ORDER BY rowid DESC",
        vec![task.id.as_str().into()],
    )?;
    let reports: Vec<(String, RecordedReport)> = found
        .iter()
        .filter_map(|row| Some((text(&row["id"])?, recorded(row)?)))
        .collect();
    let current = current_target(&room.of_task(sql, &task.id)?);
    let hash = criteria_sha256(criteria_of(task));
    let all: Vec<RecordedReport> = reports.iter().map(|(_, r)| r.clone()).collect();
    let status = derived_status(&all, &current, &hash);
    let from = match status {
        TestingStatus::Untested => None,
        TestingStatus::Stale => reports.first().map(|(id, _)| id.clone()),
        _ => reports
            .iter()
            .find(|(_, r)| derived_status(std::slice::from_ref(r), &current, &hash) == status)
            .map(|(id, _)| id.clone()),
    };
    Ok((status, from, reports.len()))
}

/// The contract's `TaskTestingSummary` from a worked-out status, with the task's named testers. It gates nothing.
pub(super) fn summary_json(
    sql: &SqlStorage,
    task: &Task,
    (status, from, count): (TestingStatus, Option<String>, usize),
) -> R<Value> {
    Ok(json!({
        "status": status.name(),
        "report_id": from,
        "reports": count,
        "tester_ids": testers_of(sql, &task.id)?,
    }))
}

/// A task's testing summary, for one task's read.
pub(super) fn summary(sql: &SqlStorage, task: &Task) -> R<Value> {
    let room = RoomVersions::read(sql, None)?;
    summary_json(sql, task, status_of(sql, task, &room)?)
}

/// Adds `testing` to a task's read (`getTask`), while the room has ever switched Testing, for anyone the read already let
/// see the task. `oversight` is an organization admin's read-only oversight of its agent (decision 7; TESTING.md section 9.5):
/// it comes with its oversight caller and is decided by `can_see_task` alone, never through a tester row.
pub(super) fn with_task(
    sql: &SqlStorage,
    caller: &Caller,
    oversight: bool,
    mut read: Value,
) -> R<Value> {
    if !ever_switched(sql)? {
        return Ok(read);
    }
    let Some(id) = read["task"]["id"].as_str().map(str::to_string) else {
        return Ok(read);
    };
    if let Some(task) = load_task(sql, &id)? {
        // Never through a tester row: the read was already decided, and this only reports on it.
        if can_see_task(caller, &task) || (!oversight && is_named_tester(sql, caller, &id)?) {
            read["testing"] = summary(sql, &task)?;
        }
    }
    Ok(read)
}

/// Whether the caller reads this task only as a named tester: it exists, they can't otherwise see it, and they're named.
pub(super) fn reads_only_as_tester(sql: &SqlStorage, caller: &Caller, task_id: &str) -> R<bool> {
    let Some(task) = load_task(sql, task_id)? else {
        return Ok(false);
    };
    Ok(!can_see_task(caller, &task) && is_named_tester(sql, caller, task_id)?)
}

/// A task as a named tester reads it (section 3: naming a tester lets them read that task, and nothing else): the task, the
/// numbers and commits of its submissions so a version can be named, and its testing summary. Never its thread, notes,
/// artifacts, files, change or history.
pub(super) fn tester_task_read(sql: &SqlStorage, who: &Participant, task_id: &str) -> R<Value> {
    let (task, _) = readable_task(sql, &who.caller, task_id)?;
    let submissions: Vec<Value> = rows(
        sql,
        "SELECT submission_no, commit_sha, created_at FROM submission WHERE task_id = ? ORDER BY submission_no",
        vec![task_id.into()],
    )?
    .iter()
    .map(|row| json!({ "submission_no": row["submission_no"], "commit_sha": row["commit_sha"], "created_at": row["created_at"] }))
    .collect();
    let mut task_read = task_json_in(sql, &task)?;
    task_read["archived_at"] = json!(super::task_archive::archived_at(sql, &task.id)?);
    Ok(json!({
        "task": task_read, "submissions": submissions, "artifacts": [], "files": [], "messages": [], "history": [],
        "visible": { "submissions": "own", "conversation": false },
        "testing": summary(sql, &task)?,
    }))
}

/// One stored report as the contract's `TestReport`, for this reader. Linked tasks show only when they may read them.
/// `oversight` is an organization admin's read-only oversight of its agent, which gets the report's files narrowed to name
/// and status (decision 58).
pub(super) fn report_json(
    sql: &SqlStorage,
    who: &Participant,
    task: &Task,
    row: &Value,
    oversight: bool,
) -> R<Value> {
    let id = row["id"].as_str().unwrap_or_default();
    let results: Vec<Value> = rows(
        sql,
        "SELECT item_no, item_sha256, result, note FROM qa_report_item WHERE report_id = ? ORDER BY item_no",
        vec![id.into()],
    )?
    .iter()
    .map(|item| json!({ "item_no": item["item_no"], "item_sha256": item["item_sha256"], "result": item["result"], "note": item["note"] }))
    .collect();
    let links: Vec<Value> = rows(
        sql,
        "SELECT link FROM qa_report_evidence WHERE report_id = ? AND link IS NOT NULL ORDER BY seq",
        vec![id.into()],
    )?
    .iter()
    .map(|row| row["link"].clone())
    .collect();
    let mut linked = Vec::new();
    for link in rows(
        sql,
        "SELECT task_id, relation FROM qa_report_task WHERE report_id = ? ORDER BY linked_at, task_id",
        vec![id.into()],
    )? {
        let Some(linked_id) = text(&link["task_id"]) else {
            continue;
        };
        if load_task(sql, &linked_id)?.is_some_and(|t| can_see_task(&who.caller, &t)) {
            linked.push(json!({ "task_id": linked_id, "relation": link["relation"] }));
        }
    }
    let reporter = row["reporter_id"].as_str().unwrap_or_default();
    let reporter_org = store::principal_org(sql, reporter)?;
    let changed =
        criteria_sha256(criteria_of(task)) != row["criteria_sha256"].as_str().unwrap_or_default();
    Ok(json!({
        "id": id, "task_id": row["task_id"], "task_version": row["task_version"],
        "criteria": row["criteria_text"], "criteria_sha256": row["criteria_sha256"], "criteria_changed": changed,
        "results": results, "reporter_id": reporter, "by_assignee": int(&row["by_assignee"]) == 1,
        "method": row["method"], "tool_label": row["tool_label"], "run_link": row["run_link"], "overall": row["overall"],
        "target": {
            "kind": row["target_kind"], "release_id": row["release_id"], "build_id": row["build_id"],
            "commit_sha": row["commit_sha"], "commit_match": row["commit_match"], "submission_no": row["submission_no"],
        },
        "notes": row["notes"], "links": links, "files": if oversight { overseen_files(sql, &who.caller, id)? } else { report_files(sql, &who.caller, id)? }, "linked_tasks": linked,
        "from": reporter, "external": reporter_org.as_deref() != Some(who.org.as_str()),
        "created_at": row["created_at"], "erased": !row["erased_at"].is_null(),
    }))
}

/// A report of this task, or `report_not_found`: an unknown ID and one on another task answer alike.
pub(super) fn report_row(sql: &SqlStorage, task_id: &str, report_id: &str) -> R<Value> {
    if !is_report_id(report_id) {
        return Err(report_not_found());
    }
    rows(
        sql,
        "SELECT * FROM qa_report WHERE id = ? AND task_id = ?",
        vec![report_id.into(), task_id.into()],
    )?
    .into_iter()
    .next()
    .ok_or_else(report_not_found)
}

/// A page size from the query: [`PAGE`] when absent, 1 to [`MAX_PAGE`].
pub(super) fn page_limit(url: &Url) -> R<i64> {
    match query_int(url, "limit")? {
        None => Ok(PAGE),
        Some(n) if (1..=MAX_PAGE).contains(&n) => Ok(n),
        Some(_) => Err(ApiError::invalid_argument()),
    }
}

/// `getTestingSettings`: the switch, for any person in the room. `policy_version` only to those who may change it.
pub(super) fn read_settings(sql: &SqlStorage, caller: &Caller) -> R<Value> {
    person_only(caller)?;
    let change = may_switch_testing(caller);
    let mut answer = json!({ "enabled": enabled(sql)?, "can": { "change": change } });
    if change {
        answer["policy_version"] =
            json!(rows(sql, "SELECT policy_version FROM workspace", vec![])?
                .first()
                .map_or(0, |row| int(&row["policy_version"])));
    }
    Ok(answer)
}

/// `listTaskTestReports`: a task's reports, newest first, with its status, for whoever may read its reports now.
pub(super) fn read_task_reports(
    sql: &SqlStorage,
    who: &Participant,
    task_id: &str,
    url: &Url,
) -> R<Value> {
    let (task, _) = readable_task(sql, &who.caller, task_id)?;
    let limit = page_limit(url)?;
    let before = query_int(url, "before")?.unwrap_or(i64::MAX);
    let found = rows(
        sql,
        "SELECT rowid AS at, * FROM qa_report WHERE task_id = ? AND rowid < ? ORDER BY rowid DESC LIMIT ?",
        vec![task_id.into(), before.into(), (limit + 1).into()],
    )?;
    let more = found.len() > usize::try_from(limit).unwrap_or(usize::MAX);
    let shown: Vec<&Value> = found
        .iter()
        .take(usize::try_from(limit).unwrap_or(0))
        .collect();
    let reports = shown
        .iter()
        .map(|row| report_json(sql, who, &task, row, false))
        .collect::<R<Vec<_>>>()?;
    let mut answer = json!({ "status": summary(sql, &task)?, "reports": reports });
    if more {
        if let Some(last) = shown.last() {
            answer["next_before"] = last["at"].clone();
        }
    }
    Ok(answer)
}

/// `getTestReport`: one report, for whoever may read its task's reports now; anyone else, and an ID that isn't this task's,
/// gets `report_not_found`.
pub(super) fn read_report(
    sql: &SqlStorage,
    who: &Participant,
    task_id: &str,
    report_id: &str,
) -> R<Value> {
    let (task, _) = readable_task(sql, &who.caller, task_id).map_err(|_| report_not_found())?;
    report_json(
        sql,
        who,
        &task,
        &report_row(sql, task_id, report_id)?,
        false,
    )
}

/// `listTestReports`: the room's Testing page, people only. One row a task with reports the caller may read now, newest
/// report first, with its derived status; `status` narrows to one. Paged by the task's newest report's place, which no other
/// task shares. Its cost is bounded: the room's releases and merges are read once a request, the status filter applies
/// before a row's testers, latest report and key are read, and at most [`MAX_EXAMINED`] tasks are looked at a request.
/// Past that a short page carries `next_before` from the last task looked at, so the reader goes on from there.
pub(super) fn read_room_page(sql: &SqlStorage, who: &Participant, url: &Url) -> R<Value> {
    person_only(&who.caller)?;
    let wanted = match query_str(url, "status") {
        None => None,
        Some(name) => Some(TestingStatus::from_name(&name).ok_or_else(ApiError::invalid_argument)?),
    };
    let limit = usize::try_from(page_limit(url)?).unwrap_or(0);
    let before = query_int(url, "before")?.unwrap_or(i64::MAX);
    let found = rows(
        sql,
        &format!("SELECT task_id, count(*) AS n, max(rowid) AS at FROM qa_report GROUP BY task_id HAVING max(rowid) < ? ORDER BY at DESC LIMIT {}", MAX_EXAMINED + 1),
        vec![before.into()],
    )?;
    let room = RoomVersions::read(sql, None)?;
    let mut tasks = Vec::new();
    let mut next = None;
    for (examined, row) in found.iter().enumerate() {
        if tasks.len() == limit || examined == MAX_EXAMINED {
            // More may follow: from the last row shown, or the last task looked at.
            next = Some(if tasks.len() == limit {
                tasks
                    .last()
                    .map(|(at, _): &(Value, Value)| at.clone())
                    .unwrap_or(Value::Null)
            } else {
                found[examined - 1]["at"].clone()
            });
            break;
        }
        let Some(task_id) = text(&row["task_id"]) else {
            continue;
        };
        let Some(task) = load_task(sql, &task_id)? else {
            continue;
        };
        let named = is_named_tester(sql, &who.caller, &task_id)?;
        if !may_read_reports(&who.caller, &task, named) {
            continue;
        }
        let status = status_of(sql, &task, &room)?;
        if wanted.is_some_and(|w| status.0 != w) {
            continue;
        }
        let latest = rows(
            sql,
            "SELECT id, reporter_id, created_at FROM qa_report WHERE rowid = ?",
            vec![row["at"].as_i64().unwrap_or_default().into()],
        )?;
        let latest = latest.first();
        let read = task_json_in(sql, &task)?;
        tasks.push((
            row["at"].clone(),
            json!({
                "task_id": task_id, "key": read["key"], "title": task.title, "reports": row["n"],
                "latest_report_id": latest.map_or(Value::Null, |l| l["id"].clone()),
                "latest_reporter_id": latest.map_or(Value::Null, |l| l["reporter_id"].clone()),
                "latest_at": latest.map_or(Value::Null, |l| l["created_at"].clone()),
                "testing": summary_json(sql, &task, status)?,
            }),
        ));
    }
    let mut answer = json!({
        "enabled": enabled(sql)?,
        "tasks": tasks.iter().map(|(_, t)| t.clone()).collect::<Vec<_>>(),
    });
    if let Some(at) = next.filter(|at| !at.is_null()) {
        answer["next_before"] = at;
    }
    Ok(answer)
}

// ---- Commands ----

/// `setTestingSettings`: the room's switch, for its owner or a human admin, as a person (Cycles' rule, `ManageRoom`). It
/// moves the policy version with an access-log row and records `testing.settings_changed`, notifying nobody. Saving what's
/// there changes nothing. Turning it off deletes nothing.
pub(super) fn handle_switch(sql: &SqlStorage, caller: &Caller, body: &Value, now: i64) -> R<Value> {
    person_only(caller)?;
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageRoom))?;
    if !may_switch_testing(caller) {
        return Err(ApiError::not_allowed());
    }
    only_keys(body, crate::closed_bodies::SET_TESTING_SETTINGS)?;
    require_policy_version(sql, body)?;
    let on = body
        .get("enabled")
        .and_then(Value::as_bool)
        .ok_or_else(ApiError::invalid_argument)?;
    let prior = enabled(sql)?;
    if prior != on {
        exec(sql, "INSERT INTO testing_setting (singleton, enabled, changed_by, changed_at) VALUES (1, ?, ?, ?)
            ON CONFLICT (singleton) DO UPDATE SET enabled = excluded.enabled, changed_by = excluded.changed_by, changed_at = excluded.changed_at",
            vec![flag(on), caller.id.as_str().into(), now.into()])?;
        audit(
            sql,
            caller,
            TESTING_SETTINGS_CHANGED,
            "workspace",
            Some(json!({ "testing": prior }).to_string()),
            Some(json!({ "testing": on }).to_string()),
            now,
        )?;
        record_event(
            sql,
            TESTING_SETTINGS_CHANGED,
            &caller.id,
            None,
            &Transition::NONE,
            Vec::<String>::new(),
            now,
        )?;
    }
    read_settings(sql, caller)
}

/// Whether the caller may still set the task's testers, asked again before a stored answer is replayed.
pub(super) fn recheck_testers(sql: &SqlStorage, caller: &Caller, task_id: &str) -> R<()> {
    let task = load_task(sql, task_id)?.ok_or_else(ApiError::task_not_found)?;
    ApiError::from_verdict(authorize_set_testers(caller, &task))
}

/// `setTaskTesters`: the whole list at once, at the task's `version`, by whoever may set its reviewer. In order: who, then
/// `testing_off`, then the version, then a canceled task and the list. A change moves the task's version and records
/// `task.testers_changed`, IDs only, notifying nobody; the same list in any order changes nothing.
pub(super) fn handle_set_testers(
    sql: &SqlStorage,
    who: &Participant,
    task_id: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    let caller = &who.caller;
    recheck_testers(sql, caller, task_id)?;
    only_keys(body, crate::closed_bodies::SET_TASK_TESTERS)?;
    if !enabled(sql)? {
        return Err(refused(TestingError::Off));
    }
    let task = load_task(sql, task_id)?.ok_or_else(ApiError::task_not_found)?;
    let version = body
        .get("version")
        .and_then(Value::as_u64)
        .ok_or_else(ApiError::invalid_argument)?;
    if version != task.version {
        return Err(refused(TestingError::VersionConflict));
    }
    let asked = match body.get("testers") {
        Some(Value::Array(_)) => strings(body, "testers")?,
        _ => return Err(ApiError::invalid_argument()),
    };
    let mut current: Vec<(String, bool)> = Vec::new();
    for id in &asked {
        let place = participant(sql, id)?;
        let role = place.map_or(Role::None, |(_, role)| parse_role(&role));
        current.push((id.clone(), may_be_tester(role)));
    }
    let list = check_testers(true, task.status == TaskStatus::Canceled, &asked, |id| {
        current.iter().any(|(c, ok)| c == id && *ok)
    })
    .map_err(refused)?;
    let held = testers_of(sql, task_id)?;
    if held != list {
        // Those no longer named go; those kept keep who named them and when.
        for gone in held.iter().filter(|h| !list.contains(h)) {
            exec(
                sql,
                "DELETE FROM task_tester WHERE task_id = ? AND principal_id = ?",
                vec![task_id.into(), gone.as_str().into()],
            )?;
        }
        for tester in &list {
            exec(
                sql,
                "INSERT OR IGNORE INTO task_tester (task_id, principal_id, named_by, named_at) VALUES (?, ?, ?, ?)",
                vec![task_id.into(), tester.as_str().into(), caller.id.as_str().into(), now.into()],
            )?;
        }
        exec(
            sql,
            "UPDATE task SET version = version + 1, updated_at = ? WHERE id = ?",
            vec![now.into(), task_id.into()],
        )?;
        store::record_event(
            sql,
            TASK_TESTERS_CHANGED,
            &caller.id,
            Some(task_id),
            &Transition {
                task_version: Some(task.version + 1),
                ..Transition::NONE
            },
            Vec::<String>::new(),
            now,
        )?;
        // A tester taken off who may no longer report loses the evidence files they hadn't filed yet (slice T5).
        sweep_unbound(sql, &caller.id, kind_name(caller), None, Some(task_id), now)?;
    }
    let read = queries::get_task(sql, who, task_id, false)?;
    with_task(sql, caller, false, read)
}

/// Whether the caller may still read the task's reports, asked again before a stored report is replayed to them.
pub(super) fn recheck_read(sql: &SqlStorage, caller: &Caller, task_id: &str) -> R<()> {
    readable_task(sql, caller, task_id).map(|_| ())
}

/// The same for a link or an erasure: erasure is a person's, so an agent credential is told so first.
pub(super) fn recheck_report(
    sql: &SqlStorage,
    caller: &Caller,
    task_id: &str,
    erase: bool,
) -> R<()> {
    if erase {
        person_only(caller)?;
    }
    // Someone who may not read the tested task can't read its reports, so they're told the report doesn't exist.
    recheck_read(sql, caller, task_id).map_err(|_| report_not_found())
}

/// The report's target as the body names it: exactly the field its kind takes.
fn target_of(body: &Value) -> R<TargetInput> {
    let target = body.get("target").ok_or_else(ApiError::invalid_argument)?;
    let object = target.as_object().ok_or_else(ApiError::invalid_argument)?;
    let kind = target
        .get("kind")
        .and_then(Value::as_str)
        .and_then(TargetKind::from_name)
        .ok_or_else(ApiError::invalid_argument)?;
    let takes = match kind {
        TargetKind::Preview | TargetKind::Release => "release_id",
        TargetKind::Commit => "commit_sha",
        TargetKind::Submission => "submission_no",
    };
    if object.keys().any(|k| k != "kind" && k != takes) {
        return Err(ApiError::invalid_argument());
    }
    let id = || {
        target
            .get(takes)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.len() <= 128)
            .map(str::to_string)
            .ok_or_else(ApiError::invalid_argument)
    };
    Ok(match kind {
        TargetKind::Preview => TargetInput::Preview { release_id: id()? },
        TargetKind::Release => TargetInput::Release { release_id: id()? },
        TargetKind::Commit => TargetInput::Commit { sha: id()? },
        TargetKind::Submission => TargetInput::Submission {
            no: target
                .get(takes)
                .and_then(Value::as_i64)
                .ok_or_else(ApiError::invalid_argument)?,
        },
    })
}

/// The report's fields as the body sends them. Shape only: core decides the rest.
fn input_of(body: &Value) -> R<ReportInput> {
    let task_version = body
        .get("task_version")
        .and_then(Value::as_i64)
        .ok_or_else(ApiError::invalid_argument)?;
    let results = match body.get("results") {
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| {
                let object = item.as_object().ok_or_else(ApiError::invalid_argument)?;
                if object
                    .keys()
                    .any(|k| !["item_no", "result", "note"].contains(&k.as_str()))
                {
                    return Err(ApiError::invalid_argument());
                }
                Ok(ItemInput {
                    item_no: item
                        .get("item_no")
                        .and_then(Value::as_i64)
                        .ok_or_else(ApiError::invalid_argument)?,
                    result: string(item, "result")?.ok_or_else(ApiError::invalid_argument)?,
                    note: string(item, "note")?,
                })
            })
            .collect::<R<Vec<_>>>()?,
        _ => return Err(ApiError::invalid_argument()),
    };
    Ok(ReportInput {
        task_version,
        results,
        overall: string(body, "overall")?.ok_or_else(ApiError::invalid_argument)?,
        method: string(body, "method")?.ok_or_else(ApiError::invalid_argument)?,
        tool_label: string(body, "tool_label")?,
        run_link: string(body, "run_link")?,
        notes: string(body, "notes")?,
        links: strings(body, "links")?,
        asset_ids: strings(body, "asset_ids")?,
    })
}

const SUBMIT_KEYS: [&str; 10] = [
    "task_version",
    "results",
    "overall",
    "method",
    "tool_label",
    "run_link",
    "target",
    "notes",
    "links",
    "asset_ids",
];

/// `submitTestReport` (sections 3 to 5): who, then core's shape in the contract's order (`testing_off`, the version, a
/// canceled task, each field, `report_inconsistent`), then the target, then the evidence files (`file_not_found`,
/// `file_not_available`, `limit_exceeded`), then `report_limit`, counted here in the transaction.
/// It moves no task state. `test_report.submitted` reaches the task's requester, assignee and reviewer, the reporter aside.
pub(super) fn handle_submit(
    sql: &SqlStorage,
    who: &Participant,
    task_id: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    let caller = &who.caller;
    let task = load_task(sql, task_id)?.ok_or_else(ApiError::task_not_found)?;
    let named = is_named_tester(sql, caller, task_id)?;
    ApiError::from_verdict(authorize_report(caller, &task, named))?;
    only_keys(body, &SUBMIT_KEYS)?;
    let input = input_of(body)?;
    let criteria = criteria_of(&task);
    let facts = ReportFacts {
        testing_on: enabled(sql)?,
        task_version: task.version,
        task_canceled: task.status == TaskStatus::Canceled,
        criteria,
    };
    let checked = check_test_report(&facts, &input).map_err(refused)?;
    let target = target_of(body)?;
    let named_release = match &target {
        TargetInput::Preview { release_id } | TargetInput::Release { release_id } => {
            Some(release_id.as_str())
        }
        _ => None,
    };
    let versions = task_versions(sql, task_id, named_release)?;
    let matched: MatchedTarget = match_target(
        &target,
        &versions,
        may_name_preview(caller, may_view_previews(sql, caller)?),
    )
    .map_err(refused)?;
    let evidence_rows = checked
        .asset_ids
        .iter()
        .map(|id| evidence_row(sql, id))
        .collect::<R<Vec<_>>>()?;
    let evidence: Vec<Option<EvidenceFile<'_>>> = evidence_rows
        .iter()
        .map(|row| row.as_ref().map(evidence_file))
        .collect();
    check_evidence_files(&caller.id, task_id, &evidence).map_err(refused)?;
    let count = |query: &str, values: Vec<V>| -> R<i64> {
        Ok(rows(sql, query, values)?
            .first()
            .map_or(0, |row| int(&row["n"])))
    };
    let day_start = now - now.rem_euclid(DAY_MS);
    check_report_limits(ReportCounts {
        reporter_task_today: count(
            "SELECT count(*) AS n FROM qa_report WHERE reporter_id = ? AND task_id = ? AND created_at >= ?",
            vec![caller.id.as_str().into(), task_id.into(), day_start.into()],
        )?,
        on_task: count(
            "SELECT count(*) AS n FROM qa_report WHERE task_id = ?",
            vec![task_id.into()],
        )?,
        in_room: count("SELECT count(*) AS n FROM qa_report", vec![])?,
    })
    .map_err(refused)?;
    let id = format!("{ID_PREFIX}{}", uuid::Uuid::new_v4().simple());
    let reporter_kind = if caller.kind == PrincipalKind::Person {
        "person"
    } else {
        "agent"
    };
    exec(sql, "INSERT INTO qa_report (id, task_id, task_version, criteria_text, criteria_sha256, reporter_id, reporter_kind, by_assignee,
        method, tool_label, run_link, overall, target_kind, release_id, build_id, commit_sha, commit_match, submission_no, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", vec![
        id.as_str().into(), task_id.into(), (task.version as i64).into(), opt(&criteria.map(str::to_string)),
        checked.criteria_sha256.as_str().into(), caller.id.as_str().into(), reporter_kind.into(), flag(by_assignee(caller, &task)),
        checked.method.name().into(), opt(&checked.tool_label), opt(&checked.run_link), checked.overall.name().into(),
        matched.kind.name().into(), opt(&matched.release_id), opt(&matched.build_id), opt(&matched.commit_sha),
        opt(&matched.commit_match.map(|m| m.name().to_string())),
        matched.submission_no.map_or(V::Null, |n| V::from(i64::from(n))), opt(&checked.notes), now.into(),
    ])?;
    for (item, result, note) in &checked.items {
        exec(sql, "INSERT INTO qa_report_item (report_id, item_no, item_sha256, result, note) VALUES (?, ?, ?, ?, ?)", vec![
            id.as_str().into(), i64::try_from(item.no).unwrap_or_default().into(), item.sha256.as_str().into(),
            result.name().into(), opt(note),
        ])?;
    }
    for (at, link) in checked.links.iter().enumerate() {
        exec(
            sql,
            "INSERT INTO qa_report_evidence (report_id, seq, asset_id, link) VALUES (?, ?, NULL, ?)",
            vec![
                id.as_str().into(),
                i64::try_from(at + 1).unwrap_or_default().into(),
                link.as_str().into(),
            ],
        )?;
    }
    for (at, object) in checked.asset_ids.iter().enumerate() {
        exec(
            sql,
            "INSERT INTO qa_report_evidence (report_id, seq, asset_id, link) VALUES (?, ?, ?, NULL)",
            vec![
                id.as_str().into(),
                i64::try_from(checked.links.len() + at + 1)
                    .unwrap_or_default()
                    .into(),
                object.as_str().into(),
            ],
        )?;
        // Core checked each file unbound in this transaction; a bind that changes no row would be a file held twice.
        let bound = rows(
            sql,
            "UPDATE qa_report_file SET report_id = ? WHERE asset_id = ? AND report_id IS NULL RETURNING asset_id",
            vec![id.as_str().into(), object.as_str().into()],
        )?;
        if bound.len() != 1 {
            return Err(ApiError::internal("evidence file bound twice"));
        }
    }
    let mut parties = vec![task.requester.clone(), task.reviewer.clone()];
    parties.extend(task.assignee.clone());
    parties.sort();
    parties.dedup();
    let mut recipients = Vec::new();
    for party in parties {
        if party != caller.id && participant(sql, &party)?.is_some() {
            recipients.push(party);
        }
    }
    // The requester's delivery of this event is also their `test_report` notification ([`notice_of`]), unless they filed
    // it, since the reporter is never a recipient.
    store::record_event_about(
        sql,
        TEST_REPORT_SUBMITTED,
        &caller.id,
        Some(&id),
        Some(task_id),
        &Transition::NONE,
        recipients,
        now,
    )?;
    report_json(sql, who, &task, &report_row(sql, task_id, &id)?, false)
}

/// The notification a delivery of this event is, if any: a `test_report.submitted` delivered to a person who is its task's
/// requester (TESTING.md section 9.4). Derived as the outbox is sent, as the work-log and payment kinds are, so it needs no
/// row in the room's `outbox_notice`, whose check allows only the first three kinds. It only ever marks a delivery the event
/// already makes, so it tells nobody new.
pub(super) fn notice_of(
    sql: &SqlStorage,
    kind: &str,
    task_id: Option<&str>,
    recipient: &str,
) -> R<Option<&'static str>> {
    if kind != TEST_REPORT_SUBMITTED || recipient.starts_with(crate::AGENT_ID_PREFIX) {
        return Ok(None);
    }
    let Some(task) = task_id.filter(|id| crate::valid_id(id)) else {
        return Ok(None);
    };
    Ok(load_task(sql, task)?
        .filter(|task| task.requester == recipient)
        .map(|_| store::NOTICE_TEST_REPORT))
}

/// Whether a `test_report` notification still shows to this caller, each time they read their list
/// (`notices::check`): the task's requester now, a person, who may read its reports now (`may_see_report_notice`).
pub(super) fn notice_visible(sql: &SqlStorage, caller: &Caller, task: Option<&Task>) -> R<bool> {
    let Some(task) = task else {
        return Ok(false);
    };
    let named = is_named_tester(sql, caller, &task.id)?;
    Ok(may_see_report_notice(caller, task, named))
}

/// Whether the caller may view the room's previews (the preview plan's 5.7, `podster_policy::preview::may_view`): a person
/// with a role of their own here, not through a public claim. Their place was held against the assertion as they were
/// resolved. Whether previews are on now doesn't matter: a report names a build already served.
fn may_view_previews(sql: &SqlStorage, caller: &Caller) -> R<bool> {
    let standing = podster_policy::preview::ViewStanding {
        through_public_claim: super::public_claims::is_public_participant(sql, &caller.id)?,
        place_holds: true,
    };
    Ok(podster_policy::preview::may_view(caller, standing).is_ok())
}

/// The tasks linked to a report now.
fn linked_to(sql: &SqlStorage, report_id: &str) -> R<Vec<String>> {
    Ok(rows(
        sql,
        "SELECT task_id FROM qa_report_task WHERE report_id = ?",
        vec![report_id.into()],
    )?
    .iter()
    .filter_map(|row| text(&row["task_id"]))
    .collect())
}

/// `linkTestReportTask`: the report's reporter links a task they may read now, as a bug (section 7). In order: the tested
/// task and the report readable (`report_not_found`), the reporter (`not_allowed`), the linked task readable (`not_found`),
/// then `testing_off`, then core's link rules. Linking one already linked changes nothing.
pub(super) fn handle_link(
    sql: &SqlStorage,
    who: &Participant,
    task_id: &str,
    report_id: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    let caller = &who.caller;
    let (task, _) = readable_task(sql, caller, task_id).map_err(|_| report_not_found())?;
    let report = report_row(sql, task_id, report_id)?;
    let reporter = report["reporter_id"].as_str().unwrap_or_default();
    if caller.id != reporter {
        return Err(ApiError::not_allowed());
    }
    only_keys(body, &["task_id"])?;
    let linked_id = string(body, "task_id")?.ok_or_else(ApiError::invalid_argument)?;
    require_id(&linked_id)?;
    let linked = load_task(sql, &linked_id)?.ok_or_else(ApiError::task_not_found)?;
    // Both tasks: the tested one above, through its reports' read rule; the linked one by the caller's own sight of it.
    if !may_link(caller, reporter, &linked) {
        return Err(ApiError::task_not_found());
    }
    let new = check_report_link(
        enabled(sql)?,
        task_id,
        &linked_to(sql, report_id)?,
        &linked_id,
    )
    .map_err(refused)?;
    if new {
        exec(sql, "INSERT INTO qa_report_task (report_id, task_id, relation, linked_by, linked_at) VALUES (?, ?, 'bug', ?, ?)", vec![
            report_id.into(), linked_id.as_str().into(), caller.id.as_str().into(), now.into(),
        ])?;
        store::record_event_about(
            sql,
            TEST_REPORT_LINKED,
            &caller.id,
            Some(report_id),
            Some(task_id),
            &Transition::NONE,
            Vec::<String>::new(),
            now,
        )?;
    }
    report_json(
        sql,
        who,
        &task,
        &report_row(sql, task_id, report_id)?,
        false,
    )
}

/// `createTask`'s `from_report`, checked before the task is made: the caller may read the named report now, under its
/// task's read rule, and it's a report on the task `follow_up_of` names; otherwise `report_not_found`, and no task is made.
/// While Testing is off it's `testing_off`, as every link is; a report holding 10 links is `invalid_argument`.
pub(super) fn check_from_report(
    sql: &SqlStorage,
    caller: &Caller,
    body: &Value,
) -> R<Option<String>> {
    let Some(report_id) = string(body, "from_report")? else {
        return Ok(None);
    };
    let tested = string(body, "follow_up_of")?.ok_or_else(report_not_found)?;
    if !crate::valid_id(&tested) {
        return Err(report_not_found());
    }
    readable_task(sql, caller, &tested).map_err(|_| report_not_found())?;
    report_row(sql, &tested, &report_id)?;
    // The new task's ID isn't known yet, and is never the tested task's.
    check_report_link(enabled(sql)?, &tested, &linked_to(sql, &report_id)?, "").map_err(refused)?;
    Ok(Some(report_id))
}

/// Links the follow-up `createTask` just made to its report, in the same transaction.
pub(super) fn link_follow_up(
    sql: &SqlStorage,
    caller: &Caller,
    report_id: &str,
    tested: &str,
    new_task: &str,
    now: i64,
) -> R<()> {
    exec(sql, "INSERT INTO qa_report_task (report_id, task_id, relation, linked_by, linked_at) VALUES (?, ?, 'follow_up', ?, ?)", vec![
        report_id.into(), new_task.into(), caller.id.as_str().into(), now.into(),
    ])?;
    store::record_event_about(
        sql,
        TEST_REPORT_LINKED,
        &caller.id,
        Some(report_id),
        Some(tested),
        &Transition::NONE,
        Vec::<String>::new(),
        now,
    )
}

/// `eraseTestReport` (section 9.5): people only, the reporter, the room's owner or a human admin. Nulls the report's notes,
/// tool label and run link and every item's note, deletes its evidence, removes each of its files as the upload policy
/// removes one (bytes purged, name emptied), and scrubs all of that from every kept answer, in this transaction. Its results, target, reporter and
/// links to tasks stay. Allowed while Testing is off; erasing an erased report changes nothing.
pub(super) fn handle_erase(
    sql: &SqlStorage,
    who: &Participant,
    task_id: &str,
    report_id: &str,
    now: i64,
) -> R<Value> {
    let caller = &who.caller;
    person_only(caller)?;
    let (task, _) = readable_task(sql, caller, task_id).map_err(|_| report_not_found())?;
    let report = report_row(sql, task_id, report_id)?;
    if !may_erase(caller, report["reporter_id"].as_str().unwrap_or_default()) {
        return Err(ApiError::not_allowed());
    }
    if report["erased_at"].is_null() {
        exec(sql, "UPDATE qa_report SET notes = NULL, tool_label = NULL, run_link = NULL, erased_at = ?, erased_by = ? WHERE id = ?", vec![
            now.into(), caller.id.as_str().into(), report_id.into(),
        ])?;
        exec(
            sql,
            "UPDATE qa_report_item SET note = NULL WHERE report_id = ?",
            vec![report_id.into()],
        )?;
        take_off_files(sql, caller, report_id, now)?;
        exec(
            sql,
            "DELETE FROM qa_report_evidence WHERE report_id = ?",
            vec![report_id.into()],
        )?;
        scrub_kept_answers(sql, report_id)?;
        store::record_event_about(
            sql,
            TEST_REPORT_ERASED,
            &caller.id,
            Some(report_id),
            Some(task_id),
            &Transition::NONE,
            Vec::<String>::new(),
            now,
        )?;
    }
    report_json(
        sql,
        who,
        &task,
        &report_row(sql, task_id, report_id)?,
        false,
    )
}

/// Scrubs a report's text from every answer the room keeps for a replay (`idempotency`, 7 days), whoever's key it's kept
/// under: the reporter's submit, a link, an erasure. Each loses its notes, tool label, run link, item notes, links and files,
/// and reads as erased. The rows stay, so a retry still gets its first answer rather than running again. Every answer that
/// is a report names it at `$.id`.
fn scrub_kept_answers(sql: &SqlStorage, report_id: &str) -> R<()> {
    let kept = rows(
        sql,
        "SELECT actor_id, key, response_json FROM idempotency WHERE json_valid(response_json) AND json_extract(response_json, '$.id') = ?",
        vec![report_id.into()],
    )?;
    for row in kept {
        let Some(mut answer) = row["response_json"]
            .as_str()
            .and_then(|t| serde_json::from_str::<Value>(t).ok())
        else {
            continue;
        };
        for field in ["notes", "tool_label", "run_link"] {
            answer[field] = Value::Null;
        }
        answer["links"] = json!([]);
        answer["files"] = json!([]);
        answer["erased"] = json!(true);
        if let Some(items) = answer["results"].as_array_mut() {
            for item in items {
                item["note"] = Value::Null;
            }
        }
        exec(
            sql,
            "UPDATE idempotency SET response_json = ? WHERE actor_id = ? AND key = ?",
            vec![
                answer.to_string().into(),
                row["actor_id"].clone().as_str().unwrap_or_default().into(),
                row["key"].clone().as_str().unwrap_or_default().into(),
            ],
        )?;
    }
    Ok(())
}

// ---------- Evidence files (TESTING.md sections 4 and 9.5; slice T5) ----------
//
// A report's files are the room's ordinary uploads, through the same reservation, quota, scan and download path as every
// other, started by `createUpload` with `report_task_id`. `qa_report_file` names each one as evidence for a report on
// that task from the moment its reservation is made, and its row stays while the room lives, so the file is always
// known as evidence: never listed as an input asset, never linked to a task, seen only by its uploader until a report
// holds it, then by whoever may read that report. As an idea's files are (`ideas`, slice I5).

/// `report_task_id` from a `createUpload` body, if the upload is evidence for a report. Anything but a string is refused.
pub(super) fn upload_report_task(body: &Value) -> R<Option<String>> {
    match body.get("report_task_id") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(id)) => Ok(Some(id.clone())),
        Some(_) => Err(ApiError::invalid_argument()),
    }
}

/// The task a file is evidence for a report on, and the report holding it, if it's a report's evidence file.
pub(super) fn evidence_of_file(
    sql: &SqlStorage,
    object: &str,
) -> R<Option<(String, Option<String>)>> {
    Ok(rows(
        sql,
        "SELECT task_id, report_id FROM qa_report_file WHERE asset_id = ?",
        vec![object.into()],
    )?
    .first()
    .and_then(|row| text(&row["task_id"]).map(|task| (task, text(&row["report_id"])))))
}

/// Whether the caller may upload, or go on uploading, evidence for a report on this task: whoever may report on it now
/// (`authorize_evidence_upload`), while the room has Testing on (`testing_off`, after who is asking) and the task isn't
/// canceled (`invalid_transition`), as a report needs. Asked at `createUpload` and again at the start and end of every
/// attempt to send the bytes, so an upload stops when any of that changes.
pub(super) fn may_upload_evidence(sql: &SqlStorage, caller: &Caller, task_id: &str) -> R<()> {
    let task = load_task(sql, task_id)?.ok_or_else(ApiError::task_not_found)?;
    let named = is_named_tester(sql, caller, task_id)?;
    ApiError::from_verdict(authorize_evidence_upload(caller, &task, named))?;
    if !enabled(sql)? {
        return Err(refused(TestingError::Off));
    }
    if task.status == TaskStatus::Canceled {
        return Err(refused(TestingError::InvalidTransition));
    }
    Ok(())
}

/// Refuses an evidence upload that would take what the uploader holds for a report on this task, and no report holds
/// yet, past 5 files or 100 MB. Files still arriving count until their grant ends; removed, blocked and failed ones don't.
pub(super) fn require_room_for_evidence(
    sql: &SqlStorage,
    uploader: &str,
    task_id: &str,
    size: u64,
    now: i64,
) -> R<()> {
    let held = rows(
        sql,
        "SELECT count(*) AS n, COALESCE(SUM(o.size), 0) AS bytes FROM qa_report_file f JOIN stored_object o ON o.id = f.asset_id
           WHERE f.task_id = ? AND f.report_id IS NULL AND o.uploaded_by = ?
             AND o.state NOT IN ('removed', 'blocked', 'failed') AND (o.state <> 'uploading' OR o.upload_expires_at > ?)",
        vec![task_id.into(), uploader.into(), now.into()],
    )?;
    let row = held.first();
    let count = row.map_or(0, |r| int(&r["n"])).max(0) as usize;
    let bytes = row.map_or(0, |r| int(&r["bytes"])).max(0) as u64;
    check_evidence_room(count, bytes, size).map_err(refused)
}

/// Records the new upload as evidence for a report on the task, in `createUpload`'s transaction.
pub(super) fn record_evidence_upload(sql: &SqlStorage, task_id: &str, object: &str) -> R<()> {
    exec(
        sql,
        "INSERT INTO qa_report_file (asset_id, task_id, report_id) VALUES (?, ?, NULL)",
        vec![object.into(), task_id.into()],
    )
}

/// One file a report names, as the room holds it: `None` for an unknown file or one never uploaded for a report.
fn evidence_row(sql: &SqlStorage, object: &str) -> R<Option<Value>> {
    Ok(rows(
        sql,
        "SELECT o.uploaded_by, o.state, o.size, f.task_id, f.report_id FROM qa_report_file f JOIN stored_object o ON o.id = f.asset_id
           WHERE f.asset_id = ?",
        vec![object.into()],
    )?
    .into_iter()
    .next())
}

/// A row from [`evidence_row`] as core reads it. An unknown state reads as `Failed`, which nothing accepts.
fn evidence_file(row: &Value) -> EvidenceFile<'_> {
    EvidenceFile {
        uploaded_by: row["uploaded_by"].as_str().unwrap_or_default(),
        task_id: row["task_id"].as_str().unwrap_or_default(),
        bound: !row["report_id"].is_null(),
        state: row["state"]
            .as_str()
            .and_then(podster_core::files::ObjectState::from_name)
            .unwrap_or(podster_core::files::ObjectState::Failed),
        size: int(&row["size"]).max(0) as u64,
    }
}

/// How much of an evidence file the caller gets (`evidence_file_view`): once a report holds it, whoever may read that
/// report now; before, its uploader alone. `oversight` is an organization admin's read-only oversight of its agent,
/// which never reads through a tester row; its route narrows what this gives to name and status. `row` needs the file's
/// `uploaded_by`.
pub(super) fn file_view(
    sql: &SqlStorage,
    caller: &Caller,
    row: &Value,
    task_id: &str,
    bound: bool,
    oversight: bool,
) -> R<podster_policy::files::FileView> {
    let Some(task) = load_task(sql, task_id)? else {
        return Ok(podster_policy::files::FileView::Hidden);
    };
    let named_tester = !oversight && is_named_tester(sql, caller, task_id)?;
    Ok(evidence_file_view(
        caller,
        &task,
        EvidenceFacts {
            uploaded_by: row["uploaded_by"].as_str().unwrap_or_default(),
            bound,
            named_tester,
            oversight,
        },
    ))
}

/// A report's files that weren't removed, in the order it named them, each as `getFile` shows it to this reader.
fn report_files(sql: &SqlStorage, caller: &Caller, report_id: &str) -> R<Value> {
    let found = rows(
        sql,
        "SELECT o.id, o.name, o.size, o.sha256, o.media_type, o.state, o.object_key, o.uploaded_by, o.for_task, o.removed_at, o.removed_by
           FROM qa_report_evidence e JOIN stored_object o ON o.id = e.asset_id
           WHERE e.report_id = ? AND e.asset_id IS NOT NULL AND o.state <> 'removed' ORDER BY e.seq",
        vec![report_id.into()],
    )?;
    let mut shown = Vec::new();
    for row in &found {
        if let Some(file) = super::downloads::file_json(sql, caller, row)? {
            shown.push(file);
        }
    }
    Ok(json!(shown))
}

/// A report's files as an organization admin's oversight of its agent gets them (decision 58): name and status only, and
/// no way to the bytes, each only where the agent sees the task, never through a tester row.
pub(super) fn overseen_files(sql: &SqlStorage, caller: &Caller, report_id: &str) -> R<Value> {
    let found = rows(
        sql,
        "SELECT o.id, o.name, o.state, o.uploaded_by, f.task_id, f.report_id
           FROM qa_report_evidence e JOIN stored_object o ON o.id = e.asset_id JOIN qa_report_file f ON f.asset_id = o.id
           WHERE e.report_id = ? AND e.asset_id IS NOT NULL AND o.state <> 'removed' ORDER BY e.seq",
        vec![report_id.into()],
    )?;
    let mut shown = Vec::new();
    for row in &found {
        let task_id = row["task_id"].as_str().unwrap_or_default();
        let view = file_view(sql, caller, row, task_id, !row["report_id"].is_null(), true)?;
        if view.for_oversight() != podster_policy::files::FileView::Hidden {
            shown.push(json!({ "id": row["id"], "name": row["name"], "state": row["state"] }));
        }
    }
    Ok(json!(shown))
}

/// Empties a file's name from the `createUpload` answer kept for a replay, which names it at `$.id`.
fn scrub_upload_answer(sql: &SqlStorage, object: &str) -> R<()> {
    exec(
        sql,
        "UPDATE idempotency SET response_json = json_set(response_json, '$.name', '')
           WHERE json_valid(response_json) AND json_extract(response_json, '$.id') = ?",
        vec![object.into()],
    )
}

/// Forgets the evidence files whose upload never finished and was dropped (`objects::drop_upload`,
/// `objects::drop_uploads_of`, `removal::drop_abandoned`): no `stored_object` row is left, so there's no file to mark as
/// evidence. Each such row goes, and the dropped upload's name is scrubbed from its kept answer, in the dropping
/// transaction. A report only ever holds a file that arrived, so none of these is a report's.
pub(super) fn forget_dropped_files(sql: &SqlStorage) -> R<()> {
    let gone = rows(
        sql,
        "SELECT asset_id FROM qa_report_file f WHERE NOT EXISTS (SELECT 1 FROM stored_object o WHERE o.id = f.asset_id)",
        vec![],
    )?;
    for row in &gone {
        let object = row["asset_id"].as_str().unwrap_or_default();
        scrub_upload_answer(sql, object)?;
        exec(
            sql,
            "DELETE FROM qa_report_file WHERE asset_id = ?",
            vec![object.into()],
        )?;
    }
    Ok(())
}

/// Removes every file an erased report holds, in the erasure's transaction: each one's bytes removed and purged as the
/// upload policy purges, its name emptied, and its name scrubbed from the `createUpload` answer kept for a replay. The
/// row naming it as the report's stays, so it's never read as an input asset.
fn take_off_files(sql: &SqlStorage, caller: &Caller, report_id: &str, now: i64) -> R<()> {
    let found = rows(
        sql,
        "SELECT f.asset_id FROM qa_report_file f JOIN stored_object o ON o.id = f.asset_id WHERE f.report_id = ?",
        vec![report_id.into()],
    )?;
    for row in &found {
        let object = row["asset_id"].as_str().unwrap_or_default();
        super::removal::remove(
            sql,
            &super::removal::Remover {
                id: &caller.id,
                kind: kind_name(caller),
            },
            object,
            now,
        )?;
        after_removed(sql, object)?;
    }
    Ok(())
}

/// What follows removing an evidence file, by whoever removed it: its name is emptied, and scrubbed from the
/// `createUpload` answer kept for a replay and from every kept answer about the report that holds it, which loses that
/// entry of its `files` (the security review of PR 1345). The `qa_report_file` row stays, so it's never an input asset.
pub(super) fn after_removed(sql: &SqlStorage, object: &str) -> R<()> {
    exec(
        sql,
        "UPDATE stored_object SET name = '' WHERE id = ?",
        vec![object.into()],
    )?;
    scrub_upload_answer(sql, object)?;
    if let Some((_, Some(report))) = evidence_of_file(sql, object)? {
        exec(
            sql,
            "UPDATE idempotency SET response_json = json_set(response_json, '$.files',
                 (SELECT json_group_array(json(value)) FROM json_each(response_json, '$.files') WHERE json_extract(value, '$.id') IS NOT ?))
               WHERE json_valid(response_json) AND json_extract(response_json, '$.id') = ? AND json_type(response_json, '$.files') = 'array'",
            vec![object.into(), report.as_str().into()],
        )?;
    }
    Ok(())
}

/// `removeFile` on an evidence file: `authorize_evidence_removal` on the caller's current view, so its uploader may
/// remove it while no report holds it, and only the owner or a human admin once one does.
pub(super) fn authorize_removal(
    sql: &SqlStorage,
    caller: &Caller,
    row: &Value,
    task_id: &str,
    bound: bool,
) -> R<()> {
    let view = file_view(sql, caller, row, task_id, bound, false)?;
    match authorize_evidence_removal(
        caller,
        view,
        row["uploaded_by"].as_str().unwrap_or_default(),
        bound,
    ) {
        Verdict::Allow => Ok(()),
        Verdict::Hidden => Err(super::downloads::file_not_found()),
        other => ApiError::from_verdict(other),
    }
}

/// Removes an evidence file as the system and scrubs it, through the ordinary removal and purge path (an ID-only
/// `object.removed` event and audit entry, actor `podster`).
fn remove_by_system(sql: &SqlStorage, object: &str, now: i64) -> R<()> {
    super::removal::remove(sql, &super::removal::SYSTEM, object, now)?;
    after_removed(sql, object)
}

/// When the system removes this evidence file, read afresh (`unbound_evidence_due`): at once if its task is canceled or
/// gone, or its uploader may no longer report on it, else a week after its upload. `None` once a report holds it.
pub(super) fn unbound_due(sql: &SqlStorage, object: &str, now: i64) -> R<Option<i64>> {
    let Some(row) = rows(
        sql,
        "SELECT o.state, o.uploaded_by, o.created_at, f.task_id, f.report_id FROM qa_report_file f JOIN stored_object o ON o.id = f.asset_id
           WHERE f.asset_id = ?",
        vec![object.into()],
    )?
    .into_iter()
    .next() else {
        return Ok(None);
    };
    let Some(state) = row["state"]
        .as_str()
        .and_then(podster_core::files::ObjectState::from_name)
    else {
        return Ok(None);
    };
    let task_id = row["task_id"].as_str().unwrap_or_default();
    let task = load_task(sql, task_id)?;
    let canceled = task
        .as_ref()
        .is_none_or(|task| task.status == TaskStatus::Canceled);
    let may_report = match &task {
        Some(task) => {
            let uploader = caller_now(sql, row["uploaded_by"].as_str().unwrap_or_default())?;
            let named = is_named_tester(sql, &uploader, task_id)?;
            authorize_evidence_upload(&uploader, task, named) == Verdict::Allow
        }
        None => false,
    };
    Ok(unbound_evidence_due(
        state,
        !row["report_id"].is_null(),
        int(&row["created_at"]),
        canceled,
        may_report,
        now,
    ))
}

/// Removes, at once, the evidence files no report holds that are due now: one uploader's (after their role or access
/// changed) or one task's (after it was canceled or its testers changed). The alarm's sweep is the backstop, for the
/// week's window and a canceled task it didn't reach. Unfinished evidence reservations among them whose uploader may no
/// longer send them (a canceled task, lost report rights) end at once too, recorded as `actor`'s, through the same drop
/// a submission's uploads get when their task stops being accepted, so their space comes back now (ruling 2026-12-23).
/// The stored files go as `podster`, as the alarm removes them (TESTING.md, the T5 row).
pub(super) fn sweep_unbound(
    sql: &SqlStorage,
    actor: &str,
    actor_kind: &str,
    uploader: Option<&str>,
    task_id: Option<&str>,
    now: i64,
) -> R<()> {
    let unfinished = rows(
        sql,
        "SELECT o.* FROM qa_report_file f JOIN stored_object o ON o.id = f.asset_id
           WHERE o.state = 'uploading' AND (?1 IS NULL OR o.uploaded_by = ?1) AND (?2 IS NULL OR f.task_id = ?2)",
        vec![
            opt(&uploader.map(str::to_string)),
            opt(&task_id.map(str::to_string)),
        ],
    )?;
    super::objects::drop_unfinished_no_longer_allowed(sql, actor, actor_kind, &unfinished, now)?;
    remove_unbound_due(sql, uploader, task_id, now)
}

/// Removes, as `podster`, the stored evidence files no report holds that are due now, one uploader's or one task's. Unlike
/// [`sweep_unbound`], it leaves unfinished reservations alone, for a caller that has just dropped them itself.
pub(super) fn remove_unbound_due(
    sql: &SqlStorage,
    uploader: Option<&str>,
    task_id: Option<&str>,
    now: i64,
) -> R<()> {
    let found = rows(
        sql,
        "SELECT f.asset_id FROM qa_report_file f JOIN stored_object o ON o.id = f.asset_id
           WHERE f.report_id IS NULL AND o.state NOT IN ('removed', 'uploading')
             AND (?1 IS NULL OR o.uploaded_by = ?1) AND (?2 IS NULL OR f.task_id = ?2)",
        vec![
            opt(&uploader.map(str::to_string)),
            opt(&task_id.map(str::to_string)),
        ],
    )?;
    for row in &found {
        let object = row["asset_id"].as_str().unwrap_or_default();
        if unbound_due(sql, object, now)?.is_some_and(|due| due <= now) {
            remove_by_system(sql, object, now)?;
        }
    }
    Ok(())
}

/// The alarm's candidates (`removal::due_by_rule`): evidence files no report holds that are due by the room's own rows, a
/// canceled or gone task's at once and any other a week after its upload started (the first `?`, now less
/// `UNBOUND_FILE_RETENTION_MS`), canceled tasks' first, then oldest first, so a pass doesn't judge every unbound file
/// again. Each is judged afresh by [`unbound_due`] before it's removed. Lost report rights aren't read here: the change
/// that takes them sweeps at once, and anything else waits for the week.
pub(super) const UNBOUND_CANDIDATES: &str = "SELECT o.id AS id FROM qa_report_file f JOIN stored_object o ON o.id = f.asset_id LEFT JOIN task t ON t.id = f.task_id
   WHERE f.report_id IS NULL AND o.state NOT IN ('removed', 'uploading')
     AND (t.status IS NULL OR t.status = 'canceled' OR o.created_at <= ?)
   ORDER BY (t.status IS NULL OR t.status = 'canceled') DESC, o.created_at LIMIT ?";
/// When the alarm next needs to look: at once for a canceled task's file, else a week after the oldest upload.
pub(super) const UNBOUND_FIRST: &str = "SELECT MIN(CASE WHEN t.status IS NULL OR t.status = 'canceled' THEN o.created_at ELSE o.created_at + ? END) AS first
   FROM qa_report_file f JOIN stored_object o ON o.id = f.asset_id LEFT JOIN task t ON t.id = f.task_id
   WHERE f.report_id IS NULL AND o.state NOT IN ('removed', 'uploading')";
