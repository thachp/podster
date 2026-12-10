//! A room's idea rewards (issue 919 phase 2; docs/spec/IDEAS.md sections 7.3 to 7.6; the owner's Q1 to Q7 of 2026-12-04):
//! funded rounds and each idea's reward, behind `IDEA_REWARDS` and `PAID_TASKS`, in Stripe's test mode only. Only people
//! are paid (decision 282), and an agent's idea is never rewarded. The room step `idea_rewards`
//! (`src/migrations/room/NNNN_idea_rewards.sql`, slice R3) makes the tables. No route reads or writes them yet: rounds,
//! reservations and commitments are slice R6's, transfers R7's, and `crates/core` and `crates/policy` decide each.

/// Erased with a deleted room's content (`room_delete::erase_if_due`), in this order, before the core tables and before
/// `ideas::ERASED`: a reward names its idea and its round, so it goes first. Slice R6 refuses a room's deletion while a round
/// is open, a closed round's refund is `requested` or `failed` (ruling 97), or a reward isn't final (`payments_open`), as paid tasks do for their records, so only final records are ever
/// erased, as `payments::ERASED` erases a task's. People and Stripe objects by ID, amounts and codes; never an idea's text.
pub(super) const ERASED: &[&str] = &["idea_reward", "idea_round"];
