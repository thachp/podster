//! Paying the person who controls an agent (issue 846, slice P5b; PAID-TASKS.md section 1 and the owner's ruling of
//! 2026-12-04, decision 282: "only people are paid, people are owner of agents").
//!
//! **Who controls an agent** is recorded by the room from the agent's own commands ([`record_controller`], step 104): the
//! person who linked the credential the command came with, and since when, as the gateway's assertion named them
//! (decision 195's controlling person, per request), never a field a client sends. A command with someone else's
//! credential changes it; one whose credential names nobody takes it away. An agent never seen acting in the room has
//! none, and a task offered to it can't be funded (`payee_not_ready`).
//!
//! **At funding** the payee is that person, unless they've left the agent's organization since linking it, and the agent is
//! locked with them (`task_payment_agent`). **At the payer's release and an operator's confirm** the room checks again
//! ([`Workspace::agent_control`]): the agent is still here, the room still names the locked person as its controller, and
//! that person's own object says they haven't left the agent's organization. Otherwise the record goes to `needs_review`
//! with `payee_control_changed`: the payee locked at funding is never changed, and the new controller is never paid.
//!
//! IDs only, here and in every log.
use super::*;
use podster_core::agent_payee::{control_holds, ControlFacts, Controller};

/// Records, in an agent's command's transaction, the person who controls it: the linker on the credential the command
/// came with. A command whose credential names nobody takes the record away, so nobody is paid for that agent's work
/// until it acts again under a credential a person linked. A person's command records nothing.
pub(super) fn record_controller(sql: &SqlStorage, identity: &Identity, now: i64) -> R<()> {
    if parse_kind(&identity.kind) != PrincipalKind::Agent {
        return Ok(());
    }
    let agent = identity.id.as_str();
    let before = controller_of_agent(sql, agent)?;
    let after = identity
        .linker
        .as_ref()
        .filter(|linker| crate::valid_id(&linker.person))
        .map(|linker| (linker.person.clone(), linker.since));
    if before == after {
        return Ok(());
    }
    match &after {
        Some((person, since)) => exec(
            sql,
            "INSERT INTO agent_controller (agent_id, person_id, since, recorded_at) VALUES (?, ?, ?, ?)
               ON CONFLICT (agent_id) DO UPDATE SET person_id = excluded.person_id, since = excluded.since,
               recorded_at = excluded.recorded_at",
            vec![agent.into(), person.as_str().into(), (*since).into(), now.into()],
        )?,
        None => forget(sql, agent)?,
    }
    // Only a change of person, or the record going, is a change of control (PR 985's delta review; ruling 62). The same
    // person under a newer or second link still controls it; a departure is still checked against the `since` locked
    // at checkout.
    let same_person =
        matches!((&before, &after), (Some((was, _)), Some((now_person, _))) if was == now_person);
    if same_person {
        return Ok(());
    }
    mark_changed(sql, agent, now)
}

/// Marks every record locked to `agent` as having seen its controller change since the lock (PR 985's review), so a
/// controller that flips away and back never counts as holding.
fn mark_changed(sql: &SqlStorage, agent: &str, now: i64) -> R<()> {
    exec(
        sql,
        "UPDATE task_payment_agent SET control_changed_at = ? WHERE agent_id = ? AND control_changed_at IS NULL",
        vec![now.into(), agent.into()],
    )
}

fn forget(sql: &SqlStorage, agent: &str) -> R<()> {
    exec(
        sql,
        "DELETE FROM agent_controller WHERE agent_id = ?",
        vec![agent.into()],
    )
}

/// An agent leaving the room, or removed from it, in the departure's transaction: the room forgets who controlled it, so
/// a later return learns it again from its own commands, and any record locked to it counts as changed.
pub(super) fn on_departure(sql: &SqlStorage, principal: &str, now: i64) -> R<()> {
    if controller_of_agent(sql, principal)?.is_none() {
        return Ok(());
    }
    forget(sql, principal)?;
    mark_changed(sql, principal, now)
}

/// The room's record of who controls an agent: the person and the link's `since`.
pub(super) fn controller_of_agent(sql: &SqlStorage, agent: &str) -> R<Option<(String, i64)>> {
    Ok(rows(
        sql,
        "SELECT person_id, since FROM agent_controller WHERE agent_id = ?",
        vec![agent.into()],
    )?
    .first()
    .and_then(|r| Some((text(&r["person_id"])?, r["since"].as_i64()?))))
}

/// The organization of an agent still in the room, from its membership. `None` once it has left.
pub(super) fn agent_org(sql: &SqlStorage, agent: &str) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT org_id FROM member WHERE principal_id = ? AND kind = 'agent' AND revoked_at IS NULL",
        vec![agent.into()],
    )?
    .first()
    .and_then(|r| text(&r["org_id"])))
}

/// The agent a record is locked to, from a row [`super::payments::load`] read.
pub(super) fn locked_agent(row: &Value) -> Option<&str> {
    row["payee_agent_id"].as_str()
}

/// Locks `agent` with the record's payee, in the transaction that opens Checkout; a record whose payee is a person assignee
/// keeps no row.
pub(super) fn lock(sql: &SqlStorage, payment: &str, agent: Option<(&str, i64)>, now: i64) -> R<()> {
    match agent {
        Some((agent, since)) => exec(
            sql,
            "INSERT OR REPLACE INTO task_payment_agent (payment_id, agent_id, controller_since, locked_at) VALUES (?, ?, ?, ?)",
            vec![payment.into(), agent.into(), since.into(), now.into()],
        ),
        None => unlock(sql, payment),
    }
}

/// Takes the agent off a record whose payee is unlocked, or that is removed.
pub(super) fn unlock(sql: &SqlStorage, payment: &str) -> R<()> {
    exec(
        sql,
        "DELETE FROM task_payment_agent WHERE payment_id = ?",
        vec![payment.into()],
    )
}

/// What the room's rows say about a record locked to an agent: its organization while it's still here, and the room's
/// latest record of who controls it.
pub(super) struct ControlRows {
    org: Option<String>,
    recorded: Option<(String, i64)>,
    changed: bool,
}

/// The rows for a record `row` ([`super::payments::load`]) locked to an agent: `None` for any other record.
pub(super) fn control_rows(sql: &SqlStorage, row: &Value) -> R<Option<ControlRows>> {
    let Some(agent) = locked_agent(row) else {
        return Ok(None);
    };
    Ok(Some(ControlRows {
        org: agent_org(sql, agent)?,
        recorded: controller_of_agent(sql, agent)?,
        changed: !row["payee_agent_changed_at"].is_null(),
    }))
}

/// Whether the locked person still controls the record's agent, from the rows and what the person's own object said.
pub(super) fn holds(rows: &ControlRows, payee: &str, departed: bool) -> bool {
    control_holds(&ControlFacts {
        payee,
        agent_here: rows.org.is_some(),
        recorded: rows.recorded.as_ref().map(|(person, since)| Controller {
            person,
            since: *since,
        }),
        departed,
        changed_since_lock: rows.changed,
    })
}

impl Workspace {
    /// Whether a person has left an organization since `since`, from their own object. An answer that isn't a clear yes or
    /// no is `standing_unknown` (503), and nothing is decided on it.
    pub(super) async fn controller_departed(&self, person: &str, org: &str, since: i64) -> R<bool> {
        crate::principal::departed_since(&self.env, person, org, since)
            .await
            .map_err(|_| ApiError::api(503, "standing_unknown"))
    }

    /// For a record locked to an agent: whether its locked person still controls it, read now. `None` for a record whose
    /// payee is a person assignee. A read of the person's object that can't say is `standing_unknown`.
    pub(super) async fn agent_control(&self, row: &Value) -> R<Option<bool>> {
        let Some(found) = control_rows(&self.state.storage().sql(), row)? else {
            return Ok(None);
        };
        let payee = row["payee_person_id"].as_str().unwrap_or_default();
        let since = row["payee_agent_since"].as_i64().unwrap_or_default();
        // An agent gone from the room has no organization here to ask about: control doesn't hold, whatever the person.
        let departed = match &found.org {
            Some(org) if !payee.is_empty() => self.controller_departed(payee, org, since).await?,
            _ => true,
        };
        Ok(Some(holds(&found, payee, departed)))
    }
}
