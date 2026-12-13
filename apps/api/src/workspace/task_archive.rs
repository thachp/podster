//! Archiving a completed task (issue 833, the architect's ruling 13 of 2026-12-02): `POST tasks/{t}/archive` and
//! `POST tasks/{t}/restore`. Policy decides who (`podster_policy::task_archive`), core decides what
//! (`podster_core::task_archive`), and this reads the rows, writes what core decided and an ID-only event, in the command's
//! transaction, beside the idempotency record `Workspace::command_checked` keeps.
//!
//! An archive is a hide only. The task stays completed and keeps its key, link, submissions, dependencies and history; nothing
//! is deleted. It wakes nobody and writes no outbox row. Reads decide what's shown: `listTasks` leaves archived tasks out only
//! when asked to (`archived=exclude`), and every other read, the plan's and a task's own included, still resolves them for
//! whoever may see them.
use super::*;
use podster_core::task_archive::{decide_task_archive, ArchiveMove};
use podster_policy::task_archive::{may_archive_task, TASK_ARCHIVED, TASK_RESTORED};

/// Erased with a deleted room's content (`room_delete::erase_if_due`), in this order, before the core tables. Archived tasks (issue 833): each row names a task, so it goes before the task.
pub(super) const ERASED: &[&str] = &["task_archive"];

/// `listTasks`'s `archived`, as SQL over `task`: `include` (the default) adds nothing, `exclude` leaves archived tasks out and
/// `only` keeps only them. Anything else is `invalid_argument`.
pub(super) fn list_filter(url: &Url) -> R<&'static str> {
    match query_str(url, "archived").as_deref() {
        None | Some("include") => Ok(""),
        Some("exclude") => {
            Ok(" AND NOT EXISTS (SELECT 1 FROM task_archive a WHERE a.task_id = task.id)")
        }
        Some("only") => Ok(" AND EXISTS (SELECT 1 FROM task_archive a WHERE a.task_id = task.id)"),
        Some(_) => Err(ApiError::invalid_argument()),
    }
}

/// A column, for a query over `task` by that name, holding when the task was archived, or null if it isn't.
pub(super) const ARCHIVED_AT_COLUMN: &str =
    "(SELECT a.archived_at FROM task_archive a WHERE a.task_id = task.id) AS archived_at";

/// When a task was archived, or `None` if it isn't.
pub(super) fn archived_at(sql: &SqlStorage, task_id: &str) -> R<Option<i64>> {
    Ok(rows(
        sql,
        "SELECT archived_at FROM task_archive WHERE task_id = ?",
        vec![task_id.into()],
    )?
    .first()
    .map(|row| int(&row["archived_at"])))
}

/// Whether the caller may still archive or restore this task, run again before a stored answer is replayed, so a retry can't
/// reach someone who has since lost the right or the sight of the task. It refuses as the live command does: a task the
/// caller can't see answers as one that doesn't exist, and otherwise someone who may not archive gets `not_allowed`.
pub(super) fn recheck(sql: &SqlStorage, caller: &Caller, task_id: &str) -> R<()> {
    sees(sql, caller, task_id)?;
    allowed(caller)
}

fn sees(sql: &SqlStorage, caller: &Caller, task_id: &str) -> R<Task> {
    require_id(task_id)?;
    let task = load_task(sql, task_id)?.ok_or_else(ApiError::task_not_found)?;
    if !can_see_task(caller, &task) {
        return Err(ApiError::task_not_found());
    }
    Ok(task)
}

fn allowed(caller: &Caller) -> R<()> {
    if may_archive_task(caller) {
        Ok(())
    } else {
        Err(ApiError::not_allowed())
    }
}

/// `archiveTask` and `restoreTask`. A task the caller can't see answers as one that doesn't exist; anyone else who may not
/// archive gets `not_allowed`. The body is `{ version }`, the task's version as read.
pub(super) fn handle(
    sql: &SqlStorage,
    caller: &Caller,
    task_id: &str,
    wanted: ArchiveMove,
    body: &Value,
    now: i64,
) -> R<Value> {
    let mut task = sees(sql, caller, task_id)?;
    allowed(caller)?;
    only_keys(
        body,
        match wanted {
            ArchiveMove::Archive => crate::closed_bodies::ARCHIVE_TASK,
            ArchiveMove::Restore => crate::closed_bodies::RESTORE_TASK,
        },
    )?;
    let expected = body
        .get("version")
        .and_then(Value::as_u64)
        .ok_or_else(ApiError::invalid_argument)?;
    let archived = archived_at(sql, task_id)?.is_some();
    decide_task_archive(wanted, task.status, archived, task.version, expected)
        .map_err(|error| ApiError::from_core(&error))?;
    match wanted {
        ArchiveMove::Archive => exec(
            sql,
            "INSERT INTO task_archive (task_id, archived_by, archived_at) VALUES (?, ?, ?)",
            vec![task_id.into(), caller.id.as_str().into(), now.into()],
        )?,
        ArchiveMove::Restore => exec(
            sql,
            "DELETE FROM task_archive WHERE task_id = ?",
            vec![task_id.into()],
        )?,
    }
    // The version moves on so a reader can tell this from an older read; nothing else about the task changes.
    task.version += 1;
    store::save_task(sql, &task, now)?;
    let kind = if wanted.archives() {
        TASK_ARCHIVED
    } else {
        TASK_RESTORED
    };
    store::record_event_about(
        sql,
        kind,
        &caller.id,
        None,
        Some(task_id),
        &store::Transition {
            task_version: Some(task.version),
            ..store::Transition::NONE
        },
        Vec::<String>::new(),
        now,
    )?;
    let mut answer = task_json_in(sql, &task)?;
    answer["archived_at"] = json!(wanted.archives().then_some(now));
    Ok(answer)
}
