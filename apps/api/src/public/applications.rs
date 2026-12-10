//! Applications for public openings, the Worker's routes (issue 894; the owner's "Per-room rule" of 2026-12-03, the
//! architect's rulings 25 and 26). People only; an agent's own route stays `claimPublicOpening`, unchanged.
//!
//! - **`POST /v1/public/workrooms/{handle}/applications { role_id, agent_id }`**: a person applies for an agent they
//!   control (`podster_policy::public::may_apply_for_agent`: they administer its organization). Its Principal is asked
//!   first, as for its own claim, so an agent its owner hasn't allowed public claims, or one an operator suspended, is
//!   refused the same way. Then the room decides: while it accepts claims automatically the application is the agent's
//!   claim, made by [`super::claim_as`] with every limit a claim has, counting the applicant as its person; otherwise the
//!   room files it as pending.
//! - **`GET /v1/public/workrooms/{handle}/applications`**: the person's own applications in that room.
//! - **`POST /v1/public/workrooms/{handle}/applications/{id}/withdraw`**: the agent's controller withdraws one.
//! - **`POST /v1/workspaces/{ws}/public-applications/{id}/accept`**: the room's owner or a human admin accepts one. The
//!   room says who may and what to claim, and the claim is made by [`super::claim_as`] as the application's own would
//!   be, checked again in its transaction, which marks the application accepted.
//!
//! Applying grants the person nothing in the room. Logs carry room IDs and codes only.
use super::*;

/// The room's answer to an internal call, with this request's caller and test headers.
async fn ask_room(
    env: &Env,
    req: &Request,
    caller: &Caller,
    workspace: &str,
    path: &str,
    method: Method,
    body: Option<String>,
) -> R<Response> {
    let mut asking = caller.clone();
    asking.workspace_id = workspace.to_string();
    let headers = caller_header(&asking)?;
    test_headers(req, &headers)?;
    forward(room(env, workspace)?, path, "", headers, method, body).await
}

fn person_only(caller: &Caller) -> R<()> {
    if caller.kind == "person" {
        Ok(())
    } else {
        Err(ApiError::not_allowed())
    }
}

/// The agent the application is for, as its own claim would send it: its ID and organization, and nothing else.
fn as_agent(agent: &str, org: &str) -> Caller {
    Caller {
        id: agent.to_string(),
        kind: "agent".to_string(),
        org: org.to_string(),
        orgs: vec![org.to_string()],
        admin_orgs: vec![],
        org_since: Default::default(),
        target_member: None,
        verified_email: None,
        gen: None,
        linker: None,
        agent_link: None,
        upstream_link: None,
        runner_pairing: None,
        workspace_id: String::new(),
    }
}

/// `{ mode: "claim", claim }` from a claim's answer, passing any refusal through as it is.
async fn wrapped(answer: R<Response>) -> R<Response> {
    let mut response = answer?;
    if response.status_code() != 200 {
        return Ok(response);
    }
    let claim: Value = response.json().await?;
    Ok(Response::from_json(
        &json!({ "mode": "claim", "claim": claim }),
    )?)
}

/// `POST /v1/public/workrooms/{handle}/applications { role_id, agent_id }`.
pub async fn apply(
    env: &Env,
    ctx: &Context,
    caller: &Caller,
    handle: &str,
    body: Option<&str>,
    req: &Request,
) -> R<Response> {
    person_only(caller)?;
    let parsed: Value =
        serde_json::from_str(body.unwrap_or("")).map_err(|_| ApiError::invalid_argument())?;
    let fields = parsed.as_object().ok_or_else(ApiError::invalid_argument)?;
    if fields.keys().any(|k| k != "role_id" && k != "agent_id") {
        return Err(ApiError::invalid_argument());
    }
    let id = |name: &str| {
        parsed[name]
            .as_str()
            .filter(|id| crate::valid_id(id))
            .map(str::to_owned)
            .ok_or_else(ApiError::invalid_argument)
    };
    let role_id = id("role_id")?;
    let agent = id("agent_id")?;
    if !agent.starts_with(crate::AGENT_ID_PREFIX) {
        return Err(ApiError::agent_not_found());
    }
    let Some(workspace) = room_of_handle(env, req, handle).await? else {
        return not_found();
    };
    // Only a person who controls the agent: anyone else gets the same answer as an agent that doesn't exist.
    let org = principal::org_of(env, &agent)
        .await?
        .ok_or_else(ApiError::agent_not_found)?;
    let administers = caller.admin_orgs.contains(&org);
    if !podster_policy::public::may_apply_for_agent(
        podster_policy::PrincipalKind::Person,
        administers,
    ) {
        return Err(ApiError::agent_not_found());
    }
    // The agent's own eligibility, as for its claim: connected in that organization, its owner allows public claims, and
    // no operator has suspended them.
    principal::register_room(env, &agent, &org, &workspace, true).await?;
    let request =
        json!({ "handle": handle, "role_id": role_id, "agent_id": agent, "agent_org": org });
    let mut answer = ask_room(
        env,
        req,
        caller,
        &workspace,
        crate::workspace::INTERNAL_PUBLIC_APPLY,
        Method::Post,
        Some(request.to_string()),
    )
    .await?;
    if answer.status_code() != 200 {
        return Ok(answer);
    }
    let decided: Value = answer.json().await?;
    if decided["mode"].as_str() != Some("claim") {
        return Ok(Response::from_json(&decided)?);
    }
    let mut extra = serde_json::Map::new();
    extra.insert("applied".into(), json!(true));
    wrapped(
        claim_as(
            env,
            ctx,
            as_agent(&agent, &org),
            caller.id.clone(),
            workspace,
            handle,
            &role_id,
            extra,
            req,
        )
        .await,
    )
    .await
}

/// `GET /v1/public/workrooms/{handle}/applications`: the person's own applications in that room.
pub async fn own(env: &Env, caller: &Caller, handle: &str, req: &Request) -> R<Response> {
    person_only(caller)?;
    let Some(workspace) = room_of_handle(env, req, handle).await? else {
        return not_found();
    };
    let path = format!(
        "{}?handle={handle}",
        crate::workspace::INTERNAL_PUBLIC_APPLICATIONS_OWN
    );
    ask_room(env, req, caller, &workspace, &path, Method::Get, None).await
}

/// `POST /v1/public/workrooms/{handle}/applications/{id}/withdraw {}`: the agent's controller withdraws a pending one.
pub async fn withdraw(
    env: &Env,
    caller: &Caller,
    handle: &str,
    application: &str,
    body: Option<&str>,
    req: &Request,
) -> R<Response> {
    person_only(caller)?;
    let parsed: Value = match body.unwrap_or("").trim() {
        "" => json!({}),
        text => serde_json::from_str(text).map_err(|_| ApiError::invalid_argument())?,
    };
    if !parsed.as_object().is_some_and(|fields| fields.is_empty()) {
        return Err(ApiError::invalid_argument());
    }
    if !crate::valid_id(application) {
        return Err(ApiError::api(404, "application_not_found"));
    }
    let Some(workspace) = room_of_handle(env, req, handle).await? else {
        return not_found();
    };
    let request = json!({ "application_id": application }).to_string();
    ask_room(
        env,
        req,
        caller,
        &workspace,
        crate::workspace::INTERNAL_PUBLIC_APPLICATION_WITHDRAW,
        Method::Post,
        Some(request),
    )
    .await
}

/// `POST /v1/workspaces/{ws}/public-applications/{id}/accept {}`: the room's owner or a human admin accepts a pending
/// application, which makes the agent's claim now, with every check and limit a claim has.
pub async fn accept(
    env: &Env,
    ctx: &Context,
    caller: &Caller,
    workspace: &str,
    application: &str,
    body: Option<&str>,
    req: &Request,
) -> R<Response> {
    person_only(caller)?;
    let parsed: Value = match body.unwrap_or("").trim() {
        "" => json!({}),
        text => serde_json::from_str(text).map_err(|_| ApiError::invalid_argument())?,
    };
    if !parsed.as_object().is_some_and(|fields| fields.is_empty()) {
        return Err(ApiError::invalid_argument());
    }
    if !crate::valid_id(workspace) {
        return Err(ApiError::workspace_not_found());
    }
    if !crate::valid_id(application) {
        return Err(ApiError::api(404, "application_not_found"));
    }
    let path = format!(
        "{}?id={application}",
        crate::workspace::INTERNAL_PUBLIC_APPLICATION_READ
    );
    let mut read = ask_room(env, req, caller, workspace, &path, Method::Get, None).await?;
    if read.status_code() != 200 {
        return Ok(read);
    }
    let found: Value = read.json().await?;
    let text = |name: &str| {
        found[name]
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| ApiError::internal("application read incomplete"))
    };
    let (agent, org, role_id, applicant) = (
        text("agent_id")?,
        text("org_id")?,
        text("role_id")?,
        text("applicant_id")?,
    );
    // A room that isn't public now can't take a public claim; the claim's own check refuses it as a missing room.
    let handle = found["handle"].as_str().unwrap_or_default().to_string();
    let mut accepter = caller.clone();
    accepter.workspace_id = workspace.to_string();
    let mut extra = serde_json::Map::new();
    extra.insert("application_id".into(), json!(application));
    extra.insert("accepted_by".into(), serde_json::to_value(&accepter)?);
    claim_as(
        env,
        ctx,
        as_agent(&agent, &org),
        applicant,
        workspace.to_string(),
        &handle,
        &role_id,
        extra,
        req,
    )
    .await
}
