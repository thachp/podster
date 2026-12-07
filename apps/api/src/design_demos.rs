//! The deployment's switch for Design and the Demo site (issue 979, `docs/spec/DESIGN-DEMO.md`; rulings 71, 72 and 78).
//!
//! `DESIGN_DEMOS` exactly `true` switches the room's Design routes on: the switch, the Demo read, access, grants and a
//! task's design references (slice G4a). Anything else, unset included, is off, and each answers as an unknown path
//! (`not_found`). **Staging alone sets it**, beside `CONTENT_DEMO_NAMESPACE`, once the owner had made that namespace (Q1)
//! and deployed the content Worker with its binding (2026-12-07); a test fails if any other environment does. Publishing,
//! making a revision current and retiring one call the Demo dispatch namespace and GitHub through the Demo job. Test
//! builds can be switched on while D1 holds a table named `test_design_demos_on`, which a test makes and drops.
use worker::*;

/// The Worker variable that switches Design on for a deployment.
const SWITCH_VAR: &str = "DESIGN_DEMOS";

/// Whether the setting is exactly `true`.
pub(crate) async fn switched_on(env: &Env) -> bool {
    #[cfg(feature = "failpoints")]
    if let Ok(db) = env.d1("DB") {
        if let Ok(statement) = db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
            .bind(&["test_design_demos_on".into()])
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
