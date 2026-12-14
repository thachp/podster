//! Operators' handling of idea rewards (issue 919 phase 2, slice R7; docs/spec/IDEAS.md sections 7.5 and 11.10; the
//! owner's Q4 and Q6; decision 282; rulings 92 and 97), as `crate::operator_idea_rewards` passes it on: the queue, an
//! operator's confirm of one promised reward's transfer, a reward's refund to the round's funder, and a round's refund. It
//! mirrors paid tasks' operator path (`payment_release`, `payment_operator`), with the room step `idea_reward_payouts`
//! (124) keeping each transfer attempt, each reward refund and each round's charge hold.
//!
//! - **Operators only, people only, test mode only.** The room decides again that the caller is an operator, from the
//!   deployment's `OPERATORS`; anyone else, and an unknown reward or round, is `not_found`. Every money decision is core's,
//!   which refuses outside test mode (`rewards_off`, ruling 97) and an operator who funded the round or is paid the reward
//!   (`self_review`). The kill switches don't stop any of it: a promised reward is still paid and refunds still work.
//! - **Confirm** (`decide_confirm`, then `gate_transfer`): on the rows first (a reward `committed` or `awaiting_payee`, a
//!   `transfer_failed` one's next attempt, or an unknown attempt repeated under its own key while Stripe keeps it, or sent
//!   to review past 23 hours), then fresh reads: the round's PaymentIntent and charge from Stripe, and the payee's standing
//!   from their own object, which reads their account from Stripe for this confirm. **Readiness is read again inside the
//!   confirm** (the architect's ruling on PR 1136): what acceptance read only picked the first state. A payee not ready
//!   leaves the reward `awaiting_payee`, theirs, with no transfer. A charge not succeeded for exactly what the round
//!   received is `payment_not_funded`; one disputed or refunded outside Podster is held and `payment_locked`. Otherwise the
//!   attempt is committed (`release_confirmed`, the account it names), then one transfer is asked for, keyed
//!   `podster:irw_…:transfer_N`, with `source_transaction` the round's charge and the round as its `transfer_group`, then
//!   what came of it is committed: `transferred` (and the round's ledger count settled lower), `transfer_failed`, or
//!   nothing for an unknown outcome (`provider_unavailable`), which the next confirm repeats under the same key.
//! - **A reward's refund** to the funder, from `needs_review` with no transfer made or in doubt: `refunded` with
//!   `refund_status` `requested` until Podster reads Stripe's refund `succeeded`; a refusal puts the reward back in review
//!   for the reason it was held for, `refund_status` `failed`, and an operator's retry has a key of its own. Only while
//!   Stripe shows no more refunded from the charge than Podster accounts for (`refund_clear`), so the funder is never
//!   refunded twice.
//! - **A round's refund**: a `needs_review` round's whole payment, or a closed round's refund that Stripe refused, under the
//!   same rule; the round's own upkeep (`idea_rewards::round_pass`) asks Stripe and reads the outcome.
//! - **Held charges.** A Stripe nudge about a dispute or a refund on a round that took money owes a read of its charge
//!   (`charge_read_after_nudge`); the read records whether a dispute is open or lost, or more was refunded than Podster asked
//!   for (a refund in Stripe's Dashboard), in `idea_round_hold`. A held round is on the queue with why, refuses new transfer
//!   attempts, and keeps its room from going public or being deleted. A later read that shows nothing held lifts it.
//! - **60 days.** A reward still `awaiting_payee` 60 days after acceptance goes to `needs_review`
//!   (`payee_not_ready_sixty_days`) on the room's alarm; it never moves to anyone else.
//! - **Who sees it.** Operators see the whole reward on the queue (ruling 92's list includes them). Nothing here changes
//!   what triagers see: the idea's `reward` still shows them only `pending`, then `transferred`, or `ended`.
//!
//! Events are ID-only, subject the payee (so only the owner, human admins and the payee see them in history,
//! `podster_policy::idea_rewards::sees_reward_event`), delivered to nobody. Logs carry the reward's or round's ID and fixed
//! codes, never an amount, an account, a URL, a key or anything Stripe answered.
use super::idea_rewards::{
    counted, event as round_event, now, owe_settle, refund_status_of, refused, room_id, round_json,
    round_of, round_row, set_due, status_of,
};
use super::*;
use crate::principal::idea_ledger;
use crate::stripe::{Failure, Stripe};
use podster_core::idea_rewards::{
    charge_hold, decide_charge_reread, decide_confirm, decide_reward_refund, decide_round_refund,
    gate_transfer, next_read_after_failure, payee_overdue, refund_clear, refund_read,
    transfer_outcome, transfer_step, BeforeTransfer, ChargeRereadFacts, ConfirmFacts, ConfirmMove,
    RefundStatus, RewardError, RewardStatus, RoundHold, RoundStatus, Switches, TransferGate,
    TransferOutcome, TransferStage, OPEN_READ_SLOW_MS, PAYEE_READY_MS,
    REVIEW_PAYEE_NOT_READY_SIXTY_DAYS, REVIEW_TRANSFER_UNKNOWN,
};
use podster_core::payment_operator::{dispute_from_list, DisputeSeen};
use podster_egress::stripe::{self as policy, Answer, ListKind, ReadKind, TransferAnswer};

const RELEASE_CONFIRMED: &str = "idea_reward.release_confirmed";
const TRANSFERRED: &str = "idea_reward.transferred";
const TRANSFER_FAILED: &str = "idea_reward.transfer_failed";
const AWAITING_PAYEE: &str = "idea_reward.awaiting_payee";
const NEEDS_REVIEW: &str = "idea_reward.needs_review";
const REFUNDED: &str = "idea_reward.refunded";
const CLOSED: &str = "idea_round.closed";
/// An operator's read of a held round's charge lifted its hold (`readIdeaRoundChargeAsOperator`): the round, subject, the
/// operator, actor, and the hold it lifted, reason (`dispute`, `refunded_outside_podster`, or `read_owed` when only a read
/// was owed). Nothing else, never an amount or a Stripe ID, delivered to nobody.
const HOLD_LIFTED: &str = "idea_round.hold_lifted";
/// [`HOLD_LIFTED`]'s reason when the round held nothing yet but owed a read after a Stripe nudge.
const READ_OWED: &str = "read_owed";
/// The actor of what the room's alarm or a read of Stripe did: Podster itself, never a person.
const PODSTER: &str = "podster";
/// Reward refunds read, and 60-day reviews made, in one alarm pass.
const PER_PASS: i64 = 5;

fn log(at: &str, id: &str, outcome: &str) {
    console_log!(
        "{}",
        json!({ "at": format!("idea_rewards.{at}"), "id": id, "outcome": outcome })
    );
}

/// A reward's event: IDs only, no amount, its subject the payee, delivered to nobody.
pub(super) fn reward_event(
    sql: &SqlStorage,
    kind: &str,
    actor: &str,
    payee: &str,
    now: i64,
) -> R<()> {
    store::record_event_with_id(
        sql,
        kind,
        actor,
        Some(payee),
        None,
        &Transition::NONE,
        Vec::<String>::new(),
        now,
    )?;
    Ok(())
}

/// [`HOLD_LIFTED`]: IDs and a fixed code only, its subject the round, so history shows it only to the room's owner and human
/// admins (`sees_reward_event`), delivered to nobody.
fn hold_lifted_event(
    sql: &SqlStorage,
    round: &str,
    operator: &str,
    lifted: &str,
    now: i64,
) -> R<()> {
    store::record_event_with_id(
        sql,
        HOLD_LIFTED,
        operator,
        Some(round),
        None,
        &Transition {
            reason: Some(lifted),
            ..Transition::NONE
        },
        Vec::<String>::new(),
        now,
    )?;
    Ok(())
}

/// A promised reward with what an operator's command needs of its idea and round.
fn reward_row(sql: &SqlStorage, id: &str) -> R<Option<Value>> {
    Ok(rows(
        sql,
        "SELECT w.*, 'IDEA-' || printf('%04d', i.number) AS idea_key, r.funder_id AS round_funder,
           r.payment_intent_id AS round_intent, r.charge_id AS round_charge, r.received_minor AS round_received,
           (SELECT h.reason FROM idea_round_hold h WHERE h.round_id = r.id) AS round_hold,
           (SELECT h.read_owed FROM idea_round_hold h WHERE h.round_id = r.id) AS round_read_owed
           FROM idea_reward w JOIN idea i ON i.id = w.idea_id JOIN idea_round r ON r.id = w.round_id
           WHERE w.id = ? AND w.line_state = 'promised'",
        vec![id.into()],
    )?
    .into_iter()
    .next())
}

fn reward_status(row: &Value) -> R<RewardStatus> {
    row["status"]
        .as_str()
        .and_then(RewardStatus::from_name)
        .ok_or_else(|| ApiError::internal("a reward in a state core never writes"))
}

/// Where the reward's transfer stands, from its attempt row.
fn transfer_of(sql: &SqlStorage, reward: &str) -> R<TransferStage> {
    let found = rows(
        sql,
        "SELECT attempt, first_called_at, outcome FROM idea_reward_transfer WHERE reward_id = ?",
        vec![reward.into()],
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

/// What Podster accounts for as refunded from a round's charge: the round's own refund, requested or confirmed, and its
/// rewards' refunds to the funder, requested or confirmed. A refund that failed moved nothing.
fn podster_refunded(sql: &SqlStorage, round: &Value) -> R<i64> {
    let own = match refund_status_of(round) {
        Some(RefundStatus::Requested | RefundStatus::Refunded) => int(&round["refund_minor"]),
        _ => 0,
    };
    let rewards = rows(
        sql,
        "SELECT COALESCE(SUM(final_minor), 0) AS n FROM idea_reward WHERE round_id = ? AND refund_status IN ('requested', 'refunded')",
        vec![round["id"].as_str().unwrap_or_default().into()],
    )?
    .first()
    .map_or(0, |r| int(&r["n"]));
    Ok(own.saturating_add(rewards))
}

/// What Podster has actually had Stripe make from a round's charge: the round's own refund and its rewards' refunds, each
/// once Stripe made it (a refund ID kept) or confirmed it. A refund only requested, not yet created, isn't counted, so a
/// refund made in Stripe's Dashboard for the same amount meanwhile isn't mistaken for it.
fn podster_made_refunds(sql: &SqlStorage, round: &Value) -> R<i64> {
    let own = match refund_status_of(round) {
        Some(RefundStatus::Refunded) => int(&round["refund_minor"]),
        Some(RefundStatus::Requested) if round["refund_id"].is_string() => {
            int(&round["refund_minor"])
        }
        _ => 0,
    };
    let rewards = rows(
        sql,
        "SELECT COALESCE(SUM(final_minor), 0) AS n FROM idea_reward WHERE round_id = ?
           AND (refund_status = 'refunded' OR (refund_status = 'requested' AND refund_id IS NOT NULL))",
        vec![round["id"].as_str().unwrap_or_default().into()],
    )?
    .first()
    .map_or(0, |r| int(&r["n"]));
    Ok(own.saturating_add(rewards))
}

/// Records what a read of a round's charge saw, and that no read is owed now.
fn record_hold(sql: &SqlStorage, round: &str, hold: Option<RoundHold>, now: i64) -> R<()> {
    exec(
        sql,
        "INSERT INTO idea_round_hold (round_id, reason, read_owed, read_at, updated_at) VALUES (?, ?, 0, ?, ?)
           ON CONFLICT (round_id) DO UPDATE SET reason = excluded.reason, read_owed = 0, read_at = excluded.read_at,
             updated_at = excluded.updated_at",
        vec![
            round.into(),
            hold.map_or(V::Null, |h| V::from(h.name())),
            now.into(),
            now.into(),
        ],
    )
}

/// The Stripe step of a round's refund: `refund`, or `refund_N` for an operator's retry after Stripe refused one.
pub(super) fn round_refund_step(sql: &SqlStorage, round: &str) -> R<String> {
    Ok(rows(
        sql,
        "SELECT attempt FROM idea_round_refund_retry WHERE round_id = ?",
        vec![round.into()],
    )?
    .first()
    .map_or_else(
        || "refund".to_string(),
        |r| format!("refund_{}", int(&r["attempt"])),
    ))
}

/// The Stripe step of a reward's refund: `refund`, or `refund_N` for an operator's retry after Stripe refused one.
fn reward_refund_step(attempt: i64) -> String {
    if attempt <= 1 {
        "refund".to_string()
    } else {
        format!("refund_{attempt}")
    }
}

/// A Stripe ID kept by the room, shown on the queue only when it's of the shape the contract names.
fn stripe_id(row: &Value, field: &str, prefixes: &[&str]) -> Value {
    row[field]
        .as_str()
        .filter(|v| prefixes.iter().any(|p| policy::is_id_of(v, p)))
        .map_or(Value::Null, Value::from)
}

/// The queue's rewards and rounds in this room, each with when it last changed (`since`), oldest first: rewards waiting
/// for an operator's confirm (`committed`, `awaiting_payee`), `transfer_failed`, `needs_review`, or `release_confirmed`
/// with an attempt whose outcome isn't known; rounds in `needs_review`, with a refund that failed, or whose charge is held.
fn queue(sql: &SqlStorage, room: &str) -> R<Value> {
    let mut items = Vec::new();
    for found in rows(
        sql,
        "SELECT w.id FROM idea_reward w LEFT JOIN idea_reward_transfer t ON t.reward_id = w.id
           WHERE w.line_state = 'promised' AND (w.status IN ('committed', 'awaiting_payee', 'transfer_failed', 'needs_review')
             OR (w.status = 'release_confirmed' AND COALESCE(t.outcome, 'unknown') = 'unknown'))
           ORDER BY w.updated_at, w.id",
        vec![],
    )? {
        let Some(row) = reward_row(sql, found["id"].as_str().unwrap_or_default())? else {
            continue;
        };
        items.push(json!({
            "kind": "reward",
            "id": row["id"],
            "since": row["updated_at"],
            "workspace_id": room,
            "reward": super::idea_rewards::reward_json(&row, true),
            "stripe": {
                "payment_intent_id": stripe_id(&row, "round_intent", &["pi"]),
                "charge_id": stripe_id(&row, "round_charge", &["ch", "py"]),
                "transfer_id": stripe_id(&row, "transfer_id", &["tr"]),
                "refund_id": stripe_id(&row, "refund_id", &["re", "pyr"]),
                "payee_account_id": stripe_id(&row, "payee_account_id", &["acct"]),
            },
        }));
    }
    for row in rows(
        sql,
        &format!(
            "{ROUND_ITEM} WHERE r.status = 'needs_review' OR r.refund_status = 'failed' OR h.reason IS NOT NULL
               OR h.read_owed = 1 ORDER BY r.updated_at, r.id"
        ),
        vec![],
    )? {
        items.push(round_item(&row, room)?);
    }
    Ok(json!({ "items": items }))
}

/// A round with its charge's hold, as the queue and an operator's read of the charge show it.
const ROUND_ITEM: &str =
    "SELECT r.*, h.reason AS hold, COALESCE(h.read_owed, 0) AS read_owed FROM idea_round r
  LEFT JOIN idea_round_hold h ON h.round_id = r.id";

/// One round on the operators' queue: the round, why its charge is held, whether a read of it is owed, and the Stripe IDs
/// to find it in Stripe's Dashboard.
fn round_item(row: &Value, room: &str) -> R<Value> {
    Ok(json!({
        "kind": "round",
        "id": row["id"],
        "since": row["updated_at"],
        "workspace_id": room,
        "round": round_json(row)?,
        "hold": row["hold"],
        "charge_read_owed": int(&row["read_owed"]) == 1,
        "stripe": {
            "payment_intent_id": stripe_id(row, "payment_intent_id", &["pi"]),
            "charge_id": stripe_id(row, "charge_id", &["ch", "py"]),
            "refund_id": stripe_id(row, "refund_id", &["re", "pyr"]),
        },
    }))
}

/// The round as an operator's read of its charge answers it: the queue's item, without the queue's own fields.
fn operator_round(sql: &SqlStorage, id: &str) -> R<Value> {
    let row = rows(
        sql,
        &format!("{ROUND_ITEM} WHERE r.id = ?"),
        vec![id.into()],
    )?
    .into_iter()
    .next()
    .ok_or_else(|| ApiError::internal("a round not kept"))?;
    let mut item = round_item(&row, &room_id(sql)?)?;
    if let Some(fields) = item.as_object_mut() {
        for queue_only in ["kind", "id", "since"] {
            fields.remove(queue_only);
        }
    }
    Ok(item)
}

/// Core's checks on an operator's read of a round's charge, from its row and its hold row as [`hold_seen`] reads it.
fn reread_rows(
    row: &Value,
    seen: &(Value, i64, Option<i64>),
    act: &Act,
) -> std::result::Result<(), RewardError> {
    decide_charge_reread(&ChargeRereadFacts {
        has_charge: text(&row["charge_id"]).is_some(),
        held: seen.0.is_string() || seen.1 == 1,
        version: int(&row["version"]),
        expected_version: act.version,
        operator_id: &act.operator,
        funder_id: row["funder_id"].as_str().unwrap_or_default(),
        switches: act.switches,
    })
}

/// What a round's charge hold row says now: its reason, whether a read is owed, and when it last changed. An operator's
/// read records what it saw only if this is unchanged since the read began, so a nudge that landed meanwhile keeps its read
/// owed.
fn hold_seen(sql: &SqlStorage, round: &str) -> R<(Value, i64, Option<i64>)> {
    Ok(rows(
        sql,
        "SELECT reason, read_owed, updated_at FROM idea_round_hold WHERE round_id = ?",
        vec![round.into()],
    )?
    .first()
    .map_or((Value::Null, 0, None), |h| {
        (
            h["reason"].clone(),
            int(&h["read_owed"]),
            h["updated_at"].as_i64(),
        )
    }))
}

/// One operator command, as `crate::operator_idea_rewards` passed it on.
struct Act {
    /// The reward's (`irw_…`) or round's (`ird_…`) ID.
    id: String,
    operator: String,
    version: i64,
    key: String,
    hash: String,
    switches: Switches,
}

/// A confirm's checks on the rows, as core's `decide_confirm` makes them.
fn confirm_rows(sql: &SqlStorage, act: &Act, now: i64) -> R<(ConfirmMove, Value)> {
    let row = reward_row(sql, &act.id)?.ok_or_else(ApiError::not_found)?;
    let made = decide_confirm(&ConfirmFacts {
        status: reward_status(&row)?,
        version: int(&row["version"]),
        expected_version: act.version,
        transfer: transfer_of(sql, &act.id)?,
        payee_id: row["payee_person_id"].as_str().unwrap_or_default(),
        operator_id: &act.operator,
        funder_id: row["round_funder"].as_str().unwrap_or_default(),
        // A read of the round's charge still owed counts as held: a dispute that landed while a pass read the charge
        // is recorded only by the next pass (`owed_charge_read`), and no transfer goes out in between.
        round_held: row["round_hold"].is_string() || int(&row["round_read_owed"]) == 1,
        switches: act.switches,
        now,
    })
    .map_err(refused)?;
    Ok((made, row))
}

/// The reward as the operator's answer, kept under their key.
fn answer_reward(sql: &SqlStorage, act: &Act, now: i64) -> R<Value> {
    let row = reward_row(sql, &act.id)?.ok_or_else(|| ApiError::internal("a reward not kept"))?;
    let answer = super::idea_rewards::reward_json(&row, true);
    store_answer(sql, &act.operator, &act.key, &act.hash, &answer, now)?;
    Ok(answer)
}

/// The reward to `needs_review` with `reason`, if the rows still decide `expected`.
fn to_review(
    sql: &SqlStorage,
    act: &Act,
    expected: ConfirmMove,
    reason: &str,
    now: i64,
) -> R<Value> {
    let (made, row) = confirm_rows(sql, act, now)?;
    if made != expected {
        return Err(refused(RewardError::VersionConflict));
    }
    exec(
        sql,
        "UPDATE idea_reward SET status = 'needs_review', review_reason = ?, version = version + 1, updated_at = ? WHERE id = ?",
        vec![reason.into(), now.into(), act.id.as_str().into()],
    )?;
    let payee = text(&row["payee_person_id"]).unwrap_or_default();
    reward_event(sql, NEEDS_REVIEW, &act.operator, &payee, now)?;
    answer_reward(sql, act, now)
}

/// The reward left waiting for its payee (`awaiting_payee`), theirs, with its 60-day date kept or set from acceptance, if
/// the rows still decide `expected`. A reward already waiting changes nothing.
fn await_payee(sql: &SqlStorage, act: &Act, expected: ConfirmMove, now: i64) -> R<Value> {
    let (made, row) = confirm_rows(sql, act, now)?;
    if made != expected {
        return Err(refused(RewardError::VersionConflict));
    }
    if reward_status(&row)? != RewardStatus::AwaitingPayee {
        exec(
            sql,
            "UPDATE idea_reward SET status = 'awaiting_payee', payee_ready_by = COALESCE(payee_ready_by, committed_at + ?),
               version = version + 1, updated_at = ? WHERE id = ?",
            vec![PAYEE_READY_MS.into(), now.into(), act.id.as_str().into()],
        )?;
        let payee = text(&row["payee_person_id"]).unwrap_or_default();
        reward_event(sql, AWAITING_PAYEE, &act.operator, &payee, now)?;
    }
    answer_reward(sql, act, now)
}

/// Commits the attempt before Stripe is asked: `release_confirmed`, the account it names, and the attempt with when its key
/// was first sent. A repeat of an unknown attempt changes only its row's time.
fn begin_attempt(
    sql: &SqlStorage,
    act: &Act,
    expected: ConfirmMove,
    account: &str,
    now: i64,
) -> R<()> {
    let (made, row) = confirm_rows(sql, act, now)?;
    if made != expected {
        return Err(refused(RewardError::VersionConflict));
    }
    let ConfirmMove::Transfer { attempt, repeat } = made else {
        return Err(ApiError::internal("an attempt that isn't a transfer"));
    };
    let id = act.id.as_str();
    if repeat {
        return exec(
            sql,
            "UPDATE idea_reward_transfer SET updated_at = ? WHERE reward_id = ?",
            vec![now.into(), id.into()],
        );
    }
    exec(
        sql,
        "UPDATE idea_reward SET status = 'release_confirmed', release_confirmed_by = ?, release_confirmed_at = ?,
           payee_account_id = ?, version = version + 1, updated_at = ? WHERE id = ?",
        vec![
            act.operator.as_str().into(),
            now.into(),
            account.into(),
            now.into(),
            id.into(),
        ],
    )?;
    exec(
        sql,
        "INSERT OR REPLACE INTO idea_reward_transfer (reward_id, attempt, first_called_at, outcome, updated_at)
           VALUES (?, ?, ?, 'unknown', ?)",
        vec![id.into(), attempt.into(), now.into(), now.into()],
    )?;
    let payee = text(&row["payee_person_id"]).unwrap_or_default();
    reward_event(sql, RELEASE_CONFIRMED, &act.operator, &payee, now)
}

/// Commits what attempt `attempt` came to. A transfer that was made is always recorded, its ID and its attempt's outcome,
/// even on a reward a command moved meanwhile, so money that moved is never unrecorded; the reward becomes `transferred`
/// only from `release_confirmed`, and only then does the round's ledger count go down. Answers the reward, or `None` for
/// an unknown outcome.
fn finish_attempt(
    sql: &SqlStorage,
    act: &Act,
    attempt: i64,
    outcome: TransferOutcome,
    transfer: Option<&str>,
    now: i64,
) -> R<Option<Value>> {
    let id = act.id.as_str();
    let row = reward_row(sql, id)?
        .ok_or_else(|| ApiError::internal("a reward gone during its transfer"))?;
    let payee = text(&row["payee_person_id"]).unwrap_or_default();
    match (outcome, transfer) {
        (TransferOutcome::Created, Some(transfer)) => {
            let became = reward_status(&row)? == RewardStatus::ReleaseConfirmed;
            exec(
                sql,
                "UPDATE idea_reward SET transfer_id = ?,
                   transferred_at = CASE WHEN status = 'release_confirmed' THEN ? ELSE transferred_at END,
                   status = CASE WHEN status = 'release_confirmed' THEN 'transferred' ELSE status END,
                   version = version + 1, updated_at = ? WHERE id = ? AND transfer_id IS NULL",
                vec![transfer.into(), now.into(), now.into(), id.into()],
            )?;
            exec(
                sql,
                "UPDATE idea_reward_transfer SET outcome = 'created', updated_at = ? WHERE reward_id = ? AND attempt = ?",
                vec![now.into(), id.into(), attempt.into()],
            )?;
            reward_event(sql, TRANSFERRED, &act.operator, &payee, now)?;
            if became {
                let round = text(&row["round_id"]).unwrap_or_default();
                let round_now =
                    round_row(sql, &round)?.ok_or_else(|| ApiError::internal("a round gone"))?;
                owe_settle(sql, &round, counted(sql, &round_now)?, now)?;
                // "Paid out" (section 11.11): a transferred reward's payout is searched for, first within six hours.
                super::idea_reward_paid_out::schedule_first(sql, id, now)?;
            }
        }
        (TransferOutcome::Failed, _) => {
            exec(
                sql,
                "UPDATE idea_reward SET status = 'transfer_failed', version = version + 1, updated_at = ?
                   WHERE id = ? AND status = 'release_confirmed'",
                vec![now.into(), id.into()],
            )?;
            exec(
                sql,
                "UPDATE idea_reward_transfer SET outcome = 'failed', updated_at = ? WHERE reward_id = ? AND attempt = ?",
                vec![now.into(), id.into(), attempt.into()],
            )?;
            reward_event(sql, TRANSFER_FAILED, &act.operator, &payee, now)?;
        }
        _ => return Ok(None),
    }
    answer_reward(sql, act, now).map(Some)
}

/// What the reads before a transfer found, and what the transfer would name.
struct Ready {
    gate: TransferGate,
    account: String,
    charge: String,
    amount: i64,
}

/// A refund's checks on the rows: core's `decide_reward_refund`, then the reward's current `version`.
fn refund_rows(sql: &SqlStorage, act: &Act) -> R<Value> {
    let row = reward_row(sql, &act.id)?.ok_or_else(ApiError::not_found)?;
    let has_transfer = row["transferred_at"].is_i64()
        || row["transfer_id"].is_string()
        || matches!(
            transfer_of(sql, &act.id)?,
            TransferStage::Unknown { .. } | TransferStage::Created
        );
    decide_reward_refund(
        act.switches,
        reward_status(&row)?,
        has_transfer,
        &act.operator,
        row["round_funder"].as_str().unwrap_or_default(),
        row["payee_person_id"].as_str().unwrap_or_default(),
    )
    .map_err(refused)?;
    if int(&row["version"]) != act.version {
        return Err(refused(RewardError::VersionConflict));
    }
    Ok(row)
}

/// Commits an operator's refund of a reward: `refunded`, `refund_status` `requested`, the review reason kept to put back
/// if Stripe refuses it, and its first read due now. A retry after a refusal is the next attempt, with a key of its own.
fn commit_reward_refund(sql: &SqlStorage, act: &Act, now: i64) -> R<Value> {
    let row = refund_rows(sql, act)?;
    let id = act.id.as_str();
    let reason = text(&row["review_reason"]).unwrap_or_else(|| REVIEW_TRANSFER_UNKNOWN.into());
    let attempt = rows(
        sql,
        "SELECT attempt FROM idea_reward_refund WHERE reward_id = ?",
        vec![id.into()],
    )?
    .first()
    .map_or(1, |r| int(&r["attempt"]) + 1);
    exec(
        sql,
        "INSERT OR REPLACE INTO idea_reward_refund (reward_id, review_reason, amount_minor, requested_by, requested_at, attempt,
           first_called_at, due_read_at, read_failures) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 0)",
        vec![
            id.into(),
            reason.into(),
            int(&row["final_minor"]).into(),
            act.operator.as_str().into(),
            now.into(),
            attempt.into(),
            now.into(),
        ],
    )?;
    exec(
        sql,
        "UPDATE idea_reward SET status = 'refunded', refund_status = 'requested', refund_id = NULL, review_reason = NULL,
           version = version + 1, updated_at = ? WHERE id = ?",
        vec![now.into(), id.into()],
    )?;
    let payee = text(&row["payee_person_id"]).unwrap_or_default();
    reward_event(sql, REFUNDED, &act.operator, &payee, now)?;
    answer_reward(sql, act, now)
}

/// A round refund's checks on the rows: core's `decide_round_refund`, then the round's current `version`. Answers the
/// amount and the round.
fn round_refund_rows(sql: &SqlStorage, act: &Act) -> R<(i64, Value)> {
    let row = round_row(sql, &act.id)?.ok_or_else(ApiError::not_found)?;
    let amount = decide_round_refund(
        act.switches,
        &round_of(&row)?,
        refund_status_of(&row),
        int(&row["refund_minor"]),
        &act.operator,
        row["funder_id"].as_str().unwrap_or_default(),
    )
    .map_err(refused)?;
    if int(&row["version"]) != act.version {
        return Err(refused(RewardError::VersionConflict));
    }
    Ok((amount, row))
}

/// Commits an operator's round refund: a `needs_review` round `closed` (`operator_refund`) with its whole payment asked
/// back, or a closed round's refused refund asked again as the next attempt; `requested`, with a fresh replay window and
/// its read due now. The round's upkeep asks Stripe.
fn commit_round_refund(sql: &SqlStorage, act: &Act, now: i64) -> R<Value> {
    let (amount, row) = round_refund_rows(sql, act)?;
    let id = act.id.as_str();
    let closes = status_of(&row)? == RoundStatus::NeedsReview && refund_status_of(&row).is_none();
    if closes {
        exec(
            sql,
            "UPDATE idea_round SET status = 'closed', closed_at = ?, close_reason = 'operator_refund', refund_minor = ?,
               refund_status = 'requested', refund_id = NULL, version = version + 1, updated_at = ? WHERE id = ?",
            vec![now.into(), amount.into(), now.into(), id.into()],
        )?;
    } else {
        exec(
            sql,
            "UPDATE idea_round SET refund_status = 'requested', refund_id = NULL, version = version + 1, updated_at = ?
               WHERE id = ?",
            vec![now.into(), id.into()],
        )?;
        exec(
            sql,
            "INSERT INTO idea_round_refund_retry (round_id, attempt, updated_at) VALUES (?, 2, ?)
               ON CONFLICT (round_id) DO UPDATE SET attempt = attempt + 1, updated_at = excluded.updated_at",
            vec![id.into(), now.into()],
        )?;
    }
    exec(
        sql,
        "UPDATE idea_round_upkeep SET refund_first_called_at = NULL WHERE round_id = ?",
        vec![id.into()],
    )?;
    set_due(sql, id, Some(now), 0)?;
    // `idea_round.closed` only when this closes the round, the branch above that does; a retry of a refused refund, of a
    // closed round or one still in review, records no second close.
    if closes {
        let funder = text(&row["funder_id"]).unwrap_or_default();
        round_event(sql, CLOSED, &act.operator, &funder, now)?;
    }
    let row = round_row(sql, id)?.ok_or_else(|| ApiError::internal("a round not kept"))?;
    let answer = round_json(&row)?;
    store_answer(sql, &act.operator, &act.key, &act.hash, &answer, now)?;
    Ok(answer)
}

/// A reward refund's outcome, kept on a reward still `refunded` and `requested`: its ID once Stripe made it, then
/// `refunded` once a read says `succeeded`, which settles the round's ledger count lower; or, once Stripe refused or
/// failed it, back to `needs_review` for the reason it was held for, `refund_status` `failed`. Anything else is read again
/// in an hour. No outcome at all is written when a nudge moved its due time from `due_seen`, the one its pass began with
/// (`idea_rewards::due_as_read`, as a round's refund): the refund stays due as the nudge left it, and the next pass reads
/// it again. Answers whether it was still due as read.
fn settle_reward_refund(
    sql: &SqlStorage,
    reward: &str,
    due_seen: Option<i64>,
    refund_id: Option<&str>,
    outcome: Option<RefundStatus>,
    now: i64,
) -> R<bool> {
    let Some(row) = reward_row(sql, reward)? else {
        return Ok(true);
    };
    if row["status"].as_str() != Some("refunded")
        || row["refund_status"].as_str() != Some("requested")
    {
        return Ok(true);
    }
    // A refund Stripe made is kept whatever else happens, so the reward never loses track of it: it's the reward's own
    // object, not an outcome.
    if let Some(id) = refund_id {
        exec(
            sql,
            "UPDATE idea_reward SET refund_id = COALESCE(refund_id, ?) WHERE id = ?",
            vec![id.into(), reward.into()],
        )?;
    }
    // A nudge landed while this read ran: no outcome is settled from it, and the refund stays due as the nudge left it.
    let current = rows(
        sql,
        "SELECT due_read_at FROM idea_reward_refund WHERE reward_id = ?",
        vec![reward.into()],
    )?
    .first()
    .and_then(|r| r["due_read_at"].as_i64());
    if !super::idea_rewards::due_as_read(current, due_seen) {
        return Ok(false);
    }
    let payee = text(&row["payee_person_id"]).unwrap_or_default();
    match outcome {
        Some(RefundStatus::Refunded) => {
            exec(
                sql,
                "UPDATE idea_reward SET refund_status = 'refunded', version = version + 1, updated_at = ? WHERE id = ?",
                vec![now.into(), reward.into()],
            )?;
            exec(
                sql,
                "UPDATE idea_reward_refund SET due_read_at = NULL, read_failures = 0 WHERE reward_id = ?",
                vec![reward.into()],
            )?;
            let round = text(&row["round_id"]).unwrap_or_default();
            let round_now =
                round_row(sql, &round)?.ok_or_else(|| ApiError::internal("a round gone"))?;
            owe_settle(sql, &round, counted(sql, &round_now)?, now)?;
        }
        Some(RefundStatus::Failed) => {
            exec(
                sql,
                "UPDATE idea_reward SET status = 'needs_review', refund_status = 'failed',
                   review_reason = (SELECT review_reason FROM idea_reward_refund WHERE reward_id = ?),
                   version = version + 1, updated_at = ? WHERE id = ?",
                vec![reward.into(), now.into(), reward.into()],
            )?;
            exec(
                sql,
                "UPDATE idea_reward_refund SET due_read_at = NULL, read_failures = 0 WHERE reward_id = ?",
                vec![reward.into()],
            )?;
            reward_event(sql, NEEDS_REVIEW, PODSTER, &payee, now)?;
        }
        _ => {
            exec(
                sql,
                "UPDATE idea_reward_refund SET due_read_at = ?, read_failures = 0 WHERE reward_id = ?",
                vec![(now + OPEN_READ_SLOW_MS).into(), reward.into()],
            )?;
        }
    }
    Ok(true)
}

/// After a failed read or create of a reward refund that began at `due_seen`: read again after a back-off, unless a nudge
/// moved its due time meanwhile.
fn reward_refund_later(sql: &SqlStorage, reward: &str, due_seen: Option<i64>) -> R<()> {
    let Some(row) = rows(
        sql,
        "SELECT due_read_at, read_failures FROM idea_reward_refund WHERE reward_id = ?",
        vec![reward.into()],
    )?
    .into_iter()
    .next() else {
        return Ok(());
    };
    if row["due_read_at"].as_i64() != due_seen {
        return Ok(());
    }
    let failures = int(&row["read_failures"]) + 1;
    exec(
        sql,
        "UPDATE idea_reward_refund SET due_read_at = ?, read_failures = ? WHERE reward_id = ?",
        vec![
            next_read_after_failure(failures, now()).into(),
            failures.into(),
            reward.into(),
        ],
    )
}

/// The 60-day rule (the owner's Q6), in one transaction: rewards still `awaiting_payee` past their date go to
/// `needs_review` (`payee_not_ready_sixty_days`), for an operator, who may refund the funder. Never to anyone else.
fn sixty_day_reviews(sql: &SqlStorage, at: i64) -> R<()> {
    for row in rows(
        sql,
        "SELECT id, status, payee_ready_by, payee_person_id FROM idea_reward
           WHERE status = 'awaiting_payee' AND payee_ready_by <= ? ORDER BY payee_ready_by, id LIMIT ?",
        vec![at.into(), PER_PASS.into()],
    )? {
        if !payee_overdue(reward_status(&row)?, row["payee_ready_by"].as_i64(), at) {
            continue;
        }
        let id = text(&row["id"]).unwrap_or_default();
        exec(
            sql,
            "UPDATE idea_reward SET status = 'needs_review', review_reason = ?, version = version + 1, updated_at = ?
               WHERE id = ? AND status = 'awaiting_payee'",
            vec![
                REVIEW_PAYEE_NOT_READY_SIXTY_DAYS.into(),
                at.into(),
                id.as_str().into(),
            ],
        )?;
        reward_event(
            sql,
            NEEDS_REVIEW,
            PODSTER,
            row["payee_person_id"].as_str().unwrap_or_default(),
            at,
        )?;
        log("payee_review", &id, REVIEW_PAYEE_NOT_READY_SIXTY_DAYS);
    }
    Ok(())
}

/// Reads a charge's dispute state and refunded amount: `None` for a charge not disputed. A read that fails, or doesn't say,
/// is a failure, and nothing is decided on it.
async fn read_charge(
    stripe: &Stripe,
    charge: &str,
) -> std::result::Result<(Option<DisputeSeen>, i64), Failure> {
    let answer = stripe.read(ReadKind::Charge, charge).await?;
    let refunded = answer["amount_refunded"]
        .as_i64()
        .filter(|n| *n >= 0)
        .ok_or(Failure::Unreadable)?;
    let dispute = match answer["disputed"].as_bool() {
        Some(false) => None,
        Some(true) => {
            let (items, more) = stripe.list(ListKind::DisputesByCharge, charge).await?;
            // A page that isn't the whole list reads as open.
            dispute_from_list(items.iter().map(|d| d["status"].as_str()), more)
        }
        None => return Err(Failure::Unreadable),
    };
    Ok((dispute, refunded))
}

impl Workspace {
    /// `crate::operator_idea_rewards`'s calls: the queue, a confirm, a reward's refund and a round's refund.
    pub(super) async fn idea_reward_operator(&self, mut req: Request) -> R<Value> {
        let body: Value =
            serde_json::from_str(&req.text().await?).map_err(|_| ApiError::invalid_argument())?;
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? {
            return Err(ApiError::not_found());
        }
        self.migrate_if_needed()?;
        let operator = text(&body["operator"]).ok_or_else(ApiError::invalid_argument)?;
        // The room decides again that the caller is an operator, from the deployment's `OPERATORS`.
        let operators = crate::moderation::configured_operators(&self.env);
        let is_operator = podster_policy::moderation::is_operator(
            "person",
            &operator,
            &podster_policy::moderation::parse_operators(&operators),
        );
        if !podster_policy::idea_rewards::may_operate(PrincipalKind::Person, is_operator) {
            return Err(ApiError::not_found());
        }
        let switches = idea_ledger::switches(&self.env);
        switches.check_test_key().map_err(refused)?;
        let action = body["action"].as_str().unwrap_or_default().to_string();
        if action == "queue" {
            return queue(&sql, &room_id(&sql)?);
        }
        let field = |name: &str| text(&body[name]).ok_or_else(ApiError::invalid_argument);
        let act = Rc::new(Act {
            id: field("id")?,
            operator,
            version: body["version"]
                .as_i64()
                .ok_or_else(ApiError::invalid_argument)?,
            key: field("key")?,
            hash: field("hash")?,
            switches,
        });
        if let Some(answer) = stored_answer(&sql, &act.operator, &act.key, &act.hash, now())? {
            return Ok(answer);
        }
        match action.as_str() {
            "confirm" => self.confirm_reward(act).await,
            "refund_reward" => self.refund_reward(act).await,
            "refund_round" => self.refund_round(act).await,
            "read_round_charge" => self.read_round_charge(act).await,
            _ => Err(ApiError::not_found()),
        }
    }

    /// `confirmIdeaRewardTransfer`: the rows, then fresh reads of the round's payment and the payee, then the attempt, the
    /// transfer and what came of it.
    async fn confirm_reward(&self, act: Rc<Act>) -> R<Value> {
        let sql = self.state.storage().sql();
        let (made, row) = confirm_rows(&sql, &act, now())?;
        if made == ConfirmMove::GiveUp {
            let (store, held) = (sql.clone(), act.clone());
            let answer = payment_release::in_transaction(&self.state, move || {
                to_review(&store, &held, made, REVIEW_TRANSFER_UNKNOWN, now())
            })?;
            log("confirm", &act.id, "transfer_outcome_unknown");
            return Ok(answer);
        }
        let stripe = self
            .stripe()
            .ok_or_else(|| refused(RewardError::RewardsOff))?;
        let ready = self.before_reward_transfer(&stripe, &row, made).await?;
        match ready.gate {
            TransferGate::NotFunded => {
                log("confirm", &act.id, "not_funded");
                return Err(refused(RewardError::NotFunded));
            }
            TransferGate::Locked => {
                log("confirm", &act.id, "charge_held");
                return Err(refused(RewardError::PaymentLocked));
            }
            TransferGate::AwaitPayee => {
                let (store, held) = (sql.clone(), act.clone());
                let answer = payment_release::in_transaction(&self.state, move || {
                    await_payee(&store, &held, made, now())
                })?;
                log("confirm", &act.id, "awaiting_payee");
                return Ok(answer);
            }
            TransferGate::Review(reason) => {
                let (store, held) = (sql.clone(), act.clone());
                let answer = payment_release::in_transaction(&self.state, move || {
                    to_review(&store, &held, made, reason, now())
                })?;
                log("confirm", &act.id, reason);
                return Ok(answer);
            }
            TransferGate::Go => {}
        }
        let ConfirmMove::Transfer { attempt, .. } = made else {
            return Err(ApiError::internal("an attempt that isn't a transfer"));
        };
        {
            let (store, held, account) = (sql.clone(), act.clone(), ready.account.clone());
            payment_release::in_transaction(&self.state, move || {
                begin_attempt(&store, &held, made, &account, now())
            })?;
        }
        let round = text(&row["round_id"]).unwrap_or_default();
        let (outcome, transfer) = self
            .make_reward_transfer(&stripe, &act.id, &round, attempt, &ready)
            .await;
        let (store, held) = (sql.clone(), act.clone());
        let answer = payment_release::in_transaction(&self.state, move || {
            finish_attempt(&store, &held, attempt, outcome, transfer.as_deref(), now())
        })?;
        log(
            "confirm",
            &act.id,
            match outcome {
                TransferOutcome::Created => "transferred",
                TransferOutcome::Failed => "transfer_failed",
                TransferOutcome::Unknown => "transfer_unknown",
            },
        );
        if outcome == TransferOutcome::Created {
            // The payout nudges' route to this reward ("Paid out"); a write that fails is made again on its next search.
            if self
                .index_reward_payout(&ready.account, &act.id)
                .await
                .is_err()
            {
                log("payout_index", &act.id, "failed");
            }
            if let Err(error) = self.settle_owed_rounds().await {
                console_error!("idea round settle failed: {:?}", error.code());
            }
            self.arm(false, false).await?;
        }
        answer.ok_or_else(|| ApiError::api(502, "provider_unavailable"))
    }

    /// The reads just before a transfer: the round's PaymentIntent and charge fresh from Stripe (what the charge shows is
    /// recorded as the round's hold), and the payee's standing fresh from their own object, which reads their account from
    /// Stripe now. A read that fails answers `provider_unavailable` and moves nothing.
    async fn before_reward_transfer(
        &self,
        stripe: &Stripe,
        row: &Value,
        made: ConfirmMove,
    ) -> R<Ready> {
        let sql = self.state.storage().sql();
        let amount = int(&row["final_minor"]);
        let unfunded = Ready {
            gate: TransferGate::NotFunded,
            account: String::new(),
            charge: String::new(),
            amount,
        };
        let (Some(intent), Some(charge)) = (text(&row["round_intent"]), text(&row["round_charge"]))
        else {
            return Ok(unfunded);
        };
        let read = stripe
            .read(ReadKind::PaymentIntent, &intent)
            .await
            .map_err(payments::unavailable)?;
        let intent_succeeded = read["status"].as_str() == Some("succeeded");
        let amount_matches = read["currency"].as_str() == Some("usd")
            && read["amount_received"].as_i64() == Some(int(&row["round_received"]));
        let charge_matches = read["latest_charge"].as_str() == Some(charge.as_str());
        let mut charge_held = false;
        if intent_succeeded && amount_matches && charge_matches {
            let (dispute, refunded) = read_charge(stripe, &charge)
                .await
                .map_err(payments::unavailable)?;
            let round_id = text(&row["round_id"]).unwrap_or_default();
            let round = round_row(&sql, &round_id)?.ok_or_else(ApiError::not_found)?;
            let hold = charge_hold(dispute, refunded, podster_refunded(&sql, &round)?);
            let (store, id) = (sql.clone(), round_id.clone());
            transaction_sync(&self.state, move || record_hold(&store, &id, hold, now()))?;
            charge_held = hold.is_some();
        }
        let payee = text(&row["payee_person_id"]).unwrap_or_default();
        let standing = self.payee_fresh(&payee).await?;
        // Nothing is decided on an older read of the payee's account.
        if !standing.fresh && (standing.ready || standing.approved) {
            return Err(ApiError::api(502, "provider_unavailable"));
        }
        let repeat = matches!(made, ConfirmMove::Transfer { repeat: true, .. });
        let account = standing.account.clone().unwrap_or_default();
        let gate = gate_transfer(&BeforeTransfer {
            intent_succeeded,
            amount_matches,
            charge_matches,
            charge_held,
            payee_ready: standing.ready && standing.account.is_some(),
            same_account: standing.account.is_some()
                && standing.account.as_deref() == row["payee_account_id"].as_str(),
            repeat,
        });
        Ok(Ready {
            gate,
            account,
            charge,
            amount,
        })
    }

    /// Asks Stripe for the attempt's transfer, keyed by the reward and the attempt. Answers what came of it, and the
    /// transfer's ID when it was made.
    async fn make_reward_transfer(
        &self,
        stripe: &Stripe,
        reward: &str,
        round: &str,
        attempt: i64,
        ready: &Ready,
    ) -> (TransferOutcome, Option<String>) {
        let Some(fields) =
            policy::reward_transfer_fields(round, ready.amount, &ready.account, &ready.charge)
        else {
            return (transfer_outcome(false, None, None, false), None);
        };
        let fields: Vec<(&str, &str)> = fields.iter().map(|(n, v)| (*n, v.as_str())).collect();
        let answer = stripe
            .write_taking(
                policy::TRANSFERS_PATH,
                &fields,
                reward,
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

    /// Reads the round's charge for an operator's refund, records what it shows as the round's hold, and answers whether a
    /// refund may be asked for now: nothing held, and no more refunded than Podster accounts for.
    async fn refund_allowed(&self, stripe: &Stripe, round: &Value) -> R<bool> {
        let sql = self.state.storage().sql();
        let Some(charge) = text(&round["charge_id"]) else {
            return Ok(false);
        };
        let (dispute, refunded) = read_charge(stripe, &charge)
            .await
            .map_err(payments::unavailable)?;
        let accounted = podster_refunded(&sql, round)?;
        let hold = charge_hold(dispute, refunded, accounted);
        let (store, id) = (sql.clone(), text(&round["id"]).unwrap_or_default());
        transaction_sync(&self.state, move || record_hold(&store, &id, hold, now()))?;
        Ok(hold.is_none() && refund_clear(refunded, accounted))
    }

    /// Just before a refund's first create, from the alarm or a command (the security review of PR 1145): a fresh read of
    /// the round's charge, held to what Podster has actually had Stripe make (`podster_made_refunds`), not what it only
    /// requested. Stripe must show no dispute and no more refunded than that; otherwise what it shows is recorded as the
    /// round's hold and nothing is created. A round with no charge kept fails closed. A read that fails is an error, and
    /// the create waits.
    pub(super) async fn first_refund_clear(&self, stripe: &Stripe, round: &Value) -> R<bool> {
        let sql = self.state.storage().sql();
        let Some(charge) = text(&round["charge_id"]) else {
            return Ok(false);
        };
        let (dispute, refunded) = read_charge(stripe, &charge)
            .await
            .map_err(payments::unavailable)?;
        let made = podster_made_refunds(&sql, round)?;
        let hold = charge_hold(dispute, refunded, made);
        let id = text(&round["id"]).unwrap_or_default();
        let (store, rid) = (sql.clone(), id.clone());
        transaction_sync(&self.state, move || record_hold(&store, &rid, hold, now()))?;
        if hold.is_some() {
            log(
                "refund_check",
                &id,
                hold.map_or("nothing_held", RoundHold::name),
            );
        }
        Ok(hold.is_none() && refund_clear(refunded, made))
    }

    /// `readIdeaRoundChargeAsOperator`: core's checks on the rows first (a round held or owing a read of its charge, at its
    /// version, never its funder), then one read of the charge from Stripe now, then what it shows recorded as the round's
    /// hold, or none, with no read owed after, in one transaction. It moves no money. When, and only when, the read lifts
    /// the hold (the round was held or owed a read, and now holds nothing), it records [`HOLD_LIFTED`] naming the operator,
    /// in the same transaction; a read that keeps or changes the hold records no event. A read that fails
    /// changes nothing (`provider_unavailable`), so the hold and any owed read stay. A read a nudge or another read
    /// overtook (the hold row or the round's due time moved meanwhile) records nothing either: the answer shows the round as
    /// it is, its read still owed, and isn't kept under the key, so asking again reads again.
    async fn read_round_charge(&self, act: Rc<Act>) -> R<Value> {
        let sql = self.state.storage().sql();
        let row = round_row(&sql, &act.id)?.ok_or_else(ApiError::not_found)?;
        let seen = hold_seen(&sql, &act.id)?;
        reread_rows(&row, &seen, &act).map_err(refused)?;
        let stripe = self
            .stripe()
            .ok_or_else(|| refused(RewardError::RewardsOff))?;
        let charge = text(&row["charge_id"]).unwrap_or_default();
        let (dispute, refunded) = match read_charge(&stripe, &charge).await {
            Ok(read) => read,
            Err(failure) => {
                log("charge_reread", &act.id, "read_failed");
                return Err(payments::unavailable(failure));
            }
        };
        let (store, held) = (sql.clone(), act.clone());
        let due_seen = row["due_read_at"].as_i64();
        let outcome = payment_release::in_transaction(&self.state, move || {
            let current = round_row(&store, &held.id)?.ok_or_else(ApiError::not_found)?;
            let now_seen = hold_seen(&store, &held.id)?;
            let overtaken = now_seen != seen
                || !super::idea_rewards::due_as_read(current["due_read_at"].as_i64(), due_seen)
                || reread_rows(&current, &now_seen, &held).is_err();
            if overtaken {
                return Ok((operator_round(&store, &held.id)?, "overtaken"));
            }
            let hold = charge_hold(dispute, refunded, podster_refunded(&store, &current)?);
            let at = now();
            record_hold(&store, &held.id, hold, at)?;
            // Lifting a hold unblocks transfers, so the room keeps which operator's read did it, IDs only. `now_seen` is what
            // core just checked was held or owed a read.
            if hold.is_none() {
                let lifted = now_seen.0.as_str().unwrap_or(READ_OWED);
                hold_lifted_event(&store, &held.id, &held.operator, lifted, at)?;
            }
            let answer = operator_round(&store, &held.id)?;
            store_answer(&store, &held.operator, &held.key, &held.hash, &answer, at)?;
            Ok((answer, hold.map_or("nothing_held", RoundHold::name)))
        })?;
        log("charge_reread", &act.id, outcome.1);
        Ok(outcome.0)
    }

    /// `refundIdeaRewardAsOperator`: the rows, a fresh read of the round's charge, the commit, then the refund asked for at
    /// once (the alarm asks again if Stripe didn't answer).
    async fn refund_reward(&self, act: Rc<Act>) -> R<Value> {
        let sql = self.state.storage().sql();
        let row = refund_rows(&sql, &act)?;
        let stripe = self
            .stripe()
            .ok_or_else(|| refused(RewardError::RewardsOff))?;
        let round_id = text(&row["round_id"]).unwrap_or_default();
        let round = round_row(&sql, &round_id)?.ok_or_else(ApiError::not_found)?;
        if text(&round["payment_intent_id"]).is_none()
            || !self.refund_allowed(&stripe, &round).await?
        {
            log("refund_reward", &act.id, "refund_unclear");
            return Err(refused(RewardError::PaymentLocked));
        }
        let (store, held) = (sql.clone(), act.clone());
        let answer = payment_release::in_transaction(&self.state, move || {
            commit_reward_refund(&store, &held, now())
        })?;
        log("refund_reward", &act.id, "requested");
        if let Err(error) = self.reward_refund_pass(&stripe, &act.id).await {
            console_error!("idea reward refund failed: {:?}", error.code());
        }
        if let Err(error) = self.settle_owed_rounds().await {
            console_error!("idea round settle failed: {:?}", error.code());
        }
        self.arm(false, false).await?;
        Ok(match reward_row(&sql, &act.id)? {
            Some(row) => super::idea_rewards::reward_json(&row, true),
            None => answer,
        })
    }

    /// `refundIdeaRoundAsOperator`: the rows, a fresh read of the round's charge, the commit, then the round's own upkeep
    /// asks Stripe at once.
    async fn refund_round(&self, act: Rc<Act>) -> R<Value> {
        let sql = self.state.storage().sql();
        let (_, row) = round_refund_rows(&sql, &act)?;
        let stripe = self
            .stripe()
            .ok_or_else(|| refused(RewardError::RewardsOff))?;
        if text(&row["payment_intent_id"]).is_none() || !self.refund_allowed(&stripe, &row).await? {
            log("refund_round", &act.id, "refund_unclear");
            return Err(refused(RewardError::PaymentLocked));
        }
        let (store, held) = (sql.clone(), act.clone());
        let answer = payment_release::in_transaction(&self.state, move || {
            commit_round_refund(&store, &held, now())
        })?;
        log("refund_round", &act.id, "requested");
        let started = now();
        if let Err(error) = self.round_pass(&stripe, &act.id, act.switches).await {
            console_error!("idea round refund failed: {:?}", error.code());
        }
        let (store, id) = (sql.clone(), act.id.clone());
        transaction_sync(&self.state, move || {
            super::idea_rewards::back_off_if_still_due(&store, &id, started)
        })?;
        if let Err(error) = self.settle_owed_rounds().await {
            console_error!("idea round settle failed: {:?}", error.code());
        }
        self.arm(false, false).await?;
        Ok(match round_row(&sql, &act.id)? {
            Some(row) => round_json(&row)?,
            None => answer,
        })
    }

    /// [`settle_reward_refund`] in its own transaction, answering `word` for the log, or `nudged` when a nudge moved the
    /// refund's due time while its pass ran and nothing was settled.
    fn settle_reward_refund_as(
        &self,
        sql: &SqlStorage,
        reward: &str,
        due_seen: Option<i64>,
        refund_id: Option<&str>,
        outcome: Option<RefundStatus>,
        word: &'static str,
    ) -> R<&'static str> {
        let kept = Rc::new(RefCell::new(true));
        let (slot, store, id, refund) = (
            kept.clone(),
            sql.clone(),
            reward.to_string(),
            refund_id.map(str::to_string),
        );
        transaction_sync(&self.state, move || {
            *slot.borrow_mut() =
                settle_reward_refund(&store, &id, due_seen, refund.as_deref(), outcome, now())?;
            Ok(())
        })?;
        let settled = *kept.borrow();
        Ok(if settled { word } else { "nudged" })
    }

    /// One reward refund's work: the create under its attempt's key (only within the 23 hours Stripe keeps it, past which an
    /// outcome never learned is `failed`, never sent again), or a read of the refund Stripe made. Answers a word for the log.
    async fn reward_refund_pass(&self, stripe: &Stripe, reward: &str) -> R<&'static str> {
        let sql = self.state.storage().sql();
        let found = rows(
            &sql,
            "SELECT w.status, w.refund_status, w.refund_id, w.round_id, f.amount_minor, f.attempt, f.due_read_at,
               f.first_called_at, r.payment_intent_id FROM idea_reward w JOIN idea_reward_refund f ON f.reward_id = w.id
               JOIN idea_round r ON r.id = w.round_id WHERE w.id = ?",
            vec![reward.into()],
        )?;
        let Some(row) = found.first() else {
            return Ok("no_refund");
        };
        let due_seen = row["due_read_at"].as_i64();
        let id = reward.to_string();
        if row["status"].as_str() != Some("refunded")
            || row["refund_status"].as_str() != Some("requested")
        {
            let store = sql.clone();
            transaction_sync(&self.state, move || {
                exec(
                    &store,
                    "UPDATE idea_reward_refund SET due_read_at = NULL WHERE reward_id = ?",
                    vec![id.into()],
                )
            })?;
            return Ok("nothing_due");
        }
        let round = text(&row["round_id"]).unwrap_or_default();
        let amount = int(&row["amount_minor"]);
        let Some(intent) = text(&row["payment_intent_id"]) else {
            return self.settle_reward_refund_as(
                &sql,
                &id,
                due_seen,
                None,
                Some(RefundStatus::Failed),
                "no_intent",
            );
        };
        let held = text(&row["refund_id"]);
        // Before the first create, the charge is read again, as for a round's refund.
        if held.is_none() && row["first_called_at"].is_null() {
            let round_now = round_row(&sql, &round)?.ok_or_else(ApiError::not_found)?;
            if !self.first_refund_clear(stripe, &round_now).await? {
                return self.settle_reward_refund_as(
                    &sql,
                    &id,
                    due_seen,
                    None,
                    Some(RefundStatus::Failed),
                    "refund_unclear",
                );
            }
        }
        if held.is_none() {
            let (store, rid, at) = (sql.clone(), id.clone(), now());
            let allowed = payment_release::in_transaction(&self.state, move || {
                exec(
                    &store,
                    "UPDATE idea_reward_refund SET first_called_at = COALESCE(first_called_at, ?) WHERE reward_id = ?",
                    vec![at.into(), rid.as_str().into()],
                )?;
                let first = rows(
                    &store,
                    "SELECT first_called_at FROM idea_reward_refund WHERE reward_id = ?",
                    vec![rid.as_str().into()],
                )?
                .first()
                .and_then(|r| r["first_called_at"].as_i64());
                Ok(podster_core::idea_rewards::refund_replay_allowed(first, at))
            })?;
            if !allowed {
                return self.settle_reward_refund_as(
                    &sql,
                    &id,
                    due_seen,
                    None,
                    Some(RefundStatus::Failed),
                    "refund_outcome_unknown",
                );
            }
        }
        let answer = match &held {
            Some(refund) => {
                // Indexed again on each read, so a refund whose index write failed is still found by its nudges.
                if self.index_round(refund, &round).await.is_err() {
                    log("refund_index", reward, "failed");
                }
                stripe.read(ReadKind::Refund, refund).await
            }
            None => {
                let fields = policy::reward_refund_fields(reward, &intent, amount)
                    .ok_or_else(|| ApiError::internal("a refund that can't be asked for"))?;
                let fields: Vec<(&str, &str)> =
                    fields.iter().map(|(n, v)| (*n, v.as_str())).collect();
                stripe
                    .write_taking(
                        policy::REFUNDS_PATH,
                        &fields,
                        reward,
                        &reward_refund_step(int(&row["attempt"])),
                        |answer| payment_refunds::refund_answer_ok(answer, amount, &intent),
                    )
                    .await
            }
        };
        let store = sql.clone();
        match answer {
            Ok(answer) if payment_refunds::refund_answer_ok(&answer, amount, &intent) => {
                let refund = text(&answer["id"]);
                // A refund made is indexed under its round so its nudges find the room; the reward keeps it whatever the
                // index says, and the next read indexes it again.
                if let (None, Some(made)) = (&held, refund.as_deref()) {
                    if self.index_round(made, &round).await.is_err() {
                        log("refund_index", reward, "failed");
                    }
                }
                let outcome = refund_read(answer["status"].as_str());
                self.settle_reward_refund_as(
                    &store,
                    &id,
                    due_seen,
                    refund.as_deref(),
                    outcome,
                    "refund_read",
                )
            }
            Err(Failure::Status(status))
                if held.is_none() && podster_core::payments::create_refused(status) =>
            {
                self.settle_reward_refund_as(
                    &store,
                    &id,
                    due_seen,
                    None,
                    Some(RefundStatus::Failed),
                    "refund_refused",
                )
            }
            _ => {
                transaction_sync(&self.state, move || {
                    reward_refund_later(&store, &id, due_seen)
                })?;
                Ok("refund_unknown")
            }
        }
    }

    /// The alarm's part for promised rewards, only while the key is a test key: the 60-day reviews, then reward refunds due,
    /// a few at a time. A pass that errors backs off, never running again at once.
    pub(super) async fn idea_reward_upkeep(&self, stripe: &Stripe, switches: Switches) -> R<()> {
        let sql = self.state.storage().sql();
        switches.check_test_key().map_err(refused)?;
        let started = now();
        let store = sql.clone();
        transaction_sync(&self.state, move || sixty_day_reviews(&store, started))?;
        let due = rows(
            &sql,
            "SELECT reward_id, due_read_at FROM idea_reward_refund WHERE due_read_at IS NOT NULL AND due_read_at <= ?
               ORDER BY due_read_at, reward_id LIMIT ?",
            vec![started.into(), PER_PASS.into()],
        )?;
        for found in due {
            let Some(reward) = text(&found["reward_id"]) else {
                continue;
            };
            let outcome = self.reward_refund_pass(stripe, &reward).await;
            if outcome.is_err() {
                let (store, id, seen) =
                    (sql.clone(), reward.clone(), found["due_read_at"].as_i64());
                transaction_sync(&self.state, move || reward_refund_later(&store, &id, seen))?;
            }
            log("refund", &reward, outcome.as_ref().map_or("error", |o| o));
        }
        // Transferred rewards' payouts ("Paid out", section 11.11).
        self.reward_payout_upkeep(stripe, started).await
    }

    /// A read of a round's charge a nudge owed (slice R7): what it shows, a dispute or a refund made outside Podster, is
    /// recorded as the round's hold, and nothing is owed after. Nothing to read without an owed read or a charge. A read
    /// that fails is answered as such, and the read stays owed. Nor is a read recorded when a nudge moved the round's due
    /// time from `due_seen`, the one its pass began with: the read stays owed for the next pass, and the answer is `true`
    /// (nudged), so the pass stops there.
    pub(super) async fn owed_charge_read(
        &self,
        stripe: &Stripe,
        round: &Value,
        due_seen: Option<i64>,
    ) -> std::result::Result<bool, Failure> {
        let sql = self.state.storage().sql();
        let id = text(&round["id"]).unwrap_or_default();
        let owed = rows(
            &sql,
            "SELECT 1 FROM idea_round_hold WHERE round_id = ? AND read_owed = 1",
            vec![id.as_str().into()],
        )
        .map_err(|_| Failure::Unreadable)?;
        if owed.is_empty() {
            return Ok(false);
        }
        let Some(charge) = text(&round["charge_id"]) else {
            let store = sql.clone();
            transaction_sync(&self.state, move || {
                exec(
                    &store,
                    "UPDATE idea_round_hold SET read_owed = 0 WHERE round_id = ?",
                    vec![id.into()],
                )
            })
            .map_err(|_| Failure::Unreadable)?;
            return Ok(false);
        };
        let (dispute, refunded) = read_charge(stripe, &charge).await?;
        let accounted = podster_refunded(&sql, round).map_err(|_| Failure::Unreadable)?;
        let hold = charge_hold(dispute, refunded, accounted);
        let (store, rid) = (sql.clone(), id.clone());
        let kept = Rc::new(RefCell::new(true));
        let slot = kept.clone();
        transaction_sync(&self.state, move || {
            // A nudge that landed while the charge was read keeps the read owed and the round due: nothing is recorded
            // from a read older than what Stripe said since.
            let current = super::idea_rewards::round_row(&store, &rid)?
                .and_then(|r| r["due_read_at"].as_i64());
            if !super::idea_rewards::due_as_read(current, due_seen) {
                *slot.borrow_mut() = false;
                return Ok(());
            }
            record_hold(&store, &rid, hold, now())
        })
        .map_err(|_| Failure::Unreadable)?;
        log(
            "charge_read",
            &id,
            if *kept.borrow() {
                hold.map_or("nothing_held", RoundHold::name)
            } else {
                "nudged"
            },
        );
        let nudged = !*kept.borrow();
        Ok(nudged)
    }
}
