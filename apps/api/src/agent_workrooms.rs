//! `POST /v1/agent-workrooms`, the `create_workroom` capability (issue 972): an agent creates a private room in its own
//! organization, which a person who administers that organization let it do.
//!
//! Who may is Rust's, here, before anything is taken: the agent's Principal says which organization it belongs to and
//! what its grant names, the gateway's directory says whether the person who linked its credential administers that
//! organization now, and `podster_policy::workroom_creation` decides. A refusal takes no slot, records no room and
//! names no room, since nothing was made. Then, as a person's creation does, the organization's room slot is taken (at
//! most 20 rooms), the room is recorded on the agent's Principal, so a disconnect reaches it, and the room is made by
//! its own object (`Workspace::init_by_agent`), which applies the web's name and brief rules.
//!
//! The room's ID comes from the agent and its idempotency key, so a retry reaches the same room, takes no second slot, and
//! gets the first answer. Only a definite refusal of a slot this call took gives it back.
use crate::error::ApiError;
use crate::{caller_header, forward, principal, room_limit_applies, valid_id, Caller};
use podster_policy::workroom_creation::{
    may_agent_create_workroom, AgentCreation, CreationRefusal,
};
use podster_policy::PrincipalKind;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use worker::*;

/// The longest idempotency key a room keeps, as for every command.
const MAX_KEY_BYTES: usize = 255;
/// The only fields the request may carry.
const FIELDS: [&str; 3] = ["org_id", "name", "description"];

/// The room's ID for this agent's key. A retry with the same key reaches the same room; another agent's key never does,
/// because its ID is part of what's hashed.
pub(crate) fn workspace_for(agent: &str, key: &str) -> String {
    let digest = Sha256::digest(format!("podster.create_workroom\n{agent}\n{key}").as_bytes());
    format!("ws_{}", &format!("{digest:x}")[..32])
}

pub async fn create(
    env: &Env,
    caller: &mut Caller,
    key: Option<String>,
    body: Option<&str>,
) -> std::result::Result<Response, ApiError> {
    if caller.kind != "agent" {
        return Err(ApiError::not_allowed());
    }
    let key = key
        .filter(|k| !k.is_empty() && k.len() <= MAX_KEY_BYTES)
        .ok_or_else(ApiError::idempotency_required)?;
    let body: Value =
        serde_json::from_str(body.unwrap_or_default()).map_err(|_| ApiError::invalid_argument())?;
    let fields = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    if fields.keys().any(|k| !FIELDS.contains(&k.as_str())) {
        return Err(ApiError::invalid_argument());
    }
    let org = body["org_id"]
        .as_str()
        .filter(|org| valid_id(org))
        .ok_or_else(ApiError::invalid_argument)?
        .to_string();
    let name = body["name"]
        .as_str()
        .ok_or_else(ApiError::invalid_argument)?
        .to_string();
    let description = match body.get("description") {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) => Some(text.clone()),
        Some(_) => return Err(ApiError::invalid_argument()),
    };

    // Authority first: nothing is taken or recorded for an agent that may not. The assertion's organization is the agent's
    // too, and must agree with what it asked for, before its Principal is read.
    if caller.org != org {
        return Err(ApiError::not_allowed()
            .with_details(json!({ "rule": CreationRefusal::OtherOrganization.code() })));
    }
    let (agent_org, granted_org) = principal::workroom_creation_grant(env, &caller.id).await?;
    let linker = caller
        .linker
        .clone()
        .filter(|linker| valid_id(&linker.person));
    may_agent_create_workroom(AgentCreation {
        kind: PrincipalKind::Agent,
        agent_org: agent_org.as_deref().unwrap_or_default(),
        requested_org: &org,
        granted_org: granted_org.as_deref(),
        linker_present: linker.is_some(),
        linker_administers: linker.as_ref().is_some_and(|linker| linker.admin),
    })
    .map_err(|refusal| ApiError::not_allowed().with_details(json!({ "rule": refusal.code() })))?;
    let Some(linker) = linker else {
        return Err(ApiError::not_allowed());
    };
    // The web's rules, before a slot is taken. The room applies them again.
    crate::workspace::check_new_room(&name, description.as_deref())?;

    let workspace = workspace_for(&caller.id, &key);
    // The parsed request, so the same fields in another order are the same request.
    let hash = format!(
        "{:x}",
        Sha256::digest(
            json!({ "org_id": org, "name": name, "description": description })
                .to_string()
                .as_bytes()
        )
    );
    let newly = if room_limit_applies(&org) {
        principal::reserve_org_room(env, &org, &workspace).await?
    } else {
        false
    };
    let made = async {
        let generation = principal::register_room(env, &caller.id, &org, &workspace, false).await?;
        caller.workspace_id = workspace.clone();
        let stub = env
            .durable_object("WORKSPACE")?
            .id_from_name(&workspace)?
            .get_stub()?;
        let request = json!({
            "key": key,
            "hash": hash,
            "name": name,
            "goal": description,
            "owner": linker.person,
            "owner_since": linker.since,
            "generation": generation,
        });
        forward(
            stub,
            crate::INTERNAL_AGENT_INIT_PATH,
            "",
            caller_header(caller)?,
            Method::Post,
            Some(request.to_string()),
        )
        .await
    }
    .await;
    // A failure can come after the room committed, so only a definite refusal gives anything back. Even then, another call
    // under the same key may have made the room, or be about to: the room gives the creation up only while it doesn't
    // exist, marking it so it never will, and only then are this call's slot and the agent's record of the room given back.
    // The organization's object also keeps the slot of any room that exists (`release_org_room`).
    let refused = match &made {
        Ok(response) => (400..500).contains(&response.status_code()),
        Err(error) => error.status_and_code().0 < 500,
    };
    if refused && abandon(env, &workspace).await {
        if newly {
            if let Err(error) = principal::release_org_room(env, &org, &workspace).await {
                console_error!("couldn't give back a room slot: {:?}", error.code());
            }
        }
        if let Err(error) = principal::forget_room(env, &caller.id, &workspace).await {
            console_error!("couldn't forget a room never made: {:?}", error.code());
        }
    }
    made
}

/// Gives up this agent's creation of the room, if the room doesn't exist. True only when the room said so: an error keeps
/// everything, which can only leave a slot counted too many, never a room without one.
async fn abandon(env: &Env, workspace: &str) -> bool {
    let asked = async {
        let stub = env
            .durable_object("WORKSPACE")?
            .id_from_name(workspace)?
            .get_stub()?;
        let mut init = RequestInit::new();
        init.with_method(Method::Post);
        let mut response = stub
            .fetch_with_request(Request::new_with_init(
                &format!(
                    "https://workspace{}",
                    crate::workspace::INTERNAL_AGENT_ABANDON
                ),
                &init,
            )?)
            .await?;
        if response.status_code() != 200 {
            return Ok::<bool, ApiError>(false);
        }
        Ok(response.json::<Value>().await?["abandoned"] == Value::Bool(true))
    };
    asked.await.unwrap_or(false)
}
