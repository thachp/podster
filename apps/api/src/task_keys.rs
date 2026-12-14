//! A room's task keys (issue 793; `podster_core::task_key` has the rules): the board's prefix and counter in
//! `task_key_board`, and each task's number in `task_key`, from room step 74.
//!
//! A key is given in the transaction that makes its task, from the counter that transaction moves on, so two tasks never
//! share a number and a number is never given twice. The prefix is written with the room's first task, or by step 74 for
//! a room that already had tasks, and a trigger refuses any change to it after. A key is a label only: nothing is allowed
//! by it, and each read that shows one has already decided the reader may see its task. The task read alone also takes a
//! key in place of the ID (ruling 106, [`task_of_key`]), and then authorizes the ID it names exactly as a read by ID.
use crate::error::ApiError;
use crate::store::{exec, int, rows, text};
use podster_core::task_key::{format_key, prefix_from_name, valid_prefix, FALLBACK_PREFIX};
use serde_json::Value;
use worker::SqlStorage;

/// Erased with a deleted room's content (`room_delete::erase_if_due`), in this order, before the core tables. A room's task keys (issue 793): each number names a task, so it goes before the task, with the board's prefix.
pub(crate) const ERASED: &[&str] = &["task_key", "task_key_board"];

type R<T> = std::result::Result<T, ApiError>;

/// A column, for a query over `task` by that name, holding the task's number, or null if it has none.
pub const NUMBER_COLUMN: &str =
    "(SELECT k.number FROM task_key k WHERE k.task_id = task.id) AS key_number";

/// The room's prefix, or `None` before its first task.
pub fn prefix(sql: &SqlStorage) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT prefix FROM task_key_board WHERE id = 1",
        vec![],
    )?
    .first()
    .and_then(|r| text(&r["prefix"])))
}

/// The room's prefix, worked out from its name now and fixed if it has none yet. Its counter starts past every number
/// already given.
fn fix_prefix(sql: &SqlStorage) -> R<String> {
    if let Some(prefix) = prefix(sql)? {
        return Ok(prefix);
    }
    let name = rows(sql, "SELECT name FROM workspace", vec![])?
        .first()
        .and_then(|r| text(&r["name"]))
        .unwrap_or_default();
    let mut prefix = prefix_from_name(&name);
    if !valid_prefix(&prefix) {
        prefix = FALLBACK_PREFIX.to_string();
    }
    exec(
        sql,
        "INSERT INTO task_key_board (id, prefix, next_number) VALUES (1, ?, (SELECT coalesce(max(number), 0) + 1 FROM task_key))",
        vec![prefix.as_str().into()],
    )?;
    Ok(prefix)
}

/// Gives a task just inserted its key, in the transaction that inserted it, and answers the key.
pub fn assign(sql: &SqlStorage, task_id: &str) -> R<String> {
    let prefix = fix_prefix(sql)?;
    let number = rows(
        sql,
        "SELECT next_number FROM task_key_board WHERE id = 1",
        vec![],
    )?
    .first()
    .map(|r| int(&r["next_number"]))
    .ok_or_else(|| ApiError::internal("task key counter missing"))?;
    exec(
        sql,
        "UPDATE task_key_board SET next_number = next_number + 1 WHERE id = 1",
        vec![],
    )?;
    exec(
        sql,
        "INSERT INTO task_key (task_id, number) VALUES (?, ?)",
        vec![task_id.into(), number.into()],
    )?;
    Ok(format_key(&prefix, number as u64))
}

/// After the room's schema steps, in their transaction: a room whose tasks step 74 numbered gets its prefix from its
/// name as it is now, and its counter is never behind a number already given. A room with no task is left alone, so its
/// prefix comes from its name when its first task is made. Runs again safely.
pub fn settle_after_migration(sql: &SqlStorage) -> R<()> {
    if rows(sql, "SELECT 1 FROM task_key LIMIT 1", vec![])?.is_empty() {
        return Ok(());
    }
    fix_prefix(sql)?;
    exec(
        sql,
        "UPDATE task_key_board SET next_number = max(next_number, (SELECT coalesce(max(number), 0) + 1 FROM task_key)) WHERE id = 1",
        vec![],
    )
}

/// A task's key, or `None` if it has none.
pub fn of_task(sql: &SqlStorage, task_id: &str) -> R<Option<String>> {
    let Some(prefix) = prefix(sql)? else {
        return Ok(None);
    };
    Ok(rows(
        sql,
        "SELECT number FROM task_key WHERE task_id = ?",
        vec![task_id.into()],
    )?
    .first()
    .map(|r| format_key(&prefix, int(&r["number"]) as u64)))
}

/// The task a stable key (`HW-24`) names in this room, or `None` for anything that isn't one of this room's keys: another
/// prefix, a number never given, or text that isn't a key at all (a task ID). It decides nothing about who may read the
/// task: the caller passes the ID it answers to the same read, and its authorization, as an ID (ruling 106).
pub fn task_of_key(sql: &SqlStorage, key: &str) -> R<Option<String>> {
    if !podster_core::references::is_task_key(key) {
        return Ok(None);
    }
    let Some((given, number)) = key.split_once('-') else {
        return Ok(None);
    };
    let (Some(prefix), Ok(number)) = (prefix(sql)?, number.parse::<i64>()) else {
        return Ok(None);
    };
    if given != prefix {
        return Ok(None);
    }
    Ok(rows(
        sql,
        "SELECT task_id FROM task_key WHERE number = ?",
        vec![number.into()],
    )?
    .first()
    .and_then(|r| text(&r["task_id"])))
}

/// A task's key from a row read with [`NUMBER_COLUMN`], and the room's prefix read once for the whole read.
pub fn from_row(prefix: Option<&str>, row: &Value) -> Option<String> {
    let number = row.get("key_number").filter(|n| n.is_number())?;
    prefix.map(|p| format_key(p, int(number) as u64))
}
