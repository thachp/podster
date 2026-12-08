//! The custom Demo hostname's host and its applier (issue 979, slice G6; `docs/spec/DESIGN-DEMO.md` section 6, "Custom
//! host"). The request, its proof, the claim, Cloudflare's custom hostname and the long end are the claim machinery's own,
//! with the role `demo` (`hostname`, `custom_hostname`); this is only what serves on the name once routing opens it.
//!
//! - **One row a name** in `demo_custom_host` (step 117): routing opens it once the room's claim is committed, Cloudflare
//!   reads it `active` and the hostname's object holds this request's claim, live (`custom_hostname::route_demo`), and
//!   closes it as soon as any of that is read and fails, the claim ends, or the Demo is taken down.
//! - **What it serves is the main Demo host's,** worked out from the room's own rows each pass
//!   (`podster_core::demo::demo_custom_host_entry`): the same gate, the room's Demo gate ID, the same access epoch and the
//!   current revision's script under the main label, in the Demo's custom form naming this very host. So the access
//!   setting, every epoch raise and a switch of the current revision reach it as they reach the main host, with nothing
//!   to remember to rewrite. Nothing while no revision is current, while an operator holds the room down, or while the
//!   row is closed: the entry is then taken down.
//! - **The applier** runs from the Demo job's alarm, with the Demo provider alone, whatever `DESIGN_DEMOS` says, as every
//!   Demo takedown does. It records what it is about to write before it writes, asks the hostname's object again before
//!   any write that serves, and counts an entry as written or gone only on the provider's answer. The long end frees the
//!   claim only once [`entry_confirmed_absent`] holds.
//!
//! Logs carry the room's ID and codes only, never the hostname.
use super::*;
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
    Ok(true)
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
    request: String,
    open: bool,
    applied: Option<String>,
    confirmed: bool,
    next_at: Option<i64>,
}

fn hosts(sql: &SqlStorage) -> R<Vec<Host>> {
    Ok(rows(
        sql,
        "SELECT host, request_id, open, applied_value, confirmed, next_at FROM demo_custom_host ORDER BY host",
        vec![],
    )?
    .iter()
    .map(|row| Host {
        host: text(&row["host"]).unwrap_or_default(),
        request: text(&row["request_id"]).unwrap_or_default(),
        open: int(&row["open"]) == 1,
        applied: text(&row["applied_value"]),
        confirmed: int(&row["confirmed"]) == 1,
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
    Ok(due)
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
            "UPDATE demo_custom_host SET confirmed = 1, attempts = 0, next_at = NULL, updated_at = ? WHERE host = ?",
            vec![now.into(), hostname.into()],
        )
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
            return Ok(false);
        };
        let room = release_driver::room_id(sql);
        match wanted {
            Some(value) => {
                // Asked again before anything is served: the hostname's object must hold exactly this request's claim,
                // live. Refused, the host closes, so the next pass takes the entry down; unread, it waits.
                let route = super::custom_hostname::route_at_object(
                    &self.env,
                    sql,
                    &host.host,
                    &room,
                    &host.request,
                )
                .await;
                match route {
                    CustomRoute::Serve => {}
                    CustomRoute::Refuse(code) => {
                        console_log!(
                            "demo: a custom Demo host closed before its write: room={} code={}",
                            room,
                            code
                        );
                        let (store, name) = (sql.clone(), host.host.clone());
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
                        let (name, value) = (host.host.clone(), value.clone());
                        let store = sql.clone();
                        transaction_sync(&self.state, move || {
                            answered(&store, &name, Some(&value), false, now)
                        })?;
                        return Ok(true);
                    }
                }
                let label = rows(sql, "SELECT main_label FROM demo_config", vec![])?
                    .first()
                    .and_then(|row| text(&row["main_label"]))
                    .unwrap_or_default();
                let (store, name, sent) = (sql.clone(), host.host.clone(), value.clone());
                transaction_sync(&self.state, move || {
                    about_to(&store, &name, Some(&sent), now)
                })?;
                let taken = provider
                    .write_demo_custom_entry(&host.host, &value, &label)
                    .await;
                if !taken {
                    console_error!(
                        "demo: a custom Demo host's entry wasn't written: room={} code=demo_custom_entry_unwritten",
                        room
                    );
                }
                let (store, name) = (sql.clone(), host.host.clone());
                transaction_sync(&self.state, move || {
                    answered(&store, &name, Some(&value), taken, now)
                })?;
            }
            None => {
                let (store, name) = (sql.clone(), host.host.clone());
                transaction_sync(&self.state, move || about_to(&store, &name, None, now))?;
                let taken = provider.delete_demo_custom_entry(&host.host).await;
                if !taken {
                    console_error!(
                        "demo: a custom Demo host's entry wasn't removed: room={} code=demo_custom_entry_left",
                        room
                    );
                }
                let (store, name) = (sql.clone(), host.host.clone());
                transaction_sync(&self.state, move || {
                    answered(&store, &name, None, taken, now)
                })?;
            }
        }
        Ok(true)
    }
}
