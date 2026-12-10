//! A room's Runner rules (issue 1046; docs/spec/RUNNER-POLICY.md; the architect's ruling 89): rules a room's owner or a
//! human admin sets, which only ever narrow what a machine's own policy allows, and what each agent's Runner reported of
//! applying them. `podster_core::runner_rules` decides what a write or a confirmation does and `podster_policy::runner_rules`
//! who may make it. The room step `runner_rules` (`src/migrations/room/NNNN_runner_rules.sql`) makes the tables. No route
//! reads or writes them yet: the routes, the accept gate, the event and the departure delete are the server slice's.

/// Erased with a deleted room's content (`room_delete::erase_if_due`), before the core tables. The room's rules and each
/// agent's confirmation status: room settings and agent IDs, revisions and codes, naming no other table.
pub(super) const ERASED: &[&str] = &["runner_rules", "runner_rules_status"];
