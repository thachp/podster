//! Archiving an agent (issue 783, the architect's ruling 4 of 2026-12-01), on the agent's own Principal.
//!
//! An archive hides a disconnected agent from its owner's default list, and a restore puts it back. It's a hide only: it
//! ends and grants nothing, and leaves the inbox, wake, rooms and history as they are. `podster_policy::agent_archive`
//! decides who, `podster_core::agent_archive` decides whether, and one transaction writes the state (two columns on
//! `connection`, added forward-only), its event, and the answer under the caller's idempotency key. There's no outbox:
//! nothing is sent to anyone.
use super::*;
use podster_core::agent_archive::{decide_archive, ArchiveChange, ArchiveCommand, ArchiveFacts};
use sha2::{Digest, Sha256};

/// The agent's own events and its owner commands' kept answers, shared with a rename (issue 847).
pub(super) const EVENT_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS agent_event (seq INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, actor_id TEXT NOT NULL,
  reason TEXT NOT NULL, created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'));
CREATE TABLE IF NOT EXISTS agent_command (actor_id TEXT NOT NULL, key TEXT NOT NULL, request_hash TEXT NOT NULL, answer TEXT NOT NULL,
  created_at INTEGER NOT NULL, PRIMARY KEY (actor_id, key));
";
/// The archive's columns on `connection`, each added if it's missing. Forward-only.
const COLUMNS: &[(&str, &str)] = &[("archived_at", "INTEGER"), ("archived_by", "TEXT")];
/// A kept answer lasts a day: long enough for any retry of the same intent.
pub(super) const KEPT_ANSWER_MS: i64 = 24 * 60 * 60 * 1000;
pub(super) const MAX_KEY_BYTES: usize = 200;

fn present(sql: &SqlStorage) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT name FROM pragma_table_info('connection') WHERE name = 'archived_at'",
        vec![],
    )?
    .is_empty())
}

fn ensure_schema(sql: &SqlStorage) -> R<()> {
    exec(sql, EVENT_SCHEMA, vec![])?;
    let have: Vec<String> = rows(
        sql,
        "SELECT name FROM pragma_table_info('connection')",
        vec![],
    )?
    .iter()
    .filter_map(|r| text(&r["name"]))
    .collect();
    for (name, definition) in COLUMNS {
        if !have.iter().any(|h| h == name) {
            exec(
                sql,
                &format!("ALTER TABLE connection ADD COLUMN {name} {definition}"),
                vec![],
            )?;
        }
    }
    Ok(())
}

/// When the agent was archived, or null. Only reads: an agent never archived has no columns yet.
pub(super) fn archived_at(sql: &SqlStorage) -> R<Value> {
    if !is_initialized(sql)? || !present(sql)? {
        return Ok(Value::Null);
    }
    Ok(rows(sql, "SELECT archived_at FROM connection", vec![])?
        .first()
        .map_or(Value::Null, |row| row["archived_at"].clone()))
}

pub(super) fn answer(sql: &SqlStorage) -> R<Value> {
    let mut body =
        connection_json(&connection(sql)?.ok_or_else(|| ApiError::internal("no connection"))?);
    body["archived_at"] = archived_at(sql)?;
    Ok(body)
}

fn request_hash(command: ArchiveCommand, agent: &str) -> String {
    let verb = match command {
        ArchiveCommand::Archive => "archive",
        ArchiveCommand::Restore => "restore",
    };
    format!(
        "{:x}",
        Sha256::digest(format!("{verb}\u{0}{agent}").as_bytes())
    )
}

/// An archive or restore, in the Principal's transaction. Who may has been checked by the caller, through
/// `podster_policy::agent_archive`. A retry with the same key gets the first answer; the same key for the other command is
/// `idempotency_mismatch`. Without a key it's still safe to retry: asking for what's already so writes nothing.
pub(super) fn command(
    sql: &SqlStorage,
    command: ArchiveCommand,
    actor: &str,
    key: Option<&str>,
    now: i64,
) -> R<Value> {
    ensure_schema(sql)?;
    let conn = connection(sql)?.ok_or_else(ApiError::agent_not_found)?;
    let agent = conn["id"].as_str().unwrap_or_default().to_string();
    let hash = request_hash(command, &agent);
    if let Some(key) = key {
        if key.is_empty() || key.len() > MAX_KEY_BYTES {
            return Err(ApiError::invalid_argument());
        }
        exec(
            sql,
            "DELETE FROM agent_command WHERE created_at < ?",
            vec![(now - KEPT_ANSWER_MS).into()],
        )?;
        let found = rows(
            sql,
            "SELECT request_hash, answer FROM agent_command WHERE actor_id = ? AND key = ?",
            vec![actor.into(), key.into()],
        )?;
        if let Some(row) = found.first() {
            if row["request_hash"].as_str() != Some(hash.as_str()) {
                return Err(ApiError::idempotency_mismatch());
            }
            return serde_json::from_str(row["answer"].as_str().unwrap_or("null"))
                .map_err(|_| ApiError::internal("a kept answer isn't JSON"));
        }
    }
    let facts = ArchiveFacts {
        disconnected: conn["status"].as_str() == Some(DISCONNECTED),
        archived: !archived_at(sql)?.is_null(),
    };
    // error-codes: type ArchiveRefusal
    let change = decide_archive(command, facts)
        .map_err(|refusal| ApiError::api(refusal.status(), refusal.code()))?;
    match change {
        ArchiveChange::Archive => {
            exec(
                sql,
                "UPDATE connection SET archived_at = ?, archived_by = ?",
                vec![now.into(), actor.into()],
            )?;
            event(sql, "agent.archived", actor, "owner.archived", now)?;
        }
        ArchiveChange::Restore => {
            restore(sql, actor, "owner.restored", now)?;
        }
        ArchiveChange::Unchanged => {}
    }
    let body = answer(sql)?;
    if let Some(key) = key {
        exec(
            sql,
            "INSERT INTO agent_command (actor_id, key, request_hash, answer, created_at) VALUES (?, ?, ?, ?, ?)",
            vec![actor.into(), key.into(), hash.as_str().into(), body.to_string().into(), now.into()],
        )?;
    }
    Ok(body)
}

pub(super) fn event(sql: &SqlStorage, kind: &str, actor: &str, reason: &str, now: i64) -> R<()> {
    exec(
        sql,
        "INSERT INTO agent_event (type, actor_id, reason, created_at) VALUES (?, ?, ?, ?)",
        vec![kind.into(), actor.into(), reason.into(), now.into()],
    )
}

/// An agent's own change event, under `podster_core::change_events`' cap: at most so many of `kind` in the window, after
/// which the change is still written and only its event is left out (the security review of PR 1283, low). Counted from
/// this Principal's own events in the same transaction.
pub(super) fn capped_event(
    sql: &SqlStorage,
    kind: &str,
    actor: &str,
    reason: &str,
    now: i64,
) -> R<()> {
    use podster_core::change_events::{records_change_event, window_start};
    exec(sql, EVENT_SCHEMA, vec![])?;
    let recent = rows(
        sql,
        "SELECT COUNT(*) AS n FROM agent_event WHERE type = ? AND created_at > ?",
        vec![kind.into(), window_start(now).into()],
    )?
    .first()
    .and_then(|r| r["n"].as_u64())
    .unwrap_or(0);
    if records_change_event(recent) {
        event(sql, kind, actor, reason, now)?;
    }
    Ok(())
}

/// A person's change event on an agent, under the same cap counted for that person alone: at most so many of `kind` by
/// `actor` in the window. Nobody's changes, the agent's own included, can use up another's count and leave their change
/// unrecorded, and one person still can't grow the agent's events without end (the delta check of PR 1433). Counted from
/// this Principal's own events in the same transaction, in the same table: no new schema.
pub(super) fn capped_event_by_actor(
    sql: &SqlStorage,
    kind: &str,
    actor: &str,
    reason: &str,
    now: i64,
) -> R<()> {
    use podster_core::change_events::{records_change_event, window_start};
    exec(sql, EVENT_SCHEMA, vec![])?;
    let recent = rows(
        sql,
        "SELECT COUNT(*) AS n FROM agent_event WHERE type = ? AND actor_id = ? AND created_at > ?",
        vec![kind.into(), actor.into(), window_start(now).into()],
    )?
    .first()
    .and_then(|r| r["n"].as_u64())
    .unwrap_or(0);
    if records_change_event(recent) {
        event(sql, kind, actor, reason, now)?;
    }
    Ok(())
}

fn restore(sql: &SqlStorage, actor: &str, reason: &str, now: i64) -> R<()> {
    exec(
        sql,
        "UPDATE connection SET archived_at = NULL, archived_by = NULL",
        vec![],
    )?;
    event(sql, "agent.restored", actor, reason, now)
}

/// A reconnect puts an archived agent back, in the reconnect's own transaction, so a connected agent is never left hidden.
pub(super) fn on_reconnect(sql: &SqlStorage, actor: &str, now: i64) -> R<()> {
    let archived = !archived_at(sql)?.is_null();
    if podster_core::agent_archive::reconnect_restores(archived) {
        ensure_schema(sql)?;
        restore(sql, actor, "reconnected", now)?;
    }
    Ok(())
}
