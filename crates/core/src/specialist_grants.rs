//! A room's specialist grants and a task's chosen specialist (slice 3 of issue 749, `docs/spec/RUNNER-DEEP-AGENTS.md`
//! sections 4 and 6, answers A3 and A5). Pure.
//!
//! An agent's Runner advertises the specialists it can run (slice 2, on the agent's Principal). In one room, its owner or a
//! human admin allows some of them for that agent: the grant. A task assigned to the agent may then name one allowed
//! specialist, or `auto`, a mode that lets the agent's Runner pick among the allowed ones, or none. A specialist only ever
//! narrows what the agent may already do: no grant or choice here changes a preset, adds a capability or gives access.
//!
//! `crates/policy::specialists` decides who may grant and choose. This decides what: which lists and choices hold against
//! what the agent advertises and what the room granted, and when a task's choice is no longer granted.

use crate::role_catalog::{is_offered_catalog_id, ROLE_CATALOG_IDS};

/// The mode that lets the agent's Runner choose among the allowed specialists. Never a catalog ID, never advertised and
/// never granted.
pub const AUTO: &str = "auto";

/// Why a grant, a choice at assignment, or a command on a task that runs as a specialist is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SpecialistRefusal {
    /// Not a list of strings, longer than the catalog, or naming one ID twice.
    Invalid,
    /// An ID the catalog doesn't offer, written exactly.
    UnknownCatalogId,
    /// An ID the agent doesn't advertise now.
    NotAdvertised,
    /// An ID the room hasn't granted the agent.
    NotGranted,
    /// `auto` with nothing both granted and advertised to choose from.
    NoneGranted,
    /// The task's specialist is no longer granted: its work can't go on as it.
    Revoked,
}

impl SpecialistRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            SpecialistRefusal::Invalid => "invalid_argument",
            SpecialistRefusal::UnknownCatalogId => "catalog_id_unknown",
            SpecialistRefusal::NotAdvertised => "specialist_not_advertised",
            SpecialistRefusal::NotGranted => "specialist_not_granted",
            SpecialistRefusal::NoneGranted => "no_specialist_granted",
            SpecialistRefusal::Revoked => "specialist_revoked",
        }
    }

    /// The status the API answers with: 400 for a malformed request, 409 for one that current state refuses.
    pub fn status(self) -> u16 {
        match self {
            SpecialistRefusal::Invalid | SpecialistRefusal::UnknownCatalogId => 400,
            _ => 409,
        }
    }
}

/// Where an ID sits in the catalog, so a stored list always has the same order. An ID the catalog no longer offers (a
/// grant kept from before it was retired) goes last.
fn catalog_position(id: &str) -> usize {
    ROLE_CATALOG_IDS
        .iter()
        .position(|known| *known == id)
        .unwrap_or(ROLE_CATALOG_IDS.len())
}

/// The specialists a room grants an agent, as asked for, checked and put in catalog order. The list replaces the whole
/// grant, and an empty one grants nothing, the default.
///
/// Each ID must be one the agent advertises now. An ID already granted may stay even when the agent no longer advertises
/// it, so saving a change to one specialist doesn't silently drop another the owner chose: it stays unusable until the agent
/// advertises it again, because every assignment checks what the agent advertises then. Nothing else may be added.
pub fn decide_grant(
    requested: &[&str],
    advertised: &[String],
    current: &[String],
) -> Result<Vec<String>, SpecialistRefusal> {
    if requested.len() > ROLE_CATALOG_IDS.len() {
        return Err(SpecialistRefusal::Invalid);
    }
    for (at, id) in requested.iter().enumerate() {
        if requested.iter().skip(at + 1).any(|other| other == id) {
            return Err(SpecialistRefusal::Invalid);
        }
    }
    let kept = |id: &str| current.iter().any(|c| c == id);
    if requested
        .iter()
        .any(|id| !is_offered_catalog_id(id) && !kept(id))
    {
        return Err(SpecialistRefusal::UnknownCatalogId);
    }
    if requested
        .iter()
        .any(|id| !advertised.iter().any(|a| a == id) && !kept(id))
    {
        return Err(SpecialistRefusal::NotAdvertised);
    }
    let mut list: Vec<String> = requested.iter().map(|id| (*id).to_string()).collect();
    list.sort_by_key(|id| catalog_position(id));
    Ok(list)
}

/// What a task assigned to an agent runs as: `None` for a plain run, `Some(AUTO)`, or `Some(catalog_id)`. The assignee's
/// advertised list and the room's grant to it decide; a person advertises nothing. `auto` needs at least one specialist
/// both granted and advertised, or [`SpecialistRefusal::NoneGranted`]: it never runs as a plain agent instead.
pub fn decide_assignment(
    requested: Option<&str>,
    advertised: &[String],
    granted: &[String],
) -> Result<Option<String>, SpecialistRefusal> {
    let Some(id) = requested else {
        return Ok(None);
    };
    if id == AUTO {
        let usable = granted.iter().any(|g| advertised.contains(g));
        return if usable {
            Ok(Some(AUTO.to_string()))
        } else {
            Err(SpecialistRefusal::NoneGranted)
        };
    }
    if !is_offered_catalog_id(id) {
        return Err(SpecialistRefusal::UnknownCatalogId);
    }
    if !advertised.iter().any(|a| a == id) {
        return Err(SpecialistRefusal::NotAdvertised);
    }
    if !granted.iter().any(|g| g == id) {
        return Err(SpecialistRefusal::NotGranted);
    }
    Ok(Some(id.to_string()))
}

/// Whether a task's specialist is no longer granted: a named one the grant dropped, or `auto` with nothing granted. Its
/// work can't go on as it, and nothing falls back to another specialist, to `auto`, or to a plain run.
pub fn is_revoked(specialist: &str, granted: &[String]) -> bool {
    if specialist == AUTO {
        granted.is_empty()
    } else {
        !granted.iter().any(|g| g == specialist)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(ids: &[&str]) -> Vec<String> {
        ids.iter().map(|id| (*id).to_string()).collect()
    }

    #[test]
    fn a_grant_is_within_what_the_agent_advertises_in_catalog_order() {
        let advertised = list(&["product_manager", "full_stack_engineer"]);
        assert_eq!(decide_grant(&[], &advertised, &[]), Ok(vec![]));
        assert_eq!(
            decide_grant(
                &["full_stack_engineer", "product_manager"],
                &advertised,
                &[]
            ),
            Ok(advertised.clone())
        );
        assert_eq!(
            decide_grant(&["qa"], &advertised, &[]),
            Err(SpecialistRefusal::NotAdvertised)
        );
        assert_eq!(
            decide_grant(&["product_manager"], &[], &[]),
            Err(SpecialistRefusal::NotAdvertised)
        );
        for unknown in ["auto", "Product manager", "pastry_chef", ""] {
            assert_eq!(
                decide_grant(&[unknown], &advertised, &[]),
                Err(SpecialistRefusal::UnknownCatalogId)
            );
        }
        assert_eq!(
            decide_grant(&["qa", "qa"], &list(&["qa"]), &[]),
            Err(SpecialistRefusal::Invalid)
        );
        let too_many = vec!["qa"; ROLE_CATALOG_IDS.len() + 1];
        assert_eq!(
            decide_grant(&too_many, &advertised, &[]),
            Err(SpecialistRefusal::Invalid)
        );
    }

    #[test]
    fn a_kept_grant_may_stay_after_the_agent_stops_advertising_it() {
        let current = list(&["product_manager", "full_stack_engineer"]);
        let advertised = list(&["product_manager"]);
        assert_eq!(
            decide_grant(
                &["full_stack_engineer", "product_manager"],
                &advertised,
                &current
            ),
            Ok(current.clone())
        );
        // But nothing not advertised may be added.
        assert_eq!(
            decide_grant(&["product_manager", "qa"], &advertised, &current),
            Err(SpecialistRefusal::NotAdvertised)
        );
    }

    #[test]
    fn an_assignment_names_an_advertised_and_granted_specialist_or_auto() {
        let advertised = list(&["product_manager", "full_stack_engineer"]);
        let granted = list(&["product_manager"]);
        assert_eq!(decide_assignment(None, &[], &[]), Ok(None));
        assert_eq!(
            decide_assignment(Some("product_manager"), &advertised, &granted),
            Ok(Some("product_manager".into()))
        );
        assert_eq!(
            decide_assignment(Some("full_stack_engineer"), &advertised, &granted),
            Err(SpecialistRefusal::NotGranted)
        );
        assert_eq!(
            decide_assignment(Some("qa"), &advertised, &list(&["qa"])),
            Err(SpecialistRefusal::NotAdvertised)
        );
        assert_eq!(
            decide_assignment(Some("pastry_chef"), &advertised, &granted),
            Err(SpecialistRefusal::UnknownCatalogId)
        );
        assert_eq!(
            decide_assignment(Some(AUTO), &advertised, &granted),
            Ok(Some(AUTO.into()))
        );
    }

    #[test]
    fn auto_needs_one_specialist_both_granted_and_advertised() {
        let advertised = list(&["product_manager"]);
        assert_eq!(
            decide_assignment(Some(AUTO), &advertised, &[]),
            Err(SpecialistRefusal::NoneGranted)
        );
        // Granted, but no longer advertised, gives Auto nothing to pick.
        assert_eq!(
            decide_assignment(Some(AUTO), &advertised, &list(&["full_stack_engineer"])),
            Err(SpecialistRefusal::NoneGranted)
        );
        assert_eq!(
            decide_assignment(Some(AUTO), &[], &[]),
            Err(SpecialistRefusal::NoneGranted)
        );
    }

    #[test]
    fn revocation_has_no_fallback() {
        let granted = list(&["product_manager"]);
        assert!(!is_revoked("product_manager", &granted));
        assert!(is_revoked("full_stack_engineer", &granted));
        assert!(!is_revoked(AUTO, &granted));
        assert!(is_revoked(AUTO, &[]));
        assert!(is_revoked("product_manager", &[]));
    }

    #[test]
    fn codes_and_statuses() {
        assert_eq!(
            SpecialistRefusal::NoneGranted.code(),
            "no_specialist_granted"
        );
        assert_eq!(SpecialistRefusal::Revoked.code(), "specialist_revoked");
        assert_eq!(SpecialistRefusal::UnknownCatalogId.status(), 400);
        assert_eq!(SpecialistRefusal::NotGranted.status(), 409);
    }
}
