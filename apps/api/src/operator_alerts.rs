//! Emailing operators when a finding appears (docs/spec/OPERATOR-ALERTS.md, architect ruling 123), the API's half.
//!
//! **Off unless `OPERATOR_ALERTS` is exactly `true`,** which no environment sets. While it's off nothing here decides,
//! queues or answers, and findings behave exactly as before: the two routes answer `not_found`, as a path nobody defined.
//! The only trace is this module's tables, which the `Moderation` object creates empty with the rest of its schema on
//! every request, and which stay empty.
//!
//! Core decides (`podster_core::operator_alert`); this object only reads and writes. Every finding is written through
//! `reconcile::record`, and while the switch is on that write, the key's alert state and any outbox row commit in one
//! `transactionSync`, so a finding is never kept without its alert, nor an alert queued for a finding that wasn't kept. A
//! sweep, at the end of each 5-minute entries pass and at each claim, reads the record against the alert state: it sends
//! reminders and clears whichever path removed a row, and tells a finding the record write's hook missed. The first sweep
//! with the switch on, or one after a gap, records what is open silently and queues one summary of counts by code
//! (ruling 123, Q4).
//!
//! The gateway holds the addresses, so it pulls: `POST /v1/operator-alerts/claim` leases up to 50 outbox rows, each
//! already rendered with codes and IDs only (a name-like subject as `ref:` and 12 hex characters, Q3), with the operators
//! read from `OPERATORS` now, and `…/ack` says which operators got which rows, or why nothing was sent. A row goes once
//! every current operator has it. Both take only the gateway's `operator_alerts` service assertion, bound to the body.
//!
//! The outbox holds at most 500 rows, and drops a row undelivered for 7 days; one `alerts_overflow` row counts what was
//! dropped either way. Logs carry codes and counts only.
use crate::error::ApiError;
use crate::store::{exec, in_transaction, int, rows, transaction_sync_on};
use podster_core::operator_alert::{
    self as decide, fresh, on_seen, on_sweep, seed, shown_detail, shown_subject, tell_failure,
    tier, tiered_codes, AlertState, Failure, Send, Tier,
};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use wasm_bindgen::JsValue;
use worker::*;

type R<T> = std::result::Result<T, ApiError>;

/// The switch's name. Exactly `true` is on; anything else, or unset, is off.
pub(crate) const SWITCH: &str = "OPERATOR_ALERTS";

/// The routes, under the gateway's service assertion alone.
pub(crate) const CLAIM_PATH: &str = "/operator-alerts/claim";
pub(crate) const ACK_PATH: &str = "/operator-alerts/ack";

/// Forward-only, safe to run again, like the rest of the object's schema. `operator_alert`: each key's state, as core
/// keeps it. `operator_alert_outbox`: what is queued, with the finding's raw subject, which never leaves this object as it
/// is. `operator_alert_delivered`: which operator has which row, or whose share of it was given up. `operator_alert_failed`: how
/// many sends of a row to an operator failed. `operator_alert_lease`: which operator's share of a row a claim handed out,
/// until when; an ack counts an operator's outcome for a row only against such a lease, and spends it. `operator_alert_meta`: when the record was seeded and
/// last swept, and how many runs in a row failed.
pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS operator_alert (code TEXT NOT NULL CHECK (length(code) BETWEEN 1 AND 64), subject TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 253),
  appeared_at INTEGER NOT NULL, last_sent_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, gone_since INTEGER, closed_at INTEGER, cleared_sent_at INTEGER,
  flaps INTEGER NOT NULL DEFAULT 0 CHECK (typeof(flaps) = 'integer' AND flaps >= 0), PRIMARY KEY (code, subject)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS operator_alert_outbox (seq INTEGER PRIMARY KEY, code TEXT NOT NULL CHECK (length(code) BETWEEN 1 AND 64),
  subject TEXT CHECK (subject IS NULL OR length(subject) BETWEEN 1 AND 253), detail TEXT CHECK (detail IS NULL OR length(detail) BETWEEN 1 AND 64),
  kind TEXT NOT NULL CHECK (kind IN ('appeared', 'reminder', 'cleared', 'summary', 'overflow')), tier TEXT NOT NULL CHECK (tier IN ('a', 'b')),
  first_seen_at INTEGER, last_seen_at INTEGER, seen INTEGER, flaps INTEGER NOT NULL DEFAULT 0, count INTEGER,
  queued_at INTEGER NOT NULL, claimed_until INTEGER, tries INTEGER NOT NULL DEFAULT 0 CHECK (typeof(tries) = 'integer' AND tries >= 0));
CREATE TABLE IF NOT EXISTS operator_alert_delivered (seq INTEGER NOT NULL, person TEXT NOT NULL CHECK (length(person) BETWEEN 1 AND 128),
  PRIMARY KEY (seq, person)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS operator_alert_failed (seq INTEGER NOT NULL, person TEXT NOT NULL CHECK (length(person) BETWEEN 1 AND 128),
  sends INTEGER NOT NULL CHECK (typeof(sends) = 'integer' AND sends >= 1), PRIMARY KEY (seq, person)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS operator_alert_lease (seq INTEGER NOT NULL, person TEXT NOT NULL CHECK (length(person) BETWEEN 1 AND 128),
  until INTEGER NOT NULL, PRIMARY KEY (seq, person)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS operator_alert_meta (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), seeded_at INTEGER, last_swept_at INTEGER,
  failed_runs INTEGER NOT NULL DEFAULT 0 CHECK (typeof(failed_runs) = 'integer' AND failed_runs >= 0)) WITHOUT ROWID;
";

/// The `Moderation` object's storage and whether its Worker's switch is on, set as each of its requests and alarms
/// starts. There is one `Moderation` object for the deployment (`id_from_name("moderation")`), so whichever of its
/// requests set this, it names the same storage. Only that object's code reaches [`recorded`]. Unset, alerts act as off
/// for the record's write, and the next sweep tells what that write didn't.
struct Context {
    storage: JsValue,
    on: bool,
}

thread_local! {
    static CONTEXT: RefCell<Option<Context>> = const { RefCell::new(None) };
}

/// Called as each of the `Moderation` object's requests and alarms starts.
pub(crate) fn enter(state: &State, env: &Env) {
    let on = matches!(crate::setting(env, SWITCH), crate::Setting::Text(value) if value == "true");
    let storage: Option<JsValue> = state.as_raw().storage().ok().map(Into::into);
    CONTEXT.with(|context| {
        *context.borrow_mut() = storage.map(|storage| Context { storage, on });
    });
}

/// Whether the switch is on for this object. Test builds can also switch it on while the object holds a table named
/// `test_operator_alerts_on`, which a test makes and drops.
pub(crate) fn switched_on(sql: &SqlStorage) -> bool {
    let on = CONTEXT.with(|context| context.borrow().as_ref().is_some_and(|c| c.on));
    #[cfg(feature = "failpoints")]
    if !on && test_table(sql, "test_operator_alerts_on") {
        return true;
    }
    let _ = sql;
    on
}

#[cfg(feature = "failpoints")]
fn test_table(sql: &SqlStorage, name: &str) -> bool {
    rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
        vec![name.into()],
    )
    .is_ok_and(|found| !found.is_empty())
}

/// How `reconcile::record` writes one finding: the code and subject it kept, which is `findings_full` when the record
/// is full, or nothing when it dropped it.
pub(crate) type Write =
    fn(&SqlStorage, &str, &str, Option<&str>, i64) -> R<Option<(String, String)>>;

/// One finding written by `write`, and, while the switch is on, its alert decided and queued in the same transaction.
pub(crate) fn recorded(
    sql: &SqlStorage,
    code: &str,
    subject: &str,
    detail: Option<&str>,
    now: i64,
    write: Write,
) -> R<()> {
    let storage = CONTEXT.with(|context| context.borrow().as_ref().map(|c| c.storage.clone()));
    let storage = match storage {
        Some(storage) if switched_on(sql) => storage,
        _ => return write(sql, code, subject, detail, now).map(|_| ()),
    };
    if in_transaction() {
        // Already inside one of this object's transactions, which commits or rolls back the whole of it.
        if let Some((code, subject)) = write(sql, code, subject, detail, now)? {
            after_record(sql, &code, &subject, now)?;
        }
        return Ok(());
    }
    let (sql, code, subject, detail) = (
        sql.clone(),
        code.to_owned(),
        subject.to_owned(),
        detail.map(str::to_owned),
    );
    transaction_sync_on(&storage, move || {
        if let Some((code, subject)) = write(&sql, &code, &subject, detail.as_deref(), now)? {
            after_record(&sql, &code, &subject, now)?;
        }
        Ok(())
    })
}

struct Meta {
    seeded_at: Option<i64>,
    last_swept_at: Option<i64>,
    failed_runs: i64,
}

fn meta(sql: &SqlStorage) -> R<Meta> {
    let found = rows(
        sql,
        "SELECT seeded_at, last_swept_at, failed_runs FROM operator_alert_meta WHERE singleton = 1",
        vec![],
    )?;
    Ok(found.first().map_or(
        Meta {
            seeded_at: None,
            last_swept_at: None,
            failed_runs: 0,
        },
        |row| Meta {
            seeded_at: row["seeded_at"].as_i64(),
            last_swept_at: row["last_swept_at"].as_i64(),
            failed_runs: int(&row["failed_runs"]),
        },
    ))
}

fn state_of(row: &Value) -> AlertState {
    AlertState {
        appeared_at: int(&row["appeared_at"]),
        last_sent_at: int(&row["last_sent_at"]),
        last_seen_at: int(&row["last_seen_at"]),
        gone_since: row["gone_since"].as_i64(),
        closed_at: row["closed_at"].as_i64(),
        cleared_sent_at: row["cleared_sent_at"].as_i64(),
        flaps: int(&row["flaps"]),
    }
}

fn opt(value: Option<i64>) -> SqlStorageValue {
    value.map_or(SqlStorageValue::Null, Into::into)
}

fn write_state(sql: &SqlStorage, code: &str, subject: &str, state: &AlertState) -> R<()> {
    exec(
        sql,
        "INSERT INTO operator_alert (code, subject, appeared_at, last_sent_at, last_seen_at, gone_since, closed_at, cleared_sent_at, flaps)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (code, subject) DO UPDATE SET appeared_at = excluded.appeared_at, last_sent_at = excluded.last_sent_at,
             last_seen_at = excluded.last_seen_at, gone_since = excluded.gone_since, closed_at = excluded.closed_at,
             cleared_sent_at = excluded.cleared_sent_at, flaps = excluded.flaps",
        vec![
            code.into(),
            subject.into(),
            state.appeared_at.into(),
            state.last_sent_at.into(),
            state.last_seen_at.into(),
            opt(state.gone_since),
            opt(state.closed_at),
            opt(state.cleared_sent_at),
            state.flaps.into(),
        ],
    )
}

/// A finding's row, as the record holds it now.
struct Finding {
    detail: Option<String>,
    first_seen_at: i64,
    last_seen_at: i64,
    seen: i64,
}

fn finding_of(row: &Value) -> Finding {
    Finding {
        detail: row["detail"].as_str().map(str::to_owned),
        first_seen_at: int(&row["first_seen_at"]),
        last_seen_at: int(&row["last_seen_at"]),
        seen: int(&row["seen"]),
    }
}

/// One row queued for a key, with the finding as it was, or past the cap, counted on the overflow row instead.
fn queue(
    sql: &SqlStorage,
    (code, subject): (&str, &str),
    tier: Tier,
    send: Send,
    finding: Option<&Finding>,
    flaps: i64,
    now: i64,
) -> R<()> {
    // Test builds only: the outbox fails to write while this object holds `test_alert_outbox_down`.
    #[cfg(feature = "failpoints")]
    if test_table(sql, "test_alert_outbox_down") {
        return Err(ApiError::internal("test: alert not queued"));
    }
    if queued(sql)? >= decide::OUTBOX_MAX {
        return overflow(sql, 1, now);
    }
    let detail = send
        .detail()
        .map(str::to_owned)
        .or_else(|| finding.and_then(|f| f.detail.clone()));
    exec(
        sql,
        "INSERT INTO operator_alert_outbox (code, subject, detail, kind, tier, first_seen_at, last_seen_at, seen, flaps, queued_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        vec![
            code.into(),
            subject.into(),
            detail.into(),
            send.kind().into(),
            tier.name().into(),
            opt(finding.map(|f| f.first_seen_at)),
            opt(finding.map(|f| f.last_seen_at)),
            opt(finding.map(|f| f.seen)),
            flaps.into(),
            now.into(),
        ],
    )
}

fn queued(sql: &SqlStorage) -> R<i64> {
    Ok(rows(
        sql,
        "SELECT count(*) AS n FROM operator_alert_outbox WHERE kind != 'overflow'",
        vec![],
    )?
    .first()
    .map_or(0, |row| int(&row["n"])))
}

/// Counts `n` alerts dropped on the overflow row that no run holds, or a new one.
fn overflow(sql: &SqlStorage, n: i64, now: i64) -> R<()> {
    let open = rows(
        sql,
        "SELECT seq FROM operator_alert_outbox WHERE kind = 'overflow' AND (claimed_until IS NULL OR claimed_until <= ?) ORDER BY seq LIMIT 1",
        vec![now.into()],
    )?;
    match open.first() {
        Some(row) => exec(
            sql,
            "UPDATE operator_alert_outbox SET count = count + ? WHERE seq = ?",
            vec![n.into(), int(&row["seq"]).into()],
        ),
        None => exec(
            sql,
            "INSERT INTO operator_alert_outbox (code, kind, tier, count, queued_at) VALUES (?, 'overflow', 'a', ?, ?)",
            vec![decide::OVERFLOW.into(), n.into(), now.into()],
        ),
    }
}

/// The record's write just kept `(code, subject)`: core decides on it, in the write's own transaction. Only while the
/// record is seeded and swept recently ([`fresh`]); otherwise the next sweep seeds it with the rest.
fn after_record(sql: &SqlStorage, code: &str, subject: &str, now: i64) -> R<()> {
    let Some(tier) = tier(code) else {
        return Ok(());
    };
    let at = meta(sql)?;
    if !fresh(at.seeded_at.is_some(), at.last_swept_at, now) {
        return Ok(());
    }
    let Some(finding) = rows(
        sql,
        "SELECT detail, first_seen_at, last_seen_at, seen FROM takedown_finding WHERE code = ? AND subject = ?",
        vec![code.into(), subject.into()],
    )?
    .first()
    .map(finding_of) else {
        return Ok(());
    };
    let state = rows(
        sql,
        "SELECT * FROM operator_alert WHERE code = ? AND subject = ?",
        vec![code.into(), subject.into()],
    )?
    .first()
    .map(state_of);
    let (next, send) = on_seen(state.as_ref(), finding.last_seen_at, now);
    write_state(sql, code, subject, &next)?;
    if let Some(send) = send {
        queue(
            sql,
            (code, subject),
            tier,
            send,
            Some(&finding),
            next.flaps,
            now,
        )?;
    }
    Ok(())
}

/// The sweep: every tiered finding against the alert state. Runs inside one of the object's transactions. A key the
/// record's write didn't tell is told here; a key gone an hour is closed; a reminder is due here. The first sweep with
/// the switch on, or the first after a gap, seeds what it doesn't know silently and queues one summary row for each code,
/// with how many. Then the outbox's 7-day drop.
pub(crate) fn sweep(sql: &SqlStorage, now: i64) -> R<()> {
    if !switched_on(sql) {
        return Ok(());
    }
    let at = meta(sql)?;
    let seeding = !fresh(at.seeded_at.is_some(), at.last_swept_at, now);
    let codes: Vec<&str> = tiered_codes().collect();
    let findings = rows(
        sql,
        &format!(
            "SELECT code, subject, detail, first_seen_at, last_seen_at, seen FROM takedown_finding WHERE code IN ({})",
            vec!["?"; codes.len()].join(", ")
        ),
        codes.iter().map(|code| (*code).into()).collect(),
    )?;
    let mut states: BTreeMap<(String, String), AlertState> =
        rows(sql, "SELECT * FROM operator_alert", vec![])?
            .iter()
            .filter_map(|row| {
                Some((
                    (
                        row["code"].as_str()?.to_owned(),
                        row["subject"].as_str()?.to_owned(),
                    ),
                    state_of(row),
                ))
            })
            .collect();
    let mut summary: BTreeMap<String, i64> = BTreeMap::new();
    for row in &findings {
        let (Some(code), Some(subject)) = (row["code"].as_str(), row["subject"].as_str()) else {
            continue;
        };
        let Some(tier) = tier(code) else { continue };
        let finding = finding_of(row);
        let known = states.remove(&(code.to_owned(), subject.to_owned()));
        let (next, send) = match known {
            None if seeding => {
                *summary.entry(code.to_owned()).or_default() += 1;
                (seed(finding.last_seen_at, now), None)
            }
            None => on_seen(None, finding.last_seen_at, now),
            Some(state) => on_sweep(tier, &state, Some(finding.last_seen_at), now),
        };
        if known != Some(next) {
            write_state(sql, code, subject, &next)?;
        }
        if let Some(send) = send {
            queue(
                sql,
                (code, subject),
                tier,
                send,
                Some(&finding),
                next.flaps,
                now,
            )?;
        }
    }
    // What is left has no row in the record now.
    for ((code, subject), state) in states {
        let forgotten = |sql: &SqlStorage| {
            exec(
                sql,
                "DELETE FROM operator_alert WHERE code = ? AND subject = ?",
                vec![code.as_str().into(), subject.as_str().into()],
            )
        };
        let Some(tier) = tier(&code) else {
            forgotten(sql)?;
            continue;
        };
        let (next, send) = on_sweep(tier, &state, None, now);
        if decide::forget(&next, now) {
            forgotten(sql)?;
        } else if next != state {
            write_state(sql, &code, &subject, &next)?;
        }
        if let Some(send) = send {
            queue(sql, (&code, &subject), tier, send, None, next.flaps, now)?;
        }
    }
    for (code, count) in &summary {
        if queued(sql)? >= decide::OUTBOX_MAX {
            overflow(sql, 1, now)?;
            continue;
        }
        exec(
            sql,
            "INSERT INTO operator_alert_outbox (code, kind, tier, count, queued_at) VALUES (?, 'summary', 'a', ?, ?)",
            vec![code.as_str().into(), (*count).into(), now.into()],
        )?;
    }
    // Undelivered for 7 days: dropped, and counted. An overflow row that old just goes.
    let stale = now - decide::OUTBOX_KEPT_MS;
    let dropped = rows(
        sql,
        "SELECT count(*) AS n FROM operator_alert_outbox WHERE queued_at < ? AND kind != 'overflow'",
        vec![stale.into()],
    )?
    .first()
    .map_or(0, |row| int(&row["n"]));
    exec(
        sql,
        "DELETE FROM operator_alert_outbox WHERE queued_at < ?",
        vec![stale.into()],
    )?;
    if dropped > 0 {
        console_log!(
            "operator alerts: undelivered for 7 days: code=alerts_dropped count={dropped}"
        );
        overflow(sql, dropped, now)?;
    }
    exec(
        sql,
        "DELETE FROM operator_alert_delivered WHERE seq NOT IN (SELECT seq FROM operator_alert_outbox)",
        vec![],
    )?;
    exec(
        sql,
        "INSERT INTO operator_alert_meta (singleton, seeded_at, last_swept_at) VALUES (1, ?, ?)
           ON CONFLICT (singleton) DO UPDATE SET seeded_at = COALESCE(seeded_at, excluded.seeded_at), last_swept_at = excluded.last_swept_at",
        vec![now.into(), now.into()],
    )?;
    if !summary.is_empty() {
        console_log!(
            "operator alerts: open findings seeded silently: codes={} count={}",
            summary.len(),
            summary.values().sum::<i64>()
        );
    }
    Ok(())
}

/// A person ID as `OPERATORS` must hold one to be emailed.
fn person_id(id: &str) -> bool {
    id.strip_prefix("per_").is_some_and(|rest| {
        !rest.is_empty()
            && id.len() <= 128
            && rest
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    })
}

/// The operators to email, read from the configured `OPERATORS` at this moment.
pub(crate) fn operators_now(configured: &str) -> Vec<String> {
    let mut seen = BTreeSet::new();
    podster_policy::moderation::parse_operators(configured)
        .into_iter()
        .filter(|id| person_id(id) && seen.insert(*id))
        .map(str::to_owned)
        .collect()
}

/// Rows every current operator has: done with.
fn settle_delivered(sql: &SqlStorage, operators: &[String]) -> R<()> {
    if operators.is_empty() {
        return Ok(());
    }
    let marks = vec!["?"; operators.len()].join(", ");
    let mut bindings: Vec<SqlStorageValue> =
        operators.iter().map(|id| id.as_str().into()).collect();
    bindings.push((operators.len() as i64).into());
    exec(
        sql,
        &format!(
            "DELETE FROM operator_alert_outbox WHERE seq IN (SELECT seq FROM operator_alert_delivered WHERE person IN ({marks}) GROUP BY seq HAVING count(*) >= ?)"
        ),
        bindings,
    )?;
    exec(
        sql,
        "DELETE FROM operator_alert_delivered WHERE seq NOT IN (SELECT seq FROM operator_alert_outbox)",
        vec![],
    )?;
    exec(
        sql,
        "DELETE FROM operator_alert_failed WHERE seq NOT IN (SELECT seq FROM operator_alert_outbox)",
        vec![],
    )?;
    exec(
        sql,
        "DELETE FROM operator_alert_lease WHERE seq NOT IN (SELECT seq FROM operator_alert_outbox)",
        vec![],
    )
}

/// Records `operator_alerts_failing` through the record's own write, by its one subject, with why as `detail`.
fn tell(sql: &SqlStorage, failure: Failure, now: i64, write: Write) -> R<()> {
    console_error!(
        "operator alerts: email to operators is failing: code={} detail={}",
        decide::FAILING,
        failure.name()
    );
    write(
        sql,
        decide::FAILING,
        decide::FAILING_SUBJECT,
        Some(failure.name()),
        now,
    )
    .map(|_| ())
}

/// `POST /v1/operator-alerts/claim`, `{ digest }`: sweeps, then leases up to 50 rows not yet held by a run, tier A always
/// and tier B only on the hourly run's digest, each with the operators it is still owed to. Rows claimed fewer times come
/// first within each tier, tier A before tier B, so a backlog one operator keeps failing never holds newer alerts back from
/// the others, and a tried tier A alert never waits behind fresh tier B ones on the hourly digest. Each operator a row is
/// owed to gets a lease of their own on it, which their ack spends once. With no operator configured,
/// nothing is leased and `operator_alerts_failing` is recorded with `no_recipients`.
pub(crate) fn claim(
    sql: &SqlStorage,
    body: &Value,
    operators: &[String],
    now: i64,
    write: Write,
) -> R<Value> {
    crate::closed_bodies::only_keys(body, crate::closed_bodies::CLAIM_OPERATOR_ALERTS)?;
    let digest = body["digest"]
        .as_bool()
        .ok_or_else(ApiError::invalid_argument)?;
    sweep(sql, now)?;
    settle_delivered(sql, operators)?;
    let pending = rows(
        sql,
        "SELECT seq, code, subject, detail, kind, tier, first_seen_at, last_seen_at, seen, flaps, count FROM operator_alert_outbox
           WHERE (tier = 'a' OR ? = 1) AND (claimed_until IS NULL OR claimed_until <= ?) ORDER BY tier, tries, seq LIMIT ?",
        vec![i64::from(digest).into(), now.into(), (decide::CLAIM_BATCH * 4).into()],
    )?;
    if operators.is_empty() {
        if !pending.is_empty() {
            tell(sql, Failure::NoRecipients, now, write)?;
        }
        return Ok(json!({ "operators": [], "alerts": [] }));
    }
    let mut alerts = Vec::new();
    for row in pending {
        if alerts.len() as i64 >= decide::CLAIM_BATCH {
            break;
        }
        let seq = int(&row["seq"]);
        let had: BTreeSet<String> = rows(
            sql,
            "SELECT person FROM operator_alert_delivered WHERE seq = ?",
            vec![seq.into()],
        )?
        .iter()
        .filter_map(|r| r["person"].as_str().map(str::to_owned))
        .collect();
        let owed: Vec<&String> = operators.iter().filter(|id| !had.contains(*id)).collect();
        if owed.is_empty() {
            continue;
        }
        exec(
            sql,
            "UPDATE operator_alert_outbox SET claimed_until = ?, tries = tries + 1 WHERE seq = ?",
            vec![(now + decide::LEASE_MS).into(), seq.into()],
        )?;
        for person in &owed {
            exec(
                sql,
                "INSERT INTO operator_alert_lease (seq, person, until) VALUES (?, ?, ?)
                   ON CONFLICT (seq, person) DO UPDATE SET until = excluded.until",
                vec![
                    seq.into(),
                    person.as_str().into(),
                    (now + decide::LEASE_MS).into(),
                ],
            )?;
        }
        let kind = row["kind"].as_str().unwrap_or_default();
        // A summary or the overflow row has no subject of its own; anything else shows only what core lets an email show.
        let subject = match kind {
            "summary" | "overflow" => Value::Null,
            _ => row["subject"]
                .as_str()
                .map_or(Value::Null, |s| shown_subject(s).into()),
        };
        let detail = row["detail"]
            .as_str()
            .and_then(shown_detail)
            .map_or(Value::Null, Into::into);
        alerts.push(json!({
            "seq": seq, "kind": kind, "code": row["code"], "tier": row["tier"], "subject": subject, "detail": detail,
            "first_seen_at": row["first_seen_at"], "last_seen_at": row["last_seen_at"], "seen": row["seen"],
            "flaps": row["flaps"], "count": row["count"], "to": owed,
        }));
    }
    if !alerts.is_empty() {
        console_log!("operator alerts: claimed: count={}", alerts.len());
    }
    Ok(json!({ "operators": operators, "alerts": alerts }))
}

/// Each `{ person_id, seqs }` of an ack's list, for current operators only (someone no longer an operator counts for
/// nothing towards a row), with a person named twice taken once and each seq once.
fn per_operator(
    list: &Value,
    fields: &[&str],
    operators: &[String],
) -> R<BTreeMap<String, BTreeSet<i64>>> {
    let list = list
        .as_array()
        .filter(|list| list.len() <= 50)
        .ok_or_else(ApiError::invalid_argument)?;
    let mut found: BTreeMap<String, BTreeSet<i64>> = BTreeMap::new();
    for entry in list {
        crate::closed_bodies::only_keys(entry, fields)?;
        let person = entry["person_id"]
            .as_str()
            .filter(|id| person_id(id))
            .ok_or_else(ApiError::invalid_argument)?;
        let seqs = entry["seqs"]
            .as_array()
            .filter(|seqs| seqs.len() as i64 <= decide::CLAIM_BATCH)
            .and_then(|seqs| seqs.iter().map(Value::as_i64).collect::<Option<Vec<_>>>())
            .ok_or_else(ApiError::invalid_argument)?;
        if operators.iter().any(|id| id == person) {
            found.entry(person.to_owned()).or_default().extend(seqs);
        }
    }
    Ok(found)
}

/// Spends `person`'s lease on `seq`, if a claim handed it to them, it hasn't ended, and they don't already have the row:
/// whether their outcome for it counts. A replayed or forged ack finds nothing to spend.
fn spend_lease(sql: &SqlStorage, person: &str, seq: i64, now: i64) -> R<bool> {
    let leased = !rows(
        sql,
        "SELECT 1 AS leased FROM operator_alert_lease l WHERE l.seq = ? AND l.person = ? AND l.until > ?
           AND NOT EXISTS (SELECT 1 FROM operator_alert_delivered d WHERE d.seq = l.seq AND d.person = l.person)",
        vec![seq.into(), person.into(), now.into()],
    )?
    .is_empty();
    exec(
        sql,
        "DELETE FROM operator_alert_lease WHERE seq = ? AND person = ?",
        vec![seq.into(), person.into()],
    )?;
    Ok(leased)
}

fn mark_done(sql: &SqlStorage, person: &str, seq: i64) -> R<()> {
    exec(
        sql,
        "INSERT OR IGNORE INTO operator_alert_delivered (seq, person) SELECT seq, ? FROM operator_alert_outbox WHERE seq = ?",
        vec![person.into(), seq.into()],
    )
}

/// `POST /v1/operator-alerts/ack`, `{ done, failed, sent, failure }`. `done` lists, for each operator, the rows they no
/// longer need (sent to them, or they have no verified address); a row goes once every current operator has it. `failed`
/// lists, for each operator, the rows whose send to them failed: after six, that operator's share of the row is given up
/// and `operator_alerts_failing` is recorded with `operator_gave_up`. `sent` is how many emails the run sent. `failure`
/// says why a run sent nothing, or not to everyone: counted, and told as `operator_alerts_failing` as core says. Only a
/// run with no failure that emailed someone resets the count and takes the failing finding away.
pub(crate) fn ack(
    sql: &SqlStorage,
    body: &Value,
    operators: &[String],
    now: i64,
    write: Write,
) -> R<Value> {
    use crate::closed_bodies::{
        only_keys, ACK_OPERATOR_ALERTS, ACK_OPERATOR_ALERTS_DONE, ACK_OPERATOR_ALERTS_FAILED,
    };
    only_keys(body, ACK_OPERATOR_ALERTS)?;
    let failure = match &body["failure"] {
        Value::Null => None,
        Value::String(name) => {
            Some(Failure::from_name(name).ok_or_else(ApiError::invalid_argument)?)
        }
        _ => return Err(ApiError::invalid_argument()),
    };
    let sent = body["sent"]
        .as_i64()
        .filter(|n| (0..=50).contains(n))
        .ok_or_else(ApiError::invalid_argument)?;
    let any_failed = body["failed"]
        .as_array()
        .is_some_and(|failed| !failed.is_empty());
    let done = per_operator(&body["done"], ACK_OPERATOR_ALERTS_DONE, operators)?;
    let failed = per_operator(&body["failed"], ACK_OPERATOR_ALERTS_FAILED, operators)?;
    // Only an outcome against an operator's own live lease counts, once.
    let mut emailed = 0i64;
    for (person, seqs) in &done {
        let mut any = false;
        for seq in seqs {
            if spend_lease(sql, person, *seq, now)? {
                mark_done(sql, person, *seq)?;
                any = true;
            }
        }
        emailed += i64::from(any);
    }
    // `sent` can't claim more emails than operators whose rows this ack settled.
    let sent = sent.min(emailed);
    let mut gave_up = 0i64;
    for (person, seqs) in &failed {
        for seq in seqs {
            if !spend_lease(sql, person, *seq, now)? {
                continue;
            }
            exec(
                sql,
                "INSERT INTO operator_alert_failed (seq, person, sends) SELECT seq, ?, 1 FROM operator_alert_outbox WHERE seq = ?
                   ON CONFLICT (seq, person) DO UPDATE SET sends = sends + 1",
                vec![person.as_str().into(), (*seq).into()],
            )?;
            let sends = rows(
                sql,
                "SELECT sends FROM operator_alert_failed WHERE seq = ? AND person = ?",
                vec![(*seq).into(), person.as_str().into()],
            )?
            .first()
            .map_or(0, |row| int(&row["sends"]));
            if decide::give_up(sends) {
                mark_done(sql, person, *seq)?;
                gave_up += 1;
            }
        }
    }
    if gave_up > 0 {
        console_error!(
            "operator alerts: an operator's share of alerts was given up: code={} detail={} count={gave_up}",
            decide::FAILING,
            decide::GAVE_UP
        );
        write(
            sql,
            decide::FAILING,
            decide::FAILING_SUBJECT,
            Some(decide::GAVE_UP),
            now,
        )?;
    }
    let before = queued_all(sql)?;
    settle_delivered(sql, operators)?;
    let settled = before - queued_all(sql)?;
    if let Some(failure) = failure {
        let failed_runs = meta(sql)?.failed_runs.saturating_add(1);
        exec(
            sql,
            "INSERT INTO operator_alert_meta (singleton, failed_runs) VALUES (1, ?)
               ON CONFLICT (singleton) DO UPDATE SET failed_runs = excluded.failed_runs",
            vec![failed_runs.into()],
        )?;
        if tell_failure(failure, failed_runs) {
            tell(sql, failure, now, write)?;
        }
    } else if decide::resets_failing(failure, sent, any_failed) && gave_up == 0 {
        exec(
            sql,
            "INSERT INTO operator_alert_meta (singleton, failed_runs) VALUES (1, 0)
               ON CONFLICT (singleton) DO UPDATE SET failed_runs = 0",
            vec![],
        )?;
        exec(
            sql,
            "DELETE FROM takedown_finding WHERE code = ? AND subject = ?",
            vec![decide::FAILING.into(), decide::FAILING_SUBJECT.into()],
        )?;
    }
    Ok(json!({ "settled": settled, "gave_up": gave_up }))
}

fn queued_all(sql: &SqlStorage) -> R<i64> {
    Ok(rows(
        sql,
        "SELECT count(*) AS n FROM operator_alert_outbox",
        vec![],
    )?
    .first()
    .map_or(0, |row| int(&row["n"])))
}

/// The two routes, `POST /v1/operator-alerts/claim` and `…/ack`, if this is one: the Moderation object's path for it. They
/// take the gateway's `operator_alerts` assertion and nothing else, so they're matched before any identity is asked for.
pub(crate) fn route(method: &Method, parts: &[&str]) -> Option<&'static str> {
    match parts {
        ["v1", "operator-alerts", "claim"] if *method == Method::Post => Some(CLAIM_PATH),
        ["v1", "operator-alerts", "ack"] if *method == Method::Post => Some(ACK_PATH),
        _ => None,
    }
}

/// One of the two routes under the gateway's service assertion, bound to this route and the exact body, passed to the
/// `Moderation` object, which answers `not_found` while the switch is off.
pub(crate) async fn service(mut req: Request, env: Env, path: &'static str) -> R<Response> {
    let token = req
        .headers()
        .get("x-podster-assertion")?
        .ok_or(ApiError::invalid_assertion())?;
    let keys = podster_assertion::KeySet::from_json(&env.secret("ASSERTION_KEYS")?.to_string())
        .map_err(|_| ApiError::internal("bad ASSERTION_KEYS"))?;
    let now_s = (Date::now().as_millis() / 1000) as i64;
    let alerts = podster_assertion::verify_operator_alerts(&token, &keys, now_s)
        .map_err(|_| ApiError::invalid_assertion())?;
    let text = req.text().await?;
    let route = if path == CLAIM_PATH { "claim" } else { "ack" };
    if alerts.route != route || sha256_hex(&text) != alerts.body_sha256 {
        return Err(ApiError::invalid_assertion());
    }
    let body: Value = serde_json::from_str(&text).map_err(|_| ApiError::invalid_argument())?;
    crate::moderation::call(&env, path, Method::Post, Some(body)).await
}

fn sha256_hex(text: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
