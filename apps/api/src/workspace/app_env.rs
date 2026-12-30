//! The room's app environment variables, **plain variables and secrets** (`getAppEnv`, `setAppEnvVar`,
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
//! rows give the script its `plain_text` and `secret_text` bindings and the release records their names, kinds and, for a
//! plain value, its hash, for a secret the set's version at its last write, never a value ([`upload_bindings`]). A static
//! release is given none. Rule 3(b)'s check reads that record (`script_bindings`).
//!
//! **Switched** by `APP_ENV` (`crate::app_env`) and `RELEASES` both; off, the routes answer as unknown routes. Rows
//! already made still bind at upload while it is off, so a switch never changes what an approved release is given.
//!
//! **Secrets** (section 4; the architect's ruling Q-B of 2026-12-30, option B1). A secret's value is sealed under
//! `APP_ENV_KEY`'s sealing subkey (`podster_core::app_env_seal`) into `app_env_sealed`, bound to the room, the name, the
//! environment and the set's version at its write, and is never answered: not by a read, a change's answer (and so not by
//! the stored replay), an error, an event, the audit, the outbox or a log. With no key, or a malformed one, a secret set
//! is refused 503 `secret_storage_unavailable` **before `command_checked`**, so nothing is kept, not even the idempotency
//! record ([`secret_set_ready`]); plain variables work as before. At upload each secret is opened for that one call
//! and written as `secret_text`; a preview gets the placeholder or its own value, opened from its own seal, never
//! production's. A rollback doesn't switch back to a kept script once a secret it was given has been replaced or removed
//! ([`kept_secrets_hold`]).
//!
//! Logs carry IDs and codes only: never a name or a value.
use super::*;
use crate::app_env::KeyRing;
use podster_core::app_env::{
    app_env_change, approval_env, bindings_for, env_diff, fingerprint_digest,
    preview_secret_bindings, production_secret_bindings, secret_print, secret_replaced_since,
    secret_set_allowed, value_answered, value_hash, Change, EnvKind, EnvRefusal, Outcome,
    PreviewMode, PreviewSecret, ProductionSecret, Variable,
};
use podster_core::app_env_seal::{open, seal, sealed_len, Bound, OpenError, NONCE_BYTES};
use podster_core::preview::Environment;
use podster_policy::app_env::{app_env_view, authorize_app_env_change, EnvDenial, EnvView};
use podster_policy::release::{authorize_release_list, lists_release};

/// A secret's sealed values and the set's version at its last write (`app_env_sealed`).
pub(super) struct Sealed {
    value: String,
    preview: Option<String>,
    written: u64,
}

/// One variable as the room's row holds it. **For a secret, `value` and `preview_value` are never the secret:** they are
/// text of the sealed values' lengths, so core's limits count a secret's bytes without opening it, and the seals are in
/// `sealed`. Nothing answers, binds or hashes them (`view`, `upload_bindings` and [`print_of`] each go by the kind).
pub(super) struct Row {
    name: String,
    kind: EnvKind,
    value: String,
    preview_value: Option<String>,
    sealed: Option<Sealed>,
    set_by: Option<String>,
    updated_at: i64,
}

impl Row {
    fn variable(&self) -> Variable<'_> {
        Variable {
            name: &self.name,
            kind: self.kind,
            value: &self.value,
            preview: match (&self.preview_value, self.kind) {
                (Some(value), _) => PreviewMode::Different(value),
                (None, kind) => kind.default_preview(),
            },
        }
    }
}

/// What a release records of a variable it would be given now, for comparing with what a release recorded: a plain
/// value's hash under that release's ID, or a secret's print (the set's version at its last write), never anything of
/// a secret's value. Needs no key.
fn print_of(release_id: &str, row: &Row) -> String {
    match &row.sealed {
        Some(sealed) => secret_print(sealed.written),
        None => value_hash(release_id, &row.name, &row.value),
    }
}

/// The set's version: 0 for a room that never set a variable.
pub(super) fn version(sql: &SqlStorage) -> R<u64> {
    Ok(rows(sql, "SELECT version FROM app_env_state", vec![])?
        .first()
        .map_or(0, |row| int(&row["version"]).max(0) as u64))
}

/// Text standing in for a sealed value in core's limits: as many bytes as the value it seals, and nothing of it.
fn length_of(sealed: &str) -> R<String> {
    sealed_len(sealed)
        .map(|len| "*".repeat(len))
        .ok_or_else(|| ApiError::internal("an app secret sealed out of form"))
}

/// Every variable, by name. A secret with no sealed row, or a plain one with one, is the room's fault, never guessed at.
fn stored(sql: &SqlStorage) -> R<Vec<Row>> {
    rows(
        sql,
        "SELECT e.name, e.kind, e.plain_value, e.preview_mode, e.preview_plain, e.set_by, e.updated_at,
                s.sealed_value, s.preview_sealed, s.written_version
           FROM app_env e LEFT JOIN app_env_sealed s ON s.name = e.name ORDER BY e.name",
        vec![],
    )?
    .iter()
    .map(|row| {
        let kind = row["kind"]
            .as_str()
            .and_then(|kind| EnvKind::parse(kind).ok())
            .ok_or_else(|| ApiError::internal("an app variable of no kind"))?;
        let different = row["preview_mode"].as_str() == Some("different");
        let sealed = match (kind, text(&row["sealed_value"])) {
            (EnvKind::Secret, Some(value)) => Some(Sealed {
                value,
                preview: text(&row["preview_sealed"]),
                written: int(&row["written_version"]).max(0) as u64,
            }),
            (EnvKind::Plain, None) => None,
            _ => return Err(ApiError::internal("an app variable whose seal doesn't match its kind")),
        };
        let (value, preview_value) = match &sealed {
            None => (
                text(&row["plain_value"]).unwrap_or_default(),
                if different { text(&row["preview_plain"]) } else { None },
            ),
            Some(sealed) => (
                length_of(&sealed.value)?,
                match (different, &sealed.preview) {
                    (true, Some(preview)) => Some(length_of(preview)?),
                    (false, None) => None,
                    _ => return Err(ApiError::internal("an app secret whose preview seal doesn't match its mode")),
                },
            ),
        };
        Ok(Row {
            name: text(&row["name"]).unwrap_or_default(),
            kind,
            value,
            preview_value,
            sealed,
            set_by: text(&row["set_by"]),
            updated_at: int(&row["updated_at"]),
        })
    })
    .collect()
}

/// Whether the room has any secret now.
pub(super) fn has_secrets(sql: &SqlStorage) -> R<bool> {
    Ok(!rows(sql, "SELECT 1 AS one FROM app_env_sealed LIMIT 1", vec![])?.is_empty())
}

/// The room's ID, which every seal is bound to.
fn room_id(sql: &SqlStorage) -> R<String> {
    rows(sql, "SELECT id FROM workspace", vec![])?
        .first()
        .and_then(|row| text(&row["id"]))
        .ok_or_else(|| ApiError::internal("a room with no ID"))
}

/// The set as the contract's `AppEnv` gives it, with values only for [`EnvView::Values`], and never for a kind whose
/// value isn't answered (`value_answered`: a secret's never is, to anyone). A change answers this too, and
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
/// hash of each plain value and each secret's print ([`print_of`]): added, changed and removed names, a replaced secret
/// among the changed. `None` when its record can't be read. Needs no key.
fn changes_since(sql: &SqlStorage, release_id: &str, rows_now: &[Row]) -> R<Option<Value>> {
    Ok(recorded(sql, release_id)?.map(|before| {
        let after: Vec<(String, String)> = rows_now
            .iter()
            .map(|row| (row.name.clone(), print_of(release_id, row)))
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
    // error-codes: env_name_invalid, env_name_reserved, env_value_too_large, env_limit, env_rate_limited, version_conflict, not_found, env_secret_to_plain, env_preview_matches_production, secret_storage_unavailable, invalid_argument
    ApiError::api(refusal.status(), refusal.code())
}

/// Whether the caller may change the set, by the room's rows: the check before anything is read outside, and the one a
/// stored answer is replayed under.
pub(super) fn may_change(who: &Participant) -> R<()> {
    authorize_app_env_change(&who.caller, true).map_err(denial)
}

/// What a set asks: `{ kind, value, preview?: { mode, value? }, expected_version }` and nothing else. A preview's mode is
/// `same` or `different` for a plain variable and `placeholder` or `different` for a secret, exactly a `value` with
/// `different`; left out, the kind's default (core checks which modes a kind takes).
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
        None => kind.default_preview(),
        Some(preview) => {
            let inner = preview.as_object().ok_or_else(ApiError::invalid_argument)?;
            if inner.keys().any(|key| key != "mode" && key != "value") {
                return Err(ApiError::invalid_argument());
            }
            match (preview["mode"].as_str(), inner.get("value")) {
                (Some("same"), None) => PreviewMode::Same,
                (Some("placeholder"), None) => PreviewMode::Placeholder,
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

/// What a change brings to seal a secret with, drawn before the room's transaction: the keys, if set, and fresh nonces
/// for production's value and a preview's own. Unused by a plain change or a replay.
#[derive(Clone)]
pub(super) struct SecretWrite {
    pub(super) keys: Option<KeyRing>,
    pub(super) nonces: [[u8; NONCE_BYTES]; 2],
}

/// **Before `command_checked`** (APP-ENV.md "Before secrets", item 1; PR 1445's hard rule): a set whose body asks for a
/// secret while no key is set is refused 503 `secret_storage_unavailable`, after who is asking and before anything is
/// kept, the idempotency record included, since with no key every secret's fingerprint would be the same. A body that
/// isn't a secret set goes on to be judged in the transaction as before. Then the nonces, drawn here for every write,
/// outside it.
pub(super) fn secret_set_ready(
    body: &Value,
    remove: bool,
    keys: Option<KeyRing>,
) -> R<SecretWrite> {
    let secret = !remove && body["kind"].as_str() == Some(EnvKind::Secret.name());
    if secret {
        secret_set_allowed(EnvKind::Secret, keys.as_ref().map(|k| &k.current)).map_err(refused)?;
    }
    // Drawn for every write, whatever the body's `kind` says, so the seal never depends on this reading of the body
    // matching the transaction's parse: a seal can't run with a nonce that wasn't drawn (and core refuses a zero one).
    let drawn = super::hostname::random_32()?;
    let mut nonces = [[0u8; NONCE_BYTES]; 2];
    for (i, nonce) in nonces.iter_mut().enumerate() {
        if let Some(bytes) = drawn.get(i * NONCE_BYTES..(i + 1) * NONCE_BYTES) {
            nonce.copy_from_slice(bytes);
        }
    }
    Ok(SecretWrite { keys, nonces })
}

/// `PUT app-env/{name}` and `DELETE app-env/{name}`, in the room's transaction. `holds` is whether the caller's place
/// still stands, by their own `Principal`'s answer about whoever the room's rows name now. `secret` seals a secret's
/// values, with the room's ID, the name, the environment and the set's version after this change bound in.
#[allow(clippy::too_many_arguments)]
pub(super) fn handle_change(
    sql: &SqlStorage,
    who: &Participant,
    name: &str,
    body: &Value,
    remove: bool,
    holds: bool,
    secret: &SecretWrite,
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
    // Checked before `command_checked` too ([`secret_set_ready`]); here again, so no path stores a secret unsealed.
    if let Change::Set(variable) = &change {
        secret_set_allowed(variable.kind, secret.keys.as_ref().map(|k| &k.current))
            .map_err(refused)?;
    }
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
    // The set's version after this change: bound into a secret's seals, and recorded as its write.
    let written = version_now + 1;
    // A sealed row names its variable, so it goes first, and is written again only for a secret.
    exec(
        sql,
        "DELETE FROM app_env_sealed WHERE name = ?",
        vec![name.into()],
    )?;
    match change {
        Change::Remove(_) => exec(sql, "DELETE FROM app_env WHERE name = ?", vec![name.into()])?,
        Change::Set(variable) if variable.kind == EnvKind::Secret => {
            let keys = secret
                .keys
                .as_ref()
                .ok_or_else(|| refused(EnvRefusal::SecretStorageUnavailable))?;
            let room = room_id(sql)?;
            let bound = |environment| Bound {
                room: &room,
                name,
                environment,
                written,
            };
            let [value_nonce, preview_nonce] = &secret.nonces;
            let sealed = seal(
                &keys.current,
                value_nonce,
                &bound(Environment::Production),
                variable.value,
            )
            .ok_or_else(|| refused(EnvRefusal::SecretStorageUnavailable))?;
            let preview_sealed = match variable.preview {
                PreviewMode::Different(value) => Some(
                    seal(
                        &keys.current,
                        preview_nonce,
                        &bound(Environment::Preview),
                        value,
                    )
                    .ok_or_else(|| refused(EnvRefusal::SecretStorageUnavailable))?,
                ),
                _ => None,
            };
            // `same` is the placeholder for a secret: its preview never gets production's value.
            let mode = if preview_sealed.is_some() {
                "different"
            } else {
                "same"
            };
            exec(
                sql,
                "INSERT INTO app_env (name, kind, plain_value, preview_mode, preview_plain, change_no, set_by, updated_at)
                   VALUES (?, 'secret', NULL, ?, NULL, 1, ?, ?)
                 ON CONFLICT (name) DO UPDATE SET kind = excluded.kind, plain_value = NULL,
                   preview_mode = excluded.preview_mode, preview_plain = NULL,
                   change_no = app_env.change_no + 1, set_by = excluded.set_by, updated_at = excluded.updated_at",
                vec![
                    name.into(),
                    mode.into(),
                    caller.id.as_str().into(),
                    now.into(),
                ],
            )?;
            exec(
                sql,
                "INSERT INTO app_env_sealed (name, sealed_value, preview_sealed, written_version) VALUES (?, ?, ?, ?)",
                vec![
                    name.into(),
                    sealed.into(),
                    preview_sealed.map_or(V::Null, V::from),
                    (written as i64).into(),
                ],
            )?;
        }
        Change::Set(variable) => {
            let (mode, preview) = match variable.preview {
                PreviewMode::Same | PreviewMode::Placeholder => ("same", V::Null),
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
    if version_after != written {
        return Err(ApiError::internal(
            "an app variable change whose version moved twice",
        ));
    }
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
/// [`fingerprint_digest`]'s digest of it under the name: unkeyed for a plain value; for any other kind an HMAC under `key`,
/// `APP_ENV_KEY`'s fingerprint subkey (`podster_core::app_env_seal::FINGERPRINT_LABEL`), and with no key left out (null).
/// So the kept record never holds a value or an unkeyed hash of a secret, and a retry with the same key and a different
/// value, preview value or kind still differs and is refused `idempotency_mismatch`. Every other request's body is as it
/// came.
///
/// With no key a secret's value is left out, so every secret set would share one fingerprint: that is safe only because
/// such a set is refused before `command_checked` keeps anything ([`secret_set_ready`]). A record made under one key
/// answers `idempotency_mismatch`, never a replay, to a retry made after a rotation.
pub(super) fn fingerprint_body(
    method: &Method,
    tail: &[&str],
    key: Option<&[u8; podster_core::app_env::FINGERPRINT_KEY_BYTES]>,
    mut body: Value,
) -> Value {
    let (Method::Put, ["app-env", name]) = (method, tail) else {
        return body;
    };
    let kind = body["kind"]
        .as_str()
        .and_then(|kind| EnvKind::parse(kind).ok());
    let digest = |value: &mut Value| {
        *value = match value.as_str() {
            Some(text) => json!(fingerprint_digest(kind, name, text, key)),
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

/// Why an upload can't be given its secrets now, as the release's waiting code: no key is set
/// (`secret_storage_unavailable`), or a secret opens under neither key (`env_unsealable`; APP-ENV.md section 4,
/// "Rotation"). Nothing is written, and nothing guesses.
pub(super) const SECRET_STORAGE_UNAVAILABLE: &str = "secret_storage_unavailable";
pub(super) const ENV_UNSEALABLE: &str = "env_unsealable";

/// What a script is given of the room's variables for one write: plain ones, then secrets, each a name and its text.
/// Lives for that one write; never stored, logged or retried from memory.
pub(crate) struct EnvUpload {
    pub(crate) plain: Vec<(String, String)>,
    pub(crate) secrets: Vec<(String, String)>,
}

/// Opens a sealed value with the current key, then the previous one for a value sealed under its ID. `None` if neither.
fn opened(keys: &KeyRing, bound: &Bound<'_>, stored: &str) -> Option<String> {
    match open(&keys.current, bound, stored) {
        Ok(value) => Some(value),
        Err(OpenError::OtherKey) => keys
            .previous
            .as_ref()
            .and_then(|previous| open(previous, bound, stored).ok()),
        Err(OpenError::NotOpenable) => None,
    }
}

/// Each secret for `environment`, opened for one write: production's own values for production, and for a preview the
/// placeholder or the preview's own value, opened under `preview`'s associated data, so production's can't reach it.
/// `Err` with the waiting code when a key is missing or a value won't open.
fn opened_secrets(
    sql: &SqlStorage,
    rows_now: &[Row],
    environment: Environment,
    keys: Option<&KeyRing>,
) -> R<std::result::Result<Vec<(String, String)>, &'static str>> {
    let secrets: Vec<(&Row, &Sealed)> = rows_now
        .iter()
        .filter_map(|row| row.sealed.as_ref().map(|sealed| (row, sealed)))
        .collect();
    if secrets.is_empty() {
        return Ok(Ok(vec![]));
    }
    let Some(keys) = keys else {
        return Ok(Err(SECRET_STORAGE_UNAVAILABLE));
    };
    let room = room_id(sql)?;
    let mut values: Vec<(&str, Option<String>)> = Vec::with_capacity(secrets.len());
    for (row, sealed) in &secrets {
        let bound = Bound {
            room: &room,
            name: &row.name,
            environment,
            written: sealed.written,
        };
        let stored = match environment {
            Environment::Production => Some(sealed.value.as_str()),
            Environment::Preview => sealed.preview.as_deref(),
        };
        let value = match stored {
            Some(stored) => match opened(keys, &bound, stored) {
                Some(value) => Some(value),
                None => return Ok(Err(ENV_UNSEALABLE)),
            },
            None => None,
        };
        values.push((&row.name, value));
    }
    let bindings = match environment {
        Environment::Production => {
            let list: Vec<ProductionSecret<'_>> = values
                .iter()
                .filter_map(|(name, value)| {
                    value
                        .as_deref()
                        .map(|value| ProductionSecret { name, value })
                })
                .collect();
            if list.len() != values.len() {
                return Ok(Err(ENV_UNSEALABLE));
            }
            production_secret_bindings(&list)
                .iter()
                .map(|b| (b.name.to_owned(), b.text.to_owned()))
                .collect()
        }
        Environment::Preview => {
            let list: Vec<PreviewSecret<'_>> = values
                .iter()
                .map(|(name, value)| match value.as_deref() {
                    Some(value) => PreviewSecret::Own { name, value },
                    None => PreviewSecret::Placeholder(name),
                })
                .collect();
            preview_secret_bindings(&list)
                .iter()
                .map(|b| (b.name.to_owned(), b.text.to_owned()))
                .collect()
        }
    };
    Ok(Ok(bindings))
}

/// **What the script is given,** in the transaction just before it is written (the upload's step 5): for a release that
/// carries code, every variable for its environment, from the room's rows now, which the recheck in the same
/// transaction has just held to the version the release was asked under; for a static one, none. Secrets are opened
/// here for this one write ([`opened_secrets`]); with no key, or one that won't open them, the answer is the waiting
/// code and nothing is recorded or written. The release records the names and kinds it was given, and for a plain value
/// its hash, for a secret the set's version at its last write, never a value or a hash of a secret, for rule 3(b), the
/// approval's diff and the rollback rule. Asked again, the record is written again from the same rows. The answer lives
/// for one write and is never stored or logged.
pub(super) fn upload_bindings(
    sql: &SqlStorage,
    release_id: &str,
    carries_code: bool,
    keys: Option<&KeyRing>,
) -> R<std::result::Result<EnvUpload, &'static str>> {
    let environment = if super::preview::is_preview(sql, release_id)? {
        Environment::Preview
    } else {
        Environment::Production
    };
    let rows_now = if carries_code { stored(sql)? } else { vec![] };
    let secrets = match opened_secrets(sql, &rows_now, environment, keys)? {
        Ok(secrets) => secrets,
        Err(code) => return Ok(Err(code)),
    };
    let variables: Vec<Variable<'_>> = rows_now.iter().map(Row::variable).collect();
    let bindings = bindings_for(&variables, environment);
    let mut recorded: Vec<Value> = bindings
        .iter()
        .map(|b| {
            json!({
                "name": b.name,
                "kind": EnvKind::Plain.name(),
                "hash": value_hash(release_id, b.name, b.text),
            })
        })
        .collect();
    recorded.extend(rows_now.iter().filter_map(|row| {
        row.sealed.as_ref().map(|sealed| {
            json!({
                "name": row.name,
                "kind": EnvKind::Secret.name(),
                "written": sealed.written,
            })
        })
    }));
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
    Ok(Ok(EnvUpload {
        plain: bindings
            .iter()
            .map(|b| (b.name.to_owned(), b.text.to_owned()))
            .collect(),
        secrets,
    }))
}

/// What a release recorded it was given, as `(name, print)`: a plain value's hash, or a secret's print
/// (`podster_core::app_env::secret_print`). Empty for one that recorded nothing, as every release before stage 1 and every
/// static one; `None` for a record not of the form the room writes. Every release recorded before secrets reads exactly
/// as before.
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
        .map(|entry| {
            let name = text(&entry["name"])?;
            match entry["kind"].as_str() {
                Some("secret") => Some((name, secret_print(entry["written"].as_u64()?))),
                _ => Some((name, text(&entry["hash"])?)),
            }
        })
        .collect())
}

/// **The rollback rule for secrets** (APP-ENV.md section 5): whether the kept script named after release `of` may still
/// be switched back to, judged on what `of` recorded and the room's secrets now: no secret it was given has been
/// replaced or removed since (`podster_core::app_env::secret_replaced_since`). A record that can't be read holds nothing
/// (fail closed: the rollback uploads again). Needs no key; plain changes never hold it.
pub(super) fn kept_secrets_hold(sql: &SqlStorage, of: &str) -> R<bool> {
    let Some(kept) = recorded(sql, of)? else {
        return Ok(false);
    };
    let rows_now = stored(sql)?;
    let secrets_now: Vec<(&str, u64)> = rows_now
        .iter()
        .filter_map(|row| row.sealed.as_ref().map(|s| (row.name.as_str(), s.written)))
        .collect();
    let kept: Vec<(&str, &str)> = kept.iter().map(|(n, p)| (n.as_str(), p.as_str())).collect();
    Ok(!secret_replaced_since(&kept, &secrets_now))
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
                        Some(row) if &print_of(target, row) != hash => {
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
pub(super) const ERASED: &[&str] = &[
    "app_env_sealed",
    "app_env",
    "app_env_state",
    "app_env_change",
    "release_env",
];

/// Every variable and every release's record of them, gone: at a deleted room's erasure (the design's section 9;
/// `room_delete::erase_if_due`), in its transaction, so a restore within the 7 days brings them back with the room. The
/// scripts go by decision 204's room-deleted trigger.
pub(super) fn forget(sql: &SqlStorage) -> R<()> {
    for table in ERASED {
        exec(sql, &format!("DELETE FROM {table}"), vec![])?;
    }
    Ok(())
}
