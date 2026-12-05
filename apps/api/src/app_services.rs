//! The deployment's switch for managed app services (`docs/spec/MANAGED-SERVICES.md`, section 10; decision 279; the build
//! plan in `docs/spec/MANAGED-SERVICES-BUILD.md`).
//!
//! `APP_SERVICES` exactly `true` switches the room routes `getAppServices`, `addAppService`, `disconnectAppService` and
//! `reconnectAppService` on, only where release is on too (`RELEASES`), since a service is release configuration; and it
//! is the first thing the room's making of a database checks, before it asks the ledger or Cloudflare anything. Anything
//! else, unset included, is off. **No environment sets it:** staging waits for the owner's F-2 (spend ceiling and billing
//! alert on the second account), F-4 (the D1-Edit-only token repeat) and spike S, then an independent security review.
//! Test builds can also be switched on while D1 holds a table named `test_app_services_on`, which a test makes and drops.
use worker::*;

/// The Worker variable that switches managed services on for a deployment.
const SWITCH_VAR: &str = "APP_SERVICES";

/// Whether the setting is exactly `true`.
pub(crate) async fn switched_on(env: &Env) -> bool {
    #[cfg(feature = "failpoints")]
    if let Ok(db) = env.d1("DB") {
        if let Ok(statement) = db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
            .bind(&["test_app_services_on".into()])
        {
            if matches!(
                statement.first::<serde_json::Value>(None).await,
                Ok(Some(_))
            ) {
                return true;
            }
        }
    }
    matches!(crate::setting(env, SWITCH_VAR), crate::Setting::Text(value) if value == "true")
}
