//! **The reconcile of rooms' app stores** (S5 of the store plan, its second PR), a step of the hourly pass in the
//! `Moderation` object. What it decides is pure, in `podster_core::store_reconcile`; here is only what it reads, asks
//! and keeps.
//!
//! **It deletes nothing and writes no room's record itself** (ADR 0010: a reconcile never writes or removes what it
//! checks; S4 owns deleting a store). It tells operators, and a record the list settles is written by the room, in
//! `workspace/release_store.rs`, the only writer of `app_store`.
//!
//! - **The list.** Each pass reads the whole list of the account's D1 databases with the store token
//!   ([`StoreProvider::for_reconcile`], D1 Edit alone, as ruled on 2026-11-17; no separate D1 Read token, as ruled on
//!   PR #423's review), up to `MAX_LIST_PAGES` pages of `LIST_PAGE`. **Not filtered by name:** D1's list takes a `name`
//!   parameter that its reference calls a search, and neither the spike nor the documentation says whether it matches
//!   exactly, by prefix or anywhere, so a filtered list couldn't be read as whole. Past the bound there is no list, and
//!   the pass decides nothing (below). **The bound must be raised, or the filter's meaning seen in a spike, before about
//!   a thousand databases are in the account.**
//! - **No whole list decides nothing:** nothing is asked, noted or told but `store_list_unread`, once for the pass.
//! - **The walk.** Like the scripts the pass asks about by their label, each store is asked about by its label: a slice
//!   of the app-label lookup table each pass, from where the last stopped, each label's room asked for its record of that
//!   label's store. The table only routes the question; the room's answer is what counts. Walks are numbered.
//!   - **A name with no ID, its create outstanding, that the list shows** is settled: the room is asked again with the
//!     listed ID and records it made, and operators are told `store_id_settled` only if that answer recorded it.
//!   - **A name whose create settling had cleared, that the list shows after all** is told as `store_name_reappeared`,
//!     and the record is left alone.
//!   - **A made store the list doesn't show** is read by its ID. Gone only on D1's own not-found (`404`, `7404`), and
//!     told as `store_made_gone` only on a second such read at least ten minutes after the first, by this step's clock.
//!     Read present, or listed again, the count is forgotten and the finding taken away.
//!   - **Managed service databases** (`podster-svc-…`, issue 892's slice 3) are Podster-named too: each room's answer
//!     lists the ones it holds, made, being made or owed a deletion, and each is claimed as its store is. One no room
//!     records is an orphan the same way, and never deleted here. Each store a room records and D1 hasn't said is gone
//!     is noted in the deployment's ledger, and one gone dropped, so stores count toward the 200 databases, whether or
//!     not `APP_SERVICES` is on (ruling 117). **A walk that noted every store** (begun at the table's start, every room
//!     answered, every note answered) tells the ledger so at its end, and only then does the ledger reserve a service
//!     database (ruling 117, F-2 of the managed services review): stores made before they were counted can't leave room
//!     for services past the ceiling. **Each pass also sends the ledger the `podster-store-` names on its whole list**
//!     (ruling 117's addendum), so an orphan store no room records counts against the ceiling too; a pass whose list the
//!     ledger didn't take keeps its walk from saying the stores are counted.
//!   - **A Podster-named store no room records** (`podster-store-…`) is an orphan, told as `store_orphan` and never
//!     deleted here, only at the end of a walk over every label that every room answered, and only if it was first listed
//!     in an earlier walk (`podster_core::store_reconcile::is_orphan`), counted by walks, not by the clock. A room that
//!     didn't answer makes that walk decide no orphan; from the third such walk in a row its label is told as
//!     `store_walk_unwhole`.
//! - **Two passes at once** each walk from the same place. Only the one that finds the walk, and its cursor, where it
//!   left them moves the cursor on or ends the walk; a pass whose walk has ended meanwhile records no claim, and a claim
//!   never goes back to an older walk. So a walk is never ended twice, nor by a pass that missed a room another found
//!   unanswered, and a live store's claim is never set back so as to read it orphaned.
//!
//! Store names are kept only here and in the operators' findings (review standard 5). Logs carry codes and counts.
use crate::app_stores::StoreProvider;
use crate::error::ApiError;
use crate::reconcile::{ask_room, keep};
use crate::store::{exec, int, rows, text};
use podster_core::app_store::{StoreRead, StoreRecord};
use podster_core::store_reconcile::{
    check_record, gone_step, is_orphan, podster_named, unwhole_told, GoneStep, RecordCheck,
    STORE_ID_SETTLED, STORE_LIST_UNREAD, STORE_MADE_GONE, STORE_NAME_REAPPEARED, STORE_ORPHAN,
    STORE_WALK_UNWHOLE,
};
use serde_json::{json, Value};
use worker::*;

type R<T> = std::result::Result<T, ApiError>;

/// The `Moderation` object's schema step for the store reconcile, forward-only and safe to run again.
///
/// `store_walk`: where the walk over the lookup table's labels is, which walk it is, whether every room it asked has
/// answered, and how many walks in a row before it weren't whole. `store_listed`: each Podster-named database on the
/// whole lists, and the walk it was first listed in, without a break since. `store_claim`: each store's name a room
/// recorded, and the latest walk it was seen in. `store_unanswered`: each label whose room didn't answer, and in which
/// walk. `store_gone_read`: a label's made store read gone, since when. `store_note_walk`: each walk this code saw begin,
/// and whether any of its stores went unnoted in the deployment's ledger (ruling 117, F-2).
pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS store_walk (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), cursor TEXT,
  walk INTEGER NOT NULL CHECK (typeof(walk) = 'integer' AND walk >= 1), whole INTEGER NOT NULL CHECK (whole IN (0, 1)),
  unwhole INTEGER NOT NULL DEFAULT 0 CHECK (typeof(unwhole) = 'integer' AND unwhole >= 0));
CREATE TABLE IF NOT EXISTS store_listed (name TEXT PRIMARY KEY CHECK (length(name) BETWEEN 1 AND 253),
  first_walk INTEGER NOT NULL CHECK (typeof(first_walk) = 'integer')) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS store_claim (name TEXT PRIMARY KEY CHECK (length(name) BETWEEN 1 AND 253),
  walk INTEGER NOT NULL CHECK (typeof(walk) = 'integer')) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS store_unanswered (label TEXT PRIMARY KEY CHECK (length(label) BETWEEN 1 AND 253),
  walk INTEGER NOT NULL CHECK (typeof(walk) = 'integer')) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS store_gone_read (label TEXT PRIMARY KEY CHECK (length(label) BETWEEN 1 AND 253),
  store_id TEXT NOT NULL CHECK (length(store_id) = 36), first_gone_at INTEGER NOT NULL CHECK (typeof(first_gone_at) = 'integer'),
  last_at INTEGER NOT NULL CHECK (typeof(last_at) = 'integer')) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS store_note_walk (walk INTEGER PRIMARY KEY CHECK (typeof(walk) = 'integer' AND walk >= 1),
  missed INTEGER NOT NULL CHECK (missed IN (0, 1)));
";

/// Labels asked about in one pass. Test builds may set it lower, as `stores_batch` in `test_reconcile_budget`.
const STORE_BATCH: i64 = 100;
/// How long the store step may go on asking, counted from when it starts, so a slow scripts pass leaves it its time.
const STORE_BUDGET_MS: i64 = 10_000;
/// A label's gone reads not read again for this long are forgotten, as findings are.
const GONE_KEPT_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const NAME_MAX: usize = 253;

/// The step's clock, for the ten minutes between two reads of gone. Test builds only: a test holds one row in a table
/// of this object's named `test_store_clock`, so the edge is shown to the millisecond without waiting.
fn now_ms(sql: &SqlStorage) -> i64 {
    #[cfg(feature = "failpoints")]
    if let Some(row) = rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_store_clock'",
        vec![],
    )
    .ok()
    .filter(|found| !found.is_empty())
    .and_then(|_| rows(sql, "SELECT now FROM test_store_clock", vec![]).ok())
    .and_then(|found| found.into_iter().next())
    {
        return int(&row["now"]);
    }
    let _ = sql;
    Date::now().as_millis() as i64
}

#[derive(Default)]
struct Tally {
    listed: u32,
    asked: u32,
    settled: u32,
    reappeared: u32,
    orphans: u32,
    made_gone: u32,
    unanswered: u32,
    errors: u32,
}

/// The walk and cursor as this pass read them.
struct Walk {
    cursor: Option<String>,
    walk: i64,
}

/// The walk, begun if there is none yet.
fn walk(sql: &SqlStorage) -> R<Walk> {
    exec(
        sql,
        "INSERT INTO store_walk (singleton, cursor, walk, whole, unwhole) VALUES (1, NULL, 1, 1, 0) ON CONFLICT (singleton) DO NOTHING",
        vec![],
    )?;
    let row = rows(sql, "SELECT cursor, walk FROM store_walk", vec![])?
        .into_iter()
        .next()
        .ok_or_else(|| ApiError::internal("no store walk"))?;
    Ok(Walk {
        cursor: text(&row["cursor"]),
        walk: int(&row["walk"]),
    })
}

/// The walk now, as stored: another pass may have ended this pass's.
fn walk_now(sql: &SqlStorage) -> R<Option<i64>> {
    Ok(rows(sql, "SELECT walk FROM store_walk", vec![])?
        .first()
        .map(|row| int(&row["walk"])))
}

/// The Podster-named databases of a whole list: each new one noted as first listed in the walk stored now, each no
/// longer listed forgotten, so a name's `first_walk` is when its unbroken run of lists began.
fn note_listed(sql: &SqlStorage, list: &[(String, String)]) -> R<u32> {
    let names: std::collections::BTreeSet<&str> = list
        .iter()
        .map(|(_, name)| name.as_str())
        .filter(|name| podster_named(name) && name.len() <= NAME_MAX)
        .collect();
    for row in rows(sql, "SELECT name FROM store_listed", vec![])? {
        if let Some(name) = text(&row["name"]) {
            if !names.contains(name.as_str()) {
                exec(
                    sql,
                    "DELETE FROM store_listed WHERE name = ?",
                    vec![name.into()],
                )?;
            }
        }
    }
    let Some(current) = walk_now(sql)? else {
        return Ok(0);
    };
    for name in &names {
        exec(
            sql,
            "INSERT INTO store_listed (name, first_walk) VALUES (?, ?) ON CONFLICT (name) DO NOTHING",
            vec![(*name).into(), current.into()],
        )?;
    }
    Ok(names.len() as u32)
}

fn tell(sql: &SqlStorage, code: &str, subject: &str, now: i64) -> R<()> {
    keep(sql, &json!({ "code": code, "subject": subject }), now).map(|_| ())
}

fn untell(sql: &SqlStorage, code: &str, subject: &str) -> R<()> {
    exec(
        sql,
        "DELETE FROM takedown_finding WHERE code = ? AND subject = ?",
        vec![code.into(), subject.into()],
    )
}

/// A made store D1 read gone once more: noted, or, at least ten minutes after the first, told.
fn read_gone(sql: &SqlStorage, label: &str, id: &str, name: &str, now: i64) -> R<bool> {
    let first = rows(
        sql,
        "SELECT first_gone_at FROM store_gone_read WHERE label = ? AND store_id = ?",
        vec![label.into(), id.into()],
    )?
    .first()
    .map(|row| int(&row["first_gone_at"]));
    match gone_step(first, now) {
        GoneStep::Note => {
            exec(
                sql,
                "INSERT INTO store_gone_read (label, store_id, first_gone_at, last_at) VALUES (?, ?, ?, ?)
                   ON CONFLICT (label) DO UPDATE SET store_id = excluded.store_id, first_gone_at = excluded.first_gone_at, last_at = excluded.last_at",
                vec![label.into(), id.into(), now.into(), now.into()],
            )?;
            Ok(false)
        }
        GoneStep::Wait => {
            exec(
                sql,
                "UPDATE store_gone_read SET last_at = ? WHERE label = ?",
                vec![now.into(), label.into()],
            )?;
            Ok(false)
        }
        GoneStep::Confirmed => {
            exec(
                sql,
                "UPDATE store_gone_read SET last_at = ? WHERE label = ?",
                vec![now.into(), label.into()],
            )?;
            tell(sql, STORE_MADE_GONE, name, now)?;
            Ok(true)
        }
    }
}

/// A made store seen there again: its gone reads are forgotten, and so is the finding.
fn seen_there(sql: &SqlStorage, label: &str, name: Option<&str>) -> R<()> {
    exec(
        sql,
        "DELETE FROM store_gone_read WHERE label = ?",
        vec![label.into()],
    )?;
    match name {
        Some(name) => untell(sql, STORE_MADE_GONE, name),
        None => Ok(()),
    }
}

/// A room recorded this name: claimed for the walk, and never set back to an older one. Nothing is claimed by a pass
/// whose walk has ended meanwhile (the review of PR #423, 1): its answer was read in the old walk.
fn claim(sql: &SqlStorage, at: &Walk, name: &str) -> R<()> {
    if walk_now(sql)? != Some(at.walk) {
        return Ok(());
    }
    exec(
        sql,
        "INSERT INTO store_claim (name, walk) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET walk = max(store_claim.walk, excluded.walk)",
        vec![name.into(), at.walk.into()],
    )?;
    untell(sql, STORE_ORPHAN, name)
}

/// One label: its room's record of its store, against the whole list. `Ok(false)` when the room gave no answer to
/// read, which keeps this walk from deciding any orphan.
/// The deployment's ledger, as the walk notes stores in it: [`crate::principal::service_ledger::LEDGER`], or in test
/// builds the one a test named in this object's `test_service_ledger` table.
fn ledger_name(sql: &SqlStorage) -> String {
    #[cfg(feature = "failpoints")]
    if let Some(name) = rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_service_ledger'",
        vec![],
    )
    .ok()
    .filter(|found| !found.is_empty())
    .and_then(|_| rows(sql, "SELECT name FROM test_service_ledger", vec![]).ok())
    .and_then(|found| found.into_iter().next())
    .and_then(|row| text(&row["name"]))
    {
        return name;
    }
    let _ = sql;
    crate::principal::service_ledger::LEDGER.to_string()
}

/// **A store in the deployment's ledger** (issue 892, slice 3; the build plan's question 4): a store's name the room
/// records and D1 hasn't said is gone is noted, so service databases and stores together are held to the 200 databases
/// and the owner's ceiling; one gone is dropped. Only for the room that records it, by its name. A ledger that doesn't
/// answer is asked again on the next walk, and this walk can't count the stores (ruling 117). The store's own path is
/// never refused or held by this. Answers whether the ledger has it as the record says: true with nothing to note.
async fn note_store(sql: &SqlStorage, env: &Env, room: &str, record: &StoreRecord<'_>) -> bool {
    let Some(name) = record
        .name
        .filter(|name| podster_core::app_store::is_store_name(name))
    else {
        return true;
    };
    let path = if record.gone_at.is_some() {
        crate::principal::service_ledger::RELEASE
    } else {
        crate::principal::service_ledger::NOTE_STORE
    };
    crate::principal::service_ledger::call(
        env,
        &ledger_name(sql),
        path,
        &json!({ "resource_name": name, "workspace_id": room }),
    )
    .await
    .is_ok()
}

/// A store this walk couldn't note in the deployment's ledger: the walk can't tell the ledger its stores are counted.
fn note_missed(sql: &SqlStorage, at: &Walk) -> R<()> {
    exec(
        sql,
        "INSERT INTO store_note_walk (walk, missed) VALUES (?, 1) ON CONFLICT (walk) DO UPDATE SET missed = 1",
        vec![at.walk.into()],
    )
}

/// **The `podster-store-` names on this pass's whole list, sent to the deployment's ledger** (ruling 117's addendum on
/// F-2), so "counted" means what D1 lists, not only what the rooms record: an orphan store no room records takes its
/// place under the deployment cap and the owner's ceiling until it is gone from the list. Answers whether the ledger
/// kept them.
async fn send_listed(sql: &SqlStorage, env: &Env, list: &[(String, String)]) -> bool {
    let names: std::collections::BTreeSet<&str> = list
        .iter()
        .map(|(_, name)| name.as_str())
        .filter(|name| podster_core::app_store::is_store_name(name))
        .collect();
    crate::principal::service_ledger::call(
        env,
        &ledger_name(sql),
        crate::principal::service_ledger::LISTED_STORES,
        &json!({ "names": names }),
    )
    .await
    .is_ok()
}

/// Whether walk `walk` noted every store it reached: this code saw it begin, and nothing went unnoted.
fn noted_whole(sql: &SqlStorage, walk: i64) -> R<bool> {
    Ok(rows(
        sql,
        "SELECT missed FROM store_note_walk WHERE walk = ?",
        vec![walk.into()],
    )?
    .first()
    .is_some_and(|row| int(&row["missed"]) == 0))
}

#[allow(clippy::too_many_arguments)]
async fn one_label(
    sql: &SqlStorage,
    env: &Env,
    provider: &StoreProvider,
    list: &[(String, String)],
    at: &Walk,
    label: &str,
    room: &str,
    tally: &mut Tally,
) -> R<bool> {
    tally.asked += 1;
    let Some(answer) = ask_room(env, room, json!({ "kind": "store", "label": label })).await else {
        return Ok(false);
    };
    let Some(known) = answer["known"].as_bool() else {
        return Ok(false);
    };
    // The room's managed service databases (issue 892, slice 3): each is the room's, so none is an orphan this walk.
    if known {
        for name in answer["services"].as_array().into_iter().flatten() {
            if let Some(name) = name
                .as_str()
                .filter(|name| podster_core::app_services::is_resource_name(name))
            {
                claim(sql, at, name)?;
            }
        }
    }
    let store = &answer["store"];
    if !known || store.is_null() {
        return Ok(true);
    }
    if !store.is_object() {
        return Ok(false);
    }
    let record = StoreRecord {
        kind: store["kind"].as_str(),
        name: store["name"].as_str(),
        id: store["id"].as_str(),
        made_at: store["made_at"].as_i64(),
        delete_owed_at: store["delete_owed_at"].as_i64(),
        gone_at: store["gone_at"].as_i64(),
    };
    // The name is the room's, whatever the record's state: no store of that name is an orphan this walk.
    if let Some(name) = record
        .name
        .filter(|name| (1..=NAME_MAX).contains(&name.len()))
    {
        claim(sql, at, name)?;
    }
    // The STORE counted in the deployment's ledger (issue 892, slice 3), whether or not managed services are on (ruling
    // 117): a walk that misses one can't say the stores are counted.
    if !note_store(sql, env, room, &record).await {
        note_missed(sql, at)?;
    }
    let check = check_record(&record, store["create_sent_at"].as_i64(), list);
    // A name told as reappeared is no longer so once its record is anything else: made, owed a deletion, or its create
    // sent again (the deep re-review of PR #423, a low item). Taken away here, before the record's own step.
    if let (Some(name), false) = (
        record.name,
        matches!(check, RecordCheck::Reappeared | RecordCheck::Unknown),
    ) {
        untell(sql, STORE_NAME_REAPPEARED, name)?;
    }
    match check {
        RecordCheck::Fine => {
            if record.id.is_some() {
                seen_there(sql, label, record.name)?;
            }
        }
        RecordCheck::Unknown => {}
        RecordCheck::Reappeared => {
            if let Some(name) = record.name {
                tally.reappeared += 1;
                tell(sql, STORE_NAME_REAPPEARED, name, now_ms(sql))?;
            }
        }
        RecordCheck::Settle(id) => {
            let Some(name) = record.name else {
                return Ok(true);
            };
            let Some(settled) = ask_room(
                env,
                room,
                json!({ "kind": "store", "label": label, "settle": { "name": name, "id": id } }),
            )
            .await
            else {
                return Ok(false);
            };
            if settled["settled"] == true {
                tally.settled += 1;
                tell(sql, STORE_ID_SETTLED, name, now_ms(sql))?;
            }
        }
        RecordCheck::ReadById => {
            let (Some(id), Some(name)) = (record.id, record.name) else {
                return Ok(true);
            };
            match provider.read(id, name).await {
                StoreRead::Gone => {
                    if read_gone(sql, label, id, name, now_ms(sql))? {
                        tally.made_gone += 1;
                    }
                }
                StoreRead::Present => seen_there(sql, label, Some(name))?,
                // Neither: nothing is noted, and it is read again next time.
                StoreRead::Unknown => {}
            }
        }
    }
    Ok(true)
}

/// The walk has reached the end of the lookup table: if it is still the walk and the cursor this pass began with, and
/// every room answered, each Podster-named store first listed in an earlier walk that no room recorded in this one is
/// told as an orphan; if some room didn't answer, from the third such walk in a row each label that didn't is told.
/// Then a new walk begins. Another pass that moved it first leaves nothing to do. Answers whether this pass ended a
/// walk in which every room answered.
fn end_walk(sql: &SqlStorage, at: &Walk, now: i64, tally: &mut Tally) -> R<bool> {
    let Some(stored) = rows(
        sql,
        "SELECT walk, cursor, whole, unwhole FROM store_walk",
        vec![],
    )?
    .into_iter()
    .next() else {
        return Ok(false);
    };
    if int(&stored["walk"]) != at.walk || text(&stored["cursor"]) != at.cursor {
        return Ok(false);
    }
    let whole = int(&stored["whole"]) == 1;
    for row in rows(
        sql,
        "SELECT l.name, l.first_walk, EXISTS (SELECT 1 FROM store_claim c WHERE c.name = l.name AND c.walk >= ?) AS claimed FROM store_listed l",
        vec![at.walk.into()],
    )? {
        let Some(name) = text(&row["name"]) else {
            continue;
        };
        if is_orphan(
            int(&row["first_walk"]),
            int(&row["claimed"]) == 1,
            at.walk,
            whole,
        ) {
            tally.orphans += 1;
            tell(sql, STORE_ORPHAN, &name, now)?;
        }
    }
    let unwhole = if whole {
        exec(
            sql,
            "DELETE FROM takedown_finding WHERE code = ?",
            vec![STORE_WALK_UNWHOLE.into()],
        )?;
        0
    } else {
        int(&stored["unwhole"]).saturating_add(1)
    };
    if unwhole_told(unwhole) {
        for row in rows(
            sql,
            "SELECT label FROM store_unanswered WHERE walk = ?",
            vec![at.walk.into()],
        )? {
            if let Some(label) = text(&row["label"]) {
                tell(sql, STORE_WALK_UNWHOLE, &label, now)?;
            }
        }
    }
    exec(
        sql,
        "UPDATE store_walk SET cursor = NULL, walk = walk + 1, whole = 1, unwhole = ?",
        vec![unwhole.into()],
    )?;
    exec(
        sql,
        "DELETE FROM store_unanswered WHERE walk <= ?",
        vec![at.walk.into()],
    )?;
    exec(
        sql,
        "DELETE FROM store_claim WHERE walk < ?",
        vec![at.walk.into()],
    )?;
    Ok(whole)
}

/// A label whose room gave no answer this walk: the walk isn't whole, and the label is kept to tell if walks keep
/// missing it.
fn unanswered(sql: &SqlStorage, at: &Walk, label: &str) -> R<()> {
    exec(
        sql,
        "UPDATE store_walk SET whole = 0 WHERE walk = ?",
        vec![at.walk.into()],
    )?;
    exec(
        sql,
        "INSERT INTO store_unanswered (label, walk) VALUES (?, ?) ON CONFLICT (label) DO UPDATE SET walk = max(store_unanswered.walk, excluded.walk)",
        vec![label.into(), at.walk.into()],
    )
}

async fn run(sql: &SqlStorage, env: &Env, tally: &mut Tally) -> R<&'static str> {
    let Some(provider) = StoreProvider::for_reconcile(env) else {
        return Ok("no_store_provider");
    };
    let started = Date::now().as_millis() as i64;
    let deadline = started + crate::reconcile::budget(sql, "stores", STORE_BUDGET_MS);
    let batch = crate::reconcile::budget(sql, "stores_batch", STORE_BATCH).max(1);
    exec(
        sql,
        "DELETE FROM store_gone_read WHERE last_at < ?",
        vec![(now_ms(sql) - GONE_KEPT_MS).into()],
    )?;
    let at = walk(sql)?;
    // Ruling 117, F-2: a walk this code sees begin at the table's start may count the deployment's stores; one it first
    // sees part-way may have passed labels whose stores weren't noted, so it can't.
    exec(
        sql,
        "INSERT INTO store_note_walk (walk, missed) VALUES (?, ?) ON CONFLICT (walk) DO NOTHING",
        vec![at.walk.into(), i64::from(at.cursor.is_some()).into()],
    )?;
    let Some(list) = provider.list().await else {
        tell(sql, STORE_LIST_UNREAD, "d1", now_ms(sql))?;
        return Ok("list_unread");
    };
    untell(sql, STORE_LIST_UNREAD, "d1")?;
    tally.listed = note_listed(sql, &list)?;
    // Ruling 117's addendum on F-2: every store D1 lists counts in the ledger, orphans no room records among them. Not
    // answered, this walk can't say the stores are counted, as for a store it couldn't note.
    if !send_listed(sql, env, &list).await {
        tally.errors += 1;
        note_missed(sql, &at)?;
    }
    let labels = env
        .d1("DB")?
        .prepare("SELECT label, workspace_id FROM app_label_index WHERE label > ? ORDER BY label LIMIT ?")
        .bind(&[
            at.cursor.clone().unwrap_or_default().into(),
            (batch as f64).into(),
        ])?
        .all()
        .await?
        .results::<Value>()?;
    let mut reached_end = (labels.len() as i64) < batch;
    let mut cursor = at.cursor.clone();
    for row in &labels {
        if Date::now().as_millis() as i64 > deadline {
            reached_end = false;
            break;
        }
        let (Some(label), Some(room)) = (row["label"].as_str(), row["workspace_id"].as_str())
        else {
            continue;
        };
        let answered = match one_label(sql, env, &provider, &list, &at, label, room, tally).await {
            Ok(answered) => answered,
            Err(error) => {
                tally.errors += 1;
                console_error!(
                    "reconcile: a store's step was skipped: code={}",
                    error.code().unwrap_or("internal_error")
                );
                false
            }
        };
        if !answered {
            tally.unanswered += 1;
            unanswered(sql, &at, label)?;
        }
        cursor = Some(label.to_owned());
    }
    if reached_end {
        let whole = end_walk(sql, &at, now_ms(sql), tally)?;
        let counted = whole && noted_whole(sql, at.walk)?;
        exec(
            sql,
            "DELETE FROM store_note_walk WHERE walk <= ?",
            vec![at.walk.into()],
        )?;
        // Every store the rooms record is in the ledger: it may reserve service databases from now on. Not answered,
        // a later whole walk says it again; until then nothing is reserved, which fails closed.
        if counted
            && crate::principal::service_ledger::call(
                env,
                &ledger_name(sql),
                crate::principal::service_ledger::STORES_COUNTED,
                &json!({ "walk": at.walk }),
            )
            .await
            .is_err()
        {
            tally.errors += 1;
            console_error!("reconcile: the ledger wasn't told its stores are counted");
        }
    } else {
        // Only from where this pass found it: a pass that ran meanwhile and moved it on, or ended the walk, keeps that.
        exec(
            sql,
            "UPDATE store_walk SET cursor = ? WHERE walk = ? AND cursor IS ?",
            vec![cursor.into(), at.walk.into(), at.cursor.clone().into()],
        )?;
    }
    Ok("ok")
}

/// The store step of the hourly pass. It never fails the pass: a failure of its own is logged by its code and answered
/// as its summary's code.
pub(crate) async fn pass(sql: &SqlStorage, env: &Env) -> Value {
    let mut tally = Tally::default();
    let code = match run(sql, env, &mut tally).await {
        Ok(code) => code,
        Err(error) => {
            tally.errors += 1;
            console_error!(
                "reconcile: the store step failed: code={}",
                error.code().unwrap_or("internal_error")
            );
            "failed"
        }
    };
    console_log!(
        "reconcile: stores: code={} listed={} asked={} settled={} reappeared={} orphans={} made_gone={} unanswered={} errors={}",
        code,
        tally.listed,
        tally.asked,
        tally.settled,
        tally.reappeared,
        tally.orphans,
        tally.made_gone,
        tally.unanswered,
        tally.errors
    );
    json!({
        "code": code, "listed": tally.listed, "asked": tally.asked, "settled": tally.settled, "reappeared": tally.reappeared,
        "orphans": tally.orphans, "made_gone": tally.made_gone, "unanswered": tally.unanswered, "errors": tally.errors,
    })
}
