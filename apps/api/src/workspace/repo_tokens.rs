//! `get_repo_access`: a short-lived token for the room's one repository, for the agent a task is assigned to (M5 step 6,
//! ADR 0009, which is proposed). The rest of the room never sees one.
//!
//! **Authority.** `podster_policy::repositories::authorize_repo_access` runs first, so a task the caller can't see answers
//! as one that doesn't exist. Then `podster_core::repo_access::decide_access`, on the room's current rows and two answers
//! from `Principal`s: whether the room's owner still holds the repository's delegation, and whether the person who linked
//! the agent's credential is still in its organization. A grant counts only while its giver is that holder, read from
//! current authority, never from the grant list's display `state`. Nothing about the organization, the installation or
//! the repository comes from the caller, who names only the task.
//!
//! **The token.** It's minted through [`TokenIssuer`] with the agent-token App, narrowed to the link's repository ID and
//! `TokenPermissions::AGENT`, and checked with `minted_token_matches` before anyone sees it. Anything else is revoked and
//! refused. The room keeps it sealed under `REPO_TOKEN_KEY`, with the room, repository, grant, agent and task bound as
//! associated data, for at most its hour and only so it can be revoked. It never goes into an event, a log, D1, the
//! outbox, the idempotency store or an error, and the gateway only passes the answer through.
//!
//! **No idempotency record.** A stored answer would be a second copy of the token. The command is idempotent by
//! coalescing instead: one live token per agent and task, a repeat call gets the held one until 5 minutes before it
//! expires, and then a new one replaces it and the old one is revoked.
//!
//! **Order: decide, lease, read back, mint, commit.** The first transaction decides and takes a lease row. The unique
//! index on a lease per agent and task means a concurrent call sees it and is refused `repo_access_busy`, so two mints
//! can't happen. Then the repository's protections are read back, by the same read and judgement as the daily
//! readiness read and a merge (`Workspace::readiness`), and `core::repo_access::decide_mint_recheck` decides on it: only
//! a read that is exactly right lets the mint go on. A definite difference, such as a rule removed or a bypass actor
//! added, degrades the link through `merges::degrade`, which marks every token held on it for revocation, and refuses
//! `repo_not_ready`; a read that couldn't be made refuses `provider_unavailable` and changes nothing. Either way the
//! lease goes and nothing is minted. A held token with time left is returned without any of this, so it reads nothing.
//! The read has a deadline inside the lease, and past it counts as unread. After a read that passed, the mint goes on
//! only while the lease is still this call's with [`MINT_LEASE_MARGIN_MS`] left (`core::lease_left_for_mint`), so a
//! lease taken as abandoned during a slow read never leads to a second live token. A read-back that passed may stand
//! for the same repository's next mint for `READ_BACK_REUSE_MS` (proposed), kept in the object's durable storage and
//! stamped with the link's `updated_at`: a degrade, a link made ready again, or any read that isn't exactly right ends
//! it. Then the mint, outside any transaction. The second transaction decides again on current state, checks the
//! lease is still this call's, and commits the sealed token, the replaced one's revocation and the event together. If it
//! refuses or fails, the minted token is revoked at once, and if that fails it's queued for the alarm. A Worker that dies
//! between the mint and the commit leaves a token nobody holds, which lives out its hour: the one acknowledged gap.
//!
//! **Revocation.** Each cascade that ends a token's authority marks it in its own transaction, through
//! `store::mark_stale_repo_tokens`. The alarm revokes marked tokens with `DELETE /installation/token`, retrying with
//! backoff until the token would have expired anyway, and removes the rows. A failed revoke never holds up the cascade.
use super::merges::{degrade, Readiness};
use super::*;
use crate::github::{AgentConfig, AgentTokens, Failure, Minted, Revoked, TokenIssuer};
use podster_core::provisioning::RecheckRead;
use podster_core::repo_access::{
    decide_access, decide_mint_recheck, lease_left_for_mint, mint_needs_recheck,
    minted_token_matches, read_back_reusable, AccessCheck, AccessRefusal, Budget, Deadline,
    HeldToken, LeaseLeft, MintBlock, ReadBack, TokenPermissions, MINT_LEASE_MARGIN_MS,
};
use podster_core::repo_grants::Grant;
use podster_core::repositories::{GrantAction, LinkStatus, RequestState};
use podster_egress::endpoint::{open_labeled, parse_key, seal_labeled};
use podster_policy::repositories::{authorize_repo_access, GrantStanding};

/// Erased with a deleted room's content (`room_delete::erase_if_due`), before the core tables. Each mint time names the
/// agent it was minted for. Every token has expired by the erasure, 7 days on, and `repo_token_upkeep` deletes each within
/// an hour of its expiry; emptying them here too is defence in depth.
pub(super) const ERASED: &[&str] = &["repo_token", "repo_token_mint"];

/// The Worker secret holding the sealing key, 64 hex characters. The owner sets it. Unset, nothing is minted.
pub(super) const KEY_SECRET: &str = "REPO_TOKEN_KEY";
/// **Proposed:** mints an agent may cause in a room in an hour, renewals included. A token lives an hour and is renewed
/// after 55 minutes, so an agent on one task needs about one an hour, and a handful of tasks fit well inside this.
///
/// These caps also bound the provisioning App's spend. Each attempt is counted when its lease is taken, before the
/// read-back, so a read that fails or is refused counts too. A read-back is up to 12 calls on the provisioning App's
/// installation, whose hourly budget the whole organization shares, unless one from the last `READ_BACK_REUSE_MS`
/// stands. At most about 60 read-backs a room an hour, so a handful of busy rooms could use a real share of it.
pub(super) const MINTS_PER_AGENT_HOUR: i64 = 10;
/// **Proposed:** mints a room may cause in an hour. The agent-token App's installation has 5,000 requests an hour for
/// the whole organization, and every room shares them.
pub(super) const MINTS_PER_ROOM_HOUR: i64 = 60;
const HOUR_MS: i64 = 3_600_000;
/// How long a lease holds. The read-back before a mint is up to 12 calls at 10 seconds each (a provisioning token, the
/// repository's reads, a presence check and its token, and the revocations), so it's cut off at
/// [`RECHECK_DEADLINE_MS`] and counts as unread. The mint after it needs [`MINT_LEASE_MARGIN_MS`] still left: signing
/// the App's JWT and the mint's one call.
const LEASE_MS: i64 = 2 * 60_000;
/// How long the read-back before a mint may take in all: the lease less 20 seconds, which leaves the margin the mint
/// needs and 5 seconds over.
const RECHECK_DEADLINE_MS: i64 = LEASE_MS - 20_000;
// A read cut off at its deadline still leaves the mint its margin inside the lease. Changing any of the three values
// can't break that silently.
const _: () = assert!(RECHECK_DEADLINE_MS + MINT_LEASE_MARGIN_MS < LEASE_MS);
/// The key in the room's durable storage holding the read-back a mint may reuse, for one repository. No schema step.
fn read_back_key(repo_id: i64) -> String {
    format!("repo_token_read_back:{repo_id}")
}

/// Ends the read-back a mint may reuse for a repository. A failure is logged: the link's stamp still ends it on a
/// degrade, and it ends by itself within the minute.
pub(super) async fn forget_read_back(state: &State, repo_id: i64) {
    if state
        .storage()
        .delete(&read_back_key(repo_id))
        .await
        .is_err()
    {
        console_error!(
            "{}",
            json!({ "event": "repo_token.read_back_not_forgotten", "repo": repo_id })
        );
    }
}

/// What a read-back for agents' tokens came to: a kept one that stood, from when it was made, or a read just made.
pub(super) enum TokenReadBack {
    Kept { at: i64 },
    Read(Readiness),
}

/// The deadline for the read-back. Test builds can shorten it by a table only a test can make.
fn recheck_deadline_ms(sql: &SqlStorage) -> i64 {
    #[cfg(feature = "failpoints")]
    if let Some(ms) = rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_mint_recheck_deadline'",
        vec![],
    )
    .ok()
    .filter(|found| !found.is_empty())
    .and_then(|_| rows(sql, "SELECT ms FROM test_mint_recheck_deadline", vec![]).ok())
    .and_then(|found| found.first().and_then(|row| row["ms"].as_i64()))
    {
        return ms.min(RECHECK_DEADLINE_MS);
    }
    #[cfg(not(feature = "failpoints"))]
    let _ = sql;
    RECHECK_DEADLINE_MS
}
const REVOKE_FIRST_WAIT_MS: i64 = 60_000;
const REVOKE_LONGEST_WAIT_MS: i64 = 15 * 60_000;
/// Revocations one alarm attempts, so a room with many doesn't run long.
const REVOKES_PER_ALARM: i64 = 10;
/// A token GitHub says lives longer than this isn't what the agent-token App mints, and is refused.
const LONGEST_LIFE_MS: i64 = HOUR_MS + 60_000;

fn unavailable() -> ApiError {
    ApiError::api(503, "repo_access_unavailable")
}

fn busy() -> ApiError {
    ApiError::api(409, "repo_access_busy")
}

/// The associated data a token is sealed under. A sealed copy opens only for the same room, repository, grant, agent
/// and task, so a row moved to another can't be opened there.
fn label(room: &str, repo: i64, grant: &str, agent: &str, task: &str) -> String {
    format!("repo-token:{room}:{repo}:{grant}:{agent}:{task}")
}

/// The agent-token App's configuration. Test builds can override one room's variables by a table only a test can make,
/// so a test can show a misconfiguration refused end to end.
fn agent_config(env: &Env, sql: &SqlStorage) -> Option<AgentConfig> {
    #[cfg(feature = "failpoints")]
    if let Some(found) = rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_github_vars'",
        vec![],
    )
    .ok()
    .filter(|found| !found.is_empty())
    .and_then(|_| rows(sql, "SELECT name, value FROM test_github_vars", vec![]).ok())
    {
        let overrides: std::collections::HashMap<String, String> = found
            .iter()
            .filter_map(|r| Some((text(&r["name"])?, text(&r["value"])?)))
            .collect();
        return AgentConfig::from_lookup(&|name: &str| {
            overrides
                .get(name)
                .cloned()
                .or_else(|| crate::github::lookup(env, name))
        });
    }
    #[cfg(not(feature = "failpoints"))]
    let _ = sql;
    AgentConfig::from_env(env)
}

/// The label a stored row's token was sealed under.
fn row_label(room: &str, row: &Value) -> String {
    label(
        room,
        int(&row["provider_repo_id"]),
        row["grant_id"].as_str().unwrap_or_default(),
        row["agent_id"].as_str().unwrap_or_default(),
        row["task_id"].as_str().unwrap_or_default(),
    )
}

/// Turns each lease whose time is over into a `mint_unknown` record: the call that took it never came back, so a token
/// may have been minted that nobody holds and nothing can revoke. It stays, with an event of IDs, until any such token
/// would have expired: an hour after the lease ended.
fn abandon_leases(sql: &SqlStorage, now: i64) -> R<()> {
    for row in rows(
        sql,
        "SELECT id, agent_id, task_id FROM repo_token WHERE state = 'minting' AND lease_until <= ?",
        vec![now.into()],
    )? {
        record_unknown(sql, &row, now)?;
    }
    Ok(())
}

fn record_unknown(sql: &SqlStorage, row: &Value, now: i64) -> R<()> {
    let id = text(&row["id"]).unwrap_or_default();
    exec(sql, "UPDATE repo_token SET state = 'mint_unknown', expires_at = ?, lease_until = NULL WHERE id = ? AND state = 'minting'", vec![(now + LONGEST_LIFE_MS).into(), id.as_str().into()])?;
    store::record_event_about(
        sql,
        "repo_token.mint_unknown",
        &text(&row["agent_id"]).unwrap_or_default(),
        Some(&id),
        text(&row["task_id"]).as_deref(),
        &Transition::NONE,
        Vec::<String>::new(),
        now,
    )?;
    console_error!(
        "{}",
        json!({ "event": "repo_token.mint_unknown", "row": id })
    );
    Ok(())
}

/// The previous sealing key, set only while rotating: tried to open a sealed token when the current key can't, never
/// to seal. The owner removes it at least 65 minutes after rotating, when every token sealed under it has expired.
pub(super) const PREVIOUS_KEY_SECRET: &str = "REPO_TOKEN_KEY_PREVIOUS";

/// The sealing keys. `current` seals and opens; `previous` only opens. Their values are never logged.
#[derive(Clone)]
struct Keys {
    current: Option<Vec<u8>>,
    previous: Option<Vec<u8>>,
    /// The previous secret is set but isn't a well-formed key. Rows it might have sealed then wait, and are never
    /// dropped as unrevocable: a typo while rotating mustn't lose the tokens it was meant to keep revocable.
    previous_invalid: bool,
}

/// Which key opened a sealed token. The log may say which, and nothing more about a key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Opened {
    Current,
    Previous,
}

impl Keys {
    /// Whether a row neither key opens may be recorded as unrevocable and dropped: only when a current key is set and
    /// no previous secret is set but unreadable. Otherwise the row waits, since a key is missing, not gone.
    fn may_drop(&self) -> bool {
        self.current.is_some() && !self.previous_invalid
    }

    /// Opens a sealed token with the current key, then the previous one. `None` if neither opens it.
    fn open(&self, label: &str, sealed: &str) -> Option<(String, Opened)> {
        let try_with = |key: &Option<Vec<u8>>| {
            key.as_ref()
                .and_then(|key| open_labeled(key, label, sealed).ok())
        };
        try_with(&self.current)
            .map(|token| (token, Opened::Current))
            .or_else(|| try_with(&self.previous).map(|token| (token, Opened::Previous)))
    }
}

/// A secret's key, and whether the secret is set at all. One that's set and not a 64-hex key is logged as
/// `key_invalid`, naming which key and nothing else.
fn parse_secret(env: &Env, name: &str) -> (Option<Vec<u8>>, bool) {
    let Some(secret) = env.secret(name).ok().map(|s| s.to_string()) else {
        return (None, false);
    };
    let key = parse_key(&secret);
    if key.is_none() {
        console_error!(
            "{}",
            json!({ "event": "repo_token.key_invalid", "key": if name == KEY_SECRET { "current" } else { "previous" } })
        );
    }
    (key, true)
}

/// The sealing keys, if set and well-formed. Test builds can give one room its own pair, or none, by a table only a
/// test can make, as a deployment before the owner sets them, or while rotating, would have.
fn keys(env: &Env, sql: &SqlStorage) -> Keys {
    #[cfg(feature = "failpoints")]
    if let Some(found) = rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_repo_token_keys'",
        vec![],
    )
    .ok()
    .filter(|found| !found.is_empty())
    .and_then(|_| {
        rows(
            sql,
            "SELECT current, previous FROM test_repo_token_keys",
            vec![],
        )
        .ok()
    }) {
        let row = found.first();
        let pick = |name: &str| row.and_then(|r| r[name].as_str()).and_then(parse_key);
        let previous_set = row.is_some_and(|r| r["previous"].is_string());
        return Keys {
            current: pick("current"),
            previous: pick("previous"),
            previous_invalid: previous_set && pick("previous").is_none(),
        };
    }
    #[cfg(not(feature = "failpoints"))]
    let _ = sql;
    let (previous, previous_set) = parse_secret(env, PREVIOUS_KEY_SECRET);
    Keys {
        current: parse_secret(env, KEY_SECRET).0,
        previous_invalid: previous_set && previous.is_none(),
        previous,
    }
}

/// Records that a sealed token opens with neither key, and drops its row: it can't be revoked or returned, so it
/// mustn't sit there as if it were held. It lives out at most its hour. The event and the log carry the row's ID only.
fn drop_unopenable(sql: &SqlStorage, row: &Value, now: i64) -> R<()> {
    let id = text(&row["id"]).unwrap_or_default();
    exec(
        sql,
        "DELETE FROM repo_token WHERE id = ?",
        vec![id.as_str().into()],
    )?;
    store::record_event_about(
        sql,
        "repo_token.unrevocable",
        &text(&row["agent_id"]).unwrap_or_default(),
        Some(&id),
        text(&row["task_id"]).as_deref(),
        &Transition::NONE,
        Vec::<String>::new(),
        now,
    )?;
    console_error!(
        "{}",
        json!({ "event": "repo_token.unrevocable", "row": id })
    );
    Ok(())
}

/// A refusal from the decision, as the API answers it. Every code is fixed, and none carries a token.
fn refused(refusal: AccessRefusal) -> ApiError {
    match refusal {
        AccessRefusal::Grant(_) | AccessRefusal::NotAllowed | AccessRefusal::ControllerDeparted => {
            ApiError::api(403, refusal.code())
        }
        AccessRefusal::AccessRevoked => ApiError::access_revoked(),
        AccessRefusal::AgentDisconnected => ApiError::agent_disconnected(),
        AccessRefusal::DeadlineUnknown | AccessRefusal::BudgetUnknown => {
            ApiError::api(503, refusal.code())
        }
        _ => ApiError::api(409, refusal.code()),
    }
}

/// What the room learned from `Principal`s before deciding. Neither is ever taken from the request.
#[derive(Clone)]
struct Standing {
    /// Whether the grant's giver still holds the authority they gave it under, in the organization their role is in.
    giver: repositories::GiverRead,
    /// The person who linked the agent's credential hasn't left its organization since.
    controller_holds: bool,
}

/// What a decision on current rows came to.
enum Outcome {
    Refused(ApiError),
    /// Return the held token: its sealed copy, with what opens it.
    Reuse {
        token: String,
        expires_at: i64,
    },
    Mint(Lease),
}

/// A lease taken to mint: the row that holds it, and what the token is minted for.
#[derive(Clone)]
struct Lease {
    id: String,
    grant: String,
    repo_id: i64,
    /// The ready link's visibility, default branch and `updated_at`, for the read-back before the mint.
    public: bool,
    default_branch: String,
    link_stamp: i64,
}

/// The caller's `push` grant row that isn't revoked.
struct PushGrant {
    id: String,
    delegated_by: String,
    repo_id: i64,
    expires_at: Option<i64>,
    revoked_at: Option<i64>,
}

/// The rows a decision reads, owned so the `Grant` can borrow from them.
struct Inputs {
    task: Task,
    grant: Option<PushGrant>,
    request: Option<RequestState>,
    link: Option<(LinkStatus, i64, String)>,
    held: Option<(String, i64, String)>,
    public: bool,
    /// A person here through another organization than the room's. Push is an agent's alone, so this only says so twice.
    outside_person: bool,
}

fn read_inputs(sql: &SqlStorage, agent: &str, task_id: &str, now: i64) -> R<Option<Inputs>> {
    let Some(task) = load_task(sql, task_id)? else {
        return Ok(None);
    };
    // A live grant on the room's own repository first, then any other live one, then the newest: so an expired row
    // beside a live one never decides.
    let grant = rows(sql, "SELECT id, delegated_by, provider_repo_id, expires_at, revoked_at FROM provider_grant WHERE principal_id = ?1 AND action = 'push' AND revoked_at IS NULL
      ORDER BY (expires_at IS NULL OR expires_at > ?2) AND provider_repo_id IS (SELECT provider_repo_id FROM repo_link) DESC, (expires_at IS NULL OR expires_at > ?2) DESC, created_at DESC, id DESC", vec![agent.into(), now.into()])?
        .first()
        .and_then(|g| {
            Some(PushGrant {
                id: text(&g["id"])?,
                delegated_by: text(&g["delegated_by"])?,
                repo_id: g["provider_repo_id"].as_i64()?,
                expires_at: g["expires_at"].as_i64(),
                revoked_at: g["revoked_at"].as_i64(),
            })
        });
    let request = rows(sql, "SELECT state FROM repo_request", vec![])?
        .first()
        .and_then(|r| r["state"].as_str().and_then(RequestState::from_name));
    let link = rows(
        sql,
        "SELECT status, provider_repo_id, full_name FROM repo_link",
        vec![],
    )?
    .first()
    .and_then(|l| {
        Some((
            LinkStatus::from_name(l["status"].as_str()?)?,
            l["provider_repo_id"].as_i64()?,
            text(&l["full_name"])?,
        ))
    });
    let held = rows(sql, "SELECT sealed, expires_at, grant_id FROM repo_token WHERE agent_id = ? AND task_id = ? AND state = 'held'", vec![agent.into(), task_id.into()])?
        .first()
        .and_then(|h| Some((text(&h["sealed"])?, h["expires_at"].as_i64()?, text(&h["grant_id"])?)));
    Ok(Some(Inputs {
        task,
        grant,
        request,
        link,
        held,
        public: public_claims::is_public_participant(sql, agent)?,
        outside_person: repositories::is_outside_person(sql, agent)?,
    }))
}

/// Policy, then the core decision, on current rows. `Err` is the refusal to answer.
fn decide_now(
    sql: &SqlStorage,
    who: &Participant,
    task_id: &str,
    standing: &Standing,
    now: i64,
) -> R<std::result::Result<(Inputs, podster_core::repo_access::Access), ApiError>> {
    let caller = &who.caller;
    let Some(inputs) = read_inputs(sql, &caller.id, task_id, now)? else {
        return Ok(Err(ApiError::task_not_found()));
    };
    let grant = inputs.grant.as_ref().map(|g| Grant {
        id: &g.id,
        principal: &caller.id,
        provider_repo_id: g.repo_id,
        action: GrantAction::Push,
        delegated_by: &g.delegated_by,
        expires_at: g.expires_at,
        revoked_at: g.revoked_at,
    });
    // The giver's standing, from the room's rows as they are in this transaction and what their `Principal` said. If
    // the giver isn't the one that was asked about, nothing is decided on the answer.
    let holder = match &inputs.grant {
        Some(g) => match repositories::standing_giver(sql, &g.delegated_by, &standing.giver)? {
            Ok(holder) => holder,
            Err(repositories::GiverChanged) => {
                return Ok(Err(ApiError::api(503, "standing_unknown")))
            }
        },
        None => None,
    };
    let link_repo_id = inputs.link.as_ref().map(|(_, id, _)| *id);
    // Without a link there's no repository to hold a grant on. Policy then hides the task or refuses who's asking, and
    // the core decision names the missing link.
    let policy = GrantStanding {
        grant: grant.as_ref(),
        link_repo_id: link_repo_id.unwrap_or(0),
        delegation_holder: holder,
        through_public_claim: inputs.public,
        outside_person: inputs.outside_person,
        now,
    };
    if let Err(denial) = authorize_repo_access(caller, &inputs.task, &policy) {
        // An unlinked room's grant check would say `repo_not_linked`, which the core decision says better.
        if !(link_repo_id.is_none()
            && matches!(denial, podster_policy::repositories::RepoDenial::Grant(_)))
        {
            return Ok(Err(super::repositories::denied(denial)));
        }
    }
    let held = inputs
        .held
        .as_ref()
        .map(|(_, expires_at, grant_id)| HeldToken {
            expires_at: *expires_at,
            grant_id,
        });
    let check = AccessCheck {
        task: &inputs.task,
        caller: &caller.id,
        caller_is_agent: caller.kind == PrincipalKind::Agent,
        // `resolve_caller` found a current participant, and the API checked the agent's connection before the room
        // saw the request. A removal or disconnect since then is caught here: it revokes the member row.
        in_room: caller.role != Role::None,
        connected: true,
        controller_holds: standing.controller_holds,
        request: inputs.request,
        link: inputs.link.as_ref().map(|(status, _, _)| *status),
        link_repo_id,
        grant: grant.as_ref(),
        delegation_holder: holder,
        // Ruled for step 6: a task has no server-side deadline or budget today. `due_at` is informational (decision
        // in TASK-PLANNING.md), so it isn't one. Both are passed as explicitly none, on purpose.
        deadline: Deadline::NoDeadline,
        budget: Budget::NoBudget,
        held,
        now,
    };
    let decided = decide_access(&check);
    Ok(match decided {
        Ok(access) => Ok((inputs, access)),
        Err(refusal) => Err(refused(refusal)),
    })
}

/// Marks this agent's held token for the task for revocation, after a refusal: its authority has ended.
fn end_held(sql: &SqlStorage, agent: &str, task_id: &str, now: i64) -> R<()> {
    exec(
        sql,
        "UPDATE repo_token SET state = 'revoke', revoke_next_at = ? WHERE agent_id = ? AND task_id = ? AND state = 'held'",
        vec![now.into(), agent.into(), task_id.into()],
    )
}

/// Counts toward the mint caps, and refuses when either is reached. Old entries go as new ones come.
fn within_caps(sql: &SqlStorage, agent: &str, now: i64) -> R<bool> {
    exec(
        sql,
        "DELETE FROM repo_token_mint WHERE at <= ?",
        vec![(now - HOUR_MS).into()],
    )?;
    let count = |query: &str, bindings: Vec<V>| -> R<i64> {
        Ok(rows(sql, query, bindings)?
            .first()
            .map_or(0, |r| int(&r["n"])))
    };
    let mine = count(
        "SELECT count(*) AS n FROM repo_token_mint WHERE agent_id = ?",
        vec![agent.into()],
    )?;
    let room = count("SELECT count(*) AS n FROM repo_token_mint", vec![])?;
    Ok(mine < MINTS_PER_AGENT_HOUR && room < MINTS_PER_ROOM_HOUR)
}

impl Workspace {
    /// `POST tasks/{task}/repo-access`. Answers as a route that doesn't exist while managed repositories are off.
    pub(super) async fn repo_access(
        &self,
        identity: &Identity,
        who: &Participant,
        task_id: &str,
        raw: &str,
        test_fail: bool,
    ) -> R<Value> {
        let sql = self.state.storage().sql();
        if !provisioning::enabled(&self.env, &sql)? {
            return Err(ApiError::not_found());
        }
        // The caller names the task in the path and nothing else. Any field at all is refused, so nothing can look like
        // a choice of organization, installation, repository or permission.
        let body: Value = if raw.trim().is_empty() {
            json!({})
        } else {
            serde_json::from_str(raw).map_err(|_| ApiError::invalid_argument())?
        };
        if body.as_object().is_none_or(|fields| !fields.is_empty()) {
            return Err(ApiError::invalid_argument());
        }
        // A first look on what the room records, so a caller who'd be refused anyway costs no calls to `Principal`s.
        // It can only refuse: the decision that counts is taken again below, on what they answer.
        let hopeful = Standing {
            giver: repositories::GiverRead::Hopeful,
            controller_holds: true,
        };
        if let Err(error) = decide_now(&sql, who, task_id, &hopeful, now_ms())? {
            // A refusal ends whatever authority a held token had.
            let (agent, task, now) = (who.caller.id.clone(), task_id.to_string(), now_ms());
            self.in_transaction(move |sql| end_held(sql, &agent, &task, now))?;
            return Err(error);
        }
        let standing = self.standing(identity, who, task_id).await?;
        let now = now_ms();
        let config = agent_config(&self.env, &sql);
        let keys = keys(&self.env, &sql);
        let room = identity.workspace_id.clone();
        let agent = who.caller.id.clone();
        let task = task_id.to_string();
        let ready = config.is_some() && keys.current.is_some();
        let outcome = self.in_transaction({
            let (identity, task, room, keys) = (identity.clone(), task.clone(), room.clone(), keys.clone());
            let standing = standing.clone();
            move |sql| {
                let who = resolve_caller(sql, &identity)?;
                command_guard(sql)?;
                // A lease left by a call that never came back is over once its time is, and kept as a record.
                abandon_leases(sql, now)?;
                // A held token that opens with neither key, as after a rotation without the previous key, can't be
                // returned or revoked. It's recorded and dropped, so the agent gets a new one rather than an error.
                if keys.may_drop() {
                    let held = rows(sql, "SELECT id, agent_id, task_id, grant_id, provider_repo_id, sealed FROM repo_token WHERE agent_id = ? AND task_id = ? AND state = 'held'", vec![who.caller.id.as_str().into(), task.as_str().into()])?;
                    if let Some(row) = held.first() {
                        if keys.open(&row_label(&room, row), row["sealed"].as_str().unwrap_or_default()).is_none() {
                            drop_unopenable(sql, row, now)?;
                        }
                    }
                }
                let (inputs, access) = match decide_now(sql, &who, &task, &standing, now)? {
                    Ok(allowed) => allowed,
                    Err(error) => {
                        end_held(sql, &who.caller.id, &task, now)?;
                        return Ok(Outcome::Refused(error));
                    }
                };
                // Only a new token reads the repository back first; a held one with time left is returned as it is.
                match mint_needs_recheck(access.token) {
                    false => {
                        let (sealed, expires_at, grant) = inputs.held.ok_or_else(|| ApiError::internal("no held token"))?;
                        let label = label(&room, access.repo_id, &grant, &who.caller.id, &task);
                        Ok(match keys.open(&label, &sealed) {
                            Some((token, opened)) => {
                                if opened == Opened::Previous {
                                    console_log!("{}", json!({ "event": "repo_token.opened", "key": "previous", "ws": room, "task": task }));
                                }
                                Outcome::Reuse { token, expires_at }
                            }
                            // No current key is set, or the previous secret is set and unreadable: the row waits.
                            None => Outcome::Refused(unavailable()),
                        })
                    }
                    true => {
                        if !ready {
                            return Ok(Outcome::Refused(unavailable()));
                        }
                        if !rows(sql, "SELECT 1 FROM repo_token WHERE agent_id = ? AND task_id = ? AND state = 'minting'", vec![who.caller.id.as_str().into(), task.as_str().into()])?.is_empty() {
                            return Ok(Outcome::Refused(busy()));
                        }
                        if !within_caps(sql, &who.caller.id, now)? {
                            return Ok(Outcome::Refused(ApiError::api(429, "rate_limited")));
                        }
                        let grant = inputs.grant.ok_or_else(|| ApiError::internal("no grant"))?.id;
                        // The ready link the decision allowed, as the read-back before the mint needs it.
                        let Some(link) = rows(sql, "SELECT visibility, default_branch, updated_at FROM repo_link WHERE provider_repo_id = ? AND status = 'ready'", vec![access.repo_id.into()])?.into_iter().next() else {
                            return Ok(Outcome::Refused(refused(AccessRefusal::RepoNotReady)));
                        };
                        let lease = Lease {
                            id: format!("rtk_{}", uuid::Uuid::new_v4().simple()),
                            grant,
                            repo_id: access.repo_id,
                            public: link["visibility"].as_str() == Some("public"),
                            default_branch: text(&link["default_branch"]).unwrap_or_default(),
                            link_stamp: int(&link["updated_at"]),
                        };
                        exec(sql, "INSERT INTO repo_token (id, agent_id, task_id, grant_id, provider_repo_id, state, lease_until, created_at) VALUES (?, ?, ?, ?, ?, 'minting', ?, ?)", vec![
                            lease.id.as_str().into(), who.caller.id.as_str().into(), task.as_str().into(), lease.grant.as_str().into(),
                            lease.repo_id.into(), (now + LEASE_MS).into(), now.into(),
                        ])?;
                        exec(sql, "INSERT INTO repo_token_mint (at, agent_id) VALUES (?, ?)", vec![now.into(), who.caller.id.as_str().into()])?;
                        Ok(Outcome::Mint(lease))
                    }
                }
            }
        })?;
        let lease = match outcome {
            Outcome::Refused(error) => return Err(error),
            Outcome::Reuse { token, expires_at } => return answer(&sql, token, expires_at),
            Outcome::Mint(lease) => lease,
        };
        let (Some(config), Some(key)) = (config, keys.current.clone()) else {
            return Err(unavailable());
        };
        // Before a new token, the repository's protections are read back, never trusted from the daily read.
        if let Err(error) = self.recheck_before_mint(&sql, &room, &lease).await {
            console_error!(
                "{}",
                json!({ "event": "repo_token.mint_refused", "ws": room, "task": task, "agent": agent, "code": error.code().unwrap_or("internal_error") })
            );
            return Err(error);
        }
        let issuer = AgentTokens::new(config);
        #[cfg(feature = "failpoints")]
        let _shortened = crate::test_clock::shorten_calls(&sql, &lease.id);
        let minted = match issuer
            .mint_agent_token(lease.repo_id, &TokenPermissions::AGENT.pairs())
            .await
        {
            Ok(minted) => minted,
            Err(failure) => {
                // A refusal from GitHub minted nothing. No answer, or one that couldn't be read, may have: that lease is
                // kept as a record of a token that may be live and can't be revoked, for at most its hour.
                match failure {
                    Failure::Status(_) | Failure::RateLimited { .. } => self.drop_lease(&lease.id),
                    Failure::Unreachable | Failure::Unreadable => self.lease_unknown(&lease.id),
                }
                console_error!(
                    "{}",
                    json!({ "event": "repo_token.mint_failed", "ws": room, "task": task, "agent": agent, "status": failure.status() })
                );
                return Err(ApiError::api(502, "provider_unavailable"));
            }
        };
        let granted: Vec<(&str, &str)> = minted
            .permissions
            .iter()
            .map(|(name, level)| (name.as_str(), level.as_str()))
            .collect();
        let after = now_ms();
        if !minted_token_matches(
            lease.repo_id,
            &minted.repo_ids,
            &granted,
            TokenPermissions::AGENT,
        ) || minted.expires_at <= after
            || minted.expires_at > after + LONGEST_LIFE_MS
        {
            self.drop_lease(&lease.id);
            self.dispose(&issuer, &key, &room, &lease, &agent, &task, minted)
                .await;
            console_error!(
                "{}",
                json!({ "event": "repo_token.mismatch", "ws": room, "task": task, "agent": agent })
            );
            return Err(ApiError::api(502, "provider_mismatch"));
        }
        let sealed = match crate::public::fresh_nonce().and_then(|nonce| {
            seal_labeled(
                &key,
                &nonce,
                &label(&room, lease.repo_id, &lease.grant, &agent, &task),
                &minted.token,
            )
            .ok()
        }) {
            Some(sealed) => sealed,
            None => {
                self.drop_lease(&lease.id);
                self.dispose(&issuer, &key, &room, &lease, &agent, &task, minted)
                    .await;
                return Err(unavailable());
            }
        };
        let committed = self.in_transaction({
            let (identity, task, lease, sealed) = (identity.clone(), task.clone(), lease.clone(), sealed.clone());
            let expires_at = minted.expires_at;
            move |sql| {
                let now = now_ms();
                // Authority that ended while the token was minted is refused as itself, and the token is revoked.
                let who = match resolve_caller(sql, &identity).and_then(|who| command_guard(sql).map(|()| who)) {
                    Ok(who) => who,
                    Err(error) => {
                        exec(sql, "DELETE FROM repo_token WHERE id = ?", vec![lease.id.as_str().into()])?;
                        end_held(sql, &identity.id, &task, now)?;
                        return Ok(Err(error));
                    }
                };
                let ours = rows(sql, "SELECT 1 FROM repo_token WHERE id = ? AND state = 'minting'", vec![lease.id.as_str().into()])?;
                if ours.is_empty() {
                    return Ok(Err(busy()));
                }
                match decide_now(sql, &who, &task, &standing, now)? {
                    Ok((_, access)) if access.repo_id == lease.repo_id => {}
                    Ok(_) => {
                        exec(sql, "DELETE FROM repo_token WHERE id = ?", vec![lease.id.as_str().into()])?;
                        return Ok(Err(unavailable()));
                    }
                    Err(error) => {
                        exec(sql, "DELETE FROM repo_token WHERE id = ?", vec![lease.id.as_str().into()])?;
                        end_held(sql, &who.caller.id, &task, now)?;
                        return Ok(Err(error));
                    }
                }
                // The token it replaces is revoked once this one is kept, so the agent always has one.
                end_held(sql, &who.caller.id, &task, now)?;
                exec(sql, "UPDATE repo_token SET state = 'held', sealed = ?, expires_at = ?, issued_at = ?, lease_until = NULL WHERE id = ?", vec![
                    sealed.as_str().into(), expires_at.into(), now.into(), lease.id.as_str().into(),
                ])?;
                // IDs only. Nobody is told: the agent asked, and the task's viewers can read it.
                store::record_event_about(sql, "repo_access.issued", &who.caller.id, Some(&lease.grant), Some(&task), &Transition::NONE, Vec::<String>::new(), now)?;
                #[cfg(feature = "failpoints")]
                if test_fail {
                    return Err(ApiError::internal("injected failure"));
                }
                #[cfg(not(feature = "failpoints"))]
                let _ = test_fail;
                Ok(Ok(()))
            }
        });
        match committed {
            Ok(Ok(())) => {
                // The room must wake when this token's authority can next end on its own: its expiry or its grant's,
                // whichever comes first. That's armed before the token leaves, so a token never outlasts its grant
                // unwatched. The runtime holds the answer until the alarm is stored. If it can't be set, the token goes.
                if let Err(error) = self.arm_token_wake(&sql).await {
                    console_error!(
                        "{}",
                        json!({ "event": "repo_token.wake_failed", "ws": room, "task": task, "agent": agent, "code": error.code().unwrap_or("internal_error") })
                    );
                    let _ = exec(
                        &sql,
                        "DELETE FROM repo_token WHERE id = ?",
                        vec![lease.id.as_str().into()],
                    );
                    self.dispose(&issuer, &key, &room, &lease, &agent, &task, minted)
                        .await;
                    return Err(unavailable());
                }
                console_log!(
                    "{}",
                    json!({ "event": "repo_token.issued", "ws": room, "task": task, "agent": agent, "grant": lease.grant })
                );
                answer(&sql, minted.token, minted.expires_at)
            }
            Ok(Err(error)) => {
                self.dispose(&issuer, &key, &room, &lease, &agent, &task, minted)
                    .await;
                Err(error)
            }
            Err(error) => {
                // The commit failed, so the room holds nothing for this token. Take it back now.
                self.drop_lease(&lease.id);
                self.dispose(&issuer, &key, &room, &lease, &agent, &task, minted)
                    .await;
                console_error!(
                    "{}",
                    json!({ "event": "repo_token.commit_failed", "ws": room, "task": task, "agent": agent, "code": error.code().unwrap_or("internal_error") })
                );
                Err(ApiError::internal("repo token not kept"))
            }
        }
    }

    /// Asks the two `Principal`s. An answer that isn't a clear yes or no refuses: nothing is minted on an unknown.
    async fn standing(&self, identity: &Identity, who: &Participant, task_id: &str) -> R<Standing> {
        let sql = self.state.storage().sql();
        let unknown = || ApiError::api(503, "standing_unknown");
        // Whoever gave the caller's `push` grant, by the same rows the decision reads.
        let giver = read_inputs(&sql, &who.caller.id, task_id, now_ms())?
            .and_then(|inputs| inputs.grant)
            .map(|grant| grant.delegated_by);
        let giver = self
            .giver_read(giver.as_deref())
            .await
            .ok_or_else(unknown)?;
        let controller_holds = self.controller_holds(identity, who).await?;
        Ok(Standing {
            giver,
            controller_holds,
        })
    }

    /// Whether the person who controls the caller still holds, asked of their `Principal`: an agent acts for whoever
    /// linked its credential, in the agent's organization, and a credential with no linker can't be counted against
    /// anyone, so it gets nothing. A person is their own, and the room's `resolve_caller` has already read their
    /// standing. Token issue and a merge request ask this the same way. An answer that isn't a clear yes or no is
    /// `standing_unknown`.
    pub(super) async fn controller_holds(&self, identity: &Identity, who: &Participant) -> R<bool> {
        if who.caller.kind == PrincipalKind::Person {
            return Ok(true);
        }
        match &identity.linker {
            Some(linker) => {
                Ok(
                    !principal::departed_since(&self.env, &linker.person, &who.org, linker.since)
                        .await
                        .map_err(|_| ApiError::api(503, "standing_unknown"))?,
                )
            }
            None => Ok(false),
        }
    }

    /// Keeps a lease whose mint may have happened as a `mint_unknown` record, with its event.
    fn lease_unknown(&self, id: &str) {
        let id = id.to_string();
        let done = self.in_transaction(move |sql| {
            let found = rows(
                sql,
                "SELECT id, agent_id, task_id FROM repo_token WHERE id = ? AND state = 'minting'",
                vec![id.as_str().into()],
            )?;
            match found.first() {
                Some(row) => record_unknown(sql, row, now_ms()),
                None => Ok(()),
            }
        });
        // If even that can't be written, the lease ends on its own and the alarm records it then.
        let _ = done;
    }

    /// Brings the room's alarm forward to when a token's authority next ends on its own, if that's sooner than it's set.
    async fn arm_token_wake(&self, sql: &SqlStorage) -> R<()> {
        let Some(due) = next_due(sql)? else {
            return Ok(());
        };
        let now = now_ms();
        let current = self.state.storage().get_alarm().await?;
        if current.is_none_or(|at| at > due) {
            #[cfg(feature = "failpoints")]
            super::test_alarms::arming(sql, due.max(now + 1));
            self.state
                .storage()
                .set_alarm(alarm_at(due.max(now + 1)))
                .await?;
        }
        Ok(())
    }

    /// The repository's protections read back for its agents' tokens, with the one readiness check the daily read, a
    /// merge and an operator's recheck use, within [`RECHECK_DEADLINE_MS`]. A read-back that passed within
    /// `READ_BACK_REUSE_MS` on the unchanged link (`link_stamp`, its `updated_at`) stands instead, and reads nothing. A
    /// read that passes is kept for the next one; any other ends the kept one. Before a mint, and from the alarm while a
    /// token is held (`readiness_upkeep`).
    pub(super) async fn token_read_back(
        &self,
        sql: &SqlStorage,
        room: &str,
        repo_id: i64,
        public: bool,
        default_branch: &str,
        link_stamp: i64,
    ) -> TokenReadBack {
        let key = read_back_key(repo_id);
        let kept = self
            .state
            .storage()
            .get::<Value>(&key)
            .await
            .ok()
            .flatten()
            .and_then(|kept| {
                Some(ReadBack {
                    repo_id: kept["repo_id"].as_i64()?,
                    at: kept["at"].as_i64()?,
                    link_stamp: kept["link_stamp"].as_i64()?,
                })
            });
        if let Some(kept) =
            kept.filter(|kept| read_back_reusable(Some(*kept), repo_id, link_stamp, now_ms()))
        {
            return TokenReadBack::Kept { at: kept.at };
        }
        #[cfg(feature = "failpoints")]
        let _shortened = crate::test_clock::shorten_calls(sql, "mint_recheck");
        // The kept read's minute counts from before the read starts, so a slow read never stands longer.
        let started = now_ms();
        let deadline = Delay::from(std::time::Duration::from_millis(
            recheck_deadline_ms(sql).max(0) as u64,
        ));
        let reading = self.readiness(repo_id, public, default_branch, room);
        let verdict = match futures_util::future::select(Box::pin(reading), deadline).await {
            futures_util::future::Either::Left((verdict, _)) => verdict,
            // Past its deadline the read counts as unread, before a lease can run out under it.
            futures_util::future::Either::Right(_) => {
                console_error!(
                    "{}",
                    json!({ "event": "repo_token.recheck_deadline", "ws": room })
                );
                Readiness::CouldNotRead(0)
            }
        };
        if matches!(verdict, Readiness::Ready) {
            let kept = json!({ "repo_id": repo_id, "at": started, "link_stamp": link_stamp });
            if self.state.storage().put(&key, kept).await.is_err() {
                console_error!(
                    "{}",
                    json!({ "event": "repo_token.read_back_not_kept", "ws": room })
                );
            }
        } else {
            forget_read_back(&self.state, repo_id).await;
        }
        TokenReadBack::Read(verdict)
    }

    /// Reads the repository's protections back before a new token is minted ([`Self::token_read_back`]), and decides
    /// on it in `core`. On a refusal the lease goes, and on a definite difference the link is degraded in that same
    /// transaction, which marks every held token for revocation; the alarm the request arms afterwards takes them back.
    /// After a read that passed, the lease must still be this call's with time left.
    async fn recheck_before_mint(&self, sql: &SqlStorage, room: &str, lease: &Lease) -> R<()> {
        let read = match self
            .token_read_back(
                sql,
                room,
                lease.repo_id,
                lease.public,
                &lease.default_branch,
                lease.link_stamp,
            )
            .await
        {
            TokenReadBack::Kept { .. } => RecheckRead::ExactlyRight,
            TokenReadBack::Read(verdict) => verdict.read(),
        };
        let (id, repo_id) = (lease.id.clone(), lease.repo_id);
        if let Err(block) = decide_mint_recheck(read) {
            let ended = self.in_transaction(move |sql| {
                exec(
                    sql,
                    "DELETE FROM repo_token WHERE id = ? AND state = 'minting'",
                    vec![id.as_str().into()],
                )?;
                match block.degrade_reason() {
                    Some(code) => degrade(sql, repo_id, code, now_ms()),
                    None => Ok(()),
                }
            });
            if ended.is_err() {
                // The lease is then left to run out, and kept as a record, as one a Worker never came back from is.
                // Nothing was minted, and the request still refuses: the decision doesn't depend on this write.
                console_error!(
                    "{}",
                    json!({ "event": "repo_token.recheck_not_kept", "ws": room })
                );
            }
            return Err(match block {
                MintBlock::Drifted(_) => refused(AccessRefusal::RepoNotReady),
                MintBlock::Unread => ApiError::api(502, "provider_unavailable"),
            });
        }
        // The read passed. The mint goes on only under this call's own lease, with time left for it.
        let left = self.in_transaction(move |sql| {
            let until = rows(
                sql,
                "SELECT lease_until FROM repo_token WHERE id = ? AND state = 'minting'",
                vec![id.as_str().into()],
            )?
            .first()
            .map(|row| row["lease_until"].as_i64().unwrap_or(0));
            let left = lease_left_for_mint(until, now_ms());
            if left == LeaseLeft::TooShort {
                exec(
                    sql,
                    "DELETE FROM repo_token WHERE id = ? AND state = 'minting'",
                    vec![id.as_str().into()],
                )?;
            }
            Ok(left)
        })?;
        match left {
            LeaseLeft::Enough => Ok(()),
            LeaseLeft::TooShort => Err(ApiError::api(502, "provider_unavailable")),
            LeaseLeft::Lost => Err(busy()),
        }
    }

    fn drop_lease(&self, id: &str) {
        let sql = self.state.storage().sql();
        let _ = exec(
            &sql,
            "DELETE FROM repo_token WHERE id = ? AND state = 'minting'",
            vec![id.into()],
        );
    }

    /// Takes back a token nobody may keep. If GitHub can't be reached, it's sealed into a row the alarm retries; if even
    /// that can't be written, it lives out its hour, and the log says so by ID.
    #[allow(clippy::too_many_arguments)]
    async fn dispose(
        &self,
        issuer: &AgentTokens,
        key: &[u8],
        room: &str,
        lease: &Lease,
        agent: &str,
        task: &str,
        minted: Minted,
    ) {
        if issuer.revoke_token(&minted.token).await == Revoked::Gone {
            return;
        }
        let now = now_ms();
        let sql = self.state.storage().sql();
        let queued = crate::public::fresh_nonce()
            .and_then(|nonce| seal_labeled(key, &nonce, &label(room, lease.repo_id, &lease.grant, agent, task), &minted.token).ok())
            .map(|sealed| {
                exec(&sql, "INSERT INTO repo_token (id, agent_id, task_id, grant_id, provider_repo_id, state, sealed, expires_at, created_at, revoke_next_at) VALUES (?, ?, ?, ?, ?, 'revoke', ?, ?, ?, ?)", vec![
                    format!("rtk_{}", uuid::Uuid::new_v4().simple()).into(), agent.into(), task.into(), lease.grant.as_str().into(),
                    lease.repo_id.into(), sealed.into(), minted.expires_at.min(now + HOUR_MS).into(), now.into(), (now + REVOKE_FIRST_WAIT_MS).into(),
                ])
                .is_ok()
            })
            .unwrap_or(false);
        if !queued {
            console_error!(
                "{}",
                json!({ "event": "repo_token.unrevoked", "ws": room, "task": task, "agent": agent })
            );
        }
    }

    /// The alarm's part: marks tokens whose authority has ended, drops what's expired, and revokes what's due. A
    /// failure here holds up nothing else, and nothing here is ever logged but IDs and counts.
    pub(super) async fn repo_token_upkeep(&self) -> R<()> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? || store::needs_migration(&sql)? {
            return Ok(());
        }
        let now = now_ms();
        // Switching managed repositories off takes back every token the room holds: a kill switch kills.
        let switched_off = !provisioning::enabled(&self.env, &sql)?;
        self.in_transaction(move |sql| {
            store::mark_stale_repo_tokens(sql, now)?;
            if switched_off {
                exec(sql, "UPDATE repo_token SET state = 'revoke', revoke_next_at = ? WHERE state = 'held'", vec![now.into()])?;
            }
            abandon_leases(sql, now)?;
            // An expired token is dead whatever its state, and so is the record of one that may have been minted.
            exec(sql, "DELETE FROM repo_token WHERE expires_at <= ?", vec![now.into()])?;
            // Grants that ended long ago, once no token names them.
            store::prune_ended_grants(sql, now)
        })?;
        let due = rows(&sql, "SELECT id, agent_id, task_id, grant_id, provider_repo_id, sealed, revoke_attempts, expires_at FROM repo_token WHERE state = 'revoke' AND revoke_next_at <= ? ORDER BY revoke_next_at LIMIT ?", vec![now.into(), REVOKES_PER_ALARM.into()])?;
        self.revoke_rows(&sql, &due, now).await
    }

    /// Revokes the given rows' tokens with GitHub now, each `repo_token` row marked `revoke`: one that's gone is deleted,
    /// one that fails keeps its backoff for the alarm, which stays the backstop. Logs counts and IDs only.
    async fn revoke_rows(&self, sql: &SqlStorage, due: &[Value], now: i64) -> R<()> {
        if due.is_empty() {
            return Ok(());
        }
        let room = rows(sql, "SELECT id FROM workspace", vec![])?
            .first()
            .and_then(|r| text(&r["id"]))
            .unwrap_or_default();
        let issuer = agent_config(&self.env, sql).map(AgentTokens::new);
        let keys = keys(&self.env, sql);
        let (mut revoked, mut failed, mut unrevocable) = (0, 0, 0);
        for row in due {
            let id = text(&row["id"]).unwrap_or_default();
            let token = match keys.open(
                &row_label(&room, row),
                row["sealed"].as_str().unwrap_or_default(),
            ) {
                Some((token, opened)) => {
                    if opened == Opened::Previous {
                        console_log!(
                            "{}",
                            json!({ "event": "repo_token.opened", "key": "previous", "row": id })
                        );
                    }
                    Some(token)
                }
                // With a current key set and no unreadable previous secret, a row neither key opens never will: it's
                // recorded and dropped. Otherwise it waits and is retried, since a key is missing or mistyped, not gone.
                None if keys.may_drop() => {
                    let row = row.clone();
                    self.in_transaction(move |sql| drop_unopenable(sql, &row, now))?;
                    unrevocable += 1;
                    continue;
                }
                None => None,
            };
            let outcome = match (&issuer, token) {
                (Some(issuer), Some(token)) => issuer.revoke_token(&token).await,
                _ => Revoked::Failed,
            };
            if outcome == Revoked::Gone {
                revoked += 1;
                exec(
                    sql,
                    "DELETE FROM repo_token WHERE id = ?",
                    vec![id.as_str().into()],
                )?;
            } else {
                failed += 1;
                let attempts = int(&row["revoke_attempts"]) + 1;
                let wait = (REVOKE_FIRST_WAIT_MS << attempts.min(4)).min(REVOKE_LONGEST_WAIT_MS);
                exec(
                    sql,
                    "UPDATE repo_token SET revoke_attempts = ?, revoke_next_at = ? WHERE id = ?",
                    vec![
                        attempts.into(),
                        (now_ms() + wait).into(),
                        id.as_str().into(),
                    ],
                )?;
            }
        }
        console_log!(
            "{}",
            json!({ "event": "repo_token.revocations", "ws": room, "revoked": revoked, "failed": failed, "unrevocable": unrevocable, "key_invalid": keys.previous_invalid })
        );
        Ok(())
    }
    /// A task's tokens marked for revocation, revoked now rather than at the room's next alarm (issue 974: a task switched
    /// to no code). Run after the command's transaction has committed; a revocation that fails waits for the alarm.
    pub(super) async fn revoke_task_tokens_now(&self, task_id: &str) -> R<()> {
        let sql = self.state.storage().sql();
        let now = now_ms();
        let due = rows(&sql, "SELECT id, agent_id, task_id, grant_id, provider_repo_id, sealed, revoke_attempts, expires_at FROM repo_token WHERE state = 'revoke' AND task_id = ? ORDER BY revoke_next_at LIMIT ?", vec![task_id.into(), REVOKES_PER_ALARM.into()])?;
        self.revoke_rows(&sql, &due, now).await
    }
}

/// When the alarm should next come for tokens: a revocation due, a lease's end, the end of a record of a token that
/// may have been minted, or a held token's expiry or its grant's, whichever is sooner. A grant that lapses before its
/// token does wakes the room then, so the token is revoked when its authority ends.
pub(super) fn next_due(sql: &SqlStorage) -> R<Option<i64>> {
    Ok(rows(
        sql,
        "SELECT min(CASE t.state WHEN 'revoke' THEN min(t.revoke_next_at, t.expires_at) WHEN 'held' THEN min(t.expires_at, COALESCE(g.expires_at, t.expires_at))
           WHEN 'minting' THEN t.lease_until ELSE t.expires_at END) AS due FROM repo_token t LEFT JOIN provider_grant g ON g.id = t.grant_id",
        vec![],
    )?
    .first()
    .and_then(|r| r["due"].as_f64())
    .map(|due| due as i64))
}

/// The answer: the token, its expiry, where to clone from and what it allows. No idempotency record keeps it.
///
/// `source` (issue 741) is named only for a working copy of a person's own repository, a link with a row of step 72
/// naming `upstream`: Runner then requires only the `update` rule on the default branch, which a copy's `podster-update`
/// ruleset carries (EXISTING-REPO.md section 4). A managed repository's answer leaves it out, as every answer before
/// it did, so a Runner from before it still reads that answer, and a Runner that reads no `source` requires all three
/// of ADR 0009's rules.
fn answer(sql: &SqlStorage, token: String, expires_at: i64) -> R<Value> {
    let link = rows(
        sql,
        "SELECT l.full_name, s.source FROM repo_link l LEFT JOIN repo_link_source s ON s.link_id = l.id",
        vec![],
    )?;
    let link = link
        .first()
        .ok_or_else(|| ApiError::api(409, "repo_not_ready"))?;
    let full_name = text(&link["full_name"]).ok_or_else(|| ApiError::api(409, "repo_not_ready"))?;
    let upstream = link["source"].as_str() == Some("upstream");
    let permissions: serde_json::Map<String, Value> = TokenPermissions::AGENT
        .pairs()
        .iter()
        .map(|(name, level)| ((*name).to_string(), Value::from(*level)))
        .collect();
    let mut answer = json!({
        "token": token,
        "expires_at": expires_at,
        "repository": full_name,
        "clone_url": format!("https://github.com/{full_name}.git"),
        "permissions": permissions,
        // A task has no deadline on the server yet, so its authority has no fixed end. Renewal rechecks everything.
        "authority_ends_at": Value::Null,
    });
    if upstream {
        answer["source"] = Value::from("upstream");
    }
    Ok(answer)
}
