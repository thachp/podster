//! The room's app environment variables, **stage 1: plain variables only** (`getAppEnv`, `setAppEnvVar`,
//! `removeAppEnvVar`; `docs/spec/APP-ENV.md`, decision 277).
//!
//! **Who** is `podster_policy::app_env`: the room's owner and admins, as people whose place still holds, add, change and
//! remove; never an agent. People in the room, and agents with the Member or Coordinator preset, read names, kinds and
//! values; other agents with a role read names and kinds; guests and public-claim participants nothing. **What** is
//! `podster_core::app_env::app_env_change`: the name, its reservation, each value, the version the caller read, then the
//! count, the total and the hour's changes.
//!
//! **One transaction** writes the row, the set's version, the change's time for the hour's count, the audit record (name,
//! kind, preview mode and version; never a value), the event `app_env.set` or `app_env.removed` to the room's owner and
//! admins who are people (IDs only), and, through `command_checked`, the idempotency record.
//!
//! **Releases** (the design's section 5): a release or preview records the set's version it was asked under
//! ([`record_asked`]); the recheck fails it `release_env_changed` once the version moves; the approval names the
//! version ([`approval_check`]); and at the upload, in the transaction just before the script is written, the room's
//! rows give the script its `plain_text` bindings and the release records their names and hashes, never a value
//! ([`upload_bindings`]). A static release is given none. Rule 3(b)'s check reads that record ([`own_env`]).
//!
//! **Switched** by `APP_ENV` (`crate::app_env`) and `RELEASES` both; off, the routes answer as unknown routes. Rows
//! already made still bind at upload while it is off, so a switch never changes what an approved release is given.
//!
//! **Secrets are the next slice**: no sealing key, no `secret_text`, and `kind: "secret"` is
//! `env_secrets_not_available` (409).
//!
//! Logs carry IDs and codes only: never a name or a value.
use super::*;
use podster_core::app_env::{
    app_env_change, approval_env, bindings_for, env_diff, fingerprint_digest, value_answered,
    value_hash, Change, EnvKind, EnvRefusal, Outcome, PreviewMode, Variable,
};
use podster_core::preview::Environment;
use podster_policy::app_env::{app_env_view, authorize_app_env_change, EnvDenial, EnvView};
use podster_policy::release::{authorize_release_list, lists_release};

/// One variable as the room's row holds it.
pub(super) struct Row {
    name: String,
    kind: EnvKind,
    value: String,
    preview_value: Option<String>,
    set_by: Option<String>,
    updated_at: i64,
}

impl Row {
    fn variable(&self) -> Variable<'_> {
        Variable {
            name: &self.name,
            kind: self.kind,
            value: &self.value,
            preview: match &self.preview_value {
                Some(value) => PreviewMode::Different(value),
                None => PreviewMode::Same,
            },
        }
    }
}

/// The set's version: 0 for a room that never set a variable.
pub(super) fn version(sql: &SqlStorage) -> R<u64> {
    Ok(rows(sql, "SELECT version FROM app_env_state", vec![])?
        .first()
        .map_or(0, |row| int(&row["version"]).max(0) as u64))
}

/// Every variable, by name.
fn stored(sql: &SqlStorage) -> R<Vec<Row>> {
    rows(
        sql,
        "SELECT name, kind, plain_value, preview_mode, preview_plain, set_by, updated_at FROM app_env ORDER BY name",
        vec![],
    )?
    .iter()
    .map(|row| {
        let kind = row["kind"]
            .as_str()
            .and_then(|kind| EnvKind::parse(kind).ok())
            .ok_or_else(|| ApiError::internal("an app variable of no kind"))?;
        Ok(Row {
            name: text(&row["name"]).unwrap_or_default(),
            kind,
            value: text(&row["plain_value"]).unwrap_or_default(),
            preview_value: match row["preview_mode"].as_str() {
                Some("different") => text(&row["preview_plain"]),
                _ => None,
            },
            set_by: text(&row["set_by"]),
            updated_at: int(&row["updated_at"]),
        })
    })
    .collect()
}

/// The set as the contract's `AppEnv` gives it, with values only for [`EnvView::Values`], and never for a kind whose
/// value isn't answered (`value_answered`; a secret, once the secret slice adds it). A change answers this too, and
/// `command_checked` keeps that answer as the stored replay, so this is also what keeps a secret's value out of the
/// idempotency record (APP-ENV.md "Before secrets", item 1).
fn view(sql: &SqlStorage, shown: EnvView) -> R<Value> {
    let shows_values = shown == EnvView::Values;
    let variables: Vec<Value> = stored(sql)?
        .iter()
        .map(|row| {
            let mut preview = json!({ "mode": row.variable().preview.name() });
            let mut variable = json!({
                "name": row.name,
                "kind": row.kind.name(),
                "set_by": row.set_by,
                "updated_at": row.updated_at,
            });
            if shows_values && value_answered(row.kind) {
                variable["value"] = json!(row.value);
                if let Some(value) = &row.preview_value {
                    preview["value"] = json!(value);
                }
            }
            variable["preview"] = preview;
            variable
        })
        .collect();
    Ok(json!({ "version": version(sql)?, "variables": variables }))
}

/// What the caller sees, by the room's rows.
fn shown(sql: &SqlStorage, who: &Participant) -> R<EnvView> {
    let through_claim = public_claims::is_public_participant(sql, &who.caller.id)?;
    Ok(app_env_view(&who.caller, through_claim))
}

/// `GET app-env`: names, kinds and, for those who may read them, values. `not_allowed` to anyone who sees nothing.
/// Nobody's `Principal` is asked for a read, since a read grants nothing.
///
/// While a production release is live, the read also says what a release now would carry that it doesn't (`live`), by
/// name only, so Ship can offer a release that carries only variable changes (decision 277: "changing only a value is a
/// release of the live commit with the new version"). Only to a caller `listReleases` would list that release to
/// ([`live_part`]); absent for anyone else, and while nothing is live.
pub(super) fn read(sql: &SqlStorage, who: &Participant) -> R<Value> {
    match shown(sql, who)? {
        EnvView::Nothing => Err(ApiError::not_allowed()),
        shown => {
            let mut answer = view(sql, shown)?;
            if let Some(live) = live_part(sql, who)? {
                answer["live"] = live;
            }
            Ok(answer)
        }
    }
}

/// The live production release's part of the read, names only, never a value: the set's version it was asked under
/// (`env_version`), whether it is known to be static (`static`, null when the room didn't record its kind), and what the
/// room's variables now would give a release that differs from what it was given (`changes`), compared by its own hash of
/// each value, as the approval dialog compares them. A static release is given none, so its `changes` name nothing. Null
/// `changes` when its record can't be read. `None` while nothing is live.
///
/// **Who** is exactly who `listReleases` lists the live release to (`authorize_release_list`, then `lists_release` by
/// its task as the room holds it now): a person in the room who isn't a guest and is shown that task's change. Never an
/// agent, a guest or anyone here through a public claim; for them the read is the set alone, as before.
fn live_part(sql: &SqlStorage, who: &Participant) -> R<Option<Value>> {
    if authorize_release_list(&who.caller).is_err()
        || public_claims::is_public_participant(sql, &who.caller.id)?
    {
        return Ok(None);
    }
    let Some(live_id) = live_release(sql)? else {
        return Ok(None);
    };
    let task = match live_task(sql, &live_id)? {
        Some(id) => load_task(sql, &id)?,
        None => None,
    };
    if !lists_release(&who.caller, task.as_ref()) {
        return Ok(None);
    }
    let env_static = script_kind(sql, &live_id)?.map(|kind| kind == "static");
    let changes = if env_static == Some(true) {
        Some(no_changes())
    } else {
        changes_since(sql, &live_id, &stored(sql)?)?
    };
    Ok(Some(json!({
        "env_version": asked(sql, &live_id)?,
        "static": env_static,
        "changes": changes,
    })))
}

fn no_changes() -> Value {
    json!({ "added": [], "changed": [], "removed": [] })
}

/// What `rows_now` would give a release that differs from what `release_id` recorded it was given, by that release's own
/// hash of each value: added, changed and removed names. `None` when its record can't be read.
fn changes_since(sql: &SqlStorage, release_id: &str, rows_now: &[Row]) -> R<Option<Value>> {
    Ok(recorded(sql, release_id)?.map(|before| {
        let after: Vec<(String, String)> = rows_now
            .iter()
            .map(|row| {
                (
                    row.name.clone(),
                    value_hash(release_id, &row.name, &row.value),
                )
            })
            .collect();
        let before: Vec<(&str, &str)> = before
            .iter()
            .map(|(n, h)| (n.as_str(), h.as_str()))
            .collect();
        let after: Vec<(&str, &str)> = after
            .iter()
            .map(|(n, h)| (n.as_str(), h.as_str()))
            .collect();
        let diff = env_diff(&before, &after);
        json!({ "added": diff.added, "changed": diff.changed, "removed": diff.removed })
    }))
}

fn denial(denial: EnvDenial) -> ApiError {
    let status = match denial {
        EnvDenial::NotParticipant | EnvDenial::NotAllowed => 403,
    };
    // error-codes: not_a_participant, not_allowed
    ApiError::api(status, denial.code())
}

fn refused(refusal: EnvRefusal) -> ApiError {
    // error-codes: env_name_invalid, env_name_reserved, env_value_too_large, env_limit, env_rate_limited, version_conflict, not_found, env_secrets_not_available, invalid_argument
    ApiError::api(refusal.status(), refusal.code())
}

/// Whether the caller may change the set, by the room's rows: the check before anything is read outside, and the one a
/// stored answer is replayed under.
pub(super) fn may_change(who: &Participant) -> R<()> {
    authorize_app_env_change(&who.caller, true).map_err(denial)
}

/// What a set asks: `{ kind, value, preview?: { mode, value? }, expected_version }` and nothing else.
fn parse_set<'a>(name: &'a str, body: &'a Value) -> R<(Variable<'a>, u64)> {
    let fields = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    if fields.keys().any(|key| {
        !matches!(
            key.as_str(),
            "kind" | "value" | "preview" | "expected_version"
        )
    }) {
        return Err(ApiError::invalid_argument());
    }
    let kind = body["kind"]
        .as_str()
        .ok_or_else(ApiError::invalid_argument)?;
    let kind = EnvKind::parse(kind).map_err(refused)?;
    let value = body["value"]
        .as_str()
        .ok_or_else(ApiError::invalid_argument)?;
    let preview = match fields.get("preview") {
        None => PreviewMode::Same,
        Some(preview) => {
            let inner = preview.as_object().ok_or_else(ApiError::invalid_argument)?;
            if inner.keys().any(|key| key != "mode" && key != "value") {
                return Err(ApiError::invalid_argument());
            }
            match (preview["mode"].as_str(), inner.get("value")) {
                (Some("same"), None) => PreviewMode::Same,
                (Some("different"), Some(Value::String(value))) => PreviewMode::Different(value),
                _ => return Err(ApiError::invalid_argument()),
            }
        }
    };
    let expected = body["expected_version"]
        .as_u64()
        .ok_or_else(ApiError::invalid_argument)?;
    Ok((
        Variable {
            name,
            kind,
            value,
            preview,
        },
        expected,
    ))
}

/// What a removal asks: `{ expected_version }` and nothing else.
fn parse_remove(body: &Value) -> R<u64> {
    let fields = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    if fields.keys().any(|key| key != "expected_version") {
        return Err(ApiError::invalid_argument());
    }
    body["expected_version"]
        .as_u64()
        .ok_or_else(ApiError::invalid_argument)
}

/// When the room's changes in the last hour were made, and the older ones forgotten.
fn changes_this_hour(sql: &SqlStorage, now: i64) -> R<Vec<i64>> {
    let since = now.saturating_sub(podster_core::app_env::CHANGE_WINDOW_MS);
    exec(
        sql,
        "DELETE FROM app_env_change WHERE at <= ?",
        vec![since.into()],
    )?;
    Ok(rows(sql, "SELECT at FROM app_env_change", vec![])?
        .iter()
        .map(|row| int(&row["at"]))
        .collect())
}

/// `PUT app-env/{name}` and `DELETE app-env/{name}`, in the room's transaction. `holds` is whether the caller's place
/// still stands, by their own `Principal`'s answer about whoever the room's rows name now.
pub(super) fn handle_change(
    sql: &SqlStorage,
    who: &Participant,
    name: &str,
    body: &Value,
    remove: bool,
    holds: bool,
    now: i64,
) -> R<Value> {
    let caller = &who.caller;
    // Who first, then the body: someone who can't change the set learns nothing of what their body should be.
    may_change(who)?;
    // Ship off (issue 891, ruling 23) refuses this after who is asking, and changes nothing.
    super::ship::require_on(sql)?;
    let (change, expected) = if remove {
        (Change::Remove(name), parse_remove(body)?)
    } else {
        let (variable, expected) = parse_set(name, body)?;
        (Change::Set(variable), expected)
    };
    authorize_app_env_change(caller, holds).map_err(denial)?;
    let rows_now = stored(sql)?;
    let variables: Vec<Variable<'_>> = rows_now.iter().map(Row::variable).collect();
    let version_now = version(sql)?;
    let recent = changes_this_hour(sql, now)?;
    let outcome = app_env_change(&variables, version_now, expected, &recent, now, &change)
        .map_err(refused)?;
    if outcome == Outcome::Unchanged {
        return view(sql, EnvView::Values);
    }
    // A name a managed service binds is taken (issue 892, decision 279): variables and services share `env`.
    if outcome == Outcome::Added {
        let services = super::app_services::bindings(sql)?;
        let services: Vec<&str> = services.iter().map(String::as_str).collect();
        if !podster_core::app_services::variable_name_free(name, &services) {
            return Err(ApiError::api(409, "env_name_taken"));
        }
    }
    let prior = variables.iter().find(|v| v.name == name).map(record_of);
    match change {
        Change::Remove(_) => exec(sql, "DELETE FROM app_env WHERE name = ?", vec![name.into()])?,
        Change::Set(variable) => {
            let (mode, preview) = match variable.preview {
                PreviewMode::Same => ("same", V::Null),
                PreviewMode::Different(value) => ("different", V::from(value)),
            };
            exec(
                sql,
                "INSERT INTO app_env (name, kind, plain_value, preview_mode, preview_plain, change_no, set_by, updated_at)
                   VALUES (?, ?, ?, ?, ?, 1, ?, ?)
                 ON CONFLICT (name) DO UPDATE SET kind = excluded.kind, plain_value = excluded.plain_value,
                   preview_mode = excluded.preview_mode, preview_plain = excluded.preview_plain,
                   change_no = app_env.change_no + 1, set_by = excluded.set_by, updated_at = excluded.updated_at",
                vec![
                    name.into(),
                    variable.kind.name().into(),
                    variable.value.into(),
                    mode.into(),
                    preview,
                    caller.id.as_str().into(),
                    now.into(),
                ],
            )?;
        }
    }
    exec(
        sql,
        "INSERT INTO app_env_state (singleton, version) VALUES (1, 1)
           ON CONFLICT (singleton) DO UPDATE SET version = version + 1",
        vec![],
    )?;
    exec(
        sql,
        "INSERT INTO app_env_change (at) VALUES (?)",
        vec![now.into()],
    )?;
    let version_after = version(sql)?;
    let after = match change {
        Change::Remove(_) => None,
        Change::Set(variable) => Some(record_of(&variable)),
    };
    let stamp = |record: Option<Value>| {
        record.map(|mut record| {
            record["version"] = json!(version_after);
            record.to_string()
        })
    };
    let action = if remove {
        "app_env.removed"
    } else {
        "app_env.set"
    };
    audit(
        sql,
        caller,
        action,
        "app_env",
        prior.map(|p| p.to_string()),
        stamp(after.or_else(|| Some(json!({ "name": name })))),
        now,
    )?;
    // **The stored replay answer** (this answer, kept by `command_checked`) holds plain values, as the read the same
    // person may make does, and never a secret's: `view` gives no value for a kind whose value isn't answered. The
    // request's fingerprint holds a digest of each value, never the value ([`fingerprint_body`]). Together they are
    // APP-ENV.md "Before secrets", item 1 (the security review of PR 700, nit 1).
    // People only, as `release.config_set`: only a person may set a variable, so an agent holding the admin role isn't
    // told of a change it could never make. IDs only: the name is in the audit record, never in the event.
    record_event(
        sql,
        action,
        &caller.id,
        None,
        &Transition::NONE,
        roles::room_approvers(sql, &caller.id)?,
        now,
    )?;
    view(sql, EnvView::Values)
}

/// **What a request's idempotency fingerprint sees of its body** (the design's rule 4; APP-ENV.md "Before secrets",
/// item 1). For a set (`PUT app-env/{name}`), each value, live and preview, is replaced by
/// [`fingerprint_digest`]'s digest of it under the name: unkeyed for a plain value; for any other kind keyed, and with no
/// key left out (null). So the kept record never holds a value or an unkeyed hash of a secret, and a retry with the same
/// key and a different value, preview value or kind still differs and is refused `idempotency_mismatch`. Every other
/// request's body is as it came.
///
/// There is no key yet: `APP_ENV_KEY` and its subkey come with the secret slice, and until then no secret can be set,
/// so a secret's value is always left out and no record of one is ever kept.
pub(super) fn fingerprint_body(method: &Method, tail: &[&str], mut body: Value) -> Value {
    let (Method::Put, ["app-env", name]) = (method, tail) else {
        return body;
    };
    let kind = body["kind"]
        .as_str()
        .and_then(|kind| EnvKind::parse(kind).ok());
    let digest = |value: &mut Value| {
        *value = match value.as_str() {
            Some(text) => json!(fingerprint_digest(kind, name, text, None)),
            // Not text: the set is refused `invalid_argument`, so nothing is kept. Still never kept as sent unless plain.
            None if kind.is_some() => return,
            None => Value::Null,
        }
    };
    if let Some(fields) = body.as_object_mut() {
        if let Some(value) = fields.get_mut("value") {
            digest(value);
        }
        if let Some(value) = fields
            .get_mut("preview")
            .and_then(Value::as_object_mut)
            .and_then(|preview| preview.get_mut("value"))
        {
            digest(value);
        }
    }
    body
}

/// What the audit record keeps of a variable: its name, kind and preview mode. Never a value.
fn record_of(variable: &Variable<'_>) -> Value {
    json!({
        "name": variable.name,
        "kind": variable.kind.name(),
        "preview_mode": variable.preview.name(),
    })
}

/// A release or preview recorded, in the transaction that records it: the set's version it was asked under.
pub(super) fn record_asked(sql: &SqlStorage, release_id: &str) -> R<()> {
    exec(
        sql,
        "INSERT INTO release_env (release_id, env_version) VALUES (?, ?)",
        vec![release_id.into(), (version(sql)? as i64).into()],
    )
}

/// The set's version a release was asked under: 0 for one asked before variables existed.
pub(super) fn asked(sql: &SqlStorage, release_id: &str) -> R<u64> {
    Ok(rows(
        sql,
        "SELECT env_version FROM release_env WHERE release_id = ?",
        vec![release_id.into()],
    )?
    .first()
    .map_or(0, |row| int(&row["env_version"]).max(0) as u64))
}

/// Whether the room has any variable now.
fn has_variables(sql: &SqlStorage) -> R<bool> {
    Ok(!rows(sql, "SELECT 1 AS one FROM app_env LIMIT 1", vec![])?.is_empty())
}

/// `approveRelease`'s `env_version` (the design's section 5): required while the room has any variable, and exactly the
/// version the release was asked under. Whether that is still the room's is the recheck's, by the same code.
pub(super) fn approval_check(sql: &SqlStorage, release_id: &str, sent: Option<u64>) -> R<()> {
    approval_env(asked(sql, release_id)?, has_variables(sql)?, sent).map_err(|refusal| {
        let status = match refusal {
            podster_core::app_env::ApprovalEnvRefusal::Missing => 400,
            podster_core::app_env::ApprovalEnvRefusal::Changed => 409,
        };
        // error-codes: invalid_argument, release_env_changed
        ApiError::api(status, refusal.code())
    })
}

/// **What the script is given,** in the transaction just before it is written (the upload's step 5): for a release that
/// carries code, every variable for its environment, from the room's rows now, which the recheck in the same
/// transaction has just held to the version the release was asked under; for a static one, none. The release records
/// the names, kinds and hashes it was given, never a value, for rule 3(b) and the approval's diff. Asked again, the
/// record is written again from the same rows. The answer lives for one write and is never stored or logged.
pub(super) fn upload_bindings(
    sql: &SqlStorage,
    release_id: &str,
    carries_code: bool,
) -> R<Vec<(String, String)>> {
    let environment = if super::preview::is_preview(sql, release_id)? {
        Environment::Preview
    } else {
        Environment::Production
    };
    let rows_now = if carries_code { stored(sql)? } else { vec![] };
    let variables: Vec<Variable<'_>> = rows_now.iter().map(Row::variable).collect();
    let bindings = bindings_for(&variables, environment);
    let recorded: Vec<Value> = bindings
        .iter()
        .map(|b| {
            json!({
                "name": b.name,
                "kind": EnvKind::Plain.name(),
                "hash": value_hash(release_id, b.name, b.text),
            })
        })
        .collect();
    exec(
        sql,
        "INSERT INTO release_env (release_id, env_version, bindings_json) VALUES (?, ?, ?)
           ON CONFLICT (release_id) DO UPDATE SET bindings_json = excluded.bindings_json",
        vec![
            release_id.into(),
            (version(sql)? as i64).into(),
            Value::Array(recorded).to_string().into(),
        ],
    )?;
    Ok(bindings
        .iter()
        .map(|b| (b.name.to_owned(), b.text.to_owned()))
        .collect())
}

/// What a release recorded it was given, as `(name, hash)`: empty for one that recorded nothing, as every release before
/// stage 1 and every static one; `None` for a record not of the form the room writes.
pub(super) fn recorded(sql: &SqlStorage, release_id: &str) -> R<Option<Vec<(String, String)>>> {
    let found = rows(
        sql,
        "SELECT bindings_json FROM release_env WHERE release_id = ?",
        vec![release_id.into()],
    )?;
    let Some(json) = found.first().and_then(|row| row["bindings_json"].as_str()) else {
        return Ok(Some(vec![]));
    };
    let Ok(Value::Array(list)) = serde_json::from_str::<Value>(json) else {
        return Ok(None);
    };
    Ok(list
        .iter()
        .map(|entry| Some((text(&entry["name"])?, text(&entry["hash"])?)))
        .collect())
}

/// The kind of script a release was written as, `static` or `code`, if the room recorded one.
fn script_kind(sql: &SqlStorage, release_id: &str) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT kind FROM release_script_kind WHERE release_id = ?",
        vec![release_id.into()],
    )?
    .first()
    .and_then(|row| text(&row["kind"])))
}

/// Whether a release will be static, as far as the room knows before it is uploaded: a rollback's kept script, or a
/// publish's preview build, whose kind the room recorded when it was written. `None` when nothing says yet, since a
/// release's kind is known only once its files are read.
fn known_static(sql: &SqlStorage, release_id: &str, target: Option<&str>) -> R<Option<bool>> {
    let source = match target {
        Some(target) => Some(target.to_owned()),
        None => {
            super::release_build::from_preview(sql, release_id)?.map(|from| from.preview_release_id)
        }
    };
    Ok(match source {
        Some(source) => script_kind(sql, &source)?.map(|kind| kind == "static"),
        None => None,
    })
}

/// **The approval dialog's part** (the design's section 5), names only, never a value:
/// - `env_version`: the set's version the release was asked under, which approving sends back.
/// - `env_static`: true when the release is known to be static, so it gets no variables at all (ENV-09); false when
///   it is known to carry code; null when nothing says yet. A static release's `env_changes` names nothing.
/// - `env_changes`: what the room's variables now would give it that differs from what the live release was given, by
///   hash, as an upload is given them. Null when the live release's record can't be read.
/// - For a rollback, `rollback_env_version` and `rollback_env`: a rollback that switches serves the kept script with
///   **the values that release was given**, so this names them (`names`) and how the room's variables differ from them
///   now, each compared by that release's own hash (`changed_since`, `removed_since`, `added_since`). A rollback that,
///   by the room's rows now, would upload again binds the room's values now, as `env_changes` says (`upload_bindings`), so
///   its `rollback_env` is null; its `rollback_env_version` is still the target's, which marks it as a rollback for the
///   web (`isRollback`).
pub(super) fn approval_view(sql: &SqlStorage, release_id: &str) -> R<Value> {
    // For a rollback, the release whose record describes what goes live: while it would switch, the kept script's own
    // release (`release_rollback::switch_target`), which for a rollback to a rollback that itself switched back is the
    // release it switched to, since that switch uploaded and recorded nothing; while it would upload again, the target.
    let (target, switches) = match super::release_rollback::target_of(sql, release_id)? {
        Some(target) => match super::release_rollback::switch_target(sql, release_id)? {
            Some(of) => (Some(of), true),
            None => (Some(target), false),
        },
        None => (None, false),
    };
    let env_static = known_static(sql, release_id, target.as_deref())?;
    let rows_now = stored(sql)?;
    let changes = match (env_static, live_release(sql)?) {
        (Some(true), _) => Some(no_changes()),
        (_, Some(live_id)) => changes_since(sql, &live_id, &rows_now)?,
        (_, None) => Some(json!({
            "added": rows_now.iter().map(|row| row.name.clone()).collect::<Vec<_>>(),
            "changed": [],
            "removed": [],
        })),
    };
    let (rollback_env_version, rollback_env) = match &target {
        Some(target) => {
            // Only a switch serves what a release was given; an upload is given the room's values now (`env_changes`).
            let kept = if switches {
                recorded(sql, target)?
            } else {
                None
            };
            let kept = kept.map(|kept| {
                let mut names: Vec<String> = kept.iter().map(|(n, _)| n.clone()).collect();
                names.sort();
                let mut changed_since = vec![];
                let mut removed_since = vec![];
                for (name, hash) in &kept {
                    match rows_now.iter().find(|row| &row.name == name) {
                        None => removed_since.push(name.clone()),
                        Some(row) if &value_hash(target, name, &row.value) != hash => {
                            changed_since.push(name.clone())
                        }
                        Some(_) => {}
                    }
                }
                let mut added_since: Vec<String> = rows_now
                    .iter()
                    .filter(|row| !kept.iter().any(|(n, _)| n == &row.name))
                    .map(|row| row.name.clone())
                    .collect();
                changed_since.sort();
                removed_since.sort();
                added_since.sort();
                json!({ "names": names, "changed_since": changed_since, "removed_since": removed_since, "added_since": added_since })
            });
            (Some(asked(sql, target)?), kept)
        }
        None => (None, None),
    };
    Ok(json!({
        "env_version": asked(sql, release_id)?,
        "env_static": env_static,
        "env_changes": changes,
        "rollback_env_version": rollback_env_version,
        "rollback_env": rollback_env,
    }))
}

/// The task a release was asked for, if it names one.
fn live_task(sql: &SqlStorage, release_id: &str) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT task_id FROM release WHERE id = ?",
        vec![release_id.into()],
    )?
    .first()
    .and_then(|row| text(&row["task_id"])))
}

/// The production release the room serves now, if any.
fn live_release(sql: &SqlStorage) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT r.id FROM release r JOIN app_label l ON l.label = r.label AND l.kind = 'production'
          WHERE r.state IN ('live', 'served') ORDER BY r.seq DESC LIMIT 1",
        vec![],
    )?
    .first()
    .and_then(|row| text(&row["id"])))
}

/// The tables [`forget`] empties, in order.
pub(super) const ERASED: &[&str] = &["app_env", "app_env_state", "app_env_change", "release_env"];

/// Every variable and every release's record of them, gone: at a deleted room's erasure (the design's section 9;
/// `room_delete::erase_if_due`), in its transaction, so a restore within the 7 days brings them back with the room. The
/// scripts go by decision 204's room-deleted trigger.
pub(super) fn forget(sql: &SqlStorage) -> R<()> {
    for table in ERASED {
        exec(sql, &format!("DELETE FROM {table}"), vec![])?;
    }
    Ok(())
}
