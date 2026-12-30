//! The deployment's switch for an app's environment variables (`docs/spec/APP-ENV.md`, section 8; decision 277).
//!
//! `APP_ENV` exactly `true` switches the room routes `getAppEnv`, `setAppEnvVar` and `removeAppEnvVar` on, and only
//! where release is on too (`RELEASES`), since variables are release configuration. Anything else, unset included, is
//! off, and the room answers each route as one nobody defined. **Only staging sets it,** to `true`, since the owner's
//! "Yes, switch on" of 2026-11-29; production needs its own yes. Test builds can also be switched on while D1 holds a
//! table named `test_app_env_on`, which a test makes and drops, as for `RELEASES`.
use worker::*;

/// The Worker variable that switches app variables on for a deployment.
const SWITCH_VAR: &str = "APP_ENV";

/// Whether the setting is exactly `true`.
pub(crate) async fn switched_on(env: &Env) -> bool {
    #[cfg(feature = "failpoints")]
    if let Ok(db) = env.d1("DB") {
        if test_table(&db, "test_app_env_on").await {
            return true;
        }
    }
    matches!(crate::setting(env, SWITCH_VAR), crate::Setting::Text(value) if value == "true")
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

/// The Worker secret holding the sealing key for secrets, 64 hex characters (APP-ENV.md section 4). The owner sets it
/// through `scripts/wizards/app-env-secrets.sh`; nothing here or in a test sets it on a deployment.
pub(crate) const KEY_SECRET: &str = "APP_ENV_KEY";
/// The previous sealing key, set only while rotating: it opens values sealed under its key ID, and never seals.
pub(crate) const PREVIOUS_KEY_SECRET: &str = "APP_ENV_KEY_PREVIOUS";

/// The subkeys of the sealing keys. `current` seals and opens; `previous` only opens. Never logged.
#[derive(Clone, Debug)]
pub(crate) struct KeyRing {
    pub(crate) current: podster_core::app_env_seal::EnvKeys,
    pub(crate) previous: Option<podster_core::app_env_seal::EnvKeys>,
}

/// One secret's key, `None` when unset; one that is set and isn't 64 hex characters is logged as
/// `app_env.key_invalid`, naming which key and nothing else, and treated as unset.
fn parsed(text: Option<String>, which: &str) -> Option<podster_core::app_env_seal::EnvKeys> {
    let text = text?;
    let key = podster_core::app_env_seal::parse_key(&text);
    // Once per isolate, not on every request: the log says only which key, and saying it again adds nothing.
    static TOLD: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if key.is_none() && !TOLD.swap(true, std::sync::atomic::Ordering::Relaxed) {
        console_error!(
            "{}",
            serde_json::json!({ "event": "app_env.key_invalid", "key": which })
        );
    }
    key.map(|key| podster_core::app_env_seal::EnvKeys::derive(&key))
}

/// The sealing keys, or `None` while `APP_ENV_KEY` is unset or malformed, which fails closed: no secret can be set, and a
/// release in a room with secrets waits. Test builds can give one room its own keys, or none, by a table only a test can
/// make (`test_app_env_keys (current, previous)`; a null or missing `current` is unset), as a deployment before the owner
/// sets the key, or while rotating, would have.
pub(crate) fn keys(env: &Env, sql: &SqlStorage) -> Option<KeyRing> {
    #[cfg(feature = "failpoints")]
    if let Ok(found) = crate::store::rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_app_env_keys'",
        vec![],
    ) {
        if !found.is_empty() {
            let row = crate::store::rows(
                sql,
                "SELECT current, previous FROM test_app_env_keys",
                vec![],
            )
            .ok()
            .and_then(|rows| rows.into_iter().next());
            let pick = |name: &str| {
                row.as_ref()
                    .and_then(|r| r[name].as_str().map(str::to_owned))
            };
            return parsed(pick("current"), "current").map(|current| KeyRing {
                current,
                previous: parsed(pick("previous"), "previous"),
            });
        }
    }
    #[cfg(not(feature = "failpoints"))]
    let _ = sql;
    let secret = |name: &str| env.secret(name).ok().map(|s| s.to_string());
    let current = parsed(secret(KEY_SECRET), "current")?;
    Some(KeyRing {
        current,
        previous: parsed(secret(PREVIOUS_KEY_SECRET), "previous"),
    })
}
