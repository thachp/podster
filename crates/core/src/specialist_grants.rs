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
    /// A submit's or release's record of the specialists that ran (slice 5) doesn't match the task's assignment or the
    /// room's grant: a record for a plain run, another specialist, the wrong mode, or out of order.
    RecordInvalid,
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
            SpecialistRefusal::RecordInvalid => "specialist_record_invalid",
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

// ---- The record of the specialists that ran (slice 5, section 5 and answer A6) ----

/// The most entries one record holds: a task run as one named specialist has one, and Auto one a delegation.
pub const MAX_SPECIALIST_RUNS: usize = 20;

/// The largest count a record may give for tool calls or refusals.
pub const MAX_SPECIALIST_COUNT: u32 = 100_000;

/// How a specialist came to run: the one the task named, or chosen by Auto's lead.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SpecialistMode {
    Explicit,
    Auto,
}

impl SpecialistMode {
    pub const ALL: [SpecialistMode; 2] = [SpecialistMode::Explicit, SpecialistMode::Auto];

    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            SpecialistMode::Explicit => "explicit",
            SpecialistMode::Auto => "auto",
        }
    }

    pub fn parse(code: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|m| m.code() == code)
    }
}

/// How a specialist's part of the run ended, as Runner's gate saw it: a fixed code, never anything the model wrote.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SpecialistOutcome {
    /// It gave a completed result.
    Completed,
    /// It answered blocked.
    Blocked,
    /// Runner's gate refused the delegation (Auto naming a specialist it may not run): it never ran.
    Refused,
    /// The room stopped granting it, or Runner stopped offering it, while it ran.
    Revoked,
    /// A cap stopped it: spend, turns or run time.
    CapReached,
    /// It ended any other way: a failed or stopped run, or a result Runner couldn't read.
    Failed,
}

impl SpecialistOutcome {
    pub const ALL: [SpecialistOutcome; 6] = [
        SpecialistOutcome::Completed,
        SpecialistOutcome::Blocked,
        SpecialistOutcome::Refused,
        SpecialistOutcome::Revoked,
        SpecialistOutcome::CapReached,
        SpecialistOutcome::Failed,
    ];

    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            SpecialistOutcome::Completed => "completed",
            SpecialistOutcome::Blocked => "blocked",
            SpecialistOutcome::Refused => "refused",
            SpecialistOutcome::Revoked => "revoked",
            SpecialistOutcome::CapReached => "cap_reached",
            SpecialistOutcome::Failed => "failed",
        }
    }

    pub fn parse(code: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|o| o.code() == code)
    }
}

/// One entry of the record: which specialist, how it came to run, its place in the run's order, how it ended, and its
/// gate's counts. Catalog IDs, fixed codes and numbers only.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SpecialistRun {
    pub catalog_id: String,
    pub mode: SpecialistMode,
    pub seq: u32,
    pub outcome: SpecialistOutcome,
    pub tool_calls: u32,
    pub refusals: u32,
}

/// Whether the assignee's record of the specialists that ran holds against the task: what the task was assigned to run as
/// (`assigned`, `None` for a plain run), what the room grants the assignee now (`granted`), and every specialist the room
/// granted it at any time since the task was offered to it (`granted_since`, which holds `granted`). The record is a
/// report and authorizes nothing; this only keeps history from saying anything the task's assignment and the room's grant
/// don't.
///
/// - An empty record holds for any task: a Runner may send none.
/// - A plain run has no specialist to report.
/// - Entries are numbered 1, 2, ... in order, with counts in range.
/// - A task run as one named specialist reports exactly that one, `explicit`. It was advertised and granted when it was
///   assigned, and may since have been revoked, which the record can say (`revoked`). An entry's outcome says how that
///   specialist's part ended when it ran: a `completed` one on a release can come from a run whose grant the room ended
///   afterwards, and says nothing about the grant now.
/// - A task run as `auto` reports only `auto` entries, each a catalog ID. One that ran (`completed`, `blocked`,
///   `cap_reached` or `failed`) must be granted now. One that lost its grant (`revoked`) must have been granted at some
///   time since the offer, so history never says a grant ended that never existed (945 review, L1). One the gate refused
///   need only be in the catalog, since a refusal is recorded precisely because it wasn't granted.
pub fn decide_record(
    assigned: Option<&str>,
    granted: &[String],
    granted_since: &[String],
    record: &[SpecialistRun],
) -> Result<(), SpecialistRefusal> {
    if record.is_empty() {
        return Ok(());
    }
    if record.len() > MAX_SPECIALIST_RUNS
        || record
            .iter()
            .any(|r| r.tool_calls > MAX_SPECIALIST_COUNT || r.refusals > MAX_SPECIALIST_COUNT)
    {
        return Err(SpecialistRefusal::Invalid);
    }
    let Some(assigned) = assigned else {
        return Err(SpecialistRefusal::RecordInvalid);
    };
    if record
        .iter()
        .enumerate()
        .any(|(at, r)| r.seq as usize != at + 1)
    {
        return Err(SpecialistRefusal::RecordInvalid);
    }
    if assigned == AUTO {
        let holds = record.iter().all(|r| {
            r.mode == SpecialistMode::Auto
                && is_offered_catalog_id(&r.catalog_id)
                && match r.outcome {
                    SpecialistOutcome::Refused => true,
                    SpecialistOutcome::Revoked => {
                        granted.contains(&r.catalog_id) || granted_since.contains(&r.catalog_id)
                    }
                    _ => granted.contains(&r.catalog_id),
                }
        });
        return if holds {
            Ok(())
        } else {
            Err(SpecialistRefusal::RecordInvalid)
        };
    }
    match record {
        [only]
            if only.mode == SpecialistMode::Explicit
                && only.catalog_id == assigned
                && only.outcome != SpecialistOutcome::Refused =>
        {
            Ok(())
        }
        _ => Err(SpecialistRefusal::RecordInvalid),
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

    fn ran(id: &str, mode: SpecialistMode, seq: u32, outcome: SpecialistOutcome) -> SpecialistRun {
        SpecialistRun {
            catalog_id: id.into(),
            mode,
            seq,
            outcome,
            tool_calls: 3,
            refusals: 0,
        }
    }

    #[test]
    fn a_record_for_a_named_specialist_reports_exactly_it() {
        use SpecialistMode::*;
        use SpecialistOutcome::*;
        let granted = list(&["product_manager"]);
        let pm = ran("product_manager", Explicit, 1, Completed);
        assert_eq!(decide_record(None, &[], &[], &[]), Ok(()));
        assert_eq!(
            decide_record(Some("product_manager"), &granted, &granted, &[]),
            Ok(())
        );
        assert_eq!(
            decide_record(
                Some("product_manager"),
                &granted,
                &granted,
                std::slice::from_ref(&pm)
            ),
            Ok(())
        );
        // Revoked since assignment: the record may still say so, and nothing else changes.
        let revoked = ran("product_manager", Explicit, 1, Revoked);
        assert_eq!(
            decide_record(Some("product_manager"), &[], &[], &[revoked]),
            Ok(())
        );
        for bad in [
            ran("full_stack_engineer", Explicit, 1, Completed),
            ran("product_manager", Auto, 1, Completed),
            ran("product_manager", Explicit, 2, Completed),
            ran("product_manager", Explicit, 0, Completed),
            ran("product_manager", Explicit, 1, Refused),
        ] {
            assert_eq!(
                decide_record(
                    Some("product_manager"),
                    &granted,
                    &granted,
                    std::slice::from_ref(&bad)
                ),
                Err(SpecialistRefusal::RecordInvalid),
                "{bad:?}"
            );
        }
        let twice = [pm.clone(), ran("product_manager", Explicit, 2, Completed)];
        assert_eq!(
            decide_record(Some("product_manager"), &granted, &granted, &twice),
            Err(SpecialistRefusal::RecordInvalid)
        );
        // A plain run has nothing to report.
        assert_eq!(
            decide_record(None, &granted, &granted, &[pm]),
            Err(SpecialistRefusal::RecordInvalid)
        );
    }

    #[test]
    fn a_record_under_auto_names_granted_specialists_in_order_and_refusals_by_catalog_id() {
        use SpecialistMode::*;
        use SpecialistOutcome::*;
        let granted = list(&["product_manager", "full_stack_engineer"]);
        let record = [
            ran("product_manager", Auto, 1, Completed),
            ran("qa", Auto, 2, Refused),
            ran("full_stack_engineer", Auto, 3, CapReached),
        ];
        assert_eq!(
            decide_record(Some(AUTO), &granted, &granted, &record),
            Ok(())
        );
        // An ungranted one that ran, a name outside the catalog, an explicit entry, or a gap in the order.
        for bad in [
            vec![ran("qa", Auto, 1, Completed)],
            vec![ran("general_purpose", Auto, 1, Refused)],
            vec![ran("product_manager", Explicit, 1, Completed)],
            vec![ran("product_manager", Auto, 2, Completed)],
        ] {
            assert_eq!(
                decide_record(Some(AUTO), &granted, &granted, &bad),
                Err(SpecialistRefusal::RecordInvalid),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn an_auto_revoked_entry_needs_a_grant_since_the_offer() {
        use SpecialistMode::*;
        use SpecialistOutcome::*;
        let now = list(&["product_manager"]);
        let since = list(&["product_manager", "full_stack_engineer"]);
        // Granted after the offer, then removed: the record may say it lost its grant.
        let revoked = [
            ran("product_manager", Auto, 1, Completed),
            ran("full_stack_engineer", Auto, 2, Revoked),
        ];
        assert_eq!(decide_record(Some(AUTO), &now, &since, &revoked), Ok(()));
        // Still granted, but no longer offered by its Runner: still revoked as far as the run goes.
        assert_eq!(
            decide_record(
                Some(AUTO),
                &now,
                &now,
                &[ran("product_manager", Auto, 1, Revoked)]
            ),
            Ok(())
        );
        // Never granted since the offer: history would say a grant ended that never existed.
        assert_eq!(
            decide_record(Some(AUTO), &now, &now, &revoked),
            Err(SpecialistRefusal::RecordInvalid)
        );
        // One that ran needs the grant now, whatever the history: no completed work under a grant that's gone.
        assert_eq!(
            decide_record(
                Some(AUTO),
                &now,
                &since,
                &[ran("full_stack_engineer", Auto, 1, Completed)]
            ),
            Err(SpecialistRefusal::RecordInvalid)
        );
        // A refusal still needs only a catalog ID.
        assert_eq!(
            decide_record(Some(AUTO), &now, &now, &[ran("qa", Auto, 1, Refused)]),
            Ok(())
        );
    }

    #[test]
    fn a_record_is_bounded() {
        let granted = list(&["product_manager"]);
        let mut big = ran(
            "product_manager",
            SpecialistMode::Explicit,
            1,
            SpecialistOutcome::Completed,
        );
        big.tool_calls = MAX_SPECIALIST_COUNT + 1;
        assert_eq!(
            decide_record(Some("product_manager"), &granted, &granted, &[big]),
            Err(SpecialistRefusal::Invalid)
        );
        let many: Vec<SpecialistRun> = (1..=MAX_SPECIALIST_RUNS as u32 + 1)
            .map(|seq| {
                ran(
                    "product_manager",
                    SpecialistMode::Auto,
                    seq,
                    SpecialistOutcome::Completed,
                )
            })
            .collect();
        assert_eq!(
            decide_record(Some(AUTO), &granted, &granted, &many),
            Err(SpecialistRefusal::Invalid)
        );
        for o in SpecialistOutcome::ALL {
            assert_eq!(SpecialistOutcome::parse(o.code()), Some(o));
        }
        for m in SpecialistMode::ALL {
            assert_eq!(SpecialistMode::parse(m.code()), Some(m));
        }
        assert_eq!(SpecialistOutcome::parse("Completed"), None);
        assert_eq!(
            SpecialistRefusal::RecordInvalid.code(),
            "specialist_record_invalid"
        );
        assert_eq!(SpecialistRefusal::RecordInvalid.status(), 409);
    }
}
