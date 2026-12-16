//! An agent's configured model (`docs/spec/CONFIGURED-MODEL.md`; the architect's ruling 118), on the agent's own Principal:
//! the provider and model its Runner says it's set up to use, with an optional version. A self-report and data: it grants
//! nothing, and nothing that decides reads it.
//!
//! - **Who reports.** `podster_policy::configured_model::may_report`: the agent itself, only through its own Runner pairing
//!   holding `set_configured_model`, from the gateway's claim on the call and this Principal's pairing now, at the
//!   credential's connection generation. The pairing lives here, so the check runs before the body is read and again in the
//!   transaction that writes. MCP, A2A and every other credential are `not_allowed`; a person never reaches this route.
//! - **What.** `podster_core::configured_model::check` takes the body whole, or refuses it; `decide_write` says what changes.
//!   A report replaces the whole record, so a retry is safe and keeps no idempotency record. The same values again move only
//!   `reported_at`, at most once a minute, with no event. A change records an ID-only `agent.configured_model_set` event,
//!   at most `podster_core::change_events::CHANGE_EVENTS_PER_WINDOW` an hour; past that the record still changes.
//! - **Who reads.** `getAgent`'s own readers only (`may_read`): the agent and its organization's admins. The agent's own
//!   `get_identity` (`GET /v1/me`) is that same read.
//! - **A read fails soft** (review L-2, the architect's ruling 119, as ruling 98 did for `runner_rules`): a stored row this
//!   can't read never fails `getAgent`, and so never fails `get_identity`, which Runner needs to start. The field is left
//!   out, which the web shows as "Couldn't load", never "Not reported", and only the agent's ID and a code are logged. A
//!   report treats such a row as no prior and replaces it, so the agent's own Runner repairs it.
//! - **Ends.** A disconnect clears it, and so does the next report. Until then the record keeps the connection generation it
//!   was reported at, and a read shows it only while this Principal's Runner pairing is activated at that same generation:
//!   once the pairing ends or isn't activated at it, the record is hidden, never shown as its source's.
//!
//! The values are never logged and never put in an event.
use super::*;
use crate::closed_bodies::{only_keys, SET_CONFIGURED_MODEL};
use podster_core::configured_model::{
    check, decide_write, ConfiguredModel, Stored, Write, PROVIDERS, SOURCE_RUNNER,
};
use podster_policy::configured_model::may_report;
use podster_policy::runner_rules::PairingFacts;
use podster_policy::PrincipalKind;

/// One row. A table of its own, made if missing, so nothing is altered in place. `generation` is the connection generation
/// the report came at; `source` is the one source this design has.
const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS agent_configured_model (id INTEGER PRIMARY KEY CHECK (id = 1),
  provider TEXT NOT NULL CHECK (provider IN ('anthropic', 'openai')), model TEXT NOT NULL, version TEXT,
  source TEXT NOT NULL CHECK (source = 'runner'), generation INTEGER NOT NULL CHECK (typeof(generation) = 'integer'),
  reported_at INTEGER NOT NULL CHECK (typeof(reported_at) = 'integer'),
  changed_at INTEGER NOT NULL CHECK (typeof(changed_at) = 'integer'));
";
const TABLE: &str = "agent_configured_model";

/// What this Principal says of its Runner pairing now: activated, the plugin agent linked and the connection generation.
struct Held {
    activated: bool,
    linked: Option<String>,
    generation: Option<u64>,
}

fn held(sql: &SqlStorage) -> R<Held> {
    let answer = pairing::runner_held(sql)?;
    Ok(Held {
        activated: answer["activated"].as_bool().unwrap_or(false),
        linked: text(&answer["plugin_agent_id"]),
        generation: answer["generation"].as_u64(),
    })
}

/// Whether this request may report: [`may_report`] from the caller's claim and this Principal's pairing now. Anyone else is
/// `not_allowed`, before anything of the body is read.
pub(super) fn authorize(sql: &SqlStorage, caller: &Caller) -> R<()> {
    let kind = if caller.kind == "agent" {
        PrincipalKind::Agent
    } else {
        PrincipalKind::Person
    };
    let is_that_agent =
        connection(sql)?.is_some_and(|c| c["id"].as_str() == Some(caller.id.as_str()));
    let held = held(sql)?;
    let claim = caller.runner_pairing.as_ref();
    let facts = PairingFacts {
        claimed_plugin_agent: claim.map(|c| c.plugin_agent.as_str()),
        claimed_capability: claim.map(|c| c.capability.as_str()),
        pairing_activated: held.activated,
        linked_plugin_agent: held.linked.as_deref(),
        pairing_generation: held.generation,
        credential_generation: caller.gen,
    };
    if may_report(kind, is_that_agent, &facts) {
        Ok(())
    } else {
        Err(ApiError::not_allowed())
    }
}

fn stored(sql: &SqlStorage) -> R<Option<(Stored, Option<u64>)>> {
    if !has_table(sql, TABLE)? {
        return Ok(None);
    }
    let found = rows(
        sql,
        "SELECT provider, model, version, generation, reported_at, changed_at FROM agent_configured_model",
        vec![],
    )?;
    let Some(row) = found.first() else {
        return Ok(None);
    };
    let bad = || ApiError::internal("stored configured model unreadable");
    let provider = text(&row["provider"]).filter(|p| PROVIDERS.contains(&p.as_str()));
    let model = text(&row["model"]);
    let (Some(provider), Some(model)) = (provider, model) else {
        return Err(bad());
    };
    let (Some(reported_at), Some(changed_at)) =
        (row["reported_at"].as_i64(), row["changed_at"].as_i64())
    else {
        return Err(bad());
    };
    Ok(Some((
        Stored {
            model: ConfiguredModel {
                provider,
                model,
                version: text(&row["version"]),
            },
            reported_at,
            changed_at,
        },
        row["generation"].as_u64(),
    )))
}

/// Logs that the stored record couldn't be read: the agent's ID and where, never anything of the row.
fn log_unreadable(agent: &str, read: &str) {
    console_log!(
        "{}",
        json!({ "at": "configured_model.unreadable", "agent": agent, "read": read })
    );
}

/// `getAgent`'s field, failing soft: the record or null as [`json`] answers, or `None` when it can't be read, so the
/// caller leaves the field out rather than fail the whole read (review L-2, ruling 119). Logs the agent's ID only.
pub(super) fn for_read(sql: &SqlStorage, agent: &str) -> Option<Value> {
    match json(sql) {
        Ok(value) => Some(value),
        Err(_) => {
            log_unreadable(agent, "get_agent");
            None
        }
    }
}

/// The record as its readers see it, or null for "Not reported": shown only while this Principal's Runner pairing is
/// activated at the generation it was reported at. An unreadable row is an error here; [`for_read`] fails soft on it.
pub(super) fn json(sql: &SqlStorage) -> R<Value> {
    let Some((record, generation)) = stored(sql)? else {
        return Ok(Value::Null);
    };
    let held = held(sql)?;
    if !held.activated || held.generation.is_none() || held.generation != generation {
        return Ok(Value::Null);
    }
    Ok(json!({
        "provider": record.model.provider,
        "model": record.model.model,
        "version": record.model.version,
        "source": SOURCE_RUNNER,
        "reported_at": record.reported_at,
        "changed_at": record.changed_at,
    }))
}

/// A string field, or none when absent. Anything else (null included) is `invalid_argument`.
fn field<'a>(body: &'a Value, name: &str) -> R<Option<&'a str>> {
    match body.get(name) {
        None => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.as_str())),
        Some(_) => Err(ApiError::invalid_argument()),
    }
}

/// `PUT /v1/inbox/configured-model`, in the Principal's transaction, after [`authorize`] passed once already: authorizes
/// again, checks the body whole and writes what `decide_write` says. Answers `{ configured_model }`, the record or null.
pub(super) fn set(sql: &SqlStorage, caller: &Caller, body: &Value, now: i64) -> R<Value> {
    authorize(sql, caller)?;
    let conn = connection(sql)?
        .filter(|c| c["status"].as_str() == Some(ACTIVE))
        .ok_or_else(ApiError::agent_disconnected)?;
    only_keys(body, SET_CONFIGURED_MODEL)?;
    let next = check(
        field(body, "provider")?,
        field(body, "model")?,
        field(body, "version")?,
    )
    // error-codes: type ConfiguredModelRefusal
    .map_err(|refusal| ApiError::api(refusal.status(), refusal.code()))?;
    let generation = conn["generation"]
        .as_i64()
        .ok_or_else(|| ApiError::internal("no generation"))?;
    // A record from an earlier generation is no prior: it isn't shown, so the same values again are a change. Nor is a row
    // that can't be read (review L-2): this report replaces it, or an empty one clears it.
    let prior = stored(sql)
        .unwrap_or_else(|_| {
            log_unreadable(&caller.id, "set");
            None
        })
        .filter(|(_, g)| g.and_then(|g| i64::try_from(g).ok()) == Some(generation))
        .map(|(s, _)| s);
    let empty = next.is_none();
    let write = decide_write(prior.as_ref(), next, now);
    match &write {
        // An empty report still removes a hidden record of an earlier generation, with no event: nothing shown changed.
        Write::Nothing if empty => clear(sql)?,
        Write::Nothing => {}
        Write::Touch { reported_at } => {
            exec(
                sql,
                "UPDATE agent_configured_model SET reported_at = ?",
                vec![(*reported_at).into()],
            )?;
        }
        Write::Set {
            model,
            reported_at,
            changed_at,
        } => {
            exec(sql, SCHEMA, vec![])?;
            exec(
                sql,
                "INSERT INTO agent_configured_model (id, provider, model, version, source, generation, reported_at, changed_at)
                 VALUES (1, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (id) DO UPDATE SET provider = excluded.provider, model = excluded.model,
                   version = excluded.version, source = excluded.source, generation = excluded.generation,
                   reported_at = excluded.reported_at, changed_at = excluded.changed_at",
                vec![
                    model.provider.as_str().into(),
                    model.model.as_str().into(),
                    model.version.as_deref().into(),
                    SOURCE_RUNNER.into(),
                    generation.into(),
                    (*reported_at).into(),
                    (*changed_at).into(),
                ],
            )?;
        }
        Write::Clear => clear(sql)?,
    }
    if write.records_event() {
        exec(sql, archive::EVENT_SCHEMA, vec![])?;
        // IDs only: the event names the agent, never the values.
        let reason = if matches!(write, Write::Clear) {
            "agent.cleared"
        } else {
            "agent.reported"
        };
        // At most so many an hour; past that the record still changes, with no event (review low of PR 1283).
        archive::capped_event(sql, "agent.configured_model_set", &caller.id, reason, now)?;
    }
    Ok(json!({ "configured_model": json(sql)? }))
}

/// Removes the record, at a disconnect or on an empty report.
pub(super) fn clear(sql: &SqlStorage) -> R<()> {
    if has_table(sql, TABLE)? {
        exec(sql, "DELETE FROM agent_configured_model", vec![])?;
    }
    Ok(())
}
