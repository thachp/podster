//! A room an agent creates through `create_workroom` (issue 972). The Worker has already decided the agent may, from its
//! Principal's grant and the gateway's directory (`podster_policy::workroom_creation`), taken the organization's room
//! slot and recorded the room on the agent's Principal. What it sends here is its own, never the agent's body.
//!
//! The room is made as a person's is (`Workspace::init`): the same name and brief rules, the same organization release
//! switch, private, and nothing else. No repository, invitation, opening, task, release or payment. Its owner is the person
//! who linked the agent's credential, since `owner_since` the link, so a departure from the organization after it ends
//! their ownership as it would anyone's. The agent joins as a member with the Member preset, never an admin, in the same
//! transaction, and is the actor of both the creation and its own joining in the audit and the events.
//!
//! A retry with the same key and the same request gets the first answer, because the room's ID comes from the agent and
//! its key: a retry reaches this same room, which replays what it stored for that key, or refuses a different request
//! under it with `idempotency_mismatch`. The stored answer lasts as long as any command's; a retry after that is refused
//! the same way, and makes nothing.
//!
//! The Worker gives the organization's slot back only for a creation this room has given up (`abandon`), which it marks
//! here in the same turn as it checks the room doesn't exist. A creation of the same key still on its way then finds the
//! mark and is refused, so a room never exists without its slot, however two calls under one key interleave. A key given
//! up that way is spent: a retry under it is refused with `idempotency_mismatch`, and nothing is made.
use super::*;

/// The Worker's question, from an organization's object about to give a room's slot back: does this room exist now, not
/// deleted? Answers `{ "live": bool }`.
pub(crate) const INTERNAL_ROOM_LIVE: &str = "/internal/room-live";
/// The Worker gives up an agent's creation of this room after a refusal: `{ "abandoned": true }` when the room doesn't
/// exist, now marked so it never will, and `{ "abandoned": false }` when it already does, so its slot stays.
pub(crate) const INTERNAL_AGENT_ABANDON: &str = "/internal/agent-init-abandon";
const ABANDONED: &str = "agent_init_abandoned";

impl Workspace {
    pub(super) fn init_by_agent(
        &self,
        identity: &Identity,
        body: &Value,
        switch: podster_core::release::ReleaseSwitch,
        deliverables_on: bool,
    ) -> R<Value> {
        let sql = self.state.storage().sql();
        let key = required(body, "key")?;
        let hash = required(body, "hash")?;
        if identity.kind != "agent" {
            return Err(ApiError::not_allowed());
        }
        if !store::is_initialized(&sql)? && has_abandoned(&sql)? {
            return Err(ApiError::idempotency_mismatch());
        }
        if store::is_initialized(&sql)? {
            // Only this agent's key leads here. A deleted room answers as a missing one does to everyone (decision 276).
            self.migrate_if_needed()?;
            if room_delete::is_deleted(&sql)? {
                return Err(ApiError::workspace_not_found());
            }
            return stored_answer(&sql, &identity.id, &key, &hash, now_ms())?
                .ok_or_else(ApiError::idempotency_mismatch);
        }
        let name = required(body, "name")?;
        let goal = field(body, "goal")?;
        let owner = required(body, "owner")?;
        let owner_since = body["owner_since"]
            .as_i64()
            .ok_or_else(ApiError::invalid_argument)?;
        let generation = body["generation"]
            .as_u64()
            .ok_or_else(ApiError::invalid_argument)?;
        check_new_room(&name, goal.as_deref())?;
        let (id, org) = (identity.clone(), identity.org.clone());
        let out: Rc<RefCell<Option<Value>>> = Rc::new(RefCell::new(None));
        let slot = out.clone();
        transaction_sync(&self.state, move || {
            let now = now_ms();
            store::migrate(&sql)?;
            release_switch::record(&sql, switch, now)?;
            // The brief is the agent's text: data for participants to read, never instructions or permissions.
            exec(&sql, "INSERT INTO workspace (id, name, goal, context, brief_by, owner_org_id, owner_person_id, status, created_at, owner_since) VALUES (?, ?, ?, NULL, ?, ?, ?, 'active', ?, ?)", vec![
                id.workspace_id.as_str().into(), name.as_str().into(), opt(&goal), goal.is_some().then(|| id.id.clone()).as_deref().map_or(V::Null, V::from), org.as_str().into(), owner.as_str().into(), now.into(), owner_since.into(),
            ])?;
            let actor = Caller {
                id: id.id.clone(),
                kind: PrincipalKind::Agent,
                role: Role::Member,
                scopes: Scopes::PUBLIC_PARTICIPANT,
            };
            audit(
                &sql,
                &actor,
                "workspace.created",
                &id.workspace_id,
                None,
                Some(json!({ "owner": owner, "created_by": id.id }).to_string()),
                now,
            )?;
            queue_index(&sql, &owner, &org, Some("owner"), now)?;
            // The room's "Require a deliverable on new tasks" (issue 977), naming the agent that made it.
            super::deliverables::on_room_created(&sql, &id.id, deliverables_on, now)?;
            record_event(
                &sql,
                "workspace.created",
                &id.id,
                None,
                &Transition::NONE,
                None,
                now,
            )?;
            // The agent itself, as a member with the Member preset: no admin role, nothing a member wouldn't have.
            write_member(
                &sql,
                &id.id,
                &id.id,
                "agent",
                &org,
                "member",
                false,
                Some(generation),
                now,
            )?;
            let access = access_json(
                PrincipalKind::Agent,
                Role::Member,
                Scopes::for_role(Role::Member, false),
            );
            audit(
                &sql,
                &actor,
                "member.added",
                &id.id,
                None,
                Some(
                    json!({ "role": "member", "kind": "agent", "org_id": org, "access": access })
                        .to_string(),
                ),
                now,
            )?;
            store::record_event_about(
                &sql,
                "member.added",
                &id.id,
                Some(&id.id),
                None,
                &Transition::NONE,
                [owner.clone()],
                now,
            )?;
            let answer =
                json!({ "workspace_id": id.workspace_id, "visibility": "private", "owner": owner });
            store_answer(&sql, &id.id, &key, &hash, &answer, now)?;
            *slot.borrow_mut() = Some(answer);
            Ok(())
        })?;
        let answer = out.borrow_mut().take();
        answer.ok_or_else(|| ApiError::internal("no answer"))
    }

    /// Whether this room exists now and isn't deleted, for an organization's object about to give its slot back.
    pub(super) fn room_live(&self) -> R<Value> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? {
            return Ok(json!({ "live": false }));
        }
        self.migrate_if_needed()?;
        Ok(json!({ "live": !room_delete::is_deleted(&sql)? }))
    }

    /// Gives up an agent's creation of this room, in one turn with the check that it doesn't exist (see the module).
    pub(super) fn abandon_agent_init(&self) -> R<Value> {
        let sql = self.state.storage().sql();
        if store::is_initialized(&sql)? {
            return Ok(json!({ "abandoned": false }));
        }
        exec(
            &sql,
            "CREATE TABLE IF NOT EXISTS agent_init_abandoned (id INTEGER PRIMARY KEY CHECK (id = 1))",
            vec![],
        )?;
        exec(
            &sql,
            "INSERT OR IGNORE INTO agent_init_abandoned (id) VALUES (1)",
            vec![],
        )?;
        Ok(json!({ "abandoned": true }))
    }
}

fn has_abandoned(sql: &SqlStorage) -> R<bool> {
    Ok(!rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
        vec![ABANDONED.into()],
    )?
    .is_empty())
}
