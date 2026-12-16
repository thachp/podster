//! An agent's advertised specialists (slice 2 of issue 749, `docs/spec/RUNNER-DEEP-AGENTS.md` section 4, answers A2
//! and A5), on the agent's own Principal.
//!
//! The list is the catalog IDs (`packages/contracts/roles.yaml`) of the specialists the agent's Runner says it can run.
//! It is agent content: a statement, never a grant. It changes no preset, adds no capability and is read by nothing that
//! decides. A later slice checks a room grant against it, and that grant is a person's, decided in `crates/policy`.
//!
//! `podster_policy::specialists` decides who (the agent itself), `podster_core::role_catalog::decide_specialists` decides
//! what (offered catalog IDs, or `catalog_id_unknown`), and one transaction writes the list and its ID-only event. A set
//! replaces the whole list, so it's safe to retry by design and keeps no idempotency record. Nothing is sent to anyone.
//! A disconnect clears it, as it does the wake URL and the A2A endpoint: a reconnect starts with nothing advertised.
use super::*;
use podster_core::role_catalog::decide_specialists;

/// One row: the list as JSON, in catalog order. A table of its own, made if missing, so nothing is altered in place.
const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS agent_specialists (id INTEGER PRIMARY KEY CHECK (id = 1), specialists TEXT NOT NULL,
  set_at INTEGER NOT NULL CHECK (typeof(set_at) = 'integer'));
";

/// The advertised list, as `{ "specialists": [...], "set_at": ms | null }`. Nothing advertised is an empty list.
pub(super) fn json(sql: &SqlStorage) -> R<Value> {
    if !has_table(sql, "agent_specialists")? {
        return Ok(json!({ "specialists": [], "set_at": null }));
    }
    let found = rows(
        sql,
        "SELECT specialists, set_at FROM agent_specialists",
        vec![],
    )?;
    let Some(row) = found.first() else {
        return Ok(json!({ "specialists": [], "set_at": null }));
    };
    let list: Value = serde_json::from_str(row["specialists"].as_str().unwrap_or("[]"))
        .map_err(|_| ApiError::internal("stored specialists aren't JSON"))?;
    Ok(json!({ "specialists": list, "set_at": row["set_at"] }))
}

/// `PUT /v1/inbox/specialists` with `{ "specialists": ["catalog_id", ...] }`, in the Principal's transaction, by the agent
/// itself with an active connection. The answer is the stored list.
pub(super) fn set(
    sql: &SqlStorage,
    kind: podster_policy::PrincipalKind,
    is_that_agent: bool,
    body: &Value,
    now: i64,
) -> R<Value> {
    if !podster_policy::specialists::may_advertise_specialists(kind, is_that_agent) {
        return Err(ApiError::not_allowed());
    }
    let conn = connection(sql)?
        .filter(|c| c["status"].as_str() == Some(ACTIVE))
        .ok_or_else(ApiError::agent_disconnected)?;
    let fields = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    if fields.keys().any(|k| k != "specialists") {
        return Err(ApiError::invalid_argument());
    }
    let requested: Vec<&str> = fields
        .get("specialists")
        .and_then(Value::as_array)
        .ok_or_else(ApiError::invalid_argument)?
        .iter()
        .map(|v| v.as_str().ok_or_else(ApiError::invalid_argument))
        .collect::<R<_>>()?;
    // error-codes: type SpecialistsRefusal
    let list = decide_specialists(&requested)
        .map_err(|refusal| ApiError::api(refusal.status(), refusal.code()))?;
    exec(sql, SCHEMA, vec![])?;
    exec(sql, archive::EVENT_SCHEMA, vec![])?;
    let stored = json!(list).to_string();
    let before = json(sql)?["specialists"].to_string();
    if before != stored {
        exec(
            sql,
            "INSERT INTO agent_specialists (id, specialists, set_at) VALUES (1, ?, ?)
             ON CONFLICT (id) DO UPDATE SET specialists = excluded.specialists, set_at = excluded.set_at",
            vec![stored.as_str().into(), now.into()],
        )?;
        // IDs only: the event names who set it, never the list.
        let agent = text(&conn["id"]).unwrap_or_default();
        // At most so many an hour; past that the list still changes, with no event (review low of PR 1283).
        archive::capped_event(
            sql,
            "agent.specialists_set",
            &agent,
            "agent.advertised",
            now,
        )?;
    }
    json(sql)
}

/// Clears the list, at a disconnect.
pub(super) fn clear(sql: &SqlStorage) -> R<()> {
    if has_table(sql, "agent_specialists")? {
        exec(sql, "DELETE FROM agent_specialists", vec![])?;
    }
    Ok(())
}
