//! Managed app services, **slice 1: D1 databases only** (`docs/spec/MANAGED-SERVICES.md`, decision 279; the build plan in
//! `docs/spec/MANAGED-SERVICES-BUILD.md`). Pure: the binding names a service may have, the limits on a room's set, what a
//! change does to it, the deployment-wide ceiling every database counts against, the name Podster gives each database,
//! and the steps of making one.
//!
//! **What a service is.** A binding name (`env.ORDERS`) and a kind, `d1`, that the room's owner or human admins add on
//! Ship. Each service gets its own D1 database per environment, preview and production, made by Podster in the second
//! Cloudflare account under a random name ([`resource_name`]), never shared and never reused. A disconnected service
//! keeps its databases and their data and still counts toward the room's limit (decision 279, question 5).
//!
//! **Money first** (decision 279, question 2; the owner's ceiling of 2026-12-03). Before any create is sent, the
//! deployment-wide ledger must take the database under [`ledger_allows`]: at most [`DEPLOYMENT_DATABASES`] databases
//! across every room, and their committed monthly cost, [`DATABASE_MONTHLY_CENTS`] each, at most [`SPEND_CEILING_CENTS`].
//! A create the ledger refuses is never sent.
//!
//! **Codes.** A refusal of a change reaches a caller as `error.code` (`addAppService`, `disconnectAppService`,
//! `reconnectAppService`), so those are marked `errors`. What the making of a database records is shown on the read, so
//! those are `reasons`.
use crate::app_env::{name_form, name_reserved};
use crate::preview::Environment;

/// The most databases one app may have, its `STORE` counted (decision 279, question 1).
pub const MAX_DATABASES_PER_APP: usize = 3;
/// The most services a room may have, connected or disconnected: [`MAX_DATABASES_PER_APP`] less the app's `STORE`, which
/// is always counted, whether or not the app asked for one yet, so adding a store later never takes an app past it.
pub const MAX_SERVICES: usize = MAX_DATABASES_PER_APP - 1;
/// The most changes a room may make to its set in a rolling day (the design's section 6; the architect's figure).
pub const MAX_CHANGES_PER_DAY: usize = 20;
/// The rolling window [`MAX_CHANGES_PER_DAY`] counts in.
pub const CHANGE_WINDOW_MS: i64 = 24 * 60 * 60 * 1000;
/// The most service databases across the deployment (decision 279, question 2).
pub const DEPLOYMENT_DATABASES: u64 = 200;
/// **The owner's spend ceiling** for managed databases, 25 USD a month in cents (decision 279, question 2, the figure of
/// 2026-12-03). Fixed here, not a setting, so no configuration can raise it; raising it is a code change and the owner's.
pub const SPEND_CEILING_CENTS: u64 = 2_500;
/// What one service database can commit Podster to each month before anyone uses it hard, in cents, rounded up: its
/// storage cap, [`MAX_DATABASE_BYTES`], at D1's 0.75 USD a GB-month (37.5 cents), and D1's 0.10 USD a database a month
/// (D1 pricing, read 2026-12-03). It counts nothing D1 includes in the plan, so it overstates. **It can't count rows
/// written or read,** which only the account's billing alert (F-2) sees.
pub const DATABASE_MONTHLY_CENTS: u64 = 48;
/// The storage cap a service database is held to (decision 279, question 2), enforced by a later slice.
pub const MAX_DATABASE_BYTES: u64 = 500 * 1000 * 1000;
/// What every service database's name starts with. The rest is 32 lower-case hexadecimal digits Podster drew at random.
pub const RESOURCE_NAME_PREFIX: &str = "podster-svc-";
/// The digits after [`RESOURCE_NAME_PREFIX`].
pub const RESOURCE_NAME_SUFFIX_DIGITS: usize = 32;

/// What kind of service it is. **Only `d1` in this build** (decision 279, question 4).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServiceKind {
    D1,
}

impl ServiceKind {
    pub const ALL: [ServiceKind; 1] = [ServiceKind::D1];

    pub fn name(self) -> &'static str {
        match self {
            ServiceKind::D1 => "d1",
        }
    }

    /// The kind a request names. A kind the design names but doesn't offer is [`ServiceRefusal::KindUnavailable`];
    /// anything else is [`ServiceRefusal::InvalidArgument`].
    pub fn parse(value: &str) -> Result<ServiceKind, ServiceRefusal> {
        match value {
            "d1" => Ok(ServiceKind::D1),
            "kv" | "r2" | "queue" | "durable_object" => Err(ServiceRefusal::KindUnavailable),
            _ => Err(ServiceRefusal::InvalidArgument),
        }
    }
}

/// Whether a service is bound to the next release.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServiceState {
    /// Bound to the next release of either environment.
    Connected,
    /// Not bound to the next release; its databases and their data are kept and still counted.
    Disconnected,
}

impl ServiceState {
    pub const ALL: [ServiceState; 2] = [ServiceState::Connected, ServiceState::Disconnected];

    pub fn name(self) -> &'static str {
        match self {
            ServiceState::Connected => "connected",
            ServiceState::Disconnected => "disconnected",
        }
    }

    pub fn parse(value: &str) -> Option<ServiceState> {
        ServiceState::ALL.into_iter().find(|s| s.name() == value)
    }
}

/// One service as the room stores it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Service<'a> {
    pub binding: &'a str,
    pub kind: ServiceKind,
    pub state: ServiceState,
}

/// A change a person asks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Change<'a> {
    Add { binding: &'a str, kind: ServiceKind },
    Disconnect(&'a str),
    Reconnect(&'a str),
}

/// What a change does to the set.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Added,
    Disconnected,
    Reconnected,
    /// Already so: nothing is written, the version doesn't move, and no change is counted.
    Unchanged,
}

/// Why a change is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServiceRefusal {
    /// `service_name_invalid`: not `^[A-Z][A-Z0-9_]{0,63}$`.
    NameInvalid,
    /// `service_name_reserved`: `STORE`, `ASSETS`, or a reserved prefix, as for variables.
    NameReserved,
    /// `service_name_taken`: another service or an app variable has the name; they all share `env`.
    NameTaken,
    /// `service_limit`: a service past [`MAX_SERVICES`], disconnected ones counted.
    Limit,
    /// `service_kind_unavailable`: a kind the design names but doesn't offer (KV, R2, queues, Durable Objects).
    KindUnavailable,
    /// `service_rate_limited`: [`MAX_CHANGES_PER_DAY`] changes in the rolling day already.
    RateLimited,
    /// `version_conflict`: the set's version isn't the one the caller read.
    VersionConflict,
    /// `not_found`: disconnecting or reconnecting a service the room doesn't have.
    NotFound,
    /// `invalid_argument`: a kind that isn't one.
    InvalidArgument,
}

impl ServiceRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            ServiceRefusal::NameInvalid => "service_name_invalid",
            ServiceRefusal::NameReserved => "service_name_reserved",
            ServiceRefusal::NameTaken => "service_name_taken",
            ServiceRefusal::Limit => "service_limit",
            ServiceRefusal::KindUnavailable => "service_kind_unavailable",
            ServiceRefusal::RateLimited => "service_rate_limited",
            ServiceRefusal::VersionConflict => "version_conflict",
            ServiceRefusal::NotFound => "not_found",
            ServiceRefusal::InvalidArgument => "invalid_argument",
        }
    }

    /// The HTTP status the code is answered with.
    pub fn status(self) -> u16 {
        match self {
            ServiceRefusal::NameInvalid
            | ServiceRefusal::NameReserved
            | ServiceRefusal::InvalidArgument => 400,
            ServiceRefusal::NotFound => 404,
            ServiceRefusal::RateLimited => 429,
            ServiceRefusal::NameTaken
            | ServiceRefusal::Limit
            | ServiceRefusal::KindUnavailable
            | ServiceRefusal::VersionConflict => 409,
        }
    }
}

fn changes_today(changed_at: &[i64], now: i64) -> usize {
    let since = now.saturating_sub(CHANGE_WINDOW_MS);
    changed_at.iter().filter(|at| **at > since).count()
}

/// **What a change does,** from the room's services, the names its app variables hold (`variables`), the set's version
/// now, the version the caller read and when the room's changes in the last day were made. In this order, the first that
/// applies being the answer: the name's form; for an add, whether it is reserved (a disconnect or reconnect of a reserved
/// name is `not_found`, since none can exist); the version; whether the name is taken (an add) or held (the others);
/// then, for a change that would write, the count and the day's changes. Asking for what already is is
/// [`Outcome::Unchanged`].
pub fn app_service_change(
    stored: &[Service<'_>],
    variables: &[&str],
    version_now: u64,
    expected_version: u64,
    changed_at: &[i64],
    now: i64,
    change: &Change<'_>,
) -> Result<Outcome, ServiceRefusal> {
    let binding = match change {
        Change::Add { binding, .. } | Change::Disconnect(binding) | Change::Reconnect(binding) => {
            *binding
        }
    };
    if !name_form(binding) {
        return Err(ServiceRefusal::NameInvalid);
    }
    if matches!(change, Change::Add { .. }) && name_reserved(binding) {
        return Err(ServiceRefusal::NameReserved);
    }
    if expected_version != version_now {
        return Err(ServiceRefusal::VersionConflict);
    }
    let existing = stored.iter().find(|s| s.binding == binding);
    let outcome = match (change, existing) {
        (Change::Add { .. }, Some(_)) => return Err(ServiceRefusal::NameTaken),
        (Change::Add { .. }, None) if variables.contains(&binding) => {
            return Err(ServiceRefusal::NameTaken)
        }
        (Change::Add { .. }, None) => Outcome::Added,
        (Change::Disconnect(_) | Change::Reconnect(_), None) => {
            return Err(ServiceRefusal::NotFound)
        }
        (Change::Disconnect(_), Some(found)) if found.state == ServiceState::Disconnected => {
            Outcome::Unchanged
        }
        (Change::Disconnect(_), Some(_)) => Outcome::Disconnected,
        (Change::Reconnect(_), Some(found)) if found.state == ServiceState::Connected => {
            Outcome::Unchanged
        }
        (Change::Reconnect(_), Some(_)) => Outcome::Reconnected,
    };
    if outcome == Outcome::Unchanged {
        return Ok(outcome);
    }
    if outcome == Outcome::Added && stored.len() >= MAX_SERVICES {
        return Err(ServiceRefusal::Limit);
    }
    if changes_today(changed_at, now) >= MAX_CHANGES_PER_DAY {
        return Err(ServiceRefusal::RateLimited);
    }
    Ok(outcome)
}

/// Whether a variable may take `name`: not while a service has it (`env_name_taken`, the app-variable side of
/// [`ServiceRefusal::NameTaken`]).
pub fn variable_name_free(name: &str, services: &[&str]) -> bool {
    !services.contains(&name)
}

// --- The deployment's ledger --------------------------------------------------------------------------------------

/// Why the ledger won't take another database.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LedgerRefusal {
    /// [`DEPLOYMENT_DATABASES`] are held already.
    DeploymentCap,
    /// One more would commit more than [`SPEND_CEILING_CENTS`] a month.
    SpendCeiling,
}

impl LedgerRefusal {
    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            LedgerRefusal::DeploymentCap => "deployment_cap",
            LedgerRefusal::SpendCeiling => "spend_ceiling",
        }
    }
}

/// What `databases` service databases commit each month, in cents.
pub fn committed_cents(databases: u64) -> u64 {
    databases.saturating_mul(DATABASE_MONTHLY_CENTS)
}

/// **Whether the ledger may take one more database,** with `held` taken already across the deployment. Checked by the
/// deployment's one ledger, in one transaction, before any create is sent: the deployment cap, then the owner's ceiling.
pub fn ledger_allows(held: u64) -> Result<(), LedgerRefusal> {
    let after = held.saturating_add(1);
    if after > DEPLOYMENT_DATABASES {
        return Err(LedgerRefusal::DeploymentCap);
    }
    if committed_cents(after) > SPEND_CEILING_CENTS {
        return Err(LedgerRefusal::SpendCeiling);
    }
    Ok(())
}

// --- Making a database ----------------------------------------------------------------------------------------------

fn lower_hex(value: &str) -> bool {
    value
        .bytes()
        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// A service database's name from 128 bits the caller drew at random. It says nothing about the room; it only has to be
/// unlikely to meet another, so a lost create can be found by it.
pub fn resource_name(suffix: u128) -> String {
    format!("{RESOURCE_NAME_PREFIX}{suffix:032x}")
}

/// Whether a name is one Podster gives a service database.
pub fn is_resource_name(name: &str) -> bool {
    name.strip_prefix(RESOURCE_NAME_PREFIX)
        .is_some_and(|suffix| suffix.len() == RESOURCE_NAME_SUFFIX_DIGITS && lower_hex(suffix))
}

/// Where one environment's database stands, as the room records it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ResourceState {
    /// A name is drawn; a create may have been sent (`create_sent_at`) and isn't settled.
    Creating,
    /// Made: the room holds its ID.
    Made,
    /// Not made, and not tried again by this slice: why is in the record's `failure`.
    Failed,
}

impl ResourceState {
    pub const ALL: [ResourceState; 3] = [
        ResourceState::Creating,
        ResourceState::Made,
        ResourceState::Failed,
    ];

    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            ResourceState::Creating => "creating",
            ResourceState::Made => "made",
            ResourceState::Failed => "failed",
        }
    }

    pub fn parse(value: &str) -> Option<ResourceState> {
        ResourceState::ALL.into_iter().find(|s| s.code() == value)
    }
}

/// Why a database was not made, as the record keeps it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ResourceFailure {
    /// `service_quota_exceeded`: the ledger refused it, at the deployment cap or the spend ceiling. Nothing was sent.
    QuotaExceeded,
    /// `service_create_failed`: D1 said in so many words that it made nothing.
    CreateFailed,
}

impl ResourceFailure {
    pub const ALL: [ResourceFailure; 2] = [
        ResourceFailure::QuotaExceeded,
        ResourceFailure::CreateFailed,
    ];

    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            ResourceFailure::QuotaExceeded => "service_quota_exceeded",
            ResourceFailure::CreateFailed => "service_create_failed",
        }
    }

    pub fn parse(value: &str) -> Option<ResourceFailure> {
        ResourceFailure::ALL.into_iter().find(|f| f.code() == value)
    }
}

/// One environment's database record, as read from its row.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ResourceRecord {
    pub state: ResourceState,
    pub create_sent_at: Option<i64>,
}

/// What the room knows before it makes a database for one service in one environment.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MakeFacts {
    /// `APP_SERVICES` is exactly `true` for this deployment.
    pub switched_on: bool,
    /// The D1-only credential and its account are configured.
    pub provider_configured: bool,
    /// The service, if the room has it.
    pub service: Option<ServiceState>,
    /// The room is neither archived nor deleted.
    pub room_open: bool,
    /// The room's app isn't suspended by an operator.
    pub app_unsuspended: bool,
    /// Ship is on in the room.
    pub ship_on: bool,
    /// The record for this environment, if any.
    pub record: Option<ResourceRecord>,
}

/// Why nothing is made now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MakeHold {
    /// `services_off`: `APP_SERVICES` isn't on. Nothing outside the room is asked.
    ServicesOff,
    /// `service_not_found`: the room has no such service.
    NoService,
    /// `service_disconnected`: the service is disconnected, so nothing needs a database for it.
    Disconnected,
    /// `workspace_closed`: the room is archived or deleted.
    RoomClosed,
    /// `app_suspended`: an operator suspended the room's app.
    AppSuspended,
    /// `ship_off`: Ship is off in the room.
    ShipOff,
    /// `store_provider_missing`: no D1 credential is configured.
    ProviderMissing,
    /// `service_failed`: an earlier attempt failed for good; this slice doesn't try again.
    Failed,
}

impl MakeHold {
    pub const ALL: [MakeHold; 8] = [
        MakeHold::ServicesOff,
        MakeHold::NoService,
        MakeHold::Disconnected,
        MakeHold::RoomClosed,
        MakeHold::AppSuspended,
        MakeHold::ShipOff,
        MakeHold::ProviderMissing,
        MakeHold::Failed,
    ];

    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            MakeHold::ServicesOff => "services_off",
            MakeHold::NoService => "service_not_found",
            MakeHold::Disconnected => "service_disconnected",
            MakeHold::RoomClosed => "workspace_closed",
            MakeHold::AppSuspended => "app_suspended",
            MakeHold::ShipOff => "ship_off",
            MakeHold::ProviderMissing => "store_provider_missing",
            MakeHold::Failed => "service_failed",
        }
    }
}

/// The next step of making one environment's database.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MakeStep {
    /// Nothing is made now, for this reason. No call goes out.
    Hold(MakeHold),
    /// Already made.
    Done,
    /// No record: draw a name and record it, then ask the ledger, then send the create.
    Draw,
    /// A name recorded and no create sent: ask the ledger (again: it takes a name once), then send the create.
    Reserve,
    /// A create sent and not settled: settle it by a whole list read by the name. Never sent again by this slice.
    Settle,
}

/// **What to do next,** in this order, the first that applies being the answer: the deployment's switch, before
/// anything else is read outside the room; the service; the room; the app; Ship; then the credential; then the record.
pub fn make_step(facts: &MakeFacts) -> MakeStep {
    if !facts.switched_on {
        return MakeStep::Hold(MakeHold::ServicesOff);
    }
    match facts.service {
        None => return MakeStep::Hold(MakeHold::NoService),
        Some(ServiceState::Disconnected) => return MakeStep::Hold(MakeHold::Disconnected),
        Some(ServiceState::Connected) => {}
    }
    if !facts.room_open {
        return MakeStep::Hold(MakeHold::RoomClosed);
    }
    if !facts.app_unsuspended {
        return MakeStep::Hold(MakeHold::AppSuspended);
    }
    if !facts.ship_on {
        return MakeStep::Hold(MakeHold::ShipOff);
    }
    if !facts.provider_configured {
        return MakeStep::Hold(MakeHold::ProviderMissing);
    }
    match facts.record {
        None => MakeStep::Draw,
        Some(ResourceRecord {
            state: ResourceState::Made,
            ..
        }) => MakeStep::Done,
        Some(ResourceRecord {
            state: ResourceState::Failed,
            ..
        }) => MakeStep::Hold(MakeHold::Failed),
        Some(ResourceRecord {
            state: ResourceState::Creating,
            create_sent_at: None,
        }) => MakeStep::Reserve,
        Some(ResourceRecord {
            state: ResourceState::Creating,
            create_sent_at: Some(_),
        }) => MakeStep::Settle,
    }
}

/// The environment's name as the room's column holds it.
pub fn environment_name(environment: Environment) -> &'static str {
    match environment {
        Environment::Preview => "preview",
        Environment::Production => "production",
    }
}

/// The environment a column or a request names.
pub fn parse_environment(value: &str) -> Option<Environment> {
    match value {
        "preview" => Some(Environment::Preview),
        "production" => Some(Environment::Production),
        _ => None,
    }
}
