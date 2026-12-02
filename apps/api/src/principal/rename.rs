//! Renaming an agent (issue 847, the architect's ruling 11 of 2026-12-02), on the agent's own Principal.
//!
//! A rename changes the display name only: the agent's ID, connection, generation, credentials, rooms, tasks and history
//! stay as they are. `podster_policy::agent_rename` decides who, `podster_core::agent_rename` decides what name, and one
//! transaction writes the name (with `name_seq`, a column added forward-only), its ID-only event, and the answer under the
//! caller's idempotency key. There's no outbox: nothing is sent to anyone. `name_seq` counts renames, so the gateway's
//! display copy of the name can keep the latest answer when two arrive out of order.
use super::*;
use podster_core::agent_rename::{decide_rename, RenameChange};
use sha2::{Digest, Sha256};

fn ensure_schema(sql: &SqlStorage) -> R<()> {
    exec(sql, archive::EVENT_SCHEMA, vec![])?;
    let present = !rows(
        sql,
        "SELECT name FROM pragma_table_info('connection') WHERE name = 'name_seq'",
        vec![],
    )?
    .is_empty();
    if !present {
        exec(
            sql,
            "ALTER TABLE connection ADD COLUMN name_seq INTEGER NOT NULL DEFAULT 0",
            vec![],
        )?;
    }
    Ok(())
}

fn answer(sql: &SqlStorage) -> R<Value> {
    let mut body = archive::answer(sql)?;
    body["name_seq"] = rows(sql, "SELECT name_seq FROM connection", vec![])?
        .first()
        .map_or(json!(0), |row| row["name_seq"].clone());
    Ok(body)
}

fn request_hash(agent: &str, name: &str) -> String {
    format!(
        "{:x}",
        Sha256::digest(format!("rename\u{0}{agent}\u{0}{name}").as_bytes())
    )
}

/// A rename, in the Principal's transaction. Who may has been checked by the caller, through
/// `podster_policy::agent_rename`. `body` is the request's JSON, `{ "name": "…" }`. A retry with the same key gets the first
/// answer; the same key for another name, or for an archive or restore, is `idempotency_mismatch`. Without a key it's still
/// safe to retry: asking for the name it already has writes nothing.
pub(super) fn command(
    sql: &SqlStorage,
    actor: &str,
    body: &Value,
    key: Option<&str>,
    now: i64,
) -> R<Value> {
    let requested = body["name"]
        .as_str()
        .ok_or_else(ApiError::invalid_argument)?;
    ensure_schema(sql)?;
    let conn = connection(sql)?.ok_or_else(ApiError::agent_not_found)?;
    let agent = conn["id"].as_str().unwrap_or_default().to_string();
    let hash = request_hash(&agent, requested);
    if let Some(key) = key {
        if key.is_empty() || key.len() > archive::MAX_KEY_BYTES {
            return Err(ApiError::invalid_argument());
        }
        exec(
            sql,
            "DELETE FROM agent_command WHERE created_at < ?",
            vec![(now - archive::KEPT_ANSWER_MS).into()],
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
    let current = conn["name"].as_str().unwrap_or_default();
    // error-codes: type RenameRefusal
    let change = decide_rename(current, requested)
        .map_err(|refusal| ApiError::api(refusal.status(), refusal.code()))?;
    if let RenameChange::Rename(name) = change {
        exec(
            sql,
            "UPDATE connection SET name = ?, name_seq = name_seq + 1",
            vec![name.as_str().into()],
        )?;
        // IDs only: neither name is kept in the event.
        archive::event(sql, "agent.renamed", actor, "owner.renamed", now)?;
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
