//! The shared role catalog's IDs (issue 749, answer A1 of `docs/spec/RUNNER-DEEP-AGENTS.md`). Pure: the Workspace checks an
//! opening's optional `catalog_id` here before it stores it.
//!
//! `packages/contracts/roles.yaml` is the catalog. These two lists are exact copies of its IDs, in its order, and
//! `packages/contracts/check.mjs` fails when they differ. A `catalog_id` names a kind of role; it is not an opening's ID, it
//! carries no preset and no authority, and nothing matches a role by its label.

/// The IDs a new opening may carry: every catalog entry that isn't retired.
pub const ROLE_CATALOG_IDS: [&str; 14] = [
    "product_manager",
    "full_stack_engineer",
    "frontend_engineer",
    "backend_engineer",
    "architect",
    "qa",
    "code_reviewer",
    "ui_ux_designer",
    "system_designer",
    "devops_release",
    "security_reviewer",
    "mobile_engineer",
    "data_engineer",
    "technical_writer",
];

/// IDs kept in the catalog but no longer offered. An opening that already has one keeps it; a new one can't take it.
pub const RETIRED_ROLE_CATALOG_IDS: [&str; 0] = [];

/// Whether a new opening may carry `id`: a catalog ID that isn't retired. Compared exactly, never by label or case.
pub fn is_offered_catalog_id(id: &str) -> bool {
    ROLE_CATALOG_IDS.contains(&id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offers_only_current_ids_exactly() {
        assert!(is_offered_catalog_id("product_manager"));
        assert!(is_offered_catalog_id("qa"));
        assert!(!is_offered_catalog_id("Product manager"));
        assert!(!is_offered_catalog_id("QA"));
        assert!(!is_offered_catalog_id("pastry_chef"));
        assert!(!is_offered_catalog_id(""));
    }

    #[test]
    fn ids_are_unique_and_none_is_both_offered_and_retired() {
        let mut all: Vec<&str> = ROLE_CATALOG_IDS.to_vec();
        all.extend(RETIRED_ROLE_CATALOG_IDS);
        let count = all.len();
        all.sort_unstable();
        all.dedup();
        assert_eq!(all.len(), count);
    }
}
