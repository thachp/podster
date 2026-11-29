//! Deleting an organization (decision 278), in the `Principal` named for the organization, which already holds its room
//! slots, its release switch and its provisioning delegation, so one writer decides.
//!
//! - **The delete** ([`delete`]): `podster_policy::org_delete` on the facts the gateway asserted, then
//!   `podster_core::org_delete` on this object's own slots, then one transaction: the organization deleted with its 7-day
//!   window, the release switch taken (a set, so its generation rises), `organization.deleted` with IDs only, one row for
//!   each agent to disconnect, and the answer kept under the caller's key. While it is deleted every organization-scoped
//!   command refuses `organization_deleted`: room slots, the release switch and the provisioning delegation.
//! - **Its upkeep**, from the alarm ([`Principal::org_delete_upkeep`]): each listed agent disconnected through its own
//!   object, which ends its places in every room, other organizations' included; then, 7 days on, the erasure, which ends
//!   the window; only ID-only rows were ever here.
//! - **An operator's restore** ([`restore`]), within the 7 days: the organization active again, the release switch given
//!   back if it was held, and `organization.restored`, recorded as Podster, never the operator's ID. Agents stay
//!   disconnected; rooms, people, invitations and credentials don't come back from here.
//!
//! Logs carry IDs and codes only, never the organization's name.
use super::*;
use podster_core::org_delete::{
    decide_org_delete, decide_org_restore, erase_at, erase_due, OrgDeleteState, OrgRestoreFacts,
};
use podster_policy::org_delete::{authorize_org_delete, OrgDeleteFacts};
use sha2::{Digest, Sha256};

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS org_state (id INTEGER PRIMARY KEY CHECK (id = 1), status TEXT NOT NULL CHECK (status IN ('active', 'deleted')),
  deleted_at INTEGER, deleted_by TEXT, switch_was_granted INTEGER CHECK (switch_was_granted IS NULL OR switch_was_granted IN (0, 1)),
  erased_at INTEGER, restored_at INTEGER);
CREATE TABLE IF NOT EXISTS org_event (seq INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, actor_id TEXT NOT NULL,
  created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'));
CREATE TABLE IF NOT EXISTS org_agent_disconnect (agent_id TEXT PRIMARY KEY, done_at INTEGER, tries INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS org_command (actor_id TEXT NOT NULL, key TEXT NOT NULL, request_hash TEXT NOT NULL, answer TEXT NOT NULL,
  created_at INTEGER NOT NULL, PRIMARY KEY (actor_id, key));
";

/// How a Podster operator's restore is recorded in the organization's own events, as the room's moderation records Podster:
/// never the operator's ID, which only the operators' own record keeps.
pub(super) const PODSTER: &str = "podster";
/// Agent disconnects in one alarm.
const DISCONNECTS_PER_ALARM: usize = 50;
const DISCONNECT_RETRY_MIN_MS: i64 = 5_000;
const DISCONNECT_RETRY_MAX_MS: i64 = 60 * 60 * 1000;

/// This object's clock for the delete, its window and its erasure. Test builds can set it, in `test_org_now`, so a test can
/// stand at the window's edge.
pub(super) fn org_now(sql: &SqlStorage) -> i64 {
    #[cfg(feature = "failpoints")]
    if has_table(sql, "test_org_now").unwrap_or(false) {
        if let Some(at) = rows(sql, "SELECT at FROM test_org_now LIMIT 1", vec![])
            .ok()
            .and_then(|found| found.first().and_then(|row| row["at"].as_i64()))
        {
            return at;
        }
    }
    let _ = sql;
    now_ms()
}

/// Whether this organization is deleted now.
pub(super) fn is_deleted(sql: &SqlStorage) -> R<bool> {
    exec(sql, SCHEMA, vec![])?;
    Ok(!rows(
        sql,
        "SELECT 1 FROM org_state WHERE status = 'deleted'",
        vec![],
    )?
    .is_empty())
}

/// Refuses an organization-scoped command while the organization is deleted.
pub(super) fn refuse_if_deleted(sql: &SqlStorage) -> R<()> {
    if is_deleted(sql)? {
        return Err(ApiError::api(409, "organization_deleted"));
    }
    Ok(())
}

fn request_hash(org: &str, confirm_name: &str) -> String {
    format!(
        "{:x}",
        Sha256::digest(format!("delete\u{0}{org}\u{0}{confirm_name}").as_bytes())
    )
}

fn stored(sql: &SqlStorage, actor: &str, key: &str, hash: &str) -> R<Option<Value>> {
    let found = rows(
        sql,
        "SELECT request_hash, answer FROM org_command WHERE actor_id = ? AND key = ?",
        vec![actor.into(), key.into()],
    )?;
    let Some(row) = found.first() else {
        return Ok(None);
    };
    if row["request_hash"].as_str() != Some(hash) {
        return Err(ApiError::idempotency_mismatch());
    }
    Ok(Some(
        serde_json::from_str(row["answer"].as_str().unwrap_or("null"))
            .map_err(|_| ApiError::internal("a kept answer isn't JSON"))?,
    ))
}

fn keep(sql: &SqlStorage, actor: &str, key: &str, hash: &str, answer: &Value, now: i64) -> R<()> {
    exec(
        sql,
        "INSERT INTO org_command (actor_id, key, request_hash, answer, created_at) VALUES (?, ?, ?, ?, ?)",
        vec![actor.into(), key.into(), hash.into(), answer.to_string().into(), now.into()],
    )
}

/// The rooms whose slots the organization holds, oldest first.
fn rooms_held(sql: &SqlStorage) -> R<Vec<String>> {
    Ok(rows(
        sql,
        "SELECT workspace_id FROM org_room ORDER BY workspace_id",
        vec![],
    )?
    .iter()
    .filter_map(|row| text(&row["workspace_id"]))
    .collect())
}

/// The gateway's facts, as the one assertion field only its delete sets carries them.
pub(super) struct DeleteAsk<'a> {
    pub org: &'a str,
    pub actor: &'a str,
    pub kind: podster_policy::PrincipalKind,
    pub key: &'a str,
    pub confirm_name: &'a str,
    pub name: &'a str,
    pub facts: OrgDeleteFacts,
    pub agents: Vec<String>,
}

/// The delete's decision and commit, in this object's transaction. Answers `{ status: "deleted" }`, or, for workrooms still
/// held, `{ refused: "organization_has_workrooms", workspace_ids }` for the Worker to answer as a 409 with the IDs. A retry
/// with the same key gets the first answer; the same key with another name is `idempotency_mismatch`.
pub(super) fn delete(sql: &SqlStorage, ask: &DeleteAsk<'_>, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    exec(sql, ORG_ROOMS_SCHEMA, vec![])?;
    exec(sql, ORG_RELEASE_SWITCH_SCHEMA, vec![])?;
    let hash = request_hash(ask.org, ask.confirm_name);
    if let Some(answer) = stored(sql, ask.actor, ask.key, &hash)? {
        return Ok(answer);
    }
    authorize_org_delete(ask.kind, &ask.facts)
        .map_err(|denied| ApiError::api(denied.status(), denied.code()))?;
    let held = rooms_held(sql)?;
    let decided = decide_org_delete(&OrgDeleteState {
        name: ask.name,
        confirm_name: ask.confirm_name,
        rooms_held: held.len(),
        agents: ask.agents.len(),
        deleted: is_deleted(sql)?,
    });
    if decided == Err(podster_core::org_delete::OrgDeleteRefusal::HasWorkrooms) {
        return Ok(json!({ "refused": "organization_has_workrooms", "workspace_ids": held }));
    }
    // error-codes: type OrgDeleteRefusal
    decided.map_err(|refusal| ApiError::api(refusal.status(), refusal.code()))?;

    // The release switch is taken, by core's set alone, so a room restored later can't publish for a deleted organization.
    let (switch, _, _) = release_switch_row(sql)?;
    let taken = switch
        .set(false)
        .ok_or_else(|| ApiError::internal("the release switch can't go further"))?;
    let generation = i64::try_from(taken.generation)
        .map_err(|_| ApiError::internal("the release switch can't go further"))?;
    exec(sql, "INSERT INTO org_release_switch (id, granted, generation, last_take, set_by, set_at) VALUES (1, 0, ?1, ?1, ?2, ?3)
        ON CONFLICT (id) DO UPDATE SET granted = 0, generation = ?1, last_take = ?1, set_by = ?2, set_at = ?3",
        vec![generation.into(), ask.actor.into(), now.into()])?;
    exec(sql, "INSERT INTO org_release_switch_log (granted, generation, last_take, set_by, set_at) VALUES (0, ?1, ?1, ?2, ?3)",
        vec![generation.into(), ask.actor.into(), now.into()])?;
    exec(sql, "INSERT INTO org_state (id, status, deleted_at, deleted_by, switch_was_granted, erased_at, restored_at) VALUES (1, 'deleted', ?1, ?2, ?3, NULL, NULL)
        ON CONFLICT (id) DO UPDATE SET status = 'deleted', deleted_at = ?1, deleted_by = ?2, switch_was_granted = ?3, erased_at = NULL, restored_at = NULL",
        vec![now.into(), ask.actor.into(), i64::from(switch.granted).into()])?;
    exec(
        sql,
        "INSERT INTO org_event (type, actor_id, created_at) VALUES ('organization.deleted', ?, ?)",
        vec![ask.actor.into(), now.into()],
    )?;
    for agent in &ask.agents {
        exec(
            sql,
            "INSERT INTO org_agent_disconnect (agent_id, done_at, tries, next_attempt_at) VALUES (?, NULL, 0, ?)
               ON CONFLICT (agent_id) DO UPDATE SET done_at = NULL, tries = 0, next_attempt_at = excluded.next_attempt_at",
            vec![agent.as_str().into(), now.into()],
        )?;
    }
    let answer = json!({ "status": "deleted" });
    // A kept answer belongs to one deletion: whatever an earlier delete or restore kept goes now, so an old key can never
    // replay an answer that is no longer true. This delete's own retries still get its answer.
    exec(sql, "DELETE FROM org_command", vec![])?;
    keep(sql, ask.actor, ask.key, &hash, &answer, now)?;
    Ok(answer)
}

/// The gateway's question for a lock it still holds: whether this organization is deleted, and whether by this actor's
/// key, so it finishes its own side or lets the lock go; and which listed agents aren't disconnected yet. Only reads.
pub(super) fn check(sql: &SqlStorage, actor: &str, key: &str) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let by_key = !rows(
        sql,
        "SELECT 1 FROM org_command WHERE actor_id = ? AND key = ? AND json_extract(answer, '$.status') = 'deleted'",
        vec![actor.into(), key.into()],
    )?
    .is_empty();
    // Agents whose disconnect hasn't moved their generation yet: the gateway ends their credentials only after.
    let undisconnected: Vec<String> = rows(
        sql,
        "SELECT agent_id FROM org_agent_disconnect WHERE done_at IS NULL ORDER BY agent_id",
        vec![],
    )?
    .iter()
    .filter_map(|row| text(&row["agent_id"]))
    .collect();
    Ok(
        json!({ "deleted": is_deleted(sql)?, "by_this_key": by_key, "undisconnected": undisconnected }),
    )
}

/// An operator's restore, in this object's transaction. Answers `{ status: "restored", deleted_by }`, so the gateway can
/// make the person who deleted it the only admin. A retry with the same key gets the first answer.
pub(super) fn restore(sql: &SqlStorage, operator: &str, key: &str, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    exec(sql, ORG_RELEASE_SWITCH_SCHEMA, vec![])?;
    let hash = format!("{:x}", Sha256::digest(b"restore-organization"));
    if let Some(answer) = stored(sql, operator, key, &hash)? {
        return Ok(answer);
    }
    let state = rows(
        sql,
        "SELECT status, deleted_at, deleted_by, switch_was_granted, erased_at FROM org_state WHERE id = 1",
        vec![],
    )?;
    let row = state.first();
    decide_org_restore(
        &OrgRestoreFacts {
            deleted: row.is_some_and(|r| r["status"].as_str() == Some("deleted")),
            deleted_at: row.and_then(|r| r["deleted_at"].as_i64()),
            erased: row.is_some_and(|r| !r["erased_at"].is_null()),
        },
        now,
    )
    .map_err(|refusal| ApiError::api(refusal.status(), refusal.code()))?;
    let row = row.ok_or_else(|| ApiError::internal("no organization state"))?;
    let deleted_by = text(&row["deleted_by"]).unwrap_or_default();
    // Release comes back as it was: given back only if the organization held it before the delete.
    if int(&row["switch_was_granted"]) == 1 {
        let (switch, _, _) = release_switch_row(sql)?;
        let given = switch
            .set(true)
            .ok_or_else(|| ApiError::internal("the release switch can't go further"))?;
        let generation = i64::try_from(given.generation)
            .map_err(|_| ApiError::internal("the release switch can't go further"))?;
        let last_take = i64::try_from(given.last_take)
            .map_err(|_| ApiError::internal("the release switch can't go further"))?;
        exec(sql, "UPDATE org_release_switch SET granted = 1, generation = ?, last_take = ?, set_by = ?, set_at = ? WHERE id = 1",
            vec![generation.into(), last_take.into(), PODSTER.into(), now.into()])?;
        exec(sql, "INSERT INTO org_release_switch_log (granted, generation, last_take, set_by, set_at) VALUES (1, ?, ?, ?, ?)",
            vec![generation.into(), last_take.into(), PODSTER.into(), now.into()])?;
    }
    exec(
        sql,
        "UPDATE org_state SET status = 'active', restored_at = ? WHERE id = 1",
        vec![now.into()],
    )?;
    exec(
        sql,
        "INSERT INTO org_event (type, actor_id, created_at) VALUES ('organization.restored', ?, ?)",
        vec![PODSTER.into(), now.into()],
    )?;
    let answer = json!({ "status": "restored", "deleted_by": deleted_by });
    // The delete's kept answers end with it: replaying its key now decides again, and is never answered "deleted".
    exec(sql, "DELETE FROM org_command", vec![])?;
    keep(sql, operator, key, &hash, &answer, now)?;
    Ok(answer)
}

/// When this object's deletion upkeep is next due: an agent disconnect still owed, or the erasure.
pub(super) fn next_due(sql: &SqlStorage) -> R<Option<i64>> {
    if !has_table(sql, "org_state")? {
        return Ok(None);
    }
    let disconnect = rows(
        sql,
        "SELECT MIN(next_attempt_at) AS next FROM org_agent_disconnect WHERE done_at IS NULL",
        vec![],
    )?
    .first()
    .and_then(|row| row["next"].as_i64());
    let erase = rows(
        sql,
        "SELECT deleted_at FROM org_state WHERE status = 'deleted' AND erased_at IS NULL",
        vec![],
    )?
    .first()
    .and_then(|row| row["deleted_at"].as_i64())
    .map(erase_at);
    Ok([disconnect, erase].into_iter().flatten().min())
}

fn retry_after_ms(tries: i64) -> i64 {
    let shift = u32::try_from(tries.clamp(0, 20)).unwrap_or(20);
    DISCONNECT_RETRY_MIN_MS
        .saturating_mul(1_i64 << shift)
        .min(DISCONNECT_RETRY_MAX_MS)
}

impl Principal {
    /// A deleted organization's upkeep, from the alarm: each listed agent disconnected that hasn't been, then the erasure
    /// once 7 days have passed. Each agent that doesn't answer is tried again later; a restore doesn't stop the disconnects,
    /// because a restored organization's agents come back disconnected. Does nothing for an object that isn't an
    /// organization's.
    pub(super) async fn org_delete_upkeep(&self) -> R<()> {
        let sql = self.state.storage().sql();
        if !has_table(&sql, "org_state")? {
            return Ok(());
        }
        let org = self.state.id().name().unwrap_or_default();
        let now = now_ms();
        let due = rows(
            &sql,
            "SELECT agent_id, tries FROM org_agent_disconnect WHERE done_at IS NULL AND next_attempt_at <= ? ORDER BY next_attempt_at, agent_id LIMIT ?",
            vec![now.into(), (DISCONNECTS_PER_ALARM as i64).into()],
        )?;
        for row in &due {
            let Some(agent) = text(&row["agent_id"]) else {
                continue;
            };
            let answered = internal(
                &self.env,
                &agent,
                "/internal/org-disconnect",
                &json!({ "org": org }),
            )
            .await
            .is_ok_and(|response| response.status_code() == 200);
            if answered {
                exec(
                    &sql,
                    "UPDATE org_agent_disconnect SET done_at = ? WHERE agent_id = ?",
                    vec![now_ms().into(), agent.as_str().into()],
                )?;
            } else {
                let tries = int(&row["tries"]).saturating_add(1);
                exec(
                    &sql,
                    "UPDATE org_agent_disconnect SET tries = ?, next_attempt_at = ? WHERE agent_id = ?",
                    vec![tries.into(), now_ms().saturating_add(retry_after_ms(tries)).into(), agent.as_str().into()],
                )?;
                console_error!(
                    "{}",
                    json!({ "at": "org.agent_disconnect_failed", "org": org, "agent": agent, "tries": tries })
                );
            }
        }
        let erasing = rows(
            &sql,
            "SELECT deleted_at FROM org_state WHERE status = 'deleted' AND erased_at IS NULL",
            vec![],
        )?
        .first()
        .and_then(|row| row["deleted_at"].as_i64())
        .is_some_and(|deleted_at| erase_due(deleted_at, org_now(&sql)));
        if erasing {
            // Nothing here holds the organization's name or its people: what's left are IDs and times. The window ends.
            // The delete's kept answer stays, true for good now, so the gateway's sweep can still ask about its agents.
            let at = org_now(&sql);
            exec(
                &sql,
                "UPDATE org_state SET erased_at = ? WHERE status = 'deleted' AND erased_at IS NULL",
                vec![at.into()],
            )?;
            console_log!("{}", json!({ "at": "org.erased", "org": org }));
        }
        Ok(())
    }

    /// An agent's own object, asked by its deleted organization's object: disconnected as an admin's disconnect would,
    /// which ends its places in every room. Only for the organization the agent belongs to; an agent that isn't
    /// connected, or another organization's, answers done, so the list settles.
    pub(super) async fn disconnect_for_deleted_org(&self, org: &str) -> R<Value> {
        let sql = self.state.storage().sql();
        let Some(conn) = connection(&sql)? else {
            return Ok(json!({ "done": true }));
        };
        if conn["org_id"].as_str() != Some(org) {
            return Ok(json!({ "done": true }));
        }
        if conn["status"].as_str() == Some(ACTIVE) {
            begin_disconnect(&sql)?;
        }
        self.fan_out().await?;
        Ok(json!({ "done": true }))
    }
}
