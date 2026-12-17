//! **The content and outbound Workers' deployed versions, checked against what the owner deployed** (ruling 121;
//! `docs/spec/WORKER-VERSION-RECONCILE.md`; the M6 security review's F-3, threat T22). A holder of the scripts token
//! could replace `podster-content` or `podster-outbound`; this check is what notices.
//!
//! - **Off unless `CONTENT_VERSION_CHECK` is exactly `true`** (`podster_core::worker_version::switched_on`). No
//!   environment sets it. While it is off, the Worker's scheduled handler calls nothing for it, and a pass asked directly
//!   makes no Cloudflare call and records nothing.
//! - **Every 5 minutes**, on the entries schedule, as its own call of the `Moderation` object at [`PATH`], before the
//!   handler's no-provider return: a swapped content Worker serves the domain whether or not rooms have apps.
//! - **What it compares.** The expected versions are `CONTENT_WORKER_VERSIONS`, a secret the owner sets on this Worker
//!   from the line `scripts/deploy-content --deploy` prints, `<content version> <outbound version>`. It sits in
//!   Podster's own account, which no second-account token reaches, and nothing here writes it: there is no route, table
//!   or screen for it. The live version is each Worker's latest deployment, read with `CONTENT_VERSIONS_TOKEN`, a token
//!   of its own on the second account with Workers Scripts Read alone, on `CONTENT_ACCOUNT_ID`.
//!   **A versions token equal to any other second-account token is no token**, as for the store token.
//! - **What it produces is a finding, and nothing else.** It never deploys, rolls back, suspends an app or touches the
//!   stop. `worker_version_differs` is told on every pass that reads a difference, by the Worker's name, with the live
//!   version's ID, `split` or `none`, and is removed by the first pass that reads a match. `worker_version_unread` is
//!   told on every pass whose read fails (`refused`, `unshaped`, `unavailable`), removed by the next good read, and
//!   leaves an open `worker_version_differs` as it is; with the switch on and a setting missing or malformed, its subject
//!   is `CONTENT_VERSION_CHECK` and its detail `missing`. Both codes have room of their own in the record
//!   (`reconcile::OWN_ROOM`).
//! - **It fails soft.** A failed read is never a match or a difference, and the check is its own call, so the entries
//!   and scripts passes run as they would without it.
//!
//! Logs carry a code and the Worker's fixed name only: never a version ID, the account or a token.
//!
//! Test builds can also be switched on while D1 holds a table named `test_version_check_on`, and given any of the
//! check's three settings as written, while D1 holds `test_version_settings` (`name`, `value`, null for unset), which a
//! test makes and drops.
use crate::content_provider::{hex32, token as token_form};
use crate::error::ApiError;
use crate::reconcile::record;
use crate::store::exec;
use crate::{secret, Setting};
use podster_core::worker_version::{
    expected, judge, switched_on as switch_rule, Expected, Judgement, MISSING, WORKERS,
    WORKER_VERSION_DIFFERS, WORKER_VERSION_UNREAD,
};
use serde_json::{json, Value};
use worker::*;

type R<T> = std::result::Result<T, ApiError>;

/// The `Moderation` object's path for one pass. Nothing outside the Worker reaches it.
pub(crate) const PATH: &str = "/reconcile/versions";

/// The switch, a plain variable, set in no environment (`podster_core::worker_version::SWITCH`). A secret of this name
/// is refused by `scripts/deploy-staging`, as any switch's is (`scripts/setting-names.mjs`).
const SWITCH_VAR: &str = "CONTENT_VERSION_CHECK";
/// The second account's ID, the content provider's.
const ACCOUNT: &str = "CONTENT_ACCOUNT_ID";
/// The check's own read token: Workers Scripts Read alone, on the second account.
const TOKEN: &str = "CONTENT_VERSIONS_TOKEN";
/// The owner's record of what `scripts/deploy-content` deployed.
const RECORD: &str = "CONTENT_WORKER_VERSIONS";
/// The other tokens on the second account, read only to refuse a versions token equal to any of them.
const OTHER_TOKENS: [&str; 4] = [
    "CONTENT_SCRIPTS_TOKEN",
    "CONTENT_ROUTING_TOKEN",
    "CONTENT_STORE_TOKEN",
    "CUSTOM_HOSTNAME_TOKEN",
];
/// How long one pass may go on starting a read. Each read has the provider's own 5-second limit, so a pass ends within
/// about this and one read more.
const PASS_BUDGET_MS: i64 = 8_000;

fn now_ms() -> i64 {
    Date::now().as_millis() as i64
}

/// A setting's text, `None` when it is unset or not text.
fn text(found: Setting) -> Option<String> {
    match found {
        Setting::Text(value) => Some(value),
        Setting::Absent | Setting::Unreadable => None,
    }
}

/// Test builds only: whether D1 holds a table of this name.
#[cfg(feature = "failpoints")]
async fn test_table(db: &D1Database, name: &str) -> bool {
    let Ok(statement) = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
        .bind(&[name.into()])
    else {
        return false;
    };
    matches!(
        statement.first::<serde_json::Value>(None).await,
        Ok(Some(_))
    )
}

/// Test builds only: what `test_version_settings` says for a name, when it says anything: `Some(None)` for a null value,
/// which is unset.
#[cfg(feature = "failpoints")]
async fn test_setting(env: &Env, name: &str) -> Option<Option<String>> {
    let db = env.d1("DB").ok()?;
    if !test_table(&db, "test_version_settings").await {
        return None;
    }
    let row = db
        .prepare("SELECT value FROM test_version_settings WHERE name = ? LIMIT 1")
        .bind(&[name.into()])
        .ok()?
        .first::<Value>(None)
        .await
        .ok()??;
    Some(row["value"].as_str().map(str::to_owned))
}

/// One of the check's settings as `found` read it, or in test builds as `test_version_settings` says, when it says
/// anything.
#[allow(unused_variables)]
async fn read_setting(env: &Env, name: &str, found: Setting) -> Option<String> {
    #[cfg(feature = "failpoints")]
    if let Some(value) = test_setting(env, name).await {
        return value;
    }
    text(found)
}

/// Whether the check is switched on: `CONTENT_VERSION_CHECK` exactly `true`, or in test builds while D1 holds
/// `test_version_check_on`.
pub(crate) async fn switched_on(env: &Env) -> bool {
    #[cfg(feature = "failpoints")]
    if let Ok(db) = env.d1("DB") {
        if test_table(&db, "test_version_check_on").await {
            return true;
        }
    }
    let written = read_setting(env, SWITCH_VAR, crate::setting(env, SWITCH_VAR)).await;
    switch_rule(written.as_deref())
}

/// What a pass reads with: the account, the token and the record, each well-formed, or `None`.
struct Config {
    account: String,
    token: String,
    expected: Expected,
}

async fn config(env: &Env) -> Option<Config> {
    let account = read_setting(env, ACCOUNT, secret(env, ACCOUNT)).await?;
    let token = read_setting(env, TOKEN, secret(env, TOKEN)).await?;
    let expected = expected(&read_setting(env, RECORD, secret(env, RECORD)).await?)?;
    for other in OTHER_TOKENS {
        if read_setting(env, other, secret(env, other))
            .await
            .as_deref()
            == Some(token.as_str())
        {
            return None;
        }
    }
    if !hex32(&account) || !token_form(&token) {
        return None;
    }
    Some(Config {
        account,
        token,
        expected,
    })
}

/// Removes one finding, if it is there.
fn clear(sql: &SqlStorage, code: &str, subject: &str) -> R<()> {
    exec(
        sql,
        "DELETE FROM takedown_finding WHERE code = ? AND subject = ?",
        vec![code.into(), subject.into()],
    )
}

/// Logs a step's failure to keep a finding, by its code alone.
fn kept(step: R<()>) {
    if let Err(error) = step {
        console_error!(
            "versions: a finding wasn't kept: code={}",
            error.code().unwrap_or("internal_error")
        );
    }
}

/// **One pass, in the `Moderation` object.** The summary, `{ code, workers }`, carries codes and the Workers' fixed
/// names only: `off`, `missing`, or `ran` with each Worker's `match`, `differs`, `unread` or `not_reached` (out of time).
pub(crate) async fn check(sql: &SqlStorage, env: &Env) -> R<Value> {
    if !switched_on(env).await {
        return Ok(json!({ "code": "off" }));
    }
    let now = now_ms();
    let Some(config) = config(env).await else {
        console_error!("versions: a setting is missing or malformed: code={MISSING}");
        kept(record(
            sql,
            WORKER_VERSION_UNREAD,
            SWITCH_VAR,
            Some(MISSING),
            now,
        ));
        return Ok(json!({ "code": MISSING }));
    };
    kept(clear(sql, WORKER_VERSION_UNREAD, SWITCH_VAR));
    let deadline = now + PASS_BUDGET_MS;
    let mut outcomes = serde_json::Map::new();
    for worker in WORKERS {
        if now_ms() > deadline {
            console_error!("versions: out of time: code=not_reached worker={worker}");
            outcomes.insert(worker.into(), "not_reached".into());
            continue;
        }
        let expected = config.expected.of(worker).unwrap_or_default();
        let answer = crate::content_provider::read_worker_deployments(
            &config.account,
            &config.token,
            worker,
        )
        .await;
        let outcome = match judge(expected, &answer) {
            Judgement::Match => {
                kept(clear(sql, WORKER_VERSION_DIFFERS, worker));
                kept(clear(sql, WORKER_VERSION_UNREAD, worker));
                console_log!("versions: code=match worker={worker}");
                "match"
            }
            Judgement::Differs(detail) => {
                kept(record(
                    sql,
                    WORKER_VERSION_DIFFERS,
                    worker,
                    Some(&detail),
                    now_ms(),
                ));
                kept(clear(sql, WORKER_VERSION_UNREAD, worker));
                console_error!("versions: code={WORKER_VERSION_DIFFERS} worker={worker}");
                "differs"
            }
            Judgement::Unread(detail) => {
                kept(record(
                    sql,
                    WORKER_VERSION_UNREAD,
                    worker,
                    Some(detail),
                    now_ms(),
                ));
                console_error!(
                    "versions: code={WORKER_VERSION_UNREAD} why={detail} worker={worker}"
                );
                "unread"
            }
        };
        outcomes.insert(worker.into(), outcome.into());
    }
    Ok(json!({ "code": "ran", "workers": outcomes }))
}
