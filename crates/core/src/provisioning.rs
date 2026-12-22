//! Provisioning a room's managed repository (M5 step 4, ADR 0009, which is proposed). No I/O.
//!
//! The job that talks to the provider lives in the API. What it may conclude from the provider's answers is decided
//! here: how a creation call's answer is read, what setup may still add to a repository Podster made, and whether what was
//! read back is exactly what readiness needs. Everything fails closed. A rule that's present and wrong is never repaired
//! and never accepted, and a repository is only ever known by the ID in the provider's answer to Podster's own creation
//! call, never by its name.

/// The status the merge App sets on a reviewed commit, and the review ruleset requires.
pub const STATUS_CONTEXT: &str = "podster/review";
/// A ruleset's condition for the default branch, as the provider writes it.
pub const DEFAULT_BRANCH_REF: &str = "~DEFAULT_BRANCH";
/// The branches a working copy of a person's own repository sends its pull requests from (issue 741, EXISTING-REPO.md
/// section 5), as a ruleset's condition. A ruleset of its own keeps them to the merge App, so the pull request a person sees
/// shows the reviewed commit and nothing an agent pushed after it.
pub const PR_BRANCHES_REF: &str = "refs/heads/podster/pr/*";
/// The name setup gave the review ruleset. Judged only on a working copy, before its review ruleset is removed
/// ([`SetupStep::RemoveReviewRuleset`]); a managed repository's readiness doesn't read names, but for one below.
pub const REVIEW_RULESET_NAME: &str = "podster-review";
/// The name setup gives the update ruleset. A managed repository's readiness reads it in one case only: an update ruleset
/// extended to a separate Release branch carries `creation`, `deletion` and `update`, the same rules as a working copy's
/// `podster/pr/*` ruleset, so it is told from that one by this name and by covering the default branch (spike R1, issue
/// 835).
pub const UPDATE_RULESET_NAME: &str = "podster-update";
/// A ruleset's condition for every branch or every tag, as the provider writes it.
pub const ALL_REFS: &str = "~ALL";
/// A task's branches, `podster/<one segment>`, as a ruleset's condition (F-6, `docs/spec/AGENT-TOKEN-RULESETS.md`). In
/// fnmatch `*` doesn't match `/`, so `podster/pr/*` isn't among them.
pub const TASK_BRANCHES_REF: &str = "refs/heads/podster/*";
/// The name setup gives the ruleset that keeps every branch outside `podster/<one segment>` to the merge App (F-6).
pub const BRANCHES_RULESET_NAME: &str = "podster-branches";
/// The name setup gives the ruleset that refuses a force-push or delete of a task branch to all but the merge App (F-6).
pub const TASKS_RULESET_NAME: &str = "podster-tasks";
/// The name setup gives the ruleset that refuses every tag to everyone, with no bypass (F-6, ruling 130 question 1).
pub const TAGS_RULESET_NAME: &str = "podster-tags";
/// The most rulesets a read-back reads (ruling 130). Podster makes at most five, and a working copy set up before
/// 2026-12-02 carries a sixth until its read-back removes it. A list longer than this is never cut off: it reads as a
/// ruleset Podster didn't make ([`Observed::rulesets_unread`]).
pub const MAX_RULESETS_READ: usize = 8;
// The most Podster ever makes fits: five, and a working copy's old review ruleset before its removal.
const _: () = assert!(MAX_RULESETS_READ >= 6);
/// Failed backfill passes in a row (`Expected::backfill`) before operators are told by the finding
/// `branch_rules_backfill_failing` (ruling 130, question 3). Until then, and after, the link stays ready while its
/// `branch_rules_at` is unset: the production gate, not this count, requires every link backfilled.
pub const BACKFILL_FAILED_PASSES_TOLD: i64 = 3;

/// Whether a backfill that has failed `failed_passes` passes in a row is told to operators.
pub fn backfill_failing(failed_passes: i64) -> bool {
    failed_passes >= BACKFILL_FAILED_PASSES_TOLD
}
/// How many hex digits the server adds to a name on a retry.
pub const RETRY_SUFFIX_DIGITS: usize = 6;

/// How many times setup may run for one room's request: the first run and four retries. Past that a retry is refused
/// until an operator resets it, which isn't built yet.
pub const MAX_SETUP_RUNS: i64 = 5;
/// How long one request may stay pending while GitHub rate-limits it, from its first limited attempt: a day. Each limit
/// waits the time GitHub gave and spends no run (the M5 security review's F5). Past this the request ends `failed` as
/// [`RATE_LIMITED_REASON`], still without spending a run, and a retry's first call waits for the last reset GitHub gave.
pub const RATE_LIMITED_FOR_MS: i64 = 24 * 60 * 60 * 1000;
/// The reason a request ends with once it has been rate-limited for [`RATE_LIMITED_FOR_MS`].
pub const RATE_LIMITED_REASON: &str = "provider_rate_limited";

/// Whether a run GitHub rate-limited waits, given when the request was first limited (`limited_since`, or `None` if
/// this is the first). Bounded by elapsed time, not by how many limits came, so short waits can't end it early.
pub fn rate_limited_run_waits(limited_since: Option<i64>, now: i64) -> bool {
    limited_since.is_none_or(|since| now.saturating_sub(since) < RATE_LIMITED_FOR_MS)
}

/// The wait before setup reads a repository it just created again, when GitHub answered that it isn't there. A new
/// repository can take a moment to show by its ID, so setup never fails on that alone.
pub const SETUP_GONE_WAIT_MS: i64 = 60 * 1000;
/// How many such waits in a row before the run fails as `read_back_failed`, never `repository_gone`.
pub const SETUP_GONE_WAITS: i64 = 10;

/// How often a linked repository's protections and settings are read back when nothing else reads them (ADR 0009's
/// "on a schedule", and the M5 security review's F8): a day after the last read that found them exactly right.
/// Proposed. A merge reads them too, before it's asked for.
pub const READINESS_INTERVAL_MS: i64 = 24 * 60 * 60 * 1000;
/// After a scheduled read that couldn't be made, or found nothing definite, the next waits this long.
pub const READINESS_RETRY_MS: i64 = 60 * 60 * 1000;

/// When a ready link is next due its scheduled read-back: [`READINESS_INTERVAL_MS`] after it was last found exactly
/// right, and never sooner than [`READINESS_RETRY_MS`] after the last scheduled attempt, whatever came of it. A
/// repository seen gone (`gone_seen_at`) is looked at again [`GONE_CONFIRM_MS`] later, and never sooner than that after
/// the last attempt, so a second look that can't be made doesn't bring the alarm straight back.
pub fn readiness_due_at(
    verified_at: i64,
    last_attempt_at: Option<i64>,
    gone_seen_at: Option<i64>,
) -> i64 {
    let after_last = |wait: i64| last_attempt_at.map_or(i64::MIN, |at| at.saturating_add(wait));
    match gone_seen_at {
        Some(seen) => seen
            .saturating_add(GONE_CONFIRM_MS)
            .max(after_last(GONE_CONFIRM_MS)),
        None => verified_at
            .saturating_add(READINESS_INTERVAL_MS)
            .max(after_last(READINESS_RETRY_MS)),
    }
}

/// **Proposed:** how often a repository's rules are read back while an agent holds an unexpired token for it. A mint
/// reads them first, but a token lives an hour, so a rule removed after the mint would otherwise stay unseen until the
/// next mint or the daily read. This bounds that to about one interval.
pub const HELD_TOKEN_READ_MS: i64 = 10 * 60 * 1000;
/// The most of those reads a room makes in an hour, whatever else happens: each is up to 12 calls on the provisioning
/// App's installation, whose hourly budget the whole organization shares.
pub const HELD_TOKEN_READS_PER_HOUR: usize = 6;
const HELD_TOKEN_READ_WINDOW_MS: i64 = 60 * 60 * 1000;

/// When a room's repository is next due a read of its rules because an agent holds a token for it, or `None` when no
/// unexpired token is held, so nothing is read.
///
/// - `latest_mint`: when the newest held token was minted. A mint reads the rules back first, or reuses a read from
///   up to [`READ_BACK_REUSE_MS`](crate::repo_access::READ_BACK_REUSE_MS) before it, so that counts as a read made that
///   long before the mint.
/// - `last_found_right`: when a read last found the link exactly right.
/// - `attempts`: when this job's reads were made, whatever came of them. Only those within the last hour count.
///
/// Due [`HELD_TOKEN_READ_MS`] after the latest of the three, so a read that couldn't be made is retried an interval on,
/// as the daily read's are. Never while [`HELD_TOKEN_READS_PER_HOUR`] attempts are already in the hour: then not before
/// the oldest that counts against it is an hour old.
pub fn held_token_read_due_at(
    latest_mint: Option<i64>,
    last_found_right: i64,
    attempts: &[i64],
    now: i64,
) -> Option<i64> {
    let latest_mint = latest_mint?;
    let window_start = now.saturating_sub(HELD_TOKEN_READ_WINDOW_MS);
    let mut recent: Vec<i64> = attempts
        .iter()
        .copied()
        .filter(|at| *at > window_start)
        .collect();
    recent.sort_unstable();
    let last = recent
        .last()
        .copied()
        .unwrap_or(i64::MIN)
        .max(latest_mint.saturating_sub(crate::repo_access::READ_BACK_REUSE_MS))
        .max(last_found_right);
    let due = last.saturating_add(HELD_TOKEN_READ_MS);
    // With the hour's cap used up, the oldest attempt that keeps it full must age out first.
    let cap_frees = recent
        .len()
        .checked_sub(HELD_TOKEN_READS_PER_HOUR)
        .and_then(|over| recent.get(over))
        .map(|oldest| oldest.saturating_add(HELD_TOKEN_READ_WINDOW_MS));
    Some(cap_frees.map_or(due, |frees| due.max(frees)))
}

/// The wait before a retry is taken: a minute after the first run, doubling, up to an hour.
pub const RETRY_WAIT_MIN_MS: i64 = 60 * 1000;
pub const RETRY_WAIT_MAX_MS: i64 = 60 * 60 * 1000;
/// When the job itself can't finish, the alarm comes back for it after 5 seconds, doubling, up to 5 minutes.
pub const JOB_BACKOFF_MIN_MS: i64 = 5 * 1000;
pub const JOB_BACKOFF_MAX_MS: i64 = 5 * 60 * 1000;

/// Names nobody may ask for in an organization every room shares: ones that would read as Podster's own, or as the
/// organization's own pages. Proposed, and listed in the M5 plan.
pub const RESERVED_NAMES: [&str; 12] = [
    "podster",
    "podsterdev",
    "security",
    "admin",
    "api",
    "www",
    "docs",
    "status",
    "support",
    "billing",
    "legal",
    "abuse",
];
/// A name starting with this would read as one of Podster's own repositories.
pub const RESERVED_PREFIX: &str = "podster-";

/// Whether a name is held back, whatever its case. A name starting with a dot is too, though `valid_repo_name` already
/// refuses those.
pub fn reserved_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with('.')
        || lower.starts_with(RESERVED_PREFIX)
        || RESERVED_NAMES.contains(&lower.as_str())
}

/// How long after run number `runs` ended a retry must wait.
pub fn retry_wait_ms(runs: i64) -> i64 {
    let doublings = (runs - 1).clamp(0, 16) as u32;
    RETRY_WAIT_MIN_MS
        .checked_shl(doublings)
        .map_or(RETRY_WAIT_MAX_MS, |wait| {
            wait.clamp(RETRY_WAIT_MIN_MS, RETRY_WAIT_MAX_MS)
        })
}

/// Why a retry isn't taken yet, or any more.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RetryHeld {
    /// `retry_limit_reached`: setup has run as often as it may.
    LimitReached,
    /// `retry_too_soon`: the wait since the last run isn't over.
    TooSoon,
}

impl RetryHeld {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            RetryHeld::LimitReached => "retry_limit_reached",
            RetryHeld::TooSoon => "retry_too_soon",
        }
    }
}

/// Whether a retry may be taken now: `runs` is how often setup has run, and `retry_after` when the last run said the
/// next may start. The limit is checked first, since no wait ends it.
pub fn retry_allowed(runs: i64, retry_after: Option<i64>, now: i64) -> Result<(), RetryHeld> {
    if runs >= MAX_SETUP_RUNS {
        Err(RetryHeld::LimitReached)
    } else if retry_after.is_some_and(|after| now < after) {
        Err(RetryHeld::TooSoon)
    } else {
        Ok(())
    }
}

/// How long the alarm stays away after the job failed to finish `failures` times in a row.
pub fn job_backoff_ms(failures: u32) -> i64 {
    JOB_BACKOFF_MIN_MS
        .checked_shl(failures.saturating_sub(1).min(16))
        .map_or(JOB_BACKOFF_MAX_MS, |wait| {
            wait.clamp(JOB_BACKOFF_MIN_MS, JOB_BACKOFF_MAX_MS)
        })
}

/// How a creation call ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Creation {
    /// The provider answered that it made the repository. Its ID is in the answer.
    Created,
    /// The provider refused the name as taken. Nothing was made by this call.
    NameTaken,
    /// The provider refused the call. Nothing was made by this call.
    Refused,
    /// The provider limited how fast Podster may call it (`crate::rate_limit`). Nothing was made by this call, and it
    /// says nothing about the request: the run isn't spent, and the same name is sent again after the wait.
    RateLimited,
    /// Nobody knows: no answer, a server error, or an answer that can't be read. A repository may exist.
    Unknown,
}

/// Reads a creation call's outcome from its HTTP status, if one came back. `name_error` says the provider's answer blamed
/// the name, `has_id` that a created answer carried a repository ID, and `rate_limited` that the answer was a rate limit
/// by `crate::rate_limit::rate_limit_wait_ms`, which comes before the status: a limit is a `403` or `429` too.
pub fn classify_creation(
    status: Option<u16>,
    name_error: bool,
    has_id: bool,
    rate_limited: bool,
) -> Creation {
    match status {
        Some(403 | 429) if rate_limited => Creation::RateLimited,
        Some(201) if has_id => Creation::Created,
        Some(422) if name_error => Creation::NameTaken,
        // A client error says the call was understood and refused, so nothing was made.
        Some(400..=499) => Creation::Refused,
        _ => Creation::Unknown,
    }
}

/// The permissions provisioning asks for on each of its tokens, and the only ones it accepts back: the provisioning
/// App's own, Administration to write and Metadata to read (ADR 0009). Asking names them, so a later change to the
/// App's permissions can't widen these tokens unseen (the M5 security review's F4).
pub const PROVISIONING_PERMISSIONS: [(&str, &str); 2] =
    [("administration", "write"), ("metadata", "read")];
/// The one token provisioning asks for across the whole installation besides the creation call's: Metadata to read and
/// nothing else, to ask whether a repository a narrowed token couldn't be minted for is there at all.
pub const PRESENCE_PERMISSIONS: [(&str, &str); 1] = [("metadata", "read")];
/// GitHub's installation tokens expire one hour after they're made. A minute more allows for clocks.
pub const TOKEN_LIFE_MAX_MS: i64 = 61 * 60 * 1000;

/// Whether a token provisioning was given is the one it asked for, before it's used: exactly
/// [`PROVISIONING_PERMISSIONS`], expiring within [`TOKEN_LIFE_MAX_MS`] and not already, and, when it was narrowed to
/// one repository, reaching that repository and no other. The creation token can't be narrowed, since its repository
/// doesn't exist yet, so `narrowed_to` is `None` and the answer's repositories aren't judged.
pub fn provisioning_token_matches(
    narrowed_to: Option<i64>,
    answer_repo_ids: &[i64],
    answer_permissions: &[(&str, &str)],
    expires_at: Option<i64>,
    now: i64,
) -> bool {
    token_answer_matches(
        narrowed_to,
        answer_repo_ids,
        answer_permissions,
        &PROVISIONING_PERMISSIONS,
        expires_at,
        now,
    )
}

/// The same check, for a token that asked for `asked`.
pub fn token_answer_matches(
    narrowed_to: Option<i64>,
    answer_repo_ids: &[i64],
    answer_permissions: &[(&str, &str)],
    asked: &[(&str, &str)],
    expires_at: Option<i64>,
    now: i64,
) -> bool {
    let scoped = narrowed_to.is_none_or(|repo_id| answer_repo_ids == [repo_id]);
    let exact = answer_permissions.len() == asked.len()
        && asked.iter().all(|pair| answer_permissions.contains(pair));
    let fresh = expires_at.is_some_and(|at| at > now && at <= now + TOKEN_LIFE_MAX_MS);
    scoped && exact && fresh
}

/// The name a retry sends: the chosen name with a suffix the server generated, kept within the limit. `None` if the suffix
/// isn't exactly the hex digits expected, or the result isn't a name a repository may have.
pub fn retry_name(chosen: &str, suffix: &str) -> Option<String> {
    let hex = suffix.len() == RETRY_SUFFIX_DIGITS
        && suffix
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    if !hex {
        return None;
    }
    let room = crate::repositories::MAX_REPO_NAME_BYTES - RETRY_SUFFIX_DIGITS - 1;
    let stem: String = chosen.chars().take(room).collect();
    let name = format!("{}-{suffix}", stem.trim_end_matches('-'));
    crate::repositories::valid_repo_name(&name).then_some(name)
}

/// What Podster expects of a repository it made.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Expected<'a> {
    /// The repository ID from the creation answer.
    pub repo_id: i64,
    /// The configured organization's ID.
    pub org_id: i64,
    /// The merge App's ID: the one bypass actor of the update ruleset, and the only source of the required status.
    pub merge_app_id: i64,
    pub public: bool,
    /// A working copy of a person's own repository (issue 741), not a repository Podster made. Its settings are set by
    /// setup rather than at creation, nothing is committed to it, and its rulesets differ: no review ruleset, since nothing
    /// reviewed ever lands on its default branch, which only mirrors the person's repository and which the update ruleset
    /// keeps to the merge App alone; and a ruleset on [`PR_BRANCHES_REF`]. False for every managed repository.
    pub upstream: bool,
    /// A separate Release branch both rulesets cover beside the default branch (issue 835, slice R4;
    /// `docs/spec/RELEASE-BRANCHES.md` 3.4 and spike R1): then the review ruleset covers both, and the update ruleset
    /// covers both with `creation`, `deletion` and `update`, still bypassed by the merge App alone. `None` for the default
    /// branch alone, and always for a working copy. A name the room holds, never one read from GitHub.
    pub release_branch: Option<&'a str>,
    /// While the rulesets are being moved from one coverage to another, the coverage they may still have: each ruleset
    /// must read back as exactly one of the two. `None` when no move is under way.
    pub release_branch_before: Option<Option<&'a str>>,
    /// The link's three F-6 rulesets (`podster-branches`, `podster-tasks`, `podster-tags`) are still being added to a link
    /// set up before them: its `branch_rules_at` is still unset. Then readiness doesn't need them, [`missing_steps`] plans
    /// only their creation and only while everything else reads ready, and one that is present is still judged exactly.
    /// False at setup and once all three have read back exactly, after which a missing one is judged as any other.
    pub backfill: bool,
}

impl<'a> Expected<'a> {
    /// The coverages a ruleset may read back as: the one expected, and the one a move under way started from.
    fn coverages(&self) -> impl Iterator<Item = Option<&'a str>> {
        std::iter::once(self.release_branch).chain(self.release_branch_before)
    }
}

/// A Release branch as a ruleset's condition names it.
pub fn release_branch_ref(branch: &str) -> String {
    format!("refs/heads/{branch}")
}

/// Whether a ruleset's `include` is exactly the default branch and, if one is named, the Release branch, in any order.
fn includes_exactly(include: &[String], release_branch: Option<&str>) -> bool {
    let wanted: Vec<String> = std::iter::once(DEFAULT_BRANCH_REF.to_string())
        .chain(release_branch.map(release_branch_ref))
        .collect();
    include.len() == wanted.len() && wanted.iter().all(|want| include.contains(want))
}

/// The update ruleset's rule types for a coverage, sorted: `update` alone on the default branch, and `creation`,
/// `deletion` and `update` once it covers a Release branch too (spike R1: without `deletion` an agent's token could delete
/// the branch).
fn update_rules(release_branch: Option<&str>) -> &'static [&'static str] {
    match release_branch {
        None => &["update"],
        Some(_) => &["creation", "deletion", "update"],
    }
}

/// One actor on a ruleset's bypass list, as read back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Bypass {
    pub actor_id: Option<i64>,
    pub actor_type: String,
    pub mode: String,
}

/// One ruleset, as read back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ruleset {
    /// The provider's ID for it, if the answer carried one. Only a working copy's review ruleset is ever asked for by it,
    /// to remove it ([`SetupStep::RemoveReviewRuleset`]).
    pub id: Option<i64>,
    /// Its name, as read back. Judged only for a working copy's review ruleset, before it is removed.
    pub name: String,
    pub enforcement: String,
    pub target: String,
    pub include: Vec<String>,
    pub exclude: Vec<String>,
    /// The type of each rule in it.
    pub rule_types: Vec<String>,
    /// Each parameter of each rule, as read back: the rule's type, the parameter's name and its value. A rule sent with no
    /// parameters may read back with none. Judged by [`parameters_as_set`]: nothing missing, nothing different, nothing
    /// extra, so a rule loosened by a parameter (an `update` rule that allows fetch-and-merge, say) is never ready.
    pub rule_parameters: Vec<(String, String, RuleParameter)>,
    /// Each required status: its context, and the App that must set it.
    pub required_statuses: Vec<(String, Option<i64>)>,
    /// `None` if the answer carried no bypass list, which is how a token that can't see it reads.
    pub bypass: Option<Vec<Bypass>>,
}

/// One rule parameter's value as read back, in the few shapes Podster's rules use. Anything else (text, a list of anything
/// but text, a number that isn't a whole one) is [`RuleParameter::Other`], which never matches what Podster set.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuleParameter {
    Bool(bool),
    Int(i64),
    Texts(Vec<String>),
    /// An object's fields, sorted by name, as `pull_request.dismissal_restriction` reads back.
    Fields(Vec<(String, RuleParameter)>),
    Other,
}

/// What a rule parameter must be for a ruleset to read back as setup made it.
enum Wanted {
    /// Podster sends it, and GitHub documents it as always there: it must read back, with exactly this value.
    Sent(RuleParameter),
    /// GitHub may carry it whether or not it was sent: absent, or exactly GitHub's own default, which is what setup left.
    Default(RuleParameter),
    /// `required_status_checks`' list, judged on its own through [`Ruleset::required_statuses`].
    StatusList,
}

/// GitHub's default for `allowed_merge_methods`: all three, in any order.
const ALL_MERGE_METHODS: [&str; 3] = ["merge", "rebase", "squash"];

/// What one parameter of a rule of `rule_type` must be (issue 741, EXISTING-REPO.md section 4: the read-back is ready
/// "only when exactly these hold"), or `None` for a parameter Podster never sets and GitHub doesn't default, which
/// therefore differs. The values are the ones `ruleset_body_for` and `pr_ruleset_body` in `apps/api/src/github.rs` send.
fn wanted(rule_type: &str, name: &str) -> Option<Wanted> {
    use RuleParameter::{Bool, Fields, Int, Texts};
    Some(match (rule_type, name) {
        ("pull_request", "required_approving_review_count") => Wanted::Sent(Int(0)),
        (
            "pull_request",
            "dismiss_stale_reviews_on_push"
            | "require_code_owner_review"
            | "require_last_push_approval"
            | "required_review_thread_resolution",
        ) => Wanted::Sent(Bool(false)),
        ("pull_request", "allowed_merge_methods") => Wanted::Default(Texts(
            ALL_MERGE_METHODS.iter().map(|m| (*m).to_string()).collect(),
        )),
        ("pull_request", "automatic_copilot_code_review_enabled") => Wanted::Default(Bool(false)),
        ("pull_request", "required_reviewers") => Wanted::Default(Texts(vec![])),
        // Both seen on podsterdev/hello-world's `podster-review` (ruleset 27664140), read back from GitHub on 2026-12-12,
        // though setup never sent them: GitHub's own defaults. Off, nobody is restricted from dismissing a review, which
        // no Podster rule relies on; on, unattributed changes need an extra approval, which only adds a requirement.
        ("pull_request", "dismissal_restriction") => Wanted::Default(Fields(vec![
            ("allowed_actors".to_string(), Texts(vec![])),
            ("enabled".to_string(), Bool(false)),
        ])),
        ("pull_request", "require_extra_approval_for_unattributed_changes") => {
            Wanted::Default(Bool(true))
        }
        ("required_status_checks", "strict_required_status_checks_policy") => {
            Wanted::Sent(Bool(false))
        }
        ("required_status_checks", "required_status_checks") => Wanted::StatusList,
        ("required_status_checks", "do_not_enforce_on_create") => Wanted::Default(Bool(false)),
        // Sent with no parameters; GitHub reads it back as `false`, or not at all. `true` would let anyone with push
        // access move the branch by fetch-and-merge from its upstream.
        ("update", "update_allows_fetch_and_merge") => Wanted::Default(Bool(false)),
        // `creation` and `deletion` have no parameters.
        _ => return None,
    })
}

/// Whether every rule's parameters are exactly what setup sent, or GitHub's default where setup sent none: each parameter
/// once, of a rule the ruleset has, wanted and with its value, and every parameter setup sends there. Fails closed: a
/// parameter Podster doesn't know differs.
fn parameters_as_set(ruleset: &Ruleset) -> bool {
    let mut seen: Vec<(&str, &str)> = vec![];
    for (rule_type, name, value) in &ruleset.rule_parameters {
        let key = (rule_type.as_str(), name.as_str());
        if seen.contains(&key) || !ruleset.rule_types.iter().any(|t| t == rule_type) {
            return false;
        }
        seen.push(key);
        let right = match wanted(rule_type, name) {
            None => false,
            Some(Wanted::StatusList) => true,
            Some(Wanted::Sent(want) | Wanted::Default(want)) => match (value, &want) {
                (RuleParameter::Texts(got), RuleParameter::Texts(want)) => {
                    let mut got: Vec<&str> = got.iter().map(String::as_str).collect();
                    got.sort_unstable();
                    let mut want: Vec<&str> = want.iter().map(String::as_str).collect();
                    want.sort_unstable();
                    got == want
                }
                _ => *value == want,
            },
        };
        if !right {
            return false;
        }
    }
    // Every parameter setup sends must have come back.
    ruleset.rule_types.iter().all(|rule_type| {
        SENT.iter()
            .filter(|(t, _)| t == rule_type)
            .all(|(t, name)| seen.contains(&(*t, *name)))
    })
}

/// The parameters setup sends, each of which must read back ([`Wanted::Sent`]).
const SENT: [(&str, &str); 6] = [
    ("pull_request", "required_approving_review_count"),
    ("pull_request", "dismiss_stale_reviews_on_push"),
    ("pull_request", "require_code_owner_review"),
    ("pull_request", "require_last_push_approval"),
    ("pull_request", "required_review_thread_resolution"),
    (
        "required_status_checks",
        "strict_required_status_checks_policy",
    ),
];

/// The repository's own settings that bear on what strangers and agents can do, as read back. Podster asks for every
/// one of these off at creation (the M5 security review's F7 and F8). A public repository can't forbid forks: GitHub
/// lets anyone fork a public repository whatever its settings, so forking isn't read or judged here.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RepoSettings {
    pub has_issues: bool,
    pub has_wiki: bool,
    pub has_projects: bool,
    pub has_discussions: bool,
    /// `None` when the answer didn't carry it. GitHub documents that merge settings show only to a token that can read
    /// and write contents, which provisioning's can't, so its absence is no difference. A value that's there is judged.
    pub allow_auto_merge: Option<bool>,
    /// The same.
    pub delete_branch_on_merge: Option<bool>,
}

impl RepoSettings {
    /// What Podster asks for at creation: issues, wiki, projects and discussions off, auto-merge off, and branches
    /// kept after a merge, which is GitHub's default and needs no organization owner to set.
    pub const EXPECTED: RepoSettings = RepoSettings {
        has_issues: false,
        has_wiki: false,
        has_projects: false,
        has_discussions: false,
        allow_auto_merge: Some(false),
        delete_branch_on_merge: Some(false),
    };

    fn as_expected(self) -> bool {
        let e = RepoSettings::EXPECTED;
        self.has_issues == e.has_issues
            && self.has_wiki == e.has_wiki
            && self.has_projects == e.has_projects
            && self.has_discussions == e.has_discussions
            && self
                .allow_auto_merge
                .is_none_or(|v| Some(v) == e.allow_auto_merge)
            && self
                .delete_branch_on_merge
                .is_none_or(|v| Some(v) == e.delete_branch_on_merge)
    }
}

/// The repository's default permissions for a workflow's token, as read back. Actions are off, so no workflow runs, but
/// a repository whose Actions are switched back on mustn't start with workflows that can write or approve.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkflowPermissions {
    /// GitHub's `default_workflow_permissions`: `read` or `write`.
    pub default: String,
    pub can_approve_pull_request_reviews: bool,
}

impl WorkflowPermissions {
    fn as_expected(&self) -> bool {
        self.default == "read" && !self.can_approve_pull_request_reviews
    }
}

/// Everything read back about a repository.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Observed {
    /// False when the read showed, definitely, that the repository isn't there ([`repository_gone`]). Nothing else read
    /// then means anything.
    pub present: bool,
    pub repo_id: i64,
    pub owner_id: i64,
    pub private: bool,
    pub archived: bool,
    pub default_branch_has_commit: bool,
    /// `None` if the setting couldn't be read.
    pub actions_enabled: Option<bool>,
    pub settings: RepoSettings,
    pub workflow: WorkflowPermissions,
    pub rulesets: Vec<Ruleset>,
    /// The provider listed more than [`MAX_RULESETS_READ`] rulesets, so some weren't read. Never cut off and judged on
    /// the rest: an unread ruleset reads as one Podster didn't make (ruling 130).
    pub rulesets_unread: bool,
}

/// Why a repository isn't ready. Each is a reason code the room's people see.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotReady {
    /// The repository isn't there any more: deleted, or out of the installation's reach (see [`repository_gone`]).
    RepositoryGone,
    WrongRepository,
    WrongOwner,
    VisibilityDiffers,
    Archived,
    NoInitialCommit,
    ActionsEnabled,
    ActionsUnreadable,
    RulesetMissing,
    RulesetInactive,
    RulesetDiffers,
    BypassDiffers,
    UnexpectedRuleset,
    /// Issues, wiki, projects, discussions, auto-merge or branch deletion differ from what creation asked for.
    SettingsDiffer,
    /// Workflows' default token can write, or approve pull requests.
    WorkflowPermissionsDiffer,
}

impl NotReady {
    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            NotReady::RepositoryGone => "repository_gone",
            NotReady::WrongRepository => "wrong_repository",
            NotReady::WrongOwner => "wrong_owner",
            NotReady::VisibilityDiffers => "visibility_differs",
            NotReady::Archived => "archived",
            NotReady::NoInitialCommit => "no_initial_commit",
            NotReady::ActionsEnabled => "actions_enabled",
            NotReady::ActionsUnreadable => "actions_unreadable",
            NotReady::RulesetMissing => "ruleset_missing",
            NotReady::RulesetInactive => "ruleset_inactive",
            NotReady::RulesetDiffers => "ruleset_differs",
            NotReady::BypassDiffers => "bypass_differs",
            NotReady::UnexpectedRuleset => "unexpected_ruleset",
            NotReady::SettingsDiffer => "settings_differ",
            NotReady::WorkflowPermissionsDiffer => "workflow_permissions_differ",
        }
    }
}

/// Where the default ignore file goes in a new repository: the top of its default branch.
pub const DEFAULT_IGNORE_PATH: &str = ".gitignore";

/// The commit message of the one commit that adds [`DEFAULT_IGNORE_PATH`].
pub const DEFAULT_IGNORE_MESSAGE: &str = "Add Podster's default .gitignore";

/// The lines a new managed repository's `.gitignore` starts with (the architect's ruling of 2026-11-21): the same list,
/// in the same order, as Runner's `WORK_TREE_DEFAULT_IGNORE` in `apps/runner/src/core/repository.ts`, which keeps them
/// out of every commit whatever the repository holds. This makes the list visible and editable in new repositories. It
/// is fixed here, in code, and never comes from a task, a message or anything an agent sent.
pub const DEFAULT_IGNORE: &[&str] = &[
    "node_modules/",
    ".venv/",
    "__pycache__/",
    ".pytest_cache/",
    ".npm-cache/",
    ".npm/",
    "**/.yarn/cache/",
    ".pnpm-store/",
    ".cache/",
    "/target/",
    "/.wrangler/",
    "/.tmp/",
    ".DS_Store",
    ".env",
    ".env.*",
    "!.env.example",
    "!.env.sample",
    "!.env.template",
];

/// The whole file [`DEFAULT_IGNORE_PATH`] is created with: [`DEFAULT_IGNORE`], one line each, ending in a newline.
pub fn default_ignore_file() -> String {
    DEFAULT_IGNORE
        .iter()
        .map(|line| format!("{line}\n"))
        .collect()
}

/// Something setup may add to a repository Podster made. Setup only ever adds what's missing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SetupStep {
    /// The default `.gitignore` ([`default_ignore_file`]) on the default branch, if no file is at that path yet. Only
    /// for a repository with no ruleset yet: once the rules are on, nothing commits straight to the default branch, and a
    /// repository someone already set up keeps whatever it has. The merge App writes it, as the one server-held App with
    /// Contents write; the provisioning App has none. Never part of readiness: the file is the room's to edit or remove.
    SeedDefaultIgnore,
    DisableActions,
    /// Workflows' default token reads only, and can't approve pull requests.
    RestrictWorkflowPermissions,
    /// A pull request and the required status from the merge App, with no bypass actor. Never for [`Expected::upstream`].
    CreateReviewRuleset,
    /// No update of the default branch, with the merge App as the only bypass actor.
    CreateUpdateRuleset,
    /// A working copy's settings, as [`RepoSettings::EXPECTED`]: a fork takes GitHub's defaults and the upstream's, not
    /// what a creation call asks for, so setup sets them once. Only for [`Expected::upstream`]: a managed repository's
    /// settings are set at creation, and one that differs is refused, never edited.
    ApplySettings,
    /// No creation, update or deletion of [`PR_BRANCHES_REF`], with the merge App as the only bypass actor. Only for
    /// [`Expected::upstream`].
    CreatePrRuleset,
    /// Removes the review ruleset, by its ID, from a working copy set up before 2026-12-02, which carried one exactly as a
    /// managed repository's. It had no bypass actor, so it refused the merge App's `merge-upstream` on the default branch
    /// (E10's finding on staging). Only for [`Expected::upstream`], only for a review ruleset exactly as setup made it, and
    /// always the last step, after the update ruleset that keeps the default branch to the merge App is in place. The one
    /// rule setup ever removes: a review ruleset that differs is still refused, never repaired.
    RemoveReviewRuleset(i64),
    /// `podster-branches` (F-6): no creation, update, deletion or force-push of any branch outside
    /// [`TASK_BRANCHES_REF`], with the merge App as the only bypass actor. On every repository.
    CreateBranchesRuleset,
    /// `podster-tasks` (F-6): no force-push or deletion of a task branch, with the merge App as the only bypass actor.
    CreateTasksRuleset,
    /// `podster-tags` (F-6): no creation, update or deletion of any tag, with no bypass actor at all.
    CreateTagsRuleset,
}

impl SetupStep {
    /// One of the three F-6 rulesets' creations: the only steps a backfill ([`Expected::backfill`]) ever takes.
    pub fn is_branch_rule(self) -> bool {
        matches!(
            self,
            SetupStep::CreateBranchesRuleset
                | SetupStep::CreateTasksRuleset
                | SetupStep::CreateTagsRuleset
        )
    }
}

#[derive(PartialEq, Eq)]
enum Kind {
    Review,
    Update,
    PrBranches,
    /// `podster-branches`.
    Branches,
    /// `podster-tasks`.
    Tasks,
    /// `podster-tags`.
    Tags,
}

fn sorted_types(ruleset: &Ruleset) -> Vec<&str> {
    let mut types: Vec<&str> = ruleset.rule_types.iter().map(String::as_str).collect();
    types.sort_unstable();
    types
}

/// Which of Podster's rulesets this one reads as. On a managed repository, `creation`, `deletion` and `update` are an
/// update ruleset extended to a Release branch only when it is named [`UPDATE_RULESET_NAME`] and covers the default
/// branch (spike R1's third difference); otherwise they are a working copy's `podster/pr/*` ruleset, which a managed
/// repository never has. The same three rules on a `tag` target are `podster-tags`, whatever its name.
fn kind(ruleset: &Ruleset, expected: &Expected) -> Option<Kind> {
    match sorted_types(ruleset).as_slice() {
        ["creation", "deletion", "update"] if ruleset.target == "tag" => Some(Kind::Tags),
        ["creation", "deletion", "non_fast_forward", "update"] => Some(Kind::Branches),
        ["deletion", "non_fast_forward"] => Some(Kind::Tasks),
        ["pull_request", "required_status_checks"] => Some(Kind::Review),
        ["update"] => Some(Kind::Update),
        ["creation", "deletion", "update"]
            if !expected.upstream
                && ruleset.name == UPDATE_RULESET_NAME
                && ruleset.include.iter().any(|r| r == DEFAULT_BRANCH_REF) =>
        {
            Some(Kind::Update)
        }
        ["creation", "deletion", "update"] => Some(Kind::PrBranches),
        _ => None,
    }
}

/// Whether a ruleset of a kind covers exactly the branches of this coverage, with the rules that coverage needs.
fn covers(ruleset: &Ruleset, kind: &Kind, release_branch: Option<&str>) -> bool {
    let only = |wanted: &str| {
        ruleset.include.len() == 1 && ruleset.include.first().map(String::as_str) == Some(wanted)
    };
    match kind {
        // The F-6 three cover what they cover whatever the room's Release branch: `~ALL` takes it in.
        Kind::Branches | Kind::Tags => only(ALL_REFS),
        Kind::Tasks => only(TASK_BRANCHES_REF),
        Kind::PrBranches => {
            ruleset.include.len() == 1
                && ruleset.include.first().map(String::as_str) == Some(PR_BRANCHES_REF)
        }
        Kind::Review => includes_exactly(&ruleset.include, release_branch),
        Kind::Update => {
            includes_exactly(&ruleset.include, release_branch)
                && sorted_types(ruleset).as_slice() == update_rules(release_branch)
        }
    }
}

/// The target a ruleset of a kind has: `tag` for `podster-tags`, `branch` for every other.
fn target_of(kind: &Kind) -> &'static str {
    match kind {
        Kind::Tags => "tag",
        _ => "branch",
    }
}

/// Whether a ruleset's `exclude` is exactly what its kind's has: `podster-branches` leaves out the task branches, and
/// every other ruleset leaves out nothing.
fn excludes_exactly(ruleset: &Ruleset, kind: &Kind) -> bool {
    match kind {
        Kind::Branches => {
            ruleset.exclude.len() == 1
                && ruleset.exclude.first().map(String::as_str) == Some(TASK_BRANCHES_REF)
        }
        _ => ruleset.exclude.is_empty(),
    }
}

/// Whether one of Podster's rulesets is exactly as it must be.
fn check_ruleset(ruleset: &Ruleset, kind: &Kind, expected: &Expected) -> Result<(), NotReady> {
    if ruleset.enforcement != "active" {
        return Err(NotReady::RulesetInactive);
    }
    // A working copy covers no Release branch: its rulesets are judged on the default branch alone.
    let covered = if expected.upstream {
        covers(ruleset, kind, None)
    } else {
        expected
            .coverages()
            .any(|coverage| covers(ruleset, kind, coverage))
    };
    if ruleset.target != target_of(kind)
        || !covered
        || !excludes_exactly(ruleset, kind)
        || !parameters_as_set(ruleset)
    {
        return Err(NotReady::RulesetDiffers);
    }
    // A list that can't be seen is a list that can't be vouched for.
    let bypass = ruleset.bypass.as_ref().ok_or(NotReady::BypassDiffers)?;
    match kind {
        Kind::Review => {
            let pinned = ruleset.required_statuses.len() == 1
                && ruleset.required_statuses.first()
                    == Some(&(STATUS_CONTEXT.to_string(), Some(expected.merge_app_id)));
            if !pinned {
                return Err(NotReady::RulesetDiffers);
            }
            if !bypass.is_empty() {
                return Err(NotReady::BypassDiffers);
            }
        }
        // Nobody makes tags (ruling 130 question 1): not the merge App, not an organization owner.
        Kind::Tags => {
            if !bypass.is_empty() {
                return Err(NotReady::BypassDiffers);
            }
        }
        Kind::Update | Kind::PrBranches | Kind::Branches | Kind::Tasks => {
            let only_merge_app = bypass.len() == 1
                && bypass.first().is_some_and(|actor| {
                    actor.actor_id == Some(expected.merge_app_id)
                        && actor.actor_type == "Integration"
                        && actor.mode == "always"
                });
            if !only_merge_app {
                return Err(NotReady::BypassDiffers);
            }
        }
    }
    Ok(())
}

/// Whether an answer says, definitely, that the repository is gone (the lead's ruling of 2026-11-11 on takedowns).
///
/// GitHub's "Get a repository" documents `404` for a repository that doesn't exist or that the token can't see, and
/// `301` for one that moved, which isn't this. A repository deleted on GitHub answers `404` by its ID. Only a `404` to a
/// token that was minted successfully just before, for Podster's own installation, is definite: then the key, the
/// installation and the rate limit were all fine a moment ago, and the installation no longer reaches the repository,
/// whether it was deleted or taken out of the installation by hand. Anything else (no token, a refusal, a limit, a
/// server's error) says nothing about the repository and still waits.
pub fn repository_gone(token_minted: bool, status: u16) -> bool {
    token_minted && status == 404
}

/// How long after a repository was first seen gone a second look must come before the link is degraded.
pub const GONE_CONFIRM_MS: i64 = 60 * 1000;

/// What one more "gone" answer means, given when the repository was first seen gone since it last read back right.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GoneLook {
    /// The first: record when, and wait. Nothing changes yet.
    FirstSeen,
    /// Seen before, less than [`GONE_CONFIRM_MS`] ago: wait for a later look.
    TooSoon,
    /// Seen again a minute or more after the first, with no read that found it in between: it's gone.
    Confirmed,
}

/// A first sighting older than this is no sighting: one `404`, then a long stretch with nothing read, then one more
/// never adds up to "gone". Proposed.
pub const GONE_SIGHTING_MAX_AGE_MS: i64 = 60 * 60 * 1000;

/// Two definite answers at least [`GONE_CONFIRM_MS`] apart, and within [`GONE_SIGHTING_MAX_AGE_MS`] of each other,
/// make a repository gone (ruled by the architect, 2026-11-11). The caller clears the first sighting on any other
/// outcome of a later look, so the confirming look either degrades or clears it.
pub fn gone_look(first_seen_at: Option<i64>, now: i64) -> GoneLook {
    match first_seen_at {
        None => GoneLook::FirstSeen,
        Some(at) if now.saturating_sub(at) > GONE_SIGHTING_MAX_AGE_MS => GoneLook::FirstSeen,
        Some(at) if now.saturating_sub(at) < GONE_CONFIRM_MS => GoneLook::TooSoon,
        Some(_) => GoneLook::Confirmed,
    }
}

/// What the provisioning App's own installation was read as, asked before a repository's "gone" counts (decided by the
/// architect on 2026-11-14, for the owner to review). A GitHub incident, or the installation suspended or removed, would
/// otherwise read as every repository gone at once, and retire every app's address.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallationRead {
    /// It answered, as itself, and isn't suspended.
    Healthy,
    /// It answered, as itself, suspended.
    Suspended,
    /// GitHub says there's no such installation.
    Removed,
    /// Anything else: no answer, a limit, a server's error, or an answer of another shape.
    Unreadable,
}

impl InstallationRead {
    /// The code an operator's finding carries.
    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            InstallationRead::Healthy => "installation_healthy",
            InstallationRead::Suspended => "installation_suspended",
            InstallationRead::Removed => "installation_removed",
            InstallationRead::Unreadable => "installation_unreadable",
        }
    }
}

/// Reads GitHub's answer to "Get an installation for the authenticated app", by the App's own JWT. `status` is `None`
/// when there was no answer. `id_matches` is whether the body named the installation asked about, and `suspended`
/// whether its `suspended_at` was null (`Some(false)`), a value (`Some(true)`), or missing or of another type (`None`).
/// Only a `200` naming this installation with `suspended_at` present is read at all; a `404` is the installation gone.
/// Everything else is unreadable, never healthy.
pub fn installation_read(
    status: Option<u16>,
    id_matches: bool,
    suspended: Option<bool>,
) -> InstallationRead {
    match (status, id_matches, suspended) {
        (Some(200), true, Some(false)) => InstallationRead::Healthy,
        (Some(200), true, Some(true)) => InstallationRead::Suspended,
        (Some(404), _, _) => InstallationRead::Removed,
        _ => InstallationRead::Unreadable,
    }
}

/// Whether a "gone" answer about one repository may count toward [`gone_look`]: only while the installation itself was
/// just read healthy. Otherwise "gone" is undecided, as a read that couldn't be made is, and nothing is degraded or
/// unpublished on it.
pub fn gone_may_count(installation: InstallationRead) -> bool {
    matches!(installation, InstallationRead::Healthy)
}

/// The read-back of a repository [`repository_gone`] says isn't there: nothing in it but its ID.
pub fn gone(repo_id: i64) -> Observed {
    Observed {
        present: false,
        repo_id,
        owner_id: 0,
        private: false,
        archived: false,
        default_branch_has_commit: false,
        actions_enabled: None,
        settings: RepoSettings::EXPECTED,
        workflow: WorkflowPermissions {
            default: String::new(),
            can_approve_pull_request_reviews: false,
        },
        rulesets: vec![],
        rulesets_unread: false,
    }
}

/// What setup still has to add, or why this repository can't be made ready. Anything present and wrong is a refusal:
/// setup never edits or removes a rule, so a rule someone changed is seen and not papered over.
///
/// For a backfill ([`Expected::backfill`]) it is additive only: the three F-6 rulesets' creations that are still missing,
/// and only when everything else reads ready, so a backfill never adds anything to a repository that isn't otherwise
/// exactly as setup left it, and never adds anything else.
pub fn missing_steps(expected: &Expected, observed: &Observed) -> Result<Vec<SetupStep>, NotReady> {
    let steps = all_steps(expected, observed)?;
    if !expected.backfill {
        return Ok(steps);
    }
    judge(expected, &steps)?;
    Ok(steps
        .into_iter()
        .filter(|step| step.is_branch_rule())
        .collect())
}

/// Every step a repository still needs, whatever the backfill.
fn all_steps(expected: &Expected, observed: &Observed) -> Result<Vec<SetupStep>, NotReady> {
    if !observed.present {
        return Err(NotReady::RepositoryGone);
    }
    if observed.repo_id != expected.repo_id {
        return Err(NotReady::WrongRepository);
    }
    if observed.owner_id != expected.org_id {
        return Err(NotReady::WrongOwner);
    }
    if observed.private == expected.public {
        return Err(NotReady::VisibilityDiffers);
    }
    if observed.archived {
        return Err(NotReady::Archived);
    }
    if !observed.default_branch_has_commit {
        return Err(NotReady::NoInitialCommit);
    }
    let mut steps = vec![];
    // Creation asked for these. One that differs was changed by someone with admin rights, or GitHub didn't take it,
    // and setup never edits a repository's settings to paper over either. A working copy wasn't made by a creation
    // call, so setup sets them on it, and the read-back judges them as for any other.
    if !observed.settings.as_expected() {
        if !expected.upstream {
            return Err(NotReady::SettingsDiffer);
        }
        steps.push(SetupStep::ApplySettings);
    }
    // First, while nothing guards the default branch yet: the rulesets below are what would refuse it. Never on a working
    // copy: its default branch is the person's code, kept a fast-forward of theirs.
    if observed.rulesets.is_empty() && !expected.upstream {
        steps.push(SetupStep::SeedDefaultIgnore);
    }
    match observed.actions_enabled {
        None => return Err(NotReady::ActionsUnreadable),
        Some(true) => steps.push(SetupStep::DisableActions),
        Some(false) => {}
    }
    // An organization's default may give workflows write. Setup narrows it, as it switches Actions off.
    if !observed.workflow.as_expected() {
        steps.push(SetupStep::RestrictWorkflowPermissions);
    }
    // Some ruleset wasn't read (ruling 130): one that can't be seen is one Podster can't vouch for.
    if observed.rulesets_unread {
        return Err(NotReady::UnexpectedRuleset);
    }
    let mut review = false;
    let mut update = false;
    let mut pr_branches = false;
    let mut branches = false;
    let mut tasks = false;
    let mut tags = false;
    let mut legacy_review = None;
    for ruleset in &observed.rulesets {
        let found = kind(ruleset, expected).ok_or(NotReady::UnexpectedRuleset)?;
        let seen = match found {
            // A working copy has none: its default branch takes nothing reviewed, and a review ruleset with no bypass actor
            // refuses the merge App's sync. One exactly as setup used to make it is removed; any other is refused.
            Kind::Review if expected.upstream => {
                if legacy_review.is_some() {
                    return Err(NotReady::UnexpectedRuleset);
                }
                check_ruleset(ruleset, &found, expected)?;
                if ruleset.name != REVIEW_RULESET_NAME {
                    return Err(NotReady::UnexpectedRuleset);
                }
                legacy_review = Some(ruleset.id.ok_or(NotReady::UnexpectedRuleset)?);
                continue;
            }
            Kind::Review => &mut review,
            Kind::Update => &mut update,
            // Only a working copy has one. On a managed repository it's one Podster didn't make.
            Kind::PrBranches if !expected.upstream => return Err(NotReady::UnexpectedRuleset),
            Kind::PrBranches => &mut pr_branches,
            Kind::Branches => &mut branches,
            Kind::Tasks => &mut tasks,
            Kind::Tags => &mut tags,
        };
        // A second ruleset of a kind is one Podster didn't make.
        if *seen {
            return Err(NotReady::UnexpectedRuleset);
        }
        *seen = true;
        check_ruleset(ruleset, &found, expected)?;
    }
    if !review && !expected.upstream {
        steps.push(SetupStep::CreateReviewRuleset);
    }
    if !update {
        steps.push(SetupStep::CreateUpdateRuleset);
    }
    if expected.upstream && !pr_branches {
        steps.push(SetupStep::CreatePrRuleset);
    }
    // F-6's three, on every repository, after the rulesets that guard the default branch.
    if !branches {
        steps.push(SetupStep::CreateBranchesRuleset);
    }
    if !tasks {
        steps.push(SetupStep::CreateTasksRuleset);
    }
    if !tags {
        steps.push(SetupStep::CreateTagsRuleset);
    }
    // Last, so the update ruleset is there first: the default branch is never left to anyone but the merge App.
    if let Some(id) = legacy_review {
        steps.push(SetupStep::RemoveReviewRuleset(id));
    }
    Ok(steps)
}

/// Whether what was read back is exactly what readiness needs. Nothing missing, nothing different, nothing extra.
///
/// During a backfill ([`Expected::backfill`]) the three F-6 rulesets may still be missing; one that is there is judged.
pub fn verify_ready(expected: &Expected, observed: &Observed) -> Result<(), NotReady> {
    judge(expected, &all_steps(expected, observed)?)
}

/// What the steps a repository still needs say about its readiness.
fn judge(expected: &Expected, steps: &[SetupStep]) -> Result<(), NotReady> {
    // The default ignore file isn't judged: a room may edit or remove it, and a repository with no rulesets is missing
    // them anyway.
    match steps.iter().find(|step| {
        **step != SetupStep::SeedDefaultIgnore && !(expected.backfill && step.is_branch_rule())
    }) {
        None => Ok(()),
        Some(SetupStep::SeedDefaultIgnore) => Ok(()),
        Some(SetupStep::DisableActions) => Err(NotReady::ActionsEnabled),
        Some(SetupStep::RestrictWorkflowPermissions) => Err(NotReady::WorkflowPermissionsDiffer),
        Some(SetupStep::ApplySettings) => Err(NotReady::SettingsDiffer),
        Some(
            SetupStep::CreateReviewRuleset
            | SetupStep::CreateUpdateRuleset
            | SetupStep::CreatePrRuleset
            | SetupStep::CreateBranchesRuleset
            | SetupStep::CreateTasksRuleset
            | SetupStep::CreateTagsRuleset,
        ) => Err(NotReady::RulesetMissing),
        Some(SetupStep::RemoveReviewRuleset(_)) => Err(NotReady::UnexpectedRuleset),
    }
}

/// The one repair a read-back may make before it is judged: a working copy whose only difference is a review ruleset
/// exactly as setup made it before 2026-12-02 has it removed, by its ID. `None` for anything else, which is judged as it
/// is. Never for a managed repository.
pub fn copy_review_repair(expected: &Expected, observed: &Observed) -> Option<i64> {
    if !expected.upstream {
        return None;
    }
    // During a backfill the F-6 three may still be missing beside it: the backfill adds them after the removal.
    let steps: Vec<SetupStep> = all_steps(expected, observed)
        .ok()?
        .into_iter()
        .filter(|step| !(expected.backfill && step.is_branch_rule()))
        .collect();
    match steps.as_slice() {
        [SetupStep::RemoveReviewRuleset(id)] => Some(*id),
        _ => None,
    }
}

/// One of the two rulesets to rewrite so it covers a Release branch (issue 835, slice R4), by the ID it read back under.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CoverEdit {
    pub ruleset_id: i64,
    /// The review ruleset, or else the update ruleset.
    pub review: bool,
}

/// The rewrites that move a managed repository's two rulesets to `expected.release_branch`, from what they may read back
/// as now: `expected.release_branch_before` while a move is under way, else already `expected.release_branch`. Only a
/// repository that reads back ready under one of those coverages is ever edited, and only the ruleset that doesn't already
/// cover the new one: anything else is refused with its reason, never repaired. Each edit writes the whole ruleset as setup
/// makes it, so nothing someone else added survives one. The update ruleset comes first. `expected.release_branch` may be
/// `None`: a failed setup's revert moves the rulesets back to the default branch alone. Never for a working copy, which
/// covers no Release branch.
pub fn cover_edits(expected: &Expected, observed: &Observed) -> Result<Vec<CoverEdit>, NotReady> {
    if expected.upstream {
        return Err(NotReady::UnexpectedRuleset);
    }
    verify_ready(expected, observed)?;
    let mut edits = vec![];
    for ruleset in &observed.rulesets {
        let found = kind(ruleset, expected).ok_or(NotReady::UnexpectedRuleset)?;
        // Only the review and update rulesets name a Release branch: `podster/pr/*` and the F-6 three are left alone.
        let moves = matches!(found, Kind::Review | Kind::Update);
        if !moves || covers(ruleset, &found, expected.release_branch) {
            continue;
        }
        edits.push(CoverEdit {
            ruleset_id: ruleset.id.ok_or(NotReady::RulesetDiffers)?,
            review: found == Kind::Review,
        });
    }
    // The update ruleset first: it is what keeps every token but the merge App off the new branch, so it is never the one
    // left behind if a move stops halfway (the review of PR 940).
    edits.sort_by_key(|edit| edit.review);
    Ok(edits)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::indexing_slicing, clippy::type_complexity)]
    use super::*;

    const EXPECTED: Expected = Expected {
        repo_id: 9001,
        org_id: 4242,
        merge_app_id: 7,
        public: true,
        upstream: false,
        release_branch: None,
        release_branch_before: None,
        backfill: false,
    };

    fn ruleset(types: &[&str]) -> Ruleset {
        Ruleset {
            id: None,
            name: String::new(),
            enforcement: "active".to_string(),
            target: "branch".to_string(),
            include: vec![DEFAULT_BRANCH_REF.to_string()],
            exclude: vec![],
            rule_types: types.iter().map(|t| (*t).to_string()).collect(),
            rule_parameters: vec![],
            required_statuses: vec![],
            bypass: Some(vec![]),
        }
    }

    fn param(rule_type: &str, name: &str, value: RuleParameter) -> (String, String, RuleParameter) {
        (rule_type.to_string(), name.to_string(), value)
    }

    /// The review ruleset's parameters as setup sends them, and as GitHub reads them back.
    fn review_parameters() -> Vec<(String, String, RuleParameter)> {
        use RuleParameter::{Bool, Int, Other};
        vec![
            param("pull_request", "required_approving_review_count", Int(0)),
            param("pull_request", "dismiss_stale_reviews_on_push", Bool(false)),
            param("pull_request", "require_code_owner_review", Bool(false)),
            param("pull_request", "require_last_push_approval", Bool(false)),
            param(
                "pull_request",
                "required_review_thread_resolution",
                Bool(false),
            ),
            param(
                "required_status_checks",
                "strict_required_status_checks_policy",
                Bool(false),
            ),
            param("required_status_checks", "required_status_checks", Other),
        ]
    }

    fn review() -> Ruleset {
        Ruleset {
            required_statuses: vec![(STATUS_CONTEXT.to_string(), Some(7))],
            rule_parameters: review_parameters(),
            ..ruleset(&["pull_request", "required_status_checks"])
        }
    }

    /// `podster-branches` as setup makes it.
    fn branches() -> Ruleset {
        Ruleset {
            include: vec![ALL_REFS.to_string()],
            exclude: vec![TASK_BRANCHES_REF.to_string()],
            bypass: Some(vec![merge_app()]),
            ..ruleset(&["creation", "update", "deletion", "non_fast_forward"])
        }
    }

    /// `podster-tasks` as setup makes it.
    fn tasks() -> Ruleset {
        Ruleset {
            include: vec![TASK_BRANCHES_REF.to_string()],
            bypass: Some(vec![merge_app()]),
            ..ruleset(&["non_fast_forward", "deletion"])
        }
    }

    /// `podster-tags` as setup makes it: no bypass at all.
    fn tags() -> Ruleset {
        Ruleset {
            target: "tag".to_string(),
            include: vec![ALL_REFS.to_string()],
            ..ruleset(&["creation", "update", "deletion"])
        }
    }

    /// The rulesets given, then F-6's three as setup makes them.
    fn with_branch_rules(mut rulesets: Vec<Ruleset>) -> Vec<Ruleset> {
        rulesets.extend([branches(), tasks(), tags()]);
        rulesets
    }

    fn merge_app() -> Bypass {
        Bypass {
            actor_id: Some(7),
            actor_type: "Integration".to_string(),
            mode: "always".to_string(),
        }
    }

    fn update() -> Ruleset {
        Ruleset {
            bypass: Some(vec![merge_app()]),
            ..ruleset(&["update"])
        }
    }

    fn ready() -> Observed {
        Observed {
            present: true,
            repo_id: 9001,
            owner_id: 4242,
            private: false,
            archived: false,
            default_branch_has_commit: true,
            actions_enabled: Some(false),
            settings: RepoSettings::EXPECTED,
            workflow: WorkflowPermissions {
                default: "read".to_string(),
                can_approve_pull_request_reviews: false,
            },
            rulesets: with_branch_rules(vec![review(), update()]),
            rulesets_unread: false,
        }
    }

    /// A working copy of a person's own repository (issue 741).
    const COPY: Expected = Expected {
        upstream: true,
        ..EXPECTED
    };

    fn pr_branches() -> Ruleset {
        Ruleset {
            include: vec![PR_BRANCHES_REF.to_string()],
            bypass: Some(vec![merge_app()]),
            ..ruleset(&["creation", "update", "deletion"])
        }
    }

    /// A fork as GitHub makes it: Actions on, issues off, wiki and projects on, no rulesets.
    fn fresh_fork() -> Observed {
        Observed {
            actions_enabled: Some(true),
            settings: RepoSettings {
                has_wiki: true,
                has_projects: true,
                ..RepoSettings::EXPECTED
            },
            rulesets: vec![],
            ..ready()
        }
    }

    #[test]
    fn a_working_copy_has_its_settings_set_and_its_rulesets_and_nothing_committed() {
        // No review ruleset: the copy's default branch takes nothing reviewed, and only the merge App may update it.
        assert_eq!(
            missing_steps(&COPY, &fresh_fork()),
            Ok(vec![
                SetupStep::ApplySettings,
                SetupStep::DisableActions,
                SetupStep::CreateUpdateRuleset,
                SetupStep::CreatePrRuleset,
                SetupStep::CreateBranchesRuleset,
                SetupStep::CreateTasksRuleset,
                SetupStep::CreateTagsRuleset,
            ])
        );
        let set_up = Observed {
            rulesets: with_branch_rules(vec![update(), pr_branches()]),
            ..ready()
        };
        assert_eq!(missing_steps(&COPY, &set_up), Ok(vec![]));
        assert_eq!(verify_ready(&COPY, &set_up), Ok(()));
        assert_eq!(copy_review_repair(&COPY, &set_up), None);
        // Without its `podster/pr/*` ruleset it isn't ready, and with settings someone changed it isn't either.
        let no_pr = Observed {
            rulesets: with_branch_rules(vec![update()]),
            ..ready()
        };
        assert_eq!(verify_ready(&COPY, &no_pr), Err(NotReady::RulesetMissing));
        let drifted = Observed {
            settings: RepoSettings {
                has_issues: true,
                ..RepoSettings::EXPECTED
            },
            ..set_up.clone()
        };
        assert_eq!(verify_ready(&COPY, &drifted), Err(NotReady::SettingsDiffer));
    }

    /// The review ruleset a working copy set up before 2026-12-02 carries, with the ID GitHub gave it.
    fn legacy_review() -> Ruleset {
        Ruleset {
            id: Some(31),
            name: REVIEW_RULESET_NAME.to_string(),
            ..review()
        }
    }

    #[test]
    fn a_working_copy_set_up_with_a_review_ruleset_has_it_removed_last_and_only_as_setup_made_it() {
        let legacy = Observed {
            rulesets: with_branch_rules(vec![legacy_review(), update(), pr_branches()]),
            ..ready()
        };
        assert_eq!(
            missing_steps(&COPY, &legacy),
            Ok(vec![SetupStep::RemoveReviewRuleset(31)])
        );
        // Not ready as it stands: the read-back repairs exactly this, and nothing else.
        assert_eq!(
            verify_ready(&COPY, &legacy),
            Err(NotReady::UnexpectedRuleset)
        );
        assert_eq!(copy_review_repair(&COPY, &legacy), Some(31));
        // The update ruleset goes on first, and the removal waits for it: never a moment with the branch unguarded.
        let no_update = Observed {
            rulesets: with_branch_rules(vec![legacy_review(), pr_branches()]),
            ..ready()
        };
        assert_eq!(
            missing_steps(&COPY, &no_update),
            Ok(vec![
                SetupStep::CreateUpdateRuleset,
                SetupStep::RemoveReviewRuleset(31)
            ])
        );
        assert_eq!(copy_review_repair(&COPY, &no_update), None);
        // Anything else different is judged as it is, and never repaired.
        let drifted = Observed {
            actions_enabled: Some(true),
            ..legacy.clone()
        };
        assert_eq!(copy_review_repair(&COPY, &drifted), None);
        // A review ruleset that isn't exactly as setup made it is refused, never removed.
        for (changed, reason) in [
            (
                Ruleset {
                    bypass: Some(vec![merge_app()]),
                    ..legacy_review()
                },
                NotReady::BypassDiffers,
            ),
            (
                Ruleset {
                    required_statuses: vec![],
                    ..legacy_review()
                },
                NotReady::RulesetDiffers,
            ),
            (
                Ruleset {
                    id: None,
                    ..legacy_review()
                },
                NotReady::UnexpectedRuleset,
            ),
            (
                Ruleset {
                    name: "someone-elses-review".to_string(),
                    ..legacy_review()
                },
                NotReady::UnexpectedRuleset,
            ),
        ] {
            let seen = Observed {
                rulesets: with_branch_rules(vec![changed, update(), pr_branches()]),
                ..ready()
            };
            assert_eq!(missing_steps(&COPY, &seen), Err(reason));
            assert_eq!(copy_review_repair(&COPY, &seen), None);
        }
        // Two are one Podster didn't make.
        let twice = Observed {
            rulesets: with_branch_rules(vec![
                legacy_review(),
                legacy_review(),
                update(),
                pr_branches(),
            ]),
            ..ready()
        };
        assert_eq!(
            missing_steps(&COPY, &twice),
            Err(NotReady::UnexpectedRuleset)
        );
        // A managed repository is never repaired: its review ruleset is its own.
        let managed = Observed {
            rulesets: with_branch_rules(vec![legacy_review(), update()]),
            ..ready()
        };
        assert_eq!(missing_steps(&EXPECTED, &managed), Ok(vec![]));
        assert_eq!(copy_review_repair(&EXPECTED, &managed), None);
    }

    #[test]
    fn a_managed_repository_keeps_its_rules_and_never_takes_a_working_copys() {
        // Settings that differ are still refused, never set, and the `podster/pr/*` ruleset is one Podster didn't make there.
        assert_eq!(
            missing_steps(&EXPECTED, &fresh_fork()),
            Err(NotReady::SettingsDiffer)
        );
        let with_third = Observed {
            rulesets: with_branch_rules(vec![review(), update(), pr_branches()]),
            ..ready()
        };
        assert_eq!(
            verify_ready(&EXPECTED, &with_third),
            Err(NotReady::UnexpectedRuleset)
        );
        // A managed repository with no rulesets is still seeded; a working copy never is.
        let bare = Observed {
            rulesets: vec![],
            ..ready()
        };
        assert!(missing_steps(&EXPECTED, &bare)
            .is_ok_and(|steps| steps.contains(&SetupStep::SeedDefaultIgnore)));
        assert!(missing_steps(&COPY, &bare)
            .is_ok_and(|steps| !steps.contains(&SetupStep::SeedDefaultIgnore)));
    }

    #[test]
    fn the_pr_branch_ruleset_must_be_exactly_as_setup_makes_it() {
        let with = |third: Ruleset| Observed {
            rulesets: with_branch_rules(vec![update(), third]),
            ..ready()
        };
        let cases: [(Ruleset, NotReady); 5] = [
            (
                Ruleset {
                    include: vec![DEFAULT_BRANCH_REF.to_string()],
                    ..pr_branches()
                },
                NotReady::RulesetDiffers,
            ),
            (
                Ruleset {
                    include: vec!["refs/heads/*".to_string()],
                    ..pr_branches()
                },
                NotReady::RulesetDiffers,
            ),
            (
                Ruleset {
                    bypass: Some(vec![]),
                    ..pr_branches()
                },
                NotReady::BypassDiffers,
            ),
            (
                Ruleset {
                    bypass: None,
                    ..pr_branches()
                },
                NotReady::BypassDiffers,
            ),
            (
                Ruleset {
                    enforcement: "evaluate".to_string(),
                    ..pr_branches()
                },
                NotReady::RulesetInactive,
            ),
        ];
        for (third, expected) in cases {
            assert_eq!(verify_ready(&COPY, &with(third)), Err(expected));
        }
        // A second one of it is one Podster didn't make.
        let twice = Observed {
            rulesets: with_branch_rules(vec![update(), pr_branches(), pr_branches()]),
            ..ready()
        };
        assert_eq!(
            verify_ready(&COPY, &twice),
            Err(NotReady::UnexpectedRuleset)
        );
    }

    #[test]
    fn names_that_would_read_as_podsters_own_are_held_back_whatever_their_case() {
        for name in RESERVED_NAMES {
            assert!(reserved_name(name), "{name}");
            assert!(reserved_name(&name.to_ascii_uppercase()), "{name}");
        }
        for name in [
            "podster-api",
            "Podster-Web",
            "PODSTER-",
            ".github",
            ".well-known",
            "Admin",
            "WWW",
        ] {
            assert!(reserved_name(name), "{name}");
        }
        for name in [
            "engineering",
            "podsters",
            "my-podster",
            "apis",
            "administer",
            "docs-site",
            "security-review",
            "a",
        ] {
            assert!(!reserved_name(name), "{name}");
        }
        // Every reserved name is otherwise one a repository could have, so the list is what refuses it.
        for name in RESERVED_NAMES {
            assert!(crate::repositories::valid_repo_name(name), "{name}");
        }
    }

    #[test]
    fn a_retry_waits_longer_each_time_and_stops_at_the_fifth_run() {
        assert_eq!(retry_wait_ms(1), 60_000);
        assert_eq!(retry_wait_ms(2), 120_000);
        assert_eq!(retry_wait_ms(4), 480_000);
        assert_eq!(retry_wait_ms(7), RETRY_WAIT_MAX_MS);
        assert_eq!(retry_wait_ms(0), 60_000);
        assert_eq!(retry_wait_ms(i64::MAX), RETRY_WAIT_MAX_MS);
        assert_eq!(retry_allowed(1, None, 0), Ok(()));
        assert_eq!(retry_allowed(1, Some(1_000), 999), Err(RetryHeld::TooSoon));
        assert_eq!(retry_allowed(1, Some(1_000), 1_000), Ok(()));
        assert_eq!(
            retry_allowed(MAX_SETUP_RUNS - 1, Some(1_000), 2_000),
            Ok(())
        );
        // At the limit no wait helps, and the limit is what's said.
        assert_eq!(
            retry_allowed(MAX_SETUP_RUNS, None, i64::MAX),
            Err(RetryHeld::LimitReached)
        );
        assert_eq!(
            retry_allowed(MAX_SETUP_RUNS, Some(1_000), 0),
            Err(RetryHeld::LimitReached)
        );
        assert_eq!(
            retry_allowed(MAX_SETUP_RUNS + 3, Some(1_000), 2_000),
            Err(RetryHeld::LimitReached)
        );
        assert_ne!(RetryHeld::LimitReached.code(), RetryHeld::TooSoon.code());
    }

    #[test]
    fn a_job_that_cant_finish_is_left_alone_for_longer_each_time() {
        assert_eq!(job_backoff_ms(0), 5_000);
        assert_eq!(job_backoff_ms(1), 5_000);
        assert_eq!(job_backoff_ms(2), 10_000);
        assert_eq!(job_backoff_ms(6), 160_000);
        assert_eq!(job_backoff_ms(7), JOB_BACKOFF_MAX_MS);
        assert_eq!(job_backoff_ms(u32::MAX), JOB_BACKOFF_MAX_MS);
    }

    #[test]
    fn a_creation_answer_is_read_from_its_status_and_nothing_else() {
        assert_eq!(
            classify_creation(Some(201), false, true, false),
            Creation::Created
        );
        // Made, by the status, but with no ID to know it by: nobody knows which repository that is.
        assert_eq!(
            classify_creation(Some(201), false, false, false),
            Creation::Unknown
        );
        assert_eq!(
            classify_creation(Some(422), true, false, false),
            Creation::NameTaken
        );
        assert_eq!(
            classify_creation(Some(422), false, false, false),
            Creation::Refused
        );
        for refused in [400, 401, 403, 404, 409, 429] {
            assert_eq!(
                classify_creation(Some(refused), false, false, false),
                Creation::Refused,
                "{refused}"
            );
        }
        // No answer, a server's error, a redirect, or a success that isn't "created": a repository may exist.
        for unknown in [
            None,
            Some(500),
            Some(502),
            Some(503),
            Some(504),
            Some(200),
            Some(202),
            Some(302),
        ] {
            assert_eq!(
                classify_creation(unknown, false, true, false),
                Creation::Unknown,
                "{unknown:?}"
            );
        }
    }

    #[test]
    fn a_retry_name_is_the_chosen_name_and_a_server_suffix_within_the_limit() {
        assert_eq!(
            retry_name("engineering", "7f3a9c").as_deref(),
            Some("engineering-7f3a9c")
        );
        let long = "a".repeat(64);
        let name = retry_name(&long, "000000").unwrap_or_default();
        assert_eq!(name.len(), 64);
        assert!(name.ends_with("-000000") && crate::repositories::valid_repo_name(&name));
        // A stem that would end in a hyphen doesn't double it.
        assert_eq!(
            retry_name(&format!("{}-b", "a".repeat(56)), "abcdef").as_deref(),
            Some(format!("{}-abcdef", "a".repeat(56)).as_str())
        );
        for bad in ["", "7f3a9", "7f3a9c0", "7F3A9C", "zzzzzz", "7f3a9-"] {
            assert_eq!(retry_name("engineering", bad), None, "{bad}");
        }
        assert_eq!(retry_name("", "7f3a9c"), None);
        assert_eq!(retry_name(".github", "7f3a9c"), None);
    }

    #[test]
    fn a_repository_as_setup_leaves_it_is_ready() {
        assert_eq!(verify_ready(&EXPECTED, &ready()), Ok(()));
        assert_eq!(missing_steps(&EXPECTED, &ready()), Ok(vec![]));
        // The order the provider lists rulesets or rules in doesn't matter.
        let mut swapped = ready();
        swapped.rulesets.reverse();
        swapped.rulesets[1].rule_types.reverse();
        assert_eq!(verify_ready(&EXPECTED, &swapped), Ok(()));
    }

    #[test]
    fn a_new_repository_needs_every_step_and_a_half_set_up_one_only_what_is_missing() {
        let fresh = Observed {
            actions_enabled: Some(true),
            rulesets: vec![],
            ..ready()
        };
        assert_eq!(
            missing_steps(&EXPECTED, &fresh),
            Ok(vec![
                SetupStep::SeedDefaultIgnore,
                SetupStep::DisableActions,
                SetupStep::CreateReviewRuleset,
                SetupStep::CreateUpdateRuleset,
                SetupStep::CreateBranchesRuleset,
                SetupStep::CreateTasksRuleset,
                SetupStep::CreateTagsRuleset,
            ])
        );
        assert_eq!(
            verify_ready(&EXPECTED, &fresh),
            Err(NotReady::ActionsEnabled)
        );
        let half = Observed {
            rulesets: with_branch_rules(vec![review()]),
            ..ready()
        };
        assert_eq!(
            missing_steps(&EXPECTED, &half),
            Ok(vec![SetupStep::CreateUpdateRuleset])
        );
        assert_eq!(
            verify_ready(&EXPECTED, &half),
            Err(NotReady::RulesetMissing)
        );
        let other_half = Observed {
            rulesets: with_branch_rules(vec![update()]),
            ..ready()
        };
        assert_eq!(
            missing_steps(&EXPECTED, &other_half),
            Ok(vec![SetupStep::CreateReviewRuleset])
        );
        assert_eq!(
            verify_ready(
                &EXPECTED,
                &Observed {
                    actions_enabled: Some(true),
                    ..ready()
                }
            ),
            Err(NotReady::ActionsEnabled)
        );
    }

    #[test]
    fn the_default_ignore_file_is_runners_list_one_line_each() {
        assert_eq!(DEFAULT_IGNORE_PATH, ".gitignore");
        assert_eq!(
            default_ignore_file(),
            "node_modules/\n.venv/\n__pycache__/\n.pytest_cache/\n.npm-cache/\n.npm/\n**/.yarn/cache/\n.pnpm-store/\n.cache/\n/target/\n/.wrangler/\n/.tmp/\n.DS_Store\n.env\n.env.*\n!.env.example\n!.env.sample\n!.env.template\n"
        );
    }

    #[test]
    fn the_default_ignore_file_is_seeded_first_and_only_before_any_ruleset() {
        // A new repository: the file first, while nothing guards the default branch, and the rulesets after it.
        let fresh = Observed {
            rulesets: vec![],
            ..ready()
        };
        let steps = missing_steps(&EXPECTED, &fresh).unwrap_or_default();
        assert_eq!(steps.first(), Some(&SetupStep::SeedDefaultIgnore));
        let seed = steps
            .iter()
            .position(|s| *s == SetupStep::SeedDefaultIgnore);
        let first_rule = steps.iter().position(|s| {
            matches!(
                s,
                SetupStep::CreateReviewRuleset | SetupStep::CreateUpdateRuleset
            )
        });
        assert!(seed < first_rule);
        // Once any ruleset is there, setup never writes to the default branch, whether a run made it or someone else.
        for rulesets in [vec![review()], vec![update()], ready().rulesets] {
            let observed = Observed {
                rulesets,
                ..ready()
            };
            let steps = missing_steps(&EXPECTED, &observed);
            assert!(steps.is_ok());
            assert!(!steps
                .unwrap_or_default()
                .contains(&SetupStep::SeedDefaultIgnore));
        }
        // It's never part of readiness: a repository with no rulesets is missing them, and nothing else is said.
        assert_eq!(
            verify_ready(&EXPECTED, &fresh),
            Err(NotReady::RulesetMissing)
        );
        // A repository that can't be set up isn't seeded either.
        let archived = Observed {
            archived: true,
            ..fresh.clone()
        };
        assert_eq!(missing_steps(&EXPECTED, &archived), Err(NotReady::Archived));
    }

    #[test]
    fn the_repository_itself_has_to_be_the_one_podster_made_in_its_organization() {
        let wrong = |change: fn(&mut Observed)| {
            let mut observed = ready();
            change(&mut observed);
            (
                missing_steps(&EXPECTED, &observed).err(),
                verify_ready(&EXPECTED, &observed).err(),
            )
        };
        assert_eq!(
            wrong(|o| o.repo_id = 9002),
            (
                Some(NotReady::WrongRepository),
                Some(NotReady::WrongRepository)
            )
        );
        assert_eq!(wrong(|o| o.owner_id = 1).0, Some(NotReady::WrongOwner));
        assert_eq!(
            wrong(|o| o.private = true).0,
            Some(NotReady::VisibilityDiffers)
        );
        assert_eq!(wrong(|o| o.archived = true).0, Some(NotReady::Archived));
        assert_eq!(
            wrong(|o| o.default_branch_has_commit = false).0,
            Some(NotReady::NoInitialCommit)
        );
        assert_eq!(
            wrong(|o| o.actions_enabled = None).0,
            Some(NotReady::ActionsUnreadable)
        );
        // A private repository was asked for and a public one came back.
        let private = Expected {
            public: false,
            ..EXPECTED
        };
        assert_eq!(
            verify_ready(&private, &ready()),
            Err(NotReady::VisibilityDiffers)
        );
        assert_eq!(
            verify_ready(
                &private,
                &Observed {
                    private: true,
                    ..ready()
                }
            ),
            Ok(())
        );
    }

    #[test]
    fn a_rule_that_is_present_and_wrong_is_refused_and_never_repaired() {
        let cases: Vec<(fn(&mut Observed), NotReady)> = vec![
            (
                |o| o.rulesets[0].enforcement = "disabled".to_string(),
                NotReady::RulesetInactive,
            ),
            (
                |o| o.rulesets[1].enforcement = "evaluate".to_string(),
                NotReady::RulesetInactive,
            ),
            (
                |o| o.rulesets[0].target = "tag".to_string(),
                NotReady::RulesetDiffers,
            ),
            (
                |o| o.rulesets[1].include = vec!["refs/heads/other".to_string()],
                NotReady::RulesetDiffers,
            ),
            (
                |o| o.rulesets[1].include.push("refs/heads/other".to_string()),
                NotReady::RulesetDiffers,
            ),
            (|o| o.rulesets[1].include.clear(), NotReady::RulesetDiffers),
            (
                |o| o.rulesets[1].exclude = vec!["refs/heads/main".to_string()],
                NotReady::RulesetDiffers,
            ),
            // The required status: another App's, anyone's, another context, a second one, none.
            (
                |o| o.rulesets[0].required_statuses[0].1 = Some(8),
                NotReady::RulesetDiffers,
            ),
            (
                |o| o.rulesets[0].required_statuses[0].1 = None,
                NotReady::RulesetDiffers,
            ),
            (
                |o| o.rulesets[0].required_statuses[0].0 = "other".to_string(),
                NotReady::RulesetDiffers,
            ),
            (
                |o| {
                    o.rulesets[0]
                        .required_statuses
                        .push(("ci".to_string(), None))
                },
                NotReady::RulesetDiffers,
            ),
            (
                |o| o.rulesets[0].required_statuses.clear(),
                NotReady::RulesetDiffers,
            ),
            // The bypass lists: anyone on the review ruleset; an extra, another, a weaker mode or nobody on the update one; unseen.
            (
                |o| o.rulesets[0].bypass = Some(vec![merge_app()]),
                NotReady::BypassDiffers,
            ),
            (
                |o| {
                    o.rulesets[1]
                        .bypass
                        .as_mut()
                        .unwrap_or(&mut vec![])
                        .push(Bypass {
                            actor_id: Some(1),
                            actor_type: "OrganizationAdmin".to_string(),
                            mode: "always".to_string(),
                        })
                },
                NotReady::BypassDiffers,
            ),
            (
                |o| o.rulesets[1].bypass = Some(vec![]),
                NotReady::BypassDiffers,
            ),
            (
                |o| {
                    o.rulesets[1].bypass = Some(vec![Bypass {
                        actor_id: Some(8),
                        ..merge_app()
                    }])
                },
                NotReady::BypassDiffers,
            ),
            (
                |o| {
                    o.rulesets[1].bypass = Some(vec![Bypass {
                        actor_id: None,
                        ..merge_app()
                    }])
                },
                NotReady::BypassDiffers,
            ),
            (
                |o| {
                    o.rulesets[1].bypass = Some(vec![Bypass {
                        actor_type: "Team".to_string(),
                        ..merge_app()
                    }])
                },
                NotReady::BypassDiffers,
            ),
            (
                |o| {
                    o.rulesets[1].bypass = Some(vec![Bypass {
                        mode: "pull_request".to_string(),
                        ..merge_app()
                    }])
                },
                NotReady::BypassDiffers,
            ),
            (|o| o.rulesets[0].bypass = None, NotReady::BypassDiffers),
            (|o| o.rulesets[1].bypass = None, NotReady::BypassDiffers),
            // A ruleset Podster didn't make: another shape, or a second of a kind.
            (
                |o| o.rulesets.push(ruleset(&["deletion"])),
                NotReady::UnexpectedRuleset,
            ),
            (
                |o| o.rulesets[1].rule_types.push("deletion".to_string()),
                NotReady::UnexpectedRuleset,
            ),
            (
                |o| o.rulesets[0].rule_types = vec!["pull_request".to_string()],
                NotReady::UnexpectedRuleset,
            ),
            (|o| o.rulesets.push(update()), NotReady::UnexpectedRuleset),
            (|o| o.rulesets.push(review()), NotReady::UnexpectedRuleset),
            (
                |o| o.rulesets[0].rule_types.clear(),
                NotReady::UnexpectedRuleset,
            ),
        ];
        for (i, (change, reason)) in cases.into_iter().enumerate() {
            let mut observed = ready();
            change(&mut observed);
            // Neither accepted as ready, nor offered a step that would cover it up.
            assert_eq!(missing_steps(&EXPECTED, &observed), Err(reason), "case {i}");
            assert_eq!(verify_ready(&EXPECTED, &observed), Err(reason), "case {i}");
        }
    }

    /// The two rulesets as slice R4 leaves them for a Release branch named `branch` (spike R1), with the IDs GitHub gave.
    fn covering(branch: &str) -> Vec<Ruleset> {
        let include = vec![DEFAULT_BRANCH_REF.to_string(), release_branch_ref(branch)];
        with_branch_rules(vec![
            Ruleset {
                id: Some(1),
                name: REVIEW_RULESET_NAME.to_string(),
                include: include.clone(),
                ..review()
            },
            Ruleset {
                id: Some(2),
                name: UPDATE_RULESET_NAME.to_string(),
                include,
                bypass: Some(vec![merge_app()]),
                ..ruleset(&["update", "creation", "deletion"])
            },
        ])
    }

    fn named(mut rulesets: Vec<Ruleset>) -> Vec<Ruleset> {
        rulesets[0].id = Some(1);
        rulesets[0].name = REVIEW_RULESET_NAME.to_string();
        rulesets[1].id = Some(2);
        rulesets[1].name = UPDATE_RULESET_NAME.to_string();
        rulesets
    }

    #[test]
    fn rulesets_covering_a_release_branch_are_ready_only_where_the_room_expects_that_branch() {
        let release = Expected {
            release_branch: Some("release"),
            ..EXPECTED
        };
        let extended = Observed {
            rulesets: covering("release"),
            ..ready()
        };
        assert_eq!(verify_ready(&release, &extended), Ok(()));
        // The extended update ruleset has a working copy's rules, and is still read as the update ruleset by its name and
        // the default branch it covers, never as a `podster/pr/*` ruleset a managed repository mustn't have.
        assert_eq!(missing_steps(&release, &extended), Ok(vec![]));
        // A room that expects only the default branch, or another Release branch, finds it different.
        assert_eq!(
            verify_ready(&EXPECTED, &extended),
            Err(NotReady::RulesetDiffers)
        );
        let other = Expected {
            release_branch: Some("prod"),
            ..EXPECTED
        };
        assert_eq!(
            verify_ready(&other, &extended),
            Err(NotReady::RulesetDiffers)
        );
        // And a room that expects the Release branch finds rulesets on the default branch alone different.
        assert_eq!(
            verify_ready(
                &release,
                &Observed {
                    rulesets: named(ready().rulesets),
                    ..ready()
                }
            ),
            Err(NotReady::RulesetDiffers)
        );
        // Exactly those two branches: a third one, a missing `deletion`, or a second bypass actor is a difference.
        let mut third = covering("release");
        third[0].include.push(release_branch_ref("other"));
        let mut no_deletion = covering("release");
        no_deletion[1].rule_types = vec!["update".to_string(), "creation".to_string()];
        let mut extra_bypass = covering("release");
        if let Some(list) = extra_bypass[1].bypass.as_mut() {
            list.push(Bypass {
                actor_id: Some(1),
                actor_type: "OrganizationAdmin".to_string(),
                mode: "always".to_string(),
            });
        }
        for (rulesets, reason) in [
            (third, NotReady::RulesetDiffers),
            (no_deletion, NotReady::UnexpectedRuleset),
            (extra_bypass, NotReady::BypassDiffers),
        ] {
            assert_eq!(
                verify_ready(
                    &release,
                    &Observed {
                        rulesets,
                        ..ready()
                    }
                ),
                Err(reason)
            );
        }
        // Named otherwise, or not covering the default branch, the same rules are a `podster/pr/*` ruleset, which a managed
        // repository never has.
        let mut renamed = covering("release");
        renamed[1].name = "someone-elses".to_string();
        let mut off_default = covering("release");
        off_default[1].include = vec![release_branch_ref("release")];
        for rulesets in [renamed, off_default] {
            assert_eq!(
                verify_ready(
                    &release,
                    &Observed {
                        rulesets,
                        ..ready()
                    }
                ),
                Err(NotReady::UnexpectedRuleset)
            );
        }
        // A working copy never covers a Release branch, whatever the room holds.
        let copy = Expected {
            release_branch: Some("release"),
            ..COPY
        };
        let copy_ready = Observed {
            rulesets: with_branch_rules(vec![update(), pr_branches()]),
            ..ready()
        };
        assert_eq!(verify_ready(&copy, &copy_ready), Ok(()));
        assert_eq!(
            cover_edits(&copy, &copy_ready),
            Err(NotReady::UnexpectedRuleset)
        );
    }

    #[test]
    fn a_move_to_a_release_branch_edits_only_rulesets_still_on_the_old_coverage_and_refuses_anything_else(
    ) {
        let moving = Expected {
            release_branch: Some("release"),
            release_branch_before: Some(None),
            ..EXPECTED
        };
        let before = Observed {
            rulesets: named(ready().rulesets),
            ..ready()
        };
        // While the move is under way, both coverages read back ready, and a half-done move does too.
        assert_eq!(verify_ready(&moving, &before), Ok(()));
        assert_eq!(
            cover_edits(&moving, &before),
            Ok(vec![
                CoverEdit {
                    ruleset_id: 2,
                    review: false
                },
                CoverEdit {
                    ruleset_id: 1,
                    review: true
                },
            ])
        );
        let mut half = covering("release");
        half[1] = named(ready().rulesets)[1].clone();
        let half = Observed {
            rulesets: half,
            ..ready()
        };
        assert_eq!(verify_ready(&moving, &half), Ok(()));
        assert_eq!(
            cover_edits(&moving, &half),
            Ok(vec![CoverEdit {
                ruleset_id: 2,
                review: false
            }])
        );
        let done = Observed {
            rulesets: covering("release"),
            ..ready()
        };
        assert_eq!(cover_edits(&moving, &done), Ok(vec![]));
        // Back again, as a failed setup's revert does: to the default branch alone, the update ruleset first.
        let back = Expected {
            release_branch: None,
            release_branch_before: Some(Some("release")),
            ..EXPECTED
        };
        assert_eq!(
            cover_edits(&back, &done),
            Ok(vec![
                CoverEdit {
                    ruleset_id: 2,
                    review: false
                },
                CoverEdit {
                    ruleset_id: 1,
                    review: true
                },
            ])
        );
        let settled_back = Expected {
            release_branch_before: None,
            ..back
        };
        assert_eq!(
            verify_ready(&settled_back, &done),
            Err(NotReady::RulesetDiffers)
        );
        // From one Release branch to another: the old one's coverage is read as the move's start.
        let onward = Expected {
            release_branch: Some("prod"),
            release_branch_before: Some(Some("release")),
            ..EXPECTED
        };
        assert_eq!(cover_edits(&onward, &done).map(|e| e.len()), Ok(2));
        // A ruleset on neither coverage, one with no ID, or a repository not otherwise ready is refused, never edited.
        assert_eq!(cover_edits(&onward, &before), Err(NotReady::RulesetDiffers));
        let mut no_id = named(ready().rulesets);
        no_id[0].id = None;
        assert_eq!(
            cover_edits(
                &moving,
                &Observed {
                    rulesets: no_id,
                    ..ready()
                }
            ),
            Err(NotReady::RulesetDiffers)
        );
        assert_eq!(
            cover_edits(
                &moving,
                &Observed {
                    actions_enabled: Some(true),
                    ..before.clone()
                }
            ),
            Err(NotReady::ActionsEnabled)
        );
    }

    /// A link set up before F-6's three, still being backfilled.
    const BACKFILL: Expected = Expected {
        backfill: true,
        ..EXPECTED
    };

    #[test]
    fn a_repository_is_ready_only_with_all_three_branch_rulesets_exactly_as_setup_makes_them() {
        // Managed and copy, each with its full set, are ready; without any one of the three they aren't.
        let managed = ready();
        let copy = Observed {
            rulesets: with_branch_rules(vec![update(), pr_branches()]),
            ..ready()
        };
        assert_eq!(verify_ready(&EXPECTED, &managed), Ok(()));
        assert_eq!(verify_ready(&COPY, &copy), Ok(()));
        for (missing, step) in [
            (2, SetupStep::CreateBranchesRuleset),
            (3, SetupStep::CreateTasksRuleset),
            (4, SetupStep::CreateTagsRuleset),
        ] {
            for (expected, observed) in [(EXPECTED, &managed), (COPY, &copy)] {
                let mut without = observed.clone();
                without.rulesets.remove(missing);
                assert_eq!(missing_steps(&expected, &without), Ok(vec![step]));
                assert_eq!(
                    verify_ready(&expected, &without),
                    Err(NotReady::RulesetMissing)
                );
            }
        }
        // Each changed: inactive, an extra or missing bypass actor, another include or exclude, another target.
        let organization_admin = Bypass {
            actor_id: Some(1),
            actor_type: "OrganizationAdmin".to_string(),
            mode: "always".to_string(),
        };
        let cases: Vec<(usize, Ruleset, NotReady)> = vec![
            (
                2,
                Ruleset {
                    enforcement: "evaluate".to_string(),
                    ..branches()
                },
                NotReady::RulesetInactive,
            ),
            (
                3,
                Ruleset {
                    enforcement: "disabled".to_string(),
                    ..tasks()
                },
                NotReady::RulesetInactive,
            ),
            (
                4,
                Ruleset {
                    enforcement: "evaluate".to_string(),
                    ..tags()
                },
                NotReady::RulesetInactive,
            ),
            (
                2,
                Ruleset {
                    bypass: Some(vec![merge_app(), organization_admin.clone()]),
                    ..branches()
                },
                NotReady::BypassDiffers,
            ),
            (
                3,
                Ruleset {
                    bypass: Some(vec![merge_app(), organization_admin.clone()]),
                    ..tasks()
                },
                NotReady::BypassDiffers,
            ),
            // Nobody bypasses the tag ruleset, the merge App included.
            (
                4,
                Ruleset {
                    bypass: Some(vec![merge_app()]),
                    ..tags()
                },
                NotReady::BypassDiffers,
            ),
            (
                4,
                Ruleset {
                    bypass: None,
                    ..tags()
                },
                NotReady::BypassDiffers,
            ),
            (
                2,
                Ruleset {
                    bypass: Some(vec![]),
                    ..branches()
                },
                NotReady::BypassDiffers,
            ),
            (
                2,
                Ruleset {
                    bypass: Some(vec![Bypass {
                        mode: "pull_request".to_string(),
                        ..merge_app()
                    }]),
                    ..branches()
                },
                NotReady::BypassDiffers,
            ),
            (
                2,
                Ruleset {
                    bypass: Some(vec![Bypass {
                        actor_type: "RepositoryRole".to_string(),
                        ..merge_app()
                    }]),
                    ..branches()
                },
                NotReady::BypassDiffers,
            ),
            (
                2,
                Ruleset {
                    bypass: Some(vec![Bypass {
                        actor_type: "Team".to_string(),
                        ..merge_app()
                    }]),
                    ..branches()
                },
                NotReady::BypassDiffers,
            ),
            (
                3,
                Ruleset {
                    bypass: Some(vec![Bypass {
                        mode: "pull_request".to_string(),
                        ..merge_app()
                    }]),
                    ..tasks()
                },
                NotReady::BypassDiffers,
            ),
            (
                3,
                Ruleset {
                    bypass: Some(vec![Bypass {
                        actor_type: "RepositoryRole".to_string(),
                        ..merge_app()
                    }]),
                    ..tasks()
                },
                NotReady::BypassDiffers,
            ),
            (
                3,
                Ruleset {
                    bypass: Some(vec![Bypass {
                        actor_type: "Team".to_string(),
                        ..merge_app()
                    }]),
                    ..tasks()
                },
                NotReady::BypassDiffers,
            ),
            (
                2,
                Ruleset {
                    include: vec![DEFAULT_BRANCH_REF.to_string()],
                    ..branches()
                },
                NotReady::RulesetDiffers,
            ),
            (
                2,
                Ruleset {
                    exclude: vec![],
                    ..branches()
                },
                NotReady::RulesetDiffers,
            ),
            (
                2,
                Ruleset {
                    exclude: vec!["refs/heads/podster/**".to_string()],
                    ..branches()
                },
                NotReady::RulesetDiffers,
            ),
            (
                2,
                Ruleset {
                    exclude: vec![TASK_BRANCHES_REF.to_string(), PR_BRANCHES_REF.to_string()],
                    ..branches()
                },
                NotReady::RulesetDiffers,
            ),
            (
                3,
                Ruleset {
                    include: vec!["refs/heads/podster/**".to_string()],
                    ..tasks()
                },
                NotReady::RulesetDiffers,
            ),
            (
                3,
                Ruleset {
                    exclude: vec![PR_BRANCHES_REF.to_string()],
                    ..tasks()
                },
                NotReady::RulesetDiffers,
            ),
            (
                4,
                Ruleset {
                    include: vec!["refs/tags/v*".to_string()],
                    ..tags()
                },
                NotReady::RulesetDiffers,
            ),
            (
                4,
                Ruleset {
                    exclude: vec!["refs/tags/v*".to_string()],
                    ..tags()
                },
                NotReady::RulesetDiffers,
            ),
            (
                2,
                Ruleset {
                    target: "tag".to_string(),
                    ..branches()
                },
                NotReady::RulesetDiffers,
            ),
            (
                3,
                Ruleset {
                    target: "push".to_string(),
                    ..tasks()
                },
                NotReady::RulesetDiffers,
            ),
            // On a branch target, the tag ruleset's rules are a `podster/pr/*` ruleset a managed repository never has.
            (
                4,
                Ruleset {
                    target: "branch".to_string(),
                    ..tags()
                },
                NotReady::UnexpectedRuleset,
            ),
            // A rule short is a ruleset Podster didn't make.
            (
                3,
                Ruleset {
                    rule_types: vec!["deletion".to_string()],
                    ..tasks()
                },
                NotReady::UnexpectedRuleset,
            ),
        ];
        for (i, (at, changed, reason)) in cases.into_iter().enumerate() {
            let mut observed = ready();
            observed.rulesets[at] = changed;
            assert_eq!(missing_steps(&EXPECTED, &observed), Err(reason), "case {i}");
            assert_eq!(verify_ready(&EXPECTED, &observed), Err(reason), "case {i}");
            // A backfill judges one that is there exactly too, and never adds over it.
            assert_eq!(missing_steps(&BACKFILL, &observed), Err(reason), "case {i}");
            assert_eq!(verify_ready(&BACKFILL, &observed), Err(reason), "case {i}");
        }
        // A second one of each is one Podster didn't make.
        for extra in [branches(), tasks(), tags()] {
            let mut twice = ready();
            twice.rulesets.push(extra);
            assert_eq!(
                verify_ready(&EXPECTED, &twice),
                Err(NotReady::UnexpectedRuleset)
            );
        }
        // On a working copy, the tag ruleset on a branch target is a second `podster/pr/*` ruleset.
        let mut copy_branch_tags = copy.clone();
        copy_branch_tags.rulesets[4].target = "branch".to_string();
        assert_eq!(
            verify_ready(&COPY, &copy_branch_tags),
            Err(NotReady::UnexpectedRuleset)
        );
    }

    #[test]
    fn a_backfill_only_adds_the_three_and_only_while_everything_else_is_ready() {
        // A link set up before F-6: its two rulesets, none of the three. Ready while backfilling; the backfill adds the
        // three and nothing else.
        let before = Observed {
            rulesets: vec![review(), update()],
            ..ready()
        };
        let three = vec![
            SetupStep::CreateBranchesRuleset,
            SetupStep::CreateTasksRuleset,
            SetupStep::CreateTagsRuleset,
        ];
        assert_eq!(verify_ready(&BACKFILL, &before), Ok(()));
        assert_eq!(missing_steps(&BACKFILL, &before), Ok(three.clone()));
        // Partway: only what's still missing.
        let partway = Observed {
            rulesets: vec![review(), update(), tasks()],
            ..ready()
        };
        assert_eq!(verify_ready(&BACKFILL, &partway), Ok(()));
        assert_eq!(
            missing_steps(&BACKFILL, &partway),
            Ok(vec![
                SetupStep::CreateBranchesRuleset,
                SetupStep::CreateTagsRuleset
            ])
        );
        // All three in: nothing to add, and ready whether or not the backfill is over.
        assert_eq!(missing_steps(&BACKFILL, &ready()), Ok(vec![]));
        assert_eq!(verify_ready(&BACKFILL, &ready()), Ok(()));
        assert_eq!(verify_ready(&EXPECTED, &ready()), Ok(()));
        // Anything else missing or different: nothing is added, and the reason is the one it has.
        let no_update = Observed {
            rulesets: vec![review()],
            ..ready()
        };
        assert_eq!(
            missing_steps(&BACKFILL, &no_update),
            Err(NotReady::RulesetMissing)
        );
        assert_eq!(
            verify_ready(&BACKFILL, &no_update),
            Err(NotReady::RulesetMissing)
        );
        let actions_on = Observed {
            actions_enabled: Some(true),
            ..before.clone()
        };
        assert_eq!(
            missing_steps(&BACKFILL, &actions_on),
            Err(NotReady::ActionsEnabled)
        );
        let workflow = Observed {
            workflow: WorkflowPermissions {
                default: "write".to_string(),
                can_approve_pull_request_reviews: false,
            },
            ..before.clone()
        };
        assert_eq!(
            missing_steps(&BACKFILL, &workflow),
            Err(NotReady::WorkflowPermissionsDiffer)
        );
        // Once the backfill is over, a missing one is judged as any other: never put back silently.
        assert_eq!(
            verify_ready(&EXPECTED, &before),
            Err(NotReady::RulesetMissing)
        );
        assert_eq!(
            verify_ready(&EXPECTED, &partway),
            Err(NotReady::RulesetMissing)
        );
        // A working copy: the same, and a pre-2026-12-02 review ruleset is still removed first, the three added after.
        let copy_backfill = Expected {
            backfill: true,
            ..COPY
        };
        let copy_before = Observed {
            rulesets: vec![update(), pr_branches()],
            ..ready()
        };
        assert_eq!(verify_ready(&copy_backfill, &copy_before), Ok(()));
        assert_eq!(missing_steps(&copy_backfill, &copy_before), Ok(three));
        assert_eq!(
            verify_ready(&COPY, &copy_before),
            Err(NotReady::RulesetMissing)
        );
        let legacy = Observed {
            rulesets: vec![legacy_review(), update(), pr_branches()],
            ..ready()
        };
        assert_eq!(copy_review_repair(&copy_backfill, &legacy), Some(31));
        assert_eq!(
            missing_steps(&copy_backfill, &legacy),
            Err(NotReady::UnexpectedRuleset)
        );
        // Not backfilling, a copy missing the three is judged, never repaired.
        assert_eq!(copy_review_repair(&COPY, &legacy), None);
    }

    #[test]
    fn operators_are_told_of_a_backfill_from_its_third_failed_pass_in_a_row() {
        assert!(!backfill_failing(0));
        assert!(!backfill_failing(1));
        assert!(!backfill_failing(2));
        assert!(backfill_failing(3));
        assert!(backfill_failing(4));
        assert!(backfill_failing(i64::MAX));
    }

    #[test]
    fn more_rulesets_than_are_read_is_never_ready() {
        let unread = Observed {
            rulesets_unread: true,
            ..ready()
        };
        for expected in [EXPECTED, BACKFILL] {
            assert_eq!(
                missing_steps(&expected, &unread),
                Err(NotReady::UnexpectedRuleset)
            );
            assert_eq!(
                verify_ready(&expected, &unread),
                Err(NotReady::UnexpectedRuleset)
            );
        }
        let copy_unread = Observed {
            rulesets: with_branch_rules(vec![update(), pr_branches()]),
            rulesets_unread: true,
            ..ready()
        };
        assert_eq!(
            verify_ready(&COPY, &copy_unread),
            Err(NotReady::UnexpectedRuleset)
        );
        assert_eq!(copy_review_repair(&COPY, &copy_unread), None);
    }

    #[test]
    fn a_move_to_a_release_branch_leaves_the_three_branch_rulesets_alone() {
        let moving = Expected {
            release_branch: Some("release"),
            release_branch_before: Some(None),
            ..EXPECTED
        };
        let before = Observed {
            rulesets: named(ready().rulesets),
            ..ready()
        };
        // Only the update and review rulesets are edited, by their IDs, whatever IDs the three carry.
        let mut with_ids = before.clone();
        for (i, ruleset) in with_ids.rulesets.iter_mut().enumerate().skip(2) {
            ruleset.id = Some(10 + i as i64);
        }
        for observed in [&before, &with_ids] {
            assert_eq!(
                cover_edits(&moving, observed),
                Ok(vec![
                    CoverEdit {
                        ruleset_id: 2,
                        review: false
                    },
                    CoverEdit {
                        ruleset_id: 1,
                        review: true
                    },
                ])
            );
        }
        // Done, and on the way back: the three are ready on either coverage, unedited.
        let done = Observed {
            rulesets: covering("release"),
            ..ready()
        };
        assert_eq!(cover_edits(&moving, &done), Ok(vec![]));
        assert_eq!(
            verify_ready(
                &Expected {
                    release_branch_before: None,
                    ..moving
                },
                &done
            ),
            Ok(())
        );
        // A move on a link still being backfilled may go ahead without them.
        let backfilling = Expected {
            backfill: true,
            ..moving
        };
        let two = Observed {
            rulesets: named(vec![review(), update()]),
            ..ready()
        };
        assert_eq!(cover_edits(&backfilling, &two).map(|e| e.len()), Ok(2));
        assert_eq!(cover_edits(&moving, &two), Err(NotReady::RulesetMissing));
    }

    #[test]
    fn every_reason_has_its_own_code() {
        let all = [
            NotReady::WrongRepository,
            NotReady::WrongOwner,
            NotReady::VisibilityDiffers,
            NotReady::Archived,
            NotReady::NoInitialCommit,
            NotReady::ActionsEnabled,
            NotReady::ActionsUnreadable,
            NotReady::RulesetMissing,
            NotReady::RulesetInactive,
            NotReady::RulesetDiffers,
            NotReady::BypassDiffers,
            NotReady::UnexpectedRuleset,
        ];
        let mut codes: Vec<&str> = all.iter().map(|r| r.code()).collect();
        codes.sort_unstable();
        codes.dedup();
        assert_eq!(codes.len(), all.len());
    }

    #[test]
    fn a_ready_link_is_read_back_a_day_after_it_was_last_found_right_and_retried_hourly() {
        assert_eq!(
            readiness_due_at(1_000, None, None),
            1_000 + READINESS_INTERVAL_MS
        );
        // An attempt long ago doesn't bring it forward.
        assert_eq!(
            readiness_due_at(1_000, Some(500), None),
            1_000 + READINESS_INTERVAL_MS
        );
        // A day on, an attempt that found nothing definite: the next waits an hour, not a day.
        let attempt = 1_000 + READINESS_INTERVAL_MS;
        assert_eq!(
            readiness_due_at(1_000, Some(attempt), None),
            attempt + READINESS_RETRY_MS
        );
        assert_eq!(readiness_due_at(i64::MAX, None, None), i64::MAX);
        // Seen gone: looked at again a minute later, and a minute after a look that couldn't be made.
        assert_eq!(
            readiness_due_at(1_000, None, Some(5_000)),
            5_000 + GONE_CONFIRM_MS
        );
        assert_eq!(
            readiness_due_at(1_000, Some(70_000), Some(5_000)),
            70_000 + GONE_CONFIRM_MS
        );
    }

    #[test]
    fn only_a_404_to_a_token_just_minted_says_the_repository_is_gone() {
        assert!(repository_gone(true, 404));
        // No token: the key, the installation or a limit, never the repository.
        assert!(!repository_gone(false, 404));
        for status in [200, 301, 401, 403, 422, 429, 500, 502, 503] {
            assert!(!repository_gone(true, status), "{status}");
        }
        assert_eq!(
            missing_steps(&EXPECTED, &gone(9001)),
            Err(NotReady::RepositoryGone)
        );
        assert_eq!(
            verify_ready(&EXPECTED, &gone(9001)),
            Err(NotReady::RepositoryGone)
        );
        assert_eq!(NotReady::RepositoryGone.code(), "repository_gone");
        // The presence check's token: metadata to read, and nothing more.
        let hour = 1_000 + 60 * 60 * 1000;
        assert!(token_answer_matches(
            None,
            &[],
            &PRESENCE_PERMISSIONS,
            &PRESENCE_PERMISSIONS,
            Some(hour),
            1_000
        ));
        assert!(!token_answer_matches(
            None,
            &[],
            &PROVISIONING_PERMISSIONS,
            &PRESENCE_PERMISSIONS,
            Some(hour),
            1_000
        ));
    }

    #[test]
    fn a_rate_limited_request_waits_for_a_day_from_its_first_limit_however_many_come() {
        assert!(rate_limited_run_waits(None, 5_000));
        assert!(rate_limited_run_waits(
            Some(5_000),
            5_000 + RATE_LIMITED_FOR_MS - 1
        ));
        assert!(!rate_limited_run_waits(
            Some(5_000),
            5_000 + RATE_LIMITED_FOR_MS
        ));
        assert!(!rate_limited_run_waits(Some(i64::MIN), i64::MAX));
    }

    #[test]
    fn a_repository_is_gone_only_on_a_second_look_a_minute_after_the_first() {
        assert_eq!(gone_look(None, 1_000), GoneLook::FirstSeen);
        assert_eq!(
            gone_look(Some(1_000), 1_000 + GONE_CONFIRM_MS - 1),
            GoneLook::TooSoon
        );
        assert_eq!(
            gone_look(Some(1_000), 1_000 + GONE_CONFIRM_MS),
            GoneLook::Confirmed
        );
        assert_eq!(
            gone_look(Some(1_000), 1_000 + GONE_SIGHTING_MAX_AGE_MS),
            GoneLook::Confirmed
        );
        // Older than that, it's a first sighting again.
        assert_eq!(
            gone_look(Some(1_000), 1_000 + GONE_SIGHTING_MAX_AGE_MS + 1),
            GoneLook::FirstSeen
        );
    }

    #[test]
    fn an_installation_is_healthy_only_when_it_answered_as_itself_and_unsuspended() {
        assert_eq!(
            installation_read(Some(200), true, Some(false)),
            InstallationRead::Healthy
        );
        assert_eq!(
            installation_read(Some(200), true, Some(true)),
            InstallationRead::Suspended
        );
        assert_eq!(
            installation_read(Some(404), false, None),
            InstallationRead::Removed
        );
        // Another installation's answer, a body with no `suspended_at`, no answer, a limit or a server's error: unread.
        for (status, matches, suspended) in [
            (Some(200), false, Some(false)),
            (Some(200), true, None),
            (None, true, Some(false)),
            (Some(403), true, Some(false)),
            (Some(429), true, Some(false)),
            (Some(500), true, Some(false)),
            (Some(301), true, Some(false)),
        ] {
            assert_eq!(
                installation_read(status, matches, suspended),
                InstallationRead::Unreadable,
                "{status:?} {matches} {suspended:?}"
            );
        }
    }

    #[test]
    fn gone_counts_only_while_the_installation_reads_healthy() {
        assert!(gone_may_count(InstallationRead::Healthy));
        for read in [
            InstallationRead::Suspended,
            InstallationRead::Removed,
            InstallationRead::Unreadable,
        ] {
            assert!(!gone_may_count(read), "{read:?}");
        }
    }

    #[test]
    fn a_rate_limited_creation_is_its_own_outcome_and_made_nothing() {
        for status in [403, 429] {
            assert_eq!(
                classify_creation(Some(status), false, false, true),
                Creation::RateLimited,
                "{status}"
            );
        }
        // Only a 403 or a 429 can be a limit. The others read as they always did.
        assert_eq!(
            classify_creation(Some(201), false, true, true),
            Creation::Created
        );
        assert_eq!(
            classify_creation(Some(500), false, false, true),
            Creation::Unknown
        );
    }

    #[test]
    fn settings_creation_turned_off_must_read_back_off() {
        assert_eq!(verify_ready(&EXPECTED, &ready()), Ok(()));
        let differs: [fn(&mut RepoSettings); 6] = [
            |s| s.has_issues = true,
            |s| s.has_wiki = true,
            |s| s.has_projects = true,
            |s| s.has_discussions = true,
            |s| s.allow_auto_merge = Some(true),
            |s| s.delete_branch_on_merge = Some(true),
        ];
        for change in differs {
            let mut observed = ready();
            change(&mut observed.settings);
            assert_eq!(
                missing_steps(&EXPECTED, &observed),
                Err(NotReady::SettingsDiffer)
            );
            assert_eq!(
                verify_ready(&EXPECTED, &observed),
                Err(NotReady::SettingsDiffer)
            );
        }
        // GitHub shows merge settings only to a token that can write contents. Not shown is no difference.
        let mut unseen = ready();
        unseen.settings.allow_auto_merge = None;
        unseen.settings.delete_branch_on_merge = None;
        assert_eq!(verify_ready(&EXPECTED, &unseen), Ok(()));
        assert_eq!(NotReady::SettingsDiffer.code(), "settings_differ");
    }

    #[test]
    fn workflows_that_can_write_or_approve_are_narrowed_at_setup_and_a_difference_after() {
        for workflow in [
            WorkflowPermissions {
                default: "write".to_string(),
                can_approve_pull_request_reviews: false,
            },
            WorkflowPermissions {
                default: "read".to_string(),
                can_approve_pull_request_reviews: true,
            },
            WorkflowPermissions {
                default: "?".to_string(),
                can_approve_pull_request_reviews: false,
            },
        ] {
            let observed = Observed {
                workflow,
                ..ready()
            };
            assert_eq!(
                missing_steps(&EXPECTED, &observed),
                Ok(vec![SetupStep::RestrictWorkflowPermissions])
            );
            assert_eq!(
                verify_ready(&EXPECTED, &observed),
                Err(NotReady::WorkflowPermissionsDiffer)
            );
        }
        assert_eq!(
            NotReady::WorkflowPermissionsDiffer.code(),
            "workflow_permissions_differ"
        );
    }

    #[test]
    fn a_provisioning_token_is_used_only_if_it_is_exactly_what_was_asked_for() {
        const NOW: i64 = 1_000_000;
        let asked = PROVISIONING_PERMISSIONS;
        let hour = NOW + 60 * 60 * 1000;
        assert!(provisioning_token_matches(
            Some(9001),
            &[9001],
            &asked,
            Some(hour),
            NOW
        ));
        // The creation token reaches the installation's repositories, since its own doesn't exist yet.
        assert!(provisioning_token_matches(
            None,
            &[],
            &asked,
            Some(hour),
            NOW
        ));
        // Another repository, or more than the one.
        assert!(!provisioning_token_matches(
            Some(9001),
            &[9002],
            &asked,
            Some(hour),
            NOW
        ));
        assert!(!provisioning_token_matches(
            Some(9001),
            &[9001, 9002],
            &asked,
            Some(hour),
            NOW
        ));
        assert!(!provisioning_token_matches(
            Some(9001),
            &[],
            &asked,
            Some(hour),
            NOW
        ));
        // Wider, narrower, or different permissions.
        let wider = [asked[0], asked[1], ("contents", "write")];
        assert!(!provisioning_token_matches(
            Some(9001),
            &[9001],
            &wider,
            Some(hour),
            NOW
        ));
        assert!(!provisioning_token_matches(
            Some(9001),
            &[9001],
            &asked[..1],
            Some(hour),
            NOW
        ));
        let read_only = [("administration", "read"), ("metadata", "read")];
        assert!(!provisioning_token_matches(
            Some(9001),
            &[9001],
            &read_only,
            Some(hour),
            NOW
        ));
        // No expiry, one already past, or one further off than GitHub gives.
        assert!(!provisioning_token_matches(
            Some(9001),
            &[9001],
            &asked,
            None,
            NOW
        ));
        assert!(!provisioning_token_matches(
            Some(9001),
            &[9001],
            &asked,
            Some(NOW),
            NOW
        ));
        assert!(!provisioning_token_matches(
            Some(9001),
            &[9001],
            &asked,
            Some(NOW + TOKEN_LIFE_MAX_MS + 1),
            NOW
        ));
    }

    /// The parameters GitHub added, beside the ones setup sent, to podsterdev/hello-world's `podster-review` (ruleset
    /// 27664140) as read back on 2026-12-12.
    fn hello_world_defaults() -> Vec<(String, String, RuleParameter)> {
        use RuleParameter::{Bool, Fields, Texts};
        vec![
            param("pull_request", "required_reviewers", Texts(vec![])),
            param(
                "pull_request",
                "allowed_merge_methods",
                Texts(vec!["merge".into(), "squash".into(), "rebase".into()]),
            ),
            param(
                "pull_request",
                "dismissal_restriction",
                Fields(vec![
                    ("allowed_actors".into(), Texts(vec![])),
                    ("enabled".into(), Bool(false)),
                ]),
            ),
            param(
                "pull_request",
                "require_extra_approval_for_unattributed_changes",
                Bool(true),
            ),
        ]
    }

    #[test]
    fn a_review_ruleset_as_github_reads_it_back_is_ready_and_its_defaults_changed_are_not() {
        use RuleParameter::{Bool, Fields, Other, Texts};
        let with = |extra: Vec<(String, String, RuleParameter)>| {
            let mut parameters = review_parameters();
            parameters.extend(extra);
            Observed {
                rulesets: with_branch_rules(vec![
                    Ruleset {
                        rule_parameters: parameters,
                        ..review()
                    },
                    update(),
                ]),
                ..ready()
            }
        };
        assert_eq!(
            verify_ready(&EXPECTED, &with(hello_world_defaults())),
            Ok(())
        );
        let changed = |name: &str, value: RuleParameter| {
            hello_world_defaults()
                .into_iter()
                .map(|p| {
                    if p.1 == name {
                        (p.0, p.1, value.clone())
                    } else {
                        p
                    }
                })
                .collect::<Vec<_>>()
        };
        let restriction = |enabled: bool, actors: Vec<String>| {
            Fields(vec![
                ("allowed_actors".into(), Texts(actors)),
                ("enabled".into(), Bool(enabled)),
            ])
        };
        for (i, extra) in [
            changed("dismissal_restriction", restriction(true, vec![])),
            changed(
                "dismissal_restriction",
                restriction(false, vec!["someone".into()]),
            ),
            changed(
                "dismissal_restriction",
                Fields(vec![("enabled".into(), Bool(false))]),
            ),
            changed(
                "dismissal_restriction",
                Fields(vec![
                    ("allowed_actors".into(), Texts(vec![])),
                    ("enabled".into(), Bool(false)),
                    ("extra".into(), Bool(false)),
                ]),
            ),
            changed("dismissal_restriction", Other),
            changed(
                "require_extra_approval_for_unattributed_changes",
                Bool(false),
            ),
            changed("require_extra_approval_for_unattributed_changes", Other),
        ]
        .into_iter()
        .enumerate()
        {
            assert_eq!(
                verify_ready(&EXPECTED, &with(extra)),
                Err(NotReady::RulesetDiffers),
                "case {i}"
            );
        }
    }

    #[test]
    fn every_parameter_setup_sends_must_read_back_as_sent() {
        for (rule_type, name) in SENT {
            assert!(
                matches!(wanted(rule_type, name), Some(Wanted::Sent(_))),
                "{rule_type}.{name}"
            );
        }
    }

    #[test]
    fn a_rule_loosened_or_changed_by_a_parameter_is_never_ready() {
        use RuleParameter::{Bool, Int, Other, Texts};
        // As GitHub reads them back with its own defaults, they are ready: on a managed repository and on a copy.
        let defaults = Observed {
            rulesets: with_branch_rules(vec![
                Ruleset {
                    rule_parameters: [
                        review_parameters(),
                        vec![
                            param(
                                "pull_request",
                                "allowed_merge_methods",
                                Texts(vec!["squash".into(), "merge".into(), "rebase".into()]),
                            ),
                            param(
                                "pull_request",
                                "automatic_copilot_code_review_enabled",
                                Bool(false),
                            ),
                            param("pull_request", "required_reviewers", Texts(vec![])),
                            param(
                                "required_status_checks",
                                "do_not_enforce_on_create",
                                Bool(false),
                            ),
                        ],
                    ]
                    .concat(),
                    ..review()
                },
                Ruleset {
                    rule_parameters: vec![param(
                        "update",
                        "update_allows_fetch_and_merge",
                        Bool(false),
                    )],
                    ..update()
                },
            ]),
            ..ready()
        };
        assert_eq!(verify_ready(&EXPECTED, &defaults), Ok(()));
        let copy = |update: Ruleset| Observed {
            rulesets: with_branch_rules(vec![update, pr_branches()]),
            ..ready()
        };
        let fetch_merge = |allowed: bool| Ruleset {
            rule_parameters: vec![param(
                "update",
                "update_allows_fetch_and_merge",
                Bool(allowed),
            )],
            ..update()
        };
        assert_eq!(verify_ready(&COPY, &copy(fetch_merge(false))), Ok(()));

        // The update rule allowing fetch-and-merge, on a copy and on a managed repository.
        assert_eq!(
            verify_ready(&COPY, &copy(fetch_merge(true))),
            Err(NotReady::RulesetDiffers)
        );
        let managed = Observed {
            rulesets: with_branch_rules(vec![review(), fetch_merge(true)]),
            ..ready()
        };
        assert_eq!(
            verify_ready(&EXPECTED, &managed),
            Err(NotReady::RulesetDiffers)
        );
        // A parameter Podster doesn't know, on any rule, and one on a rule that has none.
        for update in [
            Ruleset {
                rule_parameters: vec![param("update", "something_new", Bool(false))],
                ..update()
            },
            Ruleset {
                rule_parameters: vec![param("update", "update_allows_fetch_and_merge", Other)],
                ..update()
            },
            Ruleset {
                rule_parameters: vec![
                    param("update", "update_allows_fetch_and_merge", Bool(false)),
                    param("update", "update_allows_fetch_and_merge", Bool(false)),
                ],
                ..update()
            },
            // A parameter of a rule the ruleset doesn't have.
            Ruleset {
                rule_parameters: vec![param(
                    "deletion",
                    "update_allows_fetch_and_merge",
                    Bool(false),
                )],
                ..update()
            },
        ] {
            assert_eq!(
                verify_ready(&COPY, &copy(update)),
                Err(NotReady::RulesetDiffers)
            );
        }
        let pr_with = |name: &str| Observed {
            rulesets: with_branch_rules(vec![
                update(),
                Ruleset {
                    rule_parameters: vec![param("creation", name, Bool(false))],
                    ..pr_branches()
                },
            ]),
            ..ready()
        };
        assert_eq!(
            verify_ready(&COPY, &pr_with("anything")),
            Err(NotReady::RulesetDiffers)
        );

        // The review ruleset: each parameter setup sends changed, or missing, and each default changed.
        let review_with = |change: &dyn Fn(&mut Vec<(String, String, RuleParameter)>)| {
            let mut parameters = review_parameters();
            change(&mut parameters);
            Observed {
                rulesets: with_branch_rules(vec![
                    Ruleset {
                        rule_parameters: parameters,
                        ..review()
                    },
                    update(),
                ]),
                ..ready()
            }
        };
        let set = |name: &'static str, value: RuleParameter| {
            move |p: &mut Vec<(String, String, RuleParameter)>| {
                for entry in p.iter_mut().filter(|e| e.1 == name) {
                    entry.2 = value.clone();
                }
            }
        };
        let changes: Vec<Box<dyn Fn(&mut Vec<(String, String, RuleParameter)>)>> = vec![
            Box::new(set("required_approving_review_count", Int(1))),
            Box::new(set("dismiss_stale_reviews_on_push", Bool(true))),
            Box::new(set("require_code_owner_review", Bool(true))),
            Box::new(set("require_last_push_approval", Bool(true))),
            Box::new(set("required_review_thread_resolution", Bool(true))),
            Box::new(set("strict_required_status_checks_policy", Bool(true))),
            Box::new(set("required_approving_review_count", Other)),
            Box::new(|p| p.retain(|e| e.1 != "required_approving_review_count")),
            Box::new(|p| p.retain(|e| e.1 != "strict_required_status_checks_policy")),
            Box::new(|p| {
                p.push(param(
                    "required_status_checks",
                    "do_not_enforce_on_create",
                    Bool(true),
                ))
            }),
            Box::new(|p| {
                p.push(param(
                    "pull_request",
                    "allowed_merge_methods",
                    Texts(vec!["squash".into()]),
                ))
            }),
            Box::new(|p| {
                p.push(param(
                    "pull_request",
                    "automatic_copilot_code_review_enabled",
                    Bool(true),
                ))
            }),
            Box::new(|p| p.push(param("pull_request", "required_reviewers", Other))),
        ];
        for (i, change) in changes.iter().enumerate() {
            assert_eq!(
                verify_ready(&EXPECTED, &review_with(change)),
                Err(NotReady::RulesetDiffers),
                "case {i}"
            );
        }
        // A copy's pre-2026-12-02 review ruleset is removed only when its parameters are as setup made them too.
        let legacy = |parameters: Vec<(String, String, RuleParameter)>| Observed {
            rulesets: with_branch_rules(vec![
                Ruleset {
                    rule_parameters: parameters,
                    ..legacy_review()
                },
                update(),
                pr_branches(),
            ]),
            ..ready()
        };
        assert_eq!(
            copy_review_repair(&COPY, &legacy(review_parameters())),
            Some(31)
        );
        let mut as_github = review_parameters();
        as_github.extend(hello_world_defaults());
        assert_eq!(copy_review_repair(&COPY, &legacy(as_github)), Some(31));
        let mut loosened = review_parameters();
        loosened.push(param(
            "required_status_checks",
            "do_not_enforce_on_create",
            Bool(true),
        ));
        assert_eq!(copy_review_repair(&COPY, &legacy(loosened.clone())), None);
        assert_eq!(
            verify_ready(&COPY, &legacy(loosened)),
            Err(NotReady::RulesetDiffers)
        );
    }
}

/// What an operator's recheck of a room's repository read (M5 step 7b).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecheckRead {
    /// Everything read back is exactly what provisioning set, and the default branch is the link's.
    ExactlyRight,
    /// A definite difference, with its reason code.
    Differs(&'static str),
    /// No definite answer.
    CouldNotRead,
}

/// What a recheck does to the link.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Recheck {
    /// Nothing to change: a ready link read back exactly right, or a suspended one, which isn't lifted here.
    Unchanged,
    /// Ready, and read back with a definite difference: degraded now, for this reason, as the scheduled read and a
    /// merge would. An operator's way to make Podster stop after a takedown done by hand on GitHub.
    Degrade(&'static str),
    /// Degraded, and read back exactly right: ready again.
    MakeReady,
    /// Still degraded, for this reason now.
    StillDegraded(&'static str),
    /// Nothing can be said, and nothing changes.
    Unavailable,
}

/// Decides an operator's recheck, from the same read-back the merge job and the scheduled read use. A degraded link
/// becomes ready only on a read-back that is exactly right. A ready link is degraded on a definite difference, and stays
/// as it is when it reads back right. A suspended link isn't lifted here. `read` is `None` when no read was made, which,
/// like a read that couldn't be made, changes nothing and says so.
pub fn decide_recheck(
    status: crate::repositories::LinkStatus,
    read: Option<RecheckRead>,
) -> Recheck {
    use crate::repositories::LinkStatus;
    match (status, read) {
        (LinkStatus::Suspended, _) | (LinkStatus::Ready, Some(RecheckRead::ExactlyRight)) => {
            Recheck::Unchanged
        }
        (LinkStatus::Ready, Some(RecheckRead::Differs(reason))) => Recheck::Degrade(reason),
        (LinkStatus::Ready, Some(RecheckRead::CouldNotRead) | None) => Recheck::Unavailable,
        (LinkStatus::Degraded, Some(RecheckRead::ExactlyRight)) => Recheck::MakeReady,
        (LinkStatus::Degraded, Some(RecheckRead::Differs(reason))) => {
            Recheck::StillDegraded(reason)
        }
        (LinkStatus::Degraded, Some(RecheckRead::CouldNotRead) | None) => Recheck::Unavailable,
    }
}

/// How many requests for a repository are accepted in [`REPOSITORY_REQUEST_WINDOW_MS`], for one organization and,
/// separately, for one person who asks (both proposed). Every organization may have managed repositories unless an
/// operator took that back (the owner's decision of 2026-11-11, "No gate, with limits"), so these hold abuse instead of
/// an approval. A retry of a failed setup and a replayed request are the same request and count once. A request that
/// replaces a failed one (issue 741) is a new request and takes a place of its own: see [`request_place`].
pub const MAX_REPOSITORY_REQUESTS_PER_DAY: i64 = 5;

/// The place a request holds in the daily counts. A room's first request holds the room's own place, by its ID, as every
/// request before issue 741 did. One that replaces a failed request holds a place named for the room and the request it
/// replaces, so it counts again, and the failed request's place stays: nothing is ever given back. A failed request is
/// replaced at most once, so each replacement's place is its own.
pub fn request_place(room: &str, replaces: Option<&str>) -> String {
    match replaces {
        None => room.to_string(),
        Some(replaced) => format!("{room}/{replaced}"),
    }
}
/// The rolling window the cap counts over: 24 hours.
pub const REPOSITORY_REQUEST_WINDOW_MS: i64 = 24 * 60 * 60 * 1000;

/// `repository_request_limit`: the organization, or the person asking, has had its requests for the day accepted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RequestLimitReached;

impl RequestLimitReached {
    // codes: errors
    pub fn code(self) -> &'static str {
        "repository_request_limit"
    }
}

/// The oldest stamp still inside the window at `now`: a request stamped at it or later counts, and one stamped earlier
/// has left. The one edge of the window: [`repository_request_allowed`] counts by it, and the Principal deletes the
/// places stamped before it.
pub fn repository_request_window_start(now: i64) -> i64 {
    now.saturating_sub(REPOSITORY_REQUEST_WINDOW_MS)
        .saturating_add(1)
}

/// Whether one more request for a repository is accepted. `accepted_at` are the times of the requests already
/// accepted for other rooms, for the organization or for the person, whichever is being counted; one from this room is
/// never among them, so asking again for the same room is always allowed here. Only those inside the window count.
pub fn repository_request_allowed(
    accepted_at: &[i64],
    now: i64,
) -> Result<(), RequestLimitReached> {
    let start = repository_request_window_start(now);
    let recent = accepted_at.iter().filter(|at| **at >= start).count();
    if recent as i64 >= MAX_REPOSITORY_REQUESTS_PER_DAY {
        Err(RequestLimitReached)
    } else {
        Ok(())
    }
}

/// Whether a room holds a place in one count, an organization's or a person's, after asking now. `holds` says the room
/// already has a place there that hasn't left the window: it keeps it, whatever the count, since it adds no room.
/// Otherwise it takes one only if [`repository_request_allowed`] allows, on the stamps of the other rooms' places. A
/// place is never given back, so this only ever errs towards refusing.
pub fn repository_place_held(holds: bool, others_stamped_at: &[i64], now: i64) -> bool {
    holds || repository_request_allowed(others_stamped_at, now).is_ok()
}

/// Whether an organization holds the provisioning delegation, from what its record says: held unless an operator
/// explicitly took it back. No record means held.
pub fn organization_delegated(recorded: Option<bool>) -> bool {
    recorded != Some(false)
}

/// The literal entry in a deployment's list of repository requesters that stands for every test person.
pub const TEST_PEOPLE_ENTRY: &str = "test-people";

/// The literal entry that stands for the deployment's operators: the people its own configuration names as Podster
/// operators. A deployment gets them only by writing this entry. They're never implied.
pub const OPERATORS_ENTRY: &str = "operators";

/// What every test person's ID starts with: `per_` and the `e2e_` the gateway's secret-protected test sign-up gives
/// its users' IDs, which no other sign-up produces. The ID is the verified caller's, from the gateway's assertion,
/// never anything a client sends.
pub const TEST_PERSON_PREFIX: &str = "per_e2e_";

/// The longest person ID a list entry may be. Longer is malformed.
const MAX_REQUESTER_ID: usize = 128;

/// Whether an ID is a test person's: made by the test sign-up.
pub fn is_test_person(person_id: &str) -> bool {
    person_id.len() > TEST_PERSON_PREFIX.len() && person_id.starts_with(TEST_PERSON_PREFIX)
}

/// Whether a list entry is shaped like a person's ID: `per_`, then letters, digits, `_` or `-`.
fn person_id_entry(entry: &str) -> bool {
    entry.len() <= MAX_REQUESTER_ID
        && entry.strip_prefix("per_").is_some_and(|rest| {
            !rest.is_empty()
                && rest
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        })
}

/// Who a deployment lets ask for a room's repository, or retry its setup: a deployment's setting, beside the rule
/// that it's a person who is the room's owner or a room admin (added by the architect on 2026-11-11, after M5's
/// security review). It narrows who may ask and never widens it. Nothing else reads it: grants, tokens, merges and
/// reads of a repository a room already has don't.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RepositoryRequesters {
    /// The setting is absent: the feature's ordinary rules apply to everyone.
    Everyone,
    /// The setting is present: only these may ask. Empty with no test people is nobody.
    Only {
        /// Person IDs, exactly as listed.
        people: Vec<String>,
        /// Whether the list holds [`TEST_PEOPLE_ENTRY`]: every test person may ask.
        test_people: bool,
        /// Whether the list holds [`OPERATORS_ENTRY`]: every operator the deployment names may ask.
        operators: bool,
    },
}

/// What a deployment's configuration holds under a setting's name, as the Worker found it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Configured<'a> {
    /// Nothing is bound under the name.
    Absent,
    /// A string is bound under it.
    Text(&'a str),
    /// Something is bound under it that isn't a string, or it couldn't be read: a list, a number, an object, a
    /// binding of another kind, an error.
    Unreadable,
}

impl RepositoryRequesters {
    /// Reads the setting from what the Worker found under its name. Only a name with nothing bound is "unset", which
    /// is everyone. A string is read by [`RepositoryRequesters::parse`]. Anything else is nobody: a setting that is
    /// there and can't be read as text was meant to narrow who may ask, so it never widens it.
    pub fn read(configured: Configured) -> Self {
        match configured {
            Configured::Absent => RepositoryRequesters::Everyone,
            Configured::Text(value) => Self::parse(Some(value)),
            Configured::Unreadable => Self::nobody(),
        }
    }

    /// Nobody may ask.
    pub fn nobody() -> Self {
        RepositoryRequesters::Only {
            people: Vec::new(),
            test_people: false,
            operators: false,
        }
    }

    /// Reads the setting. Absent is everyone. Present, it's entries separated by commas, each a person's ID,
    /// [`TEST_PEOPLE_ENTRY`] or [`OPERATORS_ENTRY`], with spaces around an entry ignored. Anything else is nobody, the
    /// whole list with it: an empty value, an empty entry, an entry of any other shape or an unknown word. So a slip
    /// in the setting closes requests and never opens them. An operator isn't implied, and neither is anyone else.
    pub fn parse(configured: Option<&str>) -> Self {
        let Some(configured) = configured else {
            return RepositoryRequesters::Everyone;
        };
        let mut people = Vec::new();
        let mut test_people = false;
        let mut operators = false;
        for entry in configured.split(',').map(|entry| entry.trim_matches(' ')) {
            if entry == TEST_PEOPLE_ENTRY {
                test_people = true;
            } else if entry == OPERATORS_ENTRY {
                operators = true;
            } else if person_id_entry(entry) {
                people.push(entry.to_string());
            } else {
                return Self::nobody();
            }
        }
        RepositoryRequesters::Only {
            people,
            test_people,
            operators,
        }
    }

    /// Whether this person may ask, as far as the deployment's setting goes. `person_id` is the verified caller's,
    /// and a person's: the caller's kind is the policy's to check first. `deployment_operators` is the people the
    /// deployment's own configuration names as operators, read by the Worker and never from a caller. It counts
    /// only if the list holds [`OPERATORS_ENTRY`], and an empty one names nobody.
    pub fn allows(&self, person_id: &str, deployment_operators: &[&str]) -> bool {
        match self {
            RepositoryRequesters::Everyone => true,
            RepositoryRequesters::Only {
                people,
                test_people,
                operators,
            } => {
                !person_id.is_empty()
                    && ((*test_people && is_test_person(person_id))
                        || (*operators && deployment_operators.contains(&person_id))
                        || people.iter().any(|listed| listed == person_id))
            }
        }
    }
}

#[cfg(test)]
mod recheck_tests {
    use super::*;
    use crate::repositories::LinkStatus;

    #[test]
    fn only_a_degraded_link_read_back_exactly_right_becomes_ready() {
        assert_eq!(
            decide_recheck(LinkStatus::Degraded, Some(RecheckRead::ExactlyRight)),
            Recheck::MakeReady
        );
        assert_eq!(
            decide_recheck(
                LinkStatus::Degraded,
                Some(RecheckRead::Differs("bypass_differs"))
            ),
            Recheck::StillDegraded("bypass_differs")
        );
        for unread in [Some(RecheckRead::CouldNotRead), None] {
            assert_eq!(
                decide_recheck(LinkStatus::Degraded, unread),
                Recheck::Unavailable
            );
        }
        // A ready link: degraded on a definite difference, left as it is when it reads right, and unread is unavailable.
        assert_eq!(
            decide_recheck(
                LinkStatus::Ready,
                Some(RecheckRead::Differs("repository_gone"))
            ),
            Recheck::Degrade("repository_gone")
        );
        assert_eq!(
            decide_recheck(LinkStatus::Ready, Some(RecheckRead::ExactlyRight)),
            Recheck::Unchanged
        );
        for unread in [Some(RecheckRead::CouldNotRead), None] {
            assert_eq!(
                decide_recheck(LinkStatus::Ready, unread),
                Recheck::Unavailable
            );
        }
        for status in [LinkStatus::Suspended] {
            for read in [
                Some(RecheckRead::ExactlyRight),
                Some(RecheckRead::Differs("x")),
                Some(RecheckRead::CouldNotRead),
                None,
            ] {
                assert_eq!(
                    decide_recheck(status, read),
                    Recheck::Unchanged,
                    "{status:?}"
                );
            }
        }
    }
}
