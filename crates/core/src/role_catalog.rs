//! The shared role catalog's IDs (issue 749, answer A1 of `docs/spec/RUNNER-DEEP-AGENTS.md`). Pure: the Workspace checks an
//! opening's optional `catalog_id` here before it stores it.
//!
//! `packages/contracts/roles.yaml` is the catalog. These two lists are exact copies of its IDs, in its order, and
//! `packages/contracts/check.mjs` fails when they differ. A `catalog_id` names a kind of role; it is not an opening's ID, it
//! carries no preset and no authority, and nothing matches a role by its label.
//!
//! It also decides an agent's advertised specialists (slice 2 of issue 749, answer A2): the catalog IDs its Runner says it
//! can run. That list is a statement by the agent, data and never a grant: it changes no preset and adds no capability.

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

/// Why an advertised list of specialists is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SpecialistsRefusal {
    /// Not a list of strings, longer than the catalog, or naming one ID twice.
    Invalid,
    /// An ID the catalog doesn't offer: unknown, retired, or not written exactly as the catalog writes it.
    UnknownCatalogId,
}

impl SpecialistsRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            SpecialistsRefusal::Invalid => "invalid_argument",
            SpecialistsRefusal::UnknownCatalogId => "catalog_id_unknown",
        }
    }

    /// The status the API answers with.
    pub fn status(self) -> u16 {
        400
    }
}

/// The specialists an agent advertises, as it sent them, checked and put in the catalog's order, so the same set is
/// always stored the same way. Empty is allowed: it advertises nothing, the default. Each ID must be one the catalog
/// offers now, compared exactly; a retired one is refused like an unknown one. Nothing here grants anything.
pub fn decide_specialists(requested: &[&str]) -> Result<Vec<String>, SpecialistsRefusal> {
    if requested.len() > ROLE_CATALOG_IDS.len() {
        return Err(SpecialistsRefusal::Invalid);
    }
    for (at, id) in requested.iter().enumerate() {
        if requested.iter().skip(at + 1).any(|other| other == id) {
            return Err(SpecialistsRefusal::Invalid);
        }
    }
    if requested.iter().any(|id| !is_offered_catalog_id(id)) {
        return Err(SpecialistsRefusal::UnknownCatalogId);
    }
    Ok(ROLE_CATALOG_IDS
        .iter()
        .filter(|id| requested.contains(id))
        .map(|id| (*id).to_string())
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn specialists_are_offered_ids_in_catalog_order() {
        assert_eq!(decide_specialists(&[]), Ok(vec![]));
        assert_eq!(
            decide_specialists(&["full_stack_engineer", "product_manager"]),
            Ok(vec![
                "product_manager".to_string(),
                "full_stack_engineer".to_string()
            ])
        );
        assert_eq!(
            decide_specialists(&["Product manager"]),
            Err(SpecialistsRefusal::UnknownCatalogId)
        );
        assert_eq!(
            decide_specialists(&["product_manager", "auto"]),
            Err(SpecialistsRefusal::UnknownCatalogId)
        );
        assert_eq!(
            decide_specialists(&["qa", "qa"]),
            Err(SpecialistsRefusal::Invalid)
        );
        let too_many = vec!["qa"; ROLE_CATALOG_IDS.len() + 1];
        assert_eq!(
            decide_specialists(&too_many),
            Err(SpecialistsRefusal::Invalid)
        );
        assert_eq!(
            decide_specialists(&ROLE_CATALOG_IDS).map(|l| l.len()),
            Ok(ROLE_CATALOG_IDS.len())
        );
        assert_eq!(
            SpecialistsRefusal::UnknownCatalogId.code(),
            "catalog_id_unknown"
        );
    }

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
