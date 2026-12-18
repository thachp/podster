//! An agent's A2A endpoint (M3 step 11), on its Principal: set, delete and status, plus what the outbound consumer (step 12)
//! reads to send and reports back. The rules are `podster_egress::endpoint`. ADR 0007 and decisions 119, 122 and 134.
//!
//! The signing secret is shown once, when a registration version is made. The bearer token is write-only: sealed when set,
//! opened only for a send, and never in a read, an event, the inbox or a log. Both go when the URL changes, on delete and on
//! disconnect. Logs carry IDs only, never the URL or either credential.
//!
//! Each set records who set it: the person who linked the agent's credential, or the admin. A send stops, and the endpoint
//! is deleted, once that person has left the agent's organization since (ADR 0007, step 12). Their own Principal records
//! the departure, so a claim asks it, and refuses to send if it can't tell.
//!
//! M7 step 13 adds a delivery mode, `nudge`, which sends IDs only (`podster_egress::nudge`, **Proposed**). A nudge endpoint
//! sends nothing until it has proved control, by answering a signed challenge with an HMAC under its own signing secret, and
//! a person who administers the agent's organization has switched it on for that exact registration version. Any new
//! signing secret clears both. That person leaving the organization switches it off again, as a claim finds.
//!
//! Ruling 122 ([A2A-TOKEN-ROTATION.md](../../../../docs/spec/A2A-TOKEN-ROTATION.md)) adds a staged `next` token beside the
//! current one, sealed under its own binding, so at most two are held. A claim hands both to the consumer, which resends a
//! 401 or 403 once with the next one; a report that it was accepted promotes it here, in the transaction that counts the
//! report. The setter may also promote or withdraw it. One not promoted within 7 days is dropped by the next claim, read or
//! set. Each change is in `a2a_token_audit`, IDs and reason codes only. Neither token is ever shown.
//!
//! Ruling 124 ([A2A-SECRET-ROTATION.md](../../../../docs/spec/A2A-SECRET-ROTATION.md)) does the same for the signing secret:
//! `next_secret: "stage"` makes a second secret, sealed under its own binding and shown once, beside the current one, which
//! keeps signing. A 401 or 403 is re-signed under the staged one and resent once, and a report that it was accepted promotes
//! it here, except for a nudge endpoint, whose staged secret only a proof of control under it promotes, keeping the opt-in.
//! Only one rotation, the token's or the secret's, is staged at a time (`409 rotation_pending`).
use super::*;
use podster_egress::endpoint::{
    check_endpoint_url, decide_next, decide_secret_next, decide_token_report, next_expired,
    next_expires_at, open, open_next, open_next_secret, parse_key, seal, seal_next,
    seal_next_secret, token_stage_allowed, valid_bearer_token, NextChange, NextEffect, NextReason,
    NextRefusal, ReportOutcome, Slot, TokenChange, TokenReport, TokensNow, NONCE_BYTES,
};
use podster_egress::nudge::{
    decide_nudge, decide_opt_in, decide_set_for, decide_verify, decide_verify_result,
    delivery_for_set, proof_matches, valid_challenge, Delivery, NudgeState,
    Refusal as NudgeRefusal, Registration, VerifyResult, VerifyStart, VERIFY_WINDOW_MS,
};

/// One endpoint per agent. A delete blanks the row rather than removing it, so `version` only ever goes up and an attempt
/// pinned to an old registration never matches a new one.
pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS a2a_endpoint (id INTEGER PRIMARY KEY CHECK (id = 1), url TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 0,
  signing_secret TEXT NOT NULL DEFAULT '', token_sealed TEXT, enabled INTEGER NOT NULL DEFAULT 0, consecutive_failures INTEGER NOT NULL DEFAULT 0,
  set_at INTEGER, last_report_at INTEGER, set_by TEXT, set_by_org TEXT, set_by_since INTEGER, delivery TEXT NOT NULL DEFAULT 'offers',
  verified_at INTEGER, challenge TEXT, verify_attempts INTEGER NOT NULL DEFAULT 0, nudge_version INTEGER, nudge_by TEXT,
  nudge_by_org TEXT, nudge_by_since INTEGER, nudge_set_at INTEGER);
";

/// The nudge's own audit, IDs and reason codes only (M7 step 13): each challenge's outcome and each switch.
const AUDIT_SCHEMA: &str = "CREATE TABLE IF NOT EXISTS a2a_nudge_audit (seq INTEGER PRIMARY KEY, type TEXT NOT NULL, actor_id TEXT NOT NULL,
  version INTEGER NOT NULL, reason TEXT, created_at INTEGER NOT NULL);";
/// Audit rows kept, so a flood of challenges can't grow the object without end.
const AUDIT_KEPT: i64 = 200;

/// Who set the endpoint: a person, the organization it's for, and since when that person's link or membership counts, in
/// milliseconds. A departure from that organization at or after `since` ends the endpoint.
pub(super) struct Setter<'a> {
    pub person: &'a str,
    pub org: &'a str,
    pub since: i64,
}

/// M7 step 13's columns, in the order they were added. Forward-only: never dropped or changed.
const NUDGE_COLUMNS: [(&str, &str); 9] = [
    ("delivery", "TEXT NOT NULL DEFAULT 'offers'"),
    ("verified_at", "INTEGER"),
    ("challenge", "TEXT"),
    ("verify_attempts", "INTEGER NOT NULL DEFAULT 0"),
    ("nudge_version", "INTEGER"),
    ("nudge_by", "TEXT"),
    ("nudge_by_org", "TEXT"),
    ("nudge_by_since", "INTEGER"),
    ("nudge_set_at", "INTEGER"),
];

/// Ruling 122's columns: the current token's sequence number, which moves whenever it changes, and the staged next token
/// with its own sequence number, which only goes up, and its window. Forward-only: never dropped or changed.
const ROTATION_COLUMNS: [(&str, &str); 5] = [
    ("token_seq", "INTEGER NOT NULL DEFAULT 0"),
    ("next_token_sealed", "TEXT"),
    ("next_seq", "INTEGER NOT NULL DEFAULT 0"),
    ("next_set_at", "INTEGER"),
    ("next_expires_at", "INTEGER"),
];

/// Ruling 124's columns: the current signing secret's sequence number, which moves whenever it changes, and the staged next
/// secret, sealed, with its own sequence number, which only goes up, and its window. Forward-only: never dropped or changed.
///
/// The staged secret keeps its own challenge count, `next_secret_verify_attempts`, so staging and withdrawing never gives the
/// current secret more than its 5, and `next_secret_answered_at` records the first send a nudge endpoint accepted only
/// under the staged secret, which a read shows so a rotation that still needs `verify` isn't silent.
const SECRET_ROTATION_COLUMNS: [(&str, &str); 7] = [
    ("secret_seq", "INTEGER NOT NULL DEFAULT 0"),
    ("next_secret_sealed", "TEXT"),
    ("next_secret_seq", "INTEGER NOT NULL DEFAULT 0"),
    ("next_secret_set_at", "INTEGER"),
    ("next_secret_expires_at", "INTEGER"),
    ("next_secret_verify_attempts", "INTEGER NOT NULL DEFAULT 0"),
    ("next_secret_answered_at", "INTEGER"),
];

/// The token rotation's own audit (ruling 122): `next_set`, `promoted` or `next_dropped`, who did it when a person or the
/// agent did, the version and a reason code. Never anything of a token. Ruling 124 adds the secret's `secret_next_set`,
/// `secret_promoted` and `secret_next_dropped`, never anything of a secret.
const TOKEN_AUDIT_SCHEMA: &str = "CREATE TABLE IF NOT EXISTS a2a_token_audit (seq INTEGER PRIMARY KEY, type TEXT NOT NULL, actor_id TEXT,
  version INTEGER NOT NULL, reason TEXT, created_at INTEGER NOT NULL);";

/// Each challenge sent for this agent, by time, for the hourly cap (M7 step 13). It belongs to the agent, not to an
/// endpoint, so no set, rotation or delete clears it; rows past the window are dropped as challenges are counted.
const WINDOW_SCHEMA: &str =
    "CREATE TABLE IF NOT EXISTS a2a_verify_window (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL);";

/// Creates the table, and adds step 12's and M7 step 13's columns to one made before them. Forward-only.
fn ensure_schema(sql: &SqlStorage) -> R<()> {
    exec(sql, SCHEMA, vec![])?;
    exec(sql, AUDIT_SCHEMA, vec![])?;
    exec(sql, TOKEN_AUDIT_SCHEMA, vec![])?;
    // M7 step 13's and ruling 122's columns, each added if it's missing, so a change that stopped partway is finished rather than skipped.
    let present: Vec<String> = rows(
        sql,
        "SELECT name FROM pragma_table_info('a2a_endpoint')",
        vec![],
    )?
    .iter()
    .filter_map(|r| text(&r["name"]))
    .collect();
    for (name, definition) in NUDGE_COLUMNS
        .into_iter()
        .chain(ROTATION_COLUMNS)
        .chain(SECRET_ROTATION_COLUMNS)
    {
        if !present.iter().any(|p| p == name) {
            exec(
                sql,
                &format!("ALTER TABLE a2a_endpoint ADD COLUMN {name} {definition}"),
                vec![],
            )?;
        }
    }
    let has_setter = !rows(
        sql,
        "SELECT name FROM pragma_table_info('a2a_endpoint') WHERE name = 'set_by'",
        vec![],
    )?
    .is_empty();
    if !has_setter {
        exec(
            sql,
            "ALTER TABLE a2a_endpoint ADD COLUMN set_by TEXT; ALTER TABLE a2a_endpoint ADD COLUMN set_by_org TEXT;
             ALTER TABLE a2a_endpoint ADD COLUMN set_by_since INTEGER;",
            vec![],
        )?;
    }
    Ok(())
}

/// The Worker secret holding the sealing key, 64 hex characters. The owner sets it (decision 122).
pub(super) const KEY_SECRET: &str = "A2A_TOKEN_KEY";

fn invalid_url() -> ApiError {
    ApiError::api(400, "invalid_endpoint_url")
}

fn no_token_storage() -> ApiError {
    ApiError::api(503, "token_storage_unavailable")
}

/// A rotation's refusal: `409 rotation_pending` while the other credential is staged (ruling 124), and otherwise
/// `invalid_argument`.
fn next_refused(refusal: NextRefusal) -> ApiError {
    match refusal {
        // error-codes: rotation_pending
        NextRefusal::RotationPending => ApiError::api(409, "rotation_pending"),
        _ => ApiError::invalid_argument(),
    }
}

fn stored(sql: &SqlStorage) -> R<Option<Value>> {
    if rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'a2a_endpoint'",
        vec![],
    )?
    .is_empty()
    {
        return Ok(None);
    }
    Ok(rows(sql, "SELECT * FROM a2a_endpoint", vec![])?
        .into_iter()
        .next())
}

/// The registered endpoint, if one is set now.
fn current(sql: &SqlStorage) -> R<Option<Value>> {
    Ok(stored(sql)?.filter(|row| row["url"].as_str().is_some_and(|url| !url.is_empty())))
}

/// Whether the stored token can be used now: `none`, `stored`, or `unreadable` when it can't be opened, because the key was
/// changed or isn't set. Never the token itself.
fn token_state(row: &Value, key: Option<&[u8]>, agent: &str) -> &'static str {
    let Some(sealed) = row["token_sealed"].as_str() else {
        return "none";
    };
    let version = int(&row["version"]).max(0) as u64;
    match key.map(|key| open(key, agent, version, sealed)) {
        Some(Ok(_)) => "stored",
        _ => "unreadable",
    }
}

/// The staged next token's sealed value and sequence number, if one is staged and not past its window at `now`.
fn staged_next(row: &Value, now: i64) -> Option<(&str, u64)> {
    let sealed = row["next_token_sealed"].as_str()?;
    if next_expired(row["next_expires_at"].as_i64(), now) {
        return None;
    }
    Some((sealed, int(&row["next_seq"]).max(0) as u64))
}

/// Opens the staged next token, if one is staged, not past its window and openable.
fn open_staged(row: &Value, key: Option<&[u8]>, agent: &str, now: i64) -> Option<String> {
    let (sealed, seq) = staged_next(row, now)?;
    let version = int(&row["version"]).max(0) as u64;
    key.and_then(|key| open_next(key, agent, version, seq, sealed).ok())
}

/// As `token_state`, for the staged next token: `unreadable` when it can't be opened, as after a key change, so sends go
/// with the current token alone.
fn next_token_state(row: &Value, key: Option<&[u8]>, agent: &str, now: i64) -> &'static str {
    if staged_next(row, now).is_none() {
        return "none";
    }
    match open_staged(row, key, agent, now) {
        Some(_) => "stored",
        None => "unreadable",
    }
}

/// The staged next secret's sealed value and sequence number, if one is staged and not past its window at `now` (ruling 124).
fn staged_secret(row: &Value, now: i64) -> Option<(&str, u64)> {
    let sealed = row["next_secret_sealed"].as_str()?;
    if next_expired(row["next_secret_expires_at"].as_i64(), now) {
        return None;
    }
    Some((sealed, int(&row["next_secret_seq"]).max(0) as u64))
}

/// Opens the staged next secret, if one is staged, not past its window and openable.
fn open_staged_secret(row: &Value, key: Option<&[u8]>, agent: &str, now: i64) -> Option<String> {
    let (sealed, seq) = staged_secret(row, now)?;
    let version = int(&row["version"]).max(0) as u64;
    key.and_then(|key| open_next_secret(key, agent, version, seq, sealed).ok())
}

/// What a read shows: never the signing secret or the token, only whether a token is stored and can be used.
pub(super) fn status_json(sql: &SqlStorage, key: Option<&[u8]>, now: i64) -> R<Value> {
    let agent = connection(sql)?
        .and_then(|c| text(&c["id"]))
        .unwrap_or_default();
    Ok(match current(sql)? {
        Some(row) => {
            let token_state = token_state(&row, key, &agent);
            let delivery = delivery_of(&row);
            // An expired next token shows as none, whether or not a claim or set has dropped it yet.
            let next_state = next_token_state(&row, key, &agent, now);
            let next_expires = if next_state == "none" {
                Value::Null
            } else {
                row["next_expires_at"].clone()
            };
            let mut out = json!({
                "url": row["url"], "version": row["version"], "enabled": int(&row["enabled"]) == 1,
                "consecutive_failures": row["consecutive_failures"], "has_token": token_state != "none",
                "token_state": token_state, "set_at": row["set_at"], "delivery": delivery.name(),
                "next_token_state": next_state, "next_expires_at": next_expires,
            });
            // Ruling 124: whether a next secret is staged, can still be opened, and until when, and whether the endpoint has
            // already answered under it. Never the secret.
            match staged_secret(&row, now) {
                Some(_) => {
                    let readable = open_staged_secret(&row, key, &agent, now).is_some();
                    out["next_secret_state"] =
                        json!(if readable { "staged" } else { "unreadable" });
                    out["next_secret_expires_at"] = row["next_secret_expires_at"].clone();
                    out["next_secret_answering"] =
                        json!(row["next_secret_answered_at"].as_i64().is_some());
                }
                None => {
                    out["next_secret_state"] = json!("none");
                    out["next_secret_expires_at"] = Value::Null;
                    out["next_secret_answering"] = json!(false);
                }
            }
            // A nudge endpoint also says whether it proved control, and whether the owner switched it on for this version.
            if delivery == Delivery::Nudge {
                let state = nudge_state(&row);
                out["control"] = json!(if state.verified {
                    "verified"
                } else {
                    "unverified"
                });
                out["nudge_on"] = json!(decide_nudge(state).is_ok());
                out["nudge_set_at"] = row["nudge_set_at"].clone();
            }
            out
        }
        None => Value::Null,
    })
}

/// The row's delivery mode. A row made before M7 step 13, or one that says anything else, is `offers`.
fn delivery_of(row: &Value) -> Delivery {
    row["delivery"]
        .as_str()
        .and_then(Delivery::from_name)
        .unwrap_or(Delivery::Offers)
}

fn nudge_state(row: &Value) -> NudgeState {
    NudgeState {
        version: int(&row["version"]).max(0) as u64,
        verified: row["verified_at"].as_i64().is_some(),
        opted_in_version: row["nudge_version"].as_i64().map(|v| v.max(0) as u64),
    }
}

/// The endpoint as a challenge sees it. `proving` is whether a staged next secret can be challenged under now: staged, in
/// its window and openable. The challenge count is then the staged secret's own, and otherwise the current one's.
fn registration(row: &Value, proving: bool) -> Registration {
    Registration {
        version: int(&row["version"]).max(0) as u64,
        delivery: delivery_of(row),
        enabled: int(&row["enabled"]) == 1,
        verified: row["verified_at"].as_i64().is_some(),
        verify_attempts: int(&row[if proving {
            "next_secret_verify_attempts"
        } else {
            "verify_attempts"
        }]),
        secret_staged: proving,
    }
}

fn refused(refusal: NudgeRefusal) -> ApiError {
    let (status, code) = refusal.code();
    // error-codes: no_endpoint, not_a_nudge_endpoint, endpoint_switched_off, verify_attempts_exhausted, verify_rate_limited, endpoint_unverified, endpoint_changed
    ApiError::api(status, code)
}

fn audit(
    sql: &SqlStorage,
    kind: &str,
    actor: &str,
    version: i64,
    reason: Option<&str>,
    now: i64,
) -> R<()> {
    exec(sql, AUDIT_SCHEMA, vec![])?;
    exec(
        sql,
        "INSERT INTO a2a_nudge_audit (type, actor_id, version, reason, created_at) VALUES (?, ?, ?, ?, ?)",
        vec![
            kind.into(),
            actor.into(),
            version.into(),
            reason.map_or(SqlStorageValue::Null, SqlStorageValue::from),
            now.into(),
        ],
    )?;
    exec(
        sql,
        "DELETE FROM a2a_nudge_audit WHERE seq <= (SELECT max(seq) FROM a2a_nudge_audit) - ?",
        vec![AUDIT_KEPT.into()],
    )
}

/// The nudge's audit, newest first, for the agent's organization's admins: IDs, versions and reason codes only.
pub(super) fn audit_json(sql: &SqlStorage) -> R<Value> {
    if !has_table(sql, "a2a_nudge_audit")? {
        return Ok(json!([]));
    }
    Ok(json!(rows(
        sql,
        "SELECT type, actor_id, version, reason, created_at FROM a2a_nudge_audit ORDER BY seq DESC LIMIT 50",
        vec![],
    )?))
}

/// One row of the token rotation's audit, and its ID-only log line for a promotion or a drop. `actor` is `None` when
/// Podster did it: an accepted send, an expiry or a delete.
fn token_audit(
    sql: &SqlStorage,
    kind: &str,
    actor: Option<&str>,
    version: i64,
    reason: NextReason,
    now: i64,
) -> R<()> {
    exec(sql, TOKEN_AUDIT_SCHEMA, vec![])?;
    exec(
        sql,
        "INSERT INTO a2a_token_audit (type, actor_id, version, reason, created_at) VALUES (?, ?, ?, ?, ?)",
        vec![
            kind.into(),
            actor.map_or(SqlStorageValue::Null, SqlStorageValue::from),
            version.into(),
            reason.name().into(),
            now.into(),
        ],
    )?;
    exec(
        sql,
        "DELETE FROM a2a_token_audit WHERE seq <= (SELECT max(seq) FROM a2a_token_audit) - ?",
        vec![AUDIT_KEPT.into()],
    )?;
    let event = match kind {
        "promoted" => "a2a.token_promoted",
        "next_dropped" => "a2a.token_next_dropped",
        "secret_promoted" => "a2a.secret_promoted",
        "secret_next_dropped" => "a2a.secret_next_dropped",
        _ => return Ok(()),
    };
    let agent = connection(sql)?
        .and_then(|c| text(&c["id"]))
        .unwrap_or_default();
    console_log!(
        "{}",
        json!({ "event": event, "agent": agent, "version": version, "reason": reason.name() })
    );
    Ok(())
}

/// Blanks the staged next token. Its sequence number stays, so the next one staged moves past it.
fn clear_next(sql: &SqlStorage) -> R<()> {
    exec(
        sql,
        "UPDATE a2a_endpoint SET next_token_sealed = NULL, next_set_at = NULL, next_expires_at = NULL",
        vec![],
    )
}

/// Blanks the staged next secret (ruling 124). Its sequence number stays, so the next one staged moves past it.
fn clear_next_secret(sql: &SqlStorage) -> R<()> {
    exec(
        sql,
        "UPDATE a2a_endpoint SET next_secret_sealed = NULL, next_secret_set_at = NULL, next_secret_expires_at = NULL,
           next_secret_verify_attempts = 0, next_secret_answered_at = NULL",
        vec![],
    )
}

/// Makes the staged next secret the current one: the old one is gone, the secret's number moves, and the staged one is
/// blanked, all in the caller's transaction (ruling 124). Its challenge count comes with it.
fn promote_secret(sql: &SqlStorage, secret: &str) -> R<()> {
    exec(
        sql,
        "UPDATE a2a_endpoint SET signing_secret = ?, secret_seq = secret_seq + 1, verify_attempts = next_secret_verify_attempts",
        vec![secret.into()],
    )?;
    clear_next_secret(sql)
}

/// Drops a staged next token or next secret past its window (rulings 122 and 124), lazily: every claim, read and set calls
/// this first, so no alarm is needed. The current one stays.
pub(super) fn expire_next(sql: &SqlStorage, now: i64) -> R<()> {
    let Some(row) = stored(sql)? else {
        return Ok(());
    };
    if row["next_token_sealed"].as_str().is_some()
        && next_expired(row["next_expires_at"].as_i64(), now)
    {
        ensure_schema(sql)?;
        clear_next(sql)?;
        token_audit(
            sql,
            "next_dropped",
            None,
            int(&row["version"]),
            NextReason::Expired,
            now,
        )?;
    }
    if row["next_secret_sealed"].as_str().is_some()
        && next_expired(row["next_secret_expires_at"].as_i64(), now)
    {
        ensure_schema(sql)?;
        clear_next_secret(sql)?;
        token_audit(
            sql,
            "secret_next_dropped",
            None,
            int(&row["version"]),
            NextReason::Expired,
            now,
        )?;
    }
    Ok(())
}

/// A fresh 96-bit nonce from the Worker's own `crypto.getRandomValues`. If that isn't there, nothing is sealed.
fn fresh_nonce() -> R<[u8; NONCE_BYTES]> {
    random_bytes::<NONCE_BYTES>().map_err(|_| no_token_storage())
}

/// `N` bytes from the Worker's own `crypto.getRandomValues`, or an error if it isn't there.
fn random_bytes<const N: usize>() -> R<[u8; N]> {
    use wasm_bindgen::JsCast;
    let unavailable = |_| ApiError::internal("no random source");
    let crypto = js_sys::Reflect::get(&js_sys::global(), &"crypto".into()).map_err(unavailable)?;
    let fill: js_sys::Function = js_sys::Reflect::get(&crypto, &"getRandomValues".into())
        .map_err(unavailable)?
        .dyn_into()
        .map_err(unavailable)?;
    let array = js_sys::Uint8Array::new_with_length(N as u32);
    fill.call1(&crypto, &array).map_err(unavailable)?;
    // Built from the filled array, so no buffer of fixed bytes ever stands in for random ones.
    array
        .to_vec()
        .try_into()
        .map_err(|_| ApiError::internal("no random source"))
}

fn new_secret() -> String {
    format!(
        "a2asec_{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

/// `PUT`: `{ "url": "https://…", "token"?: "…" | null, "rotate_secret"?: true, "next_token"?: "…" | null, "promote_next"?: true }`. `rotate_secret` makes a new signing secret for
/// the same URL, returned once, so a lost secret needs no delete. A new URL, or one set after a delete, makes a new registration
/// version and signing secret, returned here once, and clears any token not given in the same request. The same URL keeps
/// its version and secret, keeps the token unless it's replaced or cleared, and turns a switched-off endpoint back on.
/// `key` is the sealing key, if the owner has set it: without it a token can't be stored, and the endpoint can still be set.
///
/// Ruling 122: `next_token` stages a second token beside the current one for the same registration, `null` withdraws it, and
/// `promote_next` makes the staged one current now. Neither goes with `token` or with a new registration, and promoting needs
/// one staged: each is `invalid_argument`. Replacing or clearing the current token, or a new registration, drops a staged one.
///
/// Ruling 124: `next_secret` is `stage`, `promote` or `withdraw`. Staging makes a second signing secret beside the current
/// one, sealed, and returns it once as `next_signing_secret`; the current one keeps signing. It doesn't go with a new
/// registration, `rotate_secret`, `next_token` or `promote_next`, and promoting or withdrawing needs one staged: each is
/// `invalid_argument`. Staging either credential while the other is staged is `409 rotation_pending`. `rotate_secret` and a
/// new registration drop a staged secret. Promoting one on a nudge endpoint by hand proves nothing, so it clears the proof
/// and the opt-in, as an immediate rotation does; only a proof under it keeps them.
pub(super) fn set(
    sql: &SqlStorage,
    key: Option<&[u8]>,
    agent: &str,
    setter: &Setter<'_>,
    body: &Value,
    now: i64,
) -> R<Value> {
    let object = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    if object.keys().any(|k| {
        !matches!(
            k.as_str(),
            "url"
                | "token"
                | "rotate_secret"
                | "delivery"
                | "next_token"
                | "promote_next"
                | "next_secret"
        )
    }) {
        return Err(ApiError::invalid_argument());
    }
    let rotate_secret = match body.get("rotate_secret") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(rotate)) => *rotate,
        Some(_) => return Err(ApiError::invalid_argument()),
    };
    // Left out, it's `offers`, as every endpoint was before M7 step 13.
    // Left out, it keeps the mode in force, decided once the current registration is read below.
    let asked_delivery = match body.get("delivery") {
        None | Some(Value::Null) => None,
        Some(Value::String(name)) => {
            Some(Delivery::from_name(name).ok_or_else(ApiError::invalid_argument)?)
        }
        Some(_) => return Err(ApiError::invalid_argument()),
    };
    let url = body["url"]
        .as_str()
        .ok_or_else(ApiError::invalid_argument)?;
    let url = check_endpoint_url(url).map_err(|_| invalid_url())?;
    let (change, token) = match body.get("token") {
        None => (TokenChange::Unchanged, None),
        Some(Value::Null) => (TokenChange::Clear, None),
        Some(Value::String(token)) if valid_bearer_token(token) => {
            (TokenChange::Replace, Some(token.as_str()))
        }
        Some(_) => return Err(ApiError::invalid_argument()),
    };
    let promote = match body.get("promote_next") {
        None | Some(Value::Null) | Some(Value::Bool(false)) => false,
        Some(Value::Bool(true)) => true,
        Some(_) => return Err(ApiError::invalid_argument()),
    };
    let (next_change, next_token) = match body.get("next_token") {
        None => (NextChange::Unchanged, None),
        Some(Value::Null) => (NextChange::Withdraw, None),
        Some(Value::String(token)) if valid_bearer_token(token) => {
            (NextChange::Stage, Some(token.as_str()))
        }
        Some(_) => return Err(ApiError::invalid_argument()),
    };
    let next_change = match (next_change, promote) {
        (NextChange::Unchanged, true) => NextChange::Promote,
        (_, true) => return Err(ApiError::invalid_argument()),
        (change, false) => change,
    };
    let secret_change = match body.get("next_secret") {
        None | Some(Value::Null) => NextChange::Unchanged,
        Some(Value::String(asked)) => match asked.as_str() {
            "stage" => NextChange::Stage,
            "promote" => NextChange::Promote,
            "withdraw" => NextChange::Withdraw,
            _ => return Err(ApiError::invalid_argument()),
        },
        Some(_) => return Err(ApiError::invalid_argument()),
    };
    // `next_token: null` names a token rotation too, so it doesn't go with a secret's either.
    let other_rotation = body.get("next_token").is_some() || promote;
    ensure_schema(sql)?;
    // A next token past its window is dropped before anything is decided, as if it had never been staged.
    expire_next(sql, now)?;
    let row = stored(sql)?;
    let current_url = row
        .as_ref()
        .and_then(|r| r["url"].as_str())
        .filter(|u| !u.is_empty());
    let highest = row.as_ref().map_or(0, |r| int(&r["version"]).max(0) as u64);
    let current_delivery = row.as_ref().map_or(Delivery::Offers, delivery_of);
    let delivery = delivery_for_set(asked_delivery, current_url.map(|_| current_delivery));
    let outcome = decide_set_for(
        current_url,
        current_delivery,
        highest,
        &url,
        delivery,
        change,
        rotate_secret,
    );
    let secret = if outcome.new_secret {
        new_secret()
    } else {
        row.as_ref()
            .and_then(|r| text(&r["signing_secret"]))
            .unwrap_or_default()
    };
    let staged = row.as_ref().and_then(|r| staged_next(r, now)).is_some();
    let secret_staged = row.as_ref().and_then(|r| staged_secret(r, now)).is_some();
    let version_moves = outcome.version != highest;
    let effect = decide_next(version_moves, change, next_change, staged)
        .map_err(|_| ApiError::invalid_argument())?;
    let secret_effect = decide_secret_next(
        version_moves,
        rotate_secret,
        other_rotation,
        secret_change,
        secret_staged,
        staged,
    )
    .map_err(next_refused)?;
    token_stage_allowed(next_change, secret_staged).map_err(next_refused)?;
    let secret_sealing = matches!(
        secret_effect,
        NextEffect::Stage { .. } | NextEffect::Promote(_)
    );
    // Checked once the request is known to be well formed, so a malformed one answers invalid_argument, as documented.
    if (token.is_some() || next_token.is_some() || secret_sealing) && key.is_none() {
        return Err(no_token_storage());
    }
    // A staged secret promoted by hand is opened from its own binding and becomes the current one. One that can't be opened,
    // as after a key change, can't be promoted.
    let secret = match secret_effect {
        NextEffect::Promote(_) => row
            .as_ref()
            .and_then(|r| open_staged_secret(r, key, agent, now))
            .ok_or_else(no_token_storage)?,
        _ => secret,
    };
    let sealed = match (token, key, effect) {
        (Some(token), Some(key), _) => Some(
            seal(key, &fresh_nonce()?, agent, outcome.version, token)
                .map_err(|_| no_token_storage())?,
        ),
        // Promoted: opened from its own binding and sealed again under the current one, with a fresh nonce. One that can't
        // be opened, as after a key change, can't be promoted.
        (_, _, NextEffect::Promote(_)) => {
            let next = row
                .as_ref()
                .and_then(|r| open_staged(r, key, agent, now))
                .ok_or_else(no_token_storage)?;
            let key = key.ok_or_else(no_token_storage)?;
            Some(
                seal(key, &fresh_nonce()?, agent, outcome.version, &next)
                    .map_err(|_| no_token_storage())?,
            )
        }
        _ if outcome.keep_token => row.as_ref().and_then(|r| text(&r["token_sealed"])),
        _ => None,
    };
    let next_seq = row.as_ref().map_or(0, |r| int(&r["next_seq"]).max(0));
    let next_secret_seq = row
        .as_ref()
        .map_or(0, |r| int(&r["next_secret_seq"]).max(0));
    exec(
        sql,
        "INSERT INTO a2a_endpoint (id, url, version, signing_secret, token_sealed, enabled, consecutive_failures, set_at, set_by, set_by_org, set_by_since)
          VALUES (1, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?)
          ON CONFLICT (id) DO UPDATE SET url = excluded.url, version = excluded.version, signing_secret = excluded.signing_secret,
            token_sealed = excluded.token_sealed, enabled = 1, consecutive_failures = 0, set_at = excluded.set_at,
            set_by = excluded.set_by, set_by_org = excluded.set_by_org, set_by_since = excluded.set_by_since",
        vec![
            url.as_str().into(),
            (outcome.version as i64).into(),
            secret.as_str().into(),
            sealed.as_deref().map_or(SqlStorageValue::Null, SqlStorageValue::from),
            now.into(),
            setter.person.into(),
            setter.org.into(),
            setter.since.into(),
        ],
    )?;
    exec(
        sql,
        "UPDATE a2a_endpoint SET delivery = ?",
        vec![delivery.name().into()],
    )?;
    // The current token's number moves with every change to it, so a send still holding the old one counts for nothing.
    if !outcome.keep_token || matches!(effect, NextEffect::Promote(_)) {
        exec(
            sql,
            "UPDATE a2a_endpoint SET token_seq = token_seq + 1",
            vec![],
        )?;
    }
    // The current secret's number moves with every change to it, so a send still signing with the old one counts for nothing.
    if outcome.new_secret || matches!(secret_effect, NextEffect::Promote(_)) {
        exec(
            sql,
            "UPDATE a2a_endpoint SET secret_seq = secret_seq + 1",
            vec![],
        )?;
    }
    let version = outcome.version as i64;
    match effect {
        NextEffect::Keep => {}
        NextEffect::Stage { replacing } => {
            let (Some(token), Some(key)) = (next_token, key) else {
                return Err(no_token_storage());
            };
            let seq = next_seq + 1;
            let sealed = seal_next(
                key,
                &fresh_nonce()?,
                agent,
                outcome.version,
                seq as u64,
                token,
            )
            .map_err(|_| no_token_storage())?;
            exec(
                sql,
                "UPDATE a2a_endpoint SET next_token_sealed = ?, next_seq = ?, next_set_at = ?, next_expires_at = ?",
                vec![
                    sealed.as_str().into(),
                    seq.into(),
                    now.into(),
                    next_expires_at(now).into(),
                ],
            )?;
            if replacing {
                token_audit(
                    sql,
                    "next_dropped",
                    Some(setter.person),
                    version,
                    NextReason::Replaced,
                    now,
                )?;
            }
            token_audit(
                sql,
                "next_set",
                Some(setter.person),
                version,
                NextReason::Explicit,
                now,
            )?;
        }
        NextEffect::Drop(reason) => {
            clear_next(sql)?;
            // A new registration's drop is recorded against the version the token was staged for.
            let staged_for = if reason == NextReason::UrlChanged {
                highest as i64
            } else {
                version
            };
            token_audit(
                sql,
                "next_dropped",
                Some(setter.person),
                staged_for,
                reason,
                now,
            )?;
        }
        NextEffect::Promote(reason) => {
            clear_next(sql)?;
            token_audit(sql, "promoted", Some(setter.person), version, reason, now)?;
        }
    }
    let mut shown_next_secret = None;
    match secret_effect {
        NextEffect::Keep => {}
        NextEffect::Stage { replacing } => {
            let key = key.ok_or_else(no_token_storage)?;
            let seq = next_secret_seq + 1;
            let next = new_secret();
            let sealed = seal_next_secret(
                key,
                &fresh_nonce()?,
                agent,
                outcome.version,
                seq as u64,
                &next,
            )
            .map_err(|_| no_token_storage())?;
            // Challenges are counted per signing secret: the staged one gets its own count, within the agent's hourly cap, and
            // the current one's stays as it was, whatever happens to the staged one.
            exec(
                sql,
                "UPDATE a2a_endpoint SET next_secret_sealed = ?, next_secret_seq = ?, next_secret_set_at = ?, next_secret_expires_at = ?,
                   challenge = NULL, next_secret_verify_attempts = 0, next_secret_answered_at = NULL",
                vec![
                    sealed.as_str().into(),
                    seq.into(),
                    now.into(),
                    next_expires_at(now).into(),
                ],
            )?;
            if replacing {
                token_audit(
                    sql,
                    "secret_next_dropped",
                    Some(setter.person),
                    version,
                    NextReason::Replaced,
                    now,
                )?;
            }
            token_audit(
                sql,
                "secret_next_set",
                Some(setter.person),
                version,
                NextReason::Explicit,
                now,
            )?;
            shown_next_secret = Some(next);
        }
        NextEffect::Drop(reason) => {
            clear_next_secret(sql)?;
            let staged_for = if reason == NextReason::UrlChanged {
                highest as i64
            } else {
                version
            };
            token_audit(
                sql,
                "secret_next_dropped",
                Some(setter.person),
                staged_for,
                reason,
                now,
            )?;
        }
        NextEffect::Promote(reason) => {
            clear_next_secret(sql)?;
            token_audit(
                sql,
                "secret_promoted",
                Some(setter.person),
                version,
                reason,
                now,
            )?;
        }
    }
    // A new signing secret is a new proof to make, and a new opt-in to give: neither carries over (M7 step 13). A staged one
    // promoted by hand is new and unproved too; only a proof under it keeps them (ruling 124).
    if outcome.new_secret || matches!(secret_effect, NextEffect::Promote(_)) {
        clear_nudge(sql)?;
    }
    let mut out = status_json(sql, key, now)?;
    if outcome.new_secret {
        out["signing_secret"] = json!(secret);
    }
    // Shown here once, and never again: no read, event, inbox entry or log has it.
    if let Some(next) = shown_next_secret {
        out["next_signing_secret"] = json!(next);
    }
    Ok(out)
}

/// `DELETE`, and what a disconnect does: blanks the URL, signing secret and token, keeping the version so the next set moves
/// past it. Deleting nothing is fine.
pub(super) fn delete(sql: &SqlStorage) -> R<Value> {
    if let Some(row) = stored(sql)? {
        ensure_schema(sql)?;
        exec(
            sql,
            "UPDATE a2a_endpoint SET url = '', signing_secret = '', token_sealed = NULL, enabled = 0, consecutive_failures = 0, set_by = NULL,
               token_seq = token_seq + 1, secret_seq = secret_seq + 1",
            vec![],
        )?;
        clear_nudge(sql)?;
        // A staged next token goes with it (ruling 122): disconnect, revoke and the setter leaving all come through here.
        if row["next_token_sealed"].as_str().is_some() {
            clear_next(sql)?;
            token_audit(
                sql,
                "next_dropped",
                None,
                int(&row["version"]),
                NextReason::Deleted,
                now_ms(),
            )?;
        }
        // And so does a staged next secret (ruling 124).
        if row["next_secret_sealed"].as_str().is_some() {
            clear_next_secret(sql)?;
            token_audit(
                sql,
                "secret_next_dropped",
                None,
                int(&row["version"]),
                NextReason::Deleted,
                now_ms(),
            )?;
        }
    }
    Ok(json!({ "deleted": true }))
}

/// Deletes the endpoint only if it's still at `version`, as `delete` does. A newer registration, set since the caller looked,
/// is someone else's to end.
pub(super) fn delete_version(sql: &SqlStorage, version: i64) -> R<Value> {
    match current(sql)? {
        Some(row) if int(&row["version"]) == version => delete(sql),
        _ => Ok(json!({ "deleted": false })),
    }
}

/// `/internal/a2a-endpoint-claim`, for the outbound consumer: what it needs to send, if it may. Only for an active agent with
/// an endpoint that's on and still passes the egress rules, which are checked again here as before each send. A token that
/// can't be opened, because the key changed or is missing, sends nothing and says so, without the token.
///
/// Ruling 122: it names the current token's sequence number, and, when a next token is staged, still in its window and
/// openable, that token and its sequence number too, which the consumer's report hands back. Ruling 124 does the same for
/// the signing secret: `secret_seq`, and `next_signing_secret` with `next_secret_seq` while one is staged. A staged one past its window
/// is dropped here first, and one that can't be opened is left out, so the current one alone is sent.
pub(super) fn claim(sql: &SqlStorage, key: Option<&[u8]>, now: i64) -> R<Value> {
    let skip = |reason: &str| json!({ "send": false, "reason": reason });
    let Some(conn) = connection(sql)? else {
        return Ok(skip("no_agent"));
    };
    if conn["status"].as_str() != Some(ACTIVE) {
        return Ok(skip("disconnected"));
    }
    expire_next(sql, now)?;
    let Some(row) = current(sql)? else {
        return Ok(skip("no_endpoint"));
    };
    if int(&row["enabled"]) != 1 {
        return Ok(skip("switched_off"));
    }
    let url = text(&row["url"]).unwrap_or_default();
    if check_endpoint_url(&url).is_err() {
        exec(sql, "UPDATE a2a_endpoint SET enabled = 0", vec![])?;
        return Ok(skip("refused_url"));
    }
    // Set before step 12 recorded who set it: it sends nothing until it's set again.
    let (Some(set_by), Some(set_by_org), Some(set_by_since)) = (
        text(&row["set_by"]),
        text(&row["set_by_org"]),
        row["set_by_since"].as_i64(),
    ) else {
        return Ok(skip("setter_unknown"));
    };
    let version = int(&row["version"]).max(0) as u64;
    // A nudge endpoint sends only once it has proved control and the owner switched it on for this version (M7 step 13).
    let delivery = delivery_of(&row);
    if delivery == Delivery::Nudge {
        if let Err(hold) = decide_nudge(nudge_state(&row)) {
            return Ok(skip(hold.code()));
        }
    }
    let token = match row["token_sealed"].as_str() {
        None => Value::Null,
        Some(sealed) => {
            let agent = conn["id"].as_str().unwrap_or_default();
            match key.map(|key| open(key, agent, version, sealed)) {
                Some(Ok(token)) => json!(token),
                _ => return Ok(skip("token_unavailable")),
            }
        }
    };
    let mut out = json!({
        "send": true, "agent_id": conn["id"], "org_id": conn["org_id"], "generation": conn["generation"], "url": url, "version": version,
        "signing_secret": row["signing_secret"], "token": token, "token_seq": int(&row["token_seq"]).max(0),
        "secret_seq": int(&row["secret_seq"]).max(0),
        "setter": { "person": set_by, "org": set_by_org, "since": set_by_since },
    });
    let agent = conn["id"].as_str().unwrap_or_default();
    if let (Some(next), Some((_, seq))) =
        (open_staged(&row, key, agent, now), staged_next(&row, now))
    {
        out["next_token"] = json!(next);
        out["next_seq"] = json!(seq);
    }
    // Ruling 124: a staged next secret the consumer re-signs a 401 or 403 under, once. One that can't be opened is left out.
    if let (Some(next), Some((_, seq))) = (
        open_staged_secret(&row, key, agent, now),
        staged_secret(&row, now),
    ) {
        out["next_signing_secret"] = json!(next);
        out["next_secret_seq"] = json!(seq);
    }
    if delivery == Delivery::Nudge {
        // Who switched it on, so the route can check they're still in the agent's organization, as for the setter.
        out["delivery"] = json!(delivery.name());
        out["nudge_by"] = json!({ "person": row["nudge_by"], "org": row["nudge_by_org"], "since": row["nudge_by_since"] });
    }
    Ok(out)
}

/// Clears the proof of control and the owner's opt-in, and any challenge out. Called for every new signing secret, on
/// delete and on disconnect.
fn clear_nudge(sql: &SqlStorage) -> R<()> {
    exec(
        sql,
        "UPDATE a2a_endpoint SET verified_at = NULL, challenge = NULL, verify_attempts = 0, nudge_version = NULL, nudge_by = NULL,
           nudge_by_org = NULL, nudge_by_since = NULL, nudge_set_at = NULL",
        vec![],
    )
}

/// Switches the nudge off if it's still on for `version`, because whoever switched it on has left the agent's
/// organization. The endpoint stays, unverified for nothing: its owner can switch it on again.
pub(super) fn owner_departed(sql: &SqlStorage, version: i64, now: i64) -> R<()> {
    let Some(row) = current(sql)? else {
        return Ok(());
    };
    if int(&row["version"]) != version || row["nudge_version"].as_i64() != Some(version) {
        return Ok(());
    }
    let by = text(&row["nudge_by"]).unwrap_or_default();
    exec(
        sql,
        "UPDATE a2a_endpoint SET nudge_version = NULL, nudge_by = NULL, nudge_by_org = NULL, nudge_by_since = NULL, nudge_set_at = ?",
        vec![now.into()],
    )?;
    audit(sql, "nudge_off", &by, version, Some("owner_departed"), now)
}

/// The first half of `POST .../a2a-endpoint/verify`: whether to send a challenge, and if so the one to send, made and
/// counted here. A verified endpoint answers its status and sends nothing.
pub(super) fn verify_begin(
    sql: &SqlStorage,
    key: Option<&[u8]>,
    actor: &str,
    now: i64,
) -> R<Value> {
    connection(sql)?
        .filter(|c| c["status"].as_str() == Some(ACTIVE))
        .ok_or_else(ApiError::agent_disconnected)?;
    let row = current(sql)?;
    // The agent's challenges in the last hour, whatever endpoint or secret they were for.
    exec(sql, WINDOW_SCHEMA, vec![])?;
    exec(
        sql,
        "DELETE FROM a2a_verify_window WHERE at <= ?",
        vec![(now - VERIFY_WINDOW_MS).into()],
    )?;
    let recent = rows(sql, "SELECT count(*) AS n FROM a2a_verify_window", vec![])?
        .first()
        .map_or(0, |r| int(&r["n"]));
    let agent = connection(sql)?
        .and_then(|c| text(&c["id"]))
        .unwrap_or_default();
    // Ruling 124: while a next secret is staged and can be opened, the challenge goes under it, so a good proof promotes it.
    // One that can't be opened, as after a key change, can't be proved: the current secret is challenged as before.
    let proving = row.as_ref().and_then(|r| {
        let (_, seq) = staged_secret(r, now)?;
        open_staged_secret(r, key, &agent, now).map(|secret| (seq, secret))
    });
    match decide_verify(
        row.as_ref().map(|r| registration(r, proving.is_some())),
        recent,
    )
    .map_err(refused)?
    {
        VerifyStart::AlreadyVerified => {
            let mut out = status_json(sql, key, now)?;
            out["verified"] = json!(true);
            return Ok(json!({ "send": false, "answer": out }));
        }
        VerifyStart::Challenge => {}
    }
    let row = row.ok_or_else(|| refused(NudgeRefusal::NoEndpoint))?;
    let url = text(&row["url"]).unwrap_or_default();
    // A URL the egress rules no longer allow is switched off, as a claim would. The refusal is an answer, not an error, so
    // the transaction keeps the switch-off; the route turns it into `endpoint_switched_off` after the commit.
    if check_endpoint_url(&url).is_err() {
        exec(sql, "UPDATE a2a_endpoint SET enabled = 0", vec![])?;
        return Ok(json!({ "send": false, "refused": "switched_off" }));
    }
    ensure_schema(sql)?;
    let (signing_secret, proving) = match proving {
        Some((seq, secret)) => (secret, Some(seq)),
        None => (text(&row["signing_secret"]).unwrap_or_default(), None),
    };
    // 256 bits from the Worker's random source, as 64 lowercase hex characters.
    let challenge: String = random_bytes::<32>()?
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    // Counted against the secret it goes under.
    exec(
        sql,
        if proving.is_some() {
            "UPDATE a2a_endpoint SET challenge = ?, next_secret_verify_attempts = next_secret_verify_attempts + 1"
        } else {
            "UPDATE a2a_endpoint SET challenge = ?, verify_attempts = verify_attempts + 1"
        },
        vec![challenge.as_str().into()],
    )?;
    exec(
        sql,
        "INSERT INTO a2a_verify_window (at) VALUES (?)",
        vec![now.into()],
    )?;
    let version = int(&row["version"]);
    audit(sql, "challenge_sent", actor, version, None, now)?;
    let mut begun = json!({
        "send": true, "url": url, "version": version, "challenge": challenge, "agent_id": agent,
        "signing_secret": signing_secret,
    });
    if let Some(seq) = proving {
        begun["next_secret_seq"] = json!(seq);
    }
    Ok(begun)
}

/// The second half: records how the challenge was answered, if the registration and its challenge are still the ones it
/// was sent for. `proof` is what the endpoint answered, if it answered usably.
///
/// Ruling 124: a challenge sent under a staged next secret is checked under that one, and counts only while that same one
/// is still staged. A good proof promotes it, and keeps the owner's opt-in, since the URL and version don't move and
/// control is proved again.
pub(super) fn verify_end(
    sql: &SqlStorage,
    key: Option<&[u8]>,
    actor: &str,
    sent: &Value,
    proof: Option<&str>,
    now: i64,
) -> R<Value> {
    let version = sent["version"].as_i64().unwrap_or(-1);
    let challenge = sent["challenge"].as_str().unwrap_or_default();
    let row = current(sql)?;
    let agent = sent["agent_id"].as_str().unwrap_or_default();
    let proving = sent["next_secret_seq"].as_u64();
    // The secret the challenge went under: the staged one it named, if that's still the one staged, or the current one.
    let secret = row.as_ref().and_then(|row| match proving {
        Some(seq) => staged_secret(row, now)
            .filter(|(_, staged)| *staged == seq)
            .and_then(|_| open_staged_secret(row, key, agent, now)),
        None => text(&row["signing_secret"]),
    });
    let proof_ok = secret.as_deref().is_some_and(|secret| {
        valid_challenge(challenge)
            && proof
                .is_some_and(|p| proof_matches(secret, agent, version.max(0) as u64, challenge, p))
    });
    // A staged secret withdrawn, replaced or promoted meanwhile leaves nothing the answer is for.
    let current_challenge = if proving.is_some() && secret.is_none() {
        None
    } else {
        row.as_ref().and_then(|r| r["challenge"].as_str())
    };
    let result = decide_verify_result(
        version.max(0) as u64,
        challenge,
        row.as_ref().map(|r| int(&r["version"]).max(0) as u64),
        current_challenge,
        proof_ok,
    );
    let reason = match (result, proof) {
        (VerifyResult::Verified, _) => None,
        (VerifyResult::Stale, _) => Some("endpoint_changed"),
        (VerifyResult::Failed, None) => Some("no_answer"),
        (VerifyResult::Failed, Some(_)) => Some("wrong_proof"),
    };
    match result {
        VerifyResult::Verified => {
            exec(
                sql,
                "UPDATE a2a_endpoint SET verified_at = ?, challenge = NULL",
                vec![now.into()],
            )?;
            if let (Some(_), Some(secret)) = (proving, secret.as_deref()) {
                ensure_schema(sql)?;
                promote_secret(sql, secret)?;
                token_audit(
                    sql,
                    "secret_promoted",
                    Some(actor),
                    version,
                    NextReason::Proved,
                    now,
                )?;
            }
        }
        VerifyResult::Failed => exec(sql, "UPDATE a2a_endpoint SET challenge = NULL", vec![])?,
        VerifyResult::Stale => {}
    }
    let kind = if result == VerifyResult::Verified {
        "verified"
    } else {
        "verify_failed"
    };
    audit(sql, kind, actor, version, reason, now)?;
    let mut out = status_json(sql, key, now)?;
    if out.is_null() {
        out = json!({});
    }
    out["verified"] = json!(result == VerifyResult::Verified);
    if let Some(reason) = reason {
        out["reason"] = json!(reason);
    }
    Ok(out)
}

/// `PUT /v1/agents/{agent}/a2a-endpoint/nudge` with `{ "on": bool, "version"?: n }`: the owner's opt-in, by a person who
/// administers the agent's organization, which the route has checked. On names the verified version the owner was shown.
pub(super) fn switch_nudge(
    sql: &SqlStorage,
    key: Option<&[u8]>,
    by: &Setter<'_>,
    body: &Value,
    now: i64,
) -> R<Value> {
    let object = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    if object
        .keys()
        .any(|k| !matches!(k.as_str(), "on" | "version"))
    {
        return Err(ApiError::invalid_argument());
    }
    let on = body["on"]
        .as_bool()
        .ok_or_else(ApiError::invalid_argument)?;
    let version = match body.get("version") {
        None | Some(Value::Null) => None,
        Some(v) => Some(v.as_u64().ok_or_else(ApiError::invalid_argument)?),
    };
    let row = current(sql)?;
    decide_opt_in(row.as_ref().map(|r| registration(r, false)), on, version).map_err(refused)?;
    if let Some(row) = row {
        ensure_schema(sql)?;
        let current_version = int(&row["version"]);
        if on {
            exec(
                sql,
                "UPDATE a2a_endpoint SET nudge_version = ?, nudge_by = ?, nudge_by_org = ?, nudge_by_since = ?, nudge_set_at = ?",
                vec![current_version.into(), by.person.into(), by.org.into(), by.since.into(), now.into()],
            )?;
        } else {
            exec(
                sql,
                "UPDATE a2a_endpoint SET nudge_version = NULL, nudge_by = NULL, nudge_by_org = NULL, nudge_by_since = NULL, nudge_set_at = ?",
                vec![now.into()],
            )?;
        }
        audit(
            sql,
            if on { "nudge_on" } else { "nudge_off" },
            by.person,
            current_version,
            None,
            now,
        )?;
    }
    status_json(sql, key, now)
}

/// `/internal/a2a-endpoint-pin`: the endpoint's URL and version, and whether it's usable now, with no secret or token, so a
/// room can check a held response's endpoint is still the one in force before submitting it (decision 174). It also names
/// who set it, so the route can check they're still in the agent's organization, as a claim does. The route strips that.
pub(super) fn pin(sql: &SqlStorage) -> R<Value> {
    let inactive = json!({ "active": false });
    let Some(conn) = connection(sql)? else {
        return Ok(inactive);
    };
    let Some(row) = current(sql)? else {
        return Ok(inactive);
    };
    let url = text(&row["url"]).unwrap_or_default();
    let active = conn["status"].as_str() == Some(ACTIVE)
        && int(&row["enabled"]) == 1
        && check_endpoint_url(&url).is_ok();
    Ok(json!({
        "active": active, "url": url, "version": int(&row["version"]).max(0),
        "setter": { "person": row["set_by"], "org": row["set_by_org"], "since": row["set_by_since"] },
    }))
}

/// `/internal/a2a-endpoint-report` with `{ "version": n, "ok": bool, "token_seq"?: n, "accepted"?: "current" | "next",
/// "next_seq"?: n }`: counts one request's result toward switching the endpoint off. A report for an older version, or a
/// deleted or switched-off endpoint, changes nothing. Ruling 122: a send the endpoint accepted with the staged next token
/// promotes it, if that same one is still staged, in this transaction. A result counts only for the token in force now.
///
/// Ruling 124: `accepted: "next_secret"` with `secret_seq` and `next_secret_seq` does the same for the signing secret, except
/// on a nudge endpoint, where it only counts: a proof promotes that one.
pub(super) fn report(sql: &SqlStorage, key: Option<&[u8]>, body: &Value, now: i64) -> R<Value> {
    let version = body["version"]
        .as_u64()
        .ok_or_else(ApiError::invalid_argument)?;
    let ok = body["ok"]
        .as_bool()
        .ok_or_else(ApiError::invalid_argument)?;
    let seq = |name: &str| match body.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_u64()
            .map(Some)
            .ok_or_else(ApiError::invalid_argument),
    };
    let (token_seq, next_seq) = (seq("token_seq")?, seq("next_seq")?);
    let (secret_seq, next_secret_seq) = (seq("secret_seq")?, seq("next_secret_seq")?);
    let accepted = match body.get("accepted") {
        None | Some(Value::Null) => None,
        Some(Value::String(slot)) if slot == "current" => Some(Slot::Current),
        Some(Value::String(slot)) if slot == "next" => Some(Slot::Next),
        Some(Value::String(slot)) if slot == "next_secret" => Some(Slot::NextSecret),
        Some(_) => return Err(ApiError::invalid_argument()),
    };
    expire_next(sql, now)?;
    let row = current(sql)?;
    let tokens_now = TokensNow {
        version: row.as_ref().map(|r| int(&r["version"]).max(0) as u64),
        enabled: row.as_ref().is_some_and(|r| int(&r["enabled"]) == 1),
        failures: row.as_ref().map_or(0, |r| int(&r["consecutive_failures"])),
        token_seq: row
            .as_ref()
            .map_or(0, |r| int(&r["token_seq"]).max(0) as u64),
        next_seq: row
            .as_ref()
            .and_then(|r| staged_next(r, now))
            .map(|(_, seq)| seq),
        secret_seq: row
            .as_ref()
            .map_or(0, |r| int(&r["secret_seq"]).max(0) as u64),
        next_secret_seq: row
            .as_ref()
            .and_then(|r| staged_secret(r, now))
            .map(|(_, seq)| seq),
        secret_promotes_on_send: row
            .as_ref()
            .is_some_and(|r| delivery_of(r) != Delivery::Nudge),
    };
    let decision = decide_token_report(
        tokens_now,
        TokenReport {
            version,
            ok,
            token_seq,
            accepted,
            next_seq,
            secret_seq,
            next_secret_seq,
        },
    );
    let mut outcome = decision.outcome;
    let mut promoted = false;
    if decision.promote {
        // Opened from its own binding and sealed again under the current one with a fresh nonce. If it can't be opened, as
        // after a key change, nothing is promoted and the result counts for nothing.
        let agent = connection(sql)?
            .and_then(|c| text(&c["id"]))
            .unwrap_or_default();
        let next = row.as_ref().and_then(|r| open_staged(r, key, &agent, now));
        match (next, key) {
            (Some(next), Some(key)) => {
                let sealed = seal(key, &fresh_nonce()?, &agent, version, &next)
                    .map_err(|_| no_token_storage())?;
                ensure_schema(sql)?;
                exec(
                    sql,
                    "UPDATE a2a_endpoint SET token_sealed = ?, token_seq = token_seq + 1",
                    vec![sealed.as_str().into()],
                )?;
                clear_next(sql)?;
                token_audit(
                    sql,
                    "promoted",
                    None,
                    version as i64,
                    NextReason::Accepted,
                    now,
                )?;
                promoted = true;
            }
            _ => outcome = ReportOutcome::Ignored,
        }
    }
    // A nudge endpoint answered under the staged secret: kept, from its first such answer, for the read (ruling 124).
    if decision.secret_answered {
        ensure_schema(sql)?;
        exec(
            sql,
            "UPDATE a2a_endpoint SET next_secret_answered_at = coalesce(next_secret_answered_at, ?)",
            vec![now.into()],
        )?;
    }
    let mut secret_promoted = false;
    if decision.promote_secret {
        // Opened from its own binding, and the current secret from now on. If it can't be opened, nothing is promoted and the
        // result counts for nothing.
        let agent = connection(sql)?
            .and_then(|c| text(&c["id"]))
            .unwrap_or_default();
        match row
            .as_ref()
            .and_then(|r| open_staged_secret(r, key, &agent, now))
        {
            Some(next) => {
                ensure_schema(sql)?;
                promote_secret(sql, &next)?;
                token_audit(
                    sql,
                    "secret_promoted",
                    None,
                    version as i64,
                    NextReason::Accepted,
                    now,
                )?;
                secret_promoted = true;
            }
            None => outcome = ReportOutcome::Ignored,
        }
    }
    let name =
        match outcome {
            ReportOutcome::Ignored => "ignored",
            ReportOutcome::Reset => {
                exec(
                    sql,
                    "UPDATE a2a_endpoint SET consecutive_failures = 0, last_report_at = ?",
                    vec![now.into()],
                )?;
                "reset"
            }
            ReportOutcome::Counted(failures) => {
                exec(
                    sql,
                    "UPDATE a2a_endpoint SET consecutive_failures = ?, last_report_at = ?",
                    vec![failures.into(), now.into()],
                )?;
                "counted"
            }
            ReportOutcome::SwitchedOff => {
                exec(
                sql,
                "UPDATE a2a_endpoint SET consecutive_failures = ?, enabled = 0, last_report_at = ?",
                vec![podster_egress::endpoint::MAX_ENDPOINT_FAILURES.into(), now.into()],
            )?;
                "switched_off"
            }
        };
    let mut out = json!({ "outcome": name });
    if promoted {
        out["promoted"] = json!(true);
    }
    if secret_promoted {
        out["secret_promoted"] = json!(true);
    }
    Ok(out)
}

/// The sealing key from the Worker's environment, if the owner has set a valid one. A value that's set but isn't 64 hex
/// characters fails closed, as if unset, and logs one code with nothing of the value in it.
pub(super) fn key(env: &Env) -> Option<Vec<u8>> {
    let secret = env.secret(KEY_SECRET).ok()?.to_string();
    let key = parse_key(&secret);
    if key.is_none() {
        console_error!("a2a.token_key_invalid");
    }
    key
}
