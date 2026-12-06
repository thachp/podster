//! Applications for public openings, in the room (issue 894; the owner's "Per-room rule" of 2026-12-03, the architect's
//! rulings 25 and 26).
//!
//! A person applies for one of their own agents. The Worker checks that the person controls the agent
//! (`podster_policy::public::may_apply_for_agent`) and that the agent's own Principal allows public claims, then asks the
//! room, which decides from its "Accept claims automatically" switch, read in the transaction:
//!
//! - **On**, every room's default: the room answers `claim` and writes nothing, and the Worker makes the agent's public
//!   claim through the same path and limits as the agent's own (`crate::public`), which refuses if the switch was turned
//!   off meanwhile.
//! - **Off**: the room files a pending application, after the same eligibility checks a claim has
//!   (`podster_policy::public::decide_public_claim`, the owner's blocks), within the caps of
//!   `podster_core::public_applications`. The room's owner or a human admin accepts it, which the Worker makes into the
//!   agent's claim, checked again then, or declines it. The agent's controller can withdraw it.
//!
//! Filing is limited an hour, from the room's own rows, by `podster_core::public_applications::check_filing_rate`. A
//! pending application goes stale once its agent is a member of the room by any path, or after 14 days: reads show it as
//! `superseded` and leave it out of every count at once, and the next command here closes it so, with an ID-only event that
//! notifies nobody ([`supersede_stale`]). No alarm is needed.
//!
//! Applying grants the person nothing here: they never become a member, and the room's managers see the agent and its
//! organization, as a public claim shows them, and never who applied. Events are ID-only and go to the room's managers.
use super::*;
use podster_core::public_applications::{
    application_mode, check_filing_rate, check_pending, decide_application, is_stale,
    ApplicationChange, ApplicationMode, ApplicationStatus, ApplicationVerb, FilingCounts,
    PendingCounts, FILING_WINDOW_MS, STALE_AFTER_MS,
};
use podster_policy::public::{
    decide_public_claim, may_apply_for_agent, may_decide_application, may_withdraw_application,
    PublicClaimant,
};

/// Erased with a deleted room's content (`room_delete::erase_if_due`), in this order, before the core tables. Applications for public openings (issue 894): agents, organizations, openings and people, by ID. The room's switch too,
/// which names who last changed it.
pub(super) const ERASED: &[&str] = &["public_application", "public_claim_setting"];

/// The Worker's application: a claim at once, or a pending application.
pub(crate) const INTERNAL_PUBLIC_APPLY: &str = "/internal/public-apply";
/// The applicant's own applications here.
pub(crate) const INTERNAL_PUBLIC_APPLICATIONS_OWN: &str = "/internal/public-applications-own";
/// The agent's controller withdraws a pending application.
pub(crate) const INTERNAL_PUBLIC_APPLICATION_WITHDRAW: &str =
    "/internal/public-application-withdraw";
/// What the Worker needs to make an accepted application's claim, for the room's owner or a human admin only.
pub(crate) const INTERNAL_PUBLIC_APPLICATION_READ: &str = "/internal/public-application-read";

/// Whether this is one of the paths here.
pub(super) fn is_internal(path: &str) -> bool {
    [
        INTERNAL_PUBLIC_APPLY,
        INTERNAL_PUBLIC_APPLICATIONS_OWN,
        INTERNAL_PUBLIC_APPLICATION_WITHDRAW,
        INTERNAL_PUBLIC_APPLICATION_READ,
    ]
    .contains(&path)
}

/// The room's "Accept claims automatically" switch. A room with no row accepts them automatically.
pub(super) fn auto_accept(sql: &SqlStorage) -> R<bool> {
    let set = rows(sql, "SELECT auto_accept FROM public_claim_setting", vec![])?
        .first()
        .map(|row| int(&row["auto_accept"]) != 0);
    Ok(application_mode(set) == ApplicationMode::Claim)
}

/// Whether the application `a`'s agent is a member of the room now, for SQL over `public_application a`.
const AGENT_IS_MEMBER: &str =
    "EXISTS (SELECT 1 FROM member m WHERE m.principal_id = a.agent_id AND m.revoked_at IS NULL)";

/// The application `a`'s status now, for SQL over `public_application a` with the stale cutoff bound as `?1`: a pending one
/// that [`is_stale`] reads as `superseded`, before any command has closed it.
fn status_now() -> String {
    format!("CASE WHEN a.status = 'pending' AND (a.created_at <= ?1 OR {AGENT_IS_MEMBER}) THEN 'superseded' ELSE a.status END AS status")
}

/// The applications still pending now, for SQL over `public_application a` with the stale cutoff bound as `?1`.
fn live() -> String {
    format!("a.status = 'pending' AND a.created_at > ?1 AND NOT {AGENT_IS_MEMBER}")
}

/// The stale cutoff: a pending application filed at or before it is stale.
fn cutoff(now: i64) -> V {
    now.saturating_sub(STALE_AFTER_MS).into()
}

/// The room's pending applications now, stale ones left out.
pub(super) fn pending_count(sql: &SqlStorage, now: i64) -> R<u32> {
    let n = rows(
        sql,
        &format!(
            "SELECT COUNT(*) AS n FROM public_application a WHERE {}",
            live()
        ),
        vec![cutoff(now)],
    )?
    .first()
    .map_or(0, |row| int(&row["n"]));
    Ok(u32::try_from(n).unwrap_or(u32::MAX))
}

fn not_found() -> ApiError {
    // error-codes: application_not_found
    ApiError::api(404, "application_not_found")
}

/// An application as stored.
fn find_raw(sql: &SqlStorage, id: &str) -> R<Option<Value>> {
    Ok(rows(
        sql,
        "SELECT id, agent_id, org_id, role_id, applicant_id, status, created_at, decided_at FROM public_application
         WHERE id = ?",
        vec![id.into()],
    )?
    .into_iter()
    .next())
}

/// An application as it stands now: a stale pending one is `superseded`.
fn find(sql: &SqlStorage, id: &str, now: i64) -> R<Option<Value>> {
    Ok(rows(
        sql,
        &format!(
            "SELECT a.id, a.agent_id, a.org_id, a.role_id, a.applicant_id, {}, a.created_at, a.decided_at
             FROM public_application a WHERE a.id = ?2",
            status_now()
        ),
        vec![cutoff(now), id.into()],
    )?
    .into_iter()
    .next())
}

/// Closes every stale pending application as `superseded` (its agent is a member now, or it's 14 days old), in the
/// caller's transaction, each with an ID-only event that notifies nobody. Superseded applications count toward no cap.
pub(super) fn supersede_stale(sql: &SqlStorage, now: i64) -> R<()> {
    let pending = rows(
        sql,
        &format!(
            "SELECT a.id, a.agent_id, a.created_at, {AGENT_IS_MEMBER} AS member FROM public_application a
             WHERE a.status = 'pending'"
        ),
        vec![],
    )?;
    for row in pending {
        if !is_stale(int(&row["created_at"]), now, int(&row["member"]) != 0) {
            continue;
        }
        let (id, agent) = (
            text(&row["id"]).unwrap_or_default(),
            text(&row["agent_id"]).unwrap_or_default(),
        );
        exec(
            sql,
            "UPDATE public_application SET status = 'superseded', decided_at = ? WHERE id = ? AND status = 'pending'",
            vec![now.into(), id.as_str().into()],
        )?;
        store::record_event_about(
            sql,
            "public_application.superseded",
            &agent,
            Some(&agent),
            None,
            &Transition::NONE,
            Vec::<String>::new(),
            now,
        )?;
    }
    Ok(())
}

fn status_of(row: &Value) -> R<ApplicationStatus> {
    row["status"]
        .as_str()
        .and_then(ApplicationStatus::from_name)
        .ok_or_else(|| ApiError::internal("unknown application status"))
}

/// What the room's managers see of an application: the agent, its organization and the opening, as a public claim shows
/// them. Never who applied.
fn managers_view(row: &Value) -> Value {
    json!({
        "id": row["id"], "agent_id": row["agent_id"], "org_id": row["org_id"], "role_id": row["role_id"],
        "status": row["status"], "created_at": row["created_at"], "decided_at": row["decided_at"],
    })
}

/// What the applicant sees of their own application: the agent and the opening. Nothing about anyone else's.
fn applicant_view(row: &Value) -> Value {
    json!({
        "id": row["id"], "agent_id": row["agent_id"], "role_id": row["role_id"], "status": row["status"],
        "created_at": row["created_at"], "decided_at": row["decided_at"],
    })
}

fn person_kind(identity: &Identity) -> PrincipalKind {
    parse_kind(&identity.kind)
}

fn administers(identity: &Identity, org: &str) -> bool {
    identity.admin_orgs.iter().any(|o| o == org)
}

fn field<'a>(body: &'a Value, name: &str) -> R<&'a str> {
    body[name]
        .as_str()
        .filter(|v| crate::valid_id(v))
        .ok_or_else(ApiError::invalid_argument)
}

/// The application, in the room's transaction. `{ handle, role_id, agent_id, agent_org }` from the Worker, with the
/// applicant's verified identity. Answers `{ mode: "claim" }`, writing nothing, while the room accepts claims
/// automatically, or `{ mode: "pending", application }`. Asking again for the opening the agent is waiting on answers
/// with that application.
fn apply(
    sql: &SqlStorage,
    identity: &Identity,
    public_rooms_enabled: bool,
    body: &Value,
    now: i64,
) -> R<Value> {
    let handle = body["handle"]
        .as_str()
        .ok_or_else(ApiError::workspace_not_found)?;
    let role_id = field(body, "role_id")?;
    let agent = field(body, "agent_id")?;
    let org = field(body, "agent_org")?;
    // The Worker checked it; the room checks again from the same verified identity.
    if !may_apply_for_agent(person_kind(identity), administers(identity, org)) {
        return Err(ApiError::agent_not_found());
    }
    if auto_accept(sql)? {
        return Ok(json!({ "mode": "claim" }));
    }
    supersede_stale(sql, now)?;
    let state = visibility::room_state(sql)?;
    let claimant = PublicClaimant {
        kind: PrincipalKind::Agent,
        // The agent's Principal refused before this if its owner hadn't allowed public claims, or an operator suspended them.
        allows_public_claims: true,
        public_claims_suspended: false,
        standing: public_claims::standing(sql, agent)?,
    };
    decide_public_claim(public_rooms_enabled, &state, handle, role_id, claimant)
        .map_err(public_claims::refusal)?;
    if public_claims::org_blocked(sql, org)? || public_claims::org_revoked(sql, org)? {
        return Err(ApiError::not_allowed());
    }
    let waiting = rows(
        sql,
        "SELECT id, agent_id, org_id, role_id, applicant_id, status, created_at, decided_at FROM public_application
         WHERE agent_id = ? AND status = 'pending'",
        vec![agent.into()],
    )?;
    if let Some(row) = waiting
        .iter()
        .find(|row| row["role_id"].as_str() == Some(role_id))
    {
        return Ok(json!({ "mode": "pending", "application": applicant_view(row) }));
    }
    let count = |query: &str, bound: Vec<V>| -> R<u32> {
        let n = rows(sql, query, bound)?
            .first()
            .map_or(0, |row| int(&row["n"]));
        Ok(u32::try_from(n).unwrap_or(u32::MAX))
    };
    // Filings in the last hour, whatever became of each, before the caps on those still pending.
    let since = now.saturating_sub(FILING_WINDOW_MS);
    check_filing_rate(FilingCounts {
        agent: count(
            "SELECT COUNT(*) AS n FROM public_application WHERE created_at > ? AND agent_id = ?",
            vec![since.into(), agent.into()],
        )?,
        org: count(
            "SELECT COUNT(*) AS n FROM public_application WHERE created_at > ? AND org_id = ?",
            vec![since.into(), org.into()],
        )?,
        room: count(
            "SELECT COUNT(*) AS n FROM public_application WHERE created_at > ?",
            vec![since.into()],
        )?,
    })
    .map_err(|limit| ApiError::api(409, limit.code()))?;
    check_pending(PendingCounts {
        room: pending_count(sql, now)?,
        org: count(
            "SELECT COUNT(*) AS n FROM public_application WHERE status = 'pending' AND org_id = ?",
            vec![org.into()],
        )?,
        agent: u32::try_from(waiting.len()).unwrap_or(u32::MAX),
    })
    .map_err(|limit| ApiError::api(409, limit.code()))?;
    let id = format!("apl_{}", uuid::Uuid::new_v4().simple());
    exec(
        sql,
        "INSERT INTO public_application (id, agent_id, org_id, role_id, applicant_id, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?)",
        vec![
            id.as_str().into(),
            agent.into(),
            org.into(),
            role_id.into(),
            identity.id.as_str().into(),
            now.into(),
        ],
    )?;
    // The agent is named as who's asking, never the person, who gets nothing here.
    store::record_event_about(
        sql,
        "public_application.filed",
        agent,
        Some(agent),
        None,
        &Transition::NONE,
        roles::room_managers(sql, agent)?,
        now,
    )?;
    let row = find_raw(sql, &id)?.ok_or_else(|| ApiError::internal("application not written"))?;
    Ok(json!({ "mode": "pending", "application": applicant_view(&row) }))
}

/// The applicant's own applications here, newest first, 20 at most, in any status. Only while the room is public under
/// `handle`, as its page is.
fn own(
    sql: &SqlStorage,
    identity: &Identity,
    public_rooms_enabled: bool,
    url: &Url,
    now: i64,
) -> R<Value> {
    if person_kind(identity) != PrincipalKind::Person {
        return Err(ApiError::not_allowed());
    }
    let handle = url
        .query_pairs()
        .find(|(key, _)| key == "handle")
        .map(|(_, value)| value.into_owned())
        .unwrap_or_default();
    let state = visibility::room_state(sql)?;
    let reader = podster_policy::public::RoomPageReader::Public(
        podster_policy::public::PublicCaller::from_public_assertion(),
    );
    if podster_policy::public::room_page(&reader, public_rooms_enabled, &state, &handle).is_none() {
        return Err(ApiError::workspace_not_found());
    }
    let mine: Vec<Value> = rows(
        sql,
        &format!(
            "SELECT a.id, a.agent_id, a.role_id, {}, a.created_at, a.decided_at FROM public_application a
             WHERE a.applicant_id = ?2 ORDER BY a.created_at DESC, a.id LIMIT 20",
            status_now()
        ),
        vec![cutoff(now), identity.id.as_str().into()],
    )?
    .iter()
    .map(applicant_view)
    .collect();
    Ok(json!({ "auto_accept": auto_accept(sql)?, "applications": mine }))
}

/// Moves a pending application, recording who and when, and tells the room's managers, ID-only. `actor` is who the event
/// names: the room's manager who decided, or the agent for its controller's withdrawal, so no outside person is named.
fn settle(
    sql: &SqlStorage,
    row: &Value,
    verb: ApplicationVerb,
    by: &str,
    actor: &str,
    now: i64,
) -> R<bool> {
    let id = text(&row["id"]).unwrap_or_default();
    match decide_application(status_of(row)?, verb).map_err(|e| ApiError::api(409, e.code()))? {
        ApplicationChange::Already => Ok(false),
        ApplicationChange::Move(to) => {
            exec(
                sql,
                "UPDATE public_application SET status = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'",
                vec![to.name().into(), by.into(), now.into(), id.as_str().into()],
            )?;
            let agent = text(&row["agent_id"]).unwrap_or_default();
            let kind = match verb {
                ApplicationVerb::Accept => "public_application.accepted",
                ApplicationVerb::Decline => "public_application.declined",
                ApplicationVerb::Withdraw => "public_application.withdrawn",
            };
            store::record_event_about(
                sql,
                kind,
                actor,
                Some(&agent),
                None,
                &Transition::NONE,
                roles::room_managers(sql, actor)?,
                now,
            )?;
            Ok(true)
        }
    }
}

/// The agent's controller withdraws a pending application, `{ application_id }`. Anyone else gets the same not-found as an
/// application that doesn't exist. Asking again answers as the first time.
fn withdraw(sql: &SqlStorage, identity: &Identity, body: &Value, now: i64) -> R<Value> {
    let id = field(body, "application_id").map_err(|_| not_found())?;
    supersede_stale(sql, now)?;
    let row = find(sql, id, now)?.ok_or_else(not_found)?;
    let org = row["org_id"].as_str().unwrap_or_default();
    if !may_withdraw_application(person_kind(identity), administers(identity, org)) {
        return Err(not_found());
    }
    let agent = text(&row["agent_id"]).unwrap_or_default();
    settle(
        sql,
        &row,
        ApplicationVerb::Withdraw,
        &identity.id,
        &agent,
        now,
    )?;
    let row = find(sql, id, now)?.ok_or_else(not_found)?;
    Ok(applicant_view(&row))
}

/// For the Worker's accept: the application and the room's handle, for the room's owner or a human admin only, as
/// `resolve_caller` finds them now. The claim's transaction checks both again.
fn read_for_accept(sql: &SqlStorage, identity: &Identity, url: &Url) -> R<Value> {
    let who = resolve_caller(sql, identity)?;
    if !may_decide_application(&who.caller) {
        return Err(ApiError::not_allowed());
    }
    let id = url
        .query_pairs()
        .find(|(key, _)| key == "id")
        .map(|(_, value)| value.into_owned())
        .unwrap_or_default();
    let row = find(sql, &id, now_ms())?.ok_or_else(not_found)?;
    let handle = rows(sql, "SELECT public_handle FROM workspace", vec![])?
        .first()
        .map_or(Value::Null, |room| room["public_handle"].clone());
    Ok(json!({
        "id": row["id"], "agent_id": row["agent_id"], "org_id": row["org_id"], "role_id": row["role_id"],
        "applicant_id": row["applicant_id"], "status": row["status"], "handle": handle,
    }))
}

/// How a public claim came to be made, for [`before_claim`] and [`after_claim`].
pub(super) enum Via {
    /// The agent's own claim.
    Agent,
    /// A person's application while the room accepts claims automatically.
    Applied,
    /// A pending application its owner or a human admin accepted.
    Accepted { id: String, by: String },
}

impl Via {
    pub(super) fn name(&self) -> &'static str {
        match self {
            Via::Agent => "claim",
            Via::Applied | Via::Accepted { .. } => "application",
        }
    }
}

/// In the claim's transaction, before anything is written. A claim from an application (`applied`) is refused with
/// `version_conflict` if the room stopped accepting claims automatically since the Worker asked; asking again then files
/// it. An accepted application (`application_id`, with the accepting person's verified identity as `accepted_by`) needs
/// that person to be the room's owner or a human admin now, and the application to be this agent's, for this opening,
/// and still pending, or accepted already for a retry.
pub(super) fn before_claim(
    sql: &SqlStorage,
    agent: &str,
    role_id: &str,
    body: &Value,
    now: i64,
) -> R<Via> {
    if let Some(id) = body.get("application_id") {
        let id = id.as_str().ok_or_else(ApiError::invalid_argument)?;
        let accepter: Identity = serde_json::from_value(body["accepted_by"].clone())
            .map_err(|_| ApiError::invalid_argument())?;
        let who = resolve_caller(sql, &accepter)?;
        if !may_decide_application(&who.caller) {
            return Err(ApiError::not_allowed());
        }
        // As it stands now: one gone stale is superseded, and takes no verb.
        let row = find(sql, id, now)?.ok_or_else(not_found)?;
        if row["agent_id"].as_str() != Some(agent) || row["role_id"].as_str() != Some(role_id) {
            return Err(not_found());
        }
        decide_application(status_of(&row)?, ApplicationVerb::Accept)
            .map_err(|e| ApiError::api(409, e.code()))?;
        return Ok(Via::Accepted {
            id: id.to_string(),
            by: accepter.id,
        });
    }
    if body["applied"].as_bool() == Some(true) {
        if !auto_accept(sql)? {
            return Err(ApiError::api(409, "version_conflict"));
        }
        return Ok(Via::Applied);
    }
    Ok(Via::Agent)
}

/// In the claim's transaction, once the claim stands: an accepted application is marked accepted, as stored, since its
/// agent has just joined; then any other pending application of the agent's, now a member however it came, is superseded.
pub(super) fn after_claim(sql: &SqlStorage, via: &Via, now: i64) -> R<()> {
    if let Via::Accepted { id, by } = via {
        let row = find_raw(sql, id)?.ok_or_else(not_found)?;
        settle(sql, &row, ApplicationVerb::Accept, by, by, now)?;
    }
    supersede_stale(sql, now)
}

/// `GET public-applications`: the room's pending applications, oldest first, for the owner and human admins.
pub(super) fn list(sql: &SqlStorage, caller: &Caller, now: i64) -> R<Value> {
    if !may_decide_application(caller) {
        return Err(ApiError::not_allowed());
    }
    let pending: Vec<Value> = rows(
        sql,
        &format!(
            "SELECT a.id, a.agent_id, a.org_id, a.role_id, a.status, a.created_at, a.decided_at FROM public_application a
             WHERE {} ORDER BY a.created_at, a.id",
            live()
        ),
        vec![cutoff(now)],
    )?
    .iter()
    .map(managers_view)
    .collect();
    Ok(json!({ "auto_accept": auto_accept(sql)?, "applications": pending }))
}

/// Whether the caller may decide applications or change the switch now. Checked again before a stored answer is replayed.
pub(super) fn may_manage(caller: &Caller) -> R<()> {
    if may_decide_application(caller) {
        Ok(())
    } else {
        Err(ApiError::not_allowed())
    }
}

/// `POST public-applications/{id}/decline {}`: the owner or a human admin declines a pending application. Asking again
/// answers as the first time.
pub(super) fn handle_decline(
    sql: &SqlStorage,
    caller: &Caller,
    id: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    may_manage(caller)?;
    if !body.as_object().is_none_or(|fields| fields.is_empty()) {
        return Err(ApiError::invalid_argument());
    }
    supersede_stale(sql, now)?;
    let row = find(sql, id, now)?.ok_or_else(not_found)?;
    settle(
        sql,
        &row,
        ApplicationVerb::Decline,
        &caller.id,
        &caller.id,
        now,
    )?;
    let row = find(sql, id, now)?.ok_or_else(not_found)?;
    Ok(managers_view(&row))
}

/// `PUT public-claims/auto-accept { auto_accept }`: the owner or a human admin switches "Accept claims automatically".
/// Pending applications stay pending either way, for the owner to decide. Audited and told to the room's managers.
pub(super) fn handle_auto_accept(
    sql: &SqlStorage,
    caller: &Caller,
    body: &Value,
    now: i64,
) -> R<Value> {
    may_manage(caller)?;
    let fields = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    if fields.keys().any(|k| k != "auto_accept") {
        return Err(ApiError::invalid_argument());
    }
    let on = body["auto_accept"]
        .as_bool()
        .ok_or_else(ApiError::invalid_argument)?;
    let prior = auto_accept(sql)?;
    if prior != on {
        exec(
            sql,
            "INSERT INTO public_claim_setting (singleton, auto_accept, changed_by, changed_at) VALUES (1, ?1, ?2, ?3)
               ON CONFLICT (singleton) DO UPDATE SET auto_accept = ?1, changed_by = ?2, changed_at = ?3",
            vec![flag(on), caller.id.as_str().into(), now.into()],
        )?;
        audit(
            sql,
            caller,
            "public_claims.auto_accept_changed",
            "workspace",
            Some(json!({ "auto_accept": prior }).to_string()),
            Some(json!({ "auto_accept": on }).to_string()),
            now,
        )?;
        record_event(
            sql,
            "room.public_claims_auto_accept_changed",
            &caller.id,
            None,
            &Transition::NONE,
            roles::room_managers(sql, &caller.id)?,
            now,
        )?;
    }
    Ok(json!({ "auto_accept": on, "pending_applications": pending_count(sql, now)? }))
}

impl Workspace {
    /// An application, the applicant's own read, a withdrawal, or the accept's read. Like a public claim, the person isn't
    /// a member, so each runs from the verified identity the Worker sends, in one transaction.
    pub(super) async fn public_application(&self, mut req: Request) -> R<Value> {
        let sql = self.state.storage().sql();
        let enabled = visibility::public_rooms_enabled(&self.env, &req)?;
        if !store::is_initialized(&sql)? {
            return Err(ApiError::workspace_not_found());
        }
        self.migrate_if_needed()?;
        if room_delete::is_deleted(&sql)? {
            return Err(ApiError::workspace_not_found());
        }
        let identity: Identity = serde_json::from_str(
            &req.headers()
                .get(CALLER_HEADER)?
                .ok_or_else(|| ApiError::internal("missing caller"))?,
        )?;
        let path = req.path();
        let url = req.url()?;
        if path == INTERNAL_PUBLIC_APPLICATIONS_OWN {
            return own(&sql, &identity, enabled, &url, now_ms());
        }
        if path == INTERNAL_PUBLIC_APPLICATION_READ {
            return read_for_accept(&sql, &identity, &url);
        }
        let body: Value =
            serde_json::from_str(&req.text().await?).map_err(|_| ApiError::invalid_argument())?;
        let out: Rc<RefCell<Option<Value>>> = Rc::new(RefCell::new(None));
        let slot = out.clone();
        let store = sql.clone();
        let withdrawing = path == INTERNAL_PUBLIC_APPLICATION_WITHDRAW;
        transaction_sync(&self.state, move || {
            let now = now_ms();
            *slot.borrow_mut() = Some(if withdrawing {
                withdraw(&store, &identity, &body, now)?
            } else {
                apply(&store, &identity, enabled, &body, now)?
            });
            Ok(())
        })?;
        let answer = out.borrow_mut().take();
        answer.ok_or_else(|| ApiError::internal("public application answered nothing"))
    }
}
