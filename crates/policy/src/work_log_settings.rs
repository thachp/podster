//! Who may read and set an agent's work-log settings, and what they let the agent do (issue 980; AGENT-WORK-LOG.md
//! sections 5 and 9.2, owner's Q1 of 2026-12-05). No I/O: the agent's `Principal` gives the facts from its current state
//! and the caller's assertion, never from a request's body.
//!
//! | Act | Who |
//! | --- | --- |
//! | Read or set "share without review" and "prompt excerpts" ([`may_manage_settings`]) | The agent's controller (the person who linked one of its credentials and still holds that link, on a membership of its organization from before it), or a person who administers its organization now. Never the agent itself |
//! | Send prompt excerpts ([`excerpts_on`]) | The agent, only with "prompt excerpts" on and only when it isn't paired through Runner (MCP only) |
//! | Have a log shared at attach without review ([`share_without_review_on`]) | The agent, only with "share without review" on and only when it isn't paired through Runner at attach |
//!
//! Whether a log is shared at attach is core's (`podster_core::work_log::decide_attach`): only with "share without
//! review" on and no excerpts.

use crate::PrincipalKind;

/// Whether the caller may read or change the agent's work-log settings: a person who controls the agent
/// (`controls_agent`) or administers its organization (`administers_agent_org`). The agent can't vouch for itself.
pub fn may_manage_settings(
    kind: PrincipalKind,
    administers_agent_org: bool,
    controls_agent: bool,
) -> bool {
    kind == PrincipalKind::Person && (administers_agent_org || controls_agent)
}

/// Whether the agent may send prompt excerpts with its log: its controller turned them on, and it isn't paired through
/// Runner, which runs from task text and has no person's words to quote.
pub fn excerpts_on(prompt_excerpts: bool, runner_paired: bool) -> bool {
    prompt_excerpts && !runner_paired
}

/// Whether "share without review" counts when the agent attaches a log: its controller turned it on, and it isn't paired
/// through Runner now, whose sharing follows its owner's review (owner's Q2). Setting it refuses a paired agent and a
/// disconnect clears it, but the attach checks the pairing it reads then too, so a setting left on never shares Runner's log.
pub fn share_without_review_on(share_without_review: bool, runner_paired: bool) -> bool {
    share_without_review && !runner_paired
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_controller_or_an_admin_of_its_organization() {
        assert!(may_manage_settings(PrincipalKind::Person, true, false));
        assert!(may_manage_settings(PrincipalKind::Person, false, true));
        assert!(may_manage_settings(PrincipalKind::Person, true, true));
    }

    #[test]
    fn nobody_else_and_never_the_agent() {
        assert!(!may_manage_settings(PrincipalKind::Person, false, false));
        for (admin, controls) in [(true, true), (true, false), (false, true), (false, false)] {
            assert!(!may_manage_settings(PrincipalKind::Agent, admin, controls));
        }
    }

    #[test]
    fn excerpts_only_when_on_and_over_mcp() {
        assert!(excerpts_on(true, false));
        assert!(!excerpts_on(false, false));
        assert!(!excerpts_on(true, true));
        assert!(!excerpts_on(false, true));
    }

    #[test]
    fn share_without_review_only_when_on_and_not_runner_paired() {
        assert!(share_without_review_on(true, false));
        assert!(!share_without_review_on(false, false));
        assert!(!share_without_review_on(true, true));
        assert!(!share_without_review_on(false, true));
    }
}
