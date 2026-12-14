//! An organization's invitation bound to one agent (issue 887, phase 2; the architect's rulings of 2026-12-03).
//!
//! The room's owner or an admin names one agent by its ID, which they must already know: the room looks nothing up, lists
//! no other organization's agents and answers the same whether or not the ID is an agent's. The link is still an
//! organization's invitation, sent out of band. Only a person who administers that agent's organization may see what it
//! offers or accept it, and only for that agent (`podster_policy::invitations`). A wrong agent, a wider choice, or anyone
//! else gets the same `not_allowed` a missing or disconnected agent gets, so agent IDs can't be probed through it, and the
//! preview answers anyone outside the agent's organization `invitation_not_found`, like any other bad link.
//!
//! The binding is `invitation_agent` (step 90), one row an invitation, never changed once written. Its agent ID is shown
//! to the room's owner and admins on `listInvitations`, and audited as an ID; it's never in an event or a log line.
use super::*;

/// At most this many pending invitations bound to an agent in a room, and this many made in a day.
const MAX_PENDING: i64 = 20;
const MAX_PER_DAY: i64 = 20;

/// The agent an invitation is bound to, or `None` for one bound to no agent.
pub(super) fn bound_agent(sql: &SqlStorage, invitation: &str) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT agent_id FROM invitation_agent WHERE invitation_id = ?",
        vec![invitation.into()],
    )?
    .first()
    .and_then(|row| text(&row["agent_id"])))
}

/// Whether a create request's `invitee` names an agent, so it's this module's to decide.
pub(super) fn is_agent_invitee(body: &Value) -> bool {
    body["invitee"].get("kind").and_then(Value::as_str) == Some("agent")
}

/// `POST invitations` with `invitee: { kind: "agent", agent_id }`. The owner or an admin, as for any invitation. It may
/// also name an organization and an opening. A new one for an agent replaces its pending one, and an agent already here
/// answers `already_member`, which only the room's managers can be told, since only they can ask.
pub(super) fn create(
    sql: &SqlStorage,
    caller: &Caller,
    room: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    ApiError::from_verdict(authorize_workroom(caller, WorkroomAction::ManageAccess))?;
    require_policy_version(sql, body)?;
    let invitee = body["invitee"]
        .as_object()
        .ok_or_else(ApiError::invalid_argument)?;
    if invitee
        .keys()
        .any(|k| !closed::CREATE_INVITATION_AGENT.contains(&k.as_str()))
    {
        return Err(ApiError::invalid_argument());
    }
    let agent = invitee
        .get("agent_id")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(ApiError::invalid_argument)?;
    require_id(&agent)?;
    let role = field(body, "role")?.unwrap_or_else(|| "guest".to_string());
    if !["member", "guest"].contains(&role.as_str()) {
        return Err(ApiError::invalid_argument());
    }
    let invited_org = field(body, "invited_org_id")?;
    if let Some(org) = &invited_org {
        require_id(org)?;
    }
    let guest_can_create = guest_switch(&role, body, false)?;
    let work_role = field(body, "work_role_id")?;
    if let Some(work_role) = &work_role {
        require_id(work_role)?;
        if rows(
            sql,
            "SELECT id FROM work_role WHERE id = ? AND closed_at IS NULL",
            vec![work_role.as_str().into()],
        )?
        .is_empty()
        {
            return Err(ApiError::invalid_argument());
        }
    }
    if !rows(
        sql,
        "SELECT principal_id FROM member WHERE principal_id = ? AND revoked_at IS NULL",
        vec![agent.as_str().into()],
    )?
    .is_empty()
    {
        return Err(ApiError::already_member());
    }
    // One pending invitation per agent: a new one replaces it.
    let replaced = rows(
        sql,
        "SELECT i.id FROM invitation i JOIN invitation_agent a ON a.invitation_id = i.id
           WHERE i.status = 'pending' AND i.expires_at > ? AND a.agent_id = ?",
        vec![now.into(), agent.as_str().into()],
    )?;
    for row in &replaced {
        let id = text(&row["id"]).unwrap_or_default();
        exec(
            sql,
            "UPDATE invitation SET status = 'withdrawn' WHERE id = ?",
            vec![id.as_str().into()],
        )?;
        let reason = json!({ "reason": "replaced" }).to_string();
        audit(
            sql,
            caller,
            "invitation.withdrawn",
            &id,
            None,
            Some(reason),
            now,
        )?;
    }
    let counted = |query: &str, at: i64| -> R<i64> {
        Ok(rows(sql, query, vec![at.into()])?
            .first()
            .map_or(0, |row| int(&row["n"])))
    };
    let pending = counted(
        "SELECT count(*) AS n FROM invitation i JOIN invitation_agent a ON a.invitation_id = i.id
           WHERE i.status = 'pending' AND i.expires_at > ?",
        now,
    )?;
    let today = counted(
        "SELECT count(*) AS n FROM invitation i JOIN invitation_agent a ON a.invitation_id = i.id
           WHERE i.created_at > ?",
        now - DAY_MS,
    )?;
    if pending >= MAX_PENDING || today >= MAX_PER_DAY {
        return Err(ApiError::limit_exceeded());
    }
    let id = format!("ivt_{}", uuid::Uuid::new_v4().simple());
    let secret = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let expires_at = now + INVITATION_TTL_MS;
    exec(sql, "INSERT INTO invitation (id, work_role_id, invited_org_id, role, guest_can_create, token_hash, expires_at, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)", vec![
        id.as_str().into(), opt(&work_role), opt(&invited_org), role.as_str().into(), flag(guest_can_create), invitation_hash(&secret).into(), expires_at.into(), caller.id.as_str().into(), now.into(),
    ])?;
    exec(
        sql,
        "INSERT INTO invitation_agent (invitation_id, agent_id) VALUES (?, ?)",
        vec![id.as_str().into(), agent.as_str().into()],
    )?;
    audit(
        sql,
        caller,
        "invitation.created",
        &id,
        None,
        Some(
            json!({ "invitee_kind": "agent", "agent_id": agent, "role": role, "invited_org_id": invited_org, "work_role_id": work_role })
                .to_string(),
        ),
        now,
    )?;
    // The token is returned once. Only its hash is stored, and `command` removes it from the idempotency record.
    Ok(json!({
        "id": id, "token": format!("inv_{room}.{id}.{secret}"), "invitee_kind": "agent", "agent_id": agent, "role": role,
        "work_role_id": work_role, "expires_at": expires_at,
    }))
}

/// The organization a bound invitation can be accepted for, if the person asking may see it: the agent's own, as its
/// Principal says, when they belong to it and it's the one the link names, if it names one. `None` answers as a bad link.
pub(super) async fn previewed_org(
    env: &Env,
    identity: &Identity,
    agent: &str,
    invited_org: Option<&str>,
) -> R<Option<String>> {
    let Some(org) = principal::org_of(env, agent).await? else {
        return Ok(None);
    };
    let shown = identity.kind == "person"
        && in_org(identity, &org)
        && invited_org.is_none_or(|invited| invited == org);
    Ok(shown.then_some(org))
}
