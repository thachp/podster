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
