//! Releasing a task's payment and the transfer (issue 846, docs/spec/PAID-TASKS.md sections 2.3, 3.5 and 4.4; slice P6).
//!
//! **The payer approves** (`approveTaskPaymentRelease`): people only (`person_only`), the test-key guard and the kill switch
//! (`payments_off`); the room's visibility never blocks it. `podster_policy::payments::may_approve_release` says only the
//! payer, and `podster_core::payment_release::decide_release` the rest: a `funded` record with no open dispute, a task
//! `completed` by `verify_task` of the exact submission this room recorded that approval for, and an approver independent of
//! the payee. The approval is recorded here, in the verify's own transaction ([`record_review`]), with the person who
//! controlled the approver then, from the gateway's assertion. Approving moves no money. The record is indexed in
//! `stripe_object_index` (kind `payment`) before it's committed, so an operator's confirm can find its room.
//!
//! **An operator confirms** (`confirmTaskPaymentRelease`, through `crate::operator_payments`): the room checks again that
//! the caller is an operator, then `decide_confirm`. Before anything is committed, Podster reads the PaymentIntent, its
//! charge (a dispute holds the record and refuses the confirm, slice P7) and the payee's account again, fresh from Stripe
//! (`gate_transfer`): a charge not `succeeded` for exactly the record's amount,
//! or a payee no longer approved and ready on the account locked at funding, sends the record to `needs_review`, payee
//! unchanged, and nothing moves (ruling 43; PT-03). Otherwise the attempt is committed (`release_confirmed`, the attempt's
//! number and when it was first called), then the transfer is asked for under the attempt's idempotency key, with
//! `source_transaction` naming the charge, then what came of it is committed: `transferred`, `transfer_failed` (a definite
//! refusal: nothing was made, and only an operator's confirm tries again, as a new attempt), or nothing (an unknown outcome:
//! `provider_unavailable`, and a confirm repeats the same attempt, so Stripe answers the transfer it made, if any). The
//! transfer closes the record's place in the pilot's ledger. **Transferred is not Paid out**: `paid_out` waits on a read of
//! the payee's bank payout, which the record's reads make once it's transferred (`super::payment_payout`).
//!
//! Logs carry the record's ID and fixed codes. Never an amount, an account, a URL, a key or anything Stripe answered.
use super::payments::{
    event, index, load, load_by_id, now, owe_ledger_close, readable_task, record_json, refused,
    status_of, unavailable, version_of,
};
use super::*;
use crate::principal::payouts::PAYEE_STANDING;
use crate::stripe::{key_is_test, paid_tasks_on, payments_off, Failure, Stripe};
use podster_core::agent_payee::REVIEW_PAYEE_CONTROL_CHANGED;
use podster_core::payment_release::{
    decide_confirm, decide_release, gate_transfer, transfer_outcome, transfer_step, BeforeTransfer,
    ConfirmFacts, ConfirmMove, ReleaseFacts, Review, TransferGate, TransferOutcome, TransferStage,
    REVIEW_TRANSFER_UNKNOWN,
};
use podster_core::payments::PaymentRefusal;
use podster_egress::stripe::{self as policy, Answer, ListKind, ReadKind, TransferAnswer};

const RELEASE_APPROVED: &str = "payment.release_approved";
const RELEASE_CONFIRMED: &str = "payment.release_confirmed";
const TRANSFERRED: &str = "payment.transferred";
const TRANSFER_FAILED: &str = "payment.transfer_failed";
const NEEDS_REVIEW: &str = "payment.needs_review";

/// Records, in `verify_task`'s transaction, who approved a paid task's exact submission and the person who controlled them
/// then. A task with no payment record keeps nothing.
pub(super) fn record_review(
    sql: &SqlStorage,
    task: &Task,
    approver: &str,
    controller: Option<&str>,
    now: i64,
) -> R<()> {
    let (Some(row), Some(submission)) = (load(sql, &task.id)?, task.approved_submission_no) else {
        return Ok(());
    };
    let payment = text(&row["id"]).ok_or_else(|| ApiError::internal("a payment without an ID"))?;
    exec(
        sql,
        "INSERT OR REPLACE INTO task_payment_review (payment_id, submission_no, reviewer_id, reviewer_person, reviewed_at) VALUES (?, ?, ?, ?, ?)",
        vec![
            payment.as_str().into(),
            i64::from(submission).into(),
            approver.into(),
            controller.map_or(V::Null, V::from),
            now.into(),
        ],
    )
}

/// The room's record of the approval a release rests on.
fn review_of(sql: &SqlStorage, payment: &str) -> R<Option<(u32, String, Option<String>)>> {
    Ok(rows(
        sql,
        "SELECT submission_no, reviewer_id, reviewer_person FROM task_payment_review WHERE payment_id = ?",
        vec![payment.into()],
    )?
    .first()
    .and_then(|r| {
        Some((
            u32::try_from(r["submission_no"].as_i64()?).ok()?,
            text(&r["reviewer_id"])?,
            text(&r["reviewer_person"]),
        ))
    }))
}

/// Where the record's transfer stands, from its attempt row.
pub(super) fn transfer_of(sql: &SqlStorage, payment: &str) -> R<TransferStage> {
    let found = rows(
        sql,
        "SELECT attempt, first_called_at, outcome FROM task_payment_transfer WHERE payment_id = ?",
        vec![payment.into()],
    )?;
    let Some(row) = found.first() else {
        return Ok(TransferStage::None);
    };
    let attempt = int(&row["attempt"]);
    Ok(match row["outcome"].as_str() {
        Some("created") => TransferStage::Created,
        Some("failed") => TransferStage::Failed { attempt },
        _ => TransferStage::Unknown {
            attempt,
            first_called_at: int(&row["first_called_at"]),
        },
    })
}

fn dispute_open(row: &Value) -> bool {
    row["dispute_status"].as_str() == Some("open")
}

/// `approveTaskPaymentRelease`'s checks, as `may_approve_release` and `decide_release` make them, from the rows now.
/// Answers the record's ID. Only the payer is told about the body's fields.
fn release_rows(
    sql: &SqlStorage,
    caller: &Caller,
    task_id: &str,
    body: &Value,
    version: i64,
) -> R<String> {
    let task = readable_task(sql, caller, task_id)?;
    let row = load(sql, task_id)?.ok_or_else(|| refused(PaymentRefusal::NotFound))?;
    let payer = row["payer_person_id"].as_str().unwrap_or_default();
    if !podster_policy::payments::may_approve_release(caller, payer) {
        return Err(ApiError::not_allowed());
    }
    only_keys(body, crate::closed_bodies::APPROVE_TASK_PAYMENT_RELEASE)?;
    let payment = text(&row["id"]).ok_or_else(|| ApiError::internal("a payment without an ID"))?;
    let review = review_of(sql, &payment)?;
    decide_release(&ReleaseFacts {
        status: status_of(&row)?,
        version: int(&row["version"]),
        expected_version: version,
        payer,
        payee: row["payee_person_id"].as_str(),
        payee_agent: super::payment_agents::locked_agent(&row),
        dispute_open: dispute_open(&row),
        caller: &caller.id,
        task_status: task.status,
        approved_submission_no: task.approved_submission_no,
        review: review
            .as_ref()
            .map(|(submission_no, reviewer, person)| Review {
                submission_no: *submission_no,
                reviewer,
                reviewer_person: person.as_deref(),
            }),
    })
    .map_err(refused)?;
    Ok(payment)
}

/// `approveTaskPaymentRelease`, in the command's transaction: the checks again, then `release_approved`. For a record that
/// pays the person who controls the assignee agent (slice P5b), `departed` is what that person's own object said before
/// the transaction: if the agent left the room, the room no longer names that person as its controller, or they left its
/// organization, the record goes to `needs_review` with `payee_control_changed` instead, and nothing is released.
fn approve_release(
    sql: &SqlStorage,
    caller: &Caller,
    task_id: &str,
    body: &Value,
    departed: Option<bool>,
    now: i64,
) -> R<Value> {
    let version = version_of(body)?;
    let payment = release_rows(sql, caller, task_id, body, version)?;
    let row = load_by_id(sql, &payment)?.ok_or_else(|| ApiError::internal("a record not kept"))?;
    if let Some(found) = super::payment_agents::control_rows(sql, &row)? {
        let payee = row["payee_person_id"].as_str().unwrap_or_default();
        // A record locked to an agent whose person couldn't be asked is never released on the rows alone.
        let departed = departed.ok_or_else(|| ApiError::api(503, "standing_unknown"))?;
        if !super::payment_agents::holds(&found, payee, departed) {
            exec(
                sql,
                "UPDATE task_payment SET status = 'needs_review', review_reason = ?, version = version + 1, updated_at = ? WHERE id = ?",
                vec![REVIEW_PAYEE_CONTROL_CHANGED.into(), now.into(), payment.as_str().into()],
            )?;
            event(
                sql,
                NEEDS_REVIEW,
                &caller.id,
                &caller.id,
                task_id,
                None,
                now,
            )?;
            log(&payment, REVIEW_PAYEE_CONTROL_CHANGED);
            let row = load_by_id(sql, &payment)?
                .ok_or_else(|| ApiError::internal("a record not kept"))?;
            return Ok(record_json(&row));
        }
    }
    exec(
        sql,
        "UPDATE task_payment SET status = 'release_approved', release_approved_by = ?, release_approved_at = ?, version = version + 1,
           updated_at = ? WHERE id = ?",
        vec![caller.id.as_str().into(), now.into(), now.into(), payment.as_str().into()],
    )?;
    event(
        sql,
        RELEASE_APPROVED,
        &caller.id,
        &caller.id,
        task_id,
        None,
        now,
    )?;
    let row = load_by_id(sql, &payment)?.ok_or_else(|| ApiError::internal("a release not kept"))?;
    Ok(record_json(&row))
}

/// What a confirm read before it decides: the record's row checks, as `decide_confirm` makes them.
fn confirm_rows(
    sql: &SqlStorage,
    payment: &str,
    task: &str,
    operator: &str,
    version: i64,
    now: i64,
) -> R<(ConfirmMove, Value)> {
    let row = load_by_id(sql, payment)?
        .filter(|row| row["task_id"].as_str() == Some(task))
        .ok_or_else(ApiError::not_found)?;
    let made = decide_confirm(&ConfirmFacts {
        status: status_of(&row)?,
        version: int(&row["version"]),
        expected_version: version,
        payer: row["payer_person_id"].as_str().unwrap_or_default(),
        payee: row["payee_person_id"].as_str(),
        dispute_open: dispute_open(&row),
        operator,
        transfer: transfer_of(sql, payment)?,
        now,
    })
    .map_err(refused)?;
    Ok((made, row))
}

/// A confirm, as the Worker passed it on.
struct Confirm {
    payment: String,
    task: String,
    operator: String,
    version: i64,
    key: String,
    hash: String,
}

/// What a transfer attempt read just before it was asked for.
struct Ready {
    charge: String,
    account: String,
    amount: i64,
}

/// Sends the record to `needs_review` with `reason`, in a transaction, if the rows still decide `expected` at `version`;
/// keeps the answer under the operator's key.
fn to_review(
    sql: &SqlStorage,
    confirm: &Confirm,
    expected: ConfirmMove,
    reason: &'static str,
    now: i64,
) -> R<Value> {
    let (made, row) = confirm_rows(
        sql,
        &confirm.payment,
        &confirm.task,
        &confirm.operator,
        confirm.version,
        now,
    )?;
    if made != expected {
        return Err(refused(PaymentRefusal::VersionConflict));
    }
    // Once an attempt may have made a transfer, the review is the transfer's to settle, whatever stopped this one. The
    // attempt's row, and so its key, stays as it is.
    let reason = super::payment_operator::review_reason_kept(sql, &confirm.payment, reason, now)?;
    exec(
        sql,
        "UPDATE task_payment SET status = 'needs_review', review_reason = ?, version = version + 1, updated_at = ? WHERE id = ?",
        vec![reason.into(), now.into(), confirm.payment.as_str().into()],
    )?;
    let payer = text(&row["payer_person_id"]).unwrap_or_default();
    event(
        sql,
        NEEDS_REVIEW,
        &confirm.operator,
        &payer,
        &confirm.task,
        Some(&payer),
        now,
    )?;
    let row = load_by_id(sql, &confirm.payment)?
        .ok_or_else(|| ApiError::internal("a record not kept"))?;
    let answer = record_json(&row);
    store_answer(
        sql,
        &confirm.operator,
        &confirm.key,
        &confirm.hash,
        &answer,
        now,
    )?;
    Ok(answer)
}

/// Commits the attempt before the call: `release_confirmed`, the charge the read named, and the attempt with the time its key
/// was first used. A repeat of an unknown attempt changes nothing but the time of the row.
fn begin_attempt(
    sql: &SqlStorage,
    confirm: &Confirm,
    expected: ConfirmMove,
    charge: &str,
    now: i64,
) -> R<()> {
    let (made, row) = confirm_rows(
        sql,
        &confirm.payment,
        &confirm.task,
        &confirm.operator,
        confirm.version,
        now,
    )?;
    if made != expected {
        return Err(refused(PaymentRefusal::VersionConflict));
    }
    let ConfirmMove::Transfer { attempt, repeat } = made else {
        return Err(ApiError::internal("an attempt that isn't a transfer"));
    };
    // The agent whose work it pays, checked again on the rows (slice P5b): one that left or changed hands since the read
    // makes nothing, and the next confirm sends the record to review.
    if let Some(found) = super::payment_agents::control_rows(sql, &row)? {
        if !super::payment_agents::holds(
            &found,
            row["payee_person_id"].as_str().unwrap_or_default(),
            false,
        ) {
            return Err(refused(PaymentRefusal::VersionConflict));
        }
    }
    let pay = confirm.payment.as_str();
    exec(
        sql,
        "UPDATE task_payment SET charge_id = ? WHERE id = ? AND charge_id IS NULL",
        vec![charge.into(), pay.into()],
    )?;
    if repeat {
        exec(
            sql,
            "UPDATE task_payment_transfer SET updated_at = ? WHERE payment_id = ?",
            vec![now.into(), pay.into()],
        )?;
        return Ok(());
    }
    exec(
        sql,
        "UPDATE task_payment SET status = 'release_confirmed', release_confirmed_by = ?, release_confirmed_at = ?, version = version + 1,
           updated_at = ? WHERE id = ?",
        vec![confirm.operator.as_str().into(), now.into(), now.into(), pay.into()],
    )?;
    exec(
        sql,
        "INSERT OR REPLACE INTO task_payment_transfer (payment_id, attempt, first_called_at, outcome, updated_at) VALUES (?, ?, ?, 'unknown', ?)",
        vec![pay.into(), attempt.into(), now.into(), now.into()],
    )?;
    let payer = text(&row["payer_person_id"]).unwrap_or_default();
    event(
        sql,
        RELEASE_CONFIRMED,
        &confirm.operator,
        &payer,
        &confirm.task,
        Some(&payer),
        now,
    )
}

/// Commits what attempt `attempt` came to. A transfer that was made is always recorded, its ID, its attempt's outcome and
/// its event, even on a record a read moved meanwhile, so money that moved is never unrecorded; the record becomes
/// `transferred` only from `release_confirmed`, and one in `needs_review` keeps its state and reason for an operator. Its
/// place in the pilot's ledger closes only once it's `transferred`. Answers the record, or `None` for an unknown outcome.
fn finish_attempt(
    sql: &SqlStorage,
    confirm: &Confirm,
    attempt: i64,
    outcome: TransferOutcome,
    transfer: Option<&str>,
    now: i64,
) -> R<Option<Value>> {
    let pay = confirm.payment.as_str();
    let Some(row) = load_by_id(sql, pay)? else {
        return Err(ApiError::internal("a record gone during its transfer"));
    };
    let payer = text(&row["payer_person_id"]).unwrap_or_default();
    match (outcome, transfer) {
        (TransferOutcome::Created, Some(transfer)) => {
            let became = status_of(&row)? == podster_core::payments::Status::ReleaseConfirmed;
            // Each value is read before the row changes, so the status and its time move together.
            exec(
                sql,
                "UPDATE task_payment SET transfer_id = ?,
                   transferred_at = CASE WHEN status = 'release_confirmed' THEN ? ELSE transferred_at END,
                   status = CASE WHEN status = 'release_confirmed' THEN 'transferred' ELSE status END,
                   review_reason = CASE WHEN status = 'release_confirmed' THEN NULL ELSE review_reason END,
                   version = version + 1, updated_at = ? WHERE id = ? AND transfer_id IS NULL",
                vec![transfer.into(), now.into(), now.into(), pay.into()],
            )?;
            exec(
                sql,
                "UPDATE task_payment_transfer SET outcome = 'created', updated_at = ? WHERE payment_id = ? AND attempt = ?",
                vec![now.into(), pay.into(), attempt.into()],
            )?;
            event(
                sql,
                TRANSFERRED,
                &confirm.operator,
                &payer,
                &confirm.task,
                Some(&payer),
                now,
            )?;
            // The record's place in the pilot's ledger: released, so no longer outstanding. A record an operator still
            // has to settle keeps counting, which fails closed.
            if became {
                owe_ledger_close(sql, pay, now)?;
                // "Paid out": a transferred record's payout is searched for on its reads, so one is always due, within the
                // six hours a record holding money is read again in (`podster_core::payment_payout`).
                let next = now.saturating_add(podster_core::payment_refunds::HOLDING_RECHECK_MS);
                exec(
                    sql,
                    "UPDATE task_payment SET due_read_at = MIN(COALESCE(due_read_at, ?), ?) WHERE id = ?",
                    vec![next.into(), next.into(), pay.into()],
                )?;
            }
        }
        (TransferOutcome::Failed, _) => {
            exec(
                sql,
                "UPDATE task_payment SET status = 'transfer_failed', version = version + 1, updated_at = ?
                   WHERE id = ? AND status = 'release_confirmed'",
                vec![now.into(), pay.into()],
            )?;
            exec(
                sql,
                "UPDATE task_payment_transfer SET outcome = 'failed', updated_at = ? WHERE payment_id = ? AND attempt = ?",
                vec![now.into(), pay.into(), attempt.into()],
            )?;
            event(
                sql,
                TRANSFER_FAILED,
                &confirm.operator,
                &payer,
                &confirm.task,
                Some(&payer),
                now,
            )?;
        }
        _ => return Ok(None),
    }
    let row = load_by_id(sql, pay)?.ok_or_else(|| ApiError::internal("a record not kept"))?;
    let answer = record_json(&row);
    store_answer(
        sql,
        &confirm.operator,
        &confirm.key,
        &confirm.hash,
        &answer,
        now,
    )?;
    Ok(Some(answer))
}

/// Runs `f` in one transaction and hands back what it answered.
pub(super) fn in_transaction<T: 'static>(
    state: &State,
    f: impl FnOnce() -> R<T> + 'static,
) -> R<T> {
    let out: Rc<RefCell<Option<T>>> = Rc::new(RefCell::new(None));
    let slot = out.clone();
    transaction_sync(state, move || {
        *slot.borrow_mut() = Some(f()?);
        Ok(())
    })?;
    let value = out.borrow_mut().take();
    value.ok_or_else(|| ApiError::internal("a transaction answered nothing"))
}

impl Workspace {
    /// `approveTaskPaymentRelease`.
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn payment_release(
        &self,
        identity: &Identity,
        who: &Participant,
        task_id: &str,
        key: Option<String>,
        hash: String,
        body: Value,
        stops_when_archived: bool,
        test_fail: bool,
    ) -> R<Value> {
        let sql = self.state.storage().sql();
        // People only and the test key; the room's visibility never blocks a release.
        self.payment_gates(&sql, &who.caller, false)?;
        if !paid_tasks_on(&self.env) {
            return Err(payments_off());
        }
        // A retry of a release that committed is answered from what it committed, once the caller is rechecked. Anything
        // else passes every check before the record is indexed for an operator's confirm, and again in the transaction.
        let replay = match &key {
            Some(key) => stored_answer(&sql, &identity.id, key, &hash, now())?.is_some(),
            None => false,
        };
        if !replay {
            let version = version_of(&body)?;
            let payment = release_rows(&sql, &who.caller, task_id, &body, version)?;
            index(&self.env, &payment, "payment", &self.room_id()?, task_id).await?;
        }
        // For a record paying the person who controls the assignee agent (slice P5b): whether that person has left the
        // agent's organization, from their own object, before the transaction decides. `None` for any other record.
        let departed = match load(&sql, task_id)? {
            Some(row) if !replay => self.locked_controller_departed(&row).await?,
            _ => None,
        };
        let task = task_id.to_string();
        let rechecked = task.clone();
        self.command_checked(
            identity,
            key,
            hash,
            stops_when_archived,
            test_fail,
            move |sql, who| {
                let payer = load(sql, &rechecked)?
                    .and_then(|row| text(&row["payer_person_id"]))
                    .unwrap_or_default();
                if podster_policy::payments::may_approve_release(&who.caller, &payer) {
                    Ok(())
                } else {
                    Err(ApiError::not_allowed())
                }
            },
            move |sql, who, now| approve_release(sql, &who.caller, &task, &body, departed, now),
        )
    }

    /// `confirmTaskPaymentRelease`, as `crate::operator_payments` passed it on.
    pub(super) async fn payment_confirm(&self, mut req: Request) -> R<Value> {
        let body: Value =
            serde_json::from_str(&req.text().await?).map_err(|_| ApiError::invalid_argument())?;
        let field = |name: &str| text(&body[name]).ok_or_else(ApiError::invalid_argument);
        let confirm = Confirm {
            payment: field("payment")?,
            task: field("task")?,
            operator: field("operator")?,
            version: body["version"]
                .as_i64()
                .ok_or_else(ApiError::invalid_argument)?,
            key: field("key")?,
            hash: field("hash")?,
        };
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? {
            return Err(ApiError::not_found());
        }
        self.migrate_if_needed()?;
        // The room decides again that the caller is an operator, from the deployment's `OPERATORS`.
        let operators = crate::moderation::configured_operators(&self.env);
        let operator = podster_policy::moderation::is_operator(
            "person",
            &confirm.operator,
            &podster_policy::moderation::parse_operators(&operators),
        );
        if !podster_policy::payments::may_confirm_release(PrincipalKind::Person, operator) {
            return Err(ApiError::not_found());
        }
        if !key_is_test(&self.env) || !paid_tasks_on(&self.env) {
            return Err(payments_off());
        }
        if let Some(answer) =
            stored_answer(&sql, &confirm.operator, &confirm.key, &confirm.hash, now())?
        {
            return Ok(answer);
        }
        let (made, row) = confirm_rows(
            &sql,
            &confirm.payment,
            &confirm.task,
            &confirm.operator,
            confirm.version,
            now(),
        )?;
        let confirm = Rc::new(confirm);
        if made == ConfirmMove::GiveUp {
            let (store, held) = (sql.clone(), confirm.clone());
            let answer = in_transaction(&self.state, move || {
                to_review(&store, &held, made, REVIEW_TRANSFER_UNKNOWN, now())
            })?;
            log(&confirm.payment, "transfer_outcome_unknown");
            return Ok(answer);
        }
        let stripe = self
            .stripe()
            .ok_or_else(payments_off)?
            .for_payment(&confirm.payment);
        let ready = match self.before_transfer(&stripe, &row).await? {
            Ok(ready) => ready,
            Err(Some(reason)) => {
                let (store, held) = (sql.clone(), confirm.clone());
                let answer = in_transaction(&self.state, move || {
                    to_review(&store, &held, made, reason, now())
                })?;
                log(&confirm.payment, reason);
                return Ok(answer);
            }
            Err(None) => return Err(refused(PaymentRefusal::NotFunded)),
        };
        let ConfirmMove::Transfer { attempt, .. } = made else {
            return Err(ApiError::internal("an attempt that isn't a transfer"));
        };
        // The attempt, committed before Stripe is asked.
        {
            let (store, held, charge) = (sql.clone(), confirm.clone(), ready.charge.clone());
            in_transaction(&self.state, move || {
                begin_attempt(&store, &held, made, &charge, now())
            })?;
        }
        let (outcome, transfer) = self
            .make_transfer(&stripe, &confirm.payment, attempt, &ready)
            .await;
        // A transfer that was made is indexed so its nudges find the room. The record keeps it whatever the index says.
        if let Some(transfer) = &transfer {
            if index(
                &self.env,
                transfer,
                "transfer",
                &self.room_id()?,
                &confirm.task,
            )
            .await
            .is_err()
            {
                log(&confirm.payment, "transfer_index_failed");
            }
        }
        let (store, held) = (sql.clone(), confirm.clone());
        let answer = in_transaction(&self.state, move || {
            finish_attempt(&store, &held, attempt, outcome, transfer.as_deref(), now())
        })?;
        log(
            &confirm.payment,
            match outcome {
                TransferOutcome::Created => "transferred",
                TransferOutcome::Failed => "transfer_failed",
                TransferOutcome::Unknown => "transfer_unknown",
            },
        );
        if outcome == TransferOutcome::Created {
            self.close_owed_ledgers().await?;
        }
        answer.ok_or_else(|| ApiError::api(502, "provider_unavailable"))
    }

    /// The reads just before a transfer: the PaymentIntent, and the payee's account fresh from Stripe. `Ok` with what the
    /// transfer names; `Err(Some(reason))` for operator review; `Err(None)` when the charge isn't one to transfer from yet.
    /// A read that fails answers `provider_unavailable` and moves nothing.
    async fn before_transfer(
        &self,
        stripe: &Stripe,
        row: &Value,
    ) -> R<std::result::Result<Ready, Option<&'static str>>> {
        let amount = int(&row["amount_minor"]);
        // The agent whose work it pays must still be the locked person's, and still here (slice P5b), before Stripe is
        // read: otherwise the record goes to review, and the new controller is never paid.
        if self.agent_control(row).await? == Some(false) {
            return Ok(Err(Some(REVIEW_PAYEE_CONTROL_CHANGED)));
        }
        let Some(intent) = text(&row["payment_intent_id"]) else {
            return Ok(Err(None));
        };
        let read = stripe
            .read(ReadKind::PaymentIntent, &intent)
            .await
            .map_err(unavailable)?;
        let charge = read["latest_charge"]
            .as_str()
            .filter(|id| policy::is_id_of(id, "ch") || policy::is_id_of(id, "py"))
            .filter(|id| row["charge_id"].as_str().is_none_or(|held| held == *id))
            .map(str::to_string);
        // The charge itself, read now (PR 966's review): a dispute opened since the last six-hourly read holds the record
        // (`disputed`) and refuses the confirm, `payment_locked`, before anything moves. A read that fails, or doesn't say
        // whether it's disputed, answers `provider_unavailable` and moves nothing.
        let mut charge_refunded = false;
        if let Some(charge) = &charge {
            let read = stripe
                .read(ReadKind::Charge, charge)
                .await
                .map_err(unavailable)?;
            // Any of it refunded, by anyone (slice P8): a refund made in Stripe's Dashboard sends the record to review.
            charge_refunded = match read["amount_refunded"].as_i64() {
                Some(refunded) => refunded > 0,
                None => return Err(ApiError::api(502, "provider_unavailable")),
            };
            // A charge stays `disputed` after its dispute is won (slice P8): a record whose dispute is recorded won goes
            // on only if Stripe still says every dispute on the charge is won.
            let disputed = match read["disputed"].as_bool() {
                Some(true) if row["dispute_status"].as_str() == Some("won") => {
                    let (items, more) = stripe
                        .list(ListKind::DisputesByCharge, charge)
                        .await
                        .map_err(unavailable)?;
                    let seen = podster_core::payment_operator::dispute_from_list(
                        items.iter().map(|d| d["status"].as_str()),
                        more,
                    );
                    Some(seen != Some(podster_core::payment_operator::DisputeSeen::Won))
                }
                other => other,
            };
            match disputed {
                Some(false) => {}
                Some(true) => {
                    let (store, pay) = (
                        self.state.storage().sql(),
                        text(&row["id"]).unwrap_or_default(),
                    );
                    in_transaction(&self.state, move || match load_by_id(&store, &pay)? {
                        Some(row) => super::payment_refunds::settle_dispute(&store, &row),
                        None => Ok(()),
                    })?;
                    log(row["id"].as_str().unwrap_or_default(), "charge_disputed");
                    return Err(refused(PaymentRefusal::Locked));
                }
                None => return Err(ApiError::api(502, "provider_unavailable")),
            }
        }
        let payee = text(&row["payee_person_id"]).unwrap_or_default();
        let standing = self.payee_fresh(&payee).await?;
        let locked = row["payee_account_id"].as_str();
        let gate = gate_transfer(&BeforeTransfer {
            intent: read["status"].as_str(),
            amount_matches: read["amount"].as_i64() == Some(amount)
                && read["currency"].as_str() == row["currency"].as_str(),
            charge_known: charge.is_some(),
            payee_ready: standing.ready,
            same_account: standing.account.is_some() && standing.account.as_deref() == locked,
            charge_refunded,
        });
        // The payee approved but the account couldn't be read now: nothing is decided on an older read.
        if gate == TransferGate::Go && !standing.fresh {
            return Err(ApiError::api(502, "provider_unavailable"));
        }
        Ok(match gate {
            TransferGate::Go => Ok(Ready {
                charge: charge.unwrap_or_default(),
                account: locked.unwrap_or_default().to_string(),
                amount,
            }),
            TransferGate::Review(reason) => {
                if reason == podster_core::payment_release::REVIEW_PAYEE_NOT_READY
                    && standing.approved
                    && !standing.fresh
                {
                    return Err(ApiError::api(502, "provider_unavailable"));
                }
                Err(Some(reason))
            }
            TransferGate::Hold => Err(None),
        })
    }

    /// For a record locked to an agent: whether its locked person has left the agent's organization since the link they were
    /// locked under, from their own object. `Some(true)` for an agent no longer in the room, which has no organization here
    /// to ask about. `None` for a record paying a person assignee.
    async fn locked_controller_departed(&self, row: &Value) -> R<Option<bool>> {
        let Some(agent) = super::payment_agents::locked_agent(row) else {
            return Ok(None);
        };
        let payee = row["payee_person_id"].as_str().unwrap_or_default();
        let since = row["payee_agent_since"].as_i64().unwrap_or_default();
        Ok(Some(
            match super::payment_agents::agent_org(&self.state.storage().sql(), agent)? {
                Some(org) if !payee.is_empty() => {
                    self.controller_departed(payee, &org, since).await?
                }
                _ => true,
            },
        ))
    }

    /// The payee's standing, with their account read from Stripe first. Not ready when their object can't say.
    pub(super) async fn payee_fresh(&self, person: &str) -> R<Standing> {
        let unknown = Standing {
            ready: false,
            approved: false,
            fresh: false,
            account: None,
        };
        if !crate::payouts::is_person_id(person) {
            return Ok(unknown);
        }
        let mut answer = crate::principal::payouts::call(
            &self.env,
            person,
            PAYEE_STANDING,
            &json!({ "person": person, "refresh": true }),
        )
        .await?;
        if answer.status_code() != 200 {
            return Err(ApiError::api(502, "provider_unavailable"));
        }
        let read: Value = answer.json().await?;
        Ok(Standing {
            ready: read["ready"].as_bool() == Some(true),
            approved: read["approved"].as_bool() == Some(true),
            fresh: read["fresh"].as_bool() == Some(true),
            account: text(&read["account"]).filter(|a| policy::is_id_of(a, "acct")),
        })
    }

    /// Asks Stripe for the attempt's transfer, keyed by the record and the attempt. Answers what came of it, and the
    /// transfer's ID when it was made.
    async fn make_transfer(
        &self,
        stripe: &Stripe,
        payment: &str,
        attempt: i64,
        ready: &Ready,
    ) -> (TransferOutcome, Option<String>) {
        let Some(fields) =
            policy::transfer_fields(payment, ready.amount, &ready.account, &ready.charge)
        else {
            return (transfer_outcome(false, None, None, false), None);
        };
        let fields: Vec<(&str, &str)> = fields.iter().map(|(n, v)| (*n, v.as_str())).collect();
        let answer = stripe
            .write_taking(
                policy::TRANSFERS_PATH,
                &fields,
                payment,
                &transfer_step(attempt),
                |answer| {
                    policy::transfer_matches(
                        &Answer {
                            id: answer["id"].as_str(),
                            object: answer["object"].as_str(),
                            livemode: answer["livemode"].as_bool(),
                        },
                        &TransferAnswer {
                            amount: answer["amount"].as_i64(),
                            currency: answer["currency"].as_str(),
                            destination: answer["destination"].as_str(),
                            source_transaction: answer["source_transaction"].as_str(),
                        },
                        ready.amount,
                        &ready.account,
                        &ready.charge,
                    )
                },
            )
            .await;
        match answer {
            Ok(answer) => (
                transfer_outcome(true, Some(200), None, true),
                text(&answer["id"]),
            ),
            Err(Failure::Refused) => (transfer_outcome(false, None, None, false), None),
            Err(Failure::Status(status)) => {
                (transfer_outcome(true, Some(status), None, false), None)
            }
            Err(Failure::Idempotency(status)) => (
                transfer_outcome(true, Some(status), Some("idempotency_error"), false),
                None,
            ),
            Err(Failure::Unreadable) => (transfer_outcome(true, Some(200), None, false), None),
            Err(Failure::Unreachable) => (transfer_outcome(true, None, None, false), None),
        }
    }
}

/// The payee as their object said just before a transfer (also an idea reward's, slice R7).
pub(super) struct Standing {
    pub(super) ready: bool,
    pub(super) approved: bool,
    /// Whether their account was read from Stripe for this transfer.
    pub(super) fresh: bool,
    pub(super) account: Option<String>,
}

fn log(payment: &str, outcome: &str) {
    console_log!(
        "{}",
        json!({ "at": "payments.release", "payment": payment, "outcome": outcome })
    );
}
