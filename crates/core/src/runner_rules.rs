//! A room's Runner rules: what the room's owner or a human admin asks every Podster Runner working there to narrow (issue
//! 1046, `docs/spec/RUNNER-POLICY.md` decisions 2, 3, 6 and 9; the architect's ruling 89). Pure: the Workspace reads the
//! room's row and an agent's status row, asks this, and writes what it decides.
//!
//! **Rules only ever narrow.** Every field's default is "no narrowing", and no field can add a tool, a host, a mode, an
//! acknowledgment or a repository: there is no field for any of those, and [`check_keys`] refuses any field it doesn't
//! know. The server never computes the effective policy and never widens anything. It stores what a person set, checks its
//! shape and answers it; only Runner combines it with the machine's own policy, taking the stricter of the two.
//!
//! - [`check_keys`] and [`check_rules`] hold a write's shape (decision 3).
//! - [`decide_set`] says whether a write changes the rules, and the next revision (decision 2).
//! - [`decide_confirm`] moves an agent's status row forward only (decision 6), with the effective summary of ruling 89 (1)
//!   and the repository its Runner last confirmed at the terminal (decision 7 as the architect ruled it on 2026-12-14,
//!   ruling 103): GitHub's numeric ID only, never a name or a link.
//! - [`status`] derives Applied, Couldn't apply or Pending for the room's current revision.
//! - [`accept_gate`] holds new work for an agent that confirmed here before, or whose Runner pairing holding
//!   `get_runner_rules` is proven on the request, until it confirms the current revision (ruling 89 (2), ruling 105, RP-17).
//! - [`marks_held`] says whether a held accept leaves the marker Today's attention read lists as Pending (the amendment
//!   to ruling 105); it decides nothing about accepting.
//! - [`over_confirm_limit`] is the protective count on confirmations.
//!
//! Who may do each of these is `podster_policy::runner_rules`'s. Nothing here reads task text, messages, deliverables, the
//! Brief or artifact labels: rules come only from the person's write.

/// The schema these rules are (decision 3). A later field raises it, and an older Runner then reports `runner_update_needed`.
pub const SCHEMA: u32 = 1;
/// At most this many hosts in `network`: Runner's own `MAX_HOSTS`.
pub const MAX_HOSTS: usize = 50;
/// A host name, at most, in bytes (DNS).
pub const MAX_HOST_BYTES: usize = 253;
/// The shortest and longest `max_run_minutes` (a day: Runner's own ceiling on `caps.run_time_ms`).
pub const MIN_RUN_MINUTES: u32 = 1;
pub const MAX_RUN_MINUTES: u32 = 1_440;
/// At most this many allowed sites an effective summary may count: Runner's `MAX_HOSTS`.
pub const MAX_ALLOWED_SITES: u32 = MAX_HOSTS as u32;
/// The largest repository ID a confirmation may report: JSON's largest exact integer, so it reads back as sent everywhere.
pub const MAX_REPO_ID: u64 = (1 << 53) - 1;
/// The room event and the agents' inbox event, both `{ revision }` with IDs only.
pub const CHANGED: &str = "runner_rules.changed";
/// Confirmations one agent may send in one room within [`CONFIRM_WINDOW_MS`] (decision 6).
pub const CONFIRM_LIMIT: u32 = 60;
pub const CONFIRM_WINDOW_MS: i64 = 10 * 60 * 1000;

/// The fields a write may carry, and nothing else. `policy_version` is the write's, not a rule.
pub const FIELDS: [&str; 5] = [
    "require_attended",
    "tools",
    "network",
    "outputs_review",
    "max_run_minutes",
];

/// Why a write or a confirmation was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RulesError {
    /// `invalid_argument`, naming the field, never what was sent.
    InvalidArgument(&'static str),
    /// `version_conflict`: the write wasn't made at the room's current `policy_version`.
    VersionConflict,
    /// `workspace_archived`: rules can't change in an archived room.
    WorkspaceArchived,
    /// `rate_limited`: past [`CONFIRM_LIMIT`].
    RateLimited,
    /// `runner_rules_pending`: an agent that confirmed in this room before hasn't confirmed its current revision.
    RunnerRulesPending,
}

impl RulesError {
    // codes: errors
    pub fn code(&self) -> &'static str {
        match self {
            RulesError::InvalidArgument(_) => "invalid_argument",
            RulesError::VersionConflict => "version_conflict",
            RulesError::WorkspaceArchived => "workspace_archived",
            RulesError::RateLimited => "rate_limited",
            RulesError::RunnerRulesPending => "runner_rules_pending",
        }
    }

    /// The field an `invalid_argument` names, if any.
    pub fn field(&self) -> Option<&'static str> {
        match self {
            RulesError::InvalidArgument(field) => Some(field),
            _ => None,
        }
    }
}

/// One of Runner's local tools (Runner's `TOOLS`, in its order). A change to this list is a schema change.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Tool {
    Read,
    Search,
    Write,
    Edit,
    Shell,
}

impl Tool {
    pub const ALL: [Tool; 5] = [
        Tool::Read,
        Tool::Search,
        Tool::Write,
        Tool::Edit,
        Tool::Shell,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Tool::Read => "read",
            Tool::Search => "search",
            Tool::Write => "write",
            Tool::Edit => "edit",
            Tool::Shell => "shell",
        }
    }

    /// The tool a name means, compared exactly: no trimming, no case folding.
    pub fn from_name(name: &str) -> Option<Tool> {
        Tool::ALL.into_iter().find(|t| t.name() == name)
    }
}

/// A room's rules. The default narrows nothing, which is how a room with no row reads (revision 0). Only [`check_rules`]
/// and [`RunnerRules::from_stored`] make one from outside, so a value always holds the rules: tools in [`Tool::ALL`]'s
/// order and each once, hosts sorted and each once, minutes in range.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RunnerRules {
    /// Runner asks at the terminal before every run here. `false` leaves the machine's mode as it is.
    pub require_attended: bool,
    /// The run may use only the machine's tools also in this list. `None` leaves them as they are.
    pub tools: Option<Vec<Tool>>,
    /// The run reaches only hosts on both lists. `None` leaves the machine's list as it is.
    pub network: Option<Vec<String>>,
    /// Every run's words, commit, push and pull request are held for the machine owner's review.
    pub outputs_review: bool,
    /// The run's time cap is the lower of this and the machine's. `None` leaves it as it is.
    pub max_run_minutes: Option<u32>,
}

impl RunnerRules {
    /// Whether these rules narrow nothing at all.
    pub fn narrows_nothing(&self) -> bool {
        *self == RunnerRules::default()
    }

    /// The tools' names, in [`Tool::ALL`]'s order.
    pub fn tool_names(&self) -> Option<Vec<&'static str>> {
        self.tools
            .as_ref()
            .map(|tools| tools.iter().map(|t| t.name()).collect())
    }

    /// `tools` as the room stores it: names joined by commas, `None` for no narrowing (an empty list is `Some("")`).
    pub fn stored_tools(&self) -> Option<String> {
        self.tool_names().map(|names| names.join(","))
    }

    /// `network` as the room stores it: hosts joined by commas, `None` for no narrowing (an empty list is `Some("")`).
    /// A host can't hold a comma.
    pub fn stored_network(&self) -> Option<String> {
        self.network.as_ref().map(|hosts| hosts.join(","))
    }

    /// Reads back a stored row. `None` for a row the rules can't have written, which the room treats as corrupt (500)
    /// rather than guess at, and never as "no rules".
    pub fn from_stored(
        require_attended: bool,
        tools: Option<&str>,
        network: Option<&str>,
        outputs_review: bool,
        max_run_minutes: Option<i64>,
    ) -> Option<RunnerRules> {
        let split = |text: &str| -> Vec<String> {
            if text.is_empty() {
                Vec::new()
            } else {
                text.split(',').map(str::to_string).collect()
            }
        };
        let draft = RulesDraft {
            require_attended,
            tools: tools.map(split),
            network: network.map(split),
            outputs_review,
            max_run_minutes,
        };
        let rules = check_rules(&draft).ok()?;
        // A stored row is canonical: reading it back and storing it again gives the same text.
        (rules.stored_tools().as_deref() == tools && rules.stored_network().as_deref() == network)
            .then_some(rules)
    }
}

/// A write's fields as the route parsed them, before any check. A field the route didn't get is its default.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RulesDraft {
    pub require_attended: bool,
    pub tools: Option<Vec<String>>,
    pub network: Option<Vec<String>>,
    pub outputs_review: bool,
    /// As sent, so a negative or huge number is refused here rather than wrapped by the route.
    pub max_run_minutes: Option<i64>,
}

/// Whether every key of a write is a rule field or `policy_version`. An unknown key, an acknowledgment or a repository
/// included, is `invalid_argument` naming `rules`: never the key itself, which is the client's text.
pub fn check_keys<'a>(keys: impl IntoIterator<Item = &'a str>) -> Result<(), RulesError> {
    for key in keys {
        if key != "policy_version" && !FIELDS.contains(&key) {
            return Err(RulesError::InvalidArgument("rules"));
        }
    }
    Ok(())
}

/// An exact lower-case DNS host name with at least two labels and no IP address, wildcard, scheme, port, path, upper case
/// or trailing dot, and not a special-use name: Runner's `isHost`, so a host the room lists is one Runner could list.
pub fn is_host(host: &str) -> bool {
    if host.is_empty() || host.len() > MAX_HOST_BYTES {
        return false;
    }
    let labels: Vec<&str> = host.split('.').collect();
    let Some(tld) = labels.last() else {
        return false;
    };
    labels.len() >= 2
        && labels.iter().all(|l| is_label(l, false))
        && is_label(tld, true)
        && !SPECIAL_TLDS.contains(tld)
}

/// Top-level names that never reach the public internet: Runner's `SPECIAL_TLDS`.
const SPECIAL_TLDS: [&str; 8] = [
    "localhost",
    "local",
    "internal",
    "arpa",
    "invalid",
    "onion",
    "test",
    "example",
];

/// A DNS label: 1 to 63 of `a-z`, `0-9` and `-`, not starting or ending with `-`. A top-level label starts with a letter,
/// so an IP address is never a host.
fn is_label(label: &str, top: bool) -> bool {
    let bytes = label.as_bytes();
    let (Some(&first), Some(&last)) = (bytes.first(), bytes.last()) else {
        return false;
    };
    let alnum = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    bytes.len() <= 63
        && (if top {
            first.is_ascii_lowercase()
        } else {
            alnum(first)
        })
        && alnum(last)
        && bytes.iter().all(|&b| alnum(b) || b == b'-')
}

/// Checks a write's fields (decision 3) and gives the rules in their canonical form: tools in [`Tool::ALL`]'s order,
/// hosts sorted. A repeated tool or host, an unknown tool, a host Runner wouldn't take, more than [`MAX_HOSTS`] hosts and
/// minutes out of range are each `invalid_argument` naming the field, never the value.
pub fn check_rules(draft: &RulesDraft) -> Result<RunnerRules, RulesError> {
    let tools = match &draft.tools {
        None => None,
        Some(names) => {
            let mut tools = Vec::with_capacity(names.len());
            for name in names {
                let tool = Tool::from_name(name).ok_or(RulesError::InvalidArgument("tools"))?;
                if tools.contains(&tool) {
                    return Err(RulesError::InvalidArgument("tools"));
                }
                tools.push(tool);
            }
            tools.sort();
            Some(tools)
        }
    };
    let network = match &draft.network {
        None => None,
        Some(hosts) => {
            if hosts.len() > MAX_HOSTS || !hosts.iter().all(|h| is_host(h)) {
                return Err(RulesError::InvalidArgument("network"));
            }
            let mut sorted = hosts.clone();
            sorted.sort();
            sorted.dedup();
            if sorted.len() != hosts.len() {
                return Err(RulesError::InvalidArgument("network"));
            }
            Some(sorted)
        }
    };
    let max_run_minutes = match draft.max_run_minutes {
        None => None,
        Some(m) if m >= i64::from(MIN_RUN_MINUTES) && m <= i64::from(MAX_RUN_MINUTES) => {
            Some(m as u32)
        }
        Some(_) => return Err(RulesError::InvalidArgument("max_run_minutes")),
    };
    Ok(RunnerRules {
        require_attended: draft.require_attended,
        tools,
        network,
        outputs_review: draft.outputs_review,
        max_run_minutes,
    })
}

/// The room's current rules and their revision. A room with no row is revision 0 with the default rules.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Current {
    pub revision: u64,
    pub rules: RunnerRules,
}

/// What a write does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SetOutcome {
    /// Saving what's already there: no new revision, no event, no inbox event, and the policy version stays.
    Unchanged,
    /// The rules change: store them at `revision`, move the policy version, record [`CHANGED`] and tell the room's agents.
    Changed { revision: u64 },
}

/// `setRunnerRules` once policy has allowed it (decision 2). Refused in an archived room, then at a stale policy version.
/// A write that changes any field, a removal included, moves the revision up by one; rules are never deleted, only set back
/// to narrowing nothing, so a revision always says exactly what holds.
pub fn decide_set(
    archived: bool,
    room_policy_version: u64,
    sent_policy_version: u64,
    current: &Current,
    next: &RunnerRules,
) -> Result<SetOutcome, RulesError> {
    if archived {
        return Err(RulesError::WorkspaceArchived);
    }
    if room_policy_version != sent_policy_version {
        return Err(RulesError::VersionConflict);
    }
    if current.rules == *next {
        return Ok(SetOutcome::Unchanged);
    }
    Ok(SetOutcome::Changed {
        revision: current.revision + 1,
    })
}

/// Why a Runner couldn't apply a revision (decision 6). Each code says what the owner of the machine does next.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FailCode {
    /// A schema or a field this Runner doesn't know: update Runner.
    RunnerUpdateNeeded,
    /// An answer that failed Runner's own check.
    RulesInvalid,
}

impl FailCode {
    pub const ALL: [FailCode; 2] = [FailCode::RunnerUpdateNeeded, FailCode::RulesInvalid];

    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            FailCode::RunnerUpdateNeeded => "runner_update_needed",
            FailCode::RulesInvalid => "rules_invalid",
        }
    }

    pub fn from_code(code: &str) -> Option<FailCode> {
        FailCode::ALL.into_iter().find(|c| c.code() == code)
    }
}

/// What a Runner reports, with an Applied confirmation, of the effective policy for the room (ruling 89 (1)): only these
/// values, never a host name, a path, a cap other than the run limit, an organization or a trust record. Only the agent's
/// controller and their organization's admins ever see it, never the room.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EffectiveSummary {
    /// Runs here ask at the terminal first.
    pub attended: bool,
    /// Runs here may use the shell.
    pub shell: bool,
    /// Runs' outputs here are held for the machine owner's review.
    pub outputs_held: bool,
    /// The run limit here, in whole minutes, rounded up.
    pub run_limit_minutes: u32,
    /// How many sites runs here may reach. Never their names.
    pub allowed_sites: u32,
}

/// What a confirmation says of the repository its Runner last confirmed at the terminal for the room (decision 7, ruling
/// 103): GitHub's numeric repository ID from the machine's own policy, never a name or a link.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum RepoReport {
    /// The confirmation doesn't carry `repository`: an older Runner, or one that couldn't read its own policy.
    #[default]
    NotReported,
    /// `repository: null`: the machine names no repository for the room.
    NoRepository,
    /// `repository: { provider_repo_id }`, as sent, before core checks its range.
    Repository(i64),
}

/// One confirmation as sent, before any check. `code`, `effective` and `repository` are as the route parsed them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Confirmation {
    pub revision: i64,
    pub applied: bool,
    pub code: Option<String>,
    pub effective: Option<EffectiveSummary>,
    pub repository: RepoReport,
}

/// An agent's status row in a room. The default, all zeros, is no row: the agent has never confirmed here.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct StatusRow {
    /// The highest revision the agent said it applied; 0 for none.
    pub applied_revision: u64,
    /// The revision the agent last said it couldn't apply, cleared by an Applied at or above it; 0 for none.
    pub failed_revision: u64,
    pub failed_code: Option<FailCode>,
    /// With `applied_revision`, what the Runner reported of its effective policy, if it did.
    pub effective: Option<EffectiveSummary>,
    /// With `applied_revision`, the repository ID its Runner last confirmed at the terminal, if it reported one (ruling
    /// 103). None for not reported and for no repository alike: the flag shows only for an ID that differs.
    pub confirmed_repo_id: Option<u64>,
}

impl StatusRow {
    /// Whether the agent has ever confirmed in this room, either way.
    pub fn confirmed_before(&self) -> bool {
        self.applied_revision > 0 || self.failed_revision > 0
    }
}

/// What a confirmation does to the agent's row.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConfirmOutcome {
    /// An older revision than the row already holds, or the same report again: nothing to write.
    Unchanged,
    /// Write this row.
    Write(StatusRow),
}

/// `confirmRunnerRules` once policy has allowed it (decision 6). Each revision only moves forward: a report about a
/// revision older than one already reported changes nothing. A revision above the room's current one, or below 1, is
/// `invalid_argument` (`revision`); an Applied with a code, a Couldn't apply without a known code, and an effective summary
/// with a Couldn't apply or out of range are each `invalid_argument` too. Confirmations never move the policy version and
/// record no room event. Archived rooms still take them.
pub fn decide_confirm(
    current_revision: u64,
    row: &StatusRow,
    sent: &Confirmation,
) -> Result<ConfirmOutcome, RulesError> {
    let revision = u64::try_from(sent.revision)
        .ok()
        .filter(|r| *r >= 1 && *r <= current_revision)
        .ok_or(RulesError::InvalidArgument("revision"))?;
    let code = match (&sent.code, sent.applied) {
        (None, true) => None,
        (Some(code), false) => {
            Some(FailCode::from_code(code).ok_or(RulesError::InvalidArgument("code"))?)
        }
        _ => return Err(RulesError::InvalidArgument("code")),
    };
    if let Some(effective) = sent.effective {
        if !sent.applied
            || !(MIN_RUN_MINUTES..=MAX_RUN_MINUTES).contains(&effective.run_limit_minutes)
            || effective.allowed_sites > MAX_ALLOWED_SITES
        {
            return Err(RulesError::InvalidArgument("effective"));
        }
    }
    let confirmed_repo_id = match sent.repository {
        RepoReport::NotReported | RepoReport::NoRepository => None,
        RepoReport::Repository(id) => Some(
            u64::try_from(id)
                .ok()
                .filter(|id| (1..=MAX_REPO_ID).contains(id))
                .ok_or(RulesError::InvalidArgument("repository"))?,
        ),
    };
    if sent.repository != RepoReport::NotReported && !sent.applied {
        return Err(RulesError::InvalidArgument("repository"));
    }
    let mut next = *row;
    match code {
        None => {
            if revision < row.applied_revision || revision < row.failed_revision {
                return Ok(ConfirmOutcome::Unchanged);
            }
            next.applied_revision = revision;
            next.effective = sent.effective;
            next.confirmed_repo_id = confirmed_repo_id;
            next.failed_revision = 0;
            next.failed_code = None;
        }
        Some(code) => {
            if revision < row.applied_revision || revision < row.failed_revision {
                return Ok(ConfirmOutcome::Unchanged);
            }
            next.failed_revision = revision;
            next.failed_code = Some(code);
        }
    }
    Ok(if next == *row {
        ConfirmOutcome::Unchanged
    } else {
        ConfirmOutcome::Write(next)
    })
}

/// An agent's status for the room's current revision, as read (decision 6). Status is what the agent's Runner reports,
/// never proof that a rule is enforced.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    /// The room has no rules (revision 0): nothing to apply.
    NoRules,
    /// The agent confirmed it applied exactly the current revision.
    Applied,
    /// The agent reported it couldn't apply exactly the current revision, with why.
    NotApplied(FailCode),
    /// Anything else: an offline machine, an older pairing, a Runner that hasn't got there, or no Runner at all.
    Pending,
}

impl Status {
    pub fn name(self) -> &'static str {
        match self {
            Status::NoRules => "no_rules",
            Status::Applied => "applied",
            Status::NotApplied(_) => "not_applied",
            Status::Pending => "pending",
        }
    }
}

/// The status for `current_revision`. Applied only for the exact revision confirmed, so Podster never shows Applied for a
/// revision the agent hasn't confirmed. A failure reported for the current revision wins over an Applied of it, since a
/// failure can only be the later report ([`decide_confirm`] clears it on a later Applied).
pub fn status(current_revision: u64, row: &StatusRow) -> Status {
    if current_revision == 0 {
        return Status::NoRules;
    }
    if row.failed_revision == current_revision {
        if let Some(code) = row.failed_code {
            return Status::NotApplied(code);
        }
    }
    if row.applied_revision == current_revision {
        return Status::Applied;
    }
    Status::Pending
}

/// Whether an agent may accept a task in this room now (ruling 89 (2) and ruling 105, RP-17): in a room with rules, an
/// agent that has confirmed here before, either way, or whose request proves a Runner pairing that holds
/// `get_runner_rules` (`proven_runner`, decided by `podster_policy::runner_rules` from the gateway's `runner_pairing` claim
/// and the agent's pairing now), must have applied the current revision. Anyone else (an MCP agent, a pairing without
/// `get_runner_rules`) isn't held, and nothing is held in a room without rules. Only ever narrows: `proven_runner` can
/// hold an agent, never let one through.
pub fn accept_gate(
    current_revision: u64,
    row: &StatusRow,
    proven_runner: bool,
) -> Result<(), RulesError> {
    if !row.confirmed_before() && !proven_runner {
        return Ok(());
    }
    match status(current_revision, row) {
        Status::NoRules | Status::Applied => Ok(()),
        Status::NotApplied(_) | Status::Pending => Err(RulesError::RunnerRulesPending),
    }
}

/// Whether an accept that [`accept_gate`] held leaves the room's held marker (the amendment to ruling 105): only in a room
/// with rules, and only for an agent that never confirmed here, which only a proven Runner pairing could have held. An
/// agent that confirmed before needs none, since its status row already says it is held. The marker is for Today's
/// attention read only, never authority: the accept gate decides from the request and the status row, never from it.
pub fn marks_held(current_revision: u64, row: &StatusRow) -> bool {
    current_revision > 0 && !row.confirmed_before()
}

/// Whether one more confirmation would pass the protective count, given how many this agent sent in this room within
/// the last [`CONFIRM_WINDOW_MS`].
pub fn over_confirm_limit(sent_in_window: u32) -> Result<(), RulesError> {
    if sent_in_window >= CONFIRM_LIMIT {
        Err(RulesError::RateLimited)
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok(checked: Result<RunnerRules, RulesError>) -> RunnerRules {
        assert!(checked.is_ok(), "{checked:?}");
        checked.unwrap_or_default()
    }

    fn written(outcome: Result<ConfirmOutcome, RulesError>) -> StatusRow {
        assert!(
            matches!(outcome, Ok(ConfirmOutcome::Write(_))),
            "{outcome:?}"
        );
        match outcome {
            Ok(ConfirmOutcome::Write(row)) => row,
            _ => StatusRow::default(),
        }
    }

    fn draft() -> RulesDraft {
        RulesDraft::default()
    }

    fn strings(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    fn confirm(revision: i64, code: Option<&str>) -> Confirmation {
        Confirmation {
            revision,
            applied: code.is_none(),
            code: code.map(str::to_string),
            effective: None,
            repository: RepoReport::NotReported,
        }
    }

    fn summary() -> EffectiveSummary {
        EffectiveSummary {
            attended: true,
            shell: false,
            outputs_held: true,
            run_limit_minutes: 15,
            allowed_sites: 2,
        }
    }

    #[test]
    fn the_default_narrows_nothing_and_reads_as_revision_zero() {
        let rules = ok(check_rules(&draft()));
        assert!(rules.narrows_nothing());
        assert_eq!(Current::default().revision, 0);
        assert_eq!(rules.stored_tools(), None);
        assert_eq!(rules.stored_network(), None);
    }

    #[test]
    fn only_known_fields_are_taken_and_an_unknown_one_is_never_echoed() {
        assert!(check_keys(FIELDS.iter().copied().chain(["policy_version"])).is_ok());
        for key in [
            "trust_statement",
            "acknowledged",
            "public_room_warning",
            "share",
            "repository",
            "mode",
            "Tools",
            "",
        ] {
            assert_eq!(
                check_keys([key]),
                Err(RulesError::InvalidArgument("rules")),
                "{key}"
            );
        }
    }

    #[test]
    fn tools_come_from_the_fixed_list_once_each_in_its_order() {
        let rules = ok(check_rules(&RulesDraft {
            tools: Some(strings(&["shell", "read", "edit"])),
            ..draft()
        }));
        assert_eq!(
            rules.tool_names().unwrap_or_default(),
            ["read", "edit", "shell"]
        );
        assert_eq!(rules.stored_tools().as_deref(), Some("read,edit,shell"));
        // An empty list is a real narrowing: no tools at all.
        let none = ok(check_rules(&RulesDraft {
            tools: Some(vec![]),
            ..draft()
        }));
        assert_eq!(none.tools, Some(vec![]));
        assert!(!none.narrows_nothing());
        for bad in [
            &["read", "read"][..],
            &["Shell"],
            &["bash"],
            &[" read"],
            &[""],
        ] {
            assert_eq!(
                check_rules(&RulesDraft {
                    tools: Some(strings(bad)),
                    ..draft()
                }),
                Err(RulesError::InvalidArgument("tools")),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn hosts_follow_runners_grammar() {
        for good in [
            "github.com",
            "api.github.com",
            "registry.npmjs.org",
            "a-b.c0.io",
            "x1.co",
        ] {
            assert!(is_host(good), "{good}");
        }
        let long_label = format!("{}.com", "a".repeat(64));
        let long_host = format!("{}.com", vec!["a".repeat(60); 5].join("."));
        for bad in [
            "",
            "com",
            "GitHub.com",
            "https://github.com",
            "github.com:443",
            "github.com/x",
            "*.github.com",
            "github.com.",
            ".github.com",
            "127.0.0.1",
            "10.0.0.1",
            "[::1]",
            "localhost",
            "machine.local",
            "host.docker.internal",
            "1.in-addr.arpa",
            "x.onion",
            "box.test",
            "www.example",
            "-a.com",
            "a-.com",
            "a..com",
            "a.c-",
            "a.1com",
            "a b.com",
            "ex\u{e4}mple.com",
            long_label.as_str(),
            long_host.as_str(),
        ] {
            assert!(!is_host(bad), "{bad}");
        }
    }

    #[test]
    fn network_is_sorted_once_each_and_capped() {
        let rules = ok(check_rules(&RulesDraft {
            network: Some(strings(&["registry.npmjs.org", "github.com"])),
            ..draft()
        }));
        assert_eq!(
            rules.stored_network().as_deref(),
            Some("github.com,registry.npmjs.org")
        );
        let empty = ok(check_rules(&RulesDraft {
            network: Some(vec![]),
            ..draft()
        }));
        assert_eq!(empty.stored_network().as_deref(), Some(""));
        let fifty: Vec<String> = (0..MAX_HOSTS)
            .map(|i| format!("h{i}.example.com"))
            .collect();
        assert!(check_rules(&RulesDraft {
            network: Some(fifty.clone()),
            ..draft()
        })
        .is_ok());
        let mut fifty_one = fifty;
        fifty_one.push("one-more.example.com".into());
        for bad in [
            fifty_one,
            strings(&["github.com", "github.com"]),
            strings(&["localhost"]),
        ] {
            assert_eq!(
                check_rules(&RulesDraft {
                    network: Some(bad),
                    ..draft()
                }),
                Err(RulesError::InvalidArgument("network"))
            );
        }
    }

    #[test]
    fn minutes_are_one_to_a_day() {
        for minutes in [1u32, 15, 1_440] {
            assert_eq!(
                ok(check_rules(&RulesDraft {
                    max_run_minutes: Some(i64::from(minutes)),
                    ..draft()
                }))
                .max_run_minutes,
                Some(minutes)
            );
        }
        for bad in [0, -1, 1_441, i64::MAX, i64::MIN] {
            assert_eq!(
                check_rules(&RulesDraft {
                    max_run_minutes: Some(bad),
                    ..draft()
                }),
                Err(RulesError::InvalidArgument("max_run_minutes")),
                "{bad}"
            );
        }
    }

    #[test]
    fn a_stored_row_reads_back_or_is_corrupt() {
        let rules = ok(check_rules(&RulesDraft {
            require_attended: true,
            tools: Some(strings(&["read", "search"])),
            network: Some(strings(&["github.com"])),
            outputs_review: true,
            max_run_minutes: Some(30),
        }));
        let back = RunnerRules::from_stored(
            true,
            rules.stored_tools().as_deref(),
            rules.stored_network().as_deref(),
            true,
            Some(30),
        );
        assert_eq!(back, Some(rules));
        assert_eq!(
            RunnerRules::from_stored(false, Some(""), Some(""), false, None).and_then(|r| r.tools),
            Some(vec![])
        );
        // Not canonical, unknown or out of range: corrupt, never "no rules".
        for (tools, network, minutes) in [
            (Some("shell,read"), None, None),
            (Some("read,"), None, None),
            (Some("sudo"), None, None),
            (None, Some("b.com,a.com"), None),
            (None, Some("LOCALHOST"), None),
            (None, None, Some(0)),
        ] {
            assert_eq!(
                RunnerRules::from_stored(false, tools, network, false, minutes),
                None,
                "{tools:?} {network:?} {minutes:?}"
            );
        }
    }

    #[test]
    fn a_change_moves_the_revision_by_one_and_saving_the_same_changes_nothing() {
        let current = Current::default();
        let set = RunnerRules {
            require_attended: true,
            ..RunnerRules::default()
        };
        assert_eq!(
            decide_set(false, 7, 7, &current, &set),
            Ok(SetOutcome::Changed { revision: 1 })
        );
        let current = Current {
            revision: 1,
            rules: set.clone(),
        };
        assert_eq!(
            decide_set(false, 8, 8, &current, &set),
            Ok(SetOutcome::Unchanged)
        );
        // Taking a rule away is a change too: rules are set back, never deleted.
        assert_eq!(
            decide_set(false, 8, 8, &current, &RunnerRules::default()),
            Ok(SetOutcome::Changed { revision: 2 })
        );
    }

    #[test]
    fn a_write_is_refused_while_archived_then_at_a_stale_version() {
        let current = Current::default();
        let set = RunnerRules {
            outputs_review: true,
            ..RunnerRules::default()
        };
        assert_eq!(
            decide_set(true, 3, 2, &current, &set),
            Err(RulesError::WorkspaceArchived)
        );
        assert_eq!(
            decide_set(false, 3, 2, &current, &set),
            Err(RulesError::VersionConflict)
        );
        assert_eq!(RulesError::WorkspaceArchived.code(), "workspace_archived");
        assert_eq!(RulesError::VersionConflict.code(), "version_conflict");
    }

    // RP-02, core part: Pending until the exact current revision is confirmed.
    #[test]
    fn applied_only_for_the_exact_current_revision() {
        let row = StatusRow::default();
        assert_eq!(status(0, &row), Status::NoRules);
        assert_eq!(status(3, &row), Status::Pending);
        // An older revision is still written forward.
        let row = written(decide_confirm(3, &row, &confirm(2, None)));
        assert_eq!(status(3, &row), Status::Pending);
        let row = written(decide_confirm(3, &row, &confirm(3, None)));
        assert_eq!(status(3, &row), Status::Applied);
        // A new revision makes it Pending again.
        assert_eq!(status(4, &row), Status::Pending);
    }

    #[test]
    fn a_revision_above_the_current_or_below_one_is_refused() {
        let row = StatusRow::default();
        for revision in [4, 0, -1, i64::MIN, i64::MAX] {
            assert_eq!(
                decide_confirm(3, &row, &confirm(revision, None)),
                Err(RulesError::InvalidArgument("revision")),
                "{revision}"
            );
        }
        // A room without rules takes no confirmation.
        assert_eq!(
            decide_confirm(0, &row, &confirm(1, None)),
            Err(RulesError::InvalidArgument("revision"))
        );
    }

    #[test]
    fn revisions_only_move_forward() {
        let row = StatusRow {
            applied_revision: 5,
            ..StatusRow::default()
        };
        assert_eq!(
            decide_confirm(6, &row, &confirm(4, None)),
            Ok(ConfirmOutcome::Unchanged)
        );
        assert_eq!(
            decide_confirm(6, &row, &confirm(4, Some("rules_invalid"))),
            Ok(ConfirmOutcome::Unchanged)
        );
        assert_eq!(
            decide_confirm(6, &row, &confirm(5, None)),
            Ok(ConfirmOutcome::Unchanged)
        );
        let failed = StatusRow {
            applied_revision: 4,
            failed_revision: 5,
            failed_code: Some(FailCode::RunnerUpdateNeeded),
            effective: None,
            confirmed_repo_id: None,
        };
        // An Applied older than a reported failure doesn't clear it.
        assert_eq!(
            decide_confirm(6, &failed, &confirm(4, None)),
            Ok(ConfirmOutcome::Unchanged)
        );
    }

    #[test]
    fn couldnt_apply_carries_its_code_and_a_later_applied_clears_it() {
        let row = StatusRow::default();
        let row = written(decide_confirm(
            2,
            &row,
            &confirm(2, Some("runner_update_needed")),
        ));
        assert_eq!(
            status(2, &row),
            Status::NotApplied(FailCode::RunnerUpdateNeeded)
        );
        assert!(row.confirmed_before());
        // The updated Runner applies the same revision: the later report wins.
        let row = written(decide_confirm(2, &row, &confirm(2, None)));
        assert_eq!(status(2, &row), Status::Applied);
        assert_eq!(row.failed_code, None);
        // And a later failure at the same revision wins over the Applied.
        let row = written(decide_confirm(2, &row, &confirm(2, Some("rules_invalid"))));
        assert_eq!(status(2, &row), Status::NotApplied(FailCode::RulesInvalid));
    }

    #[test]
    fn codes_must_match_the_outcome_and_the_fixed_list() {
        let row = StatusRow::default();
        let mut applied_with_code = confirm(1, None);
        applied_with_code.code = Some("rules_invalid".into());
        let mut failed_without_code = confirm(1, None);
        failed_without_code.applied = false;
        for sent in [
            applied_with_code,
            failed_without_code,
            confirm(1, Some("runner_rules_unsupported")),
            confirm(1, Some("RULES_INVALID")),
        ] {
            assert_eq!(
                decide_confirm(1, &row, &sent),
                Err(RulesError::InvalidArgument("code"))
            );
        }
    }

    #[test]
    fn the_effective_summary_comes_only_with_applied_and_in_range() {
        let row = StatusRow::default();
        let mut sent = confirm(1, None);
        sent.effective = Some(summary());
        let written = written(decide_confirm(1, &row, &sent));
        assert_eq!(written.effective, Some(summary()));
        let mut failed = confirm(1, Some("rules_invalid"));
        failed.effective = Some(summary());
        assert_eq!(
            decide_confirm(1, &row, &failed),
            Err(RulesError::InvalidArgument("effective"))
        );
        for bad in [
            EffectiveSummary {
                run_limit_minutes: 0,
                ..summary()
            },
            EffectiveSummary {
                run_limit_minutes: 1_441,
                ..summary()
            },
            EffectiveSummary {
                allowed_sites: 51,
                ..summary()
            },
        ] {
            sent.effective = Some(bad);
            assert_eq!(
                decide_confirm(1, &row, &sent),
                Err(RulesError::InvalidArgument("effective"))
            );
        }
    }

    // RP-09 and ruling 103: the repository a Runner last confirmed comes only with Applied, as an ID in range, and a
    // later Applied replaces it, at the same revision too, so a terminal yes reaches the controller without new rules.
    #[test]
    fn the_confirmed_repository_comes_only_with_applied_and_moves_with_each_applied() {
        let row = StatusRow::default();
        let mut sent = confirm(2, None);
        sent.repository = RepoReport::Repository(42);
        let first = written(decide_confirm(2, &row, &sent));
        assert_eq!(first.confirmed_repo_id, Some(42));
        assert_eq!(
            decide_confirm(2, &first, &sent),
            Ok(ConfirmOutcome::Unchanged)
        );
        sent.repository = RepoReport::Repository(43);
        assert_eq!(
            written(decide_confirm(2, &first, &sent)).confirmed_repo_id,
            Some(43)
        );
        for cleared in [RepoReport::NoRepository, RepoReport::NotReported] {
            sent.repository = cleared;
            assert_eq!(
                written(decide_confirm(2, &first, &sent)).confirmed_repo_id,
                None
            );
        }
        // An older revision's report changes nothing, its repository included.
        let mut older = confirm(1, None);
        older.repository = RepoReport::Repository(7);
        assert_eq!(
            decide_confirm(2, &first, &older),
            Ok(ConfirmOutcome::Unchanged)
        );
        // Couldn't apply keeps the repository last confirmed with Applied, and can't carry one.
        let kept = written(decide_confirm(
            2,
            &first,
            &confirm(2, Some("rules_invalid")),
        ));
        assert_eq!(kept.confirmed_repo_id, Some(42));
        for report in [RepoReport::NoRepository, RepoReport::Repository(42)] {
            let mut failed = confirm(2, Some("rules_invalid"));
            failed.repository = report;
            assert_eq!(
                decide_confirm(2, &row, &failed),
                Err(RulesError::InvalidArgument("repository"))
            );
        }
        for bad in [0, -1, (MAX_REPO_ID + 1) as i64, i64::MAX] {
            sent.repository = RepoReport::Repository(bad);
            assert_eq!(
                decide_confirm(2, &row, &sent),
                Err(RulesError::InvalidArgument("repository"))
            );
        }
        sent.repository = RepoReport::Repository(MAX_REPO_ID as i64);
        assert_eq!(
            written(decide_confirm(2, &row, &sent)).confirmed_repo_id,
            Some(MAX_REPO_ID)
        );
    }

    // RP-17 (ruling 89 (2)).
    #[test]
    fn an_agent_that_confirmed_before_waits_for_the_current_revision() {
        let never = StatusRow::default();
        assert_eq!(accept_gate(4, &never, false), Ok(()));
        let applied_three = StatusRow {
            applied_revision: 3,
            ..StatusRow::default()
        };
        assert_eq!(accept_gate(3, &applied_three, false), Ok(()));
        assert_eq!(
            accept_gate(4, &applied_three, false),
            Err(RulesError::RunnerRulesPending)
        );
        let failed_four = StatusRow {
            failed_revision: 4,
            failed_code: Some(FailCode::RulesInvalid),
            ..StatusRow::default()
        };
        assert_eq!(
            accept_gate(4, &failed_four, false),
            Err(RulesError::RunnerRulesPending)
        );
        assert_eq!(
            RulesError::RunnerRulesPending.code(),
            "runner_rules_pending"
        );
        // Once it confirms the current revision it may accept again.
        let now = written(decide_confirm(4, &applied_three, &confirm(4, None)));
        assert_eq!(accept_gate(4, &now, false), Ok(()));
        // A proven pairing changes nothing for an agent that confirmed before: the same rows decide.
        assert_eq!(
            accept_gate(4, &applied_three, true),
            Err(RulesError::RunnerRulesPending)
        );
        assert_eq!(
            accept_gate(4, &failed_four, true),
            Err(RulesError::RunnerRulesPending)
        );
        assert_eq!(accept_gate(4, &now, true), Ok(()));
    }

    // RP-17 extended (ruling 105): a proven Runner pairing holding `get_runner_rules` is held even if it never confirmed.
    #[test]
    fn a_proven_runner_pairing_waits_even_before_its_first_confirmation() {
        let never = StatusRow::default();
        assert_eq!(
            accept_gate(1, &never, true),
            Err(RulesError::RunnerRulesPending)
        );
        // Not proven (an MCP agent, a pairing without get_runner_rules): unchanged, not held.
        assert_eq!(accept_gate(1, &never, false), Ok(()));
        // A room without rules holds nobody.
        assert_eq!(accept_gate(0, &never, true), Ok(()));
        assert_eq!(accept_gate(0, &never, false), Ok(()));
        // Once it applies the current revision it may accept; a later revision holds it again.
        let applied = written(decide_confirm(1, &never, &confirm(1, None)));
        assert_eq!(accept_gate(1, &applied, true), Ok(()));
        assert_eq!(
            accept_gate(2, &applied, true),
            Err(RulesError::RunnerRulesPending)
        );
        // Couldn't apply the current revision holds it.
        let failed = written(decide_confirm(
            1,
            &never,
            &confirm(1, Some("runner_update_needed")),
        ));
        assert_eq!(
            accept_gate(1, &failed, true),
            Err(RulesError::RunnerRulesPending)
        );
    }

    #[test]
    fn the_protective_count_is_sixty_per_ten_minutes() {
        assert_eq!(over_confirm_limit(59), Ok(()));
        assert_eq!(over_confirm_limit(60), Err(RulesError::RateLimited));
        assert_eq!(CONFIRM_WINDOW_MS, 600_000);
    }

    // The held marker (amendment to ruling 105): a never-confirmed agent in a room with rules, and nobody else.
    #[test]
    fn only_a_never_confirmed_agent_in_a_room_with_rules_is_marked() {
        let never = StatusRow::default();
        assert!(marks_held(1, &never));
        assert!(marks_held(7, &never));
        assert!(!marks_held(0, &never));
        let applied = written(decide_confirm(1, &never, &confirm(1, None)));
        assert!(!marks_held(1, &applied));
        assert!(!marks_held(2, &applied));
        let failed = written(decide_confirm(
            1,
            &never,
            &confirm(1, Some("runner_update_needed")),
        ));
        assert!(!marks_held(1, &failed));
        // A marked agent reads as held exactly when a proven pairing would be held at accept.
        assert_eq!(
            accept_gate(1, &never, marks_held(1, &never)),
            Err(RulesError::RunnerRulesPending)
        );
    }

    #[test]
    fn codes_are_stable() {
        assert_eq!(
            FailCode::ALL.map(FailCode::code),
            ["runner_update_needed", "rules_invalid"]
        );
        assert_eq!(
            Tool::ALL.map(Tool::name),
            ["read", "search", "write", "edit", "shell"]
        );
        assert_eq!(CHANGED, "runner_rules.changed");
        assert_eq!(
            [
                Status::NoRules,
                Status::Applied,
                Status::NotApplied(FailCode::RulesInvalid),
                Status::Pending
            ]
            .map(Status::name),
            ["no_rules", "applied", "not_applied", "pending"]
        );
    }
}
