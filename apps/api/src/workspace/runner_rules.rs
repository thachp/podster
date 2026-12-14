//! A room's Runner rules (issue 1046; docs/spec/RUNNER-POLICY.md; the architect's ruling 89): rules a room's owner or a
//! human admin sets, which only ever narrow what a machine's own policy allows, and what each agent's Runner reported of
//! applying them. `podster_core::runner_rules` decides what a write or a confirmation does and `podster_policy::runner_rules`
//! who may make it. The room step `runner_rules` (`src/migrations/room/0118_runner_rules.sql`) makes the tables; this module
//! reads and writes their rows and nothing else.
//!
//! - **Rules** (`getRunnerRules`, `setRunnerRules`): read by anyone taking part, set by the owner or a human admin as a
//!   person. A change moves the revision and the policy version, records `runner_rules.changed` (IDs only, notifying no
//!   person) and puts it in the inbox of every agent taking part, so an idle Runner reads and confirms. The server stores
//!   what the person set and never computes an effective policy.
//! - **Confirmations** (`confirmRunnerRules`): only an agent taking part, for itself, calling through its own Runner pairing
//!   that holds `confirm_runner_rules`. Rust decides that from the agent's Principal's pairing state now (the #1046
//!   server-slice gate (1); [`PairingFacts`]), never from the model's words or another of the agent's credentials. No room
//!   event, no policy version, and archived rooms still take them.
//! - **The protective count** (decision 6, gate (5)): at most `CONFIRM_LIMIT` (60) confirmations per agent per room in
//!   `CONFIRM_WINDOW_MS` (10 minutes), counted in this Durable Object's **memory only** ([`count_confirmation`]), once a
//!   confirmation passed authority, wasn't a replay and its body was valid. It resets
//!   when the object restarts or is evicted, so it bounds a burst, not a total. It isn't authority, so nothing durable
//!   holds it: the status row only moves forward, whatever the count.
//! - **Status** (`listRunnerRulesStatus`, `getRunnerRulesStatus`): the room learns status, code, confirmed revision and
//!   time. The effective summary (ruling 89 (1)) goes only to a person who controls the agent: an admin of the agent's
//!   organization now, from the gateway's current membership read (`admin_orgs`) against the organization the room holds
//!   the agent in (gate (3)). So does `confirmed_repository_id` (decision 7 as ruled 2026-12-14, ruling 103): the GitHub
//!   repository ID the agent's Runner last confirmed at the terminal, reported with an Applied, which the web compares
//!   with the room's linked repository to show "Changed. Confirm it in your terminal". Never a name or a link, and never
//!   to the room. The step `runner_rules_repo` (`0129_runner_rules_repo.sql`) adds its column.
//! - **The accept gate** ([`require_accept_gate`], gate (2)): an agent that confirmed here before, or whose accept proves
//!   a Runner pairing holding `get_runner_rules` (ruling 105: the gateway's `runner_pairing` claim on `accept_task`, checked
//!   against the agent's Principal's pairing now), can't accept a task while the current revision isn't applied
//!   (`runner_rules_pending`), decided by core's `accept_gate` in `acceptTask`'s own transaction.
//! - **The held marker** ([`mark_held`], the amendment to ruling 105): when the gate holds an accept whose request proved
//!   such a pairing for an agent that never confirmed here, a small transaction of its own, after the refused accept rolled
//!   back, records the agent's ID with when and at which revision (`runner_rules_held`, the step `runner_rules_held`,
//!   `0130_runner_rules_held.sql`). It is a state row, not an event: no room member reads it as a room fact, and only
//!   Today's attention read ([`attention`]) uses it, to list that agent as Pending to its controller. It never authorizes:
//!   the accept gate keeps deciding from the request and the status row now. A confirmation that writes the agent's status
//!   row deletes it, since the row then speaks for the agent.
//! - **Departure** ([`on_departure`], gate (4)): an agent's status row and held marker are deleted in the transaction that
//!   removes it from the room, whatever the path, and when a room deletion ends every place; it comes back as Pending if
//!   it rejoins.
//!
//! **The tables' CHECKs are looser than core** (gate (6)): they hold types, ranges and the character sets, while
//! `RunnerRules::from_stored` holds the canonical form (tools in order and each once, hosts sorted, unique and each a host
//! Runner would take). Only this module writes the rows, and only from core's decisions, so a row the CHECKs let through but
//! core couldn't have written is corrupt: every rules read refuses it (`internal_error`), never reading it as "no rules".
//! `getTask` alone fails soft ([`with_task`]), so one bad row can't fail every task read in the room.
//!
//! Only [`with_task`] logs, one fixed line naming the room's ID when its row can't be read; nothing else here does. Rules,
//! hosts and tools are never in a log line, an event, an audit row or an inbox event: the audit row holds the revision only.
use super::*;
use podster_core::runner_rules::{
    accept_gate, check_keys, check_rules, decide_confirm, decide_set, marks_held,
    over_confirm_limit, status, ConfirmOutcome, Confirmation, Current, EffectiveSummary, FailCode,
    RepoReport, RulesDraft, RulesError, RunnerRules, SetOutcome, Status, StatusRow, CHANGED,
    CONFIRM_WINDOW_MS, MAX_REPO_ID, SCHEMA,
};
use podster_policy::runner_rules::{
    authorize_agent_status, authorize_paired_confirm, controls_agent, may_list_status,
    may_read_rules, may_see_effective, may_set_rules, proves_rules_reader, PairingFacts,
};
use std::collections::HashMap;

/// Erased with a deleted room's content (`room_delete::erase_if_due`), before the core tables. The room's rules, each
/// agent's confirmation status and the held markers: room settings and agent IDs, times, revisions and codes, naming no
/// other table.
pub(super) const ERASED: &[&str] = &["runner_rules", "runner_rules_status", "runner_rules_held"];

/// A confirmation body's keys: the revision, the outcome, a code, the effective summary's five fields and the repository
/// its Runner last confirmed (ruling 103).
const CONFIRM_KEYS: [&str; 9] = [
    "revision",
    "outcome",
    "code",
    "attended",
    "shell",
    "outputs_held",
    "run_limit_minutes",
    "allowed_sites",
    "repository",
];

thread_local! {
    /// Confirmations counted per room and agent, as the times they were taken. Memory only: see the module's note.
    static CONFIRMATIONS: RefCell<HashMap<(String, String), Vec<i64>>> = RefCell::new(HashMap::new());
}

/// Counts one confirmation by `agent` in `room` at `now` against core's protective count, or refuses it `rate_limited`
/// once `CONFIRM_LIMIT` are already in the last `CONFIRM_WINDOW_MS`. Times past the window are dropped as it goes, so the
/// map stays small. In memory only, so a restart forgets it (gate (5)).
pub(super) fn count_confirmation(room: &str, agent: &str, now: i64) -> R<()> {
    CONFIRMATIONS.with(|counts| {
        let mut counts = counts.borrow_mut();
        let since = now.saturating_sub(CONFIRM_WINDOW_MS);
        counts.retain(|_, times| {
            times.retain(|t| *t > since);
            !times.is_empty()
        });
        let key = (room.to_string(), agent.to_string());
        let times = counts.entry(key).or_default();
        let sent = u32::try_from(times.len()).unwrap_or(u32::MAX);
        over_confirm_limit(sent).map_err(|e| refusal(&e))?;
        times.push(now);
        Ok(())
    })
}

/// A refusal from core as the API answers it. An `invalid_argument` names its field, never what was sent.
fn refusal(error: &RulesError) -> ApiError {
    match error {
        RulesError::InvalidArgument(field) => {
            ApiError::api(400, "invalid_argument").with_details(json!({ "field": field }))
        }
        RulesError::VersionConflict => {
            ApiError::from_core(&podster_core::CoreError::VersionConflict)
        }
        RulesError::WorkspaceArchived => ApiError::workspace_archived(),
        RulesError::RateLimited => {
            ApiError::api(429, "rate_limited").retry_after(CONFIRM_WINDOW_MS / 1000)
        }
        RulesError::RunnerRulesPending => ApiError::api(409, "runner_rules_pending"),
    }
}

/// A corrupt row: a fixed sentence, logged and answered as `internal_error`. Nothing of the row is in it.
fn unreadable() -> ApiError {
    ApiError::internal("a runner rules row is unreadable")
}

/// The person-only refusal: an agent credential is refused before anything else.
fn person_only(caller: &Caller) -> R<()> {
    if caller.kind == PrincipalKind::Person {
        Ok(())
    } else {
        Err(ApiError::api(403, "person_only"))
    }
}

fn flag_of(value: &Value) -> Option<bool> {
    match value.as_i64() {
        Some(0) => Some(false),
        Some(1) => Some(true),
        _ => None,
    }
}

fn opt_text(value: &Value) -> Option<Option<&str>> {
    match value {
        Value::Null => Some(None),
        Value::String(text) => Some(Some(text.as_str())),
        _ => None,
    }
}

/// The room's rules and revision now: revision 0 with no rules for a room with no row. A row core couldn't have written is
/// refused, never read as no rules.
pub(super) fn current(sql: &SqlStorage) -> R<Current> {
    let found = rows(
        sql,
        "SELECT revision, schema, require_attended, tools, network, outputs_review, max_run_minutes FROM runner_rules",
        vec![],
    )?;
    let Some(row) = found.first() else {
        return Ok(Current::default());
    };
    let revision = row["revision"]
        .as_i64()
        .and_then(|r| u64::try_from(r).ok())
        .filter(|r| *r >= 1)
        .ok_or_else(unreadable)?;
    if row["schema"].as_i64() != Some(i64::from(SCHEMA)) {
        return Err(unreadable());
    }
    let minutes = match &row["max_run_minutes"] {
        Value::Null => None,
        value => Some(value.as_i64().ok_or_else(unreadable)?),
    };
    let rules = RunnerRules::from_stored(
        flag_of(&row["require_attended"]).ok_or_else(unreadable)?,
        opt_text(&row["tools"]).ok_or_else(unreadable)?,
        opt_text(&row["network"]).ok_or_else(unreadable)?,
        flag_of(&row["outputs_review"]).ok_or_else(unreadable)?,
        minutes,
    )
    .ok_or_else(unreadable)?;
    Ok(Current { revision, rules })
}

/// `getTask`'s `runner_rules_revision`: the room's revision now, 0 for none, from the same read as the task (decision 5).
/// An integer from room state, never the rules, or null when the room's rules can't be read: unknown, never none.
///
/// **A failed read fails soft here** (PR 1098's review; the architect's ruling 98): it never fails the task read, which every
/// participant and every Runner makes. The row's own revision is answered when that column alone still reads as a whole
/// revision, so a Runner sees a revision above what it holds, asks `getRunnerRules`, which refuses the row
/// (`internal_error`), and its task waits rather than run without the rules. Otherwise, a corrupt revision or a read the
/// storage itself failed, the answer is null, never 0: Runner reads a null revision as unavailable and runs nothing on it
/// (RUNNER-POLICY.md, "A revision Runner can't read waits"). The room's ID is logged, nothing of the row.
pub(super) fn with_task(sql: &SqlStorage, mut read: Value) -> R<Value> {
    if read["task"].is_object() {
        let revision = match current(sql) {
            Ok(now) => Some(now.revision),
            Err(_) => {
                let room = super::objects::room_id(sql).unwrap_or_default();
                console_log!(
                    "{}",
                    json!({ "at": "runner_rules.unreadable", "room": room, "read": "get_task" })
                );
                stored_revision(sql)
            }
        };
        read["task"]["runner_rules_revision"] = json!(revision);
    }
    Ok(read)
}

/// The revision column of a row that `current` refused, when it alone reads as a revision of at least 1. `None` for
/// anything else, a failed read or no row included: `current` failed, so "none" isn't known and is never answered.
fn stored_revision(sql: &SqlStorage) -> Option<u64> {
    rows(sql, "SELECT revision FROM runner_rules", vec![])
        .ok()
        .and_then(|found| found.first().and_then(|row| row["revision"].as_i64()))
        .and_then(|r| u64::try_from(r).ok())
        .filter(|r| *r >= 1)
}

fn rules_json(rules: &RunnerRules) -> Value {
    json!({
        "require_attended": rules.require_attended,
        "tools": rules.tool_names(),
        "network": rules.network,
        "outputs_review": rules.outputs_review,
        "max_run_minutes": rules.max_run_minutes,
    })
}

/// `getRunnerRules`: the rules, for anyone taking part, person or agent, guests included. `policy_version` and `can` only to
/// whoever may change them, and `updated_at` only to people.
pub(super) fn read(sql: &SqlStorage, caller: &Caller) -> R<Value> {
    if !may_read_rules(caller) {
        return Err(ApiError::workspace_not_found());
    }
    let now = current(sql)?;
    let mut answer = json!({
        "workspace_id": super::objects::room_id(sql)?,
        "revision": now.revision,
        "schema": SCHEMA,
        "rules": rules_json(&now.rules),
    });
    // When the rules were last changed, for the web's "saved" time; null for a room nobody set them in. People only: Runner
    // refuses an answer with a key it doesn't know (`runner_update_needed`), so an agent's answer keeps the shape it reads.
    if caller.kind == PrincipalKind::Person {
        answer["updated_at"] = json!(rows(sql, "SELECT updated_at FROM runner_rules", vec![])?
            .first()
            .and_then(|row| row["updated_at"].as_i64()));
    }
    if may_set_rules(caller) {
        answer["policy_version"] =
            json!(rows(sql, "SELECT policy_version FROM workspace", vec![])?
                .first()
                .map_or(0, |row| int(&row["policy_version"])));
        answer["can"] = json!({ "change": true });
    }
    Ok(answer)
}

/// A rule field as sent: absent narrows nothing; present, it must be the type the contract says, else `invalid_argument`
/// naming the field.
fn draft_of(body: &Value) -> Result<RulesDraft, RulesError> {
    let object = body
        .as_object()
        .ok_or(RulesError::InvalidArgument("rules"))?;
    check_keys(object.keys().map(String::as_str))?;
    let boolean = |name: &'static str| match object.get(name) {
        None => Ok(false),
        Some(Value::Bool(b)) => Ok(*b),
        Some(_) => Err(RulesError::InvalidArgument(name)),
    };
    let list = |name: &'static str| match object.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| {
                item.as_str()
                    .map(str::to_string)
                    .ok_or(RulesError::InvalidArgument(name))
            })
            .collect::<Result<Vec<_>, _>>()
            .map(Some),
        Some(_) => Err(RulesError::InvalidArgument(name)),
    };
    let max_run_minutes = match object.get("max_run_minutes") {
        None | Some(Value::Null) => None,
        Some(value) => Some(
            value
                .as_i64()
                .ok_or(RulesError::InvalidArgument("max_run_minutes"))?,
        ),
    };
    Ok(RulesDraft {
        require_attended: boolean("require_attended")?,
        tools: list("tools")?,
        network: list("network")?,
        outputs_review: boolean("outputs_review")?,
        max_run_minutes,
    })
}

/// Every agent taking part in the room now.
fn agents_here(sql: &SqlStorage) -> R<Vec<String>> {
    Ok(rows(
        sql,
        "SELECT principal_id FROM member WHERE kind = 'agent' AND revoked_at IS NULL ORDER BY principal_id",
        vec![],
    )?
    .iter()
    .filter_map(|r| text(&r["principal_id"]))
    .collect())
}

/// `setRunnerRules`: the whole set of rules, for the room's owner or a human admin, as a person (`ManageRoom`), at the
/// room's policy version. A change, a removal included, moves the revision and the policy version with an audit row that
/// holds only the revisions, and records `runner_rules.changed`, IDs only, delivered to every agent taking part and no
/// person. Saving what's there changes nothing. Answers as `getRunnerRules`.
pub(super) fn handle_set(sql: &SqlStorage, caller: &Caller, body: &Value, now: i64) -> R<Value> {
    person_only(caller)?;
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageRoom))?;
    if !may_set_rules(caller) {
        return Err(ApiError::not_allowed());
    }
    // The contract's fields, answered as core's own check answers an unknown key.
    only_keys(body, crate::closed_bodies::SET_RUNNER_RULES)
        .map_err(|_| refusal(&RulesError::InvalidArgument("rules")))?;
    let next = draft_of(body)
        .and_then(|draft| check_rules(&draft))
        .map_err(|e| refusal(&e))?;
    let sent_version = body
        .get("policy_version")
        .and_then(Value::as_i64)
        .and_then(|v| u64::try_from(v).ok())
        .ok_or_else(|| refusal(&RulesError::InvalidArgument("policy_version")))?;
    let room_version = rows(sql, "SELECT policy_version FROM workspace", vec![])?
        .first()
        .map_or(0, |row| int(&row["policy_version"]));
    let prior = current(sql)?;
    let outcome = decide_set(
        room_archived(sql)?,
        u64::try_from(room_version).unwrap_or(0),
        sent_version,
        &prior,
        &next,
    )
    .map_err(|e| refusal(&e))?;
    if let SetOutcome::Changed { revision } = outcome {
        exec(
            sql,
            "INSERT INTO runner_rules (singleton, revision, schema, require_attended, tools, network, outputs_review, max_run_minutes, updated_at)
               VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (singleton) DO UPDATE SET revision = excluded.revision, schema = excluded.schema,
                 require_attended = excluded.require_attended, tools = excluded.tools, network = excluded.network,
                 outputs_review = excluded.outputs_review, max_run_minutes = excluded.max_run_minutes, updated_at = excluded.updated_at",
            vec![
                (revision as i64).into(),
                i64::from(SCHEMA).into(),
                flag(next.require_attended),
                opt(&next.stored_tools()),
                opt(&next.stored_network()),
                flag(next.outputs_review),
                next.max_run_minutes.map_or(V::Null, |m| V::from(i64::from(m))),
                now.into(),
            ],
        )?;
        audit(
            sql,
            caller,
            CHANGED,
            "workspace",
            Some(json!({ "revision": prior.revision }).to_string()),
            Some(json!({ "revision": revision }).to_string()),
            now,
        )?;
        record_event(
            sql,
            CHANGED,
            &caller.id,
            None,
            &Transition::NONE,
            agents_here(sql)?,
            now,
        )?;
    }
    read(sql, caller)
}

/// A confirmation's body as sent, before core checks it. Types the contract doesn't allow are `invalid_argument` naming the
/// field; the effective summary is all five fields or none.
fn confirmation_of(body: &Value) -> Result<Confirmation, RulesError> {
    let object = body
        .as_object()
        .ok_or(RulesError::InvalidArgument("revision"))?;
    if object.keys().any(|k| !CONFIRM_KEYS.contains(&k.as_str())) {
        return Err(RulesError::InvalidArgument("confirmation"));
    }
    let revision = object
        .get("revision")
        .and_then(Value::as_i64)
        .ok_or(RulesError::InvalidArgument("revision"))?;
    let applied = match object.get("outcome").and_then(Value::as_str) {
        Some("applied") => true,
        Some("not_applied") => false,
        _ => return Err(RulesError::InvalidArgument("outcome")),
    };
    let code = match object.get("code") {
        None | Some(Value::Null) => None,
        Some(Value::String(code)) => Some(code.clone()),
        Some(_) => return Err(RulesError::InvalidArgument("code")),
    };
    let summary = [
        "attended",
        "shell",
        "outputs_held",
        "run_limit_minutes",
        "allowed_sites",
    ];
    let present = summary
        .iter()
        .filter(|k| object.get(**k).is_some_and(|v| !v.is_null()))
        .count();
    let effective = match present {
        0 => None,
        5 => {
            let boolean = |k: &str| {
                object
                    .get(k)
                    .and_then(Value::as_bool)
                    .ok_or(RulesError::InvalidArgument("effective"))
            };
            let number = |k: &str| {
                object
                    .get(k)
                    .and_then(Value::as_u64)
                    .and_then(|n| u32::try_from(n).ok())
                    .ok_or(RulesError::InvalidArgument("effective"))
            };
            Some(EffectiveSummary {
                attended: boolean("attended")?,
                shell: boolean("shell")?,
                outputs_held: boolean("outputs_held")?,
                run_limit_minutes: number("run_limit_minutes")?,
                allowed_sites: number("allowed_sites")?,
            })
        }
        _ => return Err(RulesError::InvalidArgument("effective")),
    };
    // `repository` is absent (not reported), null (no repository on the machine) or exactly `{ provider_repo_id }`, an
    // integer; core checks its range and that it comes only with Applied.
    let repository = match object.get("repository") {
        None => RepoReport::NotReported,
        Some(Value::Null) => RepoReport::NoRepository,
        Some(Value::Object(repo)) if repo.len() == 1 => RepoReport::Repository(
            repo.get("provider_repo_id")
                .and_then(Value::as_i64)
                .ok_or(RulesError::InvalidArgument("repository"))?,
        ),
        Some(_) => return Err(RulesError::InvalidArgument("repository")),
    };
    Ok(Confirmation {
        revision,
        applied,
        code,
        effective,
        repository,
    })
}

/// An agent's status row in this room: all zeros for no row. A row core couldn't have written is refused.
fn status_row(sql: &SqlStorage, agent: &str) -> R<(StatusRow, Option<i64>)> {
    let found = rows(
        sql,
        "SELECT applied_revision, failed_revision, failed_code, effective_attended, effective_shell, effective_outputs_held,
           effective_run_limit_minutes, effective_allowed_sites, confirmed_repo_id, updated_at FROM runner_rules_status
           WHERE agent_id = ?",
        vec![agent.into()],
    )?;
    let Some(row) = found.first() else {
        return Ok((StatusRow::default(), None));
    };
    let revision = |name: &str| {
        row[name]
            .as_i64()
            .and_then(|r| u64::try_from(r).ok())
            .ok_or_else(unreadable)
    };
    let failed_code = match &row["failed_code"] {
        Value::Null => None,
        Value::String(code) => Some(FailCode::from_code(code).ok_or_else(unreadable)?),
        _ => return Err(unreadable()),
    };
    let effective = if row["effective_attended"].is_null() {
        None
    } else {
        let number = |name: &str| {
            row[name]
                .as_i64()
                .and_then(|n| u32::try_from(n).ok())
                .ok_or_else(unreadable)
        };
        Some(EffectiveSummary {
            attended: flag_of(&row["effective_attended"]).ok_or_else(unreadable)?,
            shell: flag_of(&row["effective_shell"]).ok_or_else(unreadable)?,
            outputs_held: flag_of(&row["effective_outputs_held"]).ok_or_else(unreadable)?,
            run_limit_minutes: number("effective_run_limit_minutes")?,
            allowed_sites: number("effective_allowed_sites")?,
        })
    };
    let confirmed_repo_id = match &row["confirmed_repo_id"] {
        Value::Null => None,
        value => Some(
            value
                .as_u64()
                .filter(|id| (1..=MAX_REPO_ID).contains(id))
                .ok_or_else(unreadable)?,
        ),
    };
    let status = StatusRow {
        applied_revision: revision("applied_revision")?,
        failed_revision: revision("failed_revision")?,
        failed_code,
        effective,
        confirmed_repo_id,
    };
    if (status.failed_revision == 0) != status.failed_code.is_none()
        || (status.confirmed_repo_id.is_some() && status.applied_revision == 0)
    {
        return Err(unreadable());
    }
    Ok((status, row["updated_at"].as_i64()))
}

fn store_status(sql: &SqlStorage, agent: &str, row: &StatusRow, now: i64) -> R<()> {
    let e = row.effective;
    exec(
        sql,
        "INSERT INTO runner_rules_status (agent_id, applied_revision, failed_revision, failed_code, effective_attended,
           effective_shell, effective_outputs_held, effective_run_limit_minutes, effective_allowed_sites, confirmed_repo_id,
           updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (agent_id) DO UPDATE SET applied_revision = excluded.applied_revision,
             failed_revision = excluded.failed_revision, failed_code = excluded.failed_code,
             effective_attended = excluded.effective_attended, effective_shell = excluded.effective_shell,
             effective_outputs_held = excluded.effective_outputs_held,
             effective_run_limit_minutes = excluded.effective_run_limit_minutes,
             effective_allowed_sites = excluded.effective_allowed_sites,
             confirmed_repo_id = excluded.confirmed_repo_id, updated_at = excluded.updated_at",
        vec![
            agent.into(),
            (row.applied_revision as i64).into(),
            (row.failed_revision as i64).into(),
            row.failed_code.map_or(V::Null, |c| V::from(c.code())),
            e.map_or(V::Null, |e| flag(e.attended)),
            e.map_or(V::Null, |e| flag(e.shell)),
            e.map_or(V::Null, |e| flag(e.outputs_held)),
            e.map_or(V::Null, |e| V::from(i64::from(e.run_limit_minutes))),
            e.map_or(V::Null, |e| V::from(i64::from(e.allowed_sites))),
            row.confirmed_repo_id
                .map_or(V::Null, |id| V::from(i64::try_from(id).unwrap_or(i64::MAX))),
            now.into(),
        ],
    )
}

/// What only the agent's controller reads of its row, once it applied a revision: the effective summary (ruling 89 (1)) and
/// the repository ID its Runner last confirmed (ruling 103). The room never gets either.
fn add_controller_fields(answer: &mut Value, row: &StatusRow) {
    if row.applied_revision == 0 {
        return;
    }
    if let Some(effective) = row.effective {
        answer["effective"] = effective_json(&effective);
    }
    if let Some(repo) = row.confirmed_repo_id {
        answer["confirmed_repository_id"] = json!(repo);
    }
}

fn effective_json(e: &EffectiveSummary) -> Value {
    json!({
        "attended": e.attended,
        "shell": e.shell,
        "outputs_held": e.outputs_held,
        "run_limit_minutes": e.run_limit_minutes,
        "allowed_sites": e.allowed_sites,
    })
}

/// One agent's row for `revision`, as the room sees it: status, code, the confirmed revision and time, nothing about the
/// machine.
fn room_row(agent: &str, revision: u64, row: &StatusRow, updated_at: Option<i64>) -> Value {
    let shown = status(revision, row);
    json!({
        "agent_id": agent,
        "status": shown.name(),
        "code": match shown { Status::NotApplied(code) => Some(code.code()), _ => None },
        "confirmed_revision": row.applied_revision,
        "updated_at": updated_at,
    })
}

/// The facts a confirmation is decided on, from the gateway's claim on this request and the agent's Principal's pairing now.
#[derive(Clone, Debug, Default)]
pub(super) struct Paired {
    pub claimed_plugin_agent: Option<String>,
    pub claimed_capability: Option<String>,
    pub activated: bool,
    pub linked_plugin_agent: Option<String>,
    /// The agent's connection generation its Principal answered at.
    pub generation: Option<u64>,
    /// The generation the gateway's assertion on this request carries.
    pub credential_generation: Option<u64>,
}

impl Paired {
    pub(super) fn facts(&self) -> PairingFacts<'_> {
        PairingFacts {
            claimed_plugin_agent: self.claimed_plugin_agent.as_deref(),
            claimed_capability: self.claimed_capability.as_deref(),
            pairing_activated: self.activated,
            linked_plugin_agent: self.linked_plugin_agent.as_deref(),
            pairing_generation: self.generation,
            credential_generation: self.credential_generation,
        }
    }
}

/// Who may confirm: an agent taking part, through its own Runner pairing holding the capability (gate (1)). Run before a
/// stored answer is replayed, too, so a stored answer never reaches another credential.
pub(super) fn authorize_confirmation(caller: &Caller, paired: &Paired) -> R<()> {
    ApiError::from_verdict(authorize_paired_confirm(caller, &paired.facts()))
}

/// The confirmation's check inside its own transaction, before a stored answer is replayed: [`authorize_confirmation`]
/// again, and the generation the Principal answered the pairing at against the disconnect fence this room holds now. The
/// pairing lives in another Durable Object, so it can't be read in this transaction; a disconnect raises the generation and
/// reaches this room as a fence before the agent can reconnect, so a pairing read that a disconnect overtook is refused
/// here (`agent_disconnected`) once the room has recorded it. One the room hasn't heard of yet is ordered after this
/// confirmation, as it is after every other command the agent makes here.
pub(super) fn recheck_confirmation(sql: &SqlStorage, caller: &Caller, paired: &Paired) -> R<()> {
    authorize_confirmation(caller, paired)?;
    let generation = paired.generation.ok_or_else(ApiError::not_allowed)?;
    require_past_fence(sql, &caller.id, generation)
}

/// `confirmRunnerRules`, once [`recheck_confirmation`] passed and no stored answer was replayed: validates the body, moves
/// the agent's own row only forward (core's `decide_confirm`) and takes the protective count only for a confirmation that
/// got that far, so a replay or a refused body never uses it up. No room event and no policy version. Answers the agent's
/// status, without `effective`.
pub(super) fn handle_confirm(
    sql: &SqlStorage,
    caller: &Caller,
    paired: &Paired,
    body: &Value,
    now: i64,
) -> R<Value> {
    authorize_confirmation(caller, paired)?;
    let sent = confirmation_of(body).map_err(|e| refusal(&e))?;
    let revision = current(sql)?.revision;
    let (row, updated_at) = status_row(sql, &caller.id)?;
    let decided = decide_confirm(revision, &row, &sent).map_err(|e| refusal(&e))?;
    count_confirmation(&super::objects::room_id(sql)?, &caller.id, now)?;
    let (row, updated_at) = match decided {
        ConfirmOutcome::Unchanged => (row, updated_at),
        ConfirmOutcome::Write(next) => {
            store_status(sql, &caller.id, &next, now)?;
            // Its status row now says whether it is held, so the held marker has nothing left to say.
            clear_held(sql, &caller.id)?;
            (next, Some(now))
        }
    };
    let mut answer = room_row(&caller.id, revision, &row, updated_at);
    answer["revision"] = json!(revision);
    Ok(answer)
}

/// `listRunnerRulesStatus`: one row per agent taking part, for the owner and human admins, as people.
pub(super) fn list_status(sql: &SqlStorage, caller: &Caller) -> R<Value> {
    person_only(caller)?;
    if !may_list_status(caller) {
        return Err(ApiError::not_allowed());
    }
    let revision = current(sql)?.revision;
    let mut agents = Vec::new();
    for agent in agents_here(sql)? {
        let (row, updated_at) = status_row(sql, &agent)?;
        agents.push(room_row(&agent, revision, &row, updated_at));
    }
    Ok(json!({ "revision": revision, "agents": agents }))
}

/// The organization the room holds an agent taking part in: `None` for an agent not taking part now.
pub(super) fn agent_org(sql: &SqlStorage, agent: &str) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT org_id FROM member WHERE principal_id = ? AND kind = 'agent' AND revoked_at IS NULL",
        vec![agent.into()],
    )?
    .first()
    .and_then(|r| text(&r["org_id"])))
}

/// `getRunnerRulesStatus`: one agent's row, for the owner and human admins, or a person who controls the agent (an admin of
/// its organization now: `administers_agent_org`, from the gateway's current membership read against the organization the
/// room holds the agent in), in the room or not (`caller.role` is `None` outside it). Only that controller also gets
/// `effective` and `confirmed_repository_id`. An agent not taking part is `not_found` to whoever may ask.
pub(super) fn get_status(
    sql: &SqlStorage,
    caller: &Caller,
    agent: &str,
    administers_agent_org: bool,
) -> R<Value> {
    person_only(caller)?;
    match authorize_agent_status(caller, administers_agent_org) {
        Verdict::Allow => {}
        Verdict::NotParticipant => return Err(ApiError::workspace_not_found()),
        _ => return Err(ApiError::not_allowed()),
    }
    if agent_org(sql, agent)?.is_none() {
        return Err(ApiError::not_found());
    }
    let revision = current(sql)?.revision;
    let (row, updated_at) = status_row(sql, agent)?;
    let mut answer = room_row(agent, revision, &row, updated_at);
    answer["revision"] = json!(revision);
    if may_see_effective(caller, administers_agent_org) {
        add_controller_fields(&mut answer, &row);
    }
    Ok(answer)
}

/// `getRunnerRulesStatus` from the route: the caller resolved as any read is, or, for a person who controls the agent and
/// holds no place here, as an outsider (`Role::None`), whom `podster_policy::runner_rules` lets read that one row. Whether
/// they control it is read now (gate (3)): `admin_orgs` is the gateway's current membership read, and the agent's
/// organization is the room's record of it. Anyone else outside the room gets the room's own refusal.
pub(super) fn status_from_route(sql: &SqlStorage, identity: &Identity, agent: &str) -> R<Value> {
    let administers = identity.kind == "person"
        && agent_org(sql, agent)?.is_some_and(|org| identity.admin_orgs.contains(&org));
    let caller = match resolve_caller(sql, identity) {
        Ok(who) => who.caller,
        Err(refused) if !administers => return Err(refused),
        Err(_) => Caller {
            id: identity.id.clone(),
            kind: PrincipalKind::Person,
            role: Role::None,
            scopes: Scopes::PUBLIC_PARTICIPANT,
        },
    };
    get_status(sql, &caller, agent, administers)
}

/// `acceptTask`'s gate (ruling 89 (2), ruling 105, RP-17; the #1046 server-slice gate (2)), in the accept's own
/// transaction: an agent that confirmed in this room before, or whose request proved a Runner pairing holding
/// `get_runner_rules` (`proven_runner`, from [`proves_rules_reader`] before the transaction), must have applied the current
/// revision, or `runner_rules_pending`.
pub(super) fn require_accept_gate(sql: &SqlStorage, caller: &Caller, proven_runner: bool) -> R<()> {
    if caller.kind != PrincipalKind::Agent {
        return Ok(());
    }
    let (row, _) = status_row(sql, &caller.id)?;
    if !row.confirmed_before() && !proven_runner {
        return Ok(());
    }
    accept_gate(current(sql)?.revision, &row, proven_runner).map_err(|e| refusal(&e))
}

/// Whether the room has rules now (revision above 0): read before an accept's transaction, so the agent's Principal is asked
/// about its pairing only where the accept gate could hold it (ruling 105).
pub(super) fn has_rules(sql: &SqlStorage) -> R<bool> {
    Ok(current(sql)?.revision > 0)
}

/// Whether an accept's request proves a Runner pairing holding `get_runner_rules` (ruling 105): the gateway's claim on it
/// and the agent's own Principal's pairing now, decided by `podster_policy::runner_rules::proves_rules_reader`. Only ever
/// holds an agent at accept, so the pairing read it rests on needs no fence: a stale read can only hold, or not, an agent
/// whose pairing was proven when it was read.
pub(super) fn proves_runner_pairing(paired: &Paired) -> bool {
    proves_rules_reader(&paired.facts())
}

/// Whether an accept refused with this error, whose request proved a Runner pairing (`proven_runner`), may have been held
/// by the gate for an agent that never confirmed, so [`mark_held`] should look.
pub(super) fn held_by_gate(proven_runner: bool, refused: &ApiError) -> bool {
    proven_runner && refused.code() == Some("runner_rules_pending")
}

/// Records the held marker (the amendment to ruling 105) after the accept gate held an accept whose request proved a Runner
/// pairing holding `get_runner_rules`. Its own transaction, since the refused accept rolled back and wrote nothing (no task
/// state, no event, no outbox). It decides again from the room's state now: only an agent taking part, with no status row
/// (core's `marks_held`), in a room with rules. An agent that confirmed before needs none, as its status row lists it.
///
/// A failure here changes nothing about the accept, which was already refused before this runs: it is logged by the room's
/// and agent's IDs and dropped, and Today misses that row until the agent's next held accept.
pub(super) fn mark_held(state: &State, identity: &Identity) {
    let sql = state.storage().sql();
    let who = identity.clone();
    let marked = transaction_sync(state, move || {
        let caller = resolve_caller(&sql, &who)?.caller;
        if caller.kind != PrincipalKind::Agent {
            return Ok(());
        }
        let revision = current(&sql)?.revision;
        let (row, _) = status_row(&sql, &caller.id)?;
        if !marks_held(revision, &row) {
            return Ok(());
        }
        #[cfg(feature = "failpoints")]
        if rows(
            &sql,
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_fail_runner_held'",
            vec![],
        )
        .is_ok_and(|found| !found.is_empty())
        {
            return Err(ApiError::internal("injected held marker failure"));
        }
        let now = now_ms();
        exec(
            &sql,
            "INSERT INTO runner_rules_held (agent_id, first_held_at, last_held_at, last_held_revision) VALUES (?, ?, ?, ?)
               ON CONFLICT (agent_id) DO UPDATE SET last_held_at = max(excluded.last_held_at, runner_rules_held.last_held_at),
                 last_held_revision = excluded.last_held_revision",
            vec![
                caller.id.as_str().into(),
                now.into(),
                now.into(),
                i64::try_from(revision).unwrap_or(i64::MAX).into(),
            ],
        )
    });
    if marked.is_err() {
        let room = super::objects::room_id(&state.storage().sql()).unwrap_or_default();
        console_log!(
            "{}",
            json!({ "at": "runner_rules.held_unrecorded", "room": room, "agent": identity.id })
        );
    }
}

/// Whether the agent holds a held marker here.
fn is_marked_held(sql: &SqlStorage, agent: &str) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT agent_id FROM runner_rules_held WHERE agent_id = ?",
        vec![agent.into()],
    )?
    .is_empty())
}

fn clear_held(sql: &SqlStorage, agent: &str) -> R<()> {
    exec(
        sql,
        "DELETE FROM runner_rules_held WHERE agent_id = ?",
        vec![agent.into()],
    )
}

/// Deletes a leaver's status row and held marker, in the departure's transaction (decision 11; the #1046 server-slice gate
/// (4)): it comes back as Pending if it rejoins, and holds nothing about an agent no longer here.
pub(super) fn on_departure(sql: &SqlStorage, principal: &str) -> R<()> {
    exec(
        sql,
        "DELETE FROM runner_rules_status WHERE agent_id = ?",
        vec![principal.into()],
    )?;
    clear_held(sql, principal)
}

/// The room's side of `listRunnerRulesAttention` (`crate::runner_rules_attention`, its `INTERNAL_ATTENTION` path): the
/// agents taking part here that the caller controls now and that the room's current rules hold, each as
/// `getRunnerRulesStatus` gives it to that controller, with the room's name.
///
/// Everything is decided here from this room's current state, never from the Worker's listing that led to it: who takes
/// part (`member`), the organization the room holds each agent in, the rules' revision and each status row. Control is
/// `podster_policy::runner_rules::controls_agent`, the same rule `getRunnerRulesStatus` uses (gate (3)): a person who
/// administers that organization now, from the gateway's current membership read (`admin_orgs`). A room's owner or admin
/// who doesn't control an agent gets none of its rows here, though `listRunnerRulesStatus` shows them the room's status.
///
/// A row needs attention exactly when core's `accept_gate` refuses the agent (`runner_rules_pending`), taking the held
/// marker for the proven pairing: it confirmed here before, either way, and hasn't applied the current revision, so its
/// status is `pending` (held until it confirms) or `not_applied` (Couldn't apply); or it never confirmed but the gate held
/// an accept whose request proved its Runner pairing holding `get_runner_rules` ([`mark_held`], ruling 105 and its
/// amendment), so its status is `pending`. An agent that never confirmed and was never held so (an MCP agent) isn't
/// listed. The marker only lists a row here; the accept gate never reads it. A room with no rules, or an archived one,
/// where nothing is accepted, lists none.
pub(super) fn attention(sql: &SqlStorage, identity: &Identity) -> R<Value> {
    if identity.kind != "person" {
        return Err(ApiError::api(403, "person_only"));
    }
    let name = rows(sql, "SELECT name FROM workspace", vec![])?
        .first()
        .map(|r| r["name"].clone())
        .unwrap_or(Value::Null);
    let mut agents = Vec::new();
    // Site requests (RUNNER-POLICY.md 12.6) don't depend on the room having rules: `no_limit` is one of their wordings.
    let (site_requests, site_requests_left_out) =
        super::site_requests::attention(sql, identity, now_ms())?;
    let revision = current(sql)?.revision;
    if revision == 0 || room_archived(sql)? {
        return Ok(
            json!({ "workspace_name": name, "agents": agents, "site_requests": site_requests,
            "site_requests_left_out": site_requests_left_out }),
        );
    }
    let here = rows(
        sql,
        "SELECT principal_id, org_id FROM member WHERE kind = 'agent' AND revoked_at IS NULL ORDER BY principal_id",
        vec![],
    )?;
    for member in here {
        let (Some(agent), Some(org)) = (text(&member["principal_id"]), text(&member["org_id"]))
        else {
            continue;
        };
        let administers = identity.admin_orgs.contains(&org);
        if !controls_agent(PrincipalKind::Person, administers) {
            continue;
        }
        let (row, updated_at) = status_row(sql, &agent)?;
        let marked = !row.confirmed_before() && is_marked_held(sql, &agent)?;
        if accept_gate(revision, &row, marked).is_ok() {
            continue;
        }
        let mut answer = room_row(&agent, revision, &row, updated_at);
        answer["revision"] = json!(revision);
        add_controller_fields(&mut answer, &row);
        agents.push(answer);
    }
    Ok(
        json!({ "workspace_name": name, "agents": agents, "site_requests": site_requests,
            "site_requests_left_out": site_requests_left_out }),
    )
}
