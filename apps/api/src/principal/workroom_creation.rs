//! An agent's workroom-creation grant (issue 972), on its Principal: whether a person who administers the agent's
//! organization lets it create workrooms there through `create_workroom`. The default, with no row, is no. Only such a
//! person gives or takes it back, never the agent, which can't vouch for itself
//! (`podster_policy::workroom_creation::may_set_workroom_creation`), the same rule and shape as the participation policy.
//!
//! The grant names the organization it was given for, the agent's own, and a creation is checked against it
//! (`podster_policy::workroom_creation::may_agent_create_workroom`), so it can't carry over to anywhere else. A disconnect
//! takes it back, so a grant never outlives the connection it was given for. Every change, the reset included, leaves an
//! audit row with IDs and yes/no only.
use super::*;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS workroom_creation (id INTEGER PRIMARY KEY CHECK (id = 1), allowed INTEGER NOT NULL, org_id TEXT NOT NULL,
  set_by TEXT NOT NULL, set_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS workroom_creation_audit (seq INTEGER PRIMARY KEY, prior INTEGER NOT NULL, allowed INTEGER NOT NULL,
  org_id TEXT NOT NULL, actor_id TEXT NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL);
";

/// Audit rows kept per agent. Older ones go first, so a flood of changes can't grow the object without end.
const AUDIT_KEPT: i64 = 200;
/// The actor recorded when Podster itself takes the grant back.
const SYSTEM: &str = "system";

fn row(sql: &SqlStorage) -> R<Option<Value>> {
    if !has_table(sql, "workroom_creation")? {
        return Ok(None);
    }
    Ok(rows(
        sql,
        "SELECT allowed, org_id, set_at FROM workroom_creation",
        vec![],
    )?
    .into_iter()
    .next())
}

/// The organization the grant is for, while it's given. A missing row, or one that says no, is no grant.
pub(super) fn granted_org(sql: &SqlStorage) -> R<Option<String>> {
    Ok(row(sql)?
        .filter(|r| int(&r["allowed"]) == 1)
        .and_then(|r| text(&r["org_id"])))
}

/// `{ allowed, set_at }`, for the agent and its organization's admins.
pub(super) fn json(sql: &SqlStorage) -> R<Value> {
    let set_at = row(sql)?.map_or(Value::Null, |r| r["set_at"].clone());
    Ok(json!({ "allowed": granted_org(sql)?.is_some(), "set_at": set_at }))
}

fn write(sql: &SqlStorage, allowed: bool, org: &str, actor: &str, reason: &str, now: i64) -> R<()> {
    exec(sql, SCHEMA, vec![])?;
    let prior = granted_org(sql)?.is_some();
    exec(
        sql,
        "INSERT OR REPLACE INTO workroom_creation (id, allowed, org_id, set_by, set_at) VALUES (1, ?, ?, ?, ?)",
        vec![i64::from(allowed).into(), org.into(), actor.into(), now.into()],
    )?;
    exec(
        sql,
        "INSERT INTO workroom_creation_audit (prior, allowed, org_id, actor_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        vec![i64::from(prior).into(), i64::from(allowed).into(), org.into(), actor.into(), reason.into(), now.into()],
    )?;
    exec(
        sql,
        "DELETE FROM workroom_creation_audit WHERE seq <= (SELECT MAX(seq) FROM workroom_creation_audit) - ?",
        vec![AUDIT_KEPT.into()],
    )?;
    Ok(())
}

/// Sets the grant from `{ "allowed": true | false }` and nothing else, for the agent's organization `org`. The caller has
/// already checked who may, and that the connection is active. Setting the same value again still records who confirmed it.
pub(super) fn set(sql: &SqlStorage, actor: &str, org: &str, body: &Value, now: i64) -> R<Value> {
    let fields = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    if fields.keys().any(|k| k != "allowed") {
        return Err(ApiError::invalid_argument());
    }
    let allowed = body["allowed"]
        .as_bool()
        .ok_or_else(ApiError::invalid_argument)?;
    write(sql, allowed, org, actor, "owner.set", now)?;
    json(sql)
}

/// Taken back on a disconnect. Nothing is written for an agent that holds no grant.
pub(super) fn reset(sql: &SqlStorage, now: i64) -> R<()> {
    let Some(org) = granted_org(sql)? else {
        return Ok(());
    };
    write(sql, false, &org, SYSTEM, "disconnect", now)
}

/// The audit rows, newest first, for the agent's organization's admins.
pub(super) fn audit(sql: &SqlStorage) -> R<Value> {
    if !has_table(sql, "workroom_creation_audit")? {
        return Ok(json!({ "entries": [] }));
    }
    let entries = rows(
        sql,
        "SELECT prior, allowed, actor_id, reason, created_at FROM workroom_creation_audit ORDER BY seq DESC",
        vec![],
    )?
    .into_iter()
    .map(|r| {
        json!({
            "prior": int(&r["prior"]) == 1,
            "allowed": int(&r["allowed"]) == 1,
            "actor_id": r["actor_id"],
            "reason": r["reason"],
            "created_at": r["created_at"],
        })
    })
    .collect::<Vec<_>>();
    Ok(json!({ "entries": entries }))
}
