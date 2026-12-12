//! Each idea's reward line (issue 919 phase 2, slice R6, second half; docs/spec/IDEAS.md sections 7.2, 7.4 and 7.5; the
//! owner's Q3 and Q6; decision 282; the architect's rulings 92 and 97), kept in `idea_reward` beside the round it draws on
//! in `idea_round` (room step 120). Every move runs inside the idea command's own transaction (`Workspace::command`), so the
//! line, the round's counts, the idea's state, its event and the idempotency record commit together or not at all, and a
//! retried key replays the first answer without moving anything again.
//!
//! - **Sent** ([`on_submit`]): while a `funded` round's money left covers its base reward, a person's idea sets that reward
//!   aside (`set_aside`), fixed then. Never an agent's, the room's owner's, a human admin's or the funder's
//!   (`podster_core::idea_rewards::submit_reward`); otherwise, or while rewards are off, it goes with none. Sending never
//!   stops for want of money.
//! - **Given back** ([`on_give_back`]) on reject, duplicate, withdraw, and an erase that withdraws a `new` idea: the line is
//!   `released` and its amount leaves the round's set-aside money (`decide_give_back`).
//! - **Taken again** ([`on_reopen`]) only while rewards are on, the same round is `funded` and covers it, and the sender may
//!   still be paid; otherwise `ended_on_reopen` (`decide_reopen`).
//! - **Promised** ([`on_accept`]) at the amount shown or raised (`reward_minor`), never lowered, within what's left
//!   (`decide_accept`): `promised`, with the payout record's first state, `committed` for a payee who's approved and
//!   Stripe-ready, else `awaiting_payee` with its 60-day date (`commit_status`). A set-aside reward whose sender is now the
//!   owner, a human admin or the funder is given back and the idea accepted with none (ruling 97). A triager may add a
//!   reward to a person's idea that reopened with none, from the open round.
//!
//! The round's counts move only through `podster_core::idea_rewards::moved_counts`, which never sets aside or promises past
//! what the round was funded; the table's checks hold the same. A line move leaves the round's `version` alone, so it never
//! turns the owner's close into a `version_conflict`: the close refunds `funded − committed` as the room holds it then.
//! Line moves touch no ledger: the pilot's ledger counts what Stripe charged less what was transferred and refunded, which a
//! line never changes. No new event: the idea's own (`idea.submitted`, `idea.accepted` and the rest) carries the move, IDs
//! only.
//!
//! **Who sees it** ([`line_json`]): the idea's `reward`, for those who read the idea (its sender and triagers). A promised
//! reward's payout is shown whole only to ruling 92's list (`podster_policy::idea_rewards::sees_payout`); a Coordinator or
//! other triager sees `pending`, then `transferred`, or `ended` (ruling 97).
use super::*;
use podster_core::idea_rewards::{
    commit_status, decide_accept, decide_give_back, decide_reopen, moved_counts, payee_is_person,
    submit_reward, AcceptFacts, AcceptReward, Line, LineMove, LineState, RewardError, Round,
    RoundStatus, Sender, Switches, CURRENCY, REWARD_ID_PREFIX,
};
use podster_policy::idea_rewards::{controls_budget, may_promise, sees_payout};

fn refused(error: RewardError) -> ApiError {
    ApiError::api(error.status(), error.code())
}

fn round_by_id(sql: &SqlStorage, id: &str) -> R<Option<Value>> {
    Ok(rows(
        sql,
        "SELECT * FROM idea_round WHERE id = ?",
        vec![id.into()],
    )?
    .into_iter()
    .next())
}

/// The room's open round, `checkout_open` or `funded`; at most one exists.
fn open_round(sql: &SqlStorage) -> R<Option<Value>> {
    Ok(rows(
        sql,
        "SELECT * FROM idea_round WHERE status IN ('checkout_open', 'funded')",
        vec![],
    )?
    .into_iter()
    .next())
}

fn round_of(row: &Value) -> R<Round> {
    Ok(Round {
        status: row["status"]
            .as_str()
            .and_then(RoundStatus::from_name)
            .ok_or_else(|| ApiError::internal("a round in a state core never writes"))?,
        base_minor: int(&row["base_minor"]),
        budget_minor: int(&row["budget_minor"]),
        funded_minor: int(&row["funded_minor"]),
        committed_minor: int(&row["committed_minor"]),
        reserved_minor: int(&row["reserved_minor"]),
        received_minor: int(&row["received_minor"]),
        closes_at: row["closes_at"].as_i64(),
    })
}

/// The idea's line, if it has one.
fn line_row(sql: &SqlStorage, idea: &str) -> R<Option<Value>> {
    Ok(rows(
        sql,
        "SELECT * FROM idea_reward WHERE idea_id = ?",
        vec![idea.into()],
    )?
    .into_iter()
    .next())
}

/// A stored line as core takes it: `round_is_open` when its round is the room's open round now.
fn line_of(row: &Value, open: Option<&Value>) -> R<Line> {
    Ok(Line {
        state: row["line_state"]
            .as_str()
            .and_then(LineState::from_name)
            .ok_or_else(|| ApiError::internal("a reward line in a state core never writes"))?,
        shown_minor: row["shown_minor"].as_i64(),
        round_is_open: open.is_some_and(|round| round["id"] == row["round_id"]),
    })
}

/// The idea's sender as the room holds them now. Anyone whose ID isn't a person's counts as an agent, never paid. `funders`
/// are the rounds that could pay them: their funder is never paid from them.
fn sender_now(sql: &SqlStorage, submitter: &str, funders: &[Option<&Value>]) -> R<Sender> {
    let place =
        participant(sql, submitter)?.map(|(kind, role)| (parse_kind(&kind), parse_role(&role)));
    Ok(sender_of(submitter, place, funders))
}

/// The one rule for who a sender is, for every line move: an ID that isn't a person's counts as an agent; the room's
/// owner and human admins control the money (`podster_policy::idea_rewards::controls_budget`); and the funder of any of
/// `funders` is never paid from them. `place` is how the room holds them now (`None`: no place here).
fn sender_of(id: &str, place: Option<(PrincipalKind, Role)>, funders: &[Option<&Value>]) -> Sender {
    let controls = place.is_some_and(|(kind, role)| {
        controls_budget(&Caller {
            id: id.to_string(),
            kind,
            role,
            scopes: Scopes::PUBLIC_PARTICIPANT,
        })
    });
    Sender {
        is_agent: !payee_is_person(id),
        is_owner: controls && place.is_some_and(|(_, role)| role == Role::Owner),
        is_human_admin: controls,
        is_funder: funders
            .iter()
            .flatten()
            .any(|round| round["funder_id"].as_str() == Some(id)),
    }
}

/// Moves a round's set-aside and promised money by core's rule, in the caller's transaction. Its `version` stays.
fn move_round(
    sql: &SqlStorage,
    round: &Value,
    unreserve: i64,
    reserve: i64,
    commit: i64,
    now: i64,
) -> R<()> {
    if unreserve == 0 && reserve == 0 && commit == 0 {
        return Ok(());
    }
    let (reserved, committed) =
        moved_counts(&round_of(round)?, unreserve, reserve, commit).map_err(refused)?;
    exec(
        sql,
        "UPDATE idea_round SET reserved_minor = ?, committed_minor = ?, updated_at = ? WHERE id = ?",
        vec![
            reserved.into(),
            committed.into(),
            now.into(),
            round["id"].clone().as_str().unwrap_or_default().into(),
        ],
    )
}

/// A line's move that isn't a promise: its state, and its round's set-aside money.
fn apply_line_move(sql: &SqlStorage, row: &Value, step: LineMove, now: i64) -> R<()> {
    if step.unreserve_minor != 0 || step.reserve_minor != 0 {
        let round = round_by_id(sql, row["round_id"].as_str().unwrap_or_default())?
            .ok_or_else(|| ApiError::internal("a reward line without its round"))?;
        move_round(
            sql,
            &round,
            step.unreserve_minor,
            step.reserve_minor,
            0,
            now,
        )?;
    }
    exec(
        sql,
        "UPDATE idea_reward SET line_state = ?, version = version + 1, updated_at = ? WHERE id = ?",
        vec![
            step.to.name().into(),
            now.into(),
            row["id"].as_str().unwrap_or_default().into(),
        ],
    )
}

/// A person's new idea, in `submitIdea`'s transaction: its reward set aside from the funded round while what's left covers
/// the base reward, fixed then; otherwise none.
pub(super) fn on_submit(
    sql: &SqlStorage,
    caller: &Caller,
    idea: &str,
    switches: Switches,
    now: i64,
) -> R<()> {
    let Some(round) = open_round(sql)? else {
        return Ok(());
    };
    let sender = sender_of(
        &caller.id,
        Some((caller.kind, caller.role)),
        &[Some(&round)],
    );
    let Some(amount) = submit_reward(switches.on(), Some(&round_of(&round)?), sender) else {
        return Ok(());
    };
    move_round(sql, &round, 0, amount, 0, now)?;
    let id = format!("{REWARD_ID_PREFIX}{}", uuid::Uuid::new_v4().simple());
    exec(
        sql,
        "INSERT INTO idea_reward (id, idea_id, round_id, payee_person_id, line_state, shown_minor, currency, version,
           created_at, updated_at) VALUES (?, ?, ?, ?, 'set_aside', ?, ?, 1, ?, ?)",
        vec![
            id.as_str().into(),
            idea.into(),
            round["id"].as_str().unwrap_or_default().into(),
            caller.id.as_str().into(),
            amount.into(),
            CURRENCY.into(),
            now.into(),
            now.into(),
        ],
    )
}

/// Reject, duplicate, withdraw, or an erase that withdraws a `new` idea: a set-aside reward goes back to its round.
pub(super) fn on_give_back(sql: &SqlStorage, idea: &str, now: i64) -> R<()> {
    let Some(row) = line_row(sql, idea)? else {
        return Ok(());
    };
    let open = open_round(sql)?;
    if let Some(step) = decide_give_back(Some(line_of(&row, open.as_ref())?)) {
        apply_line_move(sql, &row, step, now)?;
    }
    Ok(())
}

/// A reopen: a reward given back, or ended with its round, is set aside again only while rewards are on and the same round
/// is funded and covers it; otherwise it reopens with none.
pub(super) fn on_reopen(
    sql: &SqlStorage,
    idea: &str,
    submitter: &str,
    switches: Switches,
    now: i64,
) -> R<()> {
    let Some(row) = line_row(sql, idea)? else {
        return Ok(());
    };
    let open = open_round(sql)?;
    let own = round_by_id(sql, row["round_id"].as_str().unwrap_or_default())?;
    let line_round = own.as_ref().map(round_of).transpose()?;
    let sender = sender_now(sql, submitter, &[own.as_ref()])?;
    if let Some(step) = decide_reopen(
        switches.on(),
        Some(line_of(&row, open.as_ref())?),
        line_round.as_ref(),
        sender,
    ) {
        apply_line_move(sql, &row, step, now)?;
    }
    Ok(())
}

/// The triager's `reward_minor` on an accept, if any: an integer, or `invalid_argument`. Core checks the amount.
pub(super) fn reward_minor_of(body: &Value) -> R<Option<i64>> {
    match body.get("reward_minor") {
        None => Ok(None),
        Some(value) => value
            .as_i64()
            .map(Some)
            .ok_or_else(ApiError::invalid_argument),
    }
}

/// An accept, in `acceptIdea`'s transaction, before the task is made: the idea's reward promised, given back, or none, by
/// core's `decide_accept`. `payee_ready` is what the sender's own object said just before the command
/// ([`Workspace::idea_payee_ready`]); it only picks the payout's first state, never who is paid or how much.
#[allow(clippy::too_many_arguments)]
pub(super) fn on_accept(
    sql: &SqlStorage,
    caller: &Caller,
    idea: &str,
    submitter: &str,
    reward_minor: Option<i64>,
    switches: Switches,
    payee_ready: bool,
    now: i64,
) -> R<()> {
    if reward_minor.is_some() && !may_promise(caller) {
        return Err(ApiError::not_allowed());
    }
    let row = line_row(sql, idea)?;
    let open = open_round(sql)?;
    let own = match &row {
        Some(row) => round_by_id(sql, row["round_id"].as_str().unwrap_or_default())?,
        None => None,
    };
    let sender = sender_now(sql, submitter, &[open.as_ref(), own.as_ref()])?;
    let line = row
        .as_ref()
        .map(|row| line_of(row, open.as_ref()))
        .transpose()?;
    let open_round = open.as_ref().map(round_of).transpose()?;
    let decided = decide_accept(&AcceptFacts {
        switched_on: switches.on(),
        sender,
        line,
        reward_minor,
        open_round: open_round.as_ref(),
    })
    .map_err(refused)?;
    match decided {
        AcceptReward::None => Ok(()),
        AcceptReward::Release(step) => match &row {
            Some(row) => apply_line_move(sql, row, step, now),
            None => Ok(()),
        },
        AcceptReward::Promise(promise) => {
            // Core promises only from the room's funded round, so it's there; the line moves onto it.
            let round = open.ok_or_else(|| refused(RewardError::PaymentLocked))?;
            move_round(
                sql,
                &round,
                promise.unreserve_minor,
                0,
                promise.commit_minor,
                now,
            )?;
            let (status, ready_by) = commit_status(payee_ready, now);
            let row = row.ok_or_else(|| refused(RewardError::PaymentLocked))?;
            exec(
                sql,
                "UPDATE idea_reward SET round_id = ?, line_state = 'promised', shown_minor = ?, final_minor = ?, status = ?,
                   committed_by = ?, committed_at = ?, payee_ready_by = ?, version = version + 1, updated_at = ? WHERE id = ?",
                vec![
                    round["id"].as_str().unwrap_or_default().into(),
                    promise.shown_minor.map_or(V::Null, V::from),
                    promise.final_minor.into(),
                    status.name().into(),
                    caller.id.as_str().into(),
                    now.into(),
                    ready_by.map_or(V::Null, V::from),
                    now.into(),
                    row["id"].as_str().unwrap_or_default().into(),
                ],
            )
        }
    }
}

/// The idea's `reward` (the contract's `IdeaRewardLine`) for one who may read the idea, or `None` for an idea that never had
/// one. A promised reward's payout as this reader may see it (ruling 92, amended by 97).
pub(super) fn line_json(sql: &SqlStorage, caller: &Caller, idea: &str) -> R<Option<Value>> {
    let Some(mut row) = line_row(sql, idea)? else {
        return Ok(None);
    };
    let promised = row["line_state"].as_str() == Some(LineState::Promised.name());
    let reward = if promised {
        let number = rows(
            sql,
            "SELECT number FROM idea WHERE id = ?",
            vec![idea.into()],
        )?
        .first()
        .map_or(0, |r| int(&r["number"]));
        row["idea_key"] = json!(podster_core::ideas::key(number));
        let payee = row["payee_person_id"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        super::idea_rewards::reward_json(&row, sees_payout(caller, &payee, false))
    } else {
        Value::Null
    };
    Ok(Some(json!({
        "state": row["line_state"],
        "shown_minor": row["shown_minor"],
        "currency": CURRENCY,
        "round_id": row["round_id"],
        "reward": reward,
    })))
}

impl Workspace {
    /// Whether the idea's sender is approved for payouts and Stripe-ready now, by their own object, read just before an
    /// accept that may promise them a reward. Only asked when the idea has a line or the triager named a reward; a sender
    /// who isn't a person, or a read that fails, is not ready, so the promise waits for its payee (`awaiting_payee`) and
    /// nothing is ever sent on a guess. It picks only the payout's first state; operators' confirm reads readiness again.
    pub(super) async fn idea_payee_ready(
        &self,
        identity: &Identity,
        key: Option<&str>,
        hash: &str,
        idea: &str,
        body: &Value,
    ) -> bool {
        let sql = self.state.storage().sql();
        // Only a triager's first attempt reads it: a person who may not accept, or a retry the room answers from what it
        // kept, never makes the sender's object be asked.
        let triages = resolve_caller(&sql, identity).is_ok_and(|who| may_promise(&who.caller));
        let replay = key.is_some_and(|key| {
            !matches!(
                stored_answer(
                    &sql,
                    &identity.id,
                    key,
                    hash,
                    Date::now().as_millis() as i64
                ),
                Ok(None)
            )
        });
        if !triages || replay {
            return false;
        }
        let Ok(found) = rows(
            &sql,
            "SELECT i.submitter_id, (SELECT count(*) FROM idea_reward w WHERE w.idea_id = i.id) AS lines
               FROM idea i WHERE i.id = ?",
            vec![idea.into()],
        ) else {
            return false;
        };
        let Some(row) = found.first() else {
            return false;
        };
        let submitter = row["submitter_id"].as_str().unwrap_or_default();
        if !payee_is_person(submitter)
            || (int(&row["lines"]) == 0 && body.get("reward_minor").is_none())
        {
            return false;
        }
        matches!(self.payee_standing(submitter).await, Ok(Some(_)))
    }
}
