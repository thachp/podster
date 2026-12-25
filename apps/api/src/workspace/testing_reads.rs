//! Three reads beside the room's Testing (`docs/spec/TESTING.md`, issue 976), each deciding from current state on every
//! read and granting nothing:
//!
//! - **Oversight** ([`overseen_task_reports`], [`overseen_report`]): an organization admin's read-only oversight of its own
//!   agent (decision 7; TESTING.md section 9.5's "T4 must") reads a task's reports where the agent sees the task, with
//!   the oversight caller `oversight_view` made, exactly as `getOverseenTask` decides it. Never through a `task_tester`
//!   row, even the agent's own: a task the agent reads only as a named tester is `task_not_found` here, as it is to
//!   `getOverseenTask`.
//! - **A named tester's untested tasks** ([`named_untested`]): the tasks the caller is named tester on that have no report
//!   yet, for the Testing page's "You're a named tester" rows, leaving out canceled and archived tasks, which nobody
//!   reports on. People only, as the page is.
//! - **The versions a report can name** ([`task_versions`]): a task's submissions and their commits, its merge, and the
//!   room's preview and production releases a report on it may name (section 5), each only to whoever the existing reads
//!   already show it to. People only: an agent names the commit it tested, from the task it reads.
//!
//! Nothing here writes or logs.
use super::testing::{
    page_limit, person_only, readable_task, report_json, report_not_found, report_row, summary,
    summary_json,
};
use super::*;
use podster_core::release_status::{release_state_from_name, StopSeen};
use podster_core::testing::{
    current_target, CurrentTarget, ReleaseKind, TaskVersions, TestingStatus,
};
use podster_policy::release::{authorize_release_list, ReleaseListView};
use podster_policy::testing::{may_be_tester, may_name_preview, may_read_reports};

/// The tasks one named-tester read looks at, newest naming first. Past it, `truncated` says so.
const NAMED_READ: i64 = 200;
/// The production releases one versions read lists, newest first.
const RELEASES_LISTED: usize = 50;

/// A task the overseen agent sees, or `task_not_found`: `may_read_reports` with no tester row, so only what
/// `can_see_task` lets the agent read under its oversight scopes.
fn overseen_task(sql: &SqlStorage, view: &Participant, task_id: &str) -> R<Task> {
    let task = load_task(sql, task_id)?.ok_or_else(ApiError::task_not_found)?;
    if !may_read_reports(&view.caller, &task, false) {
        return Err(ApiError::task_not_found());
    }
    Ok(task)
}

/// `listOverseenTestReports`: as `listTaskTestReports` answers, for the overseen agent's view of the task.
pub(super) fn overseen_task_reports(
    sql: &SqlStorage,
    view: &Participant,
    task_id: &str,
    url: &Url,
) -> R<Value> {
    let task = overseen_task(sql, view, task_id)?;
    let limit = page_limit(url)?;
    let before = query_int(url, "before")?.unwrap_or(i64::MAX);
    let found = rows(
        sql,
        "SELECT rowid AS at, * FROM qa_report WHERE task_id = ? AND rowid < ? ORDER BY rowid DESC LIMIT ?",
        vec![task_id.into(), before.into(), (limit + 1).into()],
    )?;
    let shown = usize::try_from(limit).unwrap_or(0);
    let reports = found
        .iter()
        .take(shown)
        .map(|row| report_json(sql, view, &task, row, true))
        .collect::<R<Vec<_>>>()?;
    let mut answer = json!({ "status": summary(sql, &task)?, "reports": reports });
    if found.len() > shown {
        if let Some(last) = found.get(shown.saturating_sub(1)) {
            answer["next_before"] = last["at"].clone();
        }
    }
    Ok(answer)
}

/// `getOverseenTestReport`: as `getTestReport` answers, for the overseen agent's view: a task the agent doesn't see, and a
/// report that isn't that task's, are both `report_not_found`.
pub(super) fn overseen_report(
    sql: &SqlStorage,
    view: &Participant,
    task_id: &str,
    report_id: &str,
) -> R<Value> {
    let task = overseen_task(sql, view, task_id).map_err(|_| report_not_found())?;
    report_json(
        sql,
        view,
        &task,
        &report_row(sql, task_id, report_id)?,
        true,
    )
}

/// `listNamedTesterTasks`: the tasks the caller is named tester on with no report yet, newest naming first, each with its
/// key, title and testing summary. A row needs the caller's own tester row and a current place in the room
/// (`may_be_tester`), as every tester read does, so a leaver's rows, deleted as they leave, never show.
pub(super) fn named_untested(sql: &SqlStorage, who: &Participant) -> R<Value> {
    person_only(&who.caller)?;
    if !may_be_tester(who.caller.role) {
        return Ok(json!({ "tasks": [], "truncated": false }));
    }
    let found = rows(
        sql,
        &format!(
            "SELECT t.task_id FROM task_tester t WHERE t.principal_id = ?
               AND NOT EXISTS (SELECT 1 FROM qa_report r WHERE r.task_id = t.task_id)
             ORDER BY t.named_at DESC, t.task_id LIMIT {}",
            NAMED_READ + 1
        ),
        vec![who.caller.id.as_str().into()],
    )?;
    let truncated = found.len() > usize::try_from(NAMED_READ).unwrap_or(usize::MAX);
    let mut tasks = Vec::new();
    for row in found.iter().take(usize::try_from(NAMED_READ).unwrap_or(0)) {
        let Some(task) = text(&row["task_id"])
            .map(|id| load_task(sql, &id))
            .transpose()?
            .flatten()
        else {
            continue;
        };
        // Nobody reports on a canceled or archived task, so it isn't a row to act on.
        if !may_read_reports(&who.caller, &task, true)
            || task.status == TaskStatus::Canceled
            || super::task_archive::archived_at(sql, &task.id)?.is_some()
        {
            continue;
        }
        let read = task_json_in(sql, &task)?;
        tasks.push(json!({
            "task_id": task.id, "key": read["key"], "title": task.title,
            "testing": summary_json(sql, &task, (TestingStatus::Untested, None, 0))?,
        }));
    }
    Ok(json!({ "tasks": tasks, "truncated": truncated }))
}

/// What the room says of whether the caller may name previews, as a report checks it (`may_name_preview`): a person who may
/// view the room's previews (the preview plan's 5.7), not through a public claim.
fn names_previews(sql: &SqlStorage, caller: &Caller) -> R<bool> {
    let standing = podster_policy::preview::ViewStanding {
        through_public_claim: super::public_claims::is_public_participant(sql, &caller.id)?,
        place_holds: true,
    };
    Ok(may_name_preview(
        caller,
        podster_policy::preview::may_view(caller, standing).is_ok(),
    ))
}

/// `listTaskTestVersions`: the versions a report on this task may name (TESTING.md section 5), for a person who may read
/// its reports now; anyone else gets `task_not_found`. Each kind only to whoever already reads it elsewhere:
///
/// - submissions, by number and commit: exactly those `getTask` lists to the caller. Its artifact view (`task_view`) of
///   `All` lists every one, and a narrower view only the caller's own. A caller reading the task only as a named tester
///   gets every one, as their narrow task read (`tester_task_read`) shows them;
/// - the task's merge commit as a `merge` row: only to whoever is shown its change (`sees_task_change`, as `getTask`'s
///   `change`), and only while `changes_shown` (managed repositories are on, as `getTask` drops `change` otherwise);
/// - preview builds that reached `served` and contain the task's change, newest first: only to a person who may name one
///   in a report (`may_name_preview`, submit's own rule), and only while `releases_on`. A preview's commit may be the
///   task's merge, so a preview row can show that commit to someone without a `merge` row (the architect's ruling of
///   2026-12-12: section 5 and QA-01 need it). Preview rows aren't filtered by the task each preview was made for, as
///   `getPreview` shows the room's preview whatever its task;
/// - production releases that were or are live, newest [`RELEASES_LISTED`]: only to whoever `listReleases` lists each to
///   (`lists_release`, by the task it was made for), and only while `releases_on`, with what `listReleases` shows (its ID
///   and commit, never its build). Each says whether it contains this task's change, and `live`, whether it's what the
///   room serves now, exactly as `listReleases`' `served` says it (`release_list::ServedNow`). Its `number` in the room
///   (r1, r2…) only to whoever `listReleases` numbers releases for (`ReleaseListView::Numbered`, who sees the whole room
///   and so is listed every release); anyone else gets null, so no gap between two numbers counts a release hidden
///   from them.
///
/// A preview row says `serving`: whether it's the release the room's preview slot serves now, as `getPreview`'s
/// `serving` reads it (`preview::serving_now`).
///
/// `current` marks the task's current target, as its testing status reads it, where that version is listed. It adds
/// nothing beyond what the testing summary's status already says about which version is current.
pub(super) fn task_versions(
    sql: &SqlStorage,
    who: &Participant,
    read: VersionsRead,
    releases_on: bool,
    changes_shown: bool,
    stop: StopSeen,
) -> R<Value> {
    let VersionsRead {
        task,
        named,
        versions,
    } = read;
    let task_id = task.id.as_str();
    // Which submissions the caller may see listed: as `getTask` filters them, or all of them through a tester row alone.
    let only_tester = named && !can_see_task(&who.caller, &task);
    let own: Option<std::collections::HashSet<u32>> =
        if only_tester || task_view(&who.caller, &task).artifacts == ArtifactView::All {
            None
        } else {
            Some(
                rows(
                    sql,
                    "SELECT submission_no FROM submission WHERE task_id = ? AND submitted_by = ?",
                    vec![task_id.into(), who.caller.id.as_str().into()],
                )?
                .iter()
                .filter_map(|row| u32::try_from(int(&row["submission_no"])).ok())
                .collect(),
            )
        };
    let shown = |no: &u32| own.as_ref().is_none_or(|mine| mine.contains(no));
    let current = current_target(&versions);
    let mut out = Vec::new();
    if releases_on && names_previews(sql, &who.caller)? {
        let serving = super::preview::serving_now(sql)?;
        for r in versions
            .releases
            .iter()
            .filter(|r| r.kind == ReleaseKind::Preview && r.reached && r.contains_task)
        {
            let Some(build) = r.build_id.as_deref() else {
                continue;
            };
            out.push(json!({
                "kind": "preview", "release_id": r.id, "build_id": build, "commit_sha": r.commit_sha,
                "contains_task": true, "current": current == CurrentTarget::Build(build.to_string()),
                "serving": serving.as_deref() == Some(r.id.as_str()),
            }));
        }
    }
    if releases_on {
        let numbered = matches!(
            authorize_release_list(&who.caller),
            Ok(ReleaseListView::Numbered)
        );
        let served_now = super::release_list::ServedNow::read(sql, stop)?;
        let mut listed = 0;
        for r in versions
            .releases
            .iter()
            .filter(|r| r.kind == ReleaseKind::Production && r.reached)
        {
            if listed == RELEASES_LISTED {
                break;
            }
            let found = rows(
                sql,
                &format!(
                    "SELECT r.task_id, r.state, r.script_name,
                       (SELECT COUNT(*) FROM release p WHERE p.seq <= r.seq
                          AND p.id NOT IN (SELECT release_id FROM release_environment WHERE environment = 'preview')) AS number
                     FROM release r WHERE r.id = ? AND {}",
                    super::preview::NOT_PREVIEW_R
                ),
                vec![r.id.as_str().into()],
            )?;
            let Some(row) = found.first() else {
                continue;
            };
            let made_for = match text(&row["task_id"]) {
                Some(id) => load_task(sql, &id)?,
                None => None,
            };
            if !podster_policy::release::lists_release(&who.caller, made_for.as_ref()) {
                continue;
            }
            listed += 1;
            // A stored state the room doesn't recognise refuses the read, as `listReleases` refuses it: it is never
            // guessed at.
            let state = row["state"]
                .as_str()
                .and_then(release_state_from_name)
                .ok_or_else(|| ApiError::internal("release state unknown"))?;
            let live = served_now.of(state, row["script_name"].as_str());
            out.push(json!({
                "kind": "release", "release_id": r.id, "commit_sha": r.commit_sha,
                "number": if numbered { json!(int(&row["number"])) } else { Value::Null },
                "live": live, "contains_task": r.contains_task, "current": false,
            }));
        }
    }
    let newest_first = versions
        .submissions
        .iter()
        .rev()
        .filter(|(no, _)| shown(no));
    for (no, sha) in newest_first.clone() {
        if let Some(sha) = sha {
            out.push(json!({
                "kind": "commit", "commit_sha": sha, "commit_match": "submission", "submission_no": no,
                "current": current == CurrentTarget::Commit { sha: sha.clone(), submission_no: *no },
            }));
        }
    }
    if changes_shown && podster_policy::repositories::sees_task_change(&who.caller, &task) {
        if let Some(merge) = &versions.merge_sha {
            out.push(json!({ "kind": "commit", "commit_sha": merge, "commit_match": "merge", "current": false }));
        }
    }
    // A submission with a commit is current through its commit, as the status reads it; one without, by its number.
    for (no, _) in newest_first {
        out.push(json!({ "kind": "submission", "submission_no": no, "current": current == CurrentTarget::Submission(*no) }));
    }
    Ok(json!({ "versions": out }))
}

/// A versions read the caller may make: refused (`person_only`, `task_not_found`) before anything else is read, with the
/// task and the room's versions of it read once.
pub(super) struct VersionsRead {
    task: Task,
    named: bool,
    versions: TaskVersions,
}

impl VersionsRead {
    pub(super) fn authorize(sql: &SqlStorage, caller: &Caller, task_id: &str) -> R<VersionsRead> {
        person_only(caller)?;
        let (task, named) = readable_task(sql, caller, task_id)?;
        let versions = super::testing::task_versions(sql, task_id, None)?;
        Ok(VersionsRead {
            task,
            named,
            versions,
        })
    }

    /// Whether the room's versions hold a production release that was or is live, the only rows that say `live`.
    fn any_release(&self) -> bool {
        self.versions
            .releases
            .iter()
            .any(|r| r.kind == ReleaseKind::Production && r.reached)
    }
}

impl Workspace {
    /// `listTaskTestVersions` with what it reads outside the room: the deployment's release switch, managed repositories,
    /// and, for a release row's `live`, the content domain's stop. A refused caller is answered before any of them is
    /// asked, and the stop only for a caller `listReleases` lets in while the task's versions hold a production release
    /// and some release could be served by the room's rows; unasked, it reads as stopped, so nothing is said live on a
    /// guess.
    pub(super) async fn task_versions_read(
        &self,
        sql: &SqlStorage,
        who: &Participant,
        task_id: &str,
    ) -> R<Value> {
        let read = VersionsRead::authorize(sql, &who.caller, task_id)?;
        // Test builds only: a room a test gave `test_versions_outside_reads` counts each time this read goes on to ask
        // outside the room (the switches; the stop is counted by the moderation object's `test_stop_reads`), so a test
        // can show a refused caller asks nothing.
        #[cfg(feature = "failpoints")]
        if !rows(
            sql,
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_versions_outside_reads'",
            vec![],
        )?
        .is_empty()
        {
            exec(
                sql,
                "INSERT INTO test_versions_outside_reads (what) VALUES ('switches')",
                vec![],
            )?;
        }
        let releases_on = crate::releases::switched_on(&self.env).await;
        let changes_shown = super::provisioning::enabled(&self.env, sql)?;
        let stop = if releases_on
            && read.any_release()
            && authorize_release_list(&who.caller).is_ok()
            && super::release_list::could_be_served(sql).unwrap_or(true)
        {
            match crate::content_stop::read_from(&self.env).await {
                crate::content_stop::Stop::Clear => StopSeen::Clear,
                crate::content_stop::Stop::Stopped => StopSeen::Stopped,
                crate::content_stop::Stop::Unreadable => StopSeen::Unread,
            }
        } else {
            StopSeen::Unread
        };
        task_versions(sql, who, read, releases_on, changes_shown, stop)
    }
}
