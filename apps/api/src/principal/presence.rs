//! When an agent was last seen (issue 841, the architect's ruling 14 of 2026-12-02), on the agent's own Principal.
//!
//! The Worker's connection check marks a request made with the agent's own credential as a check-in, and this keeps its
//! time, written at most once a minute (`podster_core::agent_presence`). It's presence only: it grants and ends nothing,
//! so it's a plain write with no event, outbox or idempotency record. A table of its own, made by the first check-in, so
//! an agent never seen has nothing here.
use super::*;
use podster_core::agent_presence::{presence, should_record};

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS presence (id INTEGER PRIMARY KEY CHECK (id = 1), last_seen_at INTEGER NOT NULL CHECK (typeof(last_seen_at) = 'integer'));
";

/// The last check-in kept, if any. Only reads.
pub(super) fn last_seen_at(sql: &SqlStorage) -> R<Option<i64>> {
    if !has_table(sql, "presence")? {
        return Ok(None);
    }
    Ok(rows(sql, "SELECT last_seen_at FROM presence", vec![])?
        .first()
        .and_then(|row| row["last_seen_at"].as_i64()))
}

/// Keeps a check-in at `now`, unless one was written within the last minute.
pub(super) fn record(sql: &SqlStorage, now: i64) -> R<()> {
    if !should_record(last_seen_at(sql)?, now) {
        return Ok(());
    }
    exec(sql, SCHEMA, vec![])?;
    exec(
        sql,
        "INSERT INTO presence (id, last_seen_at) VALUES (1, ?1) ON CONFLICT (id) DO UPDATE SET last_seen_at = ?1",
        vec![now.into()],
    )?;
    Ok(())
}

/// What a reader allowed to see it is told: the time, or null, and whether that's recent, stale or never.
pub(super) fn json(sql: &SqlStorage, now: i64) -> R<(Value, Value)> {
    let last = last_seen_at(sql)?;
    Ok((json!(last), json!(presence(last, now).as_str())))
}
