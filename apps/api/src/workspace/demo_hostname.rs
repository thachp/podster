//! The custom Demo hostname's host and its applier (issue 979, slice G6; `docs/spec/DESIGN-DEMO.md` section 6, "Custom
//! host"). The request, its proof, the claim, Cloudflare's custom hostname and the long end are the claim machinery's own,
//! with the role `demo` (`hostname`, `custom_hostname`); this is only what serves on the name once routing opens it.
//!
//! - **One row a name** in `demo_custom_host` (step 119): routing opens it once the room's claim is committed, Cloudflare
//!   reads it `active` and the hostname's object holds this request's claim, live (`custom_hostname::route_demo`), and
//!   closes it as soon as any of that is read and fails, the claim ends, or the Demo is taken down.
//! - **What it serves is the main Demo host's,** worked out from the room's own rows each pass
//!   (`podster_core::demo::demo_custom_host_entry`): the same gate, the room's Demo gate ID, the same access epoch and the
//!   current revision's script under the main label, in the Demo's custom form naming this very host. So the access
//!   setting, every epoch raise and a switch of the current revision reach it as they reach the main host, with nothing
//!   to remember to rewrite. Nothing while no revision is current, while an operator holds the room down, or while the
//!   row is closed: the entry is then taken down.
//! - **The applier** runs from the Demo job's alarm, with the Demo provider alone, whatever `DESIGN_DEMOS` says, as every
//!   Demo takedown does. It records what it is about to write before it writes. **Before a write that may serve more**
//!   it asks routing's local checks and the hostname's object again, and works out what it wants once more after that
//!   (the security review of PR 1080, M1, L4 and L6); **a removal, or a write that only narrows** (to Room only, or a
//!   higher epoch, `podster_core::demo::demo_custom_write_narrows`), goes ahead even while the object can't be read. An
//!   entry counts as written, or gone, only when the provider took the call **and a read back finds it so** (L3). The
//!   long end frees the claim only once [`entry_confirmed_absent`] holds.
//!
//! - **The marker** (G6 decision 8, as production's custom hosts have theirs, `custom_marker`): once the applier has
//!   confirmed an entry that serves, the Demo's marker is fetched through the name itself, as a visitor would reach it
//!   (with a marker token for exactly that name on a Room-only Demo), and must be the current revision's. It is fetched
//!   at once and again after the poll, for at most `podster_core::release::MARKER_WAIT_MS` from the write; at that end
//!   the name is **set back**: it serves nothing, so its applier takes the entry down at once (a removal never waits),
//!   and only after a wait that doubles from a minute to an hour (`podster_core::custom_marker::reopen_wait_ms`) is it
//!   written again, a write that may serve more and so waits on routing's checks. A fetch whose host moved meanwhile
//!   records nothing (`podster_core::custom_marker::custom_record`). Each name's check is a row of `demo_custom_marker`
//!   (step 121).
//! - **The 5-minute reconcile** ([`check_entry`]) never writes or removes an entry: where what the provider holds on the
//!   name isn't what the applier last confirmed, the room forgets it confirmed it, and the applier makes it right, so a
//!   drifted entry is narrowed to what the room wants, or removed. Where the hostname's object doesn't hold this row's
//!   claim, live, the room closes the host at once, so a stale claim's entry is taken down. **Tightening never waits; a
//!   write that may serve more still needs routing's checks** (M1): a forgotten confirmation keeps `confirmed_value`, so
//!   the applier still tells a narrowing rewrite from one that may serve more.
//!
//! Logs carry the room's ID and codes only, never the hostname.
use super::*;
use crate::content_provider::Raw;
use podster_core::custom_marker::{
    custom_record, reopen_wait_ms, CustomRecord, AWAITING_CUSTOM_MARKER,
};
use podster_core::demo::job_backoff_ms;
use podster_core::hostname_requests::CustomRoute;

/// Whether the room's custom Demo host for `hostname` is open: `None` with no row for it.
pub(super) fn is_open(sql: &SqlStorage, hostname: &str) -> R<Option<bool>> {
    Ok(rows(
        sql,
        "SELECT open FROM demo_custom_host WHERE host = ?",
        vec![hostname.into()],
    )?
    .first()
    .map(|row| int(&row["open"]) == 1))
}

/// **Routing opens the custom Demo host** for `request`, in the caller's transaction. A name never written before is
/// recorded as confirmed absent, so its first pass writes the entry; one opened again keeps what its applier last
/// confirmed. Its tries start afresh. Answers whether it opened.
pub(super) fn open(sql: &SqlStorage, hostname: &str, request: &str, now: i64) -> R<bool> {
    exec(
        sql,
        "INSERT INTO demo_custom_host (host, request_id, open, applied_value, confirmed, attempts, next_at, updated_at)
           VALUES (?1, ?2, 1, NULL, 1, 0, NULL, ?3)
         ON CONFLICT (host) DO UPDATE SET request_id = ?2, open = 1, attempts = 0, next_at = NULL, updated_at = ?3",
        vec![hostname.into(), request.into(), now.into()],
    )?;
    Ok(true)
}

/// **Closes the custom Demo host** for `hostname`, in the caller's transaction, so its applier takes the entry down.
/// Answers whether it was open.
pub(super) fn close(sql: &SqlStorage, hostname: &str, now: i64) -> R<bool> {
    if is_open(sql, hostname)? != Some(true) {
        return Ok(false);
    }
    exec(
        sql,
        "UPDATE demo_custom_host SET open = 0, attempts = 0, next_at = NULL, updated_at = ? WHERE host = ?",
        vec![now.into(), hostname.into()],
    )?;
    marker_forgotten(sql, hostname, now)?;
    Ok(true)
}

/// The name stopped serving (closed, or its entry confirmed gone): what its marker last showed no longer holds, so the
/// next entry that serves there is checked afresh, the same value included (the security review of PR 1100). A set-back
/// is kept, so closing and opening again never cuts its wait short.
fn marker_forgotten(sql: &SqlStorage, hostname: &str, now: i64) -> R<()> {
    exec(
        sql,
        "UPDATE demo_custom_marker SET served_at = NULL, next_at = NULL, updated_at = ? WHERE host = ? AND served_at IS NOT NULL",
        vec![now.into(), hostname.into()],
    )
}

/// Whether the room has no custom Demo entry at `hostname` that it may have written: no row, or a closed row whose
/// applier confirmed the entry gone. The long end frees the claim only then.
pub(super) fn entry_confirmed_absent(sql: &SqlStorage, hostname: &str) -> R<bool> {
    let found = rows(
        sql,
        "SELECT open, applied_value, confirmed FROM demo_custom_host WHERE host = ?",
        vec![hostname.into()],
    )?;
    let Some(row) = found.first() else {
        return Ok(true);
    };
    Ok(int(&row["open"]) == 0 && row["applied_value"].is_null() && int(&row["confirmed"]) == 1)
}

/// One custom Demo host as its applier reads it.
struct Host {
    host: String,
    open: bool,
    applied: Option<String>,
    confirmed: bool,
    /// The last value the applier confirmed there (`None` for absent).
    confirmed_value: Option<String>,
    next_at: Option<i64>,
}

fn hosts(sql: &SqlStorage) -> R<Vec<Host>> {
    Ok(rows(
        sql,
        "SELECT host, open, applied_value, confirmed, confirmed_value, next_at FROM demo_custom_host ORDER BY host",
        vec![],
    )?
    .iter()
    .map(|row| Host {
        host: text(&row["host"]).unwrap_or_default(),
        open: int(&row["open"]) == 1,
        applied: text(&row["applied_value"]),
        confirmed: int(&row["confirmed"]) == 1,
        confirmed_value: text(&row["confirmed_value"]),
        next_at: row["next_at"].as_i64(),
    })
    .collect())
}

/// Whether a host's entry is owed: what the room wants there isn't what its applier last confirmed.
fn owed(sql: &SqlStorage, host: &Host) -> R<Option<Option<String>>> {
    let wanted = super::design::custom_host_wanted(sql, &host.host, host.open)?;
    Ok((!host.confirmed || host.applied != wanted).then_some(wanted))
}

/// When the applier is next due for any custom Demo host, if one is owed: at once, or after its backed-off wait.
pub(super) fn next_due(sql: &SqlStorage, now: i64) -> R<Option<i64>> {
    let mut due: Option<i64> = None;
    for host in hosts(sql)? {
        if owed(sql, &host)?.is_some() {
            let at = host.next_at.unwrap_or(now);
            due = Some(due.map_or(at, |due| due.min(at)));
        }
    }
    // A marker owed its fetch, and a set-back name owed its writing again once its wait is over.
    let marker = rows(
        sql,
        &format!(
            "SELECT min(due) AS due FROM (
               SELECT COALESCE(m.next_at, ?1) AS due FROM demo_custom_marker m JOIN demo_custom_host d ON d.host = m.host
                 WHERE {MARKER_OWED}
               UNION ALL SELECT set_back_until AS due FROM demo_custom_marker WHERE set_back_until > ?1)"
        ),
        vec![now.into()],
    )?
    .first()
    .and_then(|row| row["due"].as_i64());
    Ok(match (due, marker) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (a, b) => a.or(b),
    })
}

/// A name whose marker is owed its fetch: open, its entry confirmed exactly as the marker's row names it, not yet seen
/// served and not set back.
const MARKER_OWED: &str = "d.open = 1 AND d.confirmed = 1 AND d.applied_value = m.value AND m.served_at IS NULL AND m.set_back_until IS NULL";

/// Whether the name is set back now (G6 decision 8): its marker never came back as the current revision's within the
/// wait, and the wait before it is written again hasn't run out. It serves nothing meanwhile.
pub(super) fn set_back(sql: &SqlStorage, hostname: &str, now: i64) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT 1 AS held FROM demo_custom_marker WHERE host = ? AND set_back_until > ?",
        vec![hostname.into(), now.into()],
    )?
    .is_empty())
}

/// A write of `value` confirmed on the name: the marker's wait starts afresh for a value its row isn't checking, after a
/// set-back, or once the name stopped serving and its last check was forgotten ([`marker_forgotten`]). Only a value
/// already seen served keeps its row: a rewrite of that same entry, after the reconcile found it drifted while the name
/// kept serving, is the same switch.
fn marker_switched(sql: &SqlStorage, hostname: &str, value: &str, now: i64) -> R<()> {
    exec(
        sql,
        "INSERT INTO demo_custom_marker (host, value, switched_at, next_at, served_at, set_back_until, set_backs, last_code, updated_at)
           VALUES (?1, ?2, ?3, ?3, NULL, NULL, 0, NULL, ?3)
         ON CONFLICT (host) DO UPDATE SET value = ?2, switched_at = ?3, next_at = ?3, served_at = NULL, set_back_until = NULL,
           last_code = NULL, updated_at = ?3
         WHERE demo_custom_marker.value <> ?2 OR demo_custom_marker.set_back_until IS NOT NULL OR demo_custom_marker.served_at IS NULL",
        vec![hostname.into(), value.into(), now.into()],
    )
}

/// The marker the name must answer with for `value`: the Demo marker of the revision its script names, with that
/// revision's commit. `None` when the value isn't a custom Demo entry for this host or names no revision of the room's.
fn expected_marker(sql: &SqlStorage, hostname: &str, value: &str) -> R<Option<String>> {
    let Some((_, revision)) = podster_core::demo::demo_custom_entry_script(hostname, value)
        .and_then(|entry| podster_core::demo::demo_script_owner(entry.script))
    else {
        return Ok(None);
    };
    Ok(rows(
        sql,
        "SELECT commit_sha FROM demo_revision WHERE id = ?",
        vec![revision.into()],
    )?
    .first()
    .and_then(|row| text(&row["commit_sha"]))
    .and_then(|commit| podster_core::demo::demo_marker_body(revision, &commit)))
}

/// What came of one marker fetch, in the room's transaction (`podster_core::custom_marker::custom_record`): nothing kept
/// for a name that moved while the fetch was out; served; fetched again after the poll; or, at the wait's end, set back,
/// so the applier takes the entry down at once. Answers the outcome's code, for the logs.
fn record_marker(
    sql: &SqlStorage,
    hostname: &str,
    value: &str,
    seen: bool,
    now: i64,
) -> R<&'static str> {
    let found = rows(
        sql,
        &format!(
            "SELECT m.switched_at, m.set_backs FROM demo_custom_marker m JOIN demo_custom_host d ON d.host = m.host
               WHERE m.host = ? AND m.value = ? AND {MARKER_OWED}"
        ),
        vec![hostname.into(), value.into()],
    )?;
    let still = found.first();
    let switched_at = still.map_or(now, |row| int(&row["switched_at"]));
    let set_backs = still.map_or(0, |row| int(&row["set_backs"]));
    Ok(
        match custom_record(still.is_some(), seen, switched_at, now) {
            CustomRecord::Moved => "demo_custom_marker_moved",
            CustomRecord::Served => {
                exec(
                    sql,
                    "UPDATE demo_custom_marker SET served_at = ?, set_backs = 0, next_at = NULL, last_code = NULL, updated_at = ? WHERE host = ?",
                    vec![now.into(), now.into(), hostname.into()],
                )?;
                "demo_custom_marker_served"
            }
            CustomRecord::Retry { at } => {
                exec(
                    sql,
                    "UPDATE demo_custom_marker SET next_at = ?, last_code = ?, updated_at = ? WHERE host = ?",
                    vec![
                        at.into(),
                        AWAITING_CUSTOM_MARKER.into(),
                        now.into(),
                        hostname.into(),
                    ],
                )?;
                AWAITING_CUSTOM_MARKER
            }
            CustomRecord::SetBack { code } => {
                let set_backs = set_backs.saturating_add(1);
                let wait = reopen_wait_ms(u32::try_from(set_backs).unwrap_or(u32::MAX));
                exec(
                    sql,
                    "UPDATE demo_custom_marker SET set_back_until = ?, set_backs = ?, next_at = NULL, last_code = ?, updated_at = ? WHERE host = ?",
                    vec![
                        now.saturating_add(wait).into(),
                        set_backs.into(),
                        code.into(),
                        now.into(),
                        hostname.into(),
                    ],
                )?;
                // Taken down at once: a removal never waits.
                exec(
                    sql,
                    "UPDATE demo_custom_host SET attempts = 0, next_at = NULL, updated_at = ? WHERE host = ?",
                    vec![now.into(), hostname.into()],
                )?;
                code
            }
        },
    )
}

/// **The 5-minute reconcile found the name's entry** holding `found` (`None` when it couldn't be read), and the hostname's
/// object answered `claim` (`{ request_id, live }`, or null when it holds none). `(known, changed)`: known only for a name
/// the room has a `demo_custom_host` row for. **The reconcile never writes or removes an entry here:**
///
/// - **A stale claim** (the object doesn't hold this row's request's claim, claimed in the room and live) closes an open
///   host at once, so its applier takes the entry down: tightening never waits (G6 decision 7).
/// - **A drifted entry** (anything but exactly what the applier last confirmed there, a value where it confirmed none
///   among it) makes the room forget it confirmed the name, so the applier writes what it wants now, or removes it. The
///   last confirmed value is kept, so a rewrite that may serve more than it still waits on routing's checks (M1).
pub(super) fn check_entry(
    sql: &SqlStorage,
    host: &str,
    found: Option<&str>,
    claim: &Value,
    now: i64,
) -> R<(bool, bool)> {
    let row = rows(
        sql,
        "SELECT request_id, open, applied_value, confirmed FROM demo_custom_host WHERE host = ?",
        vec![host.into()],
    )?;
    let Some(row) = row.first() else {
        return Ok((false, false));
    };
    let request = text(&row["request_id"]).unwrap_or_default();
    let live = claim["live"].as_bool() == Some(true)
        && claim["request_id"].as_str() == Some(request.as_str())
        && !rows(
            sql,
            "SELECT 1 AS held FROM hostname_request WHERE id = ? AND hostname = ? AND open = 1 AND state = 'claimed'",
            vec![request.as_str().into(), host.into()],
        )?
        .is_empty();
    if int(&row["open"]) == 1 && !live {
        close(sql, host, now)?;
        return Ok((true, true));
    }
    if int(&row["confirmed"]) != 1 {
        // Already owed: the applier makes it right.
        return Ok((true, false));
    }
    if found.is_some() && row["applied_value"].as_str() == found {
        return Ok((true, false));
    }
    exec(
        sql,
        "UPDATE demo_custom_host SET confirmed = 0, attempts = 0, next_at = NULL, updated_at = ? WHERE host = ?",
        vec![now.into(), host.into()],
    )?;
    Ok((true, true))
}

/// Records what the applier is about to write (`None` for a removal), unconfirmed, before it is sent.
fn about_to(sql: &SqlStorage, hostname: &str, value: Option<&str>, now: i64) -> R<()> {
    exec(
        sql,
        "UPDATE demo_custom_host SET applied_value = ?, confirmed = 0, updated_at = ? WHERE host = ?",
        vec![value.into(), now.into(), hostname.into()],
    )
}

/// Records the provider's answer: confirmed while what was sent is still what the row says was sent; otherwise a try
/// that settled nothing, backed off.
fn answered(sql: &SqlStorage, hostname: &str, value: Option<&str>, taken: bool, now: i64) -> R<()> {
    let found = rows(
        sql,
        "SELECT applied_value, attempts FROM demo_custom_host WHERE host = ?",
        vec![hostname.into()],
    )?;
    let Some(row) = found.first() else {
        return Ok(());
    };
    let same = text(&row["applied_value"]).as_deref() == value;
    if taken && same {
        exec(
            sql,
            "UPDATE demo_custom_host SET confirmed = 1, confirmed_value = applied_value, attempts = 0, next_at = NULL, updated_at = ? WHERE host = ?",
            vec![now.into(), hostname.into()],
        )?;
        match value {
            Some(value) => marker_switched(sql, hostname, value, now),
            None => marker_forgotten(sql, hostname, now),
        }
    } else {
        let attempts = int(&row["attempts"]).saturating_add(1);
        exec(
            sql,
            "UPDATE demo_custom_host SET attempts = ?, next_at = ?, updated_at = ? WHERE host = ?",
            vec![
                attempts.into(),
                now.saturating_add(job_backoff_ms(attempts)).into(),
                now.into(),
                hostname.into(),
            ],
        )
    }
}

impl Workspace {
    /// **One pass of the custom Demo host's applier** (slice G6), from the Demo job's alarm, with the Demo provider: the
    /// first host whose entry is owed and whose wait is over, written or taken down. Answers whether it had one to work,
    /// so the Demo job does nothing else in this pass.
    pub(super) async fn demo_custom_host_pass(
        &self,
        sql: &SqlStorage,
        provider: &crate::content_provider::Provider,
        now: i64,
    ) -> R<bool> {
        let mut found = None;
        for host in hosts(sql)? {
            if host.next_at.is_some_and(|at| at > now) {
                continue;
            }
            if let Some(wanted) = owed(sql, &host)? {
                found = Some((host, wanted));
                break;
            }
        }
        let Some((host, wanted)) = found else {
            // Nothing owed a write: a marker owed its fetch, if one is.
            return self.demo_custom_marker_pass(sql, now).await;
        };
        let room = release_driver::room_id(sql);
        let name = host.host.clone();
        let taken = match wanted {
            Some(value) => {
                // A write that may serve more waits on routing's checks, the room's own and the hostname's object's
                // (L4, M1); one that only narrows never does.
                let narrows = podster_core::demo::demo_custom_write_narrows(
                    &name,
                    host.confirmed_value.as_deref(),
                    &value,
                );
                if !narrows {
                    match self.demo_custom_routed(sql, &name, &room).await? {
                        CustomRoute::Serve => {}
                        CustomRoute::Refuse(code) => {
                            console_log!(
                                "demo: a custom Demo host closed before its write: room={} code={}",
                                room,
                                code
                            );
                            let (store, name) = (sql.clone(), name.clone());
                            transaction_sync(&self.state, move || {
                                close(&store, &name, now).map(|_| ())
                            })?;
                            return Ok(true);
                        }
                        CustomRoute::Wait(code) => {
                            console_error!(
                                "demo: a custom Demo host's write waits: room={} code={}",
                                room,
                                code
                            );
                            let (store, name, value) = (sql.clone(), name.clone(), value.clone());
                            transaction_sync(&self.state, move || {
                                answered(&store, &name, Some(&value), false, now)
                            })?;
                            return Ok(true);
                        }
                    }
                }
                // What the room wants, worked out again now that the object was asked (L6): moved meanwhile, nothing
                // is written, and the next pass takes what it wants then.
                let open = is_open(sql, &name)? == Some(true);
                if super::design::custom_host_wanted(sql, &name, open)?.as_deref()
                    != Some(value.as_str())
                {
                    return Ok(true);
                }
                let label = rows(sql, "SELECT main_label FROM demo_config", vec![])?
                    .first()
                    .and_then(|row| text(&row["main_label"]))
                    .unwrap_or_default();
                let (store, sent, at) = (sql.clone(), value.clone(), name.clone());
                transaction_sync(&self.state, move || about_to(&store, &at, Some(&sent), now))?;
                let written = provider
                    .write_demo_custom_entry(&name, &value, &label)
                    .await;
                // Written only when a read back finds exactly it (L3).
                let found = provider.read_raw_entry(&name).await;
                let taken = written && matches!(&found, Raw::Value(read) if *read == value);
                if !taken {
                    console_error!(
                        "demo: a custom Demo host's entry wasn't written: room={} code=demo_custom_entry_unwritten",
                        room
                    );
                }
                (Some(value), taken)
            }
            None => {
                let (store, at) = (sql.clone(), name.clone());
                transaction_sync(&self.state, move || about_to(&store, &at, None, now))?;
                let deleted = provider.delete_demo_custom_entry(&name).await;
                // Gone only when a read back finds no custom Demo entry of this host's there (L3).
                let found = provider.read_raw_entry(&name).await;
                let gone = match &found {
                    Raw::Absent | Raw::NotText => true,
                    Raw::Value(read) => {
                        podster_core::demo::demo_custom_entry_script(&name, read).is_none()
                    }
                    Raw::Unknown => false,
                };
                let taken = deleted && gone;
                if !taken {
                    console_error!(
                        "demo: a custom Demo host's entry wasn't removed: room={} code=demo_custom_entry_left",
                        room
                    );
                }
                (None, taken)
            }
        };
        let (value, taken) = taken;
        let serves = taken && value.is_some();
        let store = sql.clone();
        transaction_sync(&self.state, move || {
            answered(&store, &name, value.as_deref(), taken, now)
        })?;
        // An entry that serves, just confirmed: its marker is fetched through the name at once.
        if serves {
            self.demo_custom_marker_pass(sql, now).await?;
        }
        Ok(true)
    }

    /// **One marker fetch through a custom Demo hostname** (G6 decision 8): the first name whose marker is owed and due,
    /// fetched as a visitor would reach it, and what came of it recorded in the room's transaction. Answers whether there
    /// was one.
    async fn demo_custom_marker_pass(&self, sql: &SqlStorage, now: i64) -> R<bool> {
        let due = rows(
            sql,
            &format!(
                "SELECT m.host, m.value FROM demo_custom_marker m JOIN demo_custom_host d ON d.host = m.host
                   WHERE {MARKER_OWED} AND (m.next_at IS NULL OR m.next_at <= ?) ORDER BY m.host LIMIT 1"
            ),
            vec![now.into()],
        )?;
        let Some((name, value)) = due
            .first()
            .and_then(|row| Some((text(&row["host"])?, text(&row["value"])?)))
        else {
            return Ok(false);
        };
        let expected = expected_marker(sql, &name, &value)?;
        let gate = super::demo_job::gate_id(sql)?;
        let seen = match &expected {
            Some(expected) => matches!(
                crate::content_provider::fetch_demo_custom_marker(&self.env, &name, &value, &gate)
                    .await,
                Some((200, body)) if body == expected.as_bytes()
            ),
            None => false,
        };
        let outcome = Rc::new(RefCell::new(""));
        let (slot, store) = (outcome.clone(), sql.clone());
        transaction_sync(&self.state, move || {
            *slot.borrow_mut() = record_marker(&store, &name, &value, seen, now)?;
            Ok(())
        })?;
        let code = *outcome.borrow();
        if code != "demo_custom_marker_served" {
            console_log!(
                "demo: a custom Demo host's marker: room={} code={}",
                release_driver::room_id(sql),
                code
            );
        }
        Ok(true)
    }

    /// Routing's checks for a custom Demo host, asked again before a write that may serve more (L4): the room's own
    /// (`custom_hostname::route_local_for`), for exactly the open request this row is under, then the hostname's object.
    async fn demo_custom_routed(&self, sql: &SqlStorage, host: &str, room: &str) -> R<CustomRoute> {
        let claims_open = super::hostname::claims_open(sql);
        let (local, request) = super::custom_hostname::route_local_for(sql, host, claims_open)?;
        let row = rows(
            sql,
            "SELECT request_id FROM demo_custom_host WHERE host = ?",
            vec![host.into()],
        )?
        .first()
        .and_then(|row| text(&row["request_id"]));
        Ok(match (local, request) {
            (CustomRoute::Serve, Some(request)) if Some(&request) == row.as_ref() => {
                super::custom_hostname::route_at_object(&self.env, sql, host, room, &request).await
            }
            (CustomRoute::Serve, _) => CustomRoute::Refuse("hostname_not_claimed"),
            (other, _) => other,
        })
    }
}
