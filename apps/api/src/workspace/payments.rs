//! A task's payment record and Stripe (issue 846, docs/spec/PAID-TASKS.md sections 3.1 and 3.2; slice P3).
//!
//! **A nudge** marks the record as due a read, and does nothing else. The room takes one only for an object that is one of
//! the record's own Stripe IDs (its Checkout Session, PaymentIntent, charge or transfer), for the task the index named,
//! so `stripe_object_index`, which authorizes nothing, can only send a nudge somewhere that drops it.
//!
//! **A read** happens on the room's alarm: each due record's own objects are read from Stripe with Podster's key, and
//! only an answer that is the object asked for, in test mode, counts. A read settles the record only if no nudge came
//! while it ran, so duplicate, late and out-of-order nudges all end in the same state (`podster_core::stripe_nudges`).
//! In this slice a read moves nothing but `last_read_at`: what a read finds moves the payment's state from slice P5 on,
//! through `crates/core`'s state machine. While `STRIPE_API_KEY` isn't a test key nothing is read, and the alarm isn't
//! woken for it.
//!
//! Logs carry the record's ID and fixed codes. Never an amount, a URL, a key or anything Stripe answered.
use super::*;
use crate::stripe::Stripe;
use podster_core::stripe_nudges::{
    acts_on, due_after_failed_read, due_after_nudge, read_settles, Outcome, MAX_READS_PER_PASS,
};
use podster_egress::stripe::ReadKind;

fn now() -> i64 {
    Date::now().as_millis() as i64
}

/// The room's side of a nudge, in a transaction of its own.
fn mark_due(sql: &SqlStorage, body: &Value, now: i64) -> R<Outcome> {
    let (Some(event_type), Some(object), Some(task)) = (
        body["event_type"].as_str(),
        body["object_id"].as_str(),
        body["task_id"].as_str(),
    ) else {
        return Err(ApiError::invalid_argument());
    };
    if !acts_on(event_type) {
        return Ok(Outcome::EventNotUsed);
    }
    let found = rows(
        sql,
        "SELECT id, due_read_at FROM task_payment WHERE task_id = ?
           AND (checkout_session_id = ? OR payment_intent_id = ? OR charge_id = ? OR transfer_id = ?)",
        vec![
            task.into(),
            object.into(),
            object.into(),
            object.into(),
            object.into(),
        ],
    )?;
    let Some(record) = found.first() else {
        return Ok(Outcome::NoRecord);
    };
    let id = text(&record["id"]).ok_or_else(|| ApiError::internal("payment without an ID"))?;
    let due = due_after_nudge(record["due_read_at"].as_i64(), now);
    exec(
        sql,
        "UPDATE task_payment SET due_read_at = ? WHERE id = ?",
        vec![due.into(), id.into()],
    )?;
    Ok(Outcome::MarkedDue)
}

/// When the next read is due, for the alarm. `None` when nothing is.
pub(super) fn next_read_due(sql: &SqlStorage) -> R<Option<i64>> {
    Ok(rows(
        sql,
        "SELECT min(due_read_at) AS due FROM task_payment WHERE due_read_at IS NOT NULL",
        vec![],
    )?
    .first()
    .and_then(|row| row["due"].as_i64()))
}

/// One due record's own Stripe objects.
struct Due {
    id: String,
    /// The due time the read found, which settles the record only if no nudge has changed it since.
    seen: i64,
    objects: Vec<(ReadKind, String)>,
}

fn due_records(sql: &SqlStorage, now: i64) -> R<Vec<Due>> {
    let found = rows(
        sql,
        "SELECT id, due_read_at, checkout_session_id, payment_intent_id, transfer_id FROM task_payment
           WHERE due_read_at IS NOT NULL AND due_read_at <= ? ORDER BY due_read_at, id LIMIT ?",
        vec![now.into(), (MAX_READS_PER_PASS as i64).into()],
    )?;
    Ok(found
        .iter()
        .filter_map(|row| {
            let objects = [
                (ReadKind::CheckoutSession, "checkout_session_id"),
                (ReadKind::PaymentIntent, "payment_intent_id"),
                (ReadKind::Transfer, "transfer_id"),
            ]
            .into_iter()
            .filter_map(|(kind, column)| Some((kind, text(&row[column])?)))
            .collect();
            Some(Due {
                id: text(&row["id"])?,
                seen: row["due_read_at"].as_i64()?,
                objects,
            })
        })
        .collect())
}

/// After a read that started at `started` and found the record due at `seen`: settled if it was good and no nudge came
/// since, due again later if it wasn't, and left as a nudge since made it.
fn settle(sql: &SqlStorage, id: &str, seen: i64, started: i64, good: bool) -> R<()> {
    let found = rows(
        sql,
        "SELECT due_read_at FROM task_payment WHERE id = ?",
        vec![id.into()],
    )?;
    let Some(row) = found.first() else {
        return Ok(());
    };
    let due = row["due_read_at"].as_i64();
    if good && read_settles(due, seen) {
        exec(
            sql,
            "UPDATE task_payment SET due_read_at = NULL, last_read_at = ? WHERE id = ?",
            vec![started.into(), id.into()],
        )
    } else {
        let next = due_after_failed_read(due, seen, started);
        exec(
            sql,
            "UPDATE task_payment SET due_read_at = ? WHERE id = ?",
            vec![opt_int(next), id.into()],
        )
    }
}

fn opt_int(value: Option<i64>) -> V {
    value.map_or(V::Null, V::from)
}

impl Workspace {
    /// A Stripe nudge the API routed here. The answer is only logged: the gateway's answer is the same either way.
    pub(super) async fn stripe_nudge(&self, mut req: Request) -> R<Value> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? {
            return Ok(json!({ "outcome": Outcome::NoRecord.code() }));
        }
        self.migrate_if_needed()?;
        let body: Value =
            serde_json::from_str(&req.text().await?).map_err(|_| ApiError::invalid_argument())?;
        let out: Rc<RefCell<Option<Outcome>>> = Rc::new(RefCell::new(None));
        let slot = out.clone();
        let store = sql.clone();
        transaction_sync(&self.state, move || {
            *slot.borrow_mut() = Some(mark_due(&store, &body, now())?);
            Ok(())
        })?;
        let outcome = out
            .borrow_mut()
            .take()
            .ok_or_else(|| ApiError::internal("nudge answered nothing"))?;
        if outcome == Outcome::MarkedDue {
            self.arm(false, false).await?;
        }
        Ok(json!({ "outcome": outcome.code() }))
    }

    /// The alarm's part for payments: due records read back from Stripe, a few at a time. Nothing is read without a
    /// test key.
    pub(super) async fn payment_read_upkeep(&self) -> R<()> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? || store::needs_migration(&sql)? {
            return Ok(());
        }
        let Some(stripe) = Stripe::from_env(&self.env) else {
            return Ok(());
        };
        let started = now();
        for record in due_records(&sql, started)? {
            let mut failure = None;
            for (kind, object) in &record.objects {
                if let Err(error) = stripe.read(*kind, object).await {
                    failure = Some(error);
                    break;
                }
            }
            let good = failure.is_none();
            console_log!(
                "{}",
                json!({
                    "at": "payments.read",
                    "payment": record.id,
                    "outcome": failure.map_or("read", |f| f.code()),
                    "status": match failure { Some(crate::stripe::Failure::Status(s)) => Some(s), _ => None },
                })
            );
            let store = sql.clone();
            let (id, seen) = (record.id.clone(), record.seen);
            transaction_sync(&self.state, move || {
                settle(&store, &id, seen, started, good)
            })?;
        }
        Ok(())
    }
}
