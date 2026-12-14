//! A task's payment record and Stripe (issue 846, docs/spec/PAID-TASKS.md sections 2.3, 3.1, 3.2 and 4.4; slices P3 and
//! P5).
//!
//! **The routes** (slice P5): `getTaskPayment`, `setTaskBudget`, `removeTaskBudget` and `startTaskCheckout`. People only,
//! by kind first (`person_only`); then the test-key guard (`payments_off`); then, for a new budget and a checkout, the kill
//! switch and the room's visibility (`payments_off` while `PAID_TASKS` isn't `"true"`, and in a public room). Who may do
//! what is `podster_policy::payments`; what each does to the record is `podster_core::payments`.
//!
//! **Funding** goes in this order, and nothing is sent to Stripe until every check has passed: the room's row checks
//! (`decide_checkout`), the payer's `paid_tasks_payer` and the payee's readiness from their own objects, the pilot's limits
//! from its ledger (`crate::principal::payment_ledger`), then the command's own transaction, which checks the rows again
//! and commits `checkout_open` with the payee locked. Only then is the Checkout Session made, keyed by the record's ID and
//! its attempt (`checkout_<n>`), so a retried command makes one session; or, when the record holds an open one, read back.
//! Card for $1,000 or less, ACH Direct Debit over it (ruling 43). The session's URL is a bearer link: it goes back in the
//! answer to the payer and nowhere else, never into a log, an event, a kept answer or the room.
//!
//! **A nudge** marks the record as due a read, and does nothing else. The room takes one only for an object that is one of
//! the record's own Stripe IDs (its Checkout Session, PaymentIntent, charge or transfer), for the task the index named,
//! so `stripe_object_index`, which authorizes nothing, can only send a nudge somewhere that drops it.
//! A payout's nudge ("Paid out") is the one exception: it names a payout, never one of the record's objects, so it marks due
//! only records still `transferred` to the account it names (`super::payment_payout`).
//!
//! **A read** happens on the room's alarm: each due record's own objects are read from Stripe with Podster's key, and
//! only an answer that is the object asked for, in test mode, counts. The session's PaymentIntent and the PaymentIntent's
//! charge, once read, are kept on the record and indexed, so their nudges reach it (PR 916's review, F3). What the read
//! says moves the record through `podster_core::payments::observe`: funded only on `succeeded`; an ACH debit `processing`
//! stays `checkout_open`; one that fails after Checkout completed goes back to `checkout_open` with `payment_failed` and an
//! ID-only event to the payer; an expired session goes back to `budgeted`. A read settles the record only if no nudge came
//! while it ran and the record's version didn't change, so duplicate, late and out-of-order nudges all end in the same
//! state. A `transferred` record's read also searches the payee's payouts for its transfer, and a `paid` one makes it
//! `paid_out` (`super::payment_payout`). A record waiting on Stripe is read again every hour even with no nudge, and one whose reads keep failing stops
//! being due after twelve, until the next nudge (F4.1). While `STRIPE_API_KEY` isn't a test key nothing is read, and the
//! alarm isn't woken for it.
//!
//! Logs carry the record's ID and fixed codes. Never an amount, a URL, a key or anything Stripe answered.
use super::*;
use crate::principal::payment_ledger;
use crate::principal::payouts::{PAYEE_STANDING, PAYER_STANDING};
use crate::stripe::{key_is_test, paid_tasks_on, payments_off, Failure, Stripe};
use podster_core::payments::{
    attempt_moves_on, checkout_step, create_refused, decide_budget, decide_checkout, decide_remove,
    decide_standing, due_after_nudge, method_for, observe, summary_funded, task_move_allowed_with,
    waits_on_stripe, AsideFacts, BudgetMove, CheckoutFacts, CheckoutMove, Found, Observed as Seen,
    PaymentRefusal, ReadMove, RemoveMove, Standing, Status, TaskMove, FAILURE_PAYMENT_FAILED,
    MAX_BUDGET_MINOR, OPEN_RECHECK_MS, REVIEW_AMOUNT_MISMATCH, REVIEW_PAYMENT_FAILED,
};
use podster_core::stripe_nudges::{acts_on, read_settles, Outcome, MAX_READS_PER_PASS};
use podster_egress::stripe::{self as policy, Answer, ListKind, ReadKind};

/// Erased with a deleted room's content (`room_delete::erase_if_due`), in this order, before the core tables. A task's payment record (paid tasks, issue 846): it names the task, so it goes before it, and the erasure never stalls
/// on it. Slice P5 refuses a room's deletion while any record isn't final, so only a final one is ever erased. Its funding
/// row (step 97), its review and transfer rows (step 98) and its refund, earlier-attempt and acceptance rows (step 99), its
/// review cause, resumes and refund watch (step 100), its operator's close (step 102), the agent it's locked to (step
/// 104), its remainder refunds (step 105) and its Checkout creates (step 112) name the record, so they go first. And each
/// agent's controlling person (step 104), by ID.
pub(super) const ERASED: &[&str] = &[
    "task_payment_funding",
    "task_payment_checkout_call",
    "task_payment_review",
    "task_payment_transfer",
    "task_payment_refund",
    "task_payment_refund_earlier",
    "task_payment_acceptance",
    "task_payment_review_cause",
    "task_payment_resume",
    "task_payment_refund_watch",
    "task_payment_close",
    "task_payment_agent",
    "task_payment_remainder",
    "task_payment",
    "agent_controller",
];

/// The actor of what a read of Stripe did: Podster itself, never a person.
const PODSTER: &str = "podster";
const BUDGET_SET: &str = "payment.budget_set";
const BUDGET_REMOVED: &str = "payment.budget_removed";
const CHECKOUT_STARTED: &str = "payment.checkout_started";
const FUNDED: &str = "payment.funded";
const CHECKOUT_EXPIRED: &str = "payment.checkout_expired";
const FAILED: &str = "payment.failed";
const NEEDS_REVIEW: &str = "payment.needs_review";

/// Which payment command a route is.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum PaymentRoute {
    SetBudget,
    RemoveBudget,
    Checkout,
}

pub(super) fn now() -> i64 {
    Date::now().as_millis() as i64
}

pub(super) fn refused(refusal: PaymentRefusal) -> ApiError {
    ApiError::api(refusal.status(), refusal.code())
}

/// The record a task carries now, with its funding row (step 97), the agent locked with its payee (step 104) and the creates
/// sent under its Checkout attempt (step 112) beside it. A record set aside after a refund before acceptance (step 125,
/// `retired_at`) is no longer the task's: it's read only by its ID.
pub(super) fn load(sql: &SqlStorage, task_id: &str) -> R<Option<Value>> {
    Ok(rows(
        sql,
        "SELECT p.*, COALESCE(f.checkout_attempt, 0) AS checkout_attempt, f.failure_code, COALESCE(f.read_failures, 0) AS read_failures,
           a.agent_id AS payee_agent_id, a.controller_since AS payee_agent_since,
           a.control_changed_at AS payee_agent_changed_at, c.attempt AS call_attempt, c.sent AS call_sent
           FROM task_payment p LEFT JOIN task_payment_funding f ON f.payment_id = p.id
           LEFT JOIN task_payment_agent a ON a.payment_id = p.id
           LEFT JOIN task_payment_checkout_call c ON c.payment_id = p.id WHERE p.task_id = ? AND p.retired_at IS NULL",
        vec![task_id.into()],
    )?
    .into_iter()
    .next())
}

pub(super) fn load_by_id(sql: &SqlStorage, id: &str) -> R<Option<Value>> {
    Ok(rows(
        sql,
        "SELECT p.*, COALESCE(f.checkout_attempt, 0) AS checkout_attempt, f.failure_code, COALESCE(f.read_failures, 0) AS read_failures,
           a.agent_id AS payee_agent_id, a.controller_since AS payee_agent_since,
           a.control_changed_at AS payee_agent_changed_at, c.attempt AS call_attempt, c.sent AS call_sent
           FROM task_payment p LEFT JOIN task_payment_funding f ON f.payment_id = p.id
           LEFT JOIN task_payment_agent a ON a.payment_id = p.id
           LEFT JOIN task_payment_checkout_call c ON c.payment_id = p.id WHERE p.id = ?",
        vec![id.into()],
    )?
    .into_iter()
    .next())
}

pub(super) fn status_of(row: &Value) -> R<Status> {
    row["status"]
        .as_str()
        .and_then(Status::from_name)
        .ok_or_else(|| ApiError::internal("a payment record in no known state"))
}

fn found_of(row: &Value) -> R<Found<'_>> {
    Ok(Found {
        status: status_of(row)?,
        version: int(&row["version"]),
        payer: row["payer_person_id"].as_str().unwrap_or_default(),
        payee: row["payee_person_id"].as_str(),
        has_session: row["checkout_session_id"].is_string(),
        failed: row["failure_code"].as_str() == Some(FAILURE_PAYMENT_FAILED),
        nothing_sent: row["call_attempt"].is_number()
            && int(&row["call_attempt"]) == int(&row["checkout_attempt"])
            && int(&row["call_sent"]) == 0,
        // Only a removal decides on these, and reads them itself (`remove_budget`).
        aside: AsideFacts::default(),
    })
}

/// The contract's `TaskPayment`: no Stripe ID, URL, name or email.
pub(super) fn record_json(row: &Value) -> Value {
    json!({
        "id": row["id"], "task_id": row["task_id"], "status": row["status"], "version": row["version"],
        "amount_minor": row["amount_minor"], "currency": row["currency"], "fee_minor": row["fee_minor"],
        "payment_method": method_for(int(&row["amount_minor"])).name(),
        "payer_id": row["payer_person_id"], "payee_id": row["payee_person_id"], "payee_agent_id": row["payee_agent_id"],
        "prospective_payee_id": Value::Null, "funded_at": row["funded_at"],
        "failure_code": row["failure_code"],
        "release_approved_by": row["release_approved_by"], "release_approved_at": row["release_approved_at"],
        "release_confirmed_by": row["release_confirmed_by"], "release_confirmed_at": row["release_confirmed_at"],
        "transferred_at": row["transferred_at"], "payout_status": row["payout_status"],
        "refund_status": row["refund_status"], "dispute_status": row["dispute_status"],
        "review_reason": row["review_reason"], "created_at": row["created_at"], "updated_at": row["updated_at"],
        "retired_at": row["retired_at"],
    })
}

/// The contract's `TaskPaymentSummary`: whether the task is paid and funded, and nothing else.
pub(super) fn summary(row: Option<&Value>) -> R<Value> {
    Ok(match row {
        None => json!({ "paid": false, "funded": false }),
        Some(row) => json!({
            "paid": true,
            "funded": summary_funded(status_of(row)?, row["funded_at"].as_i64(), row["review_reason"].as_str()),
        }),
    })
}

pub(super) fn is_public(sql: &SqlStorage) -> R<bool> {
    Ok(rows(sql, "SELECT visibility FROM workspace", vec![])?
        .first()
        .is_some_and(|r| r["visibility"].as_str() == Some("public")))
}

/// `get_task`'s `payment`, for anyone who may read the task, an agent included: `paid` and `funded`. Absent in a public
/// room, for every reader.
pub(super) fn with_task(sql: &SqlStorage, mut read: Value) -> R<Value> {
    if is_public(sql)? {
        return Ok(read);
    }
    let Some(task) = read["task"]["id"].as_str().map(str::to_string) else {
        return Ok(read);
    };
    read["payment"] = summary(load(sql, &task)?.as_ref())?;
    Ok(read)
}

/// The payee lock and funding, for a task command (`podster_core::payments::task_move_allowed`): while Checkout is open or
/// the task is funded, only the locked payee accepts, the task is offered to no one else and isn't given back
/// (`payment_locked`); and an accept waits for funding (`payment_not_funded`), an ACH debit still processing included. A
/// record locked to an agent's controller makes the task the agent's (slice P5b).
pub(super) fn guard_task_move(sql: &SqlStorage, task_id: &str, task_move: TaskMove<'_>) -> R<()> {
    let row = load(sql, task_id)?;
    let record = match &row {
        Some(row) => Some((status_of(row)?, row["payee_person_id"].as_str())),
        None => None,
    };
    let agent = row.as_ref().and_then(payment_agents::locked_agent);
    task_move_allowed_with(record, agent, task_move).map_err(refused)
}

/// Whether a person may give back (decline or release) a task assigned to someone else: the payee locked for the agent the
/// task is with, on its behalf, once the money is in (slice P5b; `podster_policy::payments::may_give_back_for_agent`). The
/// lock's own rule then says when ([`guard_task_move`]).
pub(super) fn gives_back_for_agent(sql: &SqlStorage, caller: &Caller, task: &Task) -> R<bool> {
    let Some(row) = load(sql, &task.id)? else {
        return Ok(false);
    };
    // On the rows: the agent still here and, by the room's record, unchanged since the lock (PR 985's review).
    let payee = row["payee_person_id"].as_str();
    let holds = match (payee, payment_agents::control_rows(sql, &row)?) {
        (Some(payee), Some(found)) => payment_agents::holds(&found, payee, false),
        _ => false,
    };
    Ok(podster_policy::payments::may_give_back_for_agent(
        caller,
        payee,
        payment_agents::locked_agent(&row),
        task.assignee.as_deref(),
        holds,
    ))
}

/// Whether any task here has a payment record that isn't final, which keeps the room from going public or being
/// deleted (`payments_open`).
pub(super) fn require_none_open(sql: &SqlStorage) -> R<()> {
    let open = rows(
        sql,
        "SELECT 1 FROM task_payment WHERE status NOT IN ('paid_out', 'refunded') LIMIT 1",
        vec![],
    )?;
    if !open.is_empty() {
        return Err(ApiError::api(409, "payments_open"));
    }
    // And the room's idea rewards (issue 919, slice R6): a round open, holding money or refunding, a reward owed.
    super::idea_rewards::require_none_open(sql)
}

/// Whether any task payment here has a dispute recorded open, which keeps the room from being deleted (`payments_open`,
/// the architect's ruling of 2026-12-13 on PR 1201's review). [`require_none_open`] reads only `status`, and a record
/// `paid_out` or `refunded` can still carry an open dispute: erasing the room would leave that dispute's later events no
/// record to find. Retired records count too. Only deletion asks this; it never widens anything.
pub(super) fn require_no_open_dispute(sql: &SqlStorage) -> R<()> {
    let open = rows(
        sql,
        "SELECT 1 FROM task_payment WHERE dispute_status = 'open' LIMIT 1",
        vec![],
    )?;
    if open.is_empty() {
        Ok(())
    } else {
        Err(ApiError::api(409, "payments_open"))
    }
}

/// The pilot's largest budget. Test builds only: a room holding `test_paid_tasks_max_budget` takes its amount instead, so a
/// test can fund an amount over $1,000 and see ACH Direct Debit chosen. Everywhere else it's the pilot's 500 USD.
fn max_budget(sql: &SqlStorage) -> R<i64> {
    #[cfg(feature = "failpoints")]
    if has_test_table(sql, "test_paid_tasks_max_budget")? {
        if let Some(max) = rows(sql, "SELECT amount FROM test_paid_tasks_max_budget", vec![])?
            .first()
            .and_then(|r| r["amount"].as_i64())
        {
            return Ok(max);
        }
    }
    let _ = sql;
    Ok(MAX_BUDGET_MINOR)
}

/// The ledger's object. Test builds only: a room holding `test_payment_ledger` names its own, so tests running at the same
/// time don't share the pilot's limits.
pub(super) fn ledger_name(sql: &SqlStorage) -> R<String> {
    #[cfg(feature = "failpoints")]
    if has_test_table(sql, "test_payment_ledger")? {
        if let Some(name) = rows(sql, "SELECT name FROM test_payment_ledger", vec![])?
            .first()
            .and_then(|r| text(&r["name"]))
        {
            return Ok(name);
        }
    }
    let _ = sql;
    Ok(payment_ledger::LEDGER.to_string())
}

/// Test builds only: what a test says happened while `startTaskCheckout` awaited other objects, applied once at the start of
/// its transaction (a room holding `test_checkout_between` runs each statement it holds, then drops it), so a change that
/// lands during those awaits is seen. Everywhere else it does nothing.
fn between_checks_and_commit(sql: &SqlStorage) -> R<()> {
    #[cfg(feature = "failpoints")]
    if has_test_table(sql, "test_checkout_between")? {
        for row in rows(sql, "SELECT statement FROM test_checkout_between", vec![])? {
            exec(sql, row["statement"].as_str().unwrap_or_default(), vec![])?;
        }
        exec(sql, "DROP TABLE test_checkout_between", vec![])?;
    }
    let _ = sql;
    Ok(())
}

#[cfg(feature = "failpoints")]
fn has_test_table(sql: &SqlStorage, name: &str) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
        vec![name.into()],
    )?
    .is_empty())
}

/// Who would be paid, and for which agent.
pub(super) struct Payee {
    pub(super) person: String,
    /// For a task offered to an agent: the agent, the link's `since` its controlling person is recorded under, and the
    /// agent's organization.
    pub(super) agent: Option<(String, i64, String)>,
}

/// The person who would be paid: the assignee, when that's a person still in the room; or, for an agent still in the room,
/// the person the room recorded controlling it on its latest command here (slice P5b; decision 282), never one a client
/// names. An agent the room never saw act under a credential a person linked has no payee (`payee_not_ready`). Whether
/// that person has since left the agent's organization is asked of their own object before anything is committed.
pub(super) fn payee_of(sql: &SqlStorage, task: &Task) -> R<Option<Payee>> {
    let Some(assignee) = task.assignee.as_deref() else {
        return Ok(None);
    };
    Ok(match participant(sql, assignee)? {
        Some((kind, _)) if kind == "person" => Some(Payee {
            person: assignee.to_string(),
            agent: None,
        }),
        Some((kind, _)) if kind == "agent" => {
            match (
                payment_agents::agent_org(sql, assignee)?,
                payment_agents::controller_of_agent(sql, assignee)?,
            ) {
                (Some(org), Some((person, since))) => Some(Payee {
                    person,
                    agent: Some((assignee.to_string(), since, org)),
                }),
                _ => None,
            }
        }
        _ => None,
    })
}

/// Records a payment event: IDs only, the payer as its subject, delivered to `to` when they're still here.
pub(super) fn event(
    sql: &SqlStorage,
    kind: &str,
    actor: &str,
    payer: &str,
    task_id: &str,
    to: Option<&str>,
    now: i64,
) -> R<()> {
    let recipients: Vec<String> = match to {
        Some(to) if to != actor && participant(sql, to)?.is_some() => vec![to.to_string()],
        _ => vec![],
    };
    store::record_event_with_id(
        sql,
        kind,
        actor,
        Some(payer),
        Some(task_id),
        &Transition::NONE,
        recipients,
        now,
    )?;
    Ok(())
}

/// The task, if the caller may read it, and the caller as a person who may use payment routes.
pub(super) fn readable_task(sql: &SqlStorage, caller: &Caller, task_id: &str) -> R<Task> {
    let task = load_task(sql, task_id)?.ok_or_else(ApiError::task_not_found)?;
    ApiError::from_verdict(authorize_task(caller, &task, TaskAction::Read))?;
    Ok(task)
}

/// Exactly `amount_minor`, `currency` and `version`, the fields `setTaskBudget`'s list in closed_bodies.rs names.
fn budget_body(body: &Value) -> R<(i64, String, Option<i64>)> {
    only_keys(body, crate::closed_bodies::SET_TASK_BUDGET)?;
    let fields = body
        .as_object()
        .filter(|f| {
            f.contains_key("amount_minor")
                && f.contains_key("currency")
                && f.contains_key("version")
        })
        .ok_or_else(ApiError::invalid_argument)?;
    let amount = fields["amount_minor"]
        .as_i64()
        .filter(|a| *a >= 1)
        .ok_or_else(ApiError::invalid_argument)?;
    let currency = fields["currency"]
        .as_str()
        .ok_or_else(ApiError::invalid_argument)?
        .to_string();
    let version = match &fields["version"] {
        Value::Null => None,
        v => Some(
            v.as_i64()
                .filter(|v| *v >= 1)
                .ok_or_else(ApiError::invalid_argument)?,
        ),
    };
    Ok((amount, currency, version))
}

/// The body's `version`, at least 1. Which other fields it may carry is `only_keys`'s, asked once the caller may act.
pub(super) fn version_of(body: &Value) -> R<i64> {
    body.get("version")
        .and_then(Value::as_i64)
        .filter(|v| *v >= 1)
        .ok_or_else(ApiError::invalid_argument)
}

/// Exactly `version`: `allowed` is the command's list in closed_bodies.rs.
pub(super) fn version_body(body: &Value, allowed: &[&str]) -> R<i64> {
    only_keys(body, allowed)?;
    version_of(body)
}

/// `setTaskBudget`, in the command's transaction. The caller's `paid_tasks_payer` was read from their own object first.
fn set_budget(
    sql: &SqlStorage,
    caller: &Caller,
    task_id: &str,
    body: &Value,
    max: i64,
    now: i64,
) -> R<Value> {
    let task = readable_task(sql, caller, task_id)?;
    if !podster_policy::payments::may_set_budget(caller, &task) {
        return Err(ApiError::not_allowed());
    }
    let (amount, currency, version) = budget_body(body)?;
    let row = load(sql, task_id)?;
    let found = row.as_ref().map(found_of).transpose()?;
    let made =
        decide_budget(found, version, task.status, amount, &currency, max).map_err(refused)?;
    let id = match (made, &row) {
        (BudgetMove::Create, _) => {
            let id = format!("pay_{}", uuid::Uuid::new_v4().simple());
            exec(
                sql,
                "INSERT INTO task_payment (id, task_id, payer_person_id, amount_minor, currency, fee_minor, status, version, created_at, updated_at)
                   VALUES (?, ?, ?, ?, 'usd', 0, 'budgeted', 1, ?, ?)",
                vec![id.as_str().into(), task_id.into(), caller.id.as_str().into(), amount.into(), now.into(), now.into()],
            )?;
            exec(
                sql,
                "INSERT INTO task_payment_funding (payment_id) VALUES (?)",
                vec![id.as_str().into()],
            )?;
            id
        }
        (BudgetMove::Change, Some(row)) => {
            let id =
                text(&row["id"]).ok_or_else(|| ApiError::internal("a payment without an ID"))?;
            exec(
                sql,
                "UPDATE task_payment SET amount_minor = ?, payer_person_id = ?, version = version + 1, updated_at = ? WHERE id = ?",
                vec![amount.into(), caller.id.as_str().into(), now.into(), id.as_str().into()],
            )?;
            id
        }
        (BudgetMove::Change, None) => return Err(ApiError::internal("a change to no record")),
    };
    event(sql, BUDGET_SET, &caller.id, &caller.id, task_id, None, now)?;
    // A new budget on a task already offered asks its payer to fund it (slice P9b).
    if matches!(made, BudgetMove::Create) {
        super::payment_notices::after_budget_created(sql, &task, now)?;
    }
    let row = load_by_id(sql, &id)?.ok_or_else(|| ApiError::internal("a budget not kept"))?;
    Ok(record_json(&row))
}

/// What decides whether a `refunded` record may be set aside from its task (`podster_core::payments::AsideFacts`), from the
/// room's own rows at `now`.
fn aside_facts(sql: &SqlStorage, row: &Value, now: i64) -> R<AsideFacts> {
    let id = row["id"].as_str().unwrap_or_default();
    let has = |query: &str| -> R<bool> { Ok(!rows(sql, query, vec![id.into()])?.is_empty()) };
    let refund_made = has("SELECT 1 FROM task_payment_refund WHERE payment_id = ? AND outcome = 'created' AND refund_id IS NOT NULL")?;
    Ok(AsideFacts {
        accepted: super::payment_refunds::ever_accepted(sql, id)?,
        refund_settled: row["refund_status"].as_str() == Some("succeeded")
            && refund_made
            && super::payment_operator::refund_watch_over(sql, id, now)?,
        transfer: !row["transfer_id"].is_null()
            || has("SELECT 1 FROM task_payment_transfer WHERE payment_id = ?")?,
        disputed: !row["dispute_status"].is_null(),
        closed: has("SELECT 1 FROM task_payment_close WHERE payment_id = ?")?,
    })
}

/// `removeTaskBudget`, in the command's transaction. A record nobody paid is deleted and its ledger place released; one
/// refunded before acceptance, its refund settled, is set aside from the task (step 125), keeping every row that names it.
fn remove_budget(
    sql: &SqlStorage,
    caller: &Caller,
    task_id: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    let task = readable_task(sql, caller, task_id)?;
    let row = load(sql, task_id)?;
    if let Some(row) = &row {
        if !podster_policy::payments::may_remove_budget(
            caller,
            row["payer_person_id"].as_str().unwrap_or_default(),
        ) {
            return Err(ApiError::not_allowed());
        }
    }
    // Only someone who may remove a record that's there is told about the body's fields.
    if row.is_none() {
        return Err(refused(PaymentRefusal::NotFound));
    }
    let version = version_body(body, crate::closed_bodies::REMOVE_TASK_BUDGET)?;
    let found = match &row {
        Some(row) => Some(Found {
            aside: aside_facts(sql, row, now)?,
            ..found_of(row)?
        }),
        None => None,
    };
    let made = decide_remove(found, version, task.status).map_err(refused)?;
    let row = row.ok_or_else(|| ApiError::internal("a removal of no record"))?;
    let id = text(&row["id"]).unwrap_or_default();
    let payer = text(&row["payer_person_id"]).unwrap_or_default();
    match made {
        RemoveMove::Delete => {
            exec(
                sql,
                "DELETE FROM task_payment_funding WHERE payment_id = ?",
                vec![id.as_str().into()],
            )?;
            exec(
                sql,
                "DELETE FROM task_payment_checkout_call WHERE payment_id = ?",
                vec![id.as_str().into()],
            )?;
            payment_agents::unlock(sql, &id)?;
            exec(
                sql,
                "DELETE FROM task_payment WHERE id = ?",
                vec![id.as_str().into()],
            )?;
        }
        // The money went back and its ledger place closed when the refund read as succeeded; nothing here moves money or
        // touches the ledger. Its Stripe IDs, refunds, payee and paid-work row stay, read by its ID.
        RemoveMove::Retire => {
            exec(
                sql,
                "UPDATE task_payment SET retired_at = ?, version = version + 1, updated_at = ? WHERE id = ? AND retired_at IS NULL",
                vec![now.into(), now.into(), id.as_str().into()],
            )?;
        }
    }
    event(
        sql,
        BUDGET_REMOVED,
        &caller.id,
        &payer,
        task_id,
        Some(&payer),
        now,
    )?;
    if made == RemoveMove::Delete {
        owe_ledger_close(sql, &id, now)?;
    }
    Ok(json!({ "paid": false, "funded": false }))
}

/// Owes the ledger the close of a record's reservation, in the caller's transaction (the lifecycle checklist's
/// at-least-once rule; PR 955's review, L2). The room then closes it, and keeps trying on its alarm until the ledger says
/// it's closed. Closing twice is closing once.
pub(super) fn owe_ledger_close(sql: &SqlStorage, payment: &str, now: i64) -> R<()> {
    let ledger = ledger_name(sql)?;
    // A reopening still owed (slice P8) is overtaken: closing is the last word.
    super::payment_operator::drop_owed_reopen(sql, payment)?;
    exec(
        sql,
        "INSERT OR REPLACE INTO payment_ledger_close_owed (payment_id, ledger, next_attempt_at) VALUES (?, ?, ?)",
        vec![payment.into(), ledger.as_str().into(), now.into()],
    )?;
    owe_in_order(sql, payment)
}

/// The record's next number for a call to the pilot's ledger (slice P8b), kept before the call is sent, so every reserve,
/// close and reopen the room makes for a record carries a number above the one before it, and the ledger applies them in
/// that order whichever reaches it first.
pub(super) fn next_ledger_seq(sql: &SqlStorage, payment: &str) -> R<i64> {
    exec(
        sql,
        "INSERT INTO payment_ledger_order (payment_id, last_seq, owed_seq) VALUES (?, 1, NULL)
           ON CONFLICT (payment_id) DO UPDATE SET last_seq = last_seq + 1",
        vec![payment.into()],
    )?;
    rows(
        sql,
        "SELECT last_seq FROM payment_ledger_order WHERE payment_id = ?",
        vec![payment.into()],
    )?
    .first()
    .and_then(|r| r["last_seq"].as_i64())
    .ok_or_else(|| ApiError::internal("a ledger number not kept"))
}

/// Numbers the close or reopen the room now owes for the record, in the transaction that owes it.
pub(super) fn owe_in_order(sql: &SqlStorage, payment: &str) -> R<()> {
    let seq = next_ledger_seq(sql, payment)?;
    exec(
        sql,
        "UPDATE payment_ledger_order SET owed_seq = ? WHERE payment_id = ?",
        vec![seq.into(), payment.into()],
    )
}

/// The number the close or reopen still owed for the record carries. One owed before the ledger kept numbers gets one now.
pub(super) fn owed_seq(state: &State, sql: &SqlStorage, payment: &str) -> R<i64> {
    let held = rows(
        sql,
        "SELECT owed_seq FROM payment_ledger_order WHERE payment_id = ?",
        vec![payment.into()],
    )?
    .first()
    .and_then(|r| r["owed_seq"].as_i64());
    if let Some(seq) = held {
        return Ok(seq);
    }
    let (store, pay) = (sql.clone(), payment.to_string());
    transaction_sync(state, move || owe_in_order(&store, &pay))?;
    rows(
        sql,
        "SELECT owed_seq FROM payment_ledger_order WHERE payment_id = ?",
        vec![payment.into()],
    )?
    .first()
    .and_then(|r| r["owed_seq"].as_i64())
    .ok_or_else(|| ApiError::internal("a ledger number not kept"))
}

/// After the ledger answered an owed call numbered `seq`: the owed row in `table` goes, unless a later call was owed since,
/// which keeps its own row and number. One the ledger didn't answer is tried again later.
pub(super) fn settle_owed(
    sql: &SqlStorage,
    table: &str,
    payment: &str,
    seq: i64,
    answered: bool,
    retry_at: i64,
) -> R<()> {
    let still = !rows(
        sql,
        "SELECT 1 FROM payment_ledger_order WHERE payment_id = ? AND owed_seq = ?",
        vec![payment.into(), seq.into()],
    )?
    .is_empty();
    if !still {
        return Ok(());
    }
    if answered {
        exec(
            sql,
            &format!("DELETE FROM {table} WHERE payment_id = ?"),
            vec![payment.into()],
        )?;
        exec(
            sql,
            "UPDATE payment_ledger_order SET owed_seq = NULL WHERE payment_id = ?",
            vec![payment.into()],
        )
    } else {
        exec(
            sql,
            &format!("UPDATE {table} SET next_attempt_at = ? WHERE payment_id = ?"),
            vec![retry_at.into(), payment.into()],
        )
    }
}

/// What the row checks found for a checkout, before anything outside the room is asked.
struct CheckoutPlan {
    payment: String,
    payer: String,
    payee: String,
    /// For a task offered to an agent: the agent, its controller's `since` and its organization (slice P5b).
    agent: Option<(String, i64, String)>,
    amount: i64,
}

/// Who the checks before `startTaskCheckout`'s transaction were made about: the payee, and for a task offered to an agent,
/// the agent and its controller's `since`.
#[derive(PartialEq, Eq)]
struct Checked {
    payee: String,
    agent: Option<(String, i64)>,
}

impl Checked {
    fn of(plan: &CheckoutPlan) -> Checked {
        Checked {
            payee: plan.payee.clone(),
            agent: plan
                .agent
                .as_ref()
                .map(|(agent, since, _)| (agent.clone(), *since)),
        }
    }
}

/// `startTaskCheckout`'s row checks, as `decide_checkout` makes them.
fn checkout_rows(
    sql: &SqlStorage,
    caller: &Caller,
    task_id: &str,
    version: i64,
) -> R<(CheckoutMove, CheckoutPlan)> {
    let task = readable_task(sql, caller, task_id)?;
    let row = load(sql, task_id)?;
    let payee = payee_of(sql, &task)?;
    let facts = CheckoutFacts {
        found: row.as_ref().map(found_of).transpose()?,
        expected_version: version,
        caller: &caller.id,
        task_status: task.status,
        payee: payee.as_ref().map(|p| p.person.as_str()),
    };
    let made = decide_checkout(&facts).map_err(refused)?;
    let row = row.ok_or_else(|| ApiError::internal("a checkout of no record"))?;
    // Once locked to an agent, the record pays only for that agent's work (slice P5b): a payee locked for one agent is
    // never reused for another the same person controls.
    let agent = payee.as_ref().and_then(|p| p.agent.clone());
    if row["payee_person_id"].is_string()
        && payment_agents::locked_agent(&row) != agent.as_ref().map(|(a, _, _)| a.as_str())
    {
        return Err(refused(PaymentRefusal::Locked));
    }
    Ok((
        made,
        CheckoutPlan {
            payment: text(&row["id"]).unwrap_or_default(),
            payer: caller.id.clone(),
            payee: payee.map(|p| p.person).unwrap_or_default(),
            agent,
            amount: int(&row["amount_minor"]),
        },
    ))
}

/// `startTaskCheckout`'s commit: the rows checked again, then `checkout_open` with the payee and their account locked, and,
/// for a task offered to an agent, the agent with them. A
/// record that was `budgeted`, or whose debit failed, gets its next attempt; one opened before whose session was never
/// recorded keeps its attempt, so Stripe answers the same session.
fn open_checkout(
    sql: &SqlStorage,
    caller: &Caller,
    task_id: &str,
    version: i64,
    account: &str,
    checked: &Checked,
    now: i64,
) -> R<Value> {
    between_checks_and_commit(sql)?;
    let (made, plan) = checkout_rows(sql, caller, task_id, version)?;
    // The payee, and the agent with them, must be exactly those the checks before the transaction asked about: the task's
    // assignee or the agent's controller may have changed during those awaits (PR 985's review). Nothing is written.
    if Checked::of(&plan) != *checked {
        return Err(refused(PaymentRefusal::VersionConflict));
    }
    if made == CheckoutMove::Open {
        let row =
            load(sql, task_id)?.ok_or_else(|| ApiError::internal("a checkout of no record"))?;
        let fresh = status_of(&row)? == Status::Budgeted || !row["failure_code"].is_null();
        let attempt = int(&row["checkout_attempt"]) + i64::from(fresh);
        exec(
            sql,
            "UPDATE task_payment SET status = 'checkout_open', payee_person_id = ?, payee_account_id = ?, checkout_session_id = NULL,
               payment_intent_id = NULL, charge_id = NULL, version = version + 1, updated_at = ? WHERE id = ?",
            vec![plan.payee.as_str().into(), account.into(), now.into(), plan.payment.as_str().into()],
        )?;
        exec(
            sql,
            "INSERT INTO task_payment_funding (payment_id, checkout_attempt, failure_code) VALUES (?, ?, NULL)
               ON CONFLICT (payment_id) DO UPDATE SET checkout_attempt = excluded.checkout_attempt, failure_code = NULL",
            vec![plan.payment.as_str().into(), attempt.max(1).into()],
        )?;
        // The agent whose work it pays, locked with its controlling person (slice P5b).
        payment_agents::lock(
            sql,
            &plan.payment,
            plan.agent
                .as_ref()
                .map(|(agent, since, _)| (agent.as_str(), *since)),
            now,
        )?;
        event(
            sql,
            CHECKOUT_STARTED,
            &caller.id,
            &caller.id,
            task_id,
            None,
            now,
        )?;
    }
    let row = load(sql, task_id)?.ok_or_else(|| ApiError::internal("a checkout not kept"))?;
    Ok(record_json(&row))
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
        "SELECT p.id, p.due_read_at, COALESCE(f.read_failures, 0) AS read_failures FROM task_payment p
           LEFT JOIN task_payment_funding f ON f.payment_id = p.id WHERE p.task_id = ?
           AND (p.checkout_session_id = ? OR p.payment_intent_id = ? OR p.charge_id = ? OR p.transfer_id = ?
             OR p.id IN (SELECT r.payment_id FROM task_payment_refund r WHERE r.refund_id = ?)
             OR p.id IN (SELECT e.payment_id FROM task_payment_refund_earlier e WHERE e.refund_id = ?))",
        vec![
            task.into(),
            object.into(),
            object.into(),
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
    let current = record["due_read_at"].as_i64();
    let backing_off = int(&record["read_failures"]) > 0 && current.is_some();
    let due = due_after_nudge(current, now, backing_off);
    exec(
        sql,
        "UPDATE task_payment SET due_read_at = ? WHERE id = ?",
        vec![due.into(), id.as_str().into()],
    )?;
    // A nudge to a record that gave up after its failed reads starts them over (F4.1); one still backing off keeps its count.
    if current.is_none() {
        exec(
            sql,
            "UPDATE task_payment_funding SET read_failures = 0 WHERE payment_id = ?",
            vec![id.into()],
        )?;
    }
    Ok(Outcome::MarkedDue)
}

/// When the next read, the next owed ledger close, or the next refund call or sweep (slice P7) is due, for the alarm.
/// `None` when nothing is.
pub(super) fn next_read_due(sql: &SqlStorage) -> R<Option<i64>> {
    let read = rows(
        sql,
        "SELECT min(due) AS due FROM (SELECT min(due_read_at) AS due FROM task_payment WHERE due_read_at IS NOT NULL
           UNION ALL SELECT min(next_attempt_at) AS due FROM payment_ledger_close_owed)",
        vec![],
    )?
    .first()
    .and_then(|row| row["due"].as_i64());
    Ok([
        read,
        super::payment_refunds::next_due(sql)?,
        super::payment_operator::next_due(sql)?,
        super::idea_rewards::next_due(sql)?,
    ]
    .into_iter()
    .flatten()
    .min())
}

/// One due record's own Stripe objects, and what it was when the read began.
#[derive(Clone)]
struct Due {
    id: String,
    task: String,
    /// The due time the read found, which settles the record only if no nudge has changed it since.
    seen: i64,
    /// The record's version when the read began: a command since makes the read old news.
    version: i64,
    /// The record's state when the read began, which says what's worth reading.
    status: Option<Status>,
    session: Option<String>,
    intent: Option<String>,
    charge: Option<String>,
    transfer: Option<String>,
    /// The refund Stripe made for it, read back until it settles (slice P7).
    refund: Option<String>,
    /// The amount a refund read back must be for: the record's, or the remainder an operator's refund asked for (slice P8c).
    amount: i64,
    /// Whether the refund is a remainder's (slice P8c), which makes the record `refunded` only once the read shows the payer
    /// whole.
    remainder: bool,
    /// Whether a dispute is recorded open, so the disputes on its charge are listed (slice P8).
    dispute_open: bool,
    /// The payee's connected account locked at funding, and when the transfer was recorded: a `transferred` record's
    /// payout is searched for there ("Paid out", [`super::payment_payout`]).
    payee_account: Option<String>,
    transferred_at: Option<i64>,
}

fn due_records(sql: &SqlStorage, now: i64) -> R<Vec<Due>> {
    let found = rows(
        sql,
        "SELECT p.id, p.task_id, p.due_read_at, p.version, p.status, p.amount_minor, p.checkout_session_id, p.payment_intent_id,
           p.charge_id, p.transfer_id, p.dispute_status, p.payee_account_id, p.transferred_at, r.refund_id, m.amount_minor AS remainder_minor FROM task_payment p
           LEFT JOIN task_payment_refund r ON r.payment_id = p.id AND r.outcome = 'created'
           LEFT JOIN task_payment_remainder m ON m.payment_id = r.payment_id AND m.attempt = r.attempt
           WHERE p.due_read_at IS NOT NULL AND p.due_read_at <= ? ORDER BY p.due_read_at, p.id LIMIT ?",
        vec![now.into(), (MAX_READS_PER_PASS as i64).into()],
    )?;
    Ok(found
        .iter()
        .filter_map(|row| {
            Some(Due {
                id: text(&row["id"])?,
                task: text(&row["task_id"])?,
                seen: row["due_read_at"].as_i64()?,
                version: int(&row["version"]),
                status: row["status"].as_str().and_then(Status::from_name),
                session: text(&row["checkout_session_id"]),
                intent: text(&row["payment_intent_id"]),
                charge: text(&row["charge_id"]),
                transfer: text(&row["transfer_id"]),
                refund: text(&row["refund_id"]),
                amount: row["remainder_minor"]
                    .as_i64()
                    .unwrap_or_else(|| int(&row["amount_minor"])),
                remainder: row["remainder_minor"].is_i64(),
                dispute_open: row["dispute_status"].as_str() == Some("open"),
                payee_account: text(&row["payee_account_id"]),
                transferred_at: row["transferred_at"].as_i64(),
            })
        })
        .collect())
}

/// What one pass read of a record's objects.
#[derive(Clone, Default)]
struct Read {
    session: Option<String>,
    intent_status: Option<String>,
    /// The PaymentIntent's `amount` and `currency`, compared with the record's before anything is funded (L3).
    intent_amount: Option<i64>,
    intent_currency: Option<String>,
    /// A PaymentIntent the session named that the record didn't hold yet.
    learned_intent: Option<String>,
    /// A charge the PaymentIntent named that the record didn't hold yet.
    learned_charge: Option<String>,
    /// Whether the record's charge is disputed, for a record holding money (slice P7).
    charge_disputed: Option<bool>,
    /// The refund's `status`, for a record whose refund Stripe made (slice P7).
    refund_status: Option<String>,
    /// How much of the charge was refunded, by anyone, and what its disputes add up to (slice P8).
    noticed: super::payment_operator::Noticed,
    /// A `transferred` record's payout, as the search of the payee's payouts found it ("Paid out"), or why that search
    /// couldn't be made. Its failure never fails the rest of the read.
    payout: super::payment_payout::Searched,
}

/// Reads the record's own objects: its session, then its
/// PaymentIntent (the one it holds, or the one its session names), then, once it holds money, its charge, for a dispute
/// (slice P7), then its transfer and its refund. The first failure stops the pass.
async fn read_objects(stripe: &Stripe, due: &Due) -> std::result::Result<Read, Failure> {
    let mut read = Read::default();
    let mut intent = due.intent.clone();
    if let Some(session) = &due.session {
        let answer = stripe.read(ReadKind::CheckoutSession, session).await?;
        read.session = text(&answer["status"]);
        if intent.is_none() {
            read.learned_intent = answer["payment_intent"]
                .as_str()
                .filter(|id| policy::is_id_of(id, "pi"))
                .map(str::to_string);
            intent = read.learned_intent.clone();
        }
    }
    if let Some(intent) = &intent {
        let answer = stripe.read(ReadKind::PaymentIntent, intent).await?;
        read.intent_status = text(&answer["status"]);
        read.intent_amount = answer["amount"].as_i64();
        read.intent_currency = text(&answer["currency"]);
        if due.charge.is_none() {
            // A card's charge is `ch_`; an ACH debit's is `py_`.
            read.learned_charge = answer["latest_charge"]
                .as_str()
                .filter(|id| policy::is_id_of(id, "ch") || policy::is_id_of(id, "py"))
                .map(str::to_string);
        }
    }
    // While it holds money, or while a dispute is recorded open on it whatever its status, so a dispute recorded on a
    // record that was then refunded still closes (PR 1202's review).
    let holds = due.status.is_some_and(|status| {
        podster_core::payment_refunds::reads_charge(status, due.dispute_open)
    });
    if let Some(charge) = due.charge.as_ref().filter(|_| holds) {
        let answer = stripe.read(ReadKind::Charge, charge).await?;
        read.charge_disputed = answer["disputed"].as_bool();
        read.noticed.amount_refunded = answer["amount_refunded"].as_i64();
        // A charge stays `disputed` after its dispute is won, so only the disputes themselves say whether one closed
        // (slice P8).
        if read.charge_disputed == Some(true) || due.dispute_open {
            let (items, more) = stripe.list(ListKind::DisputesByCharge, charge).await?;
            // A page that isn't the whole list reads as open (PR 970's review).
            read.noticed.dispute = podster_core::payment_operator::dispute_from_list(
                items.iter().map(|d| d["status"].as_str()),
                more,
            );
            // A lost one is refund accounting only when the lost amounts cover the whole charge (slice P8b).
            if read.noticed.dispute == Some(podster_core::payment_operator::DisputeSeen::Lost) {
                read.noticed.lost_covered =
                    super::payment_close::lost_covered(stripe, charge, &answer, &items).await?;
            }
        }
    }
    if let Some(transfer) = &due.transfer {
        let answer = stripe.read(ReadKind::Transfer, transfer).await?;
        if due.status == Some(Status::Transferred) {
            read.payout = super::payment_payout::search(
                stripe,
                due.payee_account.as_deref(),
                due.transferred_at,
                &answer,
            )
            .await;
        }
    }
    if let (Some(refund), Some(intent)) = (&due.refund, &intent) {
        let answer = stripe.read(ReadKind::Refund, refund).await?;
        // Only the refund of exactly this record's amount (or its remainder's, slice P8c) from its own PaymentIntent counts.
        if !super::payment_refunds::refund_answer_ok(&answer, due.amount, intent) {
            return Err(Failure::Unreadable);
        }
        read.refund_status = text(&answer["status"]);
    }
    Ok(read)
}

/// After a read that started at `started`: the record moved by what it read, if no command changed it meanwhile, and
/// settled if no nudge came either; or, after a failed read, due again later until it gives up. Answers what moved.
fn settle(sql: &SqlStorage, due: &Due, started: i64, read: Option<&Read>) -> R<ReadMove> {
    let Some(row) = load_by_id(sql, &due.id)? else {
        return Ok(ReadMove::Stay);
    };
    let current_due = row["due_read_at"].as_i64();
    let Some(read) = read else {
        let failures = int(&row["read_failures"]) + 1;
        let next =
            podster_core::payments::due_after_failed_read(current_due, due.seen, started, failures);
        exec(
            sql,
            "UPDATE task_payment SET due_read_at = ? WHERE id = ?",
            vec![next.map_or(V::Null, V::from), due.id.as_str().into()],
        )?;
        exec(
            sql,
            "INSERT INTO task_payment_funding (payment_id, read_failures) VALUES (?, ?)
               ON CONFLICT (payment_id) DO UPDATE SET read_failures = excluded.read_failures",
            vec![due.id.as_str().into(), failures.into()],
        )?;
        return Ok(ReadMove::Stay);
    };
    exec(
        sql,
        "UPDATE task_payment_funding SET read_failures = 0 WHERE payment_id = ?",
        vec![due.id.as_str().into()],
    )?;
    // A command changed the record while this read ran: what it read may be older than what the command did. The record
    // stays due, and the next pass reads it again.
    if int(&row["version"]) != due.version {
        return Ok(ReadMove::Stay);
    }
    let id = due.id.as_str();
    // What the read learned is kept, if the record still has none: the PaymentIntent and its charge, so their nudges
    // reach it.
    if let Some(intent) = &read.learned_intent {
        exec(
            sql,
            "UPDATE task_payment SET payment_intent_id = ? WHERE id = ? AND payment_intent_id IS NULL",
            vec![intent.as_str().into(), id.into()],
        )?;
    }
    if let Some(charge) = &read.learned_charge {
        exec(
            sql,
            "UPDATE task_payment SET charge_id = ? WHERE id = ? AND charge_id IS NULL",
            vec![charge.as_str().into(), id.into()],
        )?;
    }
    let status = status_of(&row)?;
    let moved = observe(
        status,
        Seen {
            session: read.session.as_deref(),
            intent: read.intent_status.as_deref(),
            amount_matches: read.intent_amount == Some(int(&row["amount_minor"]))
                && read.intent_currency.as_deref() == row["currency"].as_str(),
        },
    );
    let payer = text(&row["payer_person_id"]).unwrap_or_default();
    let now = now();
    match moved {
        ReadMove::Stay | ReadMove::Waiting => {}
        ReadMove::Funded => {
            // Money that came in for a task no longer offered to its payee (canceled, declined, or the payee left while
            // Checkout was open) is held for review, never funded (slice P7).
            match podster_core::payment_refunds::funded_read(
                super::payment_refunds::offered_to_payee(sql, &row)?,
            ) {
                Ok(()) => {
                    exec(
                        sql,
                        "UPDATE task_payment SET status = 'funded', funded_at = ?, version = version + 1, updated_at = ? WHERE id = ?",
                        vec![now.into(), now.into(), id.into()],
                    )?;
                    event(sql, FUNDED, PODSTER, &payer, &due.task, Some(&payer), now)?;
                }
                Err(reason) => {
                    exec(
                        sql,
                        "UPDATE task_payment SET status = 'needs_review', review_reason = ?, funded_at = ?, version = version + 1,
                           updated_at = ? WHERE id = ?",
                        vec![reason.into(), now.into(), now.into(), id.into()],
                    )?;
                    event(
                        sql,
                        NEEDS_REVIEW,
                        PODSTER,
                        &payer,
                        &due.task,
                        Some(&payer),
                        now,
                    )?;
                }
            }
        }
        ReadMove::Expired => {
            exec(
                sql,
                "UPDATE task_payment SET status = 'budgeted', checkout_session_id = NULL, payment_intent_id = NULL, charge_id = NULL,
                   payee_person_id = NULL, payee_account_id = NULL, version = version + 1, updated_at = ? WHERE id = ?",
                vec![now.into(), id.into()],
            )?;
            payment_agents::unlock(sql, id)?;
            event(sql, CHECKOUT_EXPIRED, PODSTER, &payer, &due.task, None, now)?;
            // An expired session releases the record's place under the pilot's limits.
            owe_ledger_close(sql, id, now)?;
        }
        ReadMove::Failed => {
            exec(
                sql,
                "UPDATE task_payment SET checkout_session_id = NULL, payment_intent_id = NULL, charge_id = NULL,
                   version = version + 1, updated_at = ? WHERE id = ?",
                vec![now.into(), id.into()],
            )?;
            exec(
                sql,
                "INSERT INTO task_payment_funding (payment_id, failure_code) VALUES (?, ?)
                   ON CONFLICT (payment_id) DO UPDATE SET failure_code = excluded.failure_code",
                vec![id.into(), FAILURE_PAYMENT_FAILED.into()],
            )?;
            event(sql, FAILED, PODSTER, &payer, &due.task, Some(&payer), now)?;
        }
        ReadMove::AmountMismatch => {
            // Never funded: the record's check needs a time in `needs_review`, which is when this read found it.
            exec(
                sql,
                "UPDATE task_payment SET status = 'needs_review', review_reason = ?, funded_at = ?, version = version + 1, updated_at = ? WHERE id = ?",
                vec![REVIEW_AMOUNT_MISMATCH.into(), now.into(), now.into(), id.into()],
            )?;
            event(
                sql,
                NEEDS_REVIEW,
                PODSTER,
                &payer,
                &due.task,
                Some(&payer),
                now,
            )?;
        }
        ReadMove::FailedAfterFunding => {
            // Once a transfer attempt may have made one (slice P6), the review is the transfer's to settle: its row and key
            // stay as they are.
            let reason =
                super::payment_operator::review_reason_kept(sql, id, REVIEW_PAYMENT_FAILED, now)?;
            exec(
                sql,
                "UPDATE task_payment SET status = 'needs_review', review_reason = ?, version = version + 1, updated_at = ? WHERE id = ?",
                vec![reason.into(), now.into(), id.into()],
            )?;
            event(
                sql,
                NEEDS_REVIEW,
                PODSTER,
                &payer,
                &due.task,
                Some(&payer),
                now,
            )?;
        }
    }
    // Money arriving for a record an operator closed as a failed debit goes back to review (slice P8b).
    if moved == ReadMove::Stay && status == Status::Refunded {
        super::payment_close::after_close_read(sql, &row, read.intent_status.as_deref(), now)?;
    }
    // A refund read back (slice P7): only `succeeded` makes the record `refunded`.
    if moved == ReadMove::Stay {
        if let (Some(refund), Some(row)) = (&read.refund_status, load_by_id(sql, id)?) {
            // A remainder's refund (slice P8c) ends the record only once this read shows the payer whole.
            let whole = !due.remainder
                || podster_core::payment_remainder::remainder_whole(
                    read.noticed.dispute,
                    read.noticed.lost_covered,
                );
            super::payment_refunds::settle_refund_read(sql, &row, Some(refund), whole)?;
        }
    }
    // A dispute on the charge holds an unreleased payment, and is recorded after release (slice P7), unless every dispute on
    // it already closed and none was recorded open (slice P8): a won or lost dispute is the outcome's to record.
    if read.charge_disputed == Some(true) {
        if let Some(row) = load_by_id(sql, id)? {
            super::payment_refunds::settle_dispute(sql, &row)?;
        }
    }
    // A dispute that closed, and a charge refunded outside Podster (slice P8).
    super::payment_operator::after_read(sql, id, read.noticed)?;
    // The payee's payout, for a record still `transferred` after all of that ("Paid out").
    if let Some(row) = load_by_id(sql, id)? {
        super::payment_payout::settle(sql, &row, read.payout.seen(), now)?;
    }
    let now_row =
        load_by_id(sql, id)?.ok_or_else(|| ApiError::internal("a record gone during its read"))?;
    let after = status_of(&now_row)?;
    let has_session = now_row["checkout_session_id"].is_string();
    if read_settles(current_due, due.seen) {
        // A refunded record is read again while its refund is watched (slice P8).
        let next = match podster_core::payment_refunds::recheck_after(
            after,
            waits_on_stripe(after, has_session),
            started,
        ) {
            Some(next) => Some(next),
            None => super::payment_operator::watch_recheck(sql, id, after, started)?,
        };
        // A dispute recorded open keeps the record read until it's recorded won or lost (PR 1202's review).
        let next = next.or_else(|| {
            podster_core::payment_refunds::dispute_recheck_after(
                now_row["dispute_status"].as_str() == Some("open"),
                started,
            )
        });
        // A record sent to review because no payout matched its transfer isn't read on a schedule ("Paid out").
        let next = next.filter(|_| {
            !podster_core::payment_payout::reads_stop(after, now_row["review_reason"].as_str())
        });
        exec(
            sql,
            "UPDATE task_payment SET due_read_at = ?, last_read_at = ? WHERE id = ?",
            vec![next.map_or(V::Null, V::from), started.into(), id.into()],
        )?;
    }
    Ok(moved)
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
        // A round's object (issue 919, slice R6) names the round, not a task.
        let switches = crate::principal::idea_ledger::switches(&self.env);
        transaction_sync(&self.state, move || {
            *slot.borrow_mut() = Some(if body.get("round_id").is_some() {
                super::idea_rewards::mark_round_due(&store, &body, switches, now())?
            } else if body.get("reward_ids").is_some() {
                // A payout nudge for idea rewards ("Paid out", IDEAS.md section 11.11), routed by the rewards' index rows.
                super::idea_reward_paid_out::mark_due(&store, &body, now())?
            } else if body.get("payout_account").is_some() {
                // A payout nudge ("Paid out"), routed by the payee's paid work, never by an object of the record's.
                super::payment_payout::mark_due(&store, &body, now())?
            } else {
                mark_due(&store, &body, now())?
            });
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
        let Some(stripe) = self.stripe() else {
            return Ok(());
        };
        let started = now();
        for record in due_records(&sql, started)? {
            let read = match read_objects(&stripe.for_payment(&record.id), &record).await {
                // What the read learned is indexed before it's kept, so a nudge for it can always find the room (F3).
                Ok(read) => match self.index_learned(&record, &read).await {
                    Ok(()) => Ok(read),
                    Err(_) => Err("index_unavailable"),
                },
                Err(failure) => Err(failure.code()),
            };
            let store = sql.clone();
            let (kept, seen) = (
                Rc::new(RefCell::new(ReadMove::Stay)),
                read.as_ref().ok().cloned(),
            );
            let (slot, due) = (kept.clone(), record.clone());
            transaction_sync(&self.state, move || {
                *slot.borrow_mut() = settle(&store, &due, started, seen.as_ref())?;
                Ok(())
            })?;
            let moved = *kept.borrow();
            console_log!(
                "{}",
                json!({
                    "at": "payments.read",
                    "payment": record.id,
                    "outcome": read.as_ref().err().copied().unwrap_or("read"),
                    "moved": format!("{moved:?}").to_lowercase(),
                    "payout": read.as_ref().ok().map(|r| r.payout.code()),
                })
            );
        }
        // Rounds of idea rewards (issue 919, slice R6): Checkout, funding reads, closes, refunds and ledger settles.
        if let Err(error) = self.idea_round_upkeep().await {
            console_error!("idea round upkeep failed: {:?}", error.code());
        }
        // The sweeps and the refund calls due (slice P7), then the ledger closes owed.
        if let Err(error) = self.refund_upkeep().await {
            console_error!("refund upkeep failed: {:?}", error.code());
        }
        self.close_owed_ledgers().await
    }

    /// Closes the ledger reservations this room owes, as each comes due. One the ledger didn't confirm is tried again in
    /// five minutes, and stays owed until it does. IDs only in the log.
    pub(super) async fn close_owed_ledgers(&self) -> R<()> {
        // Paused while the key isn't a test key (ruling 48): an owed close waits, and the reservation keeps counting, which
        // fails closed.
        if !key_is_test(&self.env) {
            return Ok(());
        }
        let sql = self.state.storage().sql();
        let now = now();
        let owed = rows(
            &sql,
            "SELECT payment_id, ledger FROM payment_ledger_close_owed WHERE next_attempt_at <= ? ORDER BY next_attempt_at LIMIT 20",
            vec![now.into()],
        )?;
        for row in owed {
            let (Some(payment), Some(ledger)) = (text(&row["payment_id"]), text(&row["ledger"]))
            else {
                continue;
            };
            // Numbered in the record's order (slice P8b): a close overtaken at the ledger by a later reopen or reserve
            // changes nothing there, and is done here.
            let seq = owed_seq(&self.state, &sql, &payment)?;
            let closed = payment_ledger::call(
                &self.env,
                &ledger,
                payment_ledger::CLOSE,
                &json!({ "payment_id": payment, "seq": seq }),
            )
            .await
            .is_ok();
            let (store, pay) = (sql.clone(), payment.clone());
            transaction_sync(&self.state, move || {
                settle_owed(
                    &store,
                    "payment_ledger_close_owed",
                    &pay,
                    seq,
                    closed,
                    now + podster_core::stripe_nudges::READ_RETRY_MS,
                )
            })?;
            if !closed {
                console_error!(
                    "{}",
                    json!({ "at": "payments.ledger_close_failed", "payment": payment })
                );
            }
        }
        // And the reopenings owed (slice P8).
        self.reopen_owed_ledgers().await?;
        if !rows(
            &sql,
            "SELECT 1 FROM payment_ledger_close_owed UNION ALL SELECT 1 FROM payment_ledger_reopen_owed LIMIT 1",
            vec![],
        )?
        .is_empty()
        {
            self.arm(false, false).await?;
        }
        Ok(())
    }

    /// Writes the index rows for a PaymentIntent and a charge a read learned.
    async fn index_learned(&self, due: &Due, read: &Read) -> R<()> {
        let room = self.room_id()?;
        for (object, kind) in [
            (&read.learned_intent, "payment_intent"),
            (&read.learned_charge, "charge"),
        ] {
            if let Some(object) = object {
                index(&self.env, object, kind, &room, &due.task).await?;
            }
        }
        Ok(())
    }

    /// The Stripe client, its failures logged as this room's; `None` without a test key.
    pub(super) fn stripe(&self) -> Option<Stripe> {
        Stripe::from_env(&self.env).map(|stripe| stripe.in_room(self.room_id().ok()))
    }

    pub(super) fn room_id(&self) -> R<String> {
        rows(
            &self.state.storage().sql(),
            "SELECT id FROM workspace",
            vec![],
        )?
        .first()
        .and_then(|r| text(&r["id"]))
        .ok_or_else(ApiError::workspace_not_found)
    }

    /// The payment routes' gates, in order: people only, then the test key, then, for what puts new money in, the kill
    /// switch and the room's visibility.
    pub(super) fn payment_gates(
        &self,
        sql: &SqlStorage,
        caller: &Caller,
        adds_money: bool,
    ) -> R<()> {
        podster_policy::payouts::authorize_person(caller.kind).map_err(crate::payouts::refused)?;
        if !key_is_test(&self.env) {
            return Err(payments_off());
        }
        if adds_money && (!paid_tasks_on(&self.env) || is_public(sql)?) {
            return Err(payments_off());
        }
        Ok(())
    }

    /// `getTaskPayment`.
    pub(super) fn payment_read(
        &self,
        sql: &SqlStorage,
        who: &Participant,
        task_id: &str,
    ) -> R<Value> {
        let caller = &who.caller;
        self.payment_gates(sql, caller, false)?;
        let task = readable_task(sql, caller, task_id)?;
        let row = load(sql, task_id)?;
        let operators = crate::moderation::configured_operators(&self.env);
        let operator = podster_policy::moderation::is_operator(
            "person",
            &caller.id,
            &podster_policy::moderation::parse_operators(&operators),
        );
        let sees = row.as_ref().is_some_and(|r| {
            podster_policy::payments::sees_record(
                caller,
                r["payer_person_id"].as_str().unwrap_or_default(),
                r["payee_person_id"].as_str(),
                operator,
            )
        });
        if sees {
            let row = row.as_ref().unwrap_or(&Value::Null);
            let mut read = record_json(row);
            // Before a payee is locked, who would be paid if it were funded now, so the payer's panel names them (slice
            // P5b): the person assignee, or the person the room recorded controlling the assignee agent. Not a lock.
            read["prospective_payee_id"] = if row["payee_person_id"].is_null() {
                payee_of(sql, &task)?.map_or(Value::Null, |p| Value::from(p.person))
            } else {
                Value::Null
            };
            return Ok(read);
        }
        // In a public room, where get_task leaves `payment` out, anyone else learns nothing, whether or not there's a record.
        let would_see_without_record = row.is_none()
            && podster_policy::payments::sees_record(caller, &caller.id, None, operator);
        if is_public(sql)? && !would_see_without_record {
            return Err(ApiError::not_found());
        }
        summary(row.as_ref())
    }

    /// `setTaskBudget`, `removeTaskBudget` and `startTaskCheckout`.
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn payment_command(
        &self,
        identity: &Identity,
        who: &Participant,
        route: PaymentRoute,
        task_id: &str,
        key: Option<String>,
        hash: String,
        body: Value,
        stops_when_archived: bool,
        test_fail: bool,
    ) -> R<Value> {
        let sql = self.state.storage().sql();
        let adds_money = route != PaymentRoute::RemoveBudget;
        self.payment_gates(&sql, &who.caller, adds_money)?;
        let task = task_id.to_string();
        if route == PaymentRoute::Checkout {
            return self
                .checkout(
                    identity,
                    who,
                    &task,
                    key,
                    hash,
                    body,
                    stops_when_archived,
                    test_fail,
                )
                .await;
        }
        if route == PaymentRoute::RemoveBudget {
            let answer = self.command(
                identity,
                key,
                hash,
                stops_when_archived,
                test_fail,
                move |sql, who, now| remove_budget(sql, &who.caller, &task, &body, now),
            )?;
            // The removed record's place under the pilot's limits, owed in the removal's transaction.
            self.close_owed_ledgers().await?;
            return Ok(answer);
        }
        // A new budget: the caller must hold `paid_tasks_payer`, by their own object, before anything is committed. The
        // room's own refusals come first, so someone who may not set one learns nothing about their flag.
        readable_task(&sql, &who.caller, task_id)?;
        let task_row = load_task(&sql, task_id)?.ok_or_else(ApiError::task_not_found)?;
        if !podster_policy::payments::may_set_budget(&who.caller, &task_row) {
            return Err(ApiError::not_allowed());
        }
        if !self.payer_approved(&who.caller.id).await? {
            return Err(refused(PaymentRefusal::PayerNotApproved));
        }
        let max = max_budget(&sql)?;
        self.command(
            identity,
            key,
            hash,
            stops_when_archived,
            test_fail,
            move |sql, who, now| set_budget(sql, &who.caller, &task, &body, max, now),
        )
    }

    pub(super) async fn payer_approved(&self, person: &str) -> R<bool> {
        if !crate::payouts::is_person_id(person) {
            return Ok(false);
        }
        let mut answer = crate::principal::payouts::call(
            &self.env,
            person,
            PAYER_STANDING,
            &json!({ "person": person }),
        )
        .await?;
        if answer.status_code() != 200 {
            return Ok(false);
        }
        let read: Value = answer.json().await?;
        Ok(read["payer"].as_bool() == Some(true))
    }

    /// For a task offered to an agent: whether the person the room recorded controlling it has left its organization since
    /// linking it, from that person's own object (`podster_core::agent_payee::payee_of_agent`). A person assignee: no.
    async fn agent_payee_departed(&self, plan: &CheckoutPlan) -> R<bool> {
        let Some((_, since, org)) = &plan.agent else {
            return Ok(false);
        };
        let departed = self.controller_departed(&plan.payee, org, *since).await?;
        let recorded = podster_core::agent_payee::Controller {
            person: &plan.payee,
            since: *since,
        };
        Ok(podster_core::agent_payee::payee_of_agent(Some(recorded), departed).is_none())
    }

    /// Adds the record to the payee's own index of their paid work (slice P9b), once. A failure refuses the checkout before
    /// anything is reserved, committed or sent to Stripe, so a funded record is always in its payee's index.
    async fn index_paid_work(&self, payee: &str, payment: &str, room: &str, task: &str) -> R<()> {
        if !crate::payouts::is_person_id(payee) {
            return Err(refused(PaymentRefusal::PayeeNotReady));
        }
        let answer = crate::principal::paid_work::call(
            &self.env,
            payee,
            crate::principal::paid_work::ADD,
            &json!({ "person": payee, "payment_id": payment, "workspace_id": room, "task_id": task }),
        )
        .await?;
        if answer.status_code() != 200 {
            return Err(ApiError::api(503, "room_unavailable"));
        }
        Ok(())
    }

    /// The payee's readiness and account, by their own object. Not ready when it can't say.
    pub(super) async fn payee_standing(&self, person: &str) -> R<Option<String>> {
        if !crate::payouts::is_person_id(person) {
            return Ok(None);
        }
        let mut answer = crate::principal::payouts::call(
            &self.env,
            person,
            PAYEE_STANDING,
            &json!({ "person": person }),
        )
        .await?;
        if answer.status_code() != 200 {
            return Ok(None);
        }
        let read: Value = answer.json().await?;
        Ok((read["ready"].as_bool() == Some(true))
            .then(|| text(&read["account"]))
            .flatten()
            .filter(|account| policy::is_id_of(account, "acct")))
    }

    /// `startTaskCheckout`: every check, then the commit, then Stripe.
    #[allow(clippy::too_many_arguments)]
    async fn checkout(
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
        let version = version_of(&body)?;
        // A retry of a checkout that committed is answered from what it committed, by the command below, which checks the
        // caller's place again first. Before that, and before any call to Stripe, the rows are checked again as they are
        // now, at the record's current version (the task still offered, the record still `checkout_open`, the same payee),
        // and so are the payer's flag and the payee's readiness (PR 955's review, L1). Anything else goes through every check.
        let replay = match &key {
            Some(key) => stored_answer(&sql, &identity.id, key, &hash, now())?.is_some(),
            None => false,
        };
        let account = if replay {
            let current = load(&sql, task_id)?
                .map(|row| int(&row["version"]))
                .ok_or_else(|| refused(PaymentRefusal::NotFound))?;
            let (_, plan) = checkout_rows(&sql, &who.caller, task_id, current)?;
            only_keys(&body, crate::closed_bodies::START_TASK_CHECKOUT)?;
            if !self.payer_approved(&plan.payer).await? {
                return Err(refused(PaymentRefusal::PayerNotApproved));
            }
            if self.agent_payee_departed(&plan).await?
                || self.payee_standing(&plan.payee).await?.is_none()
            {
                return Err(refused(PaymentRefusal::PayeeNotReady));
            }
            (String::new(), Checked::of(&plan))
        } else {
            self.checkout_checks(&sql, who, task_id, version, &body)
                .await?
        };
        let (account, checked) = account;
        // 3. The commit, the rows checked again in its transaction. A retry with the same key answers what it committed.
        let task = task_id.to_string();
        let held_account = account.clone();
        self.command(
            identity,
            key,
            hash,
            stops_when_archived,
            test_fail,
            move |sql, who, now| {
                open_checkout(
                    sql,
                    &who.caller,
                    &task,
                    version,
                    &held_account,
                    &checked,
                    now,
                )
            },
        )?;
        // 4. Stripe: the session on the record, read back, or the attempt's session, made.
        let row = load(&sql, task_id)?.ok_or_else(|| ApiError::internal("a checkout not kept"))?;
        if status_of(&row)? != Status::CheckoutOpen {
            return Err(refused(PaymentRefusal::Locked));
        }
        let payment = text(&row["id"]).unwrap_or_default();
        let stripe = self
            .stripe()
            .ok_or_else(payments_off)?
            .for_payment(&payment);
        let (url, expires_at) = match text(&row["checkout_session_id"]) {
            Some(session) => {
                let answer = stripe
                    .read(ReadKind::CheckoutSession, &session)
                    .await
                    .map_err(unavailable)?;
                // A session that isn't open any more is the alarm's to read and move; the payer tries again after.
                let url = answer["url"]
                    .as_str()
                    .filter(|url| policy::checkout_url_ok(url));
                match (
                    answer["status"].as_str(),
                    url,
                    answer["expires_at"].as_i64(),
                ) {
                    (Some("open"), Some(url), Some(at)) => (url.to_string(), at),
                    _ => {
                        self.mark_due_now(&payment).await?;
                        return Err(refused(PaymentRefusal::Locked));
                    }
                }
            }
            None => {
                let room = self.room_id()?;
                let (made, attempt) = self
                    .make_attempt_session(&stripe, &payment, &room, task_id)
                    .await?;
                // The session is indexed before the room holds it, so its nudges can always find the room.
                index(&self.env, &made.0, "checkout_session", &room, task_id).await?;
                let (store, session) = (sql.clone(), made.0.clone());
                let pay = payment.clone();
                let stored = Rc::new(RefCell::new(false));
                let slot = stored.clone();
                transaction_sync(&self.state, move || {
                    *slot.borrow_mut() = record_session(&store, &pay, attempt, &session, now())?;
                    Ok(())
                })?;
                // The URL goes back only if the record holds this very session (PR 955's review, M1). Otherwise the record
                // moved on while Stripe answered, and the session it made is expired, so nobody can pay what no record
                // holds.
                let held = load(&sql, task_id)?
                    .and_then(|r| text(&r["checkout_session_id"]))
                    .is_some_and(|held| held == made.0);
                if !*stored.borrow() && !held {
                    self.expire_orphan(&stripe, &payment, attempt, &made.0)
                        .await;
                    return Err(refused(PaymentRefusal::Locked));
                }
                self.arm(false, false).await?;
                (made.1, made.2)
            }
        };
        let row = load(&sql, task_id)?.ok_or_else(|| ApiError::internal("a checkout not kept"))?;
        Ok(
            json!({ "url": url, "expires_at": expires_at.saturating_mul(1000), "payment": record_json(&row) }),
        )
    }

    /// `startTaskCheckout`'s checks, in order, before anything is committed or sent to Stripe: the room's rows, then the
    /// payer's flag, the payee's standing and the pilot's limits from their own objects. Answers the payee's account.
    async fn checkout_checks(
        &self,
        sql: &SqlStorage,
        who: &Participant,
        task_id: &str,
        version: i64,
        body: &Value,
    ) -> R<(String, Checked)> {
        let (_, plan) = checkout_rows(sql, &who.caller, task_id, version)?;
        // Only the payer the rows let through is told about the body's fields, and before Stripe, the payee's index or the
        // ledger is asked anything.
        only_keys(body, crate::closed_bodies::START_TASK_CHECKOUT)?;
        let payer_approved = self.payer_approved(&plan.payer).await?;
        // For a task offered to an agent, its controlling person must still be in the agent's organization (slice P5b).
        let account = if payer_approved && !self.agent_payee_departed(&plan).await? {
            self.payee_standing(&plan.payee).await?
        } else {
            None
        };
        let within_limits = if payer_approved && account.is_some() {
            let ledger = ledger_name(sql)?;
            let room = self.room_id()?;
            // The payee's own index of their paid work (slice P9b), before anything is reserved or committed: a row for a
            // checkout that then isn't committed names a record whose payee isn't them, which their read leaves out.
            self.index_paid_work(&plan.payee, &plan.payment, &room, task_id)
                .await?;
            // Numbered in the record's order (slice P8b), so a close still owed from an earlier attempt can't land after it.
            let seq = next_ledger_seq(sql, &plan.payment)?;
            payment_ledger::call(
                &self.env,
                &ledger,
                payment_ledger::RESERVE,
                &json!({ "payment_id": plan.payment, "workspace_id": room, "payer": plan.payer, "payee": plan.payee, "amount_minor": plan.amount, "seq": seq }),
            )
            .await?["reserved"]
                .as_bool()
                == Some(true)
        } else {
            false
        };
        decide_standing(Standing {
            payer_approved,
            payee_ready: account.is_some(),
            within_limits,
        })
        .map_err(refused)?;
        Ok((account.unwrap_or_default(), Checked::of(&plan)))
    }

    /// Makes the record's Checkout Session under its current attempt, answering the session and the attempt that made it.
    /// Each create is counted as sent, in its own transaction, before it's sent, so a call cut off by a deploy still counts.
    /// A definite refusal (`create_refused`) is counted too, and once every create sent under the attempt was refused the
    /// attempt moves on, so the payer's next checkout asks under a new idempotency key (P10's staging run: a key Stripe
    /// refused once answers `idempotency_error` for ever after a deploy changes the request). An unknown outcome moves
    /// nothing: the same key is asked again, so Stripe answers the session it may have made, and a funding never has two.
    /// After an `idempotency_error` that moved the attempt on, the new attempt is asked once at once, so a record held by
    /// one is unstuck by a single checkout.
    async fn make_attempt_session(
        &self,
        stripe: &Stripe,
        payment: &str,
        room: &str,
        task_id: &str,
    ) -> R<((String, String, i64), i64)> {
        let sql = self.state.storage().sql();
        let mut asked_again = false;
        loop {
            let row =
                load(&sql, task_id)?.ok_or_else(|| ApiError::internal("a checkout not kept"))?;
            let attempt = int(&row["checkout_attempt"]).max(1);
            let (store, pay) = (sql.clone(), payment.to_string());
            let counted = Rc::new(RefCell::new(false));
            let slot = counted.clone();
            transaction_sync(&self.state, move || {
                *slot.borrow_mut() = count_sent(&store, &pay, attempt)?;
                Ok(())
            })?;
            // The record moved on since its commit: nothing is sent for it.
            if !*counted.borrow() {
                return Err(refused(PaymentRefusal::Locked));
            }
            let failure = match self
                .make_session(stripe, &row, room, task_id, attempt)
                .await?
            {
                Ok(made) => return Ok((made, attempt)),
                Err(failure) => failure,
            };
            let definite = match failure {
                Failure::Status(status) | Failure::Idempotency(status) => create_refused(status),
                _ => false,
            };
            let moved_on = if definite {
                let (store, pay) = (sql.clone(), payment.to_string());
                let moved = Rc::new(RefCell::new(false));
                let slot = moved.clone();
                transaction_sync(&self.state, move || {
                    *slot.borrow_mut() = count_refused(&store, &pay, attempt)?;
                    Ok(())
                })?;
                let moved_on = *moved.borrow();
                moved_on
            } else {
                false
            };
            console_log!(
                "{}",
                json!({ "at": "payments.checkout_create_failed", "payment": payment, "attempt": attempt,
                    "failure": failure.code(), "definite": definite, "moved_on": moved_on })
            );
            if moved_on && !asked_again && matches!(failure, Failure::Idempotency(_)) {
                asked_again = true;
                continue;
            }
            return Err(unavailable(failure));
        }
    }

    /// Makes the attempt's Checkout Session: card for $1,000 or less, ACH Direct Debit over it. The payer comes back to the
    /// task's page either way; coming back proves nothing.
    async fn make_session(
        &self,
        stripe: &Stripe,
        row: &Value,
        room: &str,
        task_id: &str,
        attempt: i64,
    ) -> R<std::result::Result<(String, String, i64), Failure>> {
        let payment = text(&row["id"]).unwrap_or_default();
        let amount = int(&row["amount_minor"]);
        let base = self
            .env
            .var("APP_URL")
            .map(|v| v.to_string())
            .map_err(|_| ApiError::internal("APP_URL isn't set"))?;
        let base = base.trim_end_matches('/');
        let page = format!("{base}/w/{room}/tasks/{task_id}");
        let fields = policy::checkout_session_fields(
            &payment,
            amount,
            method_for(amount).name(),
            &format!("{page}?payment=return"),
            &format!("{page}?payment=cancel"),
        )
        .ok_or_else(|| ApiError::internal("a checkout that can't be asked for"))?;
        let fields: Vec<(&str, &str)> = fields.iter().map(|(n, v)| (*n, v.as_str())).collect();
        let step = checkout_step(attempt);
        let answer = match stripe
            .write_taking(
                policy::CHECKOUT_SESSIONS_PATH,
                &fields,
                &payment,
                &step,
                |answer| {
                    policy::checkout_session_matches(
                        &Answer {
                            id: answer["id"].as_str(),
                            object: answer["object"].as_str(),
                            livemode: answer["livemode"].as_bool(),
                        },
                        answer["url"].as_str(),
                        answer["expires_at"].as_i64(),
                    )
                },
            )
            .await
        {
            Ok(answer) => answer,
            Err(failure) => return Ok(Err(failure)),
        };
        Ok(Ok((
            text(&answer["id"]).unwrap_or_default(),
            text(&answer["url"]).unwrap_or_default(),
            answer["expires_at"].as_i64().unwrap_or_default(),
        )))
    }

    /// Expires a session no record holds, keyed by the record and its attempt. A failure is logged by IDs; the session
    /// expires on its own within Stripe's 24 hours either way, and its URL was never handed out.
    async fn expire_orphan(&self, stripe: &Stripe, payment: &str, attempt: i64, session: &str) {
        let path = format!("{}/{session}/expire", policy::CHECKOUT_SESSIONS_PATH);
        let expired = policy::is_id_of(session, "cs")
            && stripe
                .write(&path, &[], payment, &format!("expire_{attempt}"))
                .await
                .is_ok();
        console_log!(
            "{}",
            json!({ "at": "payments.orphan_session", "payment": payment, "expired": expired })
        );
    }

    /// Marks a record due a read now, as a nudge would.
    async fn mark_due_now(&self, payment: &str) -> R<()> {
        let (store, pay) = (self.state.storage().sql(), payment.to_string());
        transaction_sync(&self.state, move || {
            let now = now();
            exec(
                &store,
                "UPDATE task_payment SET due_read_at = MIN(COALESCE(due_read_at, ?), ?) WHERE id = ?",
                vec![now.into(), now.into(), pay.as_str().into()],
            )
        })?;
        self.arm(false, false).await
    }
}

/// Counts one Checkout Session create as sent under `attempt` (step 112), if the record is still `checkout_open` on that
/// attempt with no session, answering whether it did. A row of an earlier attempt is replaced.
fn count_sent(sql: &SqlStorage, payment: &str, attempt: i64) -> R<bool> {
    if !on_attempt(sql, payment, attempt)? {
        return Ok(false);
    }
    exec(
        sql,
        "INSERT INTO task_payment_checkout_call (payment_id, attempt, sent, refused) VALUES (?, ?, 1, 0)
           ON CONFLICT (payment_id) DO UPDATE SET
             sent = CASE WHEN attempt = excluded.attempt THEN sent + 1 ELSE 1 END,
             refused = CASE WHEN attempt = excluded.attempt THEN refused ELSE 0 END,
             attempt = excluded.attempt",
        vec![payment.into(), attempt.into()],
    )?;
    Ok(true)
}

/// Counts one create under `attempt` as definitely refused, and, once every create sent under it was, moves the record on
/// to the next attempt with nothing sent under it, answering whether it did. Only while the record is still `checkout_open`
/// on that attempt with no session. The record's version is left alone: the payer's next checkout names the same one.
fn count_refused(sql: &SqlStorage, payment: &str, attempt: i64) -> R<bool> {
    exec(
        sql,
        "UPDATE task_payment_checkout_call SET refused = refused + 1 WHERE payment_id = ? AND attempt = ? AND refused < sent",
        vec![payment.into(), attempt.into()],
    )?;
    let call = rows(
        sql,
        "SELECT sent, refused FROM task_payment_checkout_call WHERE payment_id = ? AND attempt = ?",
        vec![payment.into(), attempt.into()],
    )?;
    let Some(call) = call.first() else {
        return Ok(false);
    };
    if !attempt_moves_on(int(&call["sent"]), int(&call["refused"]))
        || !on_attempt(sql, payment, attempt)?
    {
        return Ok(false);
    }
    exec(
        sql,
        "UPDATE task_payment_funding SET checkout_attempt = ? WHERE payment_id = ?",
        vec![(attempt + 1).into(), payment.into()],
    )?;
    exec(
        sql,
        "UPDATE task_payment_checkout_call SET attempt = ?, sent = 0, refused = 0 WHERE payment_id = ?",
        vec![(attempt + 1).into(), payment.into()],
    )?;
    Ok(true)
}

/// Whether the record is `checkout_open` on `attempt`, with no session.
fn on_attempt(sql: &SqlStorage, payment: &str, attempt: i64) -> R<bool> {
    let held = rows(
        sql,
        "SELECT p.status, p.checkout_session_id, COALESCE(f.checkout_attempt, 0) AS attempt FROM task_payment p
           LEFT JOIN task_payment_funding f ON f.payment_id = p.id WHERE p.id = ?",
        vec![payment.into()],
    )?;
    Ok(held.first().is_some_and(|held| {
        held["status"].as_str() == Some("checkout_open")
            && !held["checkout_session_id"].is_string()
            && int(&held["attempt"]).max(1) == attempt
    }))
}

/// Keeps a made session on the record, if the record is still on the attempt that made it and holds none, answering whether
/// it did, and makes the
/// record due a read within the hour: the reconciliation that catches a lost delivery.
fn record_session(
    sql: &SqlStorage,
    payment: &str,
    attempt: i64,
    session: &str,
    now: i64,
) -> R<bool> {
    let held = rows(
        sql,
        "SELECT p.status, p.checkout_session_id, COALESCE(f.checkout_attempt, 0) AS attempt FROM task_payment p
           LEFT JOIN task_payment_funding f ON f.payment_id = p.id WHERE p.id = ?",
        vec![payment.into()],
    )?;
    let Some(held) = held.first() else {
        return Ok(false);
    };
    if held["status"].as_str() != Some("checkout_open")
        || held["checkout_session_id"].is_string()
        || int(&held["attempt"]) != attempt
    {
        return Ok(false);
    }
    exec(
        sql,
        "UPDATE task_payment SET checkout_session_id = ?, due_read_at = MIN(COALESCE(due_read_at, ?), ?) WHERE id = ?",
        vec![
            session.into(),
            (now + OPEN_RECHECK_MS).into(),
            (now + OPEN_RECHECK_MS).into(),
            payment.into(),
        ],
    )?;
    Ok(true)
}

/// One row of `stripe_object_index`, routing a nudge for `object` to this room's task. Written once; a second write of
/// the same object is the same row.
pub(super) async fn index(env: &Env, object: &str, kind: &str, room: &str, task: &str) -> R<()> {
    env.d1("DB")?
        .prepare("INSERT OR IGNORE INTO stripe_object_index (object_id, kind, workspace_id, task_id, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(&[
            object.into(),
            kind.into(),
            room.into(),
            task.into(),
            (now() as f64).into(),
        ])?
        .run()
        .await?;
    Ok(())
}

/// Stripe didn't give a usable answer. Never Stripe's text.
pub(super) fn unavailable(_: Failure) -> ApiError {
    ApiError::api(502, "provider_unavailable")
}
