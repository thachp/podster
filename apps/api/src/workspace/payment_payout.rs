//! Paid out: a `transferred` record becomes `paid_out` once Podster reads the payee's bank payout that carried its money
//! as `paid` (issue 846, docs/spec/PAID-TASKS.md sections 1, 2.4 and 3.1, "Paid out"). Podster made the transfer and
//! never makes a payout: this only reads, with the restricted test key, from the payee's own connected account (the one
//! locked at funding), and moves nothing but the record.
//!
//! **The search** runs inside a record's read (`super::payments`), after the transfer's own read, only while the record
//! is `transferred`. The transfer must still name the locked account as its destination; its `destination_payment` is the
//! payment it made on that account. Then the account's payouts made since the transfer are listed, and each automatic one,
//! oldest first, has its balance transactions listed, until one carries that payment (`podster_core::payment_payout`).
//! A failed or canceled payout sends the money back to the balance, so the search goes on for that payout in the later
//! ones. A failed search is logged by a fixed code and changes nothing: the rest of the read still settles, and the
//! next read, every six hours while the record holds money or at once after a payout nudge, tries again.
//!
//! **What moves.** A `paid` payout makes the record `paid_out`, final, with an ID-only event to the payer
//! (`payment.paid_out`), as `payment.transferred` goes. Any other state only updates `payout_status`, which the record's
//! readers already see. A record with an open dispute only records a paid payout and stays `transferred` until the dispute
//! closes. Nothing is ever moved back.
//!
//! **Bounded** (PR 1171's review): one read lists at most five pages of payouts (50) and ten payouts' transactions; past
//! either the search is unclear for that read and nothing moves. A record still `transferred` with no paid payout sixty
//! days after its transfer goes to `needs_review` (`payout_unmatched_sixty_days`, an ID-only `payment.needs_review`
//! event to the payer), on the operators' queue, and isn't read on a schedule after that.
//!
//! **A payout nudge** (`payout.*`, from the connected-accounts event destination) names a payout Podster never made, so no
//! index row routes it. The Worker routes it by the account's own row to the payee, and asks each room of the payee's
//! latest paid work to mark due those of its records that are `transferred` to that account (`crate::stripe`). It marks
//! a read due and nothing else; the read decides.
//!
//! Logs carry the record's ID and fixed codes. Never an amount, an account, a payout or anything else Stripe answered.
use super::payments::{event, status_of};
use super::*;
use crate::stripe::{Failure, Stripe};
use podster_core::payment_payout::{
    after_found, carried, in_order, observe_payout, payouts_paging, since_seconds,
    unmatched_too_long, Carried, Next, Paging, Payout, PayoutMove, PayoutState, MAX_BALANCE_LISTS,
    REVIEW_PAYOUT_UNMATCHED,
};
use podster_core::stripe_nudges::Outcome;
use podster_egress::stripe::{self as policy, ConnectedList};

/// The actor of what a read of Stripe did: Podster itself, never a person.
const PODSTER: &str = "podster";
pub(super) const PAID_OUT: &str = "payment.paid_out";
const NEEDS_REVIEW: &str = "payment.needs_review";
/// The most records one payout nudge may name in one room: the payee's index answers a page of 50.
const MAX_NUDGED: usize = 50;

/// What a record's payout search came to.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Searched {
    /// The record wasn't `transferred`, so nothing was searched.
    #[default]
    Skipped,
    /// The search was made: the payout that holds the money, or `None` when no payout read carries it yet.
    Found(Option<PayoutState>),
    /// The search read what it could and couldn't tell: more payouts, or longer lists, than one read takes. Nothing moves.
    Unclear,
    /// The search couldn't be made or finished: a fixed code.
    Failed(&'static str),
}

impl Searched {
    /// The payout found, for the record.
    pub(super) fn seen(self) -> Option<PayoutState> {
        match self {
            Searched::Found(seen) => seen,
            _ => None,
        }
    }

    /// A fixed code for the log line.
    // codes: reasons
    pub(super) fn code(self) -> &'static str {
        match self {
            Searched::Skipped => "skipped",
            Searched::Found(None) => "not_found",
            Searched::Found(Some(state)) => state.name(),
            Searched::Unclear => "unclear",
            Searched::Failed(code) => code,
        }
    }
}

/// Searches the payee's payouts for the transfer `transfer` (the transfer's own read) made to `account`, recorded at
/// `transferred_at`. Every call is a read on that account.
pub(super) async fn search(
    stripe: &Stripe,
    account: Option<&str>,
    transferred_at: Option<i64>,
    transfer: &Value,
) -> Searched {
    let (Some(account), Some(at)) = (account, transferred_at) else {
        return Searched::Failed("no_account");
    };
    // Only the transfer Podster made to the locked account counts, and only the payment it made there.
    if transfer["destination"].as_str() != Some(account) {
        return Searched::Failed("transfer_mismatch");
    }
    let Some(payment) = transfer["destination_payment"]
        .as_str()
        .filter(|id| policy::is_id_of(id, "py"))
    else {
        return Searched::Failed("no_destination_payment");
    };
    found(stripe, account, at, payment)
        .await
        .unwrap_or_else(|failure| Searched::Failed(failure.code()))
}

/// The search itself: the payee's payouts since the transfer, paged with `starting_after` up to `MAX_PAYOUT_PAGES` pages,
/// then the balance transactions of at most `MAX_BALANCE_LISTS` of them, oldest first. At most 15 calls a read.
async fn found(
    stripe: &Stripe,
    account: &str,
    transferred_at: i64,
    payment: &str,
) -> std::result::Result<Searched, Failure> {
    let since = since_seconds(transferred_at);
    let mut items: Vec<Value> = Vec::new();
    let mut pages = 0;
    loop {
        // Stripe lists newest first; each next page starts after the last (oldest) payout of the page before.
        let last = items
            .last()
            .and_then(|p| p["id"].as_str())
            .map(str::to_string);
        let kind = match &last {
            None => ConnectedList::PayoutsSince(since),
            Some(after) => ConnectedList::PayoutsPage(since, after),
        };
        let (page, more) = stripe.connected_list(account, kind).await?;
        pages += 1;
        let empty = page.is_empty();
        items.extend(page);
        match payouts_paging(pages, more) {
            Paging::Whole => break,
            // A page saying there's more and holding nothing would never move on.
            Paging::Next if !empty => {}
            _ => return Ok(Searched::Unclear),
        }
    }
    let payouts: Vec<Payout<'_>> = items
        .iter()
        .filter_map(|p| {
            Some(Payout {
                id: p["id"].as_str()?,
                status: p["status"].as_str(),
                automatic: p["automatic"].as_bool(),
                created: p["created"].as_i64(),
            })
        })
        .collect();
    let mut looked_for = payment.to_string();
    let mut seen = None;
    for (listed, (payout, state)) in in_order(&payouts, since).into_iter().enumerate() {
        if listed >= MAX_BALANCE_LISTS {
            return Ok(Searched::Unclear);
        }
        let (moves, more) = stripe
            .connected_list(account, ConnectedList::BalanceOfPayout(payout.id))
            .await?;
        match carried(
            &looked_for,
            moves.iter().map(|m| m["source"].as_str()),
            more,
        ) {
            Carried::Found => match after_found(state) {
                Next::Settled(state) => return Ok(Searched::Found(Some(state))),
                Next::Returned(state) => {
                    seen = Some(state);
                    looked_for = payout.id.to_string();
                }
            },
            Carried::NotHere => {}
            Carried::Unclear => return Ok(Searched::Unclear),
        }
    }
    Ok(Searched::Found(seen))
}

/// In the read's transaction: what the payout found does to the record as it is now.
pub(super) fn settle(sql: &SqlStorage, row: &Value, seen: Option<PayoutState>, now: i64) -> R<()> {
    let id = text(&row["id"]).ok_or_else(|| ApiError::internal("payment without an ID"))?;
    let recorded = row["payout_status"]
        .as_str()
        .and_then(PayoutState::from_name);
    let dispute_open = row["dispute_status"].as_str() == Some("open");
    let status = status_of(row)?;
    let moved = observe_payout(status, seen, recorded, dispute_open);
    // Sixty days transferred with no paid payout found: an operator looks in Stripe's Dashboard, and the record isn't read
    // on a schedule any more (`reads_stop`). Whatever this read saw is recorded first.
    let after = match moved {
        PayoutMove::Seen(state) => Some(state),
        _ => recorded,
    };
    if moved != PayoutMove::PaidOut
        && unmatched_too_long(
            status,
            row["transferred_at"].as_i64(),
            after,
            dispute_open,
            now,
        )
    {
        exec(
            sql,
            "UPDATE task_payment SET status = 'needs_review', review_reason = ?, payout_status = ?, version = version + 1,
               updated_at = ? WHERE id = ? AND status = 'transferred'",
            vec![
                REVIEW_PAYOUT_UNMATCHED.into(),
                after.map_or(V::Null, |s| V::from(s.name())),
                now.into(),
                id.as_str().into(),
            ],
        )?;
        let payer = text(&row["payer_person_id"]).unwrap_or_default();
        let task = text(&row["task_id"]).unwrap_or_default();
        return event(sql, NEEDS_REVIEW, PODSTER, &payer, &task, Some(&payer), now);
    }
    match moved {
        PayoutMove::Stay => {}
        PayoutMove::Seen(state) => {
            exec(
                sql,
                "UPDATE task_payment SET payout_status = ?, version = version + 1, updated_at = ?
                   WHERE id = ? AND status = 'transferred'",
                vec![state.name().into(), now.into(), id.as_str().into()],
            )?;
        }
        PayoutMove::PaidOut => {
            exec(
                sql,
                "UPDATE task_payment SET status = 'paid_out', payout_status = 'paid', version = version + 1, updated_at = ?
                   WHERE id = ? AND status = 'transferred'",
                vec![now.into(), id.as_str().into()],
            )?;
            let payer = text(&row["payer_person_id"]).unwrap_or_default();
            let task = text(&row["task_id"]).unwrap_or_default();
            event(sql, PAID_OUT, PODSTER, &payer, &task, Some(&payer), now)?;
        }
    }
    Ok(())
}

/// The room's side of a payout nudge, in a transaction of its own: of the records the payee's index named, those still
/// `transferred` to `payout_account` are due a read now. It never reads `object_id`, the payout, which isn't Podster's.
pub(super) fn mark_due(sql: &SqlStorage, body: &Value, now: i64) -> R<Outcome> {
    let (Some(event_type), Some(account), Some(named)) = (
        body["event_type"].as_str(),
        body["payout_account"].as_str(),
        body["payment_ids"].as_array(),
    ) else {
        return Err(ApiError::invalid_argument());
    };
    if !event_type.starts_with("payout.") || !podster_core::stripe_nudges::acts_on(event_type) {
        return Ok(Outcome::EventNotUsed);
    }
    if !podster_core::stripe_nudges::is_account_id(account) || named.len() > MAX_NUDGED {
        return Err(ApiError::invalid_argument());
    }
    let mut marked = false;
    for payment in named.iter().filter_map(Value::as_str) {
        let found = rows(
            sql,
            "SELECT p.id, p.due_read_at, COALESCE(f.read_failures, 0) AS read_failures FROM task_payment p
               LEFT JOIN task_payment_funding f ON f.payment_id = p.id
               WHERE p.id = ? AND p.status = 'transferred' AND p.payee_account_id = ?",
            vec![payment.into(), account.into()],
        )?;
        let Some(record) = found.first() else {
            continue;
        };
        // As any nudge (`super::payments::mark_due`): a read is due now, unless one backing off after failed reads keeps its
        // retry, and a read under way doesn't settle it.
        let current = record["due_read_at"].as_i64();
        let backing_off = int(&record["read_failures"]) > 0 && current.is_some();
        let due = podster_core::payments::due_after_nudge(current, now, backing_off);
        exec(
            sql,
            "UPDATE task_payment SET due_read_at = ? WHERE id = ?",
            vec![due.into(), payment.into()],
        )?;
        // A nudge to a record that gave up after its failed reads starts them over, as any nudge does.
        if current.is_none() {
            exec(
                sql,
                "UPDATE task_payment_funding SET read_failures = 0 WHERE payment_id = ?",
                vec![payment.into()],
            )?;
        }
        marked = true;
    }
    Ok(if marked {
        Outcome::MarkedDue
    } else {
        Outcome::NoRecord
    })
}
