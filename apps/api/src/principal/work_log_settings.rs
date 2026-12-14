//! An agent's work-log settings (issue 980; AGENT-WORK-LOG.md sections 5 and 9.1, owner's Q1 of 2026-12-05), on its own
//! Principal: "share without review" and "prompt excerpts", both off by default, with no row until first set.
//!
//! `podster_policy::work_log_settings` decides who reads and sets them (the agent's controller or an admin of its
//! organization, never the agent), `podster_core::work_log::decide_settings` decides the change, and one transaction writes
//! the row, its ID-only event and the answer under the caller's idempotency key. There's no outbox: nothing is sent to
//! anyone. A room reads them when the agent attaches a log ([`facts`]), from this object's current state, and core decides
//! what they allow there (`podster_core::work_log::decide_attach`).
use super::*;
use podster_core::work_log::{decide_settings, SettingsChange, WorkLogError, WorkLogSettings};
use sha2::{Digest, Sha256};

/// The settings row. Forward-only: a new table, made on first write, so an agent never set reads as both off.
pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS work_log_settings (id INTEGER PRIMARY KEY CHECK (id = 1),
  share_without_review INTEGER NOT NULL CHECK (share_without_review IN (0, 1)),
  prompt_excerpts INTEGER NOT NULL CHECK (prompt_excerpts IN (0, 1)),
  set_by TEXT NOT NULL CHECK (length(set_by) BETWEEN 1 AND 128),
  set_at INTEGER NOT NULL CHECK (typeof(set_at) = 'integer'));
";

/// The event a change records: IDs only, never which setting or its value.
const CHANGED: &str = "agent.work_log_settings_changed";

fn row(sql: &SqlStorage) -> R<Option<Value>> {
    if !has_table(sql, "work_log_settings")? {
        return Ok(None);
    }
    Ok(rows(
        sql,
        "SELECT share_without_review, prompt_excerpts, set_by, set_at FROM work_log_settings",
        vec![],
    )?
    .into_iter()
    .next())
}

/// The settings now. No row, or an unreadable one, is both off.
pub(super) fn current(sql: &SqlStorage) -> R<WorkLogSettings> {
    Ok(
        row(sql)?.map_or(WorkLogSettings::default(), |r| WorkLogSettings {
            share_without_review: int(&r["share_without_review"]) == 1,
            prompt_excerpts: int(&r["prompt_excerpts"]) == 1,
        }),
    )
}

/// What a room needs when the agent attaches a log: its settings, and whether it's paired through Runner (excerpts are
/// MCP only). A disconnected agent reads as both off.
pub(super) fn facts(sql: &SqlStorage) -> R<Value> {
    let active = connection(sql)?.is_some_and(|c| c["status"].as_str() == Some(ACTIVE));
    let settings = if active {
        current(sql)?
    } else {
        WorkLogSettings::default()
    };
    Ok(json!({
        "share_without_review": settings.share_without_review,
        "prompt_excerpts": settings.prompt_excerpts,
        "runner_paired": pairing::holds_session(sql)?,
    }))
}

/// `{ share_without_review, prompt_excerpts, runner_paired, set_by, set_at }`, for its controller and its organization's
/// admins. `set_by` and `set_at` are null until first set.
pub(super) fn json(sql: &SqlStorage) -> R<Value> {
    let settings = current(sql)?;
    let found = row(sql)?;
    Ok(json!({
        "share_without_review": settings.share_without_review,
        "prompt_excerpts": settings.prompt_excerpts,
        "runner_paired": pairing::holds_session(sql)?,
        "set_by": found.as_ref().map_or(Value::Null, |r| r["set_by"].clone()),
        "set_at": found.as_ref().map_or(Value::Null, |r| r["set_at"].clone()),
    }))
}

/// Cleared on a disconnect (architect 2026-12-14), in its transaction: a reconnect starts with both off. An agent never set
/// writes nothing; one that was records the change, IDs only, as Podster's own.
pub(super) fn reset(sql: &SqlStorage, now: i64) -> R<()> {
    if row(sql)?.is_none() {
        return Ok(());
    }
    exec(sql, "DELETE FROM work_log_settings", vec![])?;
    exec(sql, archive::EVENT_SCHEMA, vec![])?;
    archive::event(sql, CHANGED, "system", "disconnect", now)
}

fn request_hash(agent: &str, settings: WorkLogSettings) -> String {
    format!(
        "{:x}",
        Sha256::digest(
            format!(
                "work-log-settings\u{0}{agent}\u{0}{}\u{0}{}",
                settings.share_without_review, settings.prompt_excerpts
            )
            .as_bytes()
        )
    )
}

/// The whole value from `{ "share_without_review": bool, "prompt_excerpts": bool }`, both required. The keys are held by
/// `closed_bodies::SET_AGENT_WORK_LOG_SETTINGS` before this.
fn requested(body: &Value) -> R<WorkLogSettings> {
    let flag = |name: &str| body[name].as_bool().ok_or_else(ApiError::invalid_argument);
    Ok(WorkLogSettings {
        share_without_review: flag("share_without_review")?,
        prompt_excerpts: flag("prompt_excerpts")?,
    })
}

/// Sets the agent's settings, in the Principal's transaction. Who may has been checked by the caller, through
/// `podster_policy::work_log_settings`, and the connection is still the one seen then. A retry with the same key gets the
/// first answer; the same key for other values, or for another owner command, is `idempotency_mismatch`. Asking for what's
/// already set writes nothing and records no event.
pub(super) fn command(
    sql: &SqlStorage,
    actor: &str,
    body: &Value,
    key: Option<&str>,
    now: i64,
) -> R<Value> {
    let asked = requested(body)?;
    exec(sql, archive::EVENT_SCHEMA, vec![])?;
    let conn = connection(sql)?.ok_or_else(ApiError::agent_not_found)?;
    let agent = conn["id"].as_str().unwrap_or_default().to_string();
    let hash = request_hash(&agent, asked);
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
    let change =
        decide_settings(current(sql)?, asked, pairing::holds_session(sql)?).map_err(|error| {
            match error {
                WorkLogError::ExcerptsOff => ApiError::not_allowed(),
                _ => ApiError::invalid_argument(),
            }
        })?;
    if let SettingsChange::Changed(settings) = change {
        exec(sql, SCHEMA, vec![])?;
        exec(
            sql,
            "INSERT OR REPLACE INTO work_log_settings (id, share_without_review, prompt_excerpts, set_by, set_at) VALUES (1, ?, ?, ?, ?)",
            vec![
                i64::from(settings.share_without_review).into(),
                i64::from(settings.prompt_excerpts).into(),
                actor.into(),
                now.into(),
            ],
        )?;
        // IDs only: neither setting nor its value is in the event.
        archive::event(sql, CHANGED, actor, "owner.set", now)?;
    }
    let body = json(sql)?;
    if let Some(key) = key {
        exec(
            sql,
            "INSERT INTO agent_command (actor_id, key, request_hash, answer, created_at) VALUES (?, ?, ?, ?, ?)",
            vec![actor.into(), key.into(), hash.as_str().into(), body.to_string().into(), now.into()],
        )?;
    }
    Ok(body)
}
