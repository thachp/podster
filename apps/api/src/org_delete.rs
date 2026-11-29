//! Deleting an organization (decision 278): the Worker's two routes. `POST /v1/orgs/{org}/delete` (`deleteOrganization`) is
//! reached only from the gateway's own delete, which holds its directory's lock and states the facts on the one assertion
//! field only that path sets; the organization's own object decides and commits (`principal::org_delete`).
//! `POST /v1/moderation/organizations/{org}/restore` (`restoreOrganization`) is a Podster operator's, within the 7 days.
//! Logs carry IDs and codes only.

use crate::error::ApiError;
use crate::{valid_id, Caller};
use podster_assertion::OrgDeletion;
use serde_json::{json, Value};
use worker::*;

type R<T> = std::result::Result<T, ApiError>;

async fn call_org(env: &Env, org: &str, path: &str, body: &Value) -> R<Response> {
    let stub = env
        .durable_object("PRINCIPAL")?
        .id_from_name(org)?
        .get_stub()?;
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        .with_body(Some(body.to_string().into()));
    Ok(stub
        .fetch_with_request(Request::new_with_init(
            &format!("https://principal{path}"),
            &init,
        )?)
        .await?)
}

/// `deleteOrganization`. A person's alone; anything else, and any request without the gateway's facts for this same
/// organization, is `not_allowed`. The body is `{ confirm_name }` and nothing else.
pub async fn delete(
    env: &Env,
    caller: &Caller,
    deletion: Option<OrgDeletion>,
    org: &str,
    key: Option<String>,
    body: Option<&str>,
) -> R<Response> {
    if !valid_id(org) {
        return Err(ApiError::not_found());
    }
    let deletion = deletion
        .filter(|facts| caller.kind == "person" && facts.org == org)
        .ok_or_else(ApiError::not_allowed)?;
    let key = key
        .filter(|key| !key.is_empty() && key.len() <= 200)
        .ok_or_else(ApiError::idempotency_required)?;
    if deletion.check_only {
        let mut answer = call_org(
            env,
            org,
            "/internal/org-delete-check",
            &json!({ "actor": caller.id, "key": key }),
        )
        .await?;
        let status = answer.status_code();
        let value: Value = answer.json().await?;
        if status != 200 {
            return Err(ApiError::internal("the organization didn't answer"));
        }
        return Ok(Response::from_json(&value)?);
    }
    let parsed: Value =
        serde_json::from_str(body.unwrap_or("")).map_err(|_| ApiError::invalid_argument())?;
    let confirm_name = parsed
        .as_object()
        .filter(|fields| fields.keys().all(|k| k == "confirm_name"))
        .and_then(|fields| fields.get("confirm_name"))
        .and_then(Value::as_str)
        .ok_or_else(ApiError::invalid_argument)?;
    if deletion.agents.iter().any(|agent| !valid_id(agent)) {
        return Err(ApiError::invalid_argument());
    }
    let ask = json!({
        "org": org, "actor": caller.id, "kind": caller.kind, "key": key, "confirm_name": confirm_name,
        "name": deletion.name, "personal": deletion.personal, "caller_is_member": deletion.caller_is_member,
        "caller_is_admin": deletion.caller_is_admin, "caller_is_original_creator": deletion.caller_is_original_creator,
        "admin_count": deletion.admin_count, "agents": deletion.agents,
    });
    let mut answered = call_org(env, org, "/internal/org-delete", &ask).await?;
    if answered.status_code() != 200 {
        // The object's own refusal, as it gave it.
        return Ok(answered);
    }
    let value: Value = answered.json().await?;
    if value["refused"].as_str() == Some("organization_has_workrooms") {
        return Ok(Response::from_json(&json!({
            "error": { "code": "organization_has_workrooms", "message": "organization_has_workrooms" },
            "workspace_ids": value["workspace_ids"],
        }))?
        .with_status(409));
    }
    console_log!(
        "{}",
        json!({ "at": "organization.deleted", "org": org, "by": caller.id })
    );
    Ok(Response::from_json(&value)?)
}

/// `restoreOrganization`: a Podster operator, within 7 days of the delete and before the erasure. Answers
/// `{ status: "restored", deleted_by }`, which the gateway uses to make the person who deleted it its only admin. The
/// operators' own record keeps who did it; the organization's own events say Podster.
pub async fn restore(env: &Env, caller: &Caller, org: &str, key: Option<String>) -> R<Response> {
    crate::moderation::require_operator(env, caller)?;
    let key = key
        .filter(|key| !key.is_empty() && key.len() <= 200)
        .ok_or_else(ApiError::idempotency_required)?;
    if !valid_id(org) {
        return Err(ApiError::not_found());
    }
    let mut answered = call_org(
        env,
        org,
        "/internal/org-restore",
        &json!({ "operator": caller.id, "key": key }),
    )
    .await?;
    if answered.status_code() != 200 {
        return Ok(answered);
    }
    let value: Value = answered.json().await?;
    crate::moderation::record_operator_action(
        env,
        &caller.id,
        "organization",
        org,
        "organization_restore",
    )
    .await;
    console_log!(
        "{}",
        json!({ "at": "organization.restored", "org": org, "operator": caller.id })
    );
    Ok(Response::from_json(&value)?)
}

/// Whether an organization is deleted now, from its own object. A deleted room's restore asks this first.
pub async fn is_deleted(env: &Env, org: &str) -> R<bool> {
    let mut answered = call_org(env, org, "/internal/org-status", &json!({})).await?;
    if answered.status_code() != 200 {
        return Err(ApiError::internal("the organization didn't answer"));
    }
    let value: Value = answered.json().await?;
    Ok(value["deleted"].as_bool() == Some(true))
}
