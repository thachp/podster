//! The paid-task pilot's ledger (issue 846, docs/spec/PAID-TASKS.md section 2.5; slice P5): one object for the whole
//! deployment, named [`LEDGER`], that holds the limits no single room can see. At most 5,000 USD reserved and not yet
//! released or refunded across the pilot, at most 3 fundings a day per payer, at most 3 open funded tasks per payee
//! (`podster_core::payments::ledger_allows`).
//!
//! - **A reservation per payment record**, made by the room before it commits `checkout_open` and before anything is sent
//!   to Stripe, in one transaction here, so two rooms can't both take the last of a limit. A retry for the same record and
//!   the same people and amount is taken again without counting twice.
//! - **Closed** when the room removes an unfunded budget, or reads that its Checkout Session expired unpaid; later slices
//!   close it on a refund or a payout. A close that never arrives leaves the reservation counting, which fails closed.
//!   **Reopened** (slice P8) when a refund read as succeeded later reads as failed: the money is Podster's again, so it
//!   counts again, whatever the limits say now.
//! - **In the order the room made them** (slice P8b): each reserve, close and reopen carries the record's next number from
//!   its room, and one is applied only if no later one for the record was (`podster_core::payment_close::ledger_applies`).
//!   A close the room sent before a reopen, that reaches the ledger after it, is answered as overtaken and changes nothing,
//!   so overlapping passes of the room's owed calls never leave the reservation closed while Podster holds the money.
//! - **Where the money is** (slice P8): the rooms holding a reservation open, or closed in the last 90 days, are the rooms
//!   the operators' queue asks, and a record's own row names its room for an operator's action from outside it. That's
//!   routing only: each room decides from its own record what's on the queue and what an operator may do.
//! - **IDs, amounts in cents and times only.** It's an authority for the limits alone, never for who pays or is paid, which
//!   the room decides from its own record.
use super::*;
use podster_core::payment_close::{ledger_applies, LedgerOp};

/// The ledger's object, by name. Not a person's or an agent's ID, so no other route reaches it.
pub(crate) const LEDGER: &str = "paid_tasks_ledger";
pub(crate) const RESERVE: &str = "/internal/payment-ledger-reserve";
pub(crate) const CLOSE: &str = "/internal/payment-ledger-close";
pub(crate) const REOPEN: &str = "/internal/payment-ledger-reopen";
pub(crate) const ROOMS: &str = "/internal/payment-ledger-rooms";
pub(crate) const FIND: &str = "/internal/payment-ledger-find";
pub(crate) const PAYEE: &str = "/internal/payment-ledger-payee";
/// How long after its reservation closed a room is still asked for the queue: a record can reach review after its close,
/// such as one transferred whose charge was then refunded in Stripe's Dashboard.
const RECENT_MS: i64 = 90 * podster_core::payments::DAY_MS;
/// The most rooms one queue read asks.
pub(crate) const MAX_ROOMS: i64 = 500;
/// The most records one payee's list answers (slice P8c): the payee's own index keeps no more.
pub(crate) const MAX_PAYEE_RECORDS: i64 = 500;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS payment_ledger (payment_id TEXT PRIMARY KEY CHECK (length(payment_id) = 36 AND substr(payment_id, 1, 4) = 'pay_'),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 128),
  payer_person_id TEXT NOT NULL CHECK (length(payer_person_id) BETWEEN 1 AND 128),
  payee_person_id TEXT NOT NULL CHECK (length(payee_person_id) BETWEEN 1 AND 128),
  amount_minor INTEGER NOT NULL CHECK (typeof(amount_minor) = 'integer' AND amount_minor > 0),
  open INTEGER NOT NULL CHECK (open IN (0, 1)),
  reserved_at INTEGER NOT NULL, closed_at INTEGER) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS payment_ledger_payer ON payment_ledger (payer_person_id, reserved_at);
CREATE INDEX IF NOT EXISTS payment_ledger_payee ON payment_ledger (payee_person_id) WHERE open = 1;
CREATE INDEX IF NOT EXISTS payment_ledger_payee_all ON payment_ledger (payee_person_id, reserved_at);
CREATE TABLE IF NOT EXISTS payment_ledger_seq (payment_id TEXT PRIMARY KEY CHECK (length(payment_id) = 36 AND substr(payment_id, 1, 4) = 'pay_'),
  seq INTEGER NOT NULL CHECK (typeof(seq) = 'integer' AND seq >= 1)) WITHOUT ROWID;
";

/// The call's own number, if it carries one. Anything there that isn't a whole number from 1 is refused.
fn seq_of(body: &Value) -> R<Option<i64>> {
    match &body["seq"] {
        Value::Null => Ok(None),
        seq => seq
            .as_i64()
            .filter(|n| *n >= 1)
            .map(Some)
            .ok_or_else(ApiError::invalid_argument),
    }
}

/// Whether the call applies in the record's order (slice P8b): no later call for the record was applied.
fn in_order(sql: &SqlStorage, payment: &str, op: LedgerOp, seq: Option<i64>) -> R<bool> {
    let stored = rows(
        sql,
        "SELECT seq FROM payment_ledger_seq WHERE payment_id = ?",
        vec![payment.into()],
    )?
    .first()
    .and_then(|r| r["seq"].as_i64());
    Ok(ledger_applies(op, stored, seq))
}

/// Keeps the number of a call that applied, as the record's latest.
fn applied(sql: &SqlStorage, payment: &str, seq: Option<i64>) -> R<()> {
    if let Some(seq) = seq {
        exec(
            sql,
            "INSERT INTO payment_ledger_seq (payment_id, seq) VALUES (?, ?)
               ON CONFLICT (payment_id) DO UPDATE SET seq = max(seq, excluded.seq)",
            vec![payment.into(), seq.into()],
        )?;
    }
    Ok(())
}

pub(super) fn handles(path: &str) -> bool {
    matches!(path, RESERVE | CLOSE | REOPEN | ROOMS | FIND | PAYEE)
}

fn field<'a>(body: &'a Value, name: &str) -> R<&'a str> {
    body[name]
        .as_str()
        .filter(|v| !v.is_empty() && v.len() <= 128)
        .ok_or_else(ApiError::invalid_argument)
}

/// Reserves the record's place under the pilot's limits, or answers `{ "reserved": false }`.
pub(super) fn reserve(sql: &SqlStorage, body: &Value, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let payment = field(body, "payment_id")?;
    let room = field(body, "workspace_id")?;
    let payer = field(body, "payer")?;
    let payee = field(body, "payee")?;
    let amount = body["amount_minor"]
        .as_i64()
        .filter(|a| *a > 0)
        .ok_or_else(ApiError::invalid_argument)?;
    let seq = seq_of(body)?;
    // A reserve overtaken by a later call for the record is refused, which fails closed.
    if !in_order(sql, payment, LedgerOp::Reserve, seq)? {
        return Ok(json!({ "reserved": false }));
    }
    let held = rows(
        sql,
        "SELECT payer_person_id, payee_person_id, amount_minor, open, reserved_at FROM payment_ledger WHERE payment_id = ?",
        vec![payment.into()],
    )?;
    let held = held.first();
    let same = held.is_some_and(|h| {
        int(&h["open"]) == 1
            && h["payer_person_id"].as_str() == Some(payer)
            && h["payee_person_id"].as_str() == Some(payee)
            && int(&h["amount_minor"]) == amount
    });
    if same {
        applied(sql, payment, seq)?;
        return Ok(json!({ "reserved": true }));
    }
    let count = |query: &str, bindings: Vec<worker::SqlStorageValue>| -> R<i64> {
        Ok(rows(sql, query, bindings)?
            .first()
            .map_or(0, |row| int(&row["n"])))
    };
    let others = count(
        "SELECT COALESCE(SUM(amount_minor), 0) AS n FROM payment_ledger WHERE open = 1 AND payment_id <> ?",
        vec![payment.into()],
    )?;
    let payer_recent = count(
        "SELECT COUNT(*) AS n FROM payment_ledger WHERE payer_person_id = ? AND reserved_at > ? AND payment_id <> ?",
        vec![
            payer.into(),
            (now - podster_core::payments::DAY_MS).into(),
            payment.into(),
        ],
    )?;
    let payee_open = count(
        "SELECT COUNT(*) AS n FROM payment_ledger WHERE payee_person_id = ? AND open = 1 AND payment_id <> ?",
        vec![payee.into(), payment.into()],
    )?;
    if !podster_core::payments::ledger_allows(amount, others, payer_recent, payee_open) {
        return Ok(json!({ "reserved": false }));
    }
    // A reopened record keeps the time it was first funded, so a payer can't reset their day by letting one lapse.
    let reserved_at = held
        .filter(|h| int(&h["open"]) == 1)
        .map_or(now, |h| int(&h["reserved_at"]));
    exec(
        sql,
        "INSERT OR REPLACE INTO payment_ledger (payment_id, workspace_id, payer_person_id, payee_person_id, amount_minor, open, reserved_at, closed_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, NULL)",
        vec![
            payment.into(),
            room.into(),
            payer.into(),
            payee.into(),
            amount.into(),
            reserved_at.into(),
        ],
    )?;
    applied(sql, payment, seq)?;
    Ok(json!({ "reserved": true }))
}

/// Closes the record's reservation, if it holds one. Closing twice is closing once. A close overtaken by a later call for
/// the record changes nothing and says so (`overtaken`): the room has nothing more to send for it.
pub(super) fn close(sql: &SqlStorage, body: &Value, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let payment = field(body, "payment_id")?;
    let seq = seq_of(body)?;
    if !in_order(sql, payment, LedgerOp::Close, seq)? {
        return Ok(json!({ "closed": false, "overtaken": true }));
    }
    applied(sql, payment, seq)?;
    exec(
        sql,
        "UPDATE payment_ledger SET open = 0, closed_at = ? WHERE payment_id = ? AND open = 1",
        vec![now.into(), payment.into()],
    )?;
    Ok(json!({ "closed": true }))
}

/// Reopens the record's reservation, if it holds one, without checking the limits: the money is back, and counting it is
/// failing closed. Reopening twice is reopening once.
pub(super) fn reopen(sql: &SqlStorage, body: &Value) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let payment = field(body, "payment_id")?;
    let seq = seq_of(body)?;
    if !in_order(sql, payment, LedgerOp::Reopen, seq)? {
        return Ok(json!({ "reopened": false, "overtaken": true }));
    }
    applied(sql, payment, seq)?;
    exec(
        sql,
        "UPDATE payment_ledger SET open = 1, closed_at = NULL WHERE payment_id = ?",
        vec![payment.into()],
    )?;
    Ok(json!({ "reopened": true }))
}

/// The rooms holding a reservation open, or closed recently, by ID, at most [`MAX_ROOMS`].
pub(super) fn rooms(sql: &SqlStorage, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let found = rows(
        sql,
        "SELECT DISTINCT workspace_id FROM payment_ledger WHERE open = 1 OR closed_at > ? ORDER BY workspace_id LIMIT ?",
        vec![(now - RECENT_MS).into(), MAX_ROOMS.into()],
    )?;
    let rooms: Vec<Value> = found.iter().map(|r| r["workspace_id"].clone()).collect();
    Ok(json!({ "rooms": rooms }))
}

/// The room a record's reservation names, or null.
pub(super) fn find(sql: &SqlStorage, body: &Value) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let payment = field(body, "payment_id")?;
    let found = rows(
        sql,
        "SELECT workspace_id FROM payment_ledger WHERE payment_id = ?",
        vec![payment.into()],
    )?;
    Ok(json!({ "workspace_id": found.first().map_or(Value::Null, |r| r["workspace_id"].clone()) }))
}

/// The records reserved with `payee` as their payee, open or closed, newest first, at most [`MAX_PAYEE_RECORDS`]: each one's
/// ID, its room and when it was reserved, so the payee's own index of their paid work can be filled once for records
/// locked before it was kept (slice P8c). Routing only, as the rest of the ledger is: each room answers its own record.
pub(super) fn payee(sql: &SqlStorage, body: &Value) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let payee = field(body, "payee")?;
    let found = rows(
        sql,
        "SELECT payment_id, workspace_id, reserved_at FROM payment_ledger WHERE payee_person_id = ?
           ORDER BY reserved_at DESC, payment_id DESC LIMIT ?",
        vec![payee.into(), MAX_PAYEE_RECORDS.into()],
    )?;
    Ok(json!({ "items": found }))
}

/// Calls the ledger named `name`: [`LEDGER`], or in test builds a room's own (`workspace::payments`).
pub(crate) async fn call(env: &Env, name: &str, path: &str, body: &Value) -> R<Value> {
    let mut answer = internal(env, name, path, body).await?;
    if answer.status_code() != 200 {
        return Err(ApiError::internal("the payment ledger didn't answer"));
    }
    Ok(answer.json().await?)
}
