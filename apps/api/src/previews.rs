//! The deployment's preview switch (M8 step 6; the preview plan, `docs/m8-preview-plan.md`, 3.3 and 9.1; decisions 250
//! to 259). Read as `RELEASES` is (`crate::releases::setting`), by core's one rule
//! (`podster_core::preview::deployment_previews`): exactly `true` is on; exactly `false` is off, and only that deletes
//! every preview (the plan's 3.3, "Added for previews"); anything else, unset included, is undecided, which refuses new
//! previews as off does and deletes nothing.
//!
//! **Set for staging alone.** `apps/api/wrangler.jsonc` sets `PREVIEWS` to `true` under `env.staging` since the owner ran
//! the wizard for the preview dispatch namespace on 2026-11-28 (decision 258); no other environment sets it. Every
//! preview route also needs `RELEASES` on, since a preview is a release record (the plan's 2): while release is off the
//! room answers each as a route nobody defined, and while release is on and previews aren't, `previews_off` (409),
//! after who is asking.
//!
//! **Decision 256's production gate is enforced here** (the M8 security review's F-3), by core's
//! `gated_deployment_previews`: `PREVIEWS` exactly `true` turns previews on only on staging, named by its application
//! address (`APP_URL`, `podster_core::preview::STAGING_APP_URL`), or where `PREVIEW_SITE_ISOLATION`, a setting of its
//! own, records one of the gate's two conditions in its exact word: `public-suffix-list` (the domain previews are on has
//! its Public Suffix List entry) or `separate-domain` (previews are on a registrable domain of their own). Anywhere else
//! `true` reads as undecided, so copying staging's `PREVIEWS` into another deployment serves nothing. No environment
//! sets `PREVIEW_SITE_ISOLATION`: setting it is the owner's yes that the condition holds, and a test holds that it is
//! set nowhere in `wrangler.jsonc`.
//!
//! Test builds can also be switched on while D1 holds a table named `test_previews_on`, or given any setting as written
//! while D1 holds `test_previews_setting` (`value`, null for unset), which a test makes and drops, as for `RELEASES`.
//! Either stands in for staging, unless D1 also holds `test_previews_deployment` (`app_url`, `isolation`, each null for
//! unset), which stands in for another deployment's two settings. Nothing here reads or writes a room, and nothing is
//! logged.
use podster_core::preview::{gated_deployment_previews, DeploymentPreviews};
use worker::*;

/// The Worker variable that switches previews on for a deployment. Set for staging alone.
const SWITCH_VAR: &str = "PREVIEWS";
/// The deployment's application address, which names staging.
const APP_URL_VAR: &str = "APP_URL";
/// Decision 256's gate outside staging: `public-suffix-list` or `separate-domain`. Set in no environment.
const GATE_VAR: &str = "PREVIEW_SITE_ISOLATION";

/// The deployment's preview setting, by core's rule, with decision 256's gate.
pub(crate) async fn setting(env: &Env) -> DeploymentPreviews {
    let read = |name: &str| env.var(name).ok().map(|value| value.to_string());
    #[allow(unused_mut)]
    let (mut switch, mut app_url, mut isolation) =
        (read(SWITCH_VAR), read(APP_URL_VAR), read(GATE_VAR));
    #[cfg(feature = "failpoints")]
    if let Ok(db) = env.d1("DB") {
        let on = test_table(&db, "test_previews_on").await;
        if on || test_table(&db, "test_previews_setting").await {
            switch = if on {
                Some("true".to_owned())
            } else {
                test_value(
                    &db,
                    "SELECT value FROM test_previews_setting LIMIT 1",
                    "value",
                )
                .await
            };
            (app_url, isolation) = (
                Some(podster_core::preview::STAGING_APP_URL.to_owned()),
                None,
            );
            if test_table(&db, "test_previews_deployment").await {
                let query = "SELECT app_url, isolation FROM test_previews_deployment LIMIT 1";
                app_url = test_value(&db, query, "app_url").await;
                isolation = test_value(&db, query, "isolation").await;
            }
        }
    }
    gated_deployment_previews(switch.as_deref(), app_url.as_deref(), isolation.as_deref())
}

/// Test builds only: one text column of a test table's first row, `None` when it is null or absent.
#[cfg(feature = "failpoints")]
async fn test_value(db: &D1Database, query: &str, column: &str) -> Option<String> {
    db.prepare(query)
        .first::<serde_json::Value>(None)
        .await
        .ok()
        .flatten()
        .and_then(|row| row[column].as_str().map(str::to_owned))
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
