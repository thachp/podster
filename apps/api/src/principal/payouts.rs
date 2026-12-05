//! A person's payout record, in their own Principal (issue 846, docs/spec/PAID-TASKS.md sections 2.1, 3.1 and 4.2; slice
//! P4, which took in P2c's schema).
//!
//! - **Persons only, made when first needed.** The tables are made, as this object's others are, the first time a write
//!   needs them: an operator's flag, or the person's own onboarding. Only `crate::payouts` calls here, and only for a
//!   person's ID (`per_…`); an agent's object, which holds a connection, refuses, and a read of a person with no record
//!   makes nothing and answers the defaults.
//! - **IDs and codes only.** A Stripe account ID, flags, who set them and when, readiness, and reason codes. Never a
//!   name, an email, a document, a bank detail or a URL. The account ID never leaves the API: no answer here carries it.
//! - **Readiness comes from Podster's own reads** of the account (`podster_core::payouts`): when the person reads their
//!   standing after coming back from Stripe, and from the alarm after an `account.updated` nudge marked it due. A read
//!   remembers the due time it found, and settles it only if no nudge came meanwhile; a read that began before one
//!   already applied is dropped.
//! - **Onboarding** makes the account once, with a Stripe idempotency key from the person's ID, writes the index row
//!   that routes its nudges, records it, and asks Stripe for a fresh Account Link. The link is handed back to the caller
//!   and nowhere else: [`Principal::onboard`] writes no log line and keeps nothing of it (`packages/contracts/check.mjs`
//!   holds it to that).
use super::*;
use crate::stripe::{Failure, Stripe};
use podster_core::payouts::{
    due_after_failure, read_applies, read_settles_seen, readiness_of, standing_reads_again,
    AccountFacts, Flag, FlagReason, Readiness,
};
use podster_core::stripe_nudges::{due_after_nudge, Outcome};
use podster_egress::stripe::{self as policy, Answer, ReadKind};
use sha2::{Digest, Sha256};
use worker::SqlStorageValue;

pub(crate) const STANDING: &str = "/internal/payouts-standing";
pub(crate) const ONBOARD: &str = "/internal/payouts-onboard";
pub(crate) const FLAG: &str = "/internal/payouts-flag";
pub(crate) const NUDGE: &str = "/internal/payouts-nudge";
/// The Worker wrote the operators' record of a flag change: it isn't owed again.
pub(crate) const FLAG_RECORDED: &str = "/internal/payouts-flag-recorded";
/// A room asks, before it opens Checkout (slice P5), whether this person may fund a task.
pub(crate) const PAYER_STANDING: &str = "/internal/payouts-payer";
/// A room asks, before it opens Checkout (slice P5), whether this person can be paid, and to which account. The account ID
/// goes only to the room, which keeps it on the record and never answers it to anyone but operators.
pub(crate) const PAYEE_STANDING: &str = "/internal/payouts-payee";
/// A fresh Express Dashboard login link for a payee who is ready now (slice P9b): the person's alone, never logged or kept.
pub(crate) const DASHBOARD: &str = "/internal/payouts-dashboard";

const MAX_KEY_BYTES: usize = 255;
/// A kept answer to an operator's retried command, as long as a room keeps one.
const KEPT_ANSWER_MS: i64 = 24 * 60 * 60 * 1000;

/// The record. One row: the flags, the account, and its reads.
const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS payout_account (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  person_id TEXT NOT NULL CHECK (length(person_id) BETWEEN 5 AND 128 AND substr(person_id, 1, 4) = 'per_'),
  stripe_account_id TEXT CHECK (stripe_account_id IS NULL OR (length(stripe_account_id) BETWEEN 6 AND 255 AND substr(stripe_account_id, 1, 5) = 'acct_')),
  payouts_approved INTEGER NOT NULL DEFAULT 0 CHECK (payouts_approved IN (0, 1)),
  payouts_reason TEXT CHECK (payouts_reason IS NULL OR length(payouts_reason) BETWEEN 1 AND 32),
  payouts_changed_at INTEGER,
  approved_by TEXT, approved_at INTEGER, revoked_by TEXT, revoked_at INTEGER,
  readiness TEXT NOT NULL DEFAULT 'none' CHECK (readiness IN ('none', 'pending', 'ready', 'restricted')),
  ever_ready INTEGER NOT NULL DEFAULT 0 CHECK (ever_ready IN (0, 1)),
  transfers_active INTEGER NOT NULL DEFAULT 0 CHECK (transfers_active IN (0, 1)),
  due_read_at INTEGER,
  read_failures INTEGER NOT NULL DEFAULT 0,
  read_seq INTEGER NOT NULL DEFAULT 0,
  applied_seq INTEGER NOT NULL DEFAULT 0,
  last_read_at INTEGER,
  updated_at INTEGER NOT NULL,
  CHECK ((stripe_account_id IS NULL) = (readiness = 'none')));
CREATE TABLE IF NOT EXISTS payer_flag (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  paid_tasks_payer INTEGER NOT NULL DEFAULT 0 CHECK (paid_tasks_payer IN (0, 1)),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 32),
  changed_at INTEGER NOT NULL,
  set_by TEXT, set_at INTEGER, cleared_by TEXT, cleared_at INTEGER);
CREATE TABLE IF NOT EXISTS payout_event (seq INTEGER PRIMARY KEY, type TEXT NOT NULL, actor_id TEXT NOT NULL,
  reason TEXT, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS payout_command (actor_id TEXT NOT NULL, key TEXT NOT NULL, request_hash TEXT NOT NULL,
  answer TEXT NOT NULL, created_at INTEGER NOT NULL, recorded INTEGER NOT NULL DEFAULT 0 CHECK (recorded IN (0, 1)),
  PRIMARY KEY (actor_id, key));
";

pub(super) fn handles(path: &str) -> bool {
    matches!(
        path,
        STANDING
            | ONBOARD
            | FLAG
            | FLAG_RECORDED
            | NUDGE
            | PAYER_STANDING
            | PAYEE_STANDING
            | DASHBOARD
    )
}

/// Calls the person's own object.
pub(crate) async fn call(env: &Env, person: &str, path: &str, body: &Value) -> R<Response> {
    internal(env, person, path, body).await
}

/// When the record is next due a read, for the alarm.
pub(super) fn next_due(sql: &SqlStorage) -> R<Option<i64>> {
    if !has_table(sql, "payout_account")? {
        return Ok(None);
    }
    Ok(rows(
        sql,
        "SELECT due_read_at FROM payout_account WHERE stripe_account_id IS NOT NULL AND due_read_at IS NOT NULL",
        vec![],
    )?
    .first()
    .and_then(|row| row["due_read_at"].as_i64()))
}

fn record(sql: &SqlStorage) -> R<Option<Value>> {
    if !has_table(sql, "payout_account")? {
        return Ok(None);
    }
    Ok(rows(sql, "SELECT * FROM payout_account", vec![])?
        .into_iter()
        .next())
}

fn payer(sql: &SqlStorage) -> R<bool> {
    if !has_table(sql, "payer_flag")? {
        return Ok(false);
    }
    Ok(
        rows(sql, "SELECT paid_tasks_payer FROM payer_flag", vec![])?
            .first()
            .is_some_and(|row| int(&row["paid_tasks_payer"]) == 1),
    )
}

fn readiness(row: Option<&Value>) -> Readiness {
    row.and_then(|r| r["readiness"].as_str())
        .and_then(Readiness::from_name)
        .unwrap_or(Readiness::None)
}

fn event(sql: &SqlStorage, kind: &str, actor: &str, reason: Option<&str>, now: i64) -> R<()> {
    exec(
        sql,
        "INSERT INTO payout_event (type, actor_id, reason, at) VALUES (?, ?, ?, ?)",
        vec![
            kind.into(),
            actor.into(),
            reason.map_or(SqlStorageValue::Null, SqlStorageValue::from),
            now.into(),
        ],
    )
}

/// The facts a read of an account gives. A field missing or of another shape reads as not ready.
fn facts(answer: &Value) -> AccountFacts<'_> {
    let requirements = &answer["requirements"];
    AccountFacts {
        country: answer["country"].as_str(),
        transfers: answer["capabilities"]["transfers"].as_str(),
        currently_due: requirements["currently_due"].as_array().map(Vec::len),
        past_due: requirements["past_due"].as_array().map(Vec::len),
        disabled: match requirements.get("disabled_reason") {
            Some(Value::Null) => Some(false),
            Some(Value::String(_)) => Some(true),
            _ => None,
        },
    }
}

impl Principal {
    /// The person's object, never an agent's: the one with a connection.
    fn person_record_allowed(&self, sql: &SqlStorage, person: &str) -> R<()> {
        if !crate::payouts::is_person_id(person) || is_initialized(sql)? {
            return Err(ApiError::not_found());
        }
        if let Some(row) = record(sql)? {
            if row["person_id"].as_str() != Some(person) {
                return Err(ApiError::internal("payout record of another person"));
            }
        }
        Ok(())
    }

    pub(super) async fn payouts(&self, path: &str, mut req: Request) -> R<Value> {
        let body: Value =
            serde_json::from_str(&req.text().await?).map_err(|_| ApiError::invalid_argument())?;
        let person = body["person"].as_str().unwrap_or_default().to_string();
        let sql = self.state.storage().sql();
        self.person_record_allowed(&sql, &person)?;
        match path {
            STANDING => {
                self.standing(&sql, body["refresh"].as_bool() == Some(true))
                    .await
            }
            ONBOARD => {
                let step = body["link_step"].as_str().unwrap_or_default().to_string();
                self.onboard(&person, &step).await
            }
            DASHBOARD => {
                let step = body["link_step"].as_str().unwrap_or_default().to_string();
                self.dashboard_link(&person, &step).await
            }
            FLAG => self.set_flag(&person, &body),
            FLAG_RECORDED => {
                if !has_table(&sql, "payout_command")? {
                    return Err(ApiError::not_found());
                }
                exec(
                    &sql,
                    "UPDATE payout_command SET recorded = 1 WHERE actor_id = ? AND key = ?",
                    vec![
                        body["actor"].as_str().unwrap_or_default().into(),
                        body["key"].as_str().unwrap_or_default().into(),
                    ],
                )?;
                Ok(json!({ "recorded": true }))
            }
            NUDGE => self.mark_due(&body).await,
            PAYER_STANDING => Ok(json!({ "payer": payer(&sql)? })),
            PAYEE_STANDING => {
                // Ready by Podster's last read and approved now: `podster_core::payouts::payee_ready`. Opening Checkout
                // (slice P5) reads nothing from Stripe here. Before a transfer (slice P6) the room asks with `refresh`: the
                // account is read from Stripe first, and `fresh` says whether that read worked, so a transfer never rests on
                // an older read.
                let fresh = if body["refresh"].as_bool() == Some(true) {
                    let started = now_ms();
                    self.read_account().await?;
                    record(&sql)?
                        .and_then(|r| r["last_read_at"].as_i64())
                        .is_some_and(|at| at >= started)
                } else {
                    false
                };
                let row = record(&sql)?;
                let approved = row
                    .as_ref()
                    .is_some_and(|r| int(&r["payouts_approved"]) == 1);
                let ready = podster_core::payouts::payee_ready(approved, readiness(row.as_ref()));
                let account = row
                    .as_ref()
                    .and_then(|r| text(&r["stripe_account_id"]))
                    .filter(|_| ready);
                Ok(
                    json!({ "ready": ready && account.is_some(), "account": account, "approved": approved, "fresh": fresh }),
                )
            }
            _ => Err(ApiError::not_found()),
        }
    }

    /// The person's standing as the contract's `PayoutStanding` has it: two flags and a readiness, no Stripe ID.
    async fn standing(&self, sql: &SqlStorage, refresh: bool) -> R<Value> {
        if refresh {
            let row = record(sql)?;
            let has_account = row
                .as_ref()
                .is_some_and(|r| r["stripe_account_id"].is_string());
            let last_read = row.as_ref().and_then(|r| r["last_read_at"].as_i64());
            if standing_reads_again(has_account, readiness(row.as_ref()), last_read, now_ms()) {
                self.read_account().await?;
            }
        }
        let row = record(sql)?;
        Ok(json!({
            "payouts_approved": row.as_ref().is_some_and(|r| int(&r["payouts_approved"]) == 1),
            "paid_tasks_payer": payer(sql)?,
            "readiness": readiness(row.as_ref()).name(),
        }))
    }

    /// Reads the account from Stripe once and applies what it says. A failure moves nothing but the due time.
    pub(super) async fn read_account(&self) -> R<()> {
        let sql = self.state.storage().sql();
        let store = sql.clone();
        let begun = self.in_transaction(move || {
            let Some(row) = record(&store)? else {
                return Ok(Value::Null);
            };
            let Some(account) = text(&row["stripe_account_id"]) else {
                return Ok(Value::Null);
            };
            exec(
                &store,
                "UPDATE payout_account SET read_seq = read_seq + 1",
                vec![],
            )?;
            Ok(json!({ "account": account, "seq": int(&row["read_seq"]) + 1, "seen": row["due_read_at"] }))
        })?;
        let Some(account) = text(&begun["account"]) else {
            return Ok(());
        };
        let (seq, seen) = (int(&begun["seq"]), begun["seen"].as_i64());
        // A key that isn't a test key reads nothing.
        let Some(client) = Stripe::from_env(&self.env) else {
            return Ok(());
        };
        let client = match text(&account_person(&sql)?) {
            Some(person) => client.for_person(&person),
            None => client,
        };
        let started = now_ms();
        let read = client.read(ReadKind::Account, &account).await;
        let now = now_ms();
        let store = sql.clone();
        match read {
            Ok(answer) => {
                let found = facts(&answer);
                let ready = podster_core::payouts::account_ready(&found);
                let transfers_active = found.transfers == Some("active");
                self.in_transaction(move || {
                    let Some(row) = record(&store)? else {
                        return Ok(Value::Null);
                    };
                    if !read_applies(seq, int(&row["applied_seq"])) {
                        return Ok(Value::Null);
                    }
                    let before = readiness(Some(&row));
                    let after = readiness_of(ready, int(&row["ever_ready"]) == 1);
                    let due = row["due_read_at"].as_i64();
                    // Settled only if the due time is the one this read found: a read that began with none settles none,
                    // and a nudge that came while it ran keeps the account due, whichever path the read began on.
                    let settled = read_settles_seen(due, seen);
                    exec(
                        &store,
                        "UPDATE payout_account SET readiness = ?, ever_ready = MAX(ever_ready, ?), transfers_active = ?, applied_seq = ?,
                           last_read_at = ?, read_failures = 0, due_read_at = ?, updated_at = ?",
                        vec![
                            after.name().into(),
                            i64::from(ready).into(),
                            i64::from(transfers_active).into(),
                            seq.into(),
                            now.into(),
                            if settled { SqlStorageValue::Null } else { due.map_or(SqlStorageValue::Null, SqlStorageValue::from) },
                            now.into(),
                        ],
                    )?;
                    if before != after {
                        let actor = text(&row["person_id"]).unwrap_or_default();
                        event(&store, "payouts.readiness_changed", &actor, Some(after.name()), now)?;
                    }
                    Ok(Value::Null)
                })?;
            }
            Err(failure) => {
                let gave_up = self.in_transaction(move || {
                    let Some(row) = record(&store)? else {
                        return Ok(json!(false));
                    };
                    let failures = int(&row["read_failures"]) + 1;
                    let due = row["due_read_at"].as_i64();
                    // The person's own read, which nothing marked due, schedules nothing when it fails.
                    let next = match seen {
                        Some(seen) => due_after_failure(due, seen, started, failures),
                        None => due,
                    };
                    exec(
                        &store,
                        "UPDATE payout_account SET read_failures = ?, due_read_at = ?",
                        vec![
                            failures.into(),
                            next.map_or(SqlStorageValue::Null, SqlStorageValue::from),
                        ],
                    )?;
                    Ok(json!(due.is_some() && next.is_none()))
                })?;
                let person = text(&account_person(&sql)?).unwrap_or_default();
                console_error!(
                    "{}",
                    json!({ "at": "payouts.read_failed", "person": person, "failure": failure.code(), "gave_up": gave_up })
                );
            }
        }
        Ok(())
    }

    /// From the alarm: reads the account if it's due.
    pub(super) async fn payout_reads(&self) -> R<()> {
        let sql = self.state.storage().sql();
        if next_due(&sql)?.is_some_and(|due| due <= now_ms()) {
            self.read_account().await?;
        }
        Ok(())
    }

    /// A nudge for an object of this person's: the account is due a read if it's the one this record holds.
    async fn mark_due(&self, body: &Value) -> R<Value> {
        let sql = self.state.storage().sql();
        let Some(row) = record(&sql)? else {
            return Ok(json!({ "outcome": Outcome::NoRecord.code() }));
        };
        let Some(held) = text(&row["stripe_account_id"]) else {
            return Ok(json!({ "outcome": Outcome::NoRecord.code() }));
        };
        let ours = body["object_id"].as_str() == Some(held.as_str())
            || body["account_id"].as_str() == Some(held.as_str());
        if !ours {
            return Ok(json!({ "outcome": Outcome::NoRecord.code() }));
        }
        let due = due_after_nudge(row["due_read_at"].as_i64(), now_ms());
        exec(
            &sql,
            "UPDATE payout_account SET due_read_at = ?, read_failures = 0",
            vec![due.into()],
        )?;
        self.arm_next_sweep().await?;
        Ok(json!({ "outcome": Outcome::MarkedDue.code() }))
    }

    /// An operator sets or clears one of the person's flags, with its ID-only event and the answer kept under the
    /// operator's key. Who may has been checked by the caller (`podster_policy::payouts`).
    fn set_flag(&self, person: &str, body: &Value) -> R<Value> {
        let flag = body["flag"]
            .as_str()
            .and_then(Flag::from_segment)
            .ok_or_else(ApiError::invalid_argument)?;
        let (approved, reason) = podster_core::payouts::parse_flag_change(
            body["approved"].as_bool(),
            body["reason"].as_str(),
        )
        .ok_or_else(ApiError::invalid_argument)?;
        let actor = body["actor"].as_str().unwrap_or_default().to_string();
        let key = body["key"].as_str().unwrap_or_default().to_string();
        if actor.is_empty() || key.is_empty() || key.len() > MAX_KEY_BYTES {
            return Err(ApiError::invalid_argument());
        }
        let hash = format!(
            "{:x}",
            Sha256::digest(
                format!(
                    "{person}\u{0}{}\u{0}{approved}\u{0}{}",
                    body["flag"].as_str().unwrap_or_default(),
                    reason.name()
                )
                .as_bytes()
            )
        );
        let (sql, person) = (self.state.storage().sql(), person.to_string());
        self.in_transaction(move || {
            flag_command(
                &sql,
                &person,
                flag,
                approved,
                reason,
                &actor,
                &key,
                &hash,
                now_ms(),
            )
        })
    }

    /// Sets up payouts: the account if there's none, then a fresh Account Link for the person alone. Logs nothing, and
    /// keeps nothing of the link.
    async fn onboard(&self, person: &str, link_step: &str) -> R<Value> {
        let sql = self.state.storage().sql();
        let row = record(&sql)?;
        let approved = row
            .as_ref()
            .is_some_and(|r| int(&r["payouts_approved"]) == 1);
        if let Err(refusal) = podster_policy::payouts::authorize_onboarding(
            podster_policy::PrincipalKind::Person,
            approved,
        ) {
            return Err(crate::payouts::refused(refusal));
        }
        let client = Stripe::from_env(&self.env).ok_or_else(crate::stripe::payments_off)?;
        let account = match row.as_ref().and_then(|r| text(&r["stripe_account_id"])) {
            Some(account) => account,
            None => self.create_account(&client, person).await?,
        };
        let base = self
            .env
            .var("APP_URL")
            .map(|v| v.to_string())
            .map_err(|_| ApiError::internal("APP_URL isn't set"))?;
        let base = base.trim_end_matches('/');
        let (refresh, back) = (
            format!("{base}/account?payouts=refresh"),
            format!("{base}/account?payouts=return"),
        );
        let fields = policy::account_link_fields(&account, &refresh, &back)
            .ok_or_else(|| ApiError::internal("APP_URL isn't a plain URL"))?;
        let link = client
            .write_taking(
                policy::ACCOUNT_LINKS_PATH,
                &fields,
                person,
                link_step,
                |answer| {
                    policy::account_link_matches(
                        answer["object"].as_str(),
                        answer["url"].as_str(),
                        answer["expires_at"].as_i64(),
                    )
                },
            )
            .await
            .map_err(unavailable)?;
        // Approval is checked again after Stripe's answers: an operator who cleared it meanwhile gets no link handed out.
        still_approved(&sql)?;
        Ok(json!({
            "url": link["url"],
            "expires_at": link["expires_at"].as_i64().unwrap_or_default().saturating_mul(1000),
        }))
    }

    /// A fresh Express Dashboard login link for the person's own account (slice P9b), when they're approved and Podster last
    /// read the account as ready (`podster_policy::payouts::authorize_dashboard`). It reads nothing from Stripe first: the
    /// standing read does that. Logs nothing, and keeps nothing of the link.
    async fn dashboard_link(&self, person: &str, link_step: &str) -> R<Value> {
        let sql = self.state.storage().sql();
        let row = record(&sql)?;
        let approved = row
            .as_ref()
            .is_some_and(|r| int(&r["payouts_approved"]) == 1);
        let account = row.as_ref().and_then(|r| text(&r["stripe_account_id"]));
        let ready = account.is_some() && readiness(row.as_ref()) == Readiness::Ready;
        podster_policy::payouts::authorize_dashboard(
            podster_policy::PrincipalKind::Person,
            approved,
            ready,
        )
        .map_err(crate::payouts::refused)?;
        let account = account.ok_or_else(|| ApiError::internal("no account ID"))?;
        let client = Stripe::from_env(&self.env).ok_or_else(crate::stripe::payments_off)?;
        let path = policy::login_link_path(&account)
            .ok_or_else(|| ApiError::internal("not an account"))?;
        let link = client
            .write_taking(&path, &[], person, link_step, |answer| {
                policy::login_link_matches(answer["object"].as_str(), answer["url"].as_str())
            })
            .await
            .map_err(unavailable)?;
        // Checked again after Stripe's answer: an operator who cleared approval meanwhile gets no link handed out.
        let row = record(&sql)?;
        podster_policy::payouts::authorize_dashboard(
            podster_policy::PrincipalKind::Person,
            row.as_ref()
                .is_some_and(|r| int(&r["payouts_approved"]) == 1),
            readiness(row.as_ref()) == Readiness::Ready,
        )
        .map_err(crate::payouts::refused)?;
        Ok(json!({ "url": link["url"] }))
    }

    /// Makes the person's account once (the Stripe idempotency key is the person's ID and a fixed step, so a retry within
    /// Stripe's 24 hours answers the same account), writes the index row that routes its nudges, then records it. A record
    /// that already holds one, made meanwhile, keeps it.
    async fn create_account(&self, client: &Stripe, person: &str) -> R<String> {
        let made = client
            .write_taking(
                policy::ACCOUNTS_PATH,
                &policy::account_fields(),
                person,
                "create_account",
                |answer| {
                    policy::account_answer_matches(
                        &Answer {
                            id: answer["id"].as_str(),
                            object: answer["object"].as_str(),
                            livemode: answer["livemode"].as_bool(),
                        },
                        answer["country"].as_str(),
                    )
                },
            )
            .await
            .map_err(unavailable)?;
        let made_id = text(&made["id"]).ok_or_else(|| ApiError::internal("no account ID"))?;
        let now = now_ms();
        self.env
            .d1("DB")?
            .prepare("INSERT OR IGNORE INTO stripe_object_index (object_id, kind, person_id, created_at) VALUES (?, 'account', ?, ?)")
            .bind(&[made_id.as_str().into(), person.into(), (now as f64).into()])?
            .run()
            .await?;
        let (sql, person) = (self.state.storage().sql(), person.to_string());
        let held = self.in_transaction(move || {
            let row = record(&sql)?.ok_or_else(|| ApiError::internal("no payout record"))?;
            // Approval is checked again in the transaction that records the account: one cleared while Stripe answered
            // records nothing. The index row already written routes only to a record that holds no account.
            still_approved(&sql)?;
            if let Some(held) = text(&row["stripe_account_id"]) {
                return Ok(json!(held));
            }
            exec(
                &sql,
                "UPDATE payout_account SET stripe_account_id = ?, readiness = 'pending', updated_at = ?",
                vec![made_id.as_str().into(), now.into()],
            )?;
            event(&sql, "payouts.account_created", &person, None, now)?;
            Ok(json!(made_id))
        })?;
        text(&held).ok_or_else(|| ApiError::internal("no account ID"))
    }
}

/// Refuses, as policy does, a person whose `payouts_approved` isn't set now.
fn still_approved(sql: &SqlStorage) -> R<()> {
    let approved = record(sql)?.is_some_and(|r| int(&r["payouts_approved"]) == 1);
    podster_policy::payouts::authorize_onboarding(podster_policy::PrincipalKind::Person, approved)
        .map_err(crate::payouts::refused)
}

/// The person a record names, as stored.
fn account_person(sql: &SqlStorage) -> R<Value> {
    Ok(record(sql)?.map_or(Value::Null, |row| row["person_id"].clone()))
}

/// Stripe didn't give a usable answer. Never Stripe's text.
fn unavailable(_: Failure) -> ApiError {
    ApiError::api(502, "provider_unavailable")
}

#[allow(clippy::too_many_arguments)]
fn flag_command(
    sql: &SqlStorage,
    person: &str,
    flag: Flag,
    approved: bool,
    reason: FlagReason,
    actor: &str,
    key: &str,
    hash: &str,
    now: i64,
) -> R<Value> {
    exec(sql, SCHEMA, vec![])?;
    exec(
        sql,
        "DELETE FROM payout_command WHERE created_at < ?",
        vec![(now - KEPT_ANSWER_MS).into()],
    )?;
    let kept = rows(
        sql,
        "SELECT request_hash, answer, recorded FROM payout_command WHERE actor_id = ? AND key = ?",
        vec![actor.into(), key.into()],
    )?;
    if let Some(row) = kept.first() {
        if row["request_hash"].as_str() != Some(hash) {
            return Err(ApiError::idempotency_mismatch());
        }
        let kept: Value = serde_json::from_str(row["answer"].as_str().unwrap_or("null"))
            .map_err(|_| ApiError::internal("a kept answer isn't JSON"))?;
        // The change stands; the operators' record of it is owed until the Worker says it's written.
        return Ok(json!({ "flag": kept, "record": int(&row["recorded"]) == 0 }));
    }
    let on = i64::from(approved);
    match flag {
        Flag::Payouts => {
            exec(
                sql,
                "INSERT OR IGNORE INTO payout_account (id, person_id, updated_at) VALUES (1, ?, ?)",
                vec![person.into(), now.into()],
            )?;
            let who = if approved {
                "approved_by = ?, approved_at = ?"
            } else {
                "revoked_by = ?, revoked_at = ?"
            };
            exec(
                sql,
                &format!("UPDATE payout_account SET payouts_approved = ?, payouts_reason = ?, payouts_changed_at = ?, {who}, updated_at = ?"),
                vec![on.into(), reason.name().into(), now.into(), actor.into(), now.into(), now.into()],
            )?;
        }
        Flag::Payer => {
            exec(
                sql,
                "INSERT OR IGNORE INTO payer_flag (id, reason, changed_at) VALUES (1, ?, ?)",
                vec![reason.name().into(), now.into()],
            )?;
            let who = if approved {
                "set_by = ?, set_at = ?"
            } else {
                "cleared_by = ?, cleared_at = ?"
            };
            exec(
                sql,
                &format!(
                    "UPDATE payer_flag SET paid_tasks_payer = ?, reason = ?, changed_at = ?, {who}"
                ),
                vec![
                    on.into(),
                    reason.name().into(),
                    now.into(),
                    actor.into(),
                    now.into(),
                ],
            )?;
        }
    }
    event(sql, flag.event(approved), actor, Some(reason.name()), now)?;
    let answer =
        json!({ "person_id": person, "approved": approved, "reason": reason.name(), "at": now });
    exec(
        sql,
        "INSERT INTO payout_command (actor_id, key, request_hash, answer, created_at) VALUES (?, ?, ?, ?, ?)",
        vec![actor.into(), key.into(), hash.into(), answer.to_string().into(), now.into()],
    )?;
    Ok(json!({ "flag": answer, "record": true }))
}
