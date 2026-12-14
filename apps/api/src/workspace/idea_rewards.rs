//! A room's idea rewards (issue 919 phase 2; docs/spec/IDEAS.md sections 7.3 to 7.6; the owner's Q1 to Q7 of 2026-12-04):
//! funded rounds and each idea's reward, behind `IDEA_REWARDS` and `PAID_TASKS`, in Stripe's test mode only. Only people
//! are paid (decision 282), and an agent's idea is never rewarded. The room steps `idea_rewards` (120, slice R3) and
//! `idea_round_upkeep` (123, slice R6) make the tables; `crates/core` and `crates/policy` decide each move.
//!
//! **Built here (slice R6, first half): rounds.** `openIdeaRound`, `closeIdeaRound`, `getIdeaRewards` and
//! `getIdeaRewardOffer`, people only by kind first (`person_only`), then the test-key guard (`rewards_off`), then who
//! (`podster_policy::idea_rewards`), then core's decision. Each round's lifecycle runs on the room's alarm, only while the
//! key is a test key, through `payments::payment_read_upkeep`:
//!
//! - **Open.** Every check passes before anything is sent to Stripe: the room's rows (`decide_open`), the owner's
//!   `paid_tasks_payer` from their own object, then the round's whole budget reserved in the pilot's ledger (slice R4),
//!   under a round ID the room wrote down first (`idea_round_upkeep`), so a reserve whose round is never committed is
//!   found and settled back to 0 ten minutes on. Then the command's transaction checks the rows again and commits
//!   `checkout_open`, with `idea_round.opened`, and schedules its first read, so a request cut off after the commit still
//!   leaves a round the alarm makes and reads. Only then is the Checkout Session made, keyed by the round's ID
//!   (`podster:ird_…:checkout`), so a retry asks Stripe for the same session. Its URL is a bearer link: it goes back in
//!   the answer and nowhere else. A session Stripe definitely refused expires the round (`checkout_expired`) and settles
//!   its ledger count to 0; an unknown outcome is asked again under the same key by the alarm.
//! - **Funded** only on Podster's own read of the session's PaymentIntent: `succeeded` with an `amount_received` (what Stripe charged) of exactly the budget while the
//!   switches are on (`decide_funding`); an ACH debit `processing` waits; an expired session or a failed debit expires
//!   the round (`idea_round.expired`) and its ledger count goes to 0; a payment for another amount, or one that lands
//!   while rewards are off, is held for operators (`needs_review`, `idea_round.needs_review`), counted as charged
//!   (ruling 97). A round waiting is read every five minutes on its first day, then hourly, and at once on a Stripe nudge for one of its objects. A
//!   pass that errors, or leaves its round still due, backs off the same way, never running again at once.
//! - **Close**, by the owner or 30 days after funding (`decide_close`): every line not promised ends with the round and
//!   `funded − committed` is asked back as one partial refund of the round's PaymentIntent, keyed by the round's ID
//!   (`podster:ird_…:refund`), shown `requested` until Podster reads it `refunded`, which settles the ledger to what the
//!   round still holds. A refund Stripe refuses is `failed`, for operators (slice R7). The create is replayed under its
//!   key only within `REFUND_REPLAY_MS` (23 hours) of the first call, while Stripe keeps the key; past that an outcome
//!   never learned is `failed` too, never sent again, so a lost answer can't make a second refund.
//! - **The ledger** is told in the room's order: each settle the room owes is numbered and kept until the ledger answers.
//! - **Rooms held.** A round open, holding money for review, or refunding, or a ledger settle still owed, keeps the room
//!   from going public or being deleted (`payments_open`, via `payments::require_none_open`).
//!
//! **Each idea's reward line** (slice R6, second half) is `idea_reward_lines`'s, moved in the idea commands' own
//! transactions.
//!
//! **Stripe's nudges** (slice R6, item 3) reach a round as they reach a task's payment: each of the round's own Stripe
//! objects, its Checkout Session, PaymentIntent, charge and refund, is written to `stripe_object_index` under the kind
//! [`crate::stripe::ROUND_KIND`], the round's ID in the index's task column, before the round keeps it, so a nudge for it
//! can always find the room. The index authorizes nothing: the room takes a nudge only for an object the named round
//! holds, and then only brings the round's next read forward (`round_due_after_nudge`). The event's body never moves
//! anything; the upkeep's own read of Stripe does, as before.
//!
//! Logs carry the round's ID and fixed codes. Never an amount, a URL, a key or anything Stripe answered. Events are ID-only.
use super::*;
use crate::principal::{idea_ledger, payment_ledger};
use crate::stripe::{Failure, Stripe};
use podster_core::idea_rewards::{
    charge_read_after_nudge, decide_close, decide_funding, decide_open, holds_room,
    next_read_after_failure, next_read_at, offer, outstanding, payment_read, refund_read,
    round_due_after_nudge, CloseReason, FundingMove, Offer, OpenFacts, RefundStatus, RewardError,
    RewardStatus, Round, RoundStatus, Sender, Switches, CURRENCY, ROUND_ID_PREFIX,
};
use podster_core::stripe_nudges::{acts_on, Outcome};
use podster_core::CoreError;
use podster_egress::stripe::{self as policy, Answer, ReadKind};
use podster_policy::idea_rewards::{
    controls_budget, may_fund, may_read_offer, person_only, sees_payout,
};

/// Erased with a deleted room's content (`room_delete::erase_if_due`), in this order, before the core tables and before
/// `ideas::ERASED`: a reward's payout search (step 128), then step 124's rows (slice R7), a reward's transfer attempt and
/// refund and a round's hold and refund retry, each naming a reward or a round by ID only, so they go first; a reward names
/// its idea and its round, so it goes next, then the round's upkeep, then the round. A room with an open round, a round
/// holding money, refunding or held, a reward not yet final or a ledger settle owed can't be deleted (`payments_open`), so
/// only final records are ever erased, as `payments::ERASED` erases a task's. People and Stripe objects by ID, amounts and
/// codes; never an idea's text.
pub(super) const ERASED: &[&str] = &[
    "idea_reward_payout_read",
    "idea_reward_transfer",
    "idea_reward_refund",
    "idea_round_hold",
    "idea_round_refund_retry",
    "idea_reward",
    "idea_round_upkeep",
    "idea_round",
];

const OPENED: &str = "idea_round.opened";
const FUNDED: &str = "idea_round.funded";
const EXPIRED: &str = "idea_round.expired";
const NEEDS_REVIEW: &str = "idea_round.needs_review";
const CLOSED: &str = "idea_round.closed";
/// The actor of what a read of Stripe or the 30-day close did: Podster itself, never a person.
const PODSTER: &str = "podster";
/// How long a round ID written down before its reserve may go without its round before the room settles it back to 0.
const ORPHAN_MS: i64 = 10 * 60 * 1000;
/// Rounds read, and owed settles sent, in one alarm pass.
const PER_PASS: i64 = 5;
/// What Stripe may have charged that a round can record (`idea_round.received_minor`'s bound).
const MAX_RECEIVED_MINOR: i64 = 100_000_000;
/// After a call to the ledger or Stripe that didn't answer.
const RETRY_MS: i64 = podster_core::stripe_nudges::READ_RETRY_MS;

pub(super) fn refused(error: RewardError) -> ApiError {
    ApiError::api(error.status(), error.code())
}

/// Every reward route refuses an agent first, before anything about the request is asked.
fn require_person(caller: &Caller) -> R<()> {
    if person_only(caller) {
        Ok(())
    } else {
        Err(ApiError::api(403, "person_only"))
    }
}

pub(super) fn now() -> i64 {
    Date::now().as_millis() as i64
}

pub(super) fn round_row(sql: &SqlStorage, id: &str) -> R<Option<Value>> {
    Ok(rows(
        sql,
        "SELECT r.*, u.due_read_at, COALESCE(u.read_failures, 0) AS read_failures FROM idea_round r
           LEFT JOIN idea_round_upkeep u ON u.round_id = r.id WHERE r.id = ?",
        vec![id.into()],
    )?
    .into_iter()
    .next())
}

/// The room's open round, `checkout_open` or `funded`; at most one exists.
fn open_round_row(sql: &SqlStorage) -> R<Option<Value>> {
    Ok(rows(
        sql,
        "SELECT * FROM idea_round WHERE status IN ('checkout_open', 'funded')",
        vec![],
    )?
    .into_iter()
    .next())
}

pub(super) fn status_of(row: &Value) -> R<RoundStatus> {
    row["status"]
        .as_str()
        .and_then(RoundStatus::from_name)
        .ok_or_else(|| ApiError::internal("a round in a state core never writes"))
}

pub(super) fn refund_status_of(row: &Value) -> Option<RefundStatus> {
    row["refund_status"]
        .as_str()
        .and_then(RefundStatus::from_name)
}

pub(super) fn round_of(row: &Value) -> R<Round> {
    Ok(Round {
        status: status_of(row)?,
        base_minor: int(&row["base_minor"]),
        budget_minor: int(&row["budget_minor"]),
        funded_minor: int(&row["funded_minor"]),
        committed_minor: int(&row["committed_minor"]),
        reserved_minor: int(&row["reserved_minor"]),
        received_minor: int(&row["received_minor"]),
        closes_at: row["closes_at"].as_i64(),
    })
}

/// What a round still counts in the pilot's ledger by its record (`podster_core::idea_rewards::outstanding`): what left
/// its charge is what was transferred to payees (slice R7) and what Stripe confirmed refunded of its rewards to the funder
/// after review, beside the round's own refund.
pub(super) fn counted(sql: &SqlStorage, row: &Value) -> R<i64> {
    let left = rows(
        sql,
        "SELECT COALESCE(SUM(final_minor), 0) AS n FROM idea_reward WHERE round_id = ? AND line_state = 'promised'
           AND (transferred_at IS NOT NULL OR refund_status = 'refunded')",
        vec![row["id"].as_str().unwrap_or_default().into()],
    )?
    .first()
    .map_or(0, |r| int(&r["n"]));
    Ok(outstanding(
        &round_of(row)?,
        refund_status_of(row),
        int(&row["refund_minor"]),
        left,
    ))
}

/// A round as the contract's `IdeaRound`: never a Stripe ID or a URL. `available_minor` is decided here, never sent.
pub(super) fn round_json(row: &Value) -> R<Value> {
    let round = round_of(row)?;
    Ok(json!({
        "id": row["id"],
        "status": round.status.name(),
        "version": int(&row["version"]),
        "funder_id": row["funder_id"],
        "base_minor": round.base_minor,
        "budget_minor": round.budget_minor,
        "currency": CURRENCY,
        "fee_minor": 0,
        "payment_method": row["payment_method"],
        "funded_minor": round.funded_minor,
        "committed_minor": round.committed_minor,
        "reserved_minor": round.reserved_minor,
        "available_minor": round.available(),
        "opened_at": int(&row["opened_at"]),
        "funded_at": row["funded_at"],
        "closes_at": row["closes_at"],
        "closed_at": row["closed_at"],
        "close_reason": row["close_reason"],
        "refund_minor": int(&row["refund_minor"]),
        "refund_status": row["refund_status"],
        "failure_code": row["failure_code"],
    }))
}

/// A promised reward as the contract's `IdeaReward`, as this reader sees it (ruling 92, amended by 97). A reader outside
/// ruling 92's list learns nothing that moves with the payout: no `version` and no release time, and the transfer's time
/// only once they're shown `transferred`, so neither a payee's readiness nor an operator's confirm reaches them.
pub(super) fn reward_json(row: &Value, sees: bool) -> Value {
    let status = row["status"]
        .as_str()
        .and_then(RewardStatus::from_name)
        .unwrap_or(RewardStatus::Committed);
    let payout = podster_core::idea_rewards::Payout {
        status,
        transferred: row["transferred_at"].is_i64(),
        payee_ready_by: row["payee_ready_by"].as_i64(),
        review_reason: row["review_reason"].as_str(),
        payout_status: row["payout_status"].as_str(),
        refund_status: row["refund_status"].as_str(),
    };
    let view = podster_core::idea_rewards::view(&payout, sees);
    json!({
        "id": row["id"],
        "idea_id": row["idea_id"],
        "idea_key": row["idea_key"],
        "round_id": row["round_id"],
        "payee_id": row["payee_person_id"],
        "status": view.status,
        "version": if sees { json!(int(&row["version"])) } else { Value::Null },
        "shown_minor": row["shown_minor"],
        "final_minor": row["final_minor"],
        "currency": CURRENCY,
        "committed_by": row["committed_by"],
        "committed_at": row["committed_at"],
        "payee_ready_by": view.payee_ready_by,
        "release_confirmed_at": if sees { row["release_confirmed_at"].clone() } else { Value::Null },
        "transferred_at": if sees || view.status == "transferred" { row["transferred_at"].clone() } else { Value::Null },
        "payout_status": view.payout_status,
        "review_reason": view.review_reason,
        "refund_status": view.refund_status,
    })
}

fn ideas_on(sql: &SqlStorage) -> R<bool> {
    Ok(rows(sql, "SELECT enabled FROM idea_settings", vec![])?
        .first()
        .is_some_and(|row| int(&row["enabled"]) == 1))
}

pub(super) fn room_id(sql: &SqlStorage) -> R<String> {
    rows(sql, "SELECT id FROM workspace", vec![])?
        .first()
        .and_then(|r| text(&r["id"]))
        .ok_or_else(ApiError::workspace_not_found)
}

/// A round's event: IDs only, no amount, its subject the funder, so only the owner, human admins and the funder see it
/// (`podster_policy::idea_rewards::sees_reward_event`), delivered to the funder when they're still here and didn't act.
pub(super) fn event(sql: &SqlStorage, kind: &str, actor: &str, funder: &str, now: i64) -> R<()> {
    let to: Vec<String> = if funder != actor && participant(sql, funder)?.is_some() {
        vec![funder.to_string()]
    } else {
        vec![]
    };
    store::record_event_with_id(
        sql,
        kind,
        actor,
        Some(funder),
        None,
        &Transition::NONE,
        to,
        now,
    )?;
    Ok(())
}

/// Owes the ledger a settle of the round to `minor`, numbered next in the round's order, in the caller's transaction.
pub(super) fn owe_settle(sql: &SqlStorage, round: &str, minor: i64, now: i64) -> R<()> {
    exec(
        sql,
        "UPDATE idea_round_upkeep SET ledger_seq = ledger_seq + 1, owed_seq = ledger_seq + 1, owed_minor = ?, owed_at = ?
           WHERE round_id = ?",
        vec![minor.into(), now.into(), round.into()],
    )
}

pub(super) fn set_due(sql: &SqlStorage, round: &str, due: Option<i64>, failures: i64) -> R<()> {
    exec(
        sql,
        "UPDATE idea_round_upkeep SET due_read_at = ?, read_failures = ? WHERE round_id = ?",
        vec![due.map_or(V::Null, V::from), failures.into(), round.into()],
    )
}

/// Schedules a round's next read after a pass that began when it was due at `seen`, only if no Stripe nudge moved that due
/// time while the pass ran (`podster_core::stripe_nudges::read_settles`, as a task's payment does): one that did keeps the
/// round due, so whatever it said is read on the next pass rather than lost behind this one's schedule.
pub(super) fn set_due_after_read(
    sql: &SqlStorage,
    round: &str,
    seen: Option<i64>,
    due: Option<i64>,
    failures: i64,
) -> R<()> {
    let current = rows(
        sql,
        "SELECT due_read_at FROM idea_round_upkeep WHERE round_id = ?",
        vec![round.into()],
    )?
    .first()
    .and_then(|r| r["due_read_at"].as_i64());
    if due_as_read(current, seen) {
        set_due(sql, round, due, failures)?;
    }
    Ok(())
}

/// Whether a round's due time is still `seen`, the one its pass found when it began: no Stripe nudge moved it while the
/// pass read Stripe (`podster_core::stripe_nudges::read_settles`, as a task's payment settles only then). A nudge always
/// moves an already-due round's time (`round_due_after_nudge`), so a read that's lost this is older than what Stripe
/// said since: the pass writes nothing from it, and the round stays due for the next pass to read again.
pub(super) fn due_as_read(current: Option<i64>, seen: Option<i64>) -> bool {
    match seen {
        Some(seen) => podster_core::stripe_nudges::read_settles(current, seen),
        None => current.is_none(),
    }
}

/// After a pass at `started`: a round still due at or before then (the pass errored, or moved nothing) is read again after
/// `next_read_after_failure`, counting the failure.
pub(super) fn back_off_if_still_due(sql: &SqlStorage, round: &str, started: i64) -> R<()> {
    keep_owed_charge_read(sql, round)?;
    let Some(row) = rows(
        sql,
        "SELECT read_failures FROM idea_round_upkeep WHERE round_id = ? AND due_read_at IS NOT NULL AND due_read_at <= ?",
        vec![round.into(), started.into()],
    )?
    .into_iter()
    .next() else {
        return Ok(());
    };
    let failures = int(&row["read_failures"]) + 1;
    set_due(
        sql,
        round,
        Some(next_read_after_failure(failures, now())),
        failures,
    )?;
    Ok(())
}

/// After a pass: a round left with no read scheduled while a read of its charge is still owed (a nudge about a dispute or a
/// refund landed while the pass settled it, slice R7) is read again on the next pass.
fn keep_owed_charge_read(sql: &SqlStorage, round: &str) -> R<()> {
    exec(
        sql,
        "UPDATE idea_round_upkeep SET due_read_at = ? WHERE round_id = ? AND due_read_at IS NULL
           AND EXISTS (SELECT 1 FROM idea_round_hold h WHERE h.round_id = ? AND h.read_owed = 1)",
        vec![(now() + 1).into(), round.into(), round.into()],
    )
}

/// Whether the round's refund create was never sent under its current key: only then is the charge read again first.
fn refund_never_called(sql: &SqlStorage, round: &str) -> R<bool> {
    Ok(rows(
        sql,
        "SELECT refund_first_called_at FROM idea_round_upkeep WHERE round_id = ?",
        vec![round.into()],
    )?
    .first()
    .is_none_or(|r| r["refund_first_called_at"].is_null()))
}

/// Whether the round's refund create may be sent (again) under its key now: the time of the first call is kept, in the
/// same transaction, before the first is sent, and none is sent past `REFUND_REPLAY_MS` from it.
pub(super) fn refund_call_allowed(sql: &SqlStorage, round: &str, at: i64) -> R<bool> {
    exec(
        sql,
        "UPDATE idea_round_upkeep SET refund_first_called_at = COALESCE(refund_first_called_at, ?) WHERE round_id = ?",
        vec![at.into(), round.into()],
    )?;
    let first = rows(
        sql,
        "SELECT refund_first_called_at FROM idea_round_upkeep WHERE round_id = ?",
        vec![round.into()],
    )?
    .first()
    .and_then(|r| r["refund_first_called_at"].as_i64());
    Ok(podster_core::idea_rewards::refund_replay_allowed(first, at))
}

/// Whether the room's idea rewards keep it from going public or being deleted (`payments_open`, IDEAS.md section 10;
/// ruling 97): a round open, holding money for review or refunding (`holds_room`), a promised reward not yet `paid_out`
/// or refunded, or refunded but not yet confirmed (slice R7), a round's charge held or owed a read (slice R7), a ledger
/// settle owed, or a round ID written down whose round is still settling.
pub(super) fn require_none_open(sql: &SqlStorage) -> R<()> {
    let rounds = rows(
        sql,
        "SELECT status, refund_status FROM idea_round
           WHERE status IN ('checkout_open', 'funded', 'needs_review') OR refund_status IN ('requested', 'failed')",
        vec![],
    )?;
    let held = rounds.iter().any(|row| {
        row["status"]
            .as_str()
            .and_then(RoundStatus::from_name)
            .is_some_and(|status| holds_room(status, refund_status_of(row)))
    });
    // A reward refunded to the funder holds the room until Stripe confirmed it (slice R7), and a round whose charge is held
    // for a dispute or a refund made outside Podster holds it until a read shows nothing held.
    let owed = !rows(
        sql,
        "SELECT 1 FROM idea_reward WHERE line_state = 'promised'
           AND (status NOT IN ('paid_out', 'refunded') OR refund_status IN ('requested', 'failed'))
         UNION ALL SELECT 1 FROM idea_round_hold WHERE reason IS NOT NULL OR read_owed = 1
         UNION ALL SELECT 1 FROM idea_round_upkeep u WHERE u.owed_seq IS NOT NULL
           OR NOT EXISTS (SELECT 1 FROM idea_round r WHERE r.id = u.round_id) LIMIT 1",
        vec![],
    )?
    .is_empty();
    if held || owed {
        Err(ApiError::api(409, "payments_open"))
    } else {
        Ok(())
    }
}

/// A Stripe nudge the API routed to a round here, by `stripe_object_index` (slice R6, item 3), in the caller's transaction.
/// It's taken only for an object the named round holds as its own, or the refund of one of its rewards (slice R7), and of
/// an event type the room acts on. It only brings work forward: the round's next read (`round_due_after_nudge`), a read of
/// its charge for an event about a dispute or a refund on a round that took money (`charge_read_after_nudge`, slice R7),
/// or a reward refund's next read. The upkeep's own read of Stripe moves anything. Answers what it did, for the log.
pub(super) fn mark_round_due(
    sql: &SqlStorage,
    body: &Value,
    switches: Switches,
    now: i64,
) -> R<Outcome> {
    let (Some(event_type), Some(object), Some(round)) = (
        body["event_type"].as_str(),
        body["object_id"].as_str(),
        body["round_id"].as_str(),
    ) else {
        return Err(ApiError::invalid_argument());
    };
    if !acts_on(event_type) {
        return Ok(Outcome::EventNotUsed);
    }
    let Some(row) = rows(
        sql,
        "SELECT r.status, r.refund_status, r.charge_id, u.due_read_at, u.read_failures,
           (COALESCE(r.checkout_session_id = ?, 0) OR COALESCE(r.payment_intent_id = ?, 0) OR COALESCE(r.charge_id = ?, 0)
             OR COALESCE(r.refund_id = ?, 0)) AS own
           FROM idea_round r JOIN idea_round_upkeep u ON u.round_id = r.id WHERE r.id = ?",
        vec![
            object.into(),
            object.into(),
            object.into(),
            object.into(),
            round.into(),
        ],
    )?
    .into_iter()
    .next() else {
        return Ok(Outcome::NoRecord);
    };
    // A reward refund of this round's (slice R7): read again now, unless it's backing off.
    let reward_refund = rows(
        sql,
        "SELECT w.id, w.refund_status, f.due_read_at, f.read_failures FROM idea_reward w
           JOIN idea_reward_refund f ON f.reward_id = w.id WHERE w.round_id = ? AND w.refund_id = ?",
        vec![round.into(), object.into()],
    )?
    .into_iter()
    .next();
    if int(&row["own"]) != 1 && reward_refund.is_none() {
        return Ok(Outcome::NoRecord);
    }
    let status = status_of(&row)?;
    let mut marked = false;
    if let Some(refund) = &reward_refund {
        if let Some(due) = round_due_after_nudge(
            RoundStatus::Closed,
            refund["refund_status"]
                .as_str()
                .and_then(RefundStatus::from_name),
            refund["due_read_at"].as_i64(),
            int(&refund["read_failures"]) > 0,
            false,
            switches,
            now,
        ) {
            exec(
                sql,
                "UPDATE idea_reward_refund SET due_read_at = ? WHERE reward_id = ?",
                vec![due.into(), refund["id"].as_str().unwrap_or_default().into()],
            )?;
            marked = true;
        }
    }
    let charge_owed =
        charge_read_after_nudge(status, row["charge_id"].is_string(), event_type, switches);
    if charge_owed {
        exec(
            sql,
            "INSERT INTO idea_round_hold (round_id, read_owed, updated_at) VALUES (?, 1, ?)
               ON CONFLICT (round_id) DO UPDATE SET read_owed = 1, updated_at = excluded.updated_at",
            vec![round.into(), now.into()],
        )?;
    }
    if let Some(due) = round_due_after_nudge(
        status,
        refund_status_of(&row),
        row["due_read_at"].as_i64(),
        int(&row["read_failures"]) > 0,
        charge_owed,
        switches,
        now,
    ) {
        exec(
            sql,
            "UPDATE idea_round_upkeep SET due_read_at = ? WHERE round_id = ?",
            vec![due.into(), round.into()],
        )?;
        marked = true;
    }
    Ok(if marked {
        Outcome::MarkedDue
    } else {
        Outcome::NothingToRead
    })
}

/// When the room next has round work due: a read, a 30-day close or a refund, an owed ledger settle, a round ID whose
/// round never came, a reward refund's read, a reward waiting for its payee reaching its 60 days (slice R7), or a transferred
/// reward's payout search ("Paid out"). `None`
/// when nothing is.
pub(super) fn next_due(sql: &SqlStorage) -> R<Option<i64>> {
    let rounds = rows(
        sql,
        "SELECT min(due) AS due FROM (
           SELECT min(due_read_at) AS due FROM idea_round_upkeep WHERE due_read_at IS NOT NULL
           UNION ALL SELECT min(owed_at) FROM idea_round_upkeep WHERE owed_at IS NOT NULL
           UNION ALL SELECT min(u.created_at) + ? FROM idea_round_upkeep u
             WHERE u.owed_seq IS NULL AND NOT EXISTS (SELECT 1 FROM idea_round r WHERE r.id = u.round_id)
           UNION ALL SELECT min(due_read_at) FROM idea_reward_refund WHERE due_read_at IS NOT NULL
           UNION ALL SELECT min(payee_ready_by) FROM idea_reward WHERE status = 'awaiting_payee')",
        vec![ORPHAN_MS.into()],
    )?
    .first()
    .and_then(|row| row["due"].as_i64());
    // A transferred reward's payout search ("Paid out", section 11.11), apart: a compound SELECT takes at most five terms.
    let payouts = rows(
        sql,
        "SELECT min(due_read_at) AS due FROM idea_reward_payout_read WHERE due_read_at IS NOT NULL",
        vec![],
    )?
    .first()
    .and_then(|row| row["due"].as_i64());
    Ok(rounds.into_iter().chain(payouts).min())
}

/// `getIdeaRewards`: the owner's Rewards for ideas page.
pub(super) fn read_rewards(sql: &SqlStorage, caller: &Caller, switches: Switches) -> R<Value> {
    require_person(caller)?;
    switches.check_test_key().map_err(refused)?;
    if !may_fund(caller) {
        return Err(ApiError::not_allowed());
    }
    let round = open_round_row(sql)?;
    let mut ended: Vec<Value> = Vec::new();
    let found = rows(
        sql,
        "SELECT * FROM idea_round WHERE status IN ('closed', 'expired', 'needs_review')
           AND (refund_status IN ('requested', 'failed') OR (status = 'needs_review' AND refund_status IS NULL)
             OR id = (SELECT id FROM idea_round WHERE status IN ('closed', 'expired', 'needs_review')
                        ORDER BY updated_at DESC, id DESC LIMIT 1))
           ORDER BY updated_at DESC, id DESC",
        vec![],
    )?;
    for row in &found {
        ended.push(round_json(row)?);
    }
    let owed: Vec<Value> = rows(
        sql,
        "SELECT w.*, 'IDEA-' || printf('%04d', i.number) AS idea_key FROM idea_reward w JOIN idea i ON i.id = w.idea_id
           WHERE w.line_state = 'promised' AND w.status NOT IN ('transferred', 'paid_out', 'refunded')
           ORDER BY w.committed_at DESC, w.id DESC",
        vec![],
    )?
    .iter()
    .map(|row| {
        reward_json(
            row,
            sees_payout(caller, row["payee_person_id"].as_str().unwrap_or_default(), false),
        )
    })
    .collect();
    let archived = room_archived(sql)?;
    let can_open = switches.on()
        && round.is_none()
        && !payments::is_public(sql)?
        && ideas_on(sql)?
        && !archived;
    let can_close = round
        .as_ref()
        .is_some_and(|row| row["status"].as_str() == Some("funded"));
    Ok(json!({
        "switched_on": switches.idea_rewards && switches.paid_tasks,
        "round": round.as_ref().map(round_json).transpose()?,
        "ended_rounds": ended,
        "owed": owed,
        "can": { "open": can_open, "close": can_close },
    }))
}

/// `getIdeaRewardOffer`: what the Send idea form shows the caller about a reward now. It promises nothing.
pub(super) fn read_offer(sql: &SqlStorage, caller: &Caller, switches: Switches) -> R<Value> {
    require_person(caller)?;
    switches.check_test_key().map_err(refused)?;
    if !may_read_offer(caller) {
        return Err(ApiError::not_allowed());
    }
    let open = open_round_row(sql)?;
    let round = open.as_ref().map(round_of).transpose()?;
    let controls = controls_budget(caller);
    let sender = Sender {
        is_agent: false,
        is_owner: controls && caller.role == Role::Owner,
        is_human_admin: controls,
        is_funder: open
            .as_ref()
            .is_some_and(|row| row["funder_id"].as_str() == Some(caller.id.as_str())),
    };
    let said = offer(
        switches.idea_rewards && switches.paid_tasks,
        round.as_ref(),
        sender,
    );
    let amount = match said {
        Offer::Offered(amount) => Value::from(amount),
        _ => Value::Null,
    };
    Ok(json!({ "state": said.name(), "amount_minor": amount, "currency": CURRENCY }))
}

/// Exactly `base_minor`, `budget_minor` and `currency` (`usd`), `openIdeaRound`'s list in closed_bodies.rs, asked once
/// the caller may fund. Core checks the figures.
fn open_body(body: &Value) -> R<(i64, i64)> {
    only_keys(body, crate::closed_bodies::OPEN_IDEA_ROUND)?;
    let fields = body
        .as_object()
        .filter(|f| {
            f.contains_key("base_minor")
                && f.contains_key("budget_minor")
                && f.get("currency").and_then(Value::as_str) == Some(CURRENCY)
        })
        .ok_or_else(ApiError::invalid_argument)?;
    let base = fields["base_minor"]
        .as_i64()
        .ok_or_else(ApiError::invalid_argument)?;
    let budget = fields["budget_minor"]
        .as_i64()
        .ok_or_else(ApiError::invalid_argument)?;
    Ok((base, budget))
}

/// Exactly `version`: `allowed` is the command's list in closed_bodies.rs.
pub(super) fn version_body(body: &Value, allowed: &[&str]) -> R<i64> {
    only_keys(body, allowed)?;
    body.get("version")
        .and_then(Value::as_i64)
        .filter(|v| *v >= 1)
        .ok_or_else(ApiError::invalid_argument)
}

/// The room's facts for `decide_open`. The pilot's limit is the ledger's, asked by the reserve; here it counts nothing.
fn open_facts(
    sql: &SqlStorage,
    switches: Switches,
    payer_approved: bool,
    base: i64,
    budget: i64,
) -> R<OpenFacts> {
    Ok(OpenFacts {
        switches,
        public_room: payments::is_public(sql)?,
        ideas_on: ideas_on(sql)?,
        archived: room_archived(sql)?,
        payer_approved,
        round_open: open_round_row(sql)?.is_some(),
        pilot_outstanding_minor: 0,
        base_minor: base,
        budget_minor: budget,
    })
}

/// `openIdeaRound`'s commit: the rows checked again, then `checkout_open` under the round ID the reserve was made for, only
/// while that ID's upkeep row is still waiting for it (not settled back as an orphan).
#[allow(clippy::too_many_arguments)]
fn commit_open(
    sql: &SqlStorage,
    caller: &Caller,
    round: &str,
    base: i64,
    budget: i64,
    switches: Switches,
    now: i64,
) -> R<Value> {
    if !may_fund(caller) {
        return Err(ApiError::not_allowed());
    }
    let method = decide_open(&open_facts(sql, switches, true, base, budget)?).map_err(refused)?;
    let waiting = !rows(
        sql,
        "SELECT 1 FROM idea_round_upkeep WHERE round_id = ? AND owed_seq IS NULL AND ledger_seq = 1",
        vec![round.into()],
    )?
    .is_empty();
    if !waiting || round_row(sql, round)?.is_some() {
        return Err(ApiError::from_core(&CoreError::VersionConflict));
    }
    exec(
        sql,
        "INSERT INTO idea_round (id, funder_id, base_minor, budget_minor, currency, fee_minor, payment_method, status, version,
           opened_at, updated_at) VALUES (?, ?, ?, ?, 'usd', 0, ?, 'checkout_open', 1, ?, ?)",
        vec![
            round.into(),
            caller.id.as_str().into(),
            base.into(),
            budget.into(),
            method.name().into(),
            now.into(),
            now.into(),
        ],
    )?;
    // Read from now on, whatever becomes of this request: a round whose Checkout is never made here is made and read by
    // the alarm, so no committed round sticks in `checkout_open` unread.
    set_due(sql, round, Some(now + RETRY_MS), 0)?;
    event(sql, OPENED, &caller.id, &caller.id, now)?;
    let row = round_row(sql, round)?.ok_or_else(|| ApiError::internal("a round not kept"))?;
    round_json(&row)
}

/// A round's close, by its owner (`version` given) or the room 30 days after funding: every line not promised ends with
/// the round, and `funded − committed` is asked back as one refund, `requested` until Stripe confirms it.
fn commit_close(
    sql: &SqlStorage,
    actor: &str,
    round: &str,
    version: Option<i64>,
    reason: CloseReason,
    switches: Switches,
    now: i64,
) -> R<Value> {
    let row = round_row(sql, round)?.ok_or_else(ApiError::not_found)?;
    if version.is_some_and(|v| v != int(&row["version"])) {
        return Err(ApiError::from_core(&CoreError::VersionConflict));
    }
    let close = decide_close(&round_of(&row)?, switches).map_err(refused)?;
    let refund = close.refund_minor;
    exec(
        sql,
        "UPDATE idea_round SET status = 'closed', closed_at = ?, close_reason = ?, reserved_minor = 0, refund_minor = ?,
           refund_status = CASE WHEN ? > 0 THEN 'requested' ELSE NULL END, version = version + 1, updated_at = ? WHERE id = ?",
        vec![
            now.into(),
            reason.name().into(),
            refund.into(),
            refund.into(),
            now.into(),
            round.into(),
        ],
    )?;
    // Every line set aside or given back ends with its round, whatever the idea's state (`ends_at_close`).
    exec(
        sql,
        "UPDATE idea_reward SET line_state = 'ended_with_round', version = version + 1, updated_at = ?
           WHERE round_id = ? AND line_state IN ('set_aside', 'released')",
        vec![now.into(), round.into()],
    )?;
    // Due just after this moment, so an alarm pass that closed the round (its 30-day close) never takes its own refund
    // for a pass still due and backs it off.
    set_due(sql, round, (refund > 0).then_some(now + 1), 0)?;
    let funder = text(&row["funder_id"]).unwrap_or_default();
    event(sql, CLOSED, actor, &funder, now)?;
    let row = round_row(sql, round)?.ok_or_else(|| ApiError::internal("a round not kept"))?;
    round_json(&row)
}

/// A round whose Checkout can't be made, expired with nothing charged, and its ledger count owed back to 0.
fn expire(sql: &SqlStorage, round: &str, code: &str, now: i64) -> R<bool> {
    let Some(row) = round_row(sql, round)? else {
        return Ok(false);
    };
    if status_of(&row)? != RoundStatus::CheckoutOpen {
        return Ok(false);
    }
    exec(
        sql,
        "UPDATE idea_round SET status = 'expired', failure_code = ?, version = version + 1, updated_at = ? WHERE id = ?",
        vec![code.into(), now.into(), round.into()],
    )?;
    set_due(sql, round, None, 0)?;
    owe_settle(sql, round, 0, now)?;
    event(
        sql,
        EXPIRED,
        PODSTER,
        row["funder_id"].as_str().unwrap_or_default(),
        now,
    )?;
    Ok(true)
}

/// Keeps a session the round's create answered, if the round is still `checkout_open` with none, and schedules its read.
fn record_session(sql: &SqlStorage, round: &str, session: &str, now: i64) -> R<bool> {
    let Some(row) = round_row(sql, round)? else {
        return Ok(false);
    };
    if status_of(&row)? != RoundStatus::CheckoutOpen {
        return Ok(false);
    }
    match text(&row["checkout_session_id"]) {
        Some(held) => return Ok(held == session),
        None => exec(
            sql,
            "UPDATE idea_round SET checkout_session_id = ?, updated_at = ? WHERE id = ?",
            vec![session.into(), now.into(), round.into()],
        )?,
    }
    set_due(
        sql,
        round,
        Some(next_read_at(int(&row["opened_at"]), now)),
        0,
    )?;
    Ok(true)
}

/// What one read of a waiting round's Stripe objects found.
struct Seen {
    session: Option<String>,
    intent: Option<String>,
    intent_status: Option<String>,
    intent_amount: Option<i64>,
    charge: Option<String>,
}

/// Moves a `checkout_open` round by what a read found, if no command moved it since (`version`). Answers what moved.
fn settle_funding(
    sql: &SqlStorage,
    round: &str,
    version: i64,
    due_seen: Option<i64>,
    seen: &Seen,
    switches: Switches,
    now: i64,
) -> R<&'static str> {
    let Some(row) = round_row(sql, round)? else {
        return Ok("gone");
    };
    if int(&row["version"]) != version || status_of(&row)? != RoundStatus::CheckoutOpen {
        return Ok("moved");
    }
    // A nudge landed while this read ran: nothing is settled from it, and the round stays due as the nudge left it.
    if !due_as_read(row["due_read_at"].as_i64(), due_seen) {
        return Ok("nudged");
    }
    let read = payment_read(
        seen.session.as_deref(),
        seen.intent_status.as_deref(),
        seen.intent_amount,
    );
    let failures = int(&row["read_failures"]);
    let Some(read) = read else {
        set_due_after_read(
            sql,
            round,
            due_seen,
            Some(next_read_after_failure(failures + 1, now)),
            failures + 1,
        )?;
        return Ok("unreadable");
    };
    // What the read learned is kept, so a later read, a refund and slice R7's transfers name the round's own objects.
    exec(
        sql,
        "UPDATE idea_round SET payment_intent_id = COALESCE(payment_intent_id, ?), charge_id = COALESCE(charge_id, ?) WHERE id = ?",
        vec![
            seen.intent.clone().map_or(V::Null, V::from),
            seen.charge.clone().map_or(V::Null, V::from),
            round.into(),
        ],
    )?;
    let funder = text(&row["funder_id"]).unwrap_or_default();
    let moved = decide_funding(&round_of(&row)?, read, switches, now).map_err(refused)?;
    Ok(match moved {
        FundingMove::Wait => {
            set_due_after_read(
                sql,
                round,
                due_seen,
                Some(next_read_at(int(&row["opened_at"]), now)),
                0,
            )?;
            "wait"
        }
        FundingMove::Funded {
            funded_minor,
            closes_at,
        } => {
            exec(
                sql,
                "UPDATE idea_round SET status = 'funded', funded_minor = ?, received_minor = ?, funded_at = ?, closes_at = ?,
                   version = version + 1, updated_at = ? WHERE id = ?",
                vec![
                    funded_minor.into(),
                    funded_minor.into(),
                    now.into(),
                    closes_at.into(),
                    now.into(),
                    round.into(),
                ],
            )?;
            // Read again at the 30-day close.
            set_due_after_read(sql, round, due_seen, Some(closes_at), 0)?;
            event(sql, FUNDED, PODSTER, &funder, now)?;
            "funded"
        }
        FundingMove::Expired(code) => {
            expire(sql, round, code, now)?;
            "expired"
        }
        FundingMove::NeedsReview {
            failure_code,
            received_minor,
        } => {
            exec(
                sql,
                "UPDATE idea_round SET status = 'needs_review', failure_code = ?, received_minor = ?, version = version + 1,
                   updated_at = ? WHERE id = ?",
                vec![
                    failure_code.into(),
                    received_minor.into(),
                    now.into(),
                    round.into(),
                ],
            )?;
            set_due(sql, round, None, 0)?;
            owe_settle(sql, round, received_minor, now)?;
            event(sql, NEEDS_REVIEW, PODSTER, &funder, now)?;
            "needs_review"
        }
    })
}

/// A refund's outcome, kept on a closed round still `requested`: its ID once Stripe made it, and `refunded` or `failed`
/// once a read or the create's answer says so. Refunded settles the ledger to what the round still holds.
fn settle_refund(
    sql: &SqlStorage,
    round: &str,
    due_seen: Option<i64>,
    refund_id: Option<&str>,
    outcome: Option<RefundStatus>,
    now: i64,
) -> R<()> {
    let Some(row) = round_row(sql, round)? else {
        return Ok(());
    };
    if status_of(&row)? != RoundStatus::Closed
        || refund_status_of(&row) != Some(RefundStatus::Requested)
    {
        return Ok(());
    }
    // A refund Stripe made is kept whatever else happens, so the round never loses track of it: it's the round's own
    // object, not an outcome.
    if let Some(id) = refund_id {
        exec(
            sql,
            "UPDATE idea_round SET refund_id = COALESCE(refund_id, ?) WHERE id = ?",
            vec![id.into(), round.into()],
        )?;
    }
    // A nudge landed while this read ran: no outcome is settled from it, and the round stays due as the nudge left it.
    if !due_as_read(row["due_read_at"].as_i64(), due_seen) {
        return Ok(());
    }
    match outcome {
        Some(status @ (RefundStatus::Refunded | RefundStatus::Failed)) => {
            exec(
                sql,
                "UPDATE idea_round SET refund_status = ?, version = version + 1, updated_at = ? WHERE id = ?",
                vec![status.name().into(), now.into(), round.into()],
            )?;
            set_due(sql, round, None, 0)?;
            if status == RefundStatus::Refunded {
                let row =
                    round_row(sql, round)?.ok_or_else(|| ApiError::internal("a round not kept"))?;
                owe_settle(sql, round, counted(sql, &row)?, now)?;
            }
        }
        _ => set_due_after_read(
            sql,
            round,
            due_seen,
            Some(now + podster_core::idea_rewards::OPEN_READ_SLOW_MS),
            0,
        )?,
    }
    Ok(())
}

impl Workspace {
    /// `openIdeaRound`: every check, the reserve, the commit, then Stripe.
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn open_idea_round(
        &self,
        identity: &Identity,
        who: &Participant,
        key: Option<String>,
        hash: String,
        body: Value,
        stops_when_archived: bool,
        test_fail: bool,
    ) -> R<Value> {
        let sql = self.state.storage().sql();
        require_person(&who.caller)?;
        let switches = idea_ledger::switches(&self.env);
        switches.check_test_key().map_err(refused)?;
        if !may_fund(&who.caller) {
            return Err(ApiError::not_allowed());
        }
        let (base, budget) = open_body(&body)?;
        let replay = match &key {
            Some(key) => stored_answer(&sql, &identity.id, key, &hash, now())?.is_some(),
            None => false,
        };
        // A retry of an open that committed is answered from what it committed: nothing is reserved again.
        let round = format!("{ROUND_ID_PREFIX}{}", uuid::Uuid::new_v4().simple());
        if !replay {
            let approved = self.payer_approved(&who.caller.id).await?;
            decide_open(&open_facts(&sql, switches, approved, base, budget)?).map_err(refused)?;
            self.reserve_round(&round, budget).await?;
        }
        let held = round.clone();
        let committed = self.command(
            identity,
            key,
            hash,
            stops_when_archived,
            test_fail,
            move |sql, who, now| commit_open(sql, &who.caller, &held, base, budget, switches, now),
        );
        let answer = match committed {
            Ok(answer) => answer,
            Err(error) => {
                if !replay {
                    // Never committed: what the ledger counts for it is settled back to 0, in the room's order.
                    let (store, id) = (sql.clone(), round.clone());
                    transaction_sync(&self.state, move || {
                        if round_row(&store, &id)?.is_none() {
                            owe_settle(&store, &id, 0, now())?;
                        }
                        Ok(())
                    })?;
                    if let Err(failed) = self.settle_owed_rounds().await {
                        console_error!("idea round settle failed: {:?}", failed.code());
                    }
                }
                return Err(error);
            }
        };
        let id = text(&answer["id"]).ok_or_else(|| ApiError::internal("a round not kept"))?;
        self.round_checkout(&id).await
    }

    /// Writes the round ID down, then reserves its budget in the pilot's ledger. A refusal answers core's code.
    async fn reserve_round(&self, round: &str, budget: i64) -> R<()> {
        let sql = self.state.storage().sql();
        let ledger = payments::ledger_name(&sql)?;
        let room = room_id(&sql)?;
        let (store, id, name) = (sql.clone(), round.to_string(), ledger.clone());
        transaction_sync(&self.state, move || {
            exec(
                &store,
                "INSERT INTO idea_round_upkeep (round_id, ledger, ledger_seq, created_at) VALUES (?, ?, 1, ?)",
                vec![id.as_str().into(), name.as_str().into(), now().into()],
            )
        })?;
        let answer = payment_ledger::call(
            &self.env,
            &ledger,
            idea_ledger::RESERVE,
            &json!({ "round_id": round, "workspace_id": room, "budget_minor": budget, "seq": 1 }),
        )
        .await;
        let reason = match &answer {
            Ok(answer) if answer["reserved"].as_bool() == Some(true) => return Ok(()),
            Ok(answer) => answer["reason"].as_str().map(str::to_string),
            Err(_) => None,
        };
        // Nothing was counted for a refused reserve, so the row goes. One whose answer never came stays, and is settled
        // back to 0 as an orphan.
        if matches!(&answer, Ok(a) if a["reserved"].as_bool() == Some(false)) {
            let (store, id) = (sql.clone(), round.to_string());
            transaction_sync(&self.state, move || {
                exec(
                    &store,
                    "DELETE FROM idea_round_upkeep WHERE round_id = ?",
                    vec![id.into()],
                )
            })?;
        }
        Err(match reason.as_deref() {
            Some("rewards_off") => refused(RewardError::RewardsOff),
            Some("idea_rewards_limit") => refused(RewardError::RewardsLimit),
            Some("invalid_argument") => refused(RewardError::InvalidArgument("budget_minor")),
            _ => ApiError::api(503, "room_unavailable"),
        })
    }

    /// The round's Checkout: its session read back while open, or made under the round's own key, and its URL answered.
    async fn round_checkout(&self, round: &str) -> R<Value> {
        let sql = self.state.storage().sql();
        let row = round_row(&sql, round)?.ok_or_else(|| ApiError::internal("a round not kept"))?;
        if status_of(&row)? != RoundStatus::CheckoutOpen {
            return Err(refused(RewardError::PaymentLocked));
        }
        let stripe = self
            .stripe()
            .ok_or_else(|| refused(RewardError::RewardsOff))?;
        let (url, expires_at) = match text(&row["checkout_session_id"]) {
            Some(session) => {
                let answer = stripe
                    .read(ReadKind::CheckoutSession, &session)
                    .await
                    .map_err(payments::unavailable)?;
                let url = answer["url"]
                    .as_str()
                    .filter(|url| policy::checkout_url_ok(url));
                match (
                    answer["status"].as_str(),
                    url,
                    answer["expires_at"].as_i64(),
                ) {
                    (Some("open"), Some(url), Some(at)) => (url.to_string(), at),
                    // A session that isn't open is the alarm's to read and move.
                    _ => return Err(refused(RewardError::PaymentLocked)),
                }
            }
            None => {
                let (session, url, at) = self.make_round_session(&stripe, &row).await?;
                // Indexed before the round holds it, so its nudges can always find the room.
                self.index_round(&session, round).await?;
                let (store, id, made) = (sql.clone(), round.to_string(), session.clone());
                let kept = Rc::new(RefCell::new(false));
                let slot = kept.clone();
                transaction_sync(&self.state, move || {
                    *slot.borrow_mut() = record_session(&store, &id, &made, now())?;
                    Ok(())
                })?;
                self.arm(false, false).await?;
                // The URL goes back only if the round holds this very session.
                if !*kept.borrow() {
                    return Err(refused(RewardError::PaymentLocked));
                }
                (url, at)
            }
        };
        let row = round_row(&sql, round)?.ok_or_else(|| ApiError::internal("a round not kept"))?;
        Ok(
            json!({ "url": url, "expires_at": expires_at.saturating_mul(1000), "round": round_json(&row)? }),
        )
    }

    /// Makes the round's Checkout Session under its own key. A definite refusal expires the round and settles its ledger
    /// count; an unknown outcome is asked again by the alarm under the same key, so a round never has two sessions.
    async fn make_round_session(&self, stripe: &Stripe, row: &Value) -> R<(String, String, i64)> {
        let sql = self.state.storage().sql();
        let round = text(&row["id"]).unwrap_or_default();
        let room = room_id(&sql)?;
        let base = self
            .env
            .var("APP_URL")
            .map(|v| v.to_string())
            .map_err(|_| ApiError::internal("APP_URL isn't set"))?;
        let page = format!("{}/w/{room}/ideas/rewards", base.trim_end_matches('/'));
        let fields = policy::round_checkout_session_fields(
            &round,
            int(&row["budget_minor"]),
            row["payment_method"].as_str().unwrap_or_default(),
            &format!("{page}?round=return"),
            &format!("{page}?round=cancel"),
        )
        .ok_or_else(|| ApiError::internal("a checkout that can't be asked for"))?;
        let fields: Vec<(&str, &str)> = fields.iter().map(|(n, v)| (*n, v.as_str())).collect();
        let answer = stripe
            .write_taking(
                policy::CHECKOUT_SESSIONS_PATH,
                &fields,
                &round,
                "checkout",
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
            .await;
        match answer {
            Ok(answer) => Ok((
                text(&answer["id"]).unwrap_or_default(),
                text(&answer["url"]).unwrap_or_default(),
                answer["expires_at"].as_i64().unwrap_or_default(),
            )),
            Err(failure) => {
                let definite = matches!(failure, Failure::Status(status) if podster_core::payments::create_refused(status));
                let (store, id) = (sql.clone(), round.clone());
                transaction_sync(&self.state, move || {
                    if definite {
                        expire(&store, &id, "checkout_expired", now())?;
                    } else {
                        set_due(&store, &id, Some(now() + RETRY_MS), 0)?;
                    }
                    Ok(())
                })?;
                console_log!(
                    "{}",
                    json!({ "at": "idea_rounds.checkout_create_failed", "round": round, "failure": failure.code(), "definite": definite })
                );
                self.arm(false, false).await?;
                Err(payments::unavailable(failure))
            }
        }
    }

    /// `closeIdeaRound`: the owner's close, then the refund asked for at once (the alarm asks again if Stripe didn't answer).
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn close_idea_round(
        &self,
        identity: &Identity,
        who: &Participant,
        round: &str,
        key: Option<String>,
        hash: String,
        body: Value,
        stops_when_archived: bool,
        test_fail: bool,
    ) -> R<Value> {
        let sql = self.state.storage().sql();
        require_person(&who.caller)?;
        let switches = idea_ledger::switches(&self.env);
        switches.check_test_key().map_err(refused)?;
        if !may_fund(&who.caller) {
            return Err(ApiError::not_allowed());
        }
        let version = version_body(&body, crate::closed_bodies::CLOSE_IDEA_ROUND)?;
        let id = round.to_string();
        self.command_checked(
            identity,
            key,
            hash,
            stops_when_archived,
            test_fail,
            |_, who| {
                if may_fund(&who.caller) {
                    Ok(())
                } else {
                    Err(ApiError::not_allowed())
                }
            },
            move |sql, who, now| {
                commit_close(
                    sql,
                    &who.caller.id,
                    &id,
                    Some(version),
                    CloseReason::Owner,
                    switches,
                    now,
                )
            },
        )?;
        // The refund is asked for at once, for this round alone; one Stripe didn't answer is the alarm's, backed off.
        if let Some(stripe) = self.stripe() {
            let started = now();
            if let Err(error) = self.round_pass(&stripe, round, switches).await {
                console_error!("idea round refund failed: {:?}", error.code());
            }
            let (store, id) = (sql.clone(), round.to_string());
            transaction_sync(&self.state, move || {
                back_off_if_still_due(&store, &id, started)
            })?;
        }
        if let Err(error) = self.settle_owed_rounds().await {
            console_error!("idea round settle failed: {:?}", error.code());
        }
        self.arm(false, false).await?;
        let row = round_row(&sql, round)?.ok_or_else(ApiError::not_found)?;
        round_json(&row)
    }

    /// The alarm's part for rounds, only while the key is a test key: Checkout Sessions made, payments read, 30-day closes,
    /// refunds asked for and read, orphaned reserves settled, then owed ledger settles sent.
    pub(super) async fn idea_round_upkeep(&self) -> R<()> {
        let sql = self.state.storage().sql();
        let Some(stripe) = self.stripe() else {
            return Ok(());
        };
        let switches = idea_ledger::switches(&self.env);
        let started = now();
        let due = rows(
            &sql,
            "SELECT round_id FROM idea_round_upkeep WHERE due_read_at IS NOT NULL AND due_read_at <= ?
               ORDER BY due_read_at, round_id LIMIT ?",
            vec![started.into(), PER_PASS.into()],
        )?;
        for found in due {
            let Some(round) = text(&found["round_id"]) else {
                continue;
            };
            let outcome = self.round_pass(&stripe, &round, switches).await;
            // A pass that errored, or that left its due time in the past, is read again after a back-off, never at once,
            // so the alarm can't loop on Stripe.
            let (store, id) = (sql.clone(), round.clone());
            transaction_sync(&self.state, move || {
                back_off_if_still_due(&store, &id, started)
            })?;
            console_log!(
                "{}",
                json!({ "at": "idea_rounds.read", "round": round, "outcome": outcome.as_ref().map_or_else(|e| e.code().unwrap_or("error").to_string(), |o| o.to_string()) })
            );
        }
        // Promised rewards (slice R7): 60-day reviews, and refunds to the funder asked for and read.
        if let Err(error) = self.idea_reward_upkeep(&stripe, switches).await {
            console_error!("idea reward upkeep failed: {:?}", error.code());
        }
        // Round IDs written down whose round never came: settled back to 0.
        let (store, at) = (sql.clone(), started);
        transaction_sync(&self.state, move || {
            for orphan in rows(
                &store,
                "SELECT u.round_id FROM idea_round_upkeep u WHERE u.owed_seq IS NULL AND u.created_at <= ?
                   AND NOT EXISTS (SELECT 1 FROM idea_round r WHERE r.id = u.round_id)",
                vec![(at - ORPHAN_MS).into()],
            )? {
                if let Some(id) = text(&orphan["round_id"]) {
                    owe_settle(&store, &id, 0, at)?;
                }
            }
            Ok(())
        })?;
        self.settle_owed_rounds().await
    }

    /// One due round's work. Answers a fixed word for the log. A read of the round's charge a nudge owed (slice R7) comes
    /// first; every later read is scheduled only if no nudge moved the round's due time while the pass ran
    /// ([`set_due_after_read`]).
    pub(super) async fn round_pass(
        &self,
        stripe: &Stripe,
        round: &str,
        switches: Switches,
    ) -> R<&'static str> {
        let sql = self.state.storage().sql();
        let Some(row) = round_row(&sql, round)? else {
            let (store, id) = (sql.clone(), round.to_string());
            transaction_sync(&self.state, move || set_due(&store, &id, None, 0))?;
            return Ok("no_round");
        };
        let failures = int(&row["read_failures"]);
        let due_seen = row["due_read_at"].as_i64();
        let fail_later = |store: SqlStorage, id: String| {
            move || {
                set_due_after_read(
                    &store,
                    &id,
                    due_seen,
                    Some(next_read_after_failure(failures + 1, now())),
                    failures + 1,
                )
            }
        };
        // A read of the round's charge, owed by a nudge about a dispute or a refund (slice R7). One that fails backs off
        // and the round's other work waits for the next pass.
        match self.owed_charge_read(stripe, &row, due_seen).await {
            Err(failure) => {
                transaction_sync(&self.state, fail_later(sql.clone(), round.to_string()))?;
                return Ok(failure.code());
            }
            // A nudge landed during that read: the pass is already stale, so it asks Stripe nothing more.
            Ok(true) => return Ok("nudged"),
            Ok(false) => {}
        }
        match (status_of(&row)?, refund_status_of(&row)) {
            (RoundStatus::CheckoutOpen, _) => {
                let Some(session) = text(&row["checkout_session_id"]) else {
                    // An unknown create is asked again under the same key.
                    let (made, _, _) = match self.make_round_session(stripe, &row).await {
                        Ok(made) => made,
                        Err(error) => return Err(error),
                    };
                    self.index_round(&made, round).await?;
                    let (store, id) = (sql.clone(), round.to_string());
                    transaction_sync(&self.state, move || {
                        record_session(&store, &id, &made, now()).map(|_| ())
                    })?;
                    return Ok("session_made");
                };
                let seen = match self.read_payment(stripe, &row, &session).await {
                    Ok(seen) => seen,
                    Err(failure) => {
                        transaction_sync(&self.state, fail_later(sql.clone(), round.to_string()))?;
                        return Ok(failure.code());
                    }
                };
                // What the read learned is indexed before the round keeps it, so a nudge for it can always find the room.
                for (learned, held) in [
                    (&seen.intent, text(&row["payment_intent_id"])),
                    (&seen.charge, text(&row["charge_id"])),
                ] {
                    let Some(learned) =
                        learned.as_deref().filter(|id| held.as_deref() != Some(*id))
                    else {
                        continue;
                    };
                    if self.index_round(learned, round).await.is_err() {
                        transaction_sync(&self.state, fail_later(sql.clone(), round.to_string()))?;
                        return Ok("index_unavailable");
                    }
                }
                let (store, id, version) = (sql.clone(), round.to_string(), int(&row["version"]));
                let moved = Rc::new(RefCell::new("moved"));
                let slot = moved.clone();
                transaction_sync(&self.state, move || {
                    *slot.borrow_mut() =
                        settle_funding(&store, &id, version, due_seen, &seen, switches, now())?;
                    Ok(())
                })?;
                let word = *moved.borrow();
                Ok(word)
            }
            (RoundStatus::Funded, _) => {
                let current = round_of(&row)?;
                if !podster_core::idea_rewards::close_due(&current, now()) {
                    let (store, id, at) = (sql.clone(), round.to_string(), current.closes_at);
                    transaction_sync(&self.state, move || {
                        set_due_after_read(&store, &id, due_seen, at, 0)
                    })?;
                    return Ok("not_due");
                }
                let (store, id) = (sql.clone(), round.to_string());
                transaction_sync(&self.state, move || {
                    commit_close(
                        &store,
                        PODSTER,
                        &id,
                        None,
                        CloseReason::ThirtyDays,
                        switches,
                        now(),
                    )
                    .map(|_| ())
                })?;
                Ok("closed")
            }
            (RoundStatus::Closed, Some(RefundStatus::Requested)) => {
                let Some(intent) = text(&row["payment_intent_id"]) else {
                    // A funded round always has its PaymentIntent; one that doesn't is for operators.
                    let (store, id) = (sql.clone(), round.to_string());
                    transaction_sync(&self.state, move || {
                        settle_refund(
                            &store,
                            &id,
                            due_seen,
                            None,
                            Some(RefundStatus::Failed),
                            now(),
                        )
                    })?;
                    return Ok("no_intent");
                };
                let amount = int(&row["refund_minor"]);
                // The create is replayed under its one key only while Stripe still keeps it (`REFUND_REPLAY_MS`); past that,
                // an outcome never learned goes to operators as `failed`, never asked again, so a lost answer can't make a
                // second refund.
                if text(&row["refund_id"]).is_none() {
                    // Before the first create, a fresh read of the charge (the security review of PR 1145): a refund made
                    // outside Podster, or a dispute, since the operator's command fails the refund and holds the round,
                    // and nothing is created. A replay under the same key isn't checked: Stripe answers it with what
                    // the first call made.
                    if refund_never_called(&sql, round)?
                        && !self.first_refund_clear(stripe, &row).await?
                    {
                        let (store, id) = (sql.clone(), round.to_string());
                        transaction_sync(&self.state, move || {
                            settle_refund(
                                &store,
                                &id,
                                due_seen,
                                None,
                                Some(RefundStatus::Failed),
                                now(),
                            )
                        })?;
                        return Ok("refund_unclear");
                    }
                    let (store, id, at) = (sql.clone(), round.to_string(), now());
                    let replay = Rc::new(RefCell::new(true));
                    let slot = replay.clone();
                    transaction_sync(&self.state, move || {
                        *slot.borrow_mut() = refund_call_allowed(&store, &id, at)?;
                        Ok(())
                    })?;
                    if !*replay.borrow() {
                        let (store, id) = (sql.clone(), round.to_string());
                        transaction_sync(&self.state, move || {
                            settle_refund(
                                &store,
                                &id,
                                due_seen,
                                None,
                                Some(RefundStatus::Failed),
                                now(),
                            )
                        })?;
                        return Ok("refund_outcome_unknown");
                    }
                }
                let answer = match text(&row["refund_id"]) {
                    Some(refund) => {
                        // Indexed again on each read (the 1137 review): a refund whose index write failed when it was
                        // made is found by its nudges from the next read on. The row authorizes nothing, and writing it
                        // again changes nothing.
                        if self.index_round(&refund, round).await.is_err() {
                            console_error!(
                                "{}",
                                json!({ "at": "idea_rounds.refund_index_failed", "round": round })
                            );
                        }
                        stripe.read(ReadKind::Refund, &refund).await
                    }
                    None => {
                        let fields = policy::round_refund_fields(round, &intent, amount)
                            .ok_or_else(|| {
                                ApiError::internal("a refund that can't be asked for")
                            })?;
                        let fields: Vec<(&str, &str)> =
                            fields.iter().map(|(n, v)| (*n, v.as_str())).collect();
                        // An operator's retry after a refusal has a key of its own (slice R7).
                        let step = super::idea_reward_payouts::round_refund_step(&sql, round)?;
                        stripe
                            .write_taking(policy::REFUNDS_PATH, &fields, round, &step, |answer| {
                                payment_refunds::refund_answer_ok(answer, amount, &intent)
                            })
                            .await
                    }
                };
                let (store, id) = (sql.clone(), round.to_string());
                match answer {
                    Ok(answer) if payment_refunds::refund_answer_ok(&answer, amount, &intent) => {
                        let refund = text(&answer["id"]);
                        // A refund that was made is indexed so its nudges find the room. The round keeps it whatever the
                        // index says: its charge routes too, and the round is read on its own schedule.
                        if let Some(made) = refund.as_deref() {
                            if text(&row["refund_id"]).is_none()
                                && self.index_round(made, round).await.is_err()
                            {
                                console_error!(
                                    "{}",
                                    json!({ "at": "idea_rounds.refund_index_failed", "round": round })
                                );
                            }
                        }
                        let outcome = refund_read(answer["status"].as_str());
                        transaction_sync(&self.state, move || {
                            settle_refund(&store, &id, due_seen, refund.as_deref(), outcome, now())
                        })?;
                        Ok("refund_read")
                    }
                    Err(Failure::Status(status))
                        if text(&row["refund_id"]).is_none()
                            && podster_core::payments::create_refused(status) =>
                    {
                        transaction_sync(&self.state, move || {
                            settle_refund(
                                &store,
                                &id,
                                due_seen,
                                None,
                                Some(RefundStatus::Failed),
                                now(),
                            )
                        })?;
                        Ok("refund_refused")
                    }
                    _ => {
                        transaction_sync(&self.state, fail_later(store, id))?;
                        Ok("refund_unknown")
                    }
                }
            }
            _ => {
                let (store, id) = (sql.clone(), round.to_string());
                transaction_sync(&self.state, move || set_due(&store, &id, None, 0))?;
                Ok("nothing_due")
            }
        }
    }

    /// One row of `stripe_object_index` routing a nudge for `object`, one of the round's own Stripe objects, to this room's
    /// round. It authorizes nothing: the room still checks the object against the round's own (`mark_round_due`).
    pub(super) async fn index_round(&self, object: &str, round: &str) -> R<()> {
        let room = room_id(&self.state.storage().sql())?;
        payments::index(&self.env, object, crate::stripe::ROUND_KIND, &room, round).await
    }

    /// Reads a waiting round's session, then the PaymentIntent it names (or the one the round holds).
    async fn read_payment(
        &self,
        stripe: &Stripe,
        row: &Value,
        session: &str,
    ) -> std::result::Result<Seen, Failure> {
        let answer = stripe.read(ReadKind::CheckoutSession, session).await?;
        let mut seen = Seen {
            session: text(&answer["status"]),
            intent: text(&row["payment_intent_id"]).or_else(|| {
                answer["payment_intent"]
                    .as_str()
                    .filter(|id| policy::is_id_of(id, "pi"))
                    .map(str::to_string)
            }),
            intent_status: None,
            intent_amount: None,
            charge: None,
        };
        if let Some(intent) = seen.intent.clone() {
            let answer = stripe.read(ReadKind::PaymentIntent, &intent).await?;
            // Only US cents, within what a round can record, are taken.
            if answer["status"].as_str() == Some("succeeded")
                && (answer["currency"].as_str() != Some(CURRENCY)
                    || !answer["amount_received"]
                        .as_i64()
                        .is_some_and(|a| (0..=MAX_RECEIVED_MINOR).contains(&a)))
            {
                return Err(Failure::Unreadable);
            }
            seen.intent_status = text(&answer["status"]);
            // What Stripe actually charged, never what was asked for (ruling 97).
            seen.intent_amount = answer["amount_received"].as_i64();
            seen.charge = answer["latest_charge"]
                .as_str()
                .filter(|id| policy::is_id_of(id, "ch") || policy::is_id_of(id, "py"))
                .map(str::to_string);
        }
        Ok(seen)
    }

    /// Sends the ledger settles this room owes, in each round's order. One the ledger didn't answer, or that waits for a
    /// test key, is sent again in five minutes, and stays owed until it's answered. A settled orphan's row then goes.
    pub(super) async fn settle_owed_rounds(&self) -> R<()> {
        let sql = self.state.storage().sql();
        let started = now();
        let room = room_id(&sql)?;
        let owed = rows(
            &sql,
            "SELECT round_id, ledger, owed_seq, owed_minor FROM idea_round_upkeep WHERE owed_at IS NOT NULL AND owed_at <= ?
               ORDER BY owed_at, round_id LIMIT ?",
            vec![started.into(), PER_PASS.into()],
        )?;
        for row in owed {
            let (Some(round), Some(ledger)) = (text(&row["round_id"]), text(&row["ledger"])) else {
                continue;
            };
            let seq = int(&row["owed_seq"]);
            let answer = payment_ledger::call(
                &self.env,
                &ledger,
                idea_ledger::SETTLE,
                &json!({ "round_id": round, "workspace_id": room, "outstanding_minor": int(&row["owed_minor"]), "seq": seq }),
            )
            .await;
            let done = matches!(&answer, Ok(a) if a["waiting"].as_bool() != Some(true));
            let (store, id) = (sql.clone(), round.clone());
            transaction_sync(&self.state, move || {
                if !done {
                    return exec(
                        &store,
                        "UPDATE idea_round_upkeep SET owed_at = ? WHERE round_id = ? AND owed_seq = ?",
                        vec![(now() + RETRY_MS).into(), id.as_str().into(), seq.into()],
                    );
                }
                exec(
                    &store,
                    "UPDATE idea_round_upkeep SET owed_seq = NULL, owed_minor = NULL, owed_at = NULL
                       WHERE round_id = ? AND owed_seq = ?",
                    vec![id.as_str().into(), seq.into()],
                )?;
                if round_row(&store, &id)?.is_none() {
                    exec(
                        &store,
                        "DELETE FROM idea_round_upkeep WHERE round_id = ? AND owed_seq IS NULL",
                        vec![id.as_str().into()],
                    )?;
                }
                Ok(())
            })?;
            if !done {
                console_error!(
                    "{}",
                    json!({ "at": "idea_rounds.ledger_settle_waiting", "round": round })
                );
            }
        }
        Ok(())
    }
}
