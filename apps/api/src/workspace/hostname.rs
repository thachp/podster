//! The room's custom hostname: its request, its challenge, and the claim (M6 step 8's first PR; ADR 0010's "Custom
//! domains", steps 0 to 4; decisions 201 and 207). `getAppHostname`, `requestAppHostname` and `removeAppHostname`,
//! and the room's proof job. `checkAppHostname`, "Check now" (2026-11-27), looks for a pending request's challenge, or
//! reads a claimed request's custom hostname at Cloudflare, at once rather than at the job's next turn.
//!
//! **Who and where** are `podster_policy::release::authorize_custom_hostname`: the room's owner or an admin, as a
//! person, with that authority holding, and never an agent. Asking needs everything a change to the release
//! configuration needs, release switched on in the room among them; removing is always theirs, since it only takes
//! down.
//!
//! **Asking** normalizes the name and refuses what `podster_core::hostnames::mappable` refuses, the name's suspension
//! read from the hostname's own object first. It commits a pending request with a random value made for it alone and
//! the name's generation as the object gave it. **A pending request reserves nothing.**
//!
//! **The proof job,** from the room's alarm, while release is switched on for the deployment and in the room and a
//! resolver is configured, which no environment has: it reads the TXT records at `_podster-challenge.<hostname>`, and
//! only when one is the request's own value does it record the proof and then ask the hostname's object for the claim.
//! An ask whose answer was lost is asked again whatever the switches say since. The object's answer is recorded only
//! for a request still pending (`podster_core::hostname_requests::after_ask`).
//!
//! **The ask is never taken back by the room's own clock.** Once the proof was recorded, the object may already have
//! given the claim, so only its answer, or a withdrawal it has recorded, ends that request. A request removed, or set
//! ending by a suspension's notice, before the room committed a claim is **withdrawn** at the object, which frees any
//! claim it gave for it and never grants it after. A claim the room committed ends the long way, which is the next
//! PRs': the room stops serving on the name here, and the custom hostname at Cloudflare is deleted and read until gone
//! before the claim is freed: built in 8b, in `custom_hostname`.
//!
//! **An answer of suspended or ending goes `ending`, not refused** (`after_ask`): either is decided before whose the
//! claim is, so the object may hold one it gave this very request on an ask whose answer was lost, and the job
//! withdraws it. **Before each look and each ask** the job reads the room's own facts again
//! (`podster_policy::release::hostname_proof_room`): one read and failing ends the request, withdrawn at the object if
//! its proof was taken there; one that can't be read makes it wait. An ask or a withdrawal that got no answer is tried
//! again after a wait that doubles from a minute up to an hour (`retry_wait_ms`), and never given up.
//!
//! **The gate on claims, [`HOSTNAME_CLAIMS_COMPLETE`], true since 2026-11-18,** once a committed claim could end the
//! long way (8b, #403) and claims were rechecked (8d, #444). Open, it still opens nothing by itself: asking reads
//! everything switching release on reads, so with `RELEASES` unset the route answers as one that doesn't exist, and
//! with `RELEASES` on and a content provider it is refused (`release_not_available`) while the release path's own
//! constant (`release_commit::RELEASE_PATH_COMPLETE`) is false; the proof job looks only while release is on for the
//! deployment and in the room, with a resolver bound, which only staging binds (the Public Suffix List is compiled in); and the
//! custom hostname at Cloudflare is created only once `RELEASE_PATH_COMPLETE` is true, everywhere (`custom_hostname`).
//! Only a test build closes it again, for a room a test gives `test_hostname_claims_closed`, so the closed path, which
//! refuses an ask and keeps the proof job from looking or asking, each with one log line by its code, can still be
//! shown.
//!
//! **What this doesn't do:** write a serve entry for a custom hostname, or recheck a claim. Nothing here serves. A
//! committed claim's custom hostname at Cloudflare and its long end are `custom_hostname`'s (8b), and so is routing
//! (8c), whose entry only the applier writes (`takedown`). The daily recheck of a committed claim is
//! `hostname_recheck`'s (8d), and reads the resolver's answer as this job's look does
//! (`podster_core::hostname_recheck::read_challenge`), acting here only on a match.
//!
//! **Roles (M8 step 10; the preview plan's section 7; decision 257).** A request maps a name to the room's production
//! app or to its preview (`podster_core::hostnames::HostnameRole`), and a room holds at most one open request of each
//! (Workspace step 67's `UNIQUE (role, open)`). The preview role's routes, `/preview-hostname`, are production's with
//! three differences, each the preview plan's: **who and where** are `podster_policy::preview::authorize_preview_change`
//! (owner or admin as a person, `previews_off` after who, everything release needs **but a public room**, decision 251);
//! a preview hostname needs **the room's preview** (`preview_none`); and its events are `preview_hostname.*`. Everything
//! else is production's own path: the same normalization and refusals, challenge, 72-hour pending, proof job, claim at
//! the hostname's object, custom hostname at Cloudflare and long end. **One name, one claim, whatever its role:** the
//! room refuses a name it holds or asks for in the other role (`role_request_allowed`), and the hostname's object, which
//! holds no role, refuses a name another room holds in either.
//!
//! **The Demo's role (issue 979, slice G6; DESIGN-DEMO.md section 6, "Custom host").** `/demo-hostname` is production's
//! path again with these differences: **who** is the room's owner alone, as a person whose place holds
//! (`podster_policy::demo::authorize_hostname`); **where** is the room's Design switch, never Ship or release
//! (`design_off` after who, `design_locked`, and an operator's hold refuses an ask or a check, never a removal); its routes
//! exist only while `DESIGN_DEMOS` is on; its proof is looked for only while Design is on in the room and `DESIGN_DEMOS`
//! is on; its room facts leave out the room's visibility and the organization's release switch
//! (`podster_policy::preview::hostname_proof_for_role`); its events are `demo_hostname.*`; and its host is the Demo's own
//! (`demo_custom_host`), which the Demo applier writes only in the Demo's custom form, behind the main host's gate and
//! epoch. One name, one claim, whatever its role, so a Demo's name is never an app's or a preview's.
//!
//! Logs carry IDs and codes only, never a hostname or a challenge's value.
use super::*;
use crate::hostname_proof::Resolver;
use podster_core::hostname_requests::{
    after_ask, check_now, claimed_read_wait_ms, known_provider_status, request_rate_allows,
    setup_status, unmap, CheckNow, HostnameRequestState, HostnameSetup, Unmap,
};
use podster_core::hostnames::{
    challenge_record_name, challenge_value, cname_target, mappable_by, next_proof_check, normalize,
    public_suffix_rules, request_expired, role_request_allowed, ClaimDecision, HostnameRefusal,
    HostnameRole, PublicSuffixRules, RecheckOutcome, RoleRefusal, RoomHostname, PENDING_TTL_MS,
};
use podster_core::preview::DeploymentPreviews;
use podster_policy::preview::{authorize_preview_change, hostname_proof_for_role, PreviewChange};
use podster_policy::release::{
    authorize_custom_hostname, HostnameChange, HostnameProofRoom, HostnameProofStep, ReleaseRoom,
};
use release_config::ConfigReads;

/// A hostname request's ID begins with this, then 32 lower-case hexadecimal digits.
pub(crate) const HOSTNAME_REQUEST_PREFIX: &str = "hnr_";
/// The Public Suffix List, compiled in from the dated snapshot under `third_party/public-suffix-list` (MPL-2.0, kept
/// unmodified; `SNAPSHOT` there records its source, date and SHA-256, and `scripts/public-suffix-list` refreshes it).
/// The whole list is read, ICANN and private sections alike, so a shared apex such as `github.io` is refused as browsers
/// treat it (docs/m6-plan.md, step 8a, open question 1; the architect, 2026-11-25). Every build and environment has
/// it, so it is no setting; `scripts/public-suffix-list check` warns at 60 days and fails at 90, weekly in CI and
/// before each staging deploy.
const PUBLIC_SUFFIX_LIST: &str =
    include_str!("../../../../third_party/public-suffix-list/public_suffix_list.dat");

/// The list's rules, read once per isolate on the first ask. `None` if any rule couldn't be read, which refuses every
/// name `hostname_unavailable`.
pub(crate) fn suffix_rules() -> Option<&'static PublicSuffixRules> {
    static RULES: std::sync::OnceLock<Option<PublicSuffixRules>> = std::sync::OnceLock::new();
    RULES
        .get_or_init(|| PublicSuffixRules::parse(&public_suffix_rules(PUBLIC_SUFFIX_LIST)))
        .as_ref()
}

/// **Whether custom hostname claims are complete.** True since 2026-11-18, once 8b (a committed claim's long end, #403)
/// and 8d (the daily recheck, #444) had both merged, and this is the only place it is set. While it was false, every
/// build and environment refused every ask for a hostname and its proof job neither looked nor asked
/// (`Workspace::hostname_claims_open`). What had to be true first is in `docs/m6-plan.md`, under "Step 8: the build
/// plan" and "The gate on the release path". The release path's own constant still holds back the create at Cloudflare.
pub(crate) const HOSTNAME_CLAIMS_COMPLETE: bool = true;
/// The rolling window [`request_rate_allows`] counts a room's new requests in.
const RATE_WINDOW_MS: i64 = 60 * 60 * 1000;

/// What a request asks for, read before anything outside the room is asked.
pub(super) struct Asked {
    /// The name as the caller wrote it, for `mappable`.
    input: String,
    /// The same name normalized, which names the hostname's object.
    pub(super) name: String,
}

/// Who and where, as read outside the room for one role's request: production's release configuration reads, or a
/// preview's own reads (`preview_request`).
pub(super) enum Standing {
    Production(ConfigReads),
    Preview(Rc<super::preview_request::PreviewReads>),
    /// The Demo's (slice G6): the caller's own record, for whether their owner place still holds.
    Demo(Rc<ConfigReads>),
}

/// What `PUT app-hostname` and `PUT preview-hostname` read outside the room before their transaction.
pub(super) struct RequestReads {
    standing: Standing,
    /// The hostname's object's answer for the normalized name: whether it is suspended, and its generation. `None`
    /// when it couldn't be read.
    object: Option<(bool, u64)>,
    domain: Option<String>,
}

/// Who may ask for or remove a custom hostname, by the room's rows: checked first, so nobody else makes the room ask
/// anything outside it, and again before a stored answer is replayed.
pub(super) fn may_change(who: &Participant) -> R<()> {
    authorize_custom_hostname(
        &who.caller,
        true,
        &ReleaseRoom::OPEN,
        HostnameChange::Remove,
    )
    .map_err(release_config::denial)
}

/// Who may ask for, remove or check the room's custom hostname of `role`, by the room's rows alone: the room's owner or
/// an admin, as a person, for both roles. Production's is [`may_change`]; a preview's is the preview policy's own.
pub(super) fn may_change_role(who: &Participant, role: HostnameRole) -> R<()> {
    match role {
        HostnameRole::Production => may_change(who),
        HostnameRole::Preview => authorize_preview_change(
            &who.caller,
            true,
            DeploymentPreviews::On,
            &ReleaseRoom::OPEN,
            PreviewChange::HostnameRemove,
        )
        .map_err(super::preview::denied),
        HostnameRole::Demo => super::design::may_set_hostname(who),
    }
}

/// What a request's events and audit records are about: `app_hostname` for production's, `preview_hostname` for a
/// preview's (the plan's 9.3).
pub(super) fn subject(role: HostnameRole) -> &'static str {
    match role {
        HostnameRole::Production => "app_hostname",
        HostnameRole::Preview => "preview_hostname",
        HostnameRole::Demo => "demo_hostname",
    }
}

/// What happened to a custom hostname request, for its event and audit record.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum HostnameEvent {
    Requested,
    Removed,
    CheckAsked,
    Refused,
    Claimed,
    Ending,
    Suspended,
    Ended,
}

/// An event's or an audit record's kind for a request of `role`: [`subject`], a dot, then what happened. **Each name is
/// written out here whole,** so every event name the API writes stays a literal its source can be read for
/// (`e2e/m6-staging-selftest.mjs` reads them): production's are M6's `app_hostname.*`, a preview's M8's
/// `preview_hostname.*`.
pub(super) fn kind_for(role: HostnameRole, what: HostnameEvent) -> &'static str {
    match (role, what) {
        (HostnameRole::Production, HostnameEvent::Requested) => "app_hostname.requested",
        (HostnameRole::Preview, HostnameEvent::Requested) => "preview_hostname.requested",
        (HostnameRole::Demo, HostnameEvent::Requested) => "demo_hostname.requested",
        (HostnameRole::Production, HostnameEvent::Removed) => "app_hostname.removed",
        (HostnameRole::Preview, HostnameEvent::Removed) => "preview_hostname.removed",
        (HostnameRole::Demo, HostnameEvent::Removed) => "demo_hostname.removed",
        (HostnameRole::Production, HostnameEvent::CheckAsked) => "app_hostname.check_asked",
        (HostnameRole::Preview, HostnameEvent::CheckAsked) => "preview_hostname.check_asked",
        (HostnameRole::Demo, HostnameEvent::CheckAsked) => "demo_hostname.check_asked",
        (HostnameRole::Production, HostnameEvent::Refused) => "app_hostname.refused",
        (HostnameRole::Preview, HostnameEvent::Refused) => "preview_hostname.refused",
        (HostnameRole::Demo, HostnameEvent::Refused) => "demo_hostname.refused",
        (HostnameRole::Production, HostnameEvent::Claimed) => "app_hostname.claimed",
        (HostnameRole::Preview, HostnameEvent::Claimed) => "preview_hostname.claimed",
        (HostnameRole::Demo, HostnameEvent::Claimed) => "demo_hostname.claimed",
        (HostnameRole::Production, HostnameEvent::Ending) => "app_hostname.ending",
        (HostnameRole::Preview, HostnameEvent::Ending) => "preview_hostname.ending",
        (HostnameRole::Demo, HostnameEvent::Ending) => "demo_hostname.ending",
        (HostnameRole::Production, HostnameEvent::Suspended) => "app_hostname.suspended",
        (HostnameRole::Preview, HostnameEvent::Suspended) => "preview_hostname.suspended",
        (HostnameRole::Demo, HostnameEvent::Suspended) => "demo_hostname.suspended",
        (HostnameRole::Production, HostnameEvent::Ended) => "app_hostname.ended",
        (HostnameRole::Preview, HostnameEvent::Ended) => "preview_hostname.ended",
        (HostnameRole::Demo, HostnameEvent::Ended) => "demo_hostname.ended",
    }
}

/// A request's role, as the room recorded it with the request (Workspace step 67, filled from step 63's record). A
/// request the room doesn't have is production's, which only the late paths ever ask about.
pub(super) fn role_of(sql: &SqlStorage, id: &str) -> R<HostnameRole> {
    let found = rows(
        sql,
        "SELECT role FROM hostname_request WHERE id = ?",
        vec![id.into()],
    )?;
    match found.first() {
        None => Ok(HostnameRole::Production),
        Some(row) => row["role"]
            .as_str()
            .and_then(HostnameRole::parse)
            .ok_or_else(|| ApiError::internal("a request in no known role")),
    }
}

fn refusal(refusal: HostnameRefusal) -> ApiError {
    let status = match refusal {
        HostnameRefusal::Invalid
        | HostnameRefusal::Wildcard
        | HostnameRefusal::IpAddress
        | HostnameRefusal::SingleLabel => 400,
        _ => 409,
    };
    // `HostnameRefusal::code` is marked reasons, since its codes are data elsewhere too. These are its codes.
    let code = refusal.code();
    // error-codes: hostname_invalid, hostname_wildcard, hostname_ip_address, hostname_single_label, hostname_reserved, hostname_public_suffix, hostname_suspended, hostname_limit, hostname_unavailable
    ApiError::api(status, code)
}

/// A refusal of core's role rule, as the API answers it: each 409.
fn role_refusal(refusal: RoleRefusal) -> ApiError {
    let code = refusal.code();
    // error-codes: preview_none, hostname_unavailable, hostname_limit
    ApiError::api(409, code)
}

/// The body's `hostname`. The name is normalized here, so a name that can't be one is refused before anything is asked:
/// that refusal is about the value alone and says nothing of the room. That the body names nothing else is asked last,
/// in [`handle_request`], after who may ask and everything the room's state answers (closed bodies, 2026-12-13).
pub(super) fn asked(body: &Value) -> R<Asked> {
    body.as_object().ok_or_else(ApiError::invalid_argument)?;
    let input = body["hostname"]
        .as_str()
        .filter(|name| name.chars().count() <= 253)
        .ok_or_else(ApiError::invalid_argument)?;
    let name = normalize(input).map_err(refusal)?;
    Ok(Asked {
        input: input.to_owned(),
        name,
    })
}

fn now_ms() -> i64 {
    Date::now().as_millis() as i64
}

/// The proof job's clock. Test builds only: a room a test gave `test_hostname_clock (now)` reads that, so a wait's edge
/// is shown to the millisecond with no real time spent (review standard 1).
fn job_now(sql: &SqlStorage) -> i64 {
    #[cfg(feature = "failpoints")]
    if let Some(now) = rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_hostname_clock'",
        vec![],
    )
    .ok()
    .filter(|found| !found.is_empty())
    .and_then(|_| rows(sql, "SELECT now FROM test_hostname_clock", vec![]).ok())
    .and_then(|found| found.first().map(|row| int(&row["now"])))
    {
        return now;
    }
    let _ = sql;
    now_ms()
}

/// One request as the contract's `AppHostnameRequest` gives it. A pending request past its 72 hours whose proof was
/// never taken to the object reads as `expired`, as the job will record it.
///
/// **What the room's owner publishes (2026-11-25):** the TXT challenge, and the `CNAME` target, which is the content
/// domain's fallback origin (`podster_core::hostnames::cname_target`), from the deployment's configuration alone and
/// null while none is configured. `setup_status` is core's word for where the setup stands, from the state as read here
/// and whether Cloudflare's last read of the custom hostname was exactly `active`. Display only: none of it decides.
fn request_view(sql: &SqlStorage, row: &Value, now: i64, domain: Option<&str>) -> R<Value> {
    let hostname = text(&row["hostname"]).unwrap_or_default();
    let stored = row["state"].as_str().and_then(HostnameRequestState::parse);
    let expired = stored.is_some_and(|state| {
        request_expired(
            state,
            !row["proved_at"].is_null(),
            int(&row["requested_at"]),
            now,
        )
    });
    let (state, end_reason) = if expired {
        (
            HostnameRequestState::Expired.name().to_owned(),
            json!(ClaimDecision::Expired.code()),
        )
    } else {
        (
            text(&row["state"]).unwrap_or_default(),
            row["end_reason"].clone(),
        )
    };
    let read_state = HostnameRequestState::parse(&state)
        .ok_or_else(|| ApiError::internal("a request in no known state"))?;
    let id = text(&row["id"]).unwrap_or_default();
    // When the job last looked, and when it next will for a pending request whose proof isn't recorded: its schedule,
    // never past its expiry. Display only, as `setup_status` is; with no resolver configured the job doesn't look.
    let checked_at = (!row["checked_at"].is_null()).then(|| int(&row["checked_at"]));
    let next_check_at = (read_state == HostnameRequestState::Pending && row["proved_at"].is_null())
        .then(|| {
            next_proof_check(int(&row["requested_at"]), checked_at).min(int(&row["expires_at"]))
        });
    let provider_active = read_state == HostnameRequestState::Claimed && provider_active(sql, &id)?;
    let setup = setup_status(read_state, provider_active);
    // Waiting for Cloudflare (2026-11-27): when the job next reads the custom hostname, by its own schedule.
    let next_check_at = match setup {
        HostnameSetup::ProviderPending => Some(claimed_due(sql, row)?),
        _ => next_check_at,
    };
    // Cloudflare's own status code from its last read, while a committed claim's custom hostname is being set up or
    // ended: only one of core's fixed set (`known_provider_status`), never Cloudflare's own string or message text.
    let provider_status = if matches!(
        read_state,
        HostnameRequestState::Claimed | HostnameRequestState::Ending
    ) && !row["claimed_at"].is_null()
    {
        rows(
            sql,
            "SELECT provider_status FROM hostname_provider WHERE request_id = ? AND gone_at IS NULL",
            vec![id.as_str().into()],
        )?
        .first()
        .and_then(|found| text(&found["provider_status"]))
        .map(|status| known_provider_status(&status).to_owned())
    } else {
        None
    };
    Ok(json!({
        "id": row["id"],
        "hostname": hostname,
        "state": state,
        "setup_status": setup.name(),
        "challenge_name": challenge_record_name(&hostname),
        "challenge_value": row["challenge"],
        "cname_target": domain.map(cname_target),
        "requested_by": row["requested_by"],
        "requested_at": row["requested_at"],
        "expires_at": row["expires_at"],
        "end_reason": end_reason,
        "checked_at": checked_at,
        "next_check_at": next_check_at,
        "provider_status": provider_status,
    }))
}

/// Whether Cloudflare's last read of the request's custom hostname was exactly `active`, and it isn't read gone.
fn provider_active(sql: &SqlStorage, id: &str) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT 1 AS active FROM hostname_provider WHERE request_id = ? AND provider_status = 'active' AND gone_at IS NULL",
        vec![id.into()],
    )?
    .is_empty())
}

const COLUMNS: &str = "id, hostname, state, role, challenge, generation, requested_by, requested_at, expires_at, claimed_at, proved_at, checked_at, definite_no_since, end_reason, updated_at";

/// The room's open request of `role`, if it has one: at most one, by the table's own constraint (step 67).
fn open_request(sql: &SqlStorage, role: HostnameRole) -> R<Option<Value>> {
    Ok(rows(
        sql,
        &format!("SELECT {COLUMNS} FROM hostname_request WHERE open = 1 AND role = ?"),
        vec![role.name().into()],
    )?
    .into_iter()
    .next())
}

/// The room's latest request of `role`: its open one, or else the one it made last, or none.
pub(super) fn latest_request(sql: &SqlStorage, role: HostnameRole) -> R<Option<Value>> {
    Ok(match open_request(sql, role)? {
        Some(row) => Some(row),
        None => rows(
            sql,
            &format!(
                "SELECT {COLUMNS} FROM hostname_request WHERE role = ? ORDER BY requested_at DESC, id DESC LIMIT 1"
            ),
            vec![role.name().into()],
        )?
        .into_iter()
        .next(),
    })
}

/// `GET app-hostname`'s and `GET preview-hostname`'s answer: the role's open request, or else its latest, or null.
fn view(sql: &SqlStorage, role: HostnameRole, now: i64, domain: Option<&str>) -> R<Value> {
    let request = latest_request(sql, role)?
        .map(|row| request_view(sql, &row, now, domain))
        .transpose()?;
    Ok(json!({ "request": request }))
}

/// What a viewer of the room's preview is shown of its custom hostname (`getPreview`'s `custom_host`, the contract's
/// `PreviewHostnameView`): the latest preview request's name and setup status, and nothing else, or null. No challenge,
/// asker or Cloudflare status: those are the owner's and admins' only, on `getPreviewHostname`.
pub(super) fn preview_host_view(sql: &SqlStorage, now: i64) -> R<Value> {
    let Some(row) = latest_request(sql, HostnameRole::Preview)? else {
        return Ok(Value::Null);
    };
    let whole = request_view(sql, &row, now, None)?;
    Ok(json!({ "hostname": whole["hostname"], "setup_status": whole["setup_status"] }))
}

/// A command's answer: the role's open request, ending or not, or null.
fn open_view(sql: &SqlStorage, role: HostnameRole, now: i64, domain: Option<&str>) -> R<Value> {
    let request = open_request(sql, role)?
        .map(|row| request_view(sql, &row, now, domain))
        .transpose()?;
    Ok(json!({ "request": request }))
}

/// The room's live requests, pending, claimed or ending, of either role: what `role_request_allowed` reads.
fn held_requests(sql: &SqlStorage) -> R<Vec<(HostnameRole, String)>> {
    rows(
        sql,
        "SELECT role, hostname FROM hostname_request WHERE open = 1",
        vec![],
    )?
    .iter()
    .map(|row| {
        let role = row["role"]
            .as_str()
            .and_then(HostnameRole::parse)
            .ok_or_else(|| ApiError::internal("a request in no known role"))?;
        Ok((role, text(&row["hostname"]).unwrap_or_default()))
    })
    .collect()
}

/// `GET app-hostname`: for the room's owner or an admin, as a person, by the room's rows. A read grants nothing.
/// `domain` is the deployment's content domain, which names the `CNAME` target.
pub(super) fn read(
    sql: &SqlStorage,
    who: &Participant,
    now: i64,
    domain: Option<&str>,
) -> R<Value> {
    use podster_policy::release::{release_view, ReleaseView};
    if release_view(&who.caller, true, false, false) != ReleaseView::Full {
        return Err(ApiError::not_allowed());
    }
    view(sql, HostnameRole::Production, now, domain)
}

/// `GET preview-hostname` (M8 step 10): for the room's owner or an admin, as a person, by the room's rows, then while
/// previews are on (`podster_policy::preview::authorize_preview_change`, `HostnameRead`, after who). A read grants
/// nothing, so nobody's `Principal` is asked. Every other caller, a viewer of the preview included, is `not_allowed`.
pub(super) fn read_preview(
    sql: &SqlStorage,
    who: &Participant,
    previews: DeploymentPreviews,
    now: i64,
    domain: Option<&str>,
) -> R<Value> {
    authorize_preview_change(
        &who.caller,
        true,
        previews,
        &ReleaseRoom::OPEN,
        PreviewChange::HostnameRead,
    )
    .map_err(super::preview::denied)?;
    view(sql, HostnameRole::Preview, now, domain)
}

/// `GET demo-hostname` (issue 979, slice G6): for the room's owner alone, as a person, by the room's rows. A read grants
/// nothing, so nobody's `Principal` is asked. Anyone else in the room, an admin included, is `not_allowed`: the
/// challenge and the setup facts are the owner's, and viewers of the Demo see the name and its status on `getDemo`.
pub(super) fn read_demo(
    sql: &SqlStorage,
    who: &Participant,
    now: i64,
    domain: Option<&str>,
) -> R<Value> {
    super::design::may_set_hostname(who)?;
    view(sql, HostnameRole::Demo, now, domain)
}

/// What a viewer of the room's Demo is shown of its custom hostname (`getDemo`'s `custom_host`, the contract's
/// `PreviewHostnameView` shape): the latest Demo request's name and setup status, and nothing else, or null.
///
/// **Only a name that serves** (the security review of PR 1080, L5): the open Demo request, `claimed`, whose
/// `demo_custom_host` routing holds open. A pending, refused, ending or ended request, which may name a domain the room
/// never proved, is never shown here; the owner reads those on `getDemoHostname`.
pub(super) fn demo_host_view(sql: &SqlStorage, now: i64) -> R<Value> {
    let Some(row) = open_request(sql, HostnameRole::Demo)?
        .filter(|row| row["state"].as_str() == Some("claimed"))
    else {
        return Ok(Value::Null);
    };
    let serving = row["hostname"]
        .as_str()
        .map(|host| super::demo_hostname::is_open(sql, host))
        .transpose()?
        .flatten()
        == Some(true);
    if !serving {
        return Ok(Value::Null);
    }
    let whole = request_view(sql, &row, now, None)?;
    Ok(json!({ "hostname": whole["hostname"], "setup_status": whole["setup_status"] }))
}

/// The room's Demo hostname once it is proved and claimed, ending or not: its name, or none. For the visibility read's
/// `public_demos` (ruling 87), which names it once proved.
pub(super) fn demo_claimed_host(sql: &SqlStorage) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT hostname FROM hostname_request WHERE open = 1 AND role = 'demo' AND state = 'claimed'",
        vec![],
    )?
    .first()
    .and_then(|row| text(&row["hostname"])))
}

/// Ends every pending request whose 72 hours are over and whose proof was never taken to the object, in the caller's
/// transaction. A request whose proof was taken there waits for the object's answer.
fn sweep_expired(sql: &SqlStorage, now: i64) -> R<()> {
    exec(
        sql,
        "UPDATE hostname_request SET state = 'expired', open = NULL, end_reason = 'hostname_request_expired', ended_at = ?, updated_at = ?
           WHERE state = 'pending' AND proved_at IS NULL AND requested_at <= ?",
        vec![now.into(), now.into(), now.saturating_sub(PENDING_TTL_MS).into()],
    )
}

/// 32 random bytes from the Worker's own `crypto.getRandomValues`, for one challenge, or for an app's label
/// (`release_request`).
pub(super) fn random_32() -> R<[u8; 32]> {
    use wasm_bindgen::JsCast;
    let crypto = js_sys::Reflect::get(&js_sys::global(), &"crypto".into())
        .map_err(|_| ApiError::internal("no crypto"))?;
    let fill: js_sys::Function = js_sys::Reflect::get(&crypto, &"getRandomValues".into())
        .ok()
        .and_then(|f| f.dyn_into().ok())
        .ok_or_else(|| ApiError::internal("no getRandomValues"))?;
    let array = js_sys::Uint8Array::new_with_length(32);
    fill.call1(&crypto, &array)
        .map_err(|_| ApiError::internal("getRandomValues failed"))?;
    array
        .to_vec()
        .try_into()
        .map_err(|_| ApiError::internal("getRandomValues gave the wrong length"))
}

/// Who may change the room's custom hostname of the reads' role, and where, in the room's transaction: production's
/// release configuration rule, or the preview policy's for `change` (`preview_request::standing_for`).
fn standing_holds(
    sql: &SqlStorage,
    who: &Participant,
    standing: &Standing,
    production: HostnameChange,
    preview: PreviewChange,
) -> R<()> {
    match standing {
        Standing::Production(config) => {
            let holds = release_config::caller_holds(sql, config, &who.caller.id)?;
            let room = if production == HostnameChange::Remove {
                ReleaseRoom::OPEN
            } else {
                release_config::on_room(sql, config)?
            };
            authorize_custom_hostname(&who.caller, holds, &room, production)
                .map_err(release_config::denial)
        }
        Standing::Preview(reads) => super::preview_request::standing_for(sql, who, reads, preview),
        Standing::Demo(config) => {
            let holds = release_config::caller_holds(sql, config, &who.caller.id)?;
            super::design::hostname_standing(sql, who, holds, production)
        }
    }
}

/// The recheck a stored answer of a preview hostname command is given back under, on every attempt: who may, where,
/// as [`standing_holds`] decides it for `change`.
pub(super) fn preview_standing(
    sql: &SqlStorage,
    who: &Participant,
    reads: &super::preview_request::PreviewReads,
    change: PreviewChange,
) -> R<()> {
    super::preview_request::standing_for(sql, who, reads, change)
}

/// The recheck `PUT preview-hostname`'s stored answer is given back under, on every attempt: who may ask, and where.
pub(super) fn request_standing(sql: &SqlStorage, who: &Participant, reads: &RequestReads) -> R<()> {
    may_change_role(who, reads.role())?;
    match &reads.standing {
        Standing::Production(_) => Ok(()),
        Standing::Preview(preview) => {
            preview_standing(sql, who, preview, PreviewChange::HostnameRequest)
        }
        Standing::Demo(config) => {
            let holds = release_config::caller_holds(sql, config, &who.caller.id)?;
            super::design::hostname_standing(sql, who, holds, HostnameChange::Request)
        }
    }
}

/// `PUT app-hostname` and `PUT preview-hostname`, in the room's transaction, after
/// [`Workspace::hostname_request_reads`]. The role is the reads': production's, or the preview's.
pub(super) fn handle_request(
    sql: &SqlStorage,
    who: &Participant,
    body: &Value,
    reads: &RequestReads,
    now: i64,
) -> R<Value> {
    let role = reads.role();
    may_change_role(who, role)?;
    // Ship off (issue 891, ruling 23) refuses this after who is asking, and changes nothing. Ship never gates the Demo's
    // (DESIGN-DEMO.md section 2): its standing reads the Design switch instead.
    if role != HostnameRole::Demo {
        super::ship::require_on(sql)?;
    }
    let asked = asked(body)?;
    standing_holds(
        sql,
        who,
        &reads.standing,
        HostnameChange::Request,
        PreviewChange::HostnameRequest,
    )?;
    sweep_expired(sql, now)?;
    // One open request of each role (decision 257): `mappable_by`'s limit is this role's.
    let open = rows(
        sql,
        "SELECT count(*) AS n FROM hostname_request WHERE open = 1 AND role = ?",
        vec![role.name().into()],
    )?
    .first()
    .map_or(0, |row| int(&row["n"]));
    // The object's answer is about the name it was asked for, which is this one: both come from this body. Unread, the
    // name's suspension is unknown, and nothing is written.
    let (suspended, generation) = reads
        .object
        .ok_or_else(super::release_recheck::standing_unknown)?;
    let name = mappable_by(
        &asked.input,
        reads.domain.as_deref().unwrap_or(""),
        suffix_rules(),
        suspended,
        usize::try_from(open).unwrap_or(usize::MAX),
    )
    .map_err(refusal)?;
    if name != asked.name {
        return Err(ApiError::internal("the name was read two ways"));
    }
    // One name, one claim, whatever its role: a name the room holds or asks for in the other role is refused here, and
    // a preview hostname needs the room's preview (the plan's section 7). Another room's claim is the object's to refuse.
    let held = held_requests(sql)?;
    let held: Vec<RoomHostname> = held
        .iter()
        .map(|(role, hostname)| RoomHostname {
            role: *role,
            hostname,
        })
        .collect();
    let slot_exists = super::preview::current(sql)?.is_some();
    role_request_allowed(&held, role, &name, slot_exists).map_err(role_refusal)?;
    // **Proposed:** at most five new requests a room in any hour, whatever became of them, so removing and asking
    // again can't churn challenges and lookups.
    let made = rows(
        sql,
        "SELECT count(*) AS n FROM hostname_request WHERE requested_at > ?",
        vec![now.saturating_sub(RATE_WINDOW_MS).into()],
    )?
    .first()
    .map_or(0, |row| int(&row["n"]));
    if !request_rate_allows(usize::try_from(made).unwrap_or(usize::MAX)) {
        return Err(ApiError::api(429, "hostname_rate_limited"));
    }
    // Closed bodies (architect 2026-12-13): a field the body doesn't name is refused only here, after who may ask, where,
    // and every answer the room's state gives (its standing, its hosts, its limits), so someone who may not ask is
    // answered the same with or without one. Nothing is written before it, and the sweep above rolls back with it.
    only_keys(
        body,
        match role {
            HostnameRole::Production => crate::closed_bodies::REQUEST_APP_HOSTNAME,
            HostnameRole::Preview => crate::closed_bodies::REQUEST_PREVIEW_HOSTNAME,
            HostnameRole::Demo => crate::closed_bodies::REQUEST_DEMO_HOSTNAME,
        },
    )?;
    let id = format!("{HOSTNAME_REQUEST_PREFIX}{}", uuid::Uuid::new_v4().simple());
    let challenge = challenge_value(random_32()?);
    exec(
        sql,
        "INSERT INTO hostname_request (id, hostname, state, role, open, challenge, generation, requested_by, requested_at, expires_at, updated_at)
           VALUES (?, ?, 'pending', ?, 1, ?, ?, ?, ?, ?, ?)",
        vec![
            id.as_str().into(),
            name.as_str().into(),
            role.name().into(),
            challenge.into(),
            i64::try_from(generation).unwrap_or(i64::MAX).into(),
            who.caller.id.as_str().into(),
            now.into(),
            now.saturating_add(PENDING_TTL_MS).into(),
            now.into(),
        ],
    )?;
    // The role's record (step 63), which step 67's `role` is filled from on every rerun: a row for a preview or a Demo
    // request (step 119 admits `demo`), none for production's.
    if role != HostnameRole::Production {
        exec(
            sql,
            "INSERT INTO custom_hostname_role (request_id, role) VALUES (?, ?)",
            vec![id.as_str().into(), role.name().into()],
        )?;
    }
    // The room's release epoch with it, so an unpublish after it ends any claim it gets (8b).
    super::custom_hostname::record_epoch(sql, &id)?;
    let kind = kind_for(role, HostnameEvent::Requested);
    audit(
        sql,
        &who.caller,
        kind,
        subject(role),
        None,
        Some(json!({ "request_id": id, "state": "pending" }).to_string()),
        now,
    )?;
    record_event(
        sql,
        kind,
        &who.caller.id,
        None,
        &Transition::NONE,
        roles::room_managers(sql, &who.caller.id)?,
        now,
    )?;
    open_view(sql, role, now, reads.domain.as_deref())
}

/// `DELETE app-hostname`, in the room's transaction (`podster_core::hostname_requests::unmap`). A pending request
/// nobody was asked about is over at once. One whose proof was taken to the object goes `ending`, and the job
/// withdraws it there before it is over. A committed claim goes `ending` and the room stops serving on the name in this
/// same transaction; the job then ends it the long way (8b, `custom_hostname`). Asking again changes nothing.
///
/// `DELETE preview-hostname` (M8 step 10) is the same for the preview's request, `role` the preview's: who is the
/// preview policy's (`HostnameRemove`), checked by the caller on every attempt, and nothing else, so it passes no gate,
/// `previews_off` included. Production's request is untouched.
pub(super) fn handle_remove(
    sql: &SqlStorage,
    who: &Participant,
    reads: Option<&ConfigReads>,
    role: HostnameRole,
    domain: Option<&str>,
    now: i64,
) -> R<Value> {
    may_change_role(who, role)?;
    if let Some(reads) = reads {
        let holds = release_config::caller_holds(sql, reads, &who.caller.id)?;
        authorize_custom_hostname(
            &who.caller,
            holds,
            &ReleaseRoom::OPEN,
            HostnameChange::Remove,
        )
        .map_err(release_config::denial)?;
    }
    sweep_expired(sql, now)?;
    let Some(row) = open_request(sql, role)? else {
        return open_view(sql, role, now, domain);
    };
    let id = text(&row["id"]).unwrap_or_default();
    let state = row["state"]
        .as_str()
        .and_then(HostnameRequestState::parse)
        .ok_or_else(|| ApiError::internal("a request in no known state"))?;
    let plan = unmap(
        state,
        !row["proved_at"].is_null(),
        !row["claimed_at"].is_null(),
    );
    match plan {
        Unmap::Nothing => return open_view(sql, role, now, domain),
        Unmap::Drop => exec(
            sql,
            "UPDATE hostname_request SET state = 'ended', open = NULL, end_reason = 'hostname_unmapped', ended_at = ?, updated_at = ? WHERE id = ?",
            vec![now.into(), now.into(), id.as_str().into()],
        )?,
        Unmap::Withdraw | Unmap::EndClaim => {
            exec(
                sql,
                "UPDATE hostname_request SET state = 'ending', end_reason = 'hostname_unmapped', updated_at = ? WHERE id = ?",
                vec![now.into(), id.as_str().into()],
            )?;
            if plan == Unmap::EndClaim {
                let hostname = text(&row["hostname"]).unwrap_or_default();
                super::custom_hostname::close_host(sql, &hostname, now)?;
            }
        }
    }
    let kind = kind_for(role, HostnameEvent::Removed);
    audit(
        sql,
        &who.caller,
        kind,
        subject(role),
        Some(json!({ "request_id": id, "state": state.name() }).to_string()),
        Some(json!({ "request_id": id, "state": if plan == Unmap::Drop { "ended" } else { "ending" } }).to_string()),
        now,
    )?;
    record_event(
        sql,
        kind,
        &who.caller.id,
        None,
        &Transition::NONE,
        roles::room_managers(sql, &who.caller.id)?,
        now,
    )?;
    open_view(sql, role, now, domain)
}

/// Who may remove the room's custom preview hostname, on every attempt and before a stored answer is given back: the
/// room's owner or an admin, as a person, still in the organization their place here is held in, and nothing else
/// (it only takes down). A record that couldn't be read is `standing_unknown`.
pub(super) fn preview_remove_standing(who: &Participant, holds: Option<bool>) -> R<()> {
    authorize_preview_change(
        &who.caller,
        holds.unwrap_or(true),
        DeploymentPreviews::Undecided,
        &ReleaseRoom::OPEN,
        PreviewChange::HostnameRemove,
    )
    .map_err(super::preview::denied)?;
    if holds.is_none() {
        return Err(super::release_recheck::standing_unknown());
    }
    Ok(())
}

/// `POST app-hostname/check`, "Check now" (2026-11-27), in the room's transaction: for whoever may ask for a hostname,
/// where asking may happen (`HostnameChange::Check`), and only for a request waiting for its proof (`proof_pending`) or,
/// claimed, for Cloudflare to read its custom hostname `active` (`provider_pending`, extended 2026-11-27)
/// (`podster_core::hostname_requests::check_now`). It records the look as made now, which holds the rate for any other
/// "Check now" until this one is done, and names the request in `go`, so the route then makes the job's pass for it at
/// once. Nothing else about the request changes here: the pass looks and asks exactly as the job does, by the same rule.
///
/// `POST preview-hostname/check` (M8 step 10) is the same for the preview's request, its standing the preview policy's
/// (`HostnameCheck`).
pub(super) fn handle_check(
    sql: &SqlStorage,
    who: &Participant,
    standing: &Standing,
    domain: Option<&str>,
    now: i64,
    go: &RefCell<Option<String>>,
) -> R<Value> {
    let role = standing_role(standing);
    may_change_role(who, role)?;
    // Ship off (issue 891, ruling 23) refuses this after who is asking, and changes nothing. Never the Demo's.
    if role != HostnameRole::Demo {
        super::ship::require_on(sql)?;
    }
    standing_holds(
        sql,
        who,
        standing,
        HostnameChange::Check,
        PreviewChange::HostnameCheck,
    )?;
    sweep_expired(sql, now)?;
    let row = open_request(sql, role)?;
    let state = row
        .as_ref()
        .and_then(|row| row["state"].as_str())
        .and_then(HostnameRequestState::parse);
    // Where its setup stands (2026-11-27): waiting for the proof, or for Cloudflare to read the hostname `active`.
    let setup = match (state, row.as_ref()) {
        (Some(state), Some(row)) => {
            let active = state == HostnameRequestState::Claimed
                && provider_active(sql, row["id"].as_str().unwrap_or_default())?;
            Some(setup_status(state, active))
        }
        _ => None,
    };
    let last = row
        .as_ref()
        .filter(|row| !row["checked_at"].is_null())
        .map(|row| int(&row["checked_at"]));
    match check_now(setup, last, now) {
        CheckNow::Go => {}
        CheckNow::NotPending => return Err(ApiError::api(409, "hostname_not_pending")),
        CheckNow::TooSoon { retry_after_secs } => {
            return Err(ApiError::api(429, "hostname_check_too_soon").retry_after(retry_after_secs))
        }
    }
    let id = row
        .as_ref()
        .and_then(|row| text(&row["id"]))
        .ok_or_else(|| ApiError::internal("a request to check with no ID"))?;
    checked(sql, &id, now)?;
    audit(
        sql,
        &who.caller,
        kind_for(role, HostnameEvent::CheckAsked),
        subject(role),
        None,
        Some(
            json!({ "request_id": id, "state": state.map(HostnameRequestState::name) }).to_string(),
        ),
        now,
    )?;
    *go.borrow_mut() = Some(id);
    open_view(sql, role, now, domain)
}

/// The role a command's standing is for.
fn standing_role(standing: &Standing) -> HostnameRole {
    match standing {
        Standing::Production(_) => HostnameRole::Production,
        Standing::Preview(_) => HostnameRole::Preview,
        Standing::Demo(_) => HostnameRole::Demo,
    }
}

impl RequestReads {
    /// The role these reads were made for.
    pub(super) fn role(&self) -> HostnameRole {
        standing_role(&self.standing)
    }
}

/// The room's hostname of `role` as "Check now" answers it, after its pass: the open request, or the latest if the pass
/// ended it.
pub(super) fn after_check(
    sql: &SqlStorage,
    role: HostnameRole,
    now: i64,
    domain: Option<&str>,
) -> R<Value> {
    view(sql, role, now, domain)
}

/// The deployment's resolver, if one is configured. Only staging has one. Test builds can also take it away from one
/// room, while the room holds a table named `test_hostname_resolver_off`, so the unconfigured case can be shown beside
/// the configured one.
pub(super) fn resolver(sql: &SqlStorage, env: &Env) -> Option<Resolver> {
    #[cfg(feature = "failpoints")]
    if rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_hostname_resolver_off'",
        vec![],
    )
    .map_or(true, |found| !found.is_empty())
    {
        return None;
    }
    #[cfg(not(feature = "failpoints"))]
    let _ = sql;
    Resolver::from_env(env)
}

/// When the job is next due for the room's open request, if anything is owed: a pending request's expiry, its next
/// look for the challenge while a resolver is configured, an ask or a withdrawal that got no answer, and a committed
/// claim's next step at Cloudflare or of its long end (8b, `custom_hostname`), at the same doubling wait.
/// Both roles' open requests are owed their turns: the sooner is when the job is next due.
pub(super) fn next_due(sql: &SqlStorage, env: &Env) -> R<Option<i64>> {
    let mut due = None;
    for role in HostnameRole::ALL {
        if let Some(at) = next_due_for(sql, env, role)? {
            due = Some(due.map_or(at, |due: i64| due.min(at)));
        }
    }
    Ok(due)
}

/// [`next_due`] for the room's open request of one role.
fn next_due_for(sql: &SqlStorage, env: &Env, role: HostnameRole) -> R<Option<i64>> {
    let Some(row) = open_request(sql, role)? else {
        return Ok(None);
    };
    let state = row["state"].as_str().and_then(HostnameRequestState::parse);
    let checked = (!row["checked_at"].is_null()).then(|| int(&row["checked_at"]));
    let retry = retry_due(sql, &row, state)?;
    Ok(match state {
        Some(HostnameRequestState::Pending) if row["proved_at"].is_null() => {
            let requested_at = int(&row["requested_at"]);
            let expiry = requested_at.saturating_add(PENDING_TTL_MS);
            Some(match resolver(sql, env) {
                Some(_) => expiry.min(next_proof_check(requested_at, checked)),
                None => expiry,
            })
        }
        // A committed claim's custom hostname, created or read (8b), and its daily recheck (8d), whichever is sooner.
        Some(HostnameRequestState::Claimed) => {
            Some(retry.min(super::hostname_recheck::recheck_due_at(sql, &row)?))
        }
        // An ask or a withdrawal out; and every ending, withdrawn or the long way.
        Some(HostnameRequestState::Pending | HostnameRequestState::Ending) => Some(retry),
        _ => None,
    })
}

/// When the job next takes a committed claim's step, as [`next_due`] has it: what "Next check" shows while the setup
/// waits for Cloudflare (2026-11-27). Display only. A claim not yet looked at is due from its last change.
fn claimed_due(sql: &SqlStorage, row: &Value) -> R<i64> {
    let state = row["state"].as_str().and_then(HostnameRequestState::parse);
    let due = retry_due(sql, row, state)?.min(super::hostname_recheck::recheck_due_at(sql, row)?);
    Ok(due.max(int(&row["updated_at"])))
}

/// When an unanswered try, or a committed claim's next read at Cloudflare, is next due: 0 before the first look.
fn retry_due(sql: &SqlStorage, row: &Value, state: Option<HostnameRequestState>) -> R<i64> {
    let checked = (!row["checked_at"].is_null()).then(|| int(&row["checked_at"]));
    // An ask or a withdrawal that got no answer waits as long as has gone by since the request last changed, which
    // `checked` never moves, so the wait doubles from a minute up to an hour.
    // A committed claim whose custom hostname reads `active` and is routed is read less often (8c, the deep review's
    // D5): routing gives the read its purpose, and once routed it only has to notice a change. A host the applier
    // refused isn't routed in that sense: it is read again at the shortest wait, so it opens again once the cause clears
    // (the review of PR #404, S3).
    // A preview's custom host is routed while the slot holds it open (M8 step 10); a Demo's while its row is open (G6).
    let routed_query = if row["role"].as_str() == Some(HostnameRole::Preview.name()) {
        "SELECT 1 AS r FROM hostname_provider p JOIN preview_slot s ON s.custom_host = ? AND s.current = 1 AND s.custom_closed = 0
           WHERE p.request_id = ? AND p.provider_status = 'active'"
    } else if row["role"].as_str() == Some(HostnameRole::Demo.name()) {
        "SELECT 1 AS r FROM hostname_provider p JOIN demo_custom_host d ON d.host = ? AND d.open = 1
           WHERE p.request_id = ? AND p.provider_status = 'active'"
    } else {
        "SELECT 1 AS r FROM hostname_provider p JOIN serve_state s ON s.host = ? AND s.kind = 'custom' AND s.closed = 0
           WHERE p.request_id = ? AND p.provider_status = 'active'
             AND NOT EXISTS (SELECT 1 FROM serve_apply a WHERE a.host = s.host AND a.refused_version = s.version)"
    };
    let routed_active = state == Some(HostnameRequestState::Claimed)
        && !rows(
            sql,
            routed_query,
            vec![
                row["hostname"].as_str().unwrap_or_default().into(),
                row["id"].as_str().unwrap_or_default().into(),
            ],
        )?
        .is_empty();
    Ok(checked.map_or(0, |at| {
        at.saturating_add(claimed_read_wait_ms(
            int(&row["updated_at"]),
            at,
            routed_active,
        ))
    }))
}

/// What one pass of the job does next for the open request.
enum Step {
    Look,
    Ask,
    Withdraw,
}

impl Workspace {
    /// Everything `PUT app-hostname` reads outside the room, before its transaction: what switching release on reads,
    /// and the hostname's own object, for the name's suspension and generation.
    pub(super) async fn hostname_request_reads(
        &self,
        caller_id: &str,
        asked: &Asked,
        role: HostnameRole,
    ) -> R<RequestReads> {
        if !self.hostname_claims_open() {
            let sql = self.state.storage().sql();
            let room = rows(&sql, "SELECT id FROM workspace", vec![])?
                .first()
                .and_then(|row| text(&row["id"]))
                .unwrap_or_default();
            console_error!(
                "hostname: an ask for a hostname was refused: room={} code=hostname_claims_incomplete",
                room
            );
            return Err(crate::releases::release_not_available());
        }
        let standing = match role {
            HostnameRole::Production => {
                Standing::Production(self.config_reads(caller_id, true).await?)
            }
            HostnameRole::Preview => {
                Standing::Preview(Rc::new(self.preview_reads(caller_id).await?))
            }
            HostnameRole::Demo => {
                Standing::Demo(Rc::new(self.config_reads(caller_id, false).await?))
            }
        };
        let object = self
            .claim_object(&asked.name, Method::Get, "/internal/state", None)
            .await
            .ok()
            .and_then(|answer| {
                Some((
                    answer["suspended"].as_bool()?,
                    answer["generation"].as_u64()?,
                ))
            });
        // Test builds only: the hostname's object can't be read, as if it hadn't answered.
        #[cfg(feature = "failpoints")]
        let object = object.filter(|_| {
            rows(
                &self.state.storage().sql(),
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_hostname_object_unread'",
                vec![],
            )
            .is_ok_and(|found| found.is_empty())
        });
        Ok(RequestReads {
            standing,
            object,
            domain: crate::content_provider::content_domain(&self.env),
        })
    }

    /// Whether a new proof may be looked for, or a custom hostname created at Cloudflare, for `role` now: production's and
    /// a preview's while release is switched on for the deployment and in the room, a preview's while previews are on
    /// too and the room has its preview; **the Demo's while Design is on in the room and `DESIGN_DEMOS` is on, never
    /// reading Ship or release** (DESIGN-DEMO.md section 2). Off, the request waits its turn, and expires.
    pub(super) async fn role_switched_on(&self, sql: &SqlStorage, role: HostnameRole) -> R<bool> {
        if role == HostnameRole::Demo {
            return Ok(
                super::design::state(sql)?.on && crate::design_demos::switched_on(&self.env).await
            );
        }
        let room_on = rows(sql, "SELECT enabled FROM release_config", vec![])?
            .first()
            .is_some_and(|row| int(&row["enabled"]) == 1);
        let previews_on = role == HostnameRole::Production
            || (crate::previews::setting(&self.env).await.allows_previews()
                && super::preview::current(sql)?.is_some());
        Ok(room_on && previews_on && crate::releases::switched_on(&self.env).await)
    }

    /// **The gate on claims** ([`HOSTNAME_CLAIMS_COMPLETE`]): whether a hostname may be asked for and its proof job may
    /// look and ask. **Open since claims are complete** (8b ends a committed claim, 8d rechecks it); what else an ask
    /// and a look need is read after it. Test builds only: a room a test gave the table `test_hostname_claims_closed`
    /// has it closed, so the closed path can still be shown. A build without the `failpoints` feature never reads that
    /// table.
    pub(super) fn hostname_claims_open(&self) -> bool {
        claims_open(&self.state.storage().sql())
    }

    /// One call to a hostname's own object, by its normalized name. Its answer, or an error for anything but `200`.
    pub(super) async fn claim_object(
        &self,
        hostname: &str,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> R<Value> {
        super::custom_hostname::claim_call(&self.env, hostname, method, path, body).await
    }

    /// The room's proof job, one pass from its alarm. Expired requests are ended; then the open request, if its turn
    /// has come, is looked for in DNS, taken to the object, or withdrawn there. Each outcome commits in a transaction
    /// of its own; nothing is held across a call.
    pub(super) async fn hostname_upkeep(&self) -> R<()> {
        self.hostname_pass(None).await
    }

    /// "Check now"'s pass (2026-11-27): the job's own, made at once for the request `id` while it is still the room's
    /// open request, pending or claimed, whatever its turn. Claimed, it is the committed claim's own step
    /// (`claimed_upkeep`): its read of the custom hostname at Cloudflare, recorded as the job records it, or its daily
    /// recheck when that is due. Everything else the pass reads and decides is the job's.
    pub(super) async fn hostname_check_now(&self, id: &str) -> R<()> {
        self.hostname_pass(Some(id)).await
    }

    async fn hostname_pass(&self, now_for: Option<&str>) -> R<()> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? || store::needs_migration(&sql)? {
            return Ok(());
        }
        let now = job_now(&sql);
        let store = sql.clone();
        transaction_sync(&self.state, move || sweep_expired(&store, now))?;
        // Each role's open request takes its own turn, production's first; one failing holds up nothing of the other's.
        let mut outcome = Ok(());
        for role in HostnameRole::ALL {
            if let Err(error) = self.hostname_pass_for(&sql, role, now_for, now).await {
                outcome = Err(error);
            }
        }
        outcome
    }

    async fn hostname_pass_for(
        &self,
        sql: &SqlStorage,
        role: HostnameRole,
        now_for: Option<&str>,
        now: i64,
    ) -> R<()> {
        let sql = sql.clone();
        let Some(row) = open_request(&sql, role)? else {
            return Ok(());
        };
        let id = text(&row["id"]).unwrap_or_default();
        // "Check now" goes for a request waiting for its proof, or, claimed, for Cloudflare (2026-11-27).
        let checking_now = now_for == Some(id.as_str())
            && matches!(row["state"].as_str(), Some("pending" | "claimed"));
        if now_for.is_some() && !checking_now {
            return Ok(());
        }
        if !checking_now && next_due_for(&sql, &self.env, role)?.is_none_or(|due| due > now) {
            return Ok(());
        }
        let hostname = text(&row["hostname"]).unwrap_or_default();
        let state = row["state"].as_str().and_then(HostnameRequestState::parse);
        // A committed claim: its custom hostname at Cloudflare, and its long end (8b).
        match state {
            Some(HostnameRequestState::Claimed) => {
                return self.claimed_upkeep(&sql, &row, now).await
            }
            Some(HostnameRequestState::Ending) if !row["claimed_at"].is_null() => {
                return self.long_end_upkeep(&sql, &row, now).await
            }
            _ => {}
        }
        let step = match state {
            Some(HostnameRequestState::Pending) if row["proved_at"].is_null() => Step::Look,
            Some(HostnameRequestState::Pending) => Step::Ask,
            Some(HostnameRequestState::Ending) if row["claimed_at"].is_null() => Step::Withdraw,
            _ => return Ok(()),
        };
        let room = rows(&sql, "SELECT id FROM workspace", vec![])?
            .first()
            .and_then(|row| text(&row["id"]))
            .unwrap_or_default();
        if let Step::Withdraw = step {
            // Only ever releases, so it never waits on the switch.
            let body = json!({ "hostname": hostname, "workspace_id": room, "request_id": id });
            let withdrawn = self
                .claim_object(
                    &hostname,
                    Method::Post,
                    crate::hostname_claim::INTERNAL_WITHDRAW,
                    Some(body),
                )
                .await
                .is_ok_and(|answer| answer["withdrawn"].as_bool() == Some(true));
            let store = sql.clone();
            return transaction_sync(&self.state, move || {
                withdrawn_recorded(&store, &id, withdrawn, now)
            });
        }
        // Before a look or an ask: the gate on claims, then the room's own facts, read again now.
        if !self.hostname_claims_open() {
            console_error!(
                "hostname: the proof job didn't go on: room={} request={} code=hostname_claims_incomplete",
                room,
                id
            );
            let store = sql.clone();
            return transaction_sync(&self.state, move || checked(&store, &id, now));
        }
        match hostname_proof_for_role(role, &proof_room_for(&sql, role)?) {
            HostnameProofStep::Go => {}
            HostnameProofStep::Wait => {
                console_error!(
                    "hostname: the proof job waits on what it couldn't read: room={} request={} code=standing_unknown",
                    room,
                    id
                );
                let store = sql.clone();
                return transaction_sync(&self.state, move || checked(&store, &id, now));
            }
            HostnameProofStep::End(denial) => {
                let store = sql.clone();
                return transaction_sync(&self.state, move || {
                    room_refused(&store, &id, denial.code(), now)
                });
            }
        }
        if let Step::Look = step {
            // A new proof is looked for only while release is switched on for the deployment and in the room. Off,
            // the request waits its turn, and expires. An ask already out is finished whatever the switches say:
            // the object may have given the claim, and only its answer settles the request.
            if !self.role_switched_on(&sql, role).await? {
                let store = sql.clone();
                return transaction_sync(&self.state, move || checked(&store, &id, now));
            }
            let Some(resolver) = resolver(&sql, &self.env) else {
                return Ok(());
            };
            // Only a match acts here; a definite no and no answer both wait for the next look (8d's reading).
            let expected = text(&row["challenge"]).unwrap_or_default();
            let outcome = resolver
                .look(&challenge_record_name(&hostname), &expected)
                .await;
            let matched = outcome == RecheckOutcome::Match;
            if outcome == RecheckOutcome::ResolverError {
                console_error!("hostname: the challenge couldn't be read: room={} request={} code=resolver_no_answer", room, id);
            }
            let store = sql.clone();
            let look_id = id.clone();
            let still = Rc::new(RefCell::new(false));
            let slot = still.clone();
            transaction_sync(&self.state, move || {
                checked(&store, &look_id, now)?;
                if matched {
                    *slot.borrow_mut() = proved(&store, &look_id, now)?;
                }
                Ok(())
            })?;
            if !*still.borrow() {
                return Ok(());
            }
        }
        // The proof is recorded, so the object may be asked. Its answer is recorded only for a request still pending.
        let requested_at = int(&row["requested_at"]);
        let generation = int(&row["generation"]).max(0);
        let body = json!({
            "hostname": hostname, "workspace_id": room, "request_id": id,
            "requested_at": requested_at, "generation": generation,
        });
        let decision = self
            .claim_object(
                &hostname,
                Method::Post,
                crate::hostname_claim::INTERNAL_CLAIM,
                Some(body),
            )
            .await
            .ok()
            .and_then(|answer| {
                answer["decision"]
                    .as_str()
                    .and_then(ClaimDecision::from_code)
            });
        let Some(decision) = decision else {
            console_error!(
                "hostname: the claim wasn't answered: room={} request={} code=claim_no_answer",
                room,
                id
            );
            let store = sql.clone();
            return transaction_sync(&self.state, move || checked(&store, &id, now));
        };
        let store = sql.clone();
        transaction_sync(&self.state, move || answered(&store, &id, decision, now))
    }
}

/// **The gate on claims** ([`HOSTNAME_CLAIMS_COMPLETE`]), from the room's own storage, as
/// [`Workspace::hostname_claims_open`] reads it: for the applier too, which is no method of the room's.
pub(super) fn claims_open(sql: &SqlStorage) -> bool {
    // Test builds only: a room a test closed it for.
    #[cfg(feature = "failpoints")]
    if rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_hostname_claims_closed'",
        vec![],
    )
    .is_ok_and(|found| !found.is_empty())
    {
        return false;
    }
    #[cfg(not(feature = "failpoints"))]
    let _ = sql;
    HOSTNAME_CLAIMS_COMPLETE
}

/// The room's own facts for a request of `role`: [`proof_room`], with a Demo label's suspension (step 116) read as the
/// app's for the Demo's role, since it holds the whole Demo down (`design::serving_held`).
pub(super) fn proof_room_for(sql: &SqlStorage, role: HostnameRole) -> R<HostnameProofRoom> {
    let room = proof_room(sql)?;
    if role != HostnameRole::Demo {
        return Ok(room);
    }
    Ok(HostnameProofRoom {
        app_suspended: room.app_suspended || super::design::demo_suspended(sql)?,
        ..room
    })
}

/// Records that the job looked at a request now, so its next look waits its turn. It isn't a change to the request,
/// so `updated_at` stays, which is what an unanswered try's wait is measured from.
pub(super) fn checked(sql: &SqlStorage, id: &str, now: i64) -> R<()> {
    exec(
        sql,
        "UPDATE hostname_request SET checked_at = ? WHERE id = ?",
        vec![now.into(), id.into()],
    )
}

/// The room's own facts the proof job reads before each look and each ask, as asking read them. The organization's
/// release switch is the one the room last applied; one that can't be read is unknown.
pub(super) fn proof_room(sql: &SqlStorage) -> R<HostnameProofRoom> {
    let facts = super::release_recheck::room_facts(sql, true, true)?;
    let switch = super::release_switch::applied(sql)?;
    Ok(HostnameProofRoom {
        organization_exists: facts.organization_exists,
        organization_may_release: switch.well_formed().then_some(switch.granted),
        deleted: facts.deleted,
        public: facts.public,
        archived: facts.archived,
        public_surface_suspended: facts.public_surface_suspended,
        app_suspended: facts.app_suspended,
    })
}

/// The room's own facts no longer allow a pending request, by `code`. One whose proof was never taken to the object is
/// over at once; one whose proof was is set `ending`, never committed, so the job withdraws it there.
fn room_refused(sql: &SqlStorage, id: &str, code: &'static str, now: i64) -> R<()> {
    let found = rows(
        sql,
        "SELECT proved_at FROM hostname_request WHERE id = ? AND state = 'pending'",
        vec![id.into()],
    )?;
    let Some(row) = found.first() else {
        return Ok(());
    };
    let state = if row["proved_at"].is_null() {
        exec(
            sql,
            "UPDATE hostname_request SET state = 'ended', open = NULL, end_reason = ?, ended_at = ?, updated_at = ? WHERE id = ?",
            vec![code.into(), now.into(), now.into(), id.into()],
        )?;
        HostnameRequestState::Ended
    } else {
        exec(
            sql,
            "UPDATE hostname_request SET state = 'ending', end_reason = ?, updated_at = ? WHERE id = ?",
            vec![code.into(), now.into(), id.into()],
        )?;
        HostnameRequestState::Ending
    };
    let role = role_of(sql, id)?;
    let kind = kind_for(role, HostnameEvent::Refused);
    audit_as(
        sql,
        moderation::PODSTER,
        moderation::PODSTER_KIND,
        kind,
        subject(role),
        None,
        Some(json!({ "request_id": id, "state": state.name(), "reason": code }).to_string()),
        now,
    )?;
    record_event(
        sql,
        kind,
        moderation::PODSTER,
        None,
        &Transition::NONE,
        roles::room_managers(sql, moderation::PODSTER)?,
        now,
    )
}

/// Records the proof for a request still pending, before the object is asked. Answers whether it did: a request
/// removed meanwhile, or set ending by a notice, isn't asked for.
fn proved(sql: &SqlStorage, id: &str, now: i64) -> R<bool> {
    let pending = !rows(
        sql,
        "SELECT 1 AS p FROM hostname_request WHERE id = ? AND state = 'pending' AND proved_at IS NULL",
        vec![id.into()],
    )?
    .is_empty();
    if pending {
        exec(
            sql,
            "UPDATE hostname_request SET proved_at = ?, updated_at = ? WHERE id = ?",
            vec![now.into(), now.into(), id.into()],
        )?;
    }
    Ok(pending)
}

/// Records the object's answer, for a request still pending (`podster_core::hostname_requests::after_ask`). For any
/// other, nothing: a claim given for a request removed meanwhile is withdrawn by the job, never committed.
fn answered(sql: &SqlStorage, id: &str, decision: ClaimDecision, now: i64) -> R<()> {
    let found = rows(
        sql,
        "SELECT state FROM hostname_request WHERE id = ?",
        vec![id.into()],
    )?;
    let Some(state) = found
        .first()
        .and_then(|row| row["state"].as_str())
        .and_then(HostnameRequestState::parse)
    else {
        return Ok(());
    };
    checked(sql, id, now)?;
    let Some(outcome) = after_ask(state, decision) else {
        return Ok(());
    };
    let claimed = outcome.state == HostnameRequestState::Claimed;
    exec(
        sql,
        "UPDATE hostname_request SET state = ?, open = CASE WHEN ? THEN 1 ELSE NULL END, end_reason = ?,
           claimed_at = CASE WHEN ? THEN ? ELSE claimed_at END, ended_at = CASE WHEN ? THEN NULL ELSE ? END, updated_at = ? WHERE id = ?",
        vec![
            outcome.state.name().into(),
            i64::from(outcome.state.is_open()).into(),
            outcome.end_reason.into(),
            i64::from(claimed).into(),
            now.into(),
            i64::from(outcome.state.is_open()).into(),
            now.into(),
            now.into(),
            id.into(),
        ],
    )?;
    let role = role_of(sql, id)?;
    let kind = kind_for(
        role,
        if claimed {
            HostnameEvent::Claimed
        } else {
            HostnameEvent::Refused
        },
    );
    audit_as(
        sql,
        moderation::PODSTER,
        moderation::PODSTER_KIND,
        kind,
        subject(role),
        None,
        Some(json!({ "request_id": id, "state": outcome.state.name(), "reason": outcome.end_reason }).to_string()),
        now,
    )?;
    record_event(
        sql,
        kind,
        moderation::PODSTER,
        None,
        &Transition::NONE,
        roles::room_managers(sql, moderation::PODSTER)?,
        now,
    )
}

/// Records a withdrawal's outcome: the object recorded it, so the request is over, `ended`, keeping the reason it was
/// set ending for; or there was no answer, and the job tries again in its turn.
fn withdrawn_recorded(sql: &SqlStorage, id: &str, withdrawn: bool, now: i64) -> R<()> {
    checked(sql, id, now)?;
    if withdrawn {
        exec(
            sql,
            "UPDATE hostname_request SET state = 'ended', open = NULL, end_reason = coalesce(end_reason, 'hostname_unmapped'), ended_at = ?, updated_at = ?
               WHERE id = ? AND state = 'ending' AND claimed_at IS NULL",
            vec![now.into(), now.into(), id.into()],
        )?;
    }
    Ok(())
}
