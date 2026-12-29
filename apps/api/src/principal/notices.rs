//! A person's own notifications (issue 790, proposed in ARCHITECTURE.md "Personal notifications"): mentions, review
//! requests and approvals, kept here beside the person's thin inbox. Items are IDs only. This object checks nothing but
//! whose it is: the Worker asks each item's room, every time the list is read, whether the person may still see it.
//! Read, unread and done are this person's alone, and change nothing in any room.

use super::R;
use crate::error::ApiError;
use crate::store::{exec, rows, text};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use worker::{SqlStorage, SqlStorageValue as V, Url};

/// Created on first use, so a person who has never had one costs nothing. `event_id` is unique, so a redelivered event
/// stores nothing more. `idea_id` names the idea of an Ideas item (IDEAS.md section 11.3) and is null on every other. The
/// paid-task kinds (issue 846, slice P9b) are about a task, as a mention is.
const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS notice (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, event_id TEXT UNIQUE NOT NULL,
  workspace_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('mention', 'review_request', 'approval', 'idea_submitted',
    'idea_accepted', 'idea_rejected', 'idea_duplicate', 'idea_reopened', 'payment_fund', 'payment_release',
    'payment_failed', 'work_log_review', 'test_report')), task_id TEXT,
  release_id TEXT, actor_id TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER, done_at INTEGER, idea_id TEXT);
CREATE INDEX IF NOT EXISTS notice_created ON notice (created_at);
CREATE TABLE IF NOT EXISTS notice_idempotency (key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, response_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL);
";

/// The rebuild of a store made before the Ideas kinds (issue 919, slice I5): the first table's check allowed three kinds and
/// had no `idea_id`, and SQLite can't change a check in place. So the rows move to a table of the new shape, keeping each
/// `seq`, so cursors and order stay as they were, and their read and done marks, and the old table goes. In the caller's
/// transaction, so a failure leaves the old table as it was. A store already rebuilt, or never made, is left alone, so it
/// runs again safely.
const REBUILD: &str = "
CREATE TABLE notice_next (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, event_id TEXT UNIQUE NOT NULL,
  workspace_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('mention', 'review_request', 'approval', 'idea_submitted',
    'idea_accepted', 'idea_rejected', 'idea_duplicate', 'idea_reopened')), task_id TEXT,
  release_id TEXT, actor_id TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER, done_at INTEGER, idea_id TEXT);
INSERT INTO notice_next (seq, id, event_id, workspace_id, kind, task_id, release_id, actor_id, created_at, read_at, done_at)
  SELECT seq, id, event_id, workspace_id, kind, task_id, release_id, actor_id, created_at, read_at, done_at FROM notice;
DROP TABLE notice;
ALTER TABLE notice_next RENAME TO notice;
CREATE INDEX IF NOT EXISTS notice_created ON notice (created_at);
";

/// The rebuild of a store of the Ideas shape (slice I5's) before the paid-task kinds (issue 846, slice P9b;
/// PAID-TASKS-SCREENS.md section 3's Today cards): its check doesn't allow them, and SQLite can't change a check in place.
/// As [`REBUILD`] does, the rows move to a table of the new shape keeping each `seq` and every mark, in the caller's
/// transaction, and a store already rebuilt or never made is left alone. A store older than the Ideas shape takes
/// [`REBUILD`] first, so the two run in order. Forward-only: no store goes back to an older check.
const REBUILD_PAYMENTS: &str = "
CREATE TABLE notice_next (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, event_id TEXT UNIQUE NOT NULL,
  workspace_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('mention', 'review_request', 'approval', 'idea_submitted',
    'idea_accepted', 'idea_rejected', 'idea_duplicate', 'idea_reopened', 'payment_fund', 'payment_release',
    'payment_failed')), task_id TEXT,
  release_id TEXT, actor_id TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER, done_at INTEGER, idea_id TEXT);
INSERT INTO notice_next (seq, id, event_id, workspace_id, kind, task_id, release_id, actor_id, created_at, read_at, done_at, idea_id)
  SELECT seq, id, event_id, workspace_id, kind, task_id, release_id, actor_id, created_at, read_at, done_at, idea_id FROM notice;
DROP TABLE notice;
ALTER TABLE notice_next RENAME TO notice;
CREATE INDEX IF NOT EXISTS notice_created ON notice (created_at);
";

/// The rebuild of a store of the paid-task shape (P9b's) before the work-log kind (issue 980, AGENT-WORK-LOG.md section
/// 9.1): its check doesn't allow `work_log_review`. As [`REBUILD_PAYMENTS`] does, the rows move to a table of the new shape
/// keeping each `seq`, every mark and `idea_id`, in the caller's transaction; a store already rebuilt or never made is left
/// alone, and an older store takes the earlier rebuilds first, in order. Forward-only.
const REBUILD_WORK_LOG: &str = "
CREATE TABLE notice_next (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, event_id TEXT UNIQUE NOT NULL,
  workspace_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('mention', 'review_request', 'approval', 'idea_submitted',
    'idea_accepted', 'idea_rejected', 'idea_duplicate', 'idea_reopened', 'payment_fund', 'payment_release',
    'payment_failed', 'work_log_review')), task_id TEXT,
  release_id TEXT, actor_id TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER, done_at INTEGER, idea_id TEXT);
INSERT INTO notice_next (seq, id, event_id, workspace_id, kind, task_id, release_id, actor_id, created_at, read_at, done_at, idea_id)
  SELECT seq, id, event_id, workspace_id, kind, task_id, release_id, actor_id, created_at, read_at, done_at, idea_id FROM notice;
DROP TABLE notice;
ALTER TABLE notice_next RENAME TO notice;
CREATE INDEX IF NOT EXISTS notice_created ON notice (created_at);
";

/// The rebuild of a store of the work-log shape before the test-report kind (issue 976, TESTING.md section 9.4): its check
/// doesn't allow `test_report`. As [`REBUILD_WORK_LOG`] does, the rows move to a table of the new shape keeping each `seq`,
/// every mark and `idea_id`, in the caller's transaction; a store already rebuilt or never made is left alone, and an older
/// store takes the earlier rebuilds first, in order. Forward-only.
const REBUILD_TEST_REPORT: &str = "
CREATE TABLE notice_next (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, event_id TEXT UNIQUE NOT NULL,
  workspace_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('mention', 'review_request', 'approval', 'idea_submitted',
    'idea_accepted', 'idea_rejected', 'idea_duplicate', 'idea_reopened', 'payment_fund', 'payment_release',
    'payment_failed', 'work_log_review', 'test_report')), task_id TEXT,
  release_id TEXT, actor_id TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER, done_at INTEGER, idea_id TEXT);
INSERT INTO notice_next (seq, id, event_id, workspace_id, kind, task_id, release_id, actor_id, created_at, read_at, done_at, idea_id)
  SELECT seq, id, event_id, workspace_id, kind, task_id, release_id, actor_id, created_at, read_at, done_at, idea_id FROM notice;
DROP TABLE notice;
ALTER TABLE notice_next RENAME TO notice;
CREATE INDEX IF NOT EXISTS notice_created ON notice (created_at);
";

/// Makes the store, or brings an older one to the current shape, before anything reads or writes it.
fn ensure(sql: &SqlStorage) -> R<()> {
    let found = rows(
        sql,
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notice'",
        vec![],
    )?;
    if let Some(table) = found.first() {
        let shape = table["sql"].as_str().unwrap_or_default();
        if !shape.contains("idea_id") {
            exec(sql, REBUILD, vec![])?;
        }
        if !shape.contains("payment_failed") {
            exec(sql, REBUILD_PAYMENTS, vec![])?;
        }
        if !shape.contains("work_log_review") {
            exec(sql, REBUILD_WORK_LOG, vec![])?;
        }
        if !shape.contains(&format!("'{}'", crate::store::NOTICE_TEST_REPORT)) {
            exec(sql, REBUILD_TEST_REPORT, vec![])?;
        }
    }
    exec(sql, SCHEMA, vec![])
}

const KINDS: [&str; 13] = [
    crate::store::NOTICE_MENTION,
    crate::store::NOTICE_REVIEW_REQUEST,
    crate::store::NOTICE_APPROVAL,
    crate::store::NOTICE_IDEA_SUBMITTED,
    crate::store::NOTICE_IDEA_ACCEPTED,
    crate::store::NOTICE_IDEA_REJECTED,
    crate::store::NOTICE_IDEA_DUPLICATE,
    crate::store::NOTICE_IDEA_REOPENED,
    crate::store::NOTICE_PAYMENT_FUND,
    crate::store::NOTICE_PAYMENT_RELEASE,
    crate::store::NOTICE_PAYMENT_FAILED,
    crate::store::NOTICE_WORK_LOG_REVIEW,
    crate::store::NOTICE_TEST_REPORT,
];
/// Items are kept 90 days from their event (the architect's ruling 8, 2026-12-01).
pub(crate) const KEPT_MS: i64 = 90 * 24 * 60 * 60 * 1000;
/// Past this many, the oldest goes first.
const CAPACITY: i64 = 2_000;
const PAGE_DEFAULT: i64 = 20;
pub(crate) const PAGE_MAX: i64 = 50;
const IDEMPOTENCY_KEPT_MS: i64 = 24 * 60 * 60 * 1000;
const MAX_KEY_BYTES: usize = 255;

fn exists(sql: &SqlStorage) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'notice'",
        vec![],
    )?
    .is_empty())
}

fn prune(sql: &SqlStorage, now: i64) -> R<()> {
    exec(
        sql,
        "DELETE FROM notice WHERE created_at < ?",
        vec![(now - KEPT_MS).into()],
    )?;
    exec(
        sql,
        "DELETE FROM notice_idempotency WHERE expires_at < ?",
        vec![now.into()],
    )
}

/// Stores the item a delivered event makes, if the room said it makes one, in `deliver`'s transaction. The room only
/// marks a person's delivery, and only with one of the kinds above.
pub(super) fn store(sql: &SqlStorage, body: &Value, now: i64) -> R<()> {
    let Some(kind) = body["notice"].as_str() else {
        return Ok(());
    };
    // A kind this object doesn't know stores nothing, and the event is still delivered: one bad mark mustn't hold up
    // everything else queued for the person.
    if !KINDS.contains(&kind) {
        return Ok(());
    }
    ensure(sql)?;
    prune(sql, now)?;
    let created_at = body["created_at"].as_i64().unwrap_or(now);
    if created_at < now - KEPT_MS {
        return Ok(());
    }
    let id_of = |name: &str| body[name].as_str().map_or(V::Null, V::from);
    // Only an approval is about a release; the others are about a task.
    let release = if kind == crate::store::NOTICE_APPROVAL {
        id_of("subject_id")
    } else {
        V::Null
    };
    // An Ideas item is about the idea its event names as its subject, and never about a task.
    let idea = crate::store::IDEA_NOTICES.contains(&kind);
    exec(sql, "INSERT OR IGNORE INTO notice (id, event_id, workspace_id, kind, task_id, release_id, actor_id, created_at, idea_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", vec![
        format!("ntf_{}", uuid::Uuid::new_v4().simple()).into(),
        id_of("event_id"),
        id_of("workspace_id"),
        kind.into(),
        if idea { V::Null } else { id_of("task_id") },
        release,
        id_of("actor_id"),
        created_at.into(),
        if idea { id_of("subject_id") } else { V::Null },
    ])?;
    exec(
        sql,
        "DELETE FROM notice WHERE seq IN (SELECT seq FROM notice ORDER BY created_at DESC, seq DESC LIMIT -1 OFFSET ?)",
        vec![CAPACITY.into()],
    )
}

/// Which items a list read asks for: `inbox` (not done), `unread` (not done and not read) or `done`, and, when `kinds` is
/// named, only items of those kinds, so a screen that shows some kinds pages and counts only those. It narrows the
/// person's own items and nothing else.
pub(super) struct Page {
    view: &'static str,
    before: Option<i64>,
    limit: i64,
    kinds: Option<Vec<&'static str>>,
}

/// The most kinds one read may name, counting repeats: every kind there is, once.
const KINDS_MAX: usize = KINDS.len();

/// Adds the kinds one `kinds` value names, comma-separated, to those already named. An empty name, a kind this object
/// doesn't know, or more names than there are kinds is refused.
fn add_kinds(named: &mut Vec<&'static str>, count: &mut usize, value: &str) -> R<()> {
    for name in value.split(',') {
        *count += 1;
        if *count > KINDS_MAX {
            return Err(ApiError::invalid_argument());
        }
        let kind = KINDS
            .iter()
            .copied()
            .find(|kind| *kind == name)
            .ok_or_else(ApiError::invalid_argument)?;
        if !named.contains(&kind) {
            named.push(kind);
        }
    }
    Ok(())
}

pub(super) fn parse_page(url: &Url) -> R<Page> {
    let mut page = Page {
        view: "inbox",
        before: None,
        limit: PAGE_DEFAULT,
        kinds: None,
    };
    let mut named = Vec::new();
    let mut count = 0;
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "view" => {
                page.view = match value.as_ref() {
                    "inbox" => "inbox",
                    "unread" => "unread",
                    "done" => "done",
                    _ => return Err(ApiError::invalid_argument()),
                }
            }
            "before" => {
                page.before = Some(
                    value
                        .parse::<i64>()
                        .ok()
                        .filter(|n| *n > 0)
                        .ok_or_else(ApiError::invalid_argument)?,
                )
            }
            "limit" => {
                page.limit = value
                    .parse::<i64>()
                    .ok()
                    .filter(|n| (1..=PAGE_MAX).contains(n))
                    .ok_or_else(ApiError::invalid_argument)?
            }
            // Repeated, comma-separated, or both.
            "kinds" => {
                add_kinds(&mut named, &mut count, &value)?;
                page.kinds = Some(named.clone());
            }
            _ => return Err(ApiError::invalid_argument()),
        }
    }
    Ok(page)
}

/// One page of this person's items, newest first, before any room has rechecked them. The Worker drops what a room hides.
/// Each carries its `seq` and `event_id` for the Worker alone: the cursor, and the event a room rechecks a paid-task item
/// against. The Worker takes both off before answering.
pub(super) fn list(sql: &SqlStorage, page: &Page, now: i64) -> R<Value> {
    if !exists(sql)? {
        return Ok(json!({ "items": [] }));
    }
    ensure(sql)?;
    prune(sql, now)?;
    let filter = match page.view {
        "unread" => "done_at IS NULL AND read_at IS NULL",
        "done" => "done_at IS NOT NULL",
        _ => "done_at IS NULL",
    };
    let before = page
        .before
        .map_or(String::new(), |seq| format!(" AND seq < {seq}"));
    // The kinds are bound, never written into the query; each is one of `KINDS` already.
    let mut bound: Vec<V> = Vec::new();
    let kinds = match &page.kinds {
        Some(kinds) => {
            bound.extend(kinds.iter().map(|kind| V::from(*kind)));
            format!(" AND kind IN ({})", vec!["?"; kinds.len()].join(", "))
        }
        None => String::new(),
    };
    bound.push((page.limit + 1).into());
    let found = rows(
        sql,
        &format!("SELECT seq, id, event_id, kind, workspace_id, task_id, release_id, idea_id, actor_id, created_at, read_at, done_at FROM notice
          WHERE {filter}{before}{kinds} ORDER BY seq DESC LIMIT ?"),
        bound,
    )?;
    let more = found.len() as i64 > page.limit;
    let items: Vec<Value> = found
        .iter()
        .take(page.limit as usize)
        .map(|row| {
            json!({
                "id": row["id"], "kind": row["kind"], "workspace_id": row["workspace_id"], "task_id": row["task_id"],
                "release_id": row["release_id"], "idea_id": row["idea_id"], "actor_id": row["actor_id"], "created_at": row["created_at"],
                "read": !row["read_at"].is_null(), "done": !row["done_at"].is_null(), "seq": row["seq"], "event_id": row["event_id"],
            })
        })
        .collect();
    let mut body = json!({ "items": items });
    if more {
        if let Some(last) = items.last() {
            body["next_before"] = last["seq"].clone();
        }
    }
    Ok(body)
}

/// Marks this person's own items read or unread, done or not done. IDs this person doesn't have are skipped, so another
/// person's item can't be marked, and the answer says nothing about it. It writes nowhere else: no room hears of it.
/// A retry under the same key answers what the first answered; the same key with another request is refused.
pub(super) fn mark(sql: &SqlStorage, key: Option<&str>, raw: &str, now: i64) -> R<Value> {
    let key = key
        .filter(|k| !k.is_empty() && k.len() <= MAX_KEY_BYTES)
        .ok_or_else(ApiError::idempotency_required)?;
    let body: Value = serde_json::from_str(raw).map_err(|_| ApiError::invalid_argument())?;
    let ids: Vec<String> = body["ids"]
        .as_array()
        .filter(|ids| !ids.is_empty() && ids.len() <= PAGE_MAX as usize)
        .ok_or_else(ApiError::invalid_argument)?
        .iter()
        .map(|id| {
            id.as_str()
                .filter(|id| crate::valid_id(id))
                .map(str::to_string)
                .ok_or_else(ApiError::invalid_argument)
        })
        .collect::<R<_>>()?;
    let flag = |name: &str| match body.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        _ => Err(ApiError::invalid_argument()),
    };
    let (read, done) = (flag("read")?, flag("done")?);
    if read.is_none() && done.is_none() {
        return Err(ApiError::invalid_argument());
    }
    let hash = format!(
        "{:x}",
        Sha256::digest(
            json!({ "ids": ids, "read": read, "done": done })
                .to_string()
                .as_bytes()
        )
    );
    ensure(sql)?;
    prune(sql, now)?;
    if let Some(stored) = rows(
        sql,
        "SELECT request_hash, response_json FROM notice_idempotency WHERE key = ?",
        vec![key.into()],
    )?
    .first()
    {
        if stored["request_hash"].as_str() != Some(hash.as_str()) {
            return Err(ApiError::idempotency_mismatch());
        }
        let answer = text(&stored["response_json"]).unwrap_or_default();
        return serde_json::from_str(&answer).map_err(|_| ApiError::internal("bad stored answer"));
    }
    let mut changed = Vec::new();
    for id in &ids {
        if let Some(read) = read {
            exec(
                sql,
                "UPDATE notice SET read_at = CASE WHEN ? THEN COALESCE(read_at, ?) ELSE NULL END WHERE id = ?",
                vec![i64::from(read).into(), now.into(), id.as_str().into()],
            )?;
        }
        if let Some(done) = done {
            // Done reads it too, since there's nothing left to read.
            exec(
                sql,
                "UPDATE notice SET done_at = CASE WHEN ? THEN COALESCE(done_at, ?) ELSE NULL END,
                   read_at = CASE WHEN ? THEN COALESCE(read_at, ?) ELSE read_at END WHERE id = ?",
                vec![
                    i64::from(done).into(),
                    now.into(),
                    i64::from(done).into(),
                    now.into(),
                    id.as_str().into(),
                ],
            )?;
        }
        if let Some(row) = rows(
            sql,
            "SELECT id, read_at, done_at FROM notice WHERE id = ?",
            vec![id.as_str().into()],
        )?
        .first()
        {
            changed.push(json!({ "id": row["id"], "read": !row["read_at"].is_null(), "done": !row["done_at"].is_null() }));
        }
    }
    let answer = json!({ "items": changed });
    exec(
        sql,
        "INSERT INTO notice_idempotency (key, request_hash, response_json, expires_at) VALUES (?, ?, ?, ?)",
        vec![
            key.into(),
            hash.as_str().into(),
            answer.to_string().into(),
            (now + IDEMPOTENCY_KEPT_MS).into(),
        ],
    )?;
    Ok(answer)
}
