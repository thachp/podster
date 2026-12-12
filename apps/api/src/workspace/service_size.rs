//! **The storage cap of a managed database** (issue 892; `docs/spec/MANAGED-SERVICES.md` section 6, decision 279,
//! question 2; the architect's ruling 88 of 2026-12-08). What it decides is pure, in `podster_core::app_storage`; here
//! is what the room reads, keeps and writes.
//!
//! - **Sizes,** from the room's alarm ([`Workspace::service_size_upkeep`]), **behind `APP_SERVICES` and the D1-only
//!   credential:** each made service database the room records (`app_service_resource`), production's and the
//!   preview's, connected or not, is read hourly by its ID: D1's own metadata, `file_size`, never a query and never a row
//!   (ruling 88; decision 267). A read that decides nothing keeps the last size and is tried again sooner; one that says
//!   gone forgets it. A database owed its deletion is no longer the room's to size.
//! - **Which labels are full** ([`wanted`]): the room's current production label when any production database's last
//!   size is at 500 MB, and its current preview slot's label when any preview database's is. Every other label the room
//!   wrote a key for wants it gone: a retired label, a deleted preview, a deleted room, a database deleted or shrunk
//!   below the cap.
//! - **The keys,** in the serve entries' namespace with the routing credential, through the room's content provider: written
//!   while wanted, deleted when not, each counted done only on the provider's own `success`, and tried again with a
//!   growing wait otherwise. While the key is there the content Worker refuses the label's writes, `app_storage_full`,
//!   and its reads go on; nothing is deleted. A key stays as last written while `APP_SERVICES` is off: off means no
//!   provider call.
//!
//! Logs carry the room's ID and codes only: never a label, a binding name, a database's name or ID, or a token.
use super::release_recheck::release_now;
use super::*;
use crate::app_stores::StoreProvider;
use podster_core::app_services::environment_name;
use podster_core::app_storage::{
    environment_full, flag_step, flag_wait_ms, storage_cap_told, FlagStep, SizeRead,
    READ_INTERVAL_MS, STORAGE_CAP_MISSING, STORAGE_CAP_REFUSED, STORAGE_CAP_SETTING,
    STORAGE_CAP_UNREAD,
};
use podster_core::preview::Environment;

/// Sizes read in one alarm. A room has at most two services, each with two environments.
const BATCH: i64 = 8;

fn log(sql: &SqlStorage, code: &str) {
    console_log!(
        "service size: room={} code={}",
        release_driver::room_id(sql),
        code
    );
}

/// Whether the room has the step's tables: a room on an older schema has nothing to size.
fn migrated(sql: &SqlStorage) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT 1 AS t FROM sqlite_master WHERE type = 'table' AND name = 'app_storage_flag'",
        vec![],
    )?
    .is_empty())
}

/// Every database the room may read the size of, by name and D1's ID: each made service database, and each `STORE`
/// made and not owed its deletion (decision 279, question 1: `STORE` counts as one of the app's databases, so it is held
/// to the same cap; PR 1079's review). A database owed its deletion is no longer the room's to size.
const LIVE: &str = "SELECT resource_name AS name, resource_id AS id FROM app_service_resource WHERE state = 'made' AND resource_id IS NOT NULL
  UNION ALL SELECT store_name AS name, store_id AS id FROM app_store WHERE store_id IS NOT NULL AND delete_owed_at IS NULL";

/// One made database the room may read the size of.
struct Made {
    name: String,
    id: String,
    attempts: i64,
}

/// Made databases due a read at `now`: never read, or read an hour ago, or a try that decided nothing due again.
fn due_reads(sql: &SqlStorage, now: i64) -> R<Vec<Made>> {
    Ok(rows(
        sql,
        &format!(
            "SELECT l.name, l.id, z.next_at, z.attempts FROM ({LIVE}) l
               LEFT JOIN app_service_size z ON z.resource_id = l.id
              ORDER BY coalesce(z.next_at, 0), l.id"
        ),
        vec![],
    )?
    .iter()
    // Due when never tried, when its time came, or when the clock reads earlier than an hour before it: set back.
    .filter(|row| {
        row["next_at"]
            .as_i64()
            .is_none_or(|next| now >= next || now < next.saturating_sub(READ_INTERVAL_MS))
    })
    .take(BATCH as usize)
    .filter_map(|row| {
        Some(Made {
            name: text(&row["name"])?,
            id: text(&row["id"])?,
            attempts: int(&row["attempts"]),
        })
    })
    .collect())
}

/// Records what a read said.
fn record_read(sql: &SqlStorage, made: &Made, read: SizeRead, now: i64) -> R<()> {
    match read {
        SizeRead::Bytes(bytes) => exec(
            sql,
            "INSERT INTO app_service_size (resource_id, bytes, read_at, next_at, attempts) VALUES (?1, ?2, ?3, ?4, 0)
               ON CONFLICT (resource_id) DO UPDATE SET bytes = ?2, read_at = ?3, next_at = ?4, attempts = 0",
            vec![
                made.id.as_str().into(),
                i64::try_from(bytes).unwrap_or(i64::MAX).into(),
                now.into(),
                now.saturating_add(READ_INTERVAL_MS).into(),
            ],
        ),
        SizeRead::Gone => exec(
            sql,
            "INSERT INTO app_service_size (resource_id, bytes, read_at, next_at, attempts) VALUES (?1, NULL, NULL, ?2, 0)
               ON CONFLICT (resource_id) DO UPDATE SET bytes = NULL, read_at = NULL, next_at = ?2, attempts = 0",
            vec![
                made.id.as_str().into(),
                now.saturating_add(READ_INTERVAL_MS).into(),
            ],
        ),
        SizeRead::Unknown | SizeRead::Refused => exec(
            sql,
            "INSERT INTO app_service_size (resource_id, bytes, read_at, next_at, attempts) VALUES (?1, NULL, NULL, ?2, 1)
               ON CONFLICT (resource_id) DO UPDATE SET next_at = ?2, attempts = attempts + 1",
            vec![
                made.id.as_str().into(),
                now.saturating_add(flag_wait_ms(made.attempts)).into(),
            ],
        ),
    }
}

/// The last sizes of an environment's made databases, those the room still records as its own.
fn sizes(sql: &SqlStorage, environment: Environment) -> R<Vec<u64>> {
    Ok(rows(
        sql,
        "SELECT z.bytes FROM app_service_resource r JOIN app_service_size z ON z.resource_id = r.resource_id
          WHERE r.state = 'made' AND r.environment = ? AND z.bytes IS NOT NULL",
        vec![environment_name(environment).into()],
    )?
    .iter()
    .filter_map(|row| row["bytes"].as_i64())
    .map(|bytes| bytes.max(0) as u64)
    .collect())
}

/// Whether a label's own `STORE`, made and not owed its deletion, was last read at its cap.
fn store_full(sql: &SqlStorage, label: &str) -> R<bool> {
    Ok(environment_full(
        rows(
            sql,
            "SELECT z.bytes FROM app_store s JOIN app_service_size z ON z.resource_id = s.store_id
              WHERE s.label = ? AND s.delete_owed_at IS NULL AND z.bytes IS NOT NULL",
            vec![label.into()],
        )?
        .iter()
        .filter_map(|row| row["bytes"].as_i64())
        .map(|bytes| bytes.max(0) as u64),
    ))
}

/// The current label of an environment: production's current app label, or the current preview slot's. `None` for none.
pub(super) fn current_label(sql: &SqlStorage, environment: Environment) -> R<Option<String>> {
    let query = match environment {
        Environment::Production => "SELECT label FROM app_label WHERE current = 1",
        Environment::Preview => "SELECT label FROM preview_slot WHERE current = 1",
    };
    Ok(rows(sql, query, vec![])?
        .first()
        .and_then(|row| text(&row["label"])))
}

/// The labels that are full now, each with its environment: the room's current production label when production's service
/// databases or that label's `STORE` are at the cap, its current preview slot's label when the preview's are. A deleted
/// room has none. Whatever any cleanup window says: [`wanted`] takes those away.
pub(super) fn full_labels(sql: &SqlStorage) -> R<Vec<(String, Environment)>> {
    if room_delete::is_deleted(sql)? {
        return Ok(Vec::new());
    }
    let mut labels = Vec::new();
    for environment in [Environment::Production, Environment::Preview] {
        if let Some(label) = current_label(sql, environment)? {
            if environment_full(sizes(sql, environment)?) || store_full(sql, &label)? {
                labels.push((label, environment));
            }
        }
    }
    Ok(labels)
}

/// The labels the room wants a key for at `now`: every full label ([`full_labels`]) but one inside an open cleanup window
/// (the architect's ruling 93; `storage_cleanup`), whose writes go through until the window ends.
pub(super) fn wanted(sql: &SqlStorage, now: i64) -> R<Vec<String>> {
    let mut labels = Vec::new();
    for (label, _) in full_labels(sql)? {
        if !super::storage_cleanup::open(sql, &label, now)? {
            labels.push(label);
        }
    }
    Ok(labels)
}

/// Brings `app_storage_flag` to what [`wanted`] says: a row wanting the key for each full label, and every other row
/// wanting it gone. A row whose want changes is due at once. Answers whether anything changed.
fn settle_wants(sql: &SqlStorage, now: i64) -> R<bool> {
    let want = wanted(sql, now)?;
    let mut changed = false;
    for label in &want {
        let held = rows(
            sql,
            "SELECT wanted FROM app_storage_flag WHERE label = ?",
            vec![label.as_str().into()],
        )?;
        match held.first() {
            Some(row) if int(&row["wanted"]) == 1 => {}
            Some(_) => {
                exec(
                    sql,
                    "UPDATE app_storage_flag SET wanted = 1, attempts = 0, next_at = ?2, updated_at = ?2 WHERE label = ?1",
                    vec![label.as_str().into(), now.into()],
                )?;
                changed = true;
            }
            None => {
                exec(
                    sql,
                    "INSERT INTO app_storage_flag (label, wanted, written, attempts, next_at, updated_at) VALUES (?1, 1, NULL, 0, ?2, ?2)",
                    vec![label.as_str().into(), now.into()],
                )?;
                changed = true;
            }
        }
    }
    for row in rows(
        sql,
        "SELECT label FROM app_storage_flag WHERE wanted = 1",
        vec![],
    )? {
        let Some(label) = text(&row["label"]) else {
            continue;
        };
        if !want.contains(&label) {
            exec(
                sql,
                "UPDATE app_storage_flag SET wanted = 0, attempts = 0, next_at = ?2, updated_at = ?2 WHERE label = ?1",
                vec![label.as_str().into(), now.into()],
            )?;
            changed = true;
        }
    }
    Ok(changed)
}

/// A key not yet as wanted, and due.
struct Flag {
    label: String,
    wanted: bool,
    attempts: i64,
}

fn due_flags(sql: &SqlStorage, now: i64) -> R<Vec<Flag>> {
    Ok(rows(
        sql,
        "SELECT label, wanted, written, attempts FROM app_storage_flag
          WHERE next_at IS NOT NULL AND next_at <= ? ORDER BY next_at, label LIMIT ?",
        vec![now.into(), BATCH.into()],
    )?
    .iter()
    .filter_map(|row| {
        let wanted = int(&row["wanted"]) == 1;
        let written = row["written"].as_i64().map(|written| written == 1);
        (flag_step(wanted, written) != FlagStep::Settled).then(|| Flag {
            label: text(&row["label"]).unwrap_or_default(),
            wanted,
            attempts: int(&row["attempts"]),
        })
    })
    .collect())
}

/// Records a key's write or delete: done, the row settles (and goes, once gone and not wanted); not confirmed, it is
/// unknown and tried again later. Only if the row still wants what was sent.
fn record_flag(sql: &SqlStorage, flag: &Flag, done: bool, now: i64) -> R<()> {
    if done {
        exec(
            sql,
            "UPDATE app_storage_flag SET written = wanted, attempts = 0, next_at = NULL, updated_at = ?3
              WHERE label = ?1 AND wanted = ?2",
            vec![
                flag.label.as_str().into(),
                flag_value(flag.wanted),
                now.into(),
            ],
        )?;
        exec(
            sql,
            "DELETE FROM app_storage_flag WHERE label = ? AND wanted = 0 AND written = 0",
            vec![flag.label.as_str().into()],
        )
    } else {
        exec(
            sql,
            "UPDATE app_storage_flag SET written = NULL, attempts = attempts + 1, next_at = ?3, updated_at = ?4
              WHERE label = ?1 AND wanted = ?2",
            vec![
                flag.label.as_str().into(),
                flag_value(flag.wanted),
                now.saturating_add(flag_wait_ms(flag.attempts)).into(),
                now.into(),
            ],
        )
    }
}

fn flag_value(value: bool) -> V {
    store::flag(value)
}

/// When the job next has something to do, or `None`. `switched_on` is `APP_SERVICES`, read by the caller only while the
/// room has a made database or a key row: off, nothing is due and the room isn't woken for it.
pub(super) fn next_due(sql: &SqlStorage, switched_on: bool, now: i64) -> R<Option<i64>> {
    if !switched_on || !migrated(sql)? {
        return Ok(None);
    }
    let mut due: Option<i64> = None;
    let mut take = |at: i64| due = Some(due.map_or(at, |d: i64| d.min(at)));
    for row in rows(
        sql,
        &format!(
            "SELECT z.next_at FROM ({LIVE}) l LEFT JOIN app_service_size z ON z.resource_id = l.id"
        ),
        vec![],
    )? {
        take(row["next_at"].as_i64().unwrap_or(now));
    }
    if let Some(at) = rows(
        sql,
        "SELECT min(next_at) AS due FROM app_storage_flag WHERE next_at IS NOT NULL",
        vec![],
    )?
    .first()
    .and_then(|row| row["due"].as_i64())
    {
        take(at);
    }
    // A cleanup window's end (ruling 93): the sizes are read again and the key wanted again then.
    if let Some(at) = super::storage_cleanup::next_due(sql, now)? {
        take(at);
    }
    // A want that changed since the last pass (a database deleted, a label retired, a preview gone, a window opened) is
    // due now.
    let want = wanted(sql, now)?;
    let held: Vec<String> = rows(
        sql,
        "SELECT label FROM app_storage_flag WHERE wanted = 1",
        vec![],
    )?
    .iter()
    .filter_map(|row| text(&row["label"]))
    .collect();
    if want.len() != held.len() || want.iter().any(|label| !held.contains(label)) {
        take(now);
    }
    Ok(due)
}

/// Whether the room has anything the job could act on: a made database or a key row. The alarm's schedule reads
/// `APP_SERVICES` only then.
pub(super) fn has_work(sql: &SqlStorage) -> R<bool> {
    if !migrated(sql)? {
        return Ok(false);
    }
    // Test builds only: the job is a test's to ask for (`test_service_size_on`), so it neither reads nor arms the alarm in
    // the other specs' rooms, which hold stores and service databases of their own.
    #[cfg(feature = "failpoints")]
    if rows(
        sql,
        "SELECT 1 AS t FROM sqlite_master WHERE type = 'table' AND name = 'test_service_size_on'",
        vec![],
    )?
    .is_empty()
    {
        return Ok(false);
    }
    Ok(!rows(
        sql,
        &format!(
            "SELECT 1 AS w FROM ({LIVE}) UNION ALL SELECT 1 AS w FROM app_storage_flag LIMIT 1"
        ),
        vec![],
    )?
    .is_empty()
        || super::storage_cleanup::has_rows(sql)?)
}

/// Whether the room holds a storage-cap key for `label`: it wants it written, or its removal isn't yet confirmed. The
/// serve reconcile tells a key no room holds as an orphan.
pub(super) fn holds_key(sql: &SqlStorage, label: &str) -> R<bool> {
    if !migrated(sql)? {
        return Ok(false);
    }
    Ok(!rows(
        sql,
        "SELECT 1 AS h FROM app_storage_flag WHERE label = ?",
        vec![label.into()],
    )?
    .is_empty())
}

/// What a person's read shows of one environment's database size: bytes and when they were read, and whether it is at
/// its cap; `null` until a read answered. Never a name or an ID.
pub(super) fn storage_view(
    sql: &SqlStorage,
    service_id: &str,
    environment: Environment,
) -> R<Value> {
    if !migrated(sql)? {
        return Ok(Value::Null);
    }
    let found = rows(
        sql,
        "SELECT z.bytes, z.read_at FROM app_service_resource r JOIN app_service_size z ON z.resource_id = r.resource_id
          WHERE r.service_id = ? AND r.environment = ? AND r.state = 'made' AND z.bytes IS NOT NULL",
        vec![service_id.into(), environment_name(environment).into()],
    )?;
    Ok(found.first().map_or(Value::Null, storage_json))
}

/// One size row as a person's read shows it.
fn storage_json(row: &Value) -> Value {
    let bytes = row["bytes"].as_i64().unwrap_or(0).max(0) as u64;
    json!({
        "bytes": bytes,
        "read_at": row["read_at"],
        "full": podster_core::app_storage::at_cap(bytes),
    })
}

/// The size of a label's own `STORE`, made and not owed its deletion, as D1 last said it; `null` for no label, no
/// store, or one never read.
fn store_storage(sql: &SqlStorage, label: Option<String>) -> R<Value> {
    let Some(label) = label else {
        return Ok(Value::Null);
    };
    let found = rows(
        sql,
        "SELECT z.bytes, z.read_at FROM app_store s JOIN app_service_size z ON z.resource_id = s.store_id
          WHERE s.label = ? AND s.delete_owed_at IS NULL AND z.bytes IS NOT NULL",
        vec![label.into()],
    )?;
    Ok(found.first().map_or(Value::Null, storage_json))
}

/// What a person's read shows of the app's `STORE` (PR 1088's demo; decision 279 counts it as one of the app's databases
/// and holds it to the same cap): the current production label's store and the current preview slot's, each as
/// [`storage_view`] shows a service database's, `null` until a read answered. The same labels [`wanted`] judges. People
/// only, as every size: an agent's read never has it. Never the store's name or ID.
pub(super) fn store_view(sql: &SqlStorage) -> R<Value> {
    if !migrated(sql)? {
        return Ok(json!({ "production": null, "preview": null }));
    }
    let current = |query: &str| -> R<Option<String>> {
        Ok(rows(sql, query, vec![])?
            .first()
            .and_then(|row| text(&row["label"])))
    };
    Ok(json!({
        "production": store_storage(sql, current("SELECT label FROM app_label WHERE current = 1")?)?,
        "preview": store_storage(sql, current("SELECT label FROM preview_slot WHERE current = 1")?)?,
    }))
}

/// The tables the room's erasure empties: the sizes, and the cleanup windows, which hold who started each.
/// `app_storage_flag` names a key outside the room and is kept until
/// the key is gone.
pub(super) const ERASED: &[&str] = &["app_service_size", "app_storage_cleanup"];

impl Workspace {
    /// Tells operators that the room's databases' sizes can't be read, so their storage cap doesn't apply (the review of
    /// PR 1079): the finding [`STORAGE_CAP_UNREAD`] about the setting [`STORAGE_CAP_SETTING`], by its name, with why in
    /// its detail. One finding for the deployment, however many rooms tell it; never a room's ID, a label, a database or
    /// the credential. Best effort: a finding that isn't kept is logged, and the next try tells it again.
    async fn tell_cap_unread(&self, sql: &SqlStorage, detail: &str) {
        console_error!(
            "service size: room={} code={STORAGE_CAP_UNREAD} detail={detail}",
            release_driver::room_id(sql)
        );
        let finding =
            json!({ "code": STORAGE_CAP_UNREAD, "subject": STORAGE_CAP_SETTING, "detail": detail });
        let told = crate::moderation::call(
            &self.env,
            crate::reconcile::FINDING_PATH,
            Method::Post,
            Some(finding),
        )
        .await
        .is_ok_and(|response| response.status_code() == 200);
        if !told {
            log(sql, "finding_not_kept");
        }
    }

    /// **One pass of the storage cap** (issue 892), from the room's alarm after the service deletion job: the sizes due,
    /// then which labels are full, then each key not yet as wanted. Behind `APP_SERVICES`; the sizes need the D1-only
    /// credential and the keys the content provider, each skipped, and logged, while missing.
    pub(super) async fn service_size_upkeep(&self) -> R<()> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? || store::needs_migration(&sql)? || !has_work(&sql)? {
            return Ok(());
        }
        if !crate::app_services::switched_on(&self.env).await {
            return Ok(());
        }
        let now = release_now(&sql);
        // A cleanup window that ended has its environment's sizes read again in this pass, before the key is decided; a row
        // the daily rule no longer needs goes (ruling 93).
        let ending = sql.clone();
        transaction_sync(&self.state, move || {
            super::storage_cleanup::upkeep(&ending, release_now(&ending))
        })?;
        let reads = due_reads(&sql, now)?;
        // Whether operators are told this pass that the cap can't be read, and why: once a pass at most.
        let mut unread: Option<&str> = None;
        if !reads.is_empty() {
            match StoreProvider::from_env(&self.env) {
                None => {
                    log(&sql, podster_core::app_store::STORE_PROVIDER_MISSING);
                    // Nothing is read, so each due database waits as a read that decided nothing does, and is told on the
                    // same tries a refused one is.
                    for made in &reads {
                        record_read(&sql, made, SizeRead::Unknown, now)?;
                        if storage_cap_told(made.attempts) {
                            unread = Some(STORAGE_CAP_MISSING);
                        }
                    }
                }
                Some(provider) => {
                    for made in &reads {
                        let read = provider.size(&made.id, &made.name).await;
                        // Only while the room still records it as its own: a deletion owed meanwhile isn't sized.
                        let still = !rows(
                            &sql,
                            &format!("SELECT 1 AS m FROM ({LIVE}) WHERE id = ?"),
                            vec![made.id.as_str().into()],
                        )?
                        .is_empty();
                        if still {
                            record_read(&sql, made, read, release_now(&sql))?;
                        }
                        match read {
                            SizeRead::Unknown => log(&sql, "size_unread"),
                            SizeRead::Refused => {
                                log(&sql, "size_read_refused");
                                if storage_cap_told(made.attempts) {
                                    unread = Some(STORAGE_CAP_REFUSED);
                                }
                            }
                            SizeRead::Bytes(_) | SizeRead::Gone => {}
                        }
                    }
                }
            }
        }
        if let Some(detail) = unread {
            self.tell_cap_unread(&sql, detail).await;
        }
        // Sizes of databases no longer the room's are forgotten.
        exec(
            &sql,
            &format!(
                "DELETE FROM app_service_size WHERE resource_id NOT IN (SELECT id FROM ({LIVE}))"
            ),
            vec![],
        )?;
        let settling = sql.clone();
        transaction_sync(&self.state, move || {
            settle_wants(&settling, release_now(&settling)).map(|_| ())
        })?;
        let flags = due_flags(&sql, release_now(&sql))?;
        if flags.is_empty() {
            return Ok(());
        }
        let Some(provider) = takedown::provider(&self.env, &sql) else {
            log(&sql, "content_provider_missing");
            return Ok(());
        };
        for flag in &flags {
            let done = if flag.wanted {
                provider.write_storage_full(&flag.label).await
            } else {
                provider.delete_storage_full(&flag.label).await
            };
            if !done {
                log(&sql, "storage_key_unconfirmed");
            } else if flag.wanted {
                log(&sql, "storage_full");
            } else {
                log(&sql, "storage_cleared");
            }
            record_flag(&sql, flag, done, release_now(&sql))?;
        }
        Ok(())
    }
}
