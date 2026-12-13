//! Paid out for idea rewards (issue 919 phase 2; docs/spec/IDEAS.md sections 7.5 and 11.11): a `transferred` reward
//! becomes `paid_out`, final, once Podster reads the payee's bank payout that carried its transfer as `paid`. It is paid
//! tasks' "Paid out" (PR 1171) applied to a reward: the same search of the payee's connected account
//! (`super::payment_payout::search`) and the same pure rules (`podster_core::payment_payout`, through
//! `podster_core::idea_rewards`'s reward wrappers), never a copy. Podster made the transfer and never makes a payout: this
//! only reads, with the restricted test key, from the account the transfer was made to (`idea_reward.payee_account_id`,
//! recorded at the operator's confirm), and moves nothing but the reward's record.
//!
//! - **When.** A reward that became `transferred` is due its first search six hours on (`idea_reward_payout_read`, room
//!   step 128), then every six hours while it stays `transferred`, or at once after a payout nudge. The room's alarm searches
//!   a few at a time, only while the key is a test key, and the kill switches don't stop it (section 7.6: reads and nudges
//!   keep working while `IDEA_REWARDS` is off).
//! - **The search.** The reward's transfer is read from Stripe; it must still name the recorded account as its destination,
//!   and its `destination_payment` is what a payout's balance transaction must name. The account's payouts since the
//!   transfer are listed, oldest first, automatic ones only; a failed or canceled payout's money is followed to the payout
//!   that carries it back. At most five pages of payouts and ten payouts' transactions a read; past either, nothing moves.
//! - **What moves.** A `paid` payout makes the reward `paid_out`, final, with an ID-only `idea_reward.paid_out` event, subject
//!   the payee, as `idea_reward.transferred` goes. Any other state only updates `payout_status`. While the round's charge is
//!   held for a dispute, a paid payout is only recorded and the reward stays `transferred`. A reward still `transferred`
//!   with no paid payout 60 days after its transfer goes to `needs_review` (`payout_unmatched_sixty_days`), on the
//!   operators' queue, where no refund or transfer is possible (its money left Podster); nothing searches it after that.
//!   Nothing is ever moved back.
//! - **A payout nudge** names a payout Podster never made. The API routes it by the account's own row to the person, then
//!   by this module's index rows (`stripe_object_index`, kind `idea_reward_payout`, keyed `<account>/<reward>`, written at
//!   the transfer and again on each search) to each room, which marks due only its rewards still `transferred` to that
//!   account. The index authorizes nothing: the room checks the reward against its own record.
//!
//! Logs carry the reward's ID and fixed codes. Never an amount, an account, a payout or anything else Stripe answered.
use super::idea_reward_payouts::reward_event;
use super::idea_rewards::{now, room_id};
use super::payment_payout::search;
use super::*;
use crate::stripe::Stripe;
use podster_core::idea_rewards::{
    observe_reward_payout, payout_read_due, reward_unmatched_too_long, PayoutMove, PayoutState,
    RewardStatus, PAYOUT_RECHECK_MS, REVIEW_PAYOUT_UNMATCHED,
};
use podster_core::stripe_nudges::{acts_on, is_account_id, Outcome};
use podster_egress::stripe::ReadKind;

const PAID_OUT: &str = "idea_reward.paid_out";
const NEEDS_REVIEW: &str = "idea_reward.needs_review";
/// The actor of what a read of Stripe did: Podster itself, never a person.
const PODSTER: &str = "podster";
/// Rewards searched in one alarm pass: each search is at most 16 calls (the transfer and 15 lists).
const PER_PASS: i64 = 3;
/// The most rewards one payout nudge may name in one room, as for paid tasks.
const MAX_NUDGED: usize = 50;

fn log(id: &str, outcome: &str) {
    console_log!(
        "{}",
        json!({ "at": "idea_rewards.payout", "id": id, "outcome": outcome })
    );
}

/// In the transaction that made a reward `transferred`: its payout is first searched for within six hours.
pub(super) fn schedule_first(sql: &SqlStorage, reward: &str, now: i64) -> R<()> {
    let next = now.saturating_add(PAYOUT_RECHECK_MS);
    exec(
        sql,
        "INSERT INTO idea_reward_payout_read (reward_id, due_read_at) VALUES (?, ?)
           ON CONFLICT (reward_id) DO UPDATE SET due_read_at = MIN(COALESCE(due_read_at, excluded.due_read_at), excluded.due_read_at)",
        vec![reward.into(), next.into()],
    )
}

/// The next search's time, in the search's own transaction: six hours on while the reward is still `transferred`, unless
/// a nudge moved the due time during the search, which then stands; none once it's anything else.
fn reschedule(sql: &SqlStorage, reward: &str, due_seen: Option<i64>, now: i64) -> R<()> {
    let found = rows(
        sql,
        "SELECT w.status, r.due_read_at FROM idea_reward w JOIN idea_reward_payout_read r ON r.reward_id = w.id
           WHERE w.id = ?",
        vec![reward.into()],
    )?;
    let Some(row) = found.first() else {
        return Ok(());
    };
    let still = row["status"]
        .as_str()
        .and_then(RewardStatus::from_name)
        .is_some_and(payout_read_due);
    let current = row["due_read_at"].as_i64();
    let next = match (still, current == due_seen) {
        (false, _) => None,
        (true, true) => Some(now.saturating_add(PAYOUT_RECHECK_MS)),
        (true, false) => current,
    };
    exec(
        sql,
        "UPDATE idea_reward_payout_read SET due_read_at = ?, last_read_at = ? WHERE reward_id = ?",
        vec![next.map_or(V::Null, V::from), now.into(), reward.into()],
    )
}

/// In the search's transaction: what the payout found (`seen`) does to the reward as it is now, by core's rules.
fn settle(sql: &SqlStorage, reward: &str, seen: Option<PayoutState>, now: i64) -> R<()> {
    let found = rows(
        sql,
        "SELECT w.status, w.payout_status, w.transferred_at, w.payee_person_id,
           (SELECT h.reason FROM idea_round_hold h WHERE h.round_id = w.round_id) AS hold,
           (SELECT h.read_owed FROM idea_round_hold h WHERE h.round_id = w.round_id) AS read_owed
           FROM idea_reward w WHERE w.id = ? AND w.line_state = 'promised'",
        vec![reward.into()],
    )?;
    let Some(row) = found.first() else {
        return Ok(());
    };
    let status = row["status"]
        .as_str()
        .and_then(RewardStatus::from_name)
        .ok_or_else(|| ApiError::internal("a reward in a state core never writes"))?;
    let recorded = row["payout_status"]
        .as_str()
        .and_then(PayoutState::from_name);
    // The round's charge held for a dispute, open or lost (the hold doesn't tell them apart), or a read of the charge a
    // dispute or refund nudge owed and nobody has made yet: either fails closed, as `payments_open` does.
    let dispute_held = row["hold"].as_str() == Some("dispute") || int(&row["read_owed"]) == 1;
    let payee = text(&row["payee_person_id"]).unwrap_or_default();
    let moved = observe_reward_payout(status, seen, recorded, dispute_held);
    // Sixty days transferred with no paid payout found: operators look in Stripe's Dashboard, and nothing searches it on a
    // schedule any more. Whatever this read saw is recorded first.
    let after = match moved {
        PayoutMove::Seen(state) => Some(state),
        _ => recorded,
    };
    if moved != PayoutMove::PaidOut
        && reward_unmatched_too_long(
            status,
            row["transferred_at"].as_i64(),
            after,
            dispute_held,
            now,
        )
    {
        exec(
            sql,
            "UPDATE idea_reward SET status = 'needs_review', review_reason = ?, payout_status = ?, version = version + 1,
               updated_at = ? WHERE id = ? AND status = 'transferred'",
            vec![
                REVIEW_PAYOUT_UNMATCHED.into(),
                after.map_or(V::Null, |s| V::from(s.name())),
                now.into(),
                reward.into(),
            ],
        )?;
        return reward_event(sql, NEEDS_REVIEW, PODSTER, &payee, now);
    }
    match moved {
        PayoutMove::Stay => {}
        PayoutMove::Seen(state) => exec(
            sql,
            "UPDATE idea_reward SET payout_status = ?, version = version + 1, updated_at = ?
               WHERE id = ? AND status = 'transferred'",
            vec![state.name().into(), now.into(), reward.into()],
        )?,
        PayoutMove::PaidOut => {
            exec(
                sql,
                "UPDATE idea_reward SET status = 'paid_out', payout_status = 'paid', version = version + 1, updated_at = ?
                   WHERE id = ? AND status = 'transferred'",
                vec![now.into(), reward.into()],
            )?;
            reward_event(sql, PAID_OUT, PODSTER, &payee, now)?;
        }
    }
    Ok(())
}

/// The room's side of a payout nudge, in a transaction of its own: of the rewards the index named, those still
/// `transferred` to `payout_account` are due a search now. It never reads `object_id`, the payout, which isn't Podster's.
pub(super) fn mark_due(sql: &SqlStorage, body: &Value, now: i64) -> R<Outcome> {
    let (Some(event_type), Some(account), Some(named)) = (
        body["event_type"].as_str(),
        body["payout_account"].as_str(),
        body["reward_ids"].as_array(),
    ) else {
        return Err(ApiError::invalid_argument());
    };
    if !event_type.starts_with("payout.") || !acts_on(event_type) {
        return Ok(Outcome::EventNotUsed);
    }
    if !is_account_id(account) || named.len() > MAX_NUDGED {
        return Err(ApiError::invalid_argument());
    }
    let mut marked = false;
    for reward in named.iter().filter_map(Value::as_str) {
        let found = rows(
            sql,
            "SELECT r.due_read_at FROM idea_reward w JOIN idea_reward_payout_read r ON r.reward_id = w.id
               WHERE w.id = ? AND w.status = 'transferred' AND w.payee_account_id = ?",
            vec![reward.into(), account.into()],
        )?;
        let Some(record) = found.first() else {
            continue;
        };
        // As a paid task's record (`podster_core::payments::due_after_nudge`): a search scheduled for later is due now, and
        // one already due, which may be under way, is moved on by a millisecond at least, so it runs again after. A search
        // that failed waits its six hours like any other, so nothing here backs off.
        let due =
            podster_core::payments::due_after_nudge(record["due_read_at"].as_i64(), now, false);
        exec(
            sql,
            "UPDATE idea_reward_payout_read SET due_read_at = ? WHERE reward_id = ?",
            vec![due.into(), reward.into()],
        )?;
        marked = true;
    }
    Ok(if marked {
        Outcome::MarkedDue
    } else {
        Outcome::NoRecord
    })
}

impl Workspace {
    /// Writes a reward's payout route to the index: the account its transfer went to, the room and the reward. It
    /// authorizes nothing (`mark_due` checks the reward against its own record).
    pub(super) async fn index_reward_payout(&self, account: &str, reward: &str) -> R<()> {
        let room = room_id(&self.state.storage().sql())?;
        payments::index(
            &self.env,
            &crate::stripe::reward_payout_key(account, reward),
            crate::stripe::REWARD_PAYOUT_KIND,
            &room,
            reward,
        )
        .await
    }

    /// One reward's search: its transfer read, then the payee's payouts, then what was found settled, and the next search
    /// scheduled. A transfer read that fails finds nothing: only the 60-day rule can move the reward, and the search tries
    /// again in six hours, or at the next nudge. Answers a code for the log.
    async fn reward_payout_pass(&self, stripe: &Stripe, reward: &str) -> R<&'static str> {
        let sql = self.state.storage().sql();
        let found = rows(
            &sql,
            "SELECT w.status, w.transfer_id, w.payee_account_id, w.transferred_at, r.due_read_at FROM idea_reward w
               JOIN idea_reward_payout_read r ON r.reward_id = w.id WHERE w.id = ?",
            vec![reward.into()],
        )?;
        let Some(row) = found.first() else {
            return Ok("no_record");
        };
        let due_seen = row["due_read_at"].as_i64();
        let id = reward.to_string();
        let status = row["status"].as_str().and_then(RewardStatus::from_name);
        let (Some(transfer), true) = (
            text(&row["transfer_id"]),
            status.is_some_and(payout_read_due),
        ) else {
            let store = sql.clone();
            transaction_sync(&self.state, move || {
                reschedule(&store, &id, due_seen, now())
            })?;
            return Ok("nothing_due");
        };
        let account = text(&row["payee_account_id"]);
        // Indexed again on each search, so a route whose first write failed is found by payout nudges from now on.
        if let Some(account) = &account {
            if self.index_reward_payout(account, reward).await.is_err() {
                log(reward, "index_failed");
            }
        }
        let searched = match stripe.read(ReadKind::Transfer, &transfer).await {
            Ok(answer) => {
                search(
                    stripe,
                    account.as_deref(),
                    row["transferred_at"].as_i64(),
                    &answer,
                )
                .await
            }
            Err(_) => {
                // Nothing found, but the 60-day rule still applies, as it does to a paid task whose search failed: a
                // transfer that can't be read for 60 days goes to operators too.
                let store = sql.clone();
                transaction_sync(&self.state, move || {
                    let at = now();
                    settle(&store, &id, None, at)?;
                    reschedule(&store, &id, due_seen, at)
                })?;
                return Ok("transfer_unread");
            }
        };
        let store = sql.clone();
        transaction_sync(&self.state, move || {
            let at = now();
            settle(&store, &id, searched.seen(), at)?;
            reschedule(&store, &id, due_seen, at)
        })?;
        Ok(searched.code())
    }

    /// The alarm's part for transferred rewards' payouts, a few at a time. The caller has checked the key is a test key.
    pub(super) async fn reward_payout_upkeep(&self, stripe: &Stripe, started: i64) -> R<()> {
        let sql = self.state.storage().sql();
        let due = rows(
            &sql,
            "SELECT reward_id, due_read_at FROM idea_reward_payout_read WHERE due_read_at IS NOT NULL AND due_read_at <= ?
               ORDER BY due_read_at, reward_id LIMIT ?",
            vec![started.into(), PER_PASS.into()],
        )?;
        for found in due {
            let Some(reward) = text(&found["reward_id"]) else {
                continue;
            };
            let outcome = self.reward_payout_pass(stripe, &reward).await;
            if outcome.is_err() {
                // Never at once again: the next search waits its six hours, unless a nudge moved it.
                let (store, id, seen) =
                    (sql.clone(), reward.clone(), found["due_read_at"].as_i64());
                transaction_sync(&self.state, move || reschedule(&store, &id, seen, now()))?;
            }
            log(&reward, outcome.as_ref().map_or("error", |code| code));
        }
        Ok(())
    }
}
