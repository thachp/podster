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
//! `gated_deployment_previews`, keyed on the **content domain**, the domain previews are actually served on (the
//! provider's `CONTENT_DOMAIN`, as `content_provider::content_domain` reads it). `PREVIEWS` exactly `true` is on only:
//! - where the content domain is exactly staging's (`podster_core::preview::STAGING_CONTENT_DOMAIN`); or
//! - where `PREVIEW_SITE_ISOLATION`, a setting of its own, is exactly `public-suffix-list` **and** the content domain is
//!   an entry of the Public Suffix List the API is built with (`workspace::hostname::suffix_rules`); or
//! - where it is exactly `separate-domain` **and** the content domain shares no registrable domain with the hosts of
//!   `APP_URL` and `GATEWAY_URL`, both set.
//!
//! Anywhere else `true` reads as undecided, so a production environment copied from staging's block, on its own content
//! domain, serves nothing. No environment sets `PREVIEW_SITE_ISOLATION`, and a test holds that it is set nowhere in
//! `wrangler.jsonc`.
//!
//! Test builds can also be switched on while D1 holds a table named `test_previews_on`, or given any setting as written
//! while D1 holds `test_previews_setting` (`value`, null for unset), which a test makes and drops, as for `RELEASES`.
//! Either stands in for staging's content domain, unless D1 also holds `test_previews_deployment` (`content_domain`,
//! `isolation`, `app_url`, `gateway_url`, each null for unset), which stands in for another deployment's. Nothing here
//! reads or writes a room, and nothing is logged.
use podster_core::preview::{gated_deployment_previews, DeploymentPreviews, PreviewGate};
use worker::*;

/// The Worker variable that switches previews on for a deployment. Set for staging alone.
const SWITCH_VAR: &str = "PREVIEWS";
/// Decision 256's gate outside staging: `public-suffix-list` or `separate-domain`. Set in no environment.
const GATE_VAR: &str = "PREVIEW_SITE_ISOLATION";

/// A text setting, `None` when it is unset or not text.
fn text(env: &Env, name: &str) -> Option<String> {
    match crate::setting(env, name) {
        crate::Setting::Text(value) => Some(value),
        crate::Setting::Absent | crate::Setting::Unreadable => None,
    }
}

/// The deployment's preview setting, by core's rule, with decision 256's gate.
pub(crate) async fn setting(env: &Env) -> DeploymentPreviews {
    #[allow(unused_mut)]
    let (mut switch, mut content_domain, mut isolation, mut app_url, mut gateway_url) = (
        text(env, SWITCH_VAR),
        crate::content_provider::content_domain(env),
        text(env, GATE_VAR),
        text(env, "APP_URL"),
        text(env, "GATEWAY_URL"),
    );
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
            (content_domain, isolation) = (
                Some(podster_core::preview::STAGING_CONTENT_DOMAIN.to_owned()),
                None,
            );
            if test_table(&db, "test_previews_deployment").await {
                let query = "SELECT content_domain, isolation, app_url, gateway_url FROM test_previews_deployment LIMIT 1";
                content_domain = test_value(&db, query, "content_domain").await;
                isolation = test_value(&db, query, "isolation").await;
                app_url = test_value(&db, query, "app_url").await;
                gateway_url = test_value(&db, query, "gateway_url").await;
            }
        }
    }
    let gate = PreviewGate {
        content_domain: content_domain.as_deref(),
        isolation: isolation.as_deref(),
        own_addresses: [app_url.as_deref(), gateway_url.as_deref()],
        rules: crate::workspace::suffix_rules(),
    };
    gated_deployment_previews(switch.as_deref(), &gate)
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
