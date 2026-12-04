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
//! - **IDs, amounts in cents and times only.** It's an authority for the limits alone, never for who pays or is paid, which
//!   the room decides from its own record.
use super::*;

/// The ledger's object, by name. Not a person's or an agent's ID, so no other route reaches it.
pub(crate) const LEDGER: &str = "paid_tasks_ledger";
pub(crate) const RESERVE: &str = "/internal/payment-ledger-reserve";
pub(crate) const CLOSE: &str = "/internal/payment-ledger-close";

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
";

pub(super) fn handles(path: &str) -> bool {
    matches!(path, RESERVE | CLOSE)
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
    Ok(json!({ "reserved": true }))
}

/// Closes the record's reservation, if it holds one. Closing twice is closing once.
pub(super) fn close(sql: &SqlStorage, body: &Value, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let payment = field(body, "payment_id")?;
    exec(
        sql,
        "UPDATE payment_ledger SET open = 0, closed_at = ? WHERE payment_id = ? AND open = 1",
        vec![now.into(), payment.into()],
    )?;
    Ok(json!({ "closed": true }))
}

/// Calls the ledger named `name`: [`LEDGER`], or in test builds a room's own (`workspace::payments`).
pub(crate) async fn call(env: &Env, name: &str, path: &str, body: &Value) -> R<Value> {
    let mut answer = internal(env, name, path, body).await?;
    if answer.status_code() != 200 {
        return Err(ApiError::internal("the payment ledger didn't answer"));
    }
    Ok(answer.json().await?)
}
