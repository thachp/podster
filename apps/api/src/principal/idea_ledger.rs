//! The pilot ledger's idea-reward side (issue 919 phase 2, slice R4; docs/spec/IDEAS.md sections 7.6 and 12.1; the owner's
//! Q6; the architect's ruling 97): across the whole pilot, at most 2,000 USD of idea-reward money funded and not yet
//! transferred or refunded, held apart from paid tasks' 5,000 USD. It lives in the same deployment-wide object as paid
//! tasks' limits ([`payment_ledger::LEDGER`]), in a table of its own, so neither limit ever counts the other's money. The
//! rule is `podster_core::idea_ledger`'s; this file reads the rows, asks it, and writes what it decided, in one transaction.
//!
//! - **Reserve** a round's whole budget before anything is sent to Stripe. The same reserve again (same round, room, budget
//!   and call number, nothing applied since), is taken again without counting twice. A round that counts money is never
//!   replaced (`round_still_counting`): the room settles it to 0 first. Refused with a reason (`rewards_off`,
//!   `round_still_counting`, `invalid_argument`, `idea_rewards_limit`) rather than an error, so the room answers its own
//!   code. The switches and key guard are checked on every reserve, a repeat included.
//! - **Settle** a round to what the room's record says it still holds: 0 when its Checkout expired or its payment failed,
//!   and later `received − transferred − refunded`. Counting less outside test mode waits; counting more always applies.
//! - **Rooms**: the rooms holding a round that still counts, or that settled to 0 in the last 90 days, for the operators'
//!   queue. Routing only: each room decides from its own record. It runs no test-key check: it answers room IDs only, moves
//!   and promises nothing, and operators must still find rooms holding money after the key or switches change.
//! - **In the order the room made them**: every call carries the round's next number, and a call overtaken by a later one
//!   changes nothing. A settle that reaches the ledger before its own reserve leaves its number in a row of its own,
//!   counting what it said, so the late reserve is refused.
//! - **Round and room IDs, amounts in cents and times only.** No person's ID, so nothing here is a person's to erase.
//!
//! **Why a new table and not a stepped migration** (slice R4; the 1074 review noted the ledger has no migration steps, and
//! runs its `CREATE TABLE IF NOT EXISTS` on every call). This step only adds: a new table and its index, made on first use
//! by [`SCHEMA`], which never alters, rebuilds or reads paid tasks' tables, and which a paid-task call never runs. An
//! object that already holds paid tasks' rows gets the new table beside them untouched, and running it again changes
//! nothing, so it's forward-only by construction. A step mechanism would first have to recognise every object made
//! before it (the one live ledger holds staging's test money) and a mistake there would stop every paid-task call too.
//! The first change to the **shape** of an existing ledger table must bring that mechanism first, in its own reviewed PR.
use super::*;
use podster_core::idea_ledger::{applies, decide_reserve, decide_settle, Held, Reserve, Settle};
use podster_core::idea_rewards::{Switches, ROUND_ID_PREFIX};

pub(crate) const RESERVE: &str = "/internal/idea-ledger-reserve";
pub(crate) const SETTLE: &str = "/internal/idea-ledger-settle";
pub(crate) const ROOMS: &str = "/internal/idea-ledger-rooms";
/// How long after it settled to 0 a room is still asked for the operators' queue, as for paid tasks.
const RECENT_MS: i64 = 90 * podster_core::idea_rewards::DAY_MS;
/// The most rooms one queue read asks.
pub(crate) const MAX_ROOMS: i64 = 500;

/// New, so made on first use beside paid tasks' tables and never changing them. A row whose `reserved_minor` is 0 was
/// made by a settle that arrived before its reserve: it keeps that settle's number and counts what it said. `outstanding_minor` is bounded by
/// `podster_core::idea_ledger::MAX_OUTSTANDING_MINOR`, and may pass `reserved_minor` when Stripe charged more.
const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS idea_reward_ledger (
  round_id TEXT PRIMARY KEY CHECK (length(round_id) = 36 AND substr(round_id, 1, 4) = 'ird_' AND substr(round_id, 5) NOT GLOB '*[^0-9a-f]*'),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 128),
  reserved_minor INTEGER NOT NULL CHECK (typeof(reserved_minor) = 'integer' AND reserved_minor BETWEEN 0 AND 50000),
  outstanding_minor INTEGER NOT NULL CHECK (typeof(outstanding_minor) = 'integer' AND outstanding_minor BETWEEN 0 AND 100000000),
  seq INTEGER NOT NULL CHECK (typeof(seq) = 'integer' AND seq >= 1),
  reserved_at INTEGER NOT NULL CHECK (typeof(reserved_at) = 'integer'),
  settled_at INTEGER CHECK (settled_at IS NULL OR typeof(settled_at) = 'integer')) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idea_reward_ledger_counting ON idea_reward_ledger (workspace_id) WHERE outstanding_minor > 0;
";

pub(super) fn handles(path: &str) -> bool {
    matches!(path, RESERVE | SETTLE | ROOMS)
}

/// The kill switches and the key guard, as they stand in this Worker's settings: `IDEA_REWARDS` and `PAID_TASKS` are each
/// on only when `"true"`, and the key is a test key only when it's a restricted one (`rk_test_…`).
pub(crate) fn switches(env: &Env) -> Switches {
    Switches {
        idea_rewards: matches!(crate::setting(env, "IDEA_REWARDS"), crate::Setting::Text(value) if value == "true"),
        paid_tasks: crate::stripe::paid_tasks_on(env),
        test_key: crate::stripe::key_is_test(env),
    }
}

fn round_of(body: &Value) -> R<&str> {
    body["round_id"]
        .as_str()
        .filter(|id| {
            id.len() == 36
                && id.starts_with(ROUND_ID_PREFIX)
                && id[4..]
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
        .ok_or_else(ApiError::invalid_argument)
}

fn room_of(body: &Value) -> R<&str> {
    body["workspace_id"]
        .as_str()
        .filter(|v| !v.is_empty() && v.len() <= 128)
        .ok_or_else(ApiError::invalid_argument)
}

/// The call's number: a whole number from 1. Every call carries one.
fn seq_of(body: &Value) -> R<i64> {
    body["seq"]
        .as_i64()
        .filter(|n| *n >= 1)
        .ok_or_else(ApiError::invalid_argument)
}

fn amount_of(body: &Value, name: &str) -> R<i64> {
    body[name].as_i64().ok_or_else(ApiError::invalid_argument)
}

/// The round's row: its room, what it reserved and counts, and the latest number applied.
fn held(sql: &SqlStorage, round: &str) -> R<Option<Value>> {
    Ok(rows(
        sql,
        "SELECT workspace_id, reserved_minor, outstanding_minor, seq FROM idea_reward_ledger WHERE round_id = ?",
        vec![round.into()],
    )?
    .into_iter()
    .next())
}

/// A round is one room's: another room naming it is refused, never counted or settled.
fn same_room(row: &Value, room: &str) -> R<()> {
    if row["workspace_id"].as_str() == Some(room) {
        Ok(())
    } else {
        Err(ApiError::invalid_argument())
    }
}

/// Reserves the round's whole budget under the pilot's limit, or answers `{ "reserved": false }` with a `reason`, or with
/// `overtaken` when a later call for the round was already applied.
pub(super) fn reserve(sql: &SqlStorage, body: &Value, switches: Switches, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let round = round_of(body)?;
    let room = room_of(body)?;
    let budget = amount_of(body, "budget_minor")?;
    let seq = seq_of(body)?;
    let row = held(sql, round)?;
    if let Some(row) = &row {
        same_room(row, room)?;
        if !applies(row["seq"].as_i64(), seq) {
            return Ok(json!({ "reserved": false, "overtaken": true }));
        }
    }
    let others = rows(
        sql,
        "SELECT COALESCE(SUM(outstanding_minor), 0) AS n FROM idea_reward_ledger WHERE round_id <> ?",
        vec![round.into()],
    )?
    .first()
    .map_or(0, |r| int(&r["n"]));
    let held = row.as_ref().map(|row| Held {
        reserved_minor: int(&row["reserved_minor"]),
        outstanding_minor: int(&row["outstanding_minor"]),
        seq: int(&row["seq"]),
    });
    // Core decides every reserve, the same one again included, so the switches and the key guard are never skipped, and a
    // round that still counts money is never replaced (round_still_counting).
    match decide_reserve(switches, seq, held, others, budget) {
        Err(refusal) => return Ok(json!({ "reserved": false, "reason": refusal.code() })),
        Ok(Reserve::Repeat) => {
            exec(
                sql,
                "UPDATE idea_reward_ledger SET seq = ? WHERE round_id = ?",
                vec![seq.into(), round.into()],
            )?;
            return Ok(json!({ "reserved": true }));
        }
        // Only a row that counts nothing, or none, is replaced.
        Ok(Reserve::Fresh) => {}
    }
    exec(
        sql,
        "INSERT OR REPLACE INTO idea_reward_ledger (round_id, workspace_id, reserved_minor, outstanding_minor, seq, reserved_at, settled_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL)",
        vec![
            round.into(),
            room.into(),
            budget.into(),
            budget.into(),
            seq.into(),
            now.into(),
        ],
    )?;
    Ok(json!({ "reserved": true }))
}

/// Settles the round to `outstanding_minor`, what the room's record says it still holds. Answers `{ "settled": true }`;
/// `{ "settled": false, "overtaken": true }` for a call a later one overtook; `{ "settled": false, "waiting": true }` for
/// money leaving outside test mode, which changes nothing; and `{ "settled": false, "unknown": true }` for a round never
/// reserved, whose number is kept so its late reserve is refused.
pub(super) fn settle(sql: &SqlStorage, body: &Value, switches: Switches, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let round = round_of(body)?;
    let room = room_of(body)?;
    let outstanding = amount_of(body, "outstanding_minor")?;
    let seq = seq_of(body)?;
    let Some(row) = held(sql, round)? else {
        // Checked as any settle is, so a malformed call is refused rather than kept. Whatever the room says the round
        // holds is counted, which fails closed.
        let counted = match decide_settle(switches, 0, outstanding)
            .map_err(|_| ApiError::invalid_argument())?
        {
            Settle::Apply(counted) => counted,
            Settle::Wait => 0,
        };
        exec(
            sql,
            "INSERT INTO idea_reward_ledger (round_id, workspace_id, reserved_minor, outstanding_minor, seq, reserved_at, settled_at)
               VALUES (?, ?, 0, ?, ?, ?, ?)",
            vec![
                round.into(),
                room.into(),
                counted.into(),
                seq.into(),
                now.into(),
                (counted == 0)
                    .then_some(now)
                    .map_or(worker::SqlStorageValue::Null, Into::into),
            ],
        )?;
        return Ok(json!({ "settled": false, "unknown": true }));
    };
    same_room(&row, room)?;
    if !applies(row["seq"].as_i64(), seq) {
        return Ok(json!({ "settled": false, "overtaken": true }));
    }
    let current = int(&row["outstanding_minor"]);
    match decide_settle(switches, current, outstanding).map_err(|_| ApiError::invalid_argument())? {
        Settle::Wait => Ok(json!({ "settled": false, "waiting": true })),
        Settle::Apply(counted) => {
            let settled_at = (counted == 0).then_some(now);
            exec(
                sql,
                "UPDATE idea_reward_ledger SET outstanding_minor = ?, seq = ?, settled_at = ? WHERE round_id = ?",
                vec![
                    counted.into(),
                    seq.into(),
                    settled_at.map_or(worker::SqlStorageValue::Null, Into::into),
                    round.into(),
                ],
            )?;
            Ok(json!({ "settled": true }))
        }
    }
}

/// The rooms holding a round that still counts, or that settled to 0 recently, by ID, at most [`MAX_ROOMS`].
pub(super) fn rooms(sql: &SqlStorage, now: i64) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    let found = rows(
        sql,
        "SELECT DISTINCT workspace_id FROM idea_reward_ledger
           WHERE outstanding_minor > 0 OR (reserved_minor > 0 AND settled_at > ?) ORDER BY workspace_id LIMIT ?",
        vec![(now - RECENT_MS).into(), MAX_ROOMS.into()],
    )?;
    let rooms: Vec<Value> = found.iter().map(|r| r["workspace_id"].clone()).collect();
    Ok(json!({ "rooms": rooms }))
}
