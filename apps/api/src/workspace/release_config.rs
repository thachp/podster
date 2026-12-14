//! The room's release configuration, read and set (`getReleaseConfig`, `setReleaseConfig`; M6 step 6, ADR 0010).
//!
//! **Who and where** are `podster_policy::release::authorize_release_config` and `release_view`: a person who is the
//! room's owner or an admin, with that authority holding, and never an agent (decision 215). Switching release on needs
//! everything release needs at all ([`podster_policy::release::release_room_allows`]); switching it off is always
//! allowed to them, since it only takes down. **What it does** is `podster_core::release::release_config_change`: from
//! the version the caller read, on, off, or unchanged.
//!
//! **Switching off is ADR 0010's `release_off` trigger.** It unpublishes through `takedown::unpublish_for` in the same
//! transaction as the change, so what is up comes down with it, and the room's `fetch` then ends every release that
//! hadn't gone live, since the epoch moved. Switching on again restores nothing.
//!
//! **What is read outside, and when.** Before the transaction, as a release command reads them: whether the caller
//! still belongs to the organization their place here is held in, from their own `Principal`; and, to switch on, the
//! deployment's setting, the organization's release switch and its provisioning delegation. The deployment's setting
//! and the organization's switch are applied as they are read, as at every release command. Inside the transaction an
//! answer about anyone or anything the room's rows no longer name says nothing, and an unknown fact refuses with
//! `standing_unknown`, which writes nothing: switching on is never decided on a fact that wasn't read.
//!
//! **Branches** (issue 835, step 89): the configuration names the room's Preview branch, a separate Release branch if
//! one was set and where its setup stands, to the same people and nobody else, so a branch name never reaches an agent.
//! **Setting the Release branch** (slice R4) is this same command with `release_branch`, a change to a configuration
//! that is on: policy decides who and where as for any change (release on, a ready repository), then
//! `release_branch_setup` what, and the version goes up. A name GitHub already has is refused `release_branch_exists`,
//! read with the merge App before the transaction; while a setup runs every change is refused `branch_setup_in_flight`.
//!
//! The route exists only while the deployment's setting is on, as every M6 route; otherwise the room answers it as an
//! unknown route. Logs carry IDs and codes only.
use super::release_recheck::{settled, standing_unknown, Asked};
use super::*;
use podster_core::release::{
    release_config_change, release_switch_now, ReleaseConfigChange, UnpublishTrigger,
};
use podster_core::release_branches::{validate_branch_name, BranchesState};
use podster_policy::release::{
    authorize_release_config, release_view, ConfigChange, ReleaseRoom, ReleaseView,
};

/// What was read outside the room before the transaction. Never taken from a request.
pub(super) struct ConfigReads {
    /// The caller's own standing: whether they still belong to the organization their place here is held in.
    caller: Asked,
    /// Only read to switch on. `None` inside when it couldn't be read.
    on: Option<OnReads>,
    /// For a request naming a new Release branch: whether GitHub has a branch of that name now, by the merge App.
    /// `None` when it wasn't asked or couldn't be read; the setup job reads again before it makes anything.
    branch_exists: Option<bool>,
}

/// The facts only switching on needs, and asking for a release (`release_request`).
pub(super) struct OnReads {
    deployment_on: bool,
    /// The organization these were read for, so an answer about another says nothing here.
    org: String,
    provider: Option<String>,
    org_may_provision: Option<bool>,
    org_release: Option<podster_core::release::ReleaseSwitch>,
}

/// The configuration as the contract's `ReleaseConfig` gives it. A room that never set it reads as off, version 0.
pub(super) fn view(sql: &SqlStorage, domain: Option<&str>) -> R<Value> {
    let config = rows(
        sql,
        "SELECT enabled, version, set_by, updated_at FROM release_config",
        vec![],
    )?;
    let config = config.first();
    let label = rows(sql, "SELECT label FROM app_label WHERE current = 1", vec![])?
        .first()
        .and_then(|row| text(&row["label"]));
    // The default host needs the content domain; with none configured no host can be named.
    let default_host = match (label, domain) {
        (Some(label), Some(domain)) => Some(format!("{label}.{domain}")),
        _ => None,
    };
    let custom_host = rows(
        sql,
        "SELECT hostname FROM hostname_request WHERE state = 'claimed' AND role = 'production'",
        vec![],
    )?
    .first()
    .and_then(|row| text(&row["hostname"]));
    let branches = branches(sql)?;
    Ok(json!({
        "enabled": config.is_some_and(|c| int(&c["enabled"]) == 1),
        "approval_policy": podster_core::release::ApprovalPolicy::Person.name(),
        "environments": ["production"],
        "default_host": default_host,
        "custom_host": custom_host,
        "version": config.map_or(0, |c| int(&c["version"])),
        "set_by": config.and_then(|c| text(&c["set_by"])),
        "updated_at": config.map(|c| int(&c["updated_at"])),
        "preview_branch": branches.preview,
        "release_branch": branches.release,
        "branches_state": branches.state.name(),
        "branches_reason": branches.reason,
        "releasing_branch": super::release_branch_setup::ready_branch(sql)?,
        // The room's Ship switch (issue 891): whether Ship is on, so a screen that read this knows without another read.
        "ship_enabled": super::ship::state(sql)?.on,
    }))
}

/// The room's Preview and Release branches as `ReleaseConfig` names them (issue 835, step 89), to the people who read
/// it only: a branch name never goes to an agent, an event or a log.
struct Branches {
    /// The Preview branch: the one the room set (phase two), else the linked repository's default branch, else none.
    preview: Option<String>,
    /// A separate Release branch, if one was set; none means the Preview branch.
    release: Option<String>,
    state: BranchesState,
    /// A reason code, only while the setup has `failed`.
    reason: Option<String>,
}

fn branches(sql: &SqlStorage) -> R<Branches> {
    let set = rows(
        sql,
        "SELECT preview_branch, release_branch, state, reason FROM release_branches",
        vec![],
    )?;
    let set = set.first();
    let named = |field: &str| {
        set.and_then(|row| text(&row[field]))
            .filter(|name| validate_branch_name(name).is_ok())
    };
    let preview = match named("preview_branch") {
        Some(name) => Some(name),
        None => rows(
            sql,
            "SELECT default_branch FROM repo_link WHERE provider = 'github'",
            vec![],
        )?
        .first()
        .and_then(|row| text(&row["default_branch"])),
    };
    let state = set
        .and_then(|row| row["state"].as_str())
        .and_then(BranchesState::parse)
        .unwrap_or(BranchesState::Ready);
    Ok(Branches {
        preview,
        release: named("release_branch"),
        state,
        reason: set
            .and_then(|row| text(&row["reason"]))
            .filter(|_| state == BranchesState::Failed),
    })
}

/// `GET release-config`: for the room's owner or an admin, as a person, by the room's rows
/// (`podster_policy::release::release_view`). Nobody's `Principal` is asked for a read, since a read grants nothing.
/// Everyone else gets `not_allowed`.
pub(super) fn read(sql: &SqlStorage, who: &Participant, domain: Option<&str>) -> R<Value> {
    if release_view(&who.caller, true, false, false) != ReleaseView::Full {
        return Err(ApiError::not_allowed());
    }
    view(sql, domain)
}

/// Whether a stored answer may be replayed to the caller: only to someone who may still configure release, by the
/// room's rows now.
pub(super) fn may_configure(who: &Participant) -> R<()> {
    authorize_release_config(&who.caller, true, &ReleaseRoom::OPEN, ConfigChange::TurnOff)
        .map_err(denial)
}

/// Whether the caller's authority still holds, by their own `Principal`'s answer, about whoever the room's rows name
/// now. An unknown answer refuses with `standing_unknown`.
pub(super) fn caller_holds(sql: &SqlStorage, reads: &ConfigReads, caller_id: &str) -> R<bool> {
    settled(sql, &reads.caller, Some(caller_id), true)?.ok_or_else(standing_unknown)
}

/// The request's body: `{ enabled, expected_version }` and, optionally, `release_branch` (a name, or null for the
/// Preview branch). That it names nothing else is asked once the caller's authority for the change was checked
/// (`setReleaseConfig`'s list in closed_bodies.rs).
struct SetBody {
    enabled: bool,
    expected_version: u64,
    /// `Some` when the body names the Release branch: `Some(None)` for the Preview branch.
    release_branch: Option<Option<String>>,
}

fn parse(body: &Value) -> R<SetBody> {
    let fields = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    let enabled = body["enabled"]
        .as_bool()
        .ok_or_else(ApiError::invalid_argument)?;
    let expected_version = body["expected_version"]
        .as_u64()
        .ok_or_else(ApiError::invalid_argument)?;
    let release_branch = match fields.get("release_branch") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(name)) => Some(Some(name.clone())),
        Some(_) => return Err(ApiError::invalid_argument()),
    };
    Ok(SetBody {
        enabled,
        expected_version,
        release_branch,
    })
}

/// Whether the body asks to switch release on, or to set the Release branch, which needs everything switching on needs.
/// A body that can't be read asks nothing; the transaction refuses it.
pub(super) fn asks_on(body: &str) -> bool {
    serde_json::from_str::<Value>(body)
        .ok()
        .is_some_and(|body| {
            body["enabled"].as_bool() == Some(true) || body.get("release_branch").is_some()
        })
}

/// The new Release branch a body names, if it names one by a name Podster accepts: the one GitHub is asked about
/// before the transaction.
fn asked_branch(body: &str) -> Option<String> {
    let body = serde_json::from_str::<Value>(body).ok()?;
    let name = body.get("release_branch")?.as_str()?;
    podster_core::release_branches::validate_branch_name(name)
        .is_ok()
        .then(|| name.to_string())
}

pub(super) fn denial(denial: podster_policy::release::ReleaseDenial) -> ApiError {
    use podster_policy::release::ReleaseDenial as D;
    let status = match denial {
        D::NotParticipant | D::NotAllowed => 403,
        _ => 409,
    };
    // `ReleaseDenial::code` is marked reasons, since most of its codes are data elsewhere. These are what
    // `authorize_release_config` can refuse: who is asking, then `release_room_allows`'s facts. The provisioning
    // delegation is answered `release_not_delegated`, as the switch is.
    let code = denial.code();
    // error-codes: not_a_participant, not_allowed, release_off_for_deployment, organization_deleted, release_not_delegated, workspace_deleted, release_needs_public_room, workspace_archived, public_surface_suspended, app_suspended, repo_not_ready, release_off
    ApiError::api(status, code)
}

/// `PUT release-config`, in the room's transaction, after [`Workspace::release_config_reads`].
pub(super) fn handle_set(
    sql: &SqlStorage,
    who: &Participant,
    body: &Value,
    reads: &ConfigReads,
    domain: Option<&str>,
    now: i64,
) -> R<Value> {
    let caller = &who.caller;
    // Who first, by the room's rows: someone who can't configure release learns nothing of its version or of what
    // their body should be. Then the body's fields, then whether their authority still holds, which only their own
    // `Principal` says, and only then whether the body names a field it doesn't take.
    may_configure(who)?;
    let SetBody {
        enabled,
        expected_version,
        release_branch,
    } = parse(body)?;
    // Ship off (issue 891; rulings 23, 32 and 36) refuses switching release on, after who is asking and the body's form, and
    // every Release-branch change, going back included (issue 835, slice R4): none of them is a takedown. Switching release
    // off is (decision 204's `release_off`) and stays allowed.
    if enabled || release_branch.is_some() {
        super::ship::require_on(sql)?;
    }
    let holds =
        settled(sql, &reads.caller, Some(&caller.id), true)?.ok_or_else(standing_unknown)?;
    let config = rows(sql, "SELECT enabled, version FROM release_config", vec![])?;
    let now_config = config
        .first()
        .map(|c| (int(&c["enabled"]) == 1, int(&c["version"]).max(0) as u64));
    let change = release_config_change(now_config, enabled, expected_version)
        .map_err(|refusal| ApiError::api(409, refusal.code()))?;
    // Naming the Release branch is a change to a configuration as it stands: never with switching it on or off.
    if release_branch.is_some() && change != ReleaseConfigChange::Unchanged {
        return Err(ApiError::invalid_argument());
    }
    let policy_change = match (change, enabled) {
        (ReleaseConfigChange::TurnOn, _) => ConfigChange::TurnOn,
        _ if release_branch.is_some() => ConfigChange::Change,
        (ReleaseConfigChange::TurnOff, _) | (ReleaseConfigChange::Unchanged, false) => {
            ConfigChange::TurnOff
        }
        (ReleaseConfigChange::Unchanged, true) => ConfigChange::Change,
    };
    let room = match policy_change {
        ConfigChange::TurnOff => ReleaseRoom::OPEN,
        ConfigChange::TurnOn | ConfigChange::Change => on_room(sql, reads)?,
    };
    authorize_release_config(caller, holds, &room, policy_change).map_err(denial)?;
    // Only someone whose authority holds for this change is told about the body's other fields.
    only_keys(body, crate::closed_bodies::SET_RELEASE_CONFIG)?;
    // The Release branch (issue 835, slice R4): where, then what, then whether GitHub already has the name.
    let branch_change = match &release_branch {
        None => None,
        Some(asked) => {
            release_branch_setup::room_takes_branches(sql)?;
            let decided = release_branch_setup::decide(sql, asked.as_deref())?;
            if matches!(decided, release_branch_setup::OwnedChange::SetUp(_))
                && reads.branch_exists == Some(true)
            {
                return Err(ApiError::api(409, "release_branch_exists"));
            }
            Some(decided).filter(|d| *d != release_branch_setup::OwnedChange::Unchanged)
        }
    };
    if change == ReleaseConfigChange::Unchanged && branch_change.is_none() {
        return view(sql, domain);
    }
    let prior = view(sql, domain)?;
    match now_config {
        None => exec(
            sql,
            "INSERT INTO release_config (singleton, enabled, version, set_by, set_at, updated_at) VALUES (1, ?, 1, ?, ?, ?)",
            vec![i64::from(enabled).into(), caller.id.as_str().into(), now.into(), now.into()],
        )?,
        Some(_) => exec(
            sql,
            "UPDATE release_config SET enabled = ?, version = version + 1, set_by = ?, set_at = ?, updated_at = ?",
            vec![i64::from(enabled).into(), caller.id.as_str().into(), now.into(), now.into()],
        )?,
    }
    if let Some(branch_change) = &branch_change {
        release_branch_setup::apply(sql, caller, branch_change, now)?;
    }
    let after = view(sql, domain)?;
    // A branch change has its own audit entry (`release_branches.changed`), with no name in either.
    let record = |config: &Value| {
        json!({ "enabled": config["enabled"], "version": config["version"] }).to_string()
    };
    audit(
        sql,
        caller,
        "release.config_set",
        "release_config",
        Some(record(&prior)),
        Some(record(&after)),
        now,
    )?;
    record_event(
        sql,
        "release.config_set",
        &caller.id,
        None,
        &Transition::NONE,
        // People only (the release events' rule, M6 step 6): only a person may set release, so an agent holding the
        // admin role isn't told of a change it could never make or answer.
        roles::room_approvers(sql, &caller.id)?,
        now,
    )?;
    if change == ReleaseConfigChange::TurnOff {
        takedown::unpublish_for(sql, UnpublishTrigger::ReleaseOffInRoom, json!({}), now)?;
    }
    Ok(after)
}

/// The room as switching on sees it: its own rows now, and what was read outside, each answer counting only if it is
/// about the organization and repository the rows name now. An unread fact refuses with `standing_unknown`.
pub(super) fn on_room(sql: &SqlStorage, reads: &ConfigReads) -> R<ReleaseRoom> {
    room_from(sql, reads.on.as_ref())
}

/// [`on_room`], from the facts alone.
pub(super) fn room_from(sql: &SqlStorage, on: Option<&OnReads>) -> R<ReleaseRoom> {
    let on = on.ok_or_else(standing_unknown)?;
    match room_assuming(sql, on)? {
        (room, false) => Ok(room),
        (_, true) => Err(standing_unknown()),
    }
}

/// The room as [`room_from`] reads it, except that **an outside fact that couldn't be read is taken as holding, and
/// remembered** (the second value): so a refusal policy then finds comes only from a fact that was read, and the caller
/// answers `standing_unknown` only when nothing read fails (`release_request`).
pub(super) fn room_assuming(sql: &SqlStorage, on: &OnReads) -> R<(ReleaseRoom, bool)> {
    let org = room_owner_org(sql)?;
    let provider = super::release_recheck::linked_provider(sql)?;
    let about_this_org = on.org == org;
    let mut unknown = false;
    let org_may_release = release_switch_now(
        super::release_switch::applied(sql)?,
        on.org_release.filter(|_| about_this_org),
    )
    .map(|switch| switch.granted)
    .unwrap_or_else(|| {
        unknown = true;
        true
    });
    let org_may_provision = on
        .org_may_provision
        .filter(|_| about_this_org && on.provider == provider)
        .unwrap_or_else(|| {
            unknown = true;
            true
        });
    let facts = super::release_recheck::room_facts(sql, on.deployment_on, org_may_release)?;
    let room = ReleaseRoom {
        deployment_allows_release: facts.deployment_allows_release,
        organization_may_release: facts.organization_may_release,
        organization_may_provision: org_may_provision,
        public: facts.public,
        archived: facts.archived,
        public_surface_suspended: facts.public_surface_suspended,
        app_suspended: facts.app_suspended,
        release_on_in_room: facts.release_on_in_room,
        deleted: facts.deleted,
        organization_exists: facts.organization_exists,
        repository_ready: facts.repository_ready,
    };
    Ok((room, unknown))
}

impl Workspace {
    /// Everything `PUT release-config` reads outside the room, before its transaction. Switching on also passes the
    /// release path's gate, as every release command does; switching off never waits on it, since it only takes down.
    pub(super) async fn release_config_reads(&self, caller_id: &str, body: &str) -> R<ConfigReads> {
        let mut reads = self.config_reads(caller_id, asks_on(body)).await?;
        // A new Release branch's name is asked of GitHub only when the room doesn't hold it already: the same name again,
        // after a failed setup, is the branch that setup may have made, which the job tells apart.
        if let Some(branch) = asked_branch(body) {
            let held = rows(
                &self.state.storage().sql(),
                "SELECT 1 AS held FROM release_branches WHERE release_branch = ?",
                vec![branch.as_str().into()],
            )?;
            if held.is_empty() {
                reads.branch_exists = self.branch_on_github(&branch).await;
            }
        }
        Ok(reads)
    }

    /// The same reads, for a change that needs everything switching on needs (`on`), such as asking to map a custom
    /// hostname (M6 step 8), or for one that only takes down.
    pub(super) async fn config_reads(&self, caller_id: &str, on: bool) -> R<ConfigReads> {
        let on = if on {
            self.release_path_open().await?;
            Some(self.on_reads().await?)
        } else {
            None
        };
        let caller = self.still_holds(Some(caller_id), true).await?;
        Ok(ConfigReads {
            caller,
            on,
            branch_exists: None,
        })
    }

    /// The facts outside the room that everything release needs at all depends on: the deployment's setting, and the
    /// organization's provisioning delegation and release switch, each read from its own object. The deployment's
    /// setting and the organization's switch are applied as they are read, as at every release command. The caller
    /// passes the release path's gate first.
    pub(super) async fn on_reads(&self) -> R<OnReads> {
        let sql = self.state.storage().sql();
        let deployment = crate::releases::setting(&self.env).await;
        self.apply_deployment_switch(deployment).await;
        let org = room_owner_org(&sql)?;
        let provider = super::release_recheck::linked_provider(&sql)?;
        let org_may_provision = match &provider {
            Some(provider) => principal::org_delegation(&self.env, &org, provider)
                .await
                .ok()
                .and_then(|answer| answer["granted"].as_bool()),
            None => Some(true),
        };
        let org_release = principal::org_release_switch(&self.env, &org).await;
        self.apply_switch_read(org_release).await;
        Ok(OnReads {
            deployment_on: deployment.allows_release(),
            org,
            provider,
            org_may_provision,
            org_release,
        })
    }
}
