//! Managed app services, **D1 databases only** (`docs/spec/MANAGED-SERVICES.md`, decision 279; the build plan in
//! `docs/spec/MANAGED-SERVICES-BUILD.md`, slices 1 and 2). Pure: the binding names a service may have, the limits on a
//! room's set, what a change does to it (a rename among them, slice 2), the deployment-wide ceiling every database counts
//! against, the name Podster gives each database, the steps of making one, what a release's script is bound to
//! ([`upload_services`], rule 3(a)), the approval's check of the set's version ([`approval_services`]) and whether a
//! rollback may switch back to a kept script ([`kept_services_hold`]).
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
/// written or read,** which only the account's billing alert (F-2) sees. It holds as a bound only because the content
/// Worker stops all of an app's code at the cap, reads included (ruling 117); the size is read hourly and a cleanup
/// window lifts the cap for 30 minutes, so a database can end somewhat past it.
pub const DATABASE_MONTHLY_CENTS: u64 = 48;
/// The storage cap a service database is held to (decision 279, question 2): at it, the content Worker refuses every
/// request that would run the app's code, its reads too (ruling 117; `crate::app_storage`).
pub const MAX_DATABASE_BYTES: u64 = 500 * 1000 * 1000;
/// What an owed service database's record says while its deletion can't run on this deployment (no D1 credential): the
/// owner's 2026-11-17 words would be false then, since nothing has deleted it (PR 1079's review, M1). "No new release":
/// a release already live may still bind the database until it is replaced, so "nothing new" overstated it (the 1079
/// re-review; PR 1088's demo).
pub const SERVICE_DELETE_OWED_NOTICE: &str = "Your app’s data is owed its deletion, and no new release can read it. Podster deletes it once managed services are available here; until then it is kept.";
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
    Add {
        binding: &'a str,
        kind: ServiceKind,
    },
    Disconnect(&'a str),
    Reconnect(&'a str),
    /// A new binding name for a service (slice 2; the build plan's question 7). The service keeps its ID and its
    /// databases; only the name the next release binds them under changes.
    Rename {
        from: &'a str,
        to: &'a str,
    },
}

/// What a change does to the set.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Added,
    Disconnected,
    Reconnected,
    Renamed,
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
/// applies being the answer: the name's form (for a rename, the old name's, then the new one's); for an add or a rename,
/// whether the new name is reserved (a disconnect, reconnect or rename of a reserved name is `not_found`, since none can
/// exist); the version; whether the name is held (all but an add); for an add or a rename to another name, whether the
/// new name is taken, by another service or an app variable; then, for a change that would write, the count and the
/// day's changes. Asking for what already is, a rename to the name it has among it, is [`Outcome::Unchanged`].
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
        Change::Add { binding, .. }
        | Change::Disconnect(binding)
        | Change::Reconnect(binding)
        | Change::Rename { from: binding, .. } => *binding,
    };
    if !name_form(binding) {
        return Err(ServiceRefusal::NameInvalid);
    }
    if let Change::Rename { to, .. } = change {
        if !name_form(to) {
            return Err(ServiceRefusal::NameInvalid);
        }
        if name_reserved(to) {
            return Err(ServiceRefusal::NameReserved);
        }
    }
    if matches!(change, Change::Add { .. }) && name_reserved(binding) {
        return Err(ServiceRefusal::NameReserved);
    }
    if expected_version != version_now {
        return Err(ServiceRefusal::VersionConflict);
    }
    let existing = stored.iter().find(|s| s.binding == binding);
    let outcome = match (change, existing) {
        (Change::Rename { .. }, None) => return Err(ServiceRefusal::NotFound),
        (Change::Rename { from, to }, Some(_)) if from == to => Outcome::Unchanged,
        (Change::Rename { to, .. }, Some(_))
            if stored.iter().any(|s| s.binding == *to) || variables.contains(to) =>
        {
            return Err(ServiceRefusal::NameTaken)
        }
        (Change::Rename { .. }, Some(_)) => Outcome::Renamed,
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
    /// The ledger can't yet say how many stores the deployment holds: no whole walk of the store reconcile has noted
    /// every room's store since it began counting them (ruling 117, F-2 of the managed services review). Nothing is
    /// created; the reservation waits and is asked again.
    StoresUncounted,
}

impl LedgerRefusal {
    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            LedgerRefusal::DeploymentCap => "deployment_cap",
            LedgerRefusal::SpendCeiling => "spend_ceiling",
            LedgerRefusal::StoresUncounted => "stores_uncounted",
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
    /// A failed record may be tried again: true only for a release's or a preview's upload (slice 2; the build plan's
    /// question 3), so a failure is tried again by a later upload, never on a timer. Since a failure ends the release
    /// whose upload met it, that upload never meets its own failure again.
    pub retry_failed: bool,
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
    /// `service_failed`: an earlier attempt failed, and nothing here may try again: only an upload does
    /// ([`MakeFacts::retry_failed`]).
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
    /// A create sent and not settled: settle it by a whole list read by the name. Never sent again.
    Settle,
    /// A failed record, for an upload that may try again: the record goes back to `creating` under **the same name**,
    /// with no create sent, then the ledger is asked again (it takes a name once, so a place still held isn't counted
    /// twice) and the create is sent.
    Retry,
}

/// **What to do next,** in this order, the first that applies being the answer: the deployment's switch, before
/// anything else is read outside the room; the service; the room; the app; Ship; then the credential; then the record,
/// a failed one tried again only for an upload.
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
        }) if facts.retry_failed => MakeStep::Retry,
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

// --- Binding a release's script (slice 2) ---------------------------------------------------------------------------

/// One service database bound to a script: the binding name it is bound under and D1's ID. Rule 3(a) writes these from
/// the room's rows ([`upload_services`]); each release records them, and rule 3(b) judges a script by its own release's
/// record (`crate::app_bindings::check_with_services`). The ID is never in a read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ServiceBinding<'a> {
    pub name: &'a str,
    pub id: &'a str,
}

/// One of the room's services, as the upload's write check reads it for the script's environment: its binding name, its
/// state, and its database's ID for that environment if the record says it was made.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UploadService<'a> {
    pub binding: &'a str,
    pub state: ServiceState,
    pub made_id: Option<&'a str>,
}

/// Why a release's script can't be bound to its services, and nothing is written. Each fails the release by its code.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UploadServicesRefusal {
    /// `service_not_made`: a connected service has no database made for the script's environment. The upload's make
    /// step runs first, so this is a record that changed between the two, read just before the write.
    NotMade,
    /// `service_record_malformed`: a binding name or an ID isn't of the room's form. Nothing is bound from it.
    Malformed,
}

impl UploadServicesRefusal {
    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            UploadServicesRefusal::NotMade => "service_not_made",
            UploadServicesRefusal::Malformed => "service_record_malformed",
        }
    }
}

/// **Rule 3(a) for services:** what a script that carries code is bound to, from the room's rows alone: every connected
/// service, by its binding name, to its own environment's database; a disconnected one to nothing. Sorted by name. A
/// connected service with no database made, or a record not of the room's form, binds nothing and the release fails.
pub fn upload_services<'a>(
    services: &[UploadService<'a>],
) -> Result<Vec<ServiceBinding<'a>>, UploadServicesRefusal> {
    let mut bound: Vec<ServiceBinding<'a>> = Vec::with_capacity(services.len());
    for service in services {
        if service.state == ServiceState::Disconnected {
            continue;
        }
        if !name_form(service.binding) || name_reserved(service.binding) {
            return Err(UploadServicesRefusal::Malformed);
        }
        let id = service.made_id.ok_or(UploadServicesRefusal::NotMade)?;
        if !crate::app_store::d1_id_form(id)
            || bound
                .iter()
                .any(|b| b.name == service.binding || b.id == id)
        {
            return Err(UploadServicesRefusal::Malformed);
        }
        bound.push(ServiceBinding {
            name: service.binding,
            id,
        });
    }
    if bound.len() > MAX_SERVICES {
        return Err(UploadServicesRefusal::Malformed);
    }
    bound.sort_by(|a, b| a.name.cmp(b.name));
    Ok(bound)
}

/// The upload metadata's entries for the services a script is bound to, each `{"type":"d1","name":…,"id":…}`, in order.
/// `None`, and nothing is sent, unless every name may be a service's and every ID is of D1's form, none twice.
pub fn service_entries_json(services: &[ServiceBinding<'_>]) -> Option<String> {
    let mut entries = Vec::with_capacity(services.len());
    for (at, service) in services.iter().enumerate() {
        let twice = services
            .iter()
            .take(at)
            .any(|b| b.name == service.name || b.id == service.id);
        if !name_form(service.name)
            || name_reserved(service.name)
            || !crate::app_store::d1_id_form(service.id)
            || twice
        {
            return None;
        }
        entries.push(format!(
            r#"{{"type":"{}","name":"{}","id":"{}"}}"#,
            crate::app_store::D1_BINDING_TYPE,
            service.name,
            service.id
        ));
    }
    Some(entries.join(","))
}

/// Why an approval's `services_version` is refused (the design's section 4, step 3).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ApprovalServicesRefusal {
    /// `invalid_argument` (400): the room has services and the approval names no version.
    Missing,
    /// `release_services_changed` (409): the version named isn't the one the release was asked under.
    Changed,
}

impl ApprovalServicesRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            ApprovalServicesRefusal::Missing => "invalid_argument",
            ApprovalServicesRefusal::Changed => "release_services_changed",
        }
    }
}

/// The approval's check of the services' version, as the app variables' (`crate::app_env::approval_env`): required while
/// the room has any service, connected or not, and when sent, exactly the version the release recorded. Whether that is
/// still the room's is the recheck's (`release_services_changed` too), so a person approves exactly the set shown.
pub fn approval_services(
    recorded: u64,
    room_has_services: bool,
    sent: Option<u64>,
) -> Result<(), ApprovalServicesRefusal> {
    match sent {
        None if room_has_services => Err(ApprovalServicesRefusal::Missing),
        None => Ok(()),
        Some(version) if version == recorded => Ok(()),
        Some(_) => Err(ApprovalServicesRefusal::Changed),
    }
}

/// **The rollback rule** (the design's section 4): a rollback may switch back to a kept script only while every service
/// that script's release was bound to is still bound the same way now, the same binding name to the same database
/// (`now`: the room's connected services and their production databases). One since disconnected, renamed, deleted or
/// given another database means the kept script would reach what the room no longer gives it, so the rollback uploads
/// that commit again under the current services instead. A service added since doesn't stop it: the kept script never
/// named it. A record that can't be read is `None`, and doesn't hold.
pub fn kept_services_hold(kept: Option<&[ServiceBinding<'_>]>, now: &[ServiceBinding<'_>]) -> bool {
    kept.is_some_and(|kept| kept.iter().all(|bound| now.contains(bound)))
}

// --- Deleting a service and its databases (slice 3) -----------------------------------------------------------------

/// Why `deleteAppService` is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DeleteRefusal {
    /// `service_name_invalid`: the binding name in the path isn't of a binding's form.
    NameInvalid,
    /// `invalid_argument`: the typed `confirm` isn't exactly the binding name.
    ConfirmMismatch,
    /// `version_conflict`: the set's version isn't the one the caller read.
    VersionConflict,
    /// `not_found`: the room has no service of that name.
    NotFound,
    /// `service_still_bound`: a live, kept, in-flight or preview script, or a release under way, is bound to one of its
    /// databases, or the room can't tell that none is.
    StillBound,
}

impl DeleteRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            DeleteRefusal::NameInvalid => "service_name_invalid",
            DeleteRefusal::ConfirmMismatch => "invalid_argument",
            DeleteRefusal::VersionConflict => "version_conflict",
            DeleteRefusal::NotFound => "not_found",
            DeleteRefusal::StillBound => "service_still_bound",
        }
    }

    /// The HTTP status the code is answered with.
    pub fn status(self) -> u16 {
        match self {
            DeleteRefusal::NameInvalid | DeleteRefusal::ConfirmMismatch => 400,
            DeleteRefusal::NotFound => 404,
            DeleteRefusal::VersionConflict | DeleteRefusal::StillBound => 409,
        }
    }
}

/// **Whether a person may delete a service** (the design's section 8): the binding name's form, then the name typed
/// again exactly (`confirm`, compared with the name as stored, never folded), then the version, then whether the room
/// has it, then whether anything can still reach one of its databases (`bound`, which the room reads from what its hosts,
/// kept scripts, flights, previews and releases under way name, and answers true when it can't tell). Deleting only takes
/// away, so the day's count doesn't refuse it; it is counted all the same.
pub fn app_service_delete(
    stored: &[Service<'_>],
    binding: &str,
    confirm: &str,
    version_now: u64,
    expected_version: u64,
    bound: bool,
) -> Result<(), DeleteRefusal> {
    if !name_form(binding) {
        return Err(DeleteRefusal::NameInvalid);
    }
    if confirm != binding {
        return Err(DeleteRefusal::ConfirmMismatch);
    }
    if expected_version != version_now {
        return Err(DeleteRefusal::VersionConflict);
    }
    if !stored.iter().any(|s| s.binding == binding) {
        return Err(DeleteRefusal::NotFound);
    }
    if bound {
        return Err(DeleteRefusal::StillBound);
    }
    Ok(())
}

/// Why a service database is owed its deletion: the closed set the room's `app_service_deletion.cause` holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DeletionCause {
    /// The room's owner or an admin deleted the service (`deleteAppService`).
    OwnerDeleted,
    /// A Podster operator deleted the app's services (`deleteAppServicesAsOperator`), which suspends a current app first.
    OperatorTakedown,
    /// The label its environment's databases were made under was retired (an unpublish for good, or a preview deleted).
    LabelRetired,
    /// The room was deleted (decision 276): every service's databases, at once.
    RoomDeleted,
}

impl DeletionCause {
    pub const ALL: [DeletionCause; 4] = [
        DeletionCause::OwnerDeleted,
        DeletionCause::OperatorTakedown,
        DeletionCause::LabelRetired,
        DeletionCause::RoomDeleted,
    ];

    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            DeletionCause::OwnerDeleted => "owner_deleted",
            DeletionCause::OperatorTakedown => "operator_takedown",
            DeletionCause::LabelRetired => "label_retired",
            DeletionCause::RoomDeleted => "room_deleted",
        }
    }

    pub fn parse(value: &str) -> Option<DeletionCause> {
        DeletionCause::ALL.into_iter().find(|c| c.code() == value)
    }
}

/// One service database owed its deletion, as the room's `app_service_deletion` row holds it. A record is moved there
/// from `app_service_resource` in the transaction that owes it, so no upload can bind or make it again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DeletionRecord<'a> {
    /// The random name Podster drew for it.
    pub name: &'a str,
    /// D1's ID, once made, or once a whole list found it by its name.
    pub id: Option<&'a str>,
    /// When a create under the name was sent, if one was. A record never sent a create was never made.
    pub create_sent_at: Option<i64>,
    /// The first of the two reads of D1's own not-found, if one counted.
    pub first_gone_at: Option<i64>,
    /// When it counted gone.
    pub gone_at: Option<i64>,
    /// Whether the deployment's ledger has answered the place's release.
    pub place_released: bool,
}

/// What the deletion job does next for one record. **Settle first:** a record with no ID is settled ([`DeletionStep::List`],
/// [`DeletionStep::NeverSent`]) in a pass before any record is deleted ([`DeletionStep::Delete`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DeletionStep {
    /// Gone, and its place given back: nothing more.
    Nothing,
    /// Gone, and the ledger hasn't answered its place's release yet: ask again.
    GiveBackPlace,
    /// No create was ever sent under the name (the ledger may have taken it, then the step was held): nothing was made,
    /// so it is gone at once and the ledger's place given back.
    NeverSent,
    /// A create was sent and its answer never settled: a whole list read by the name. Listed, its ID is recorded and it is
    /// deleted as any; not listed on two whole lists ten minutes apart, the first no sooner than ten minutes after the
    /// create, it was never made.
    List,
    /// Send the delete for this ID, whose answer isn't trusted, then read it.
    Delete(String),
    /// Read this ID only: D1 already said gone once, so only a second read counts now.
    Read(String),
    /// Not of the room's form: nothing is sent, and it waits for an operator.
    Malformed,
}

impl DeletionStep {
    /// Whether the step belongs to the pass's first part, which settles before anything is deleted.
    pub fn settles(&self) -> bool {
        matches!(self, DeletionStep::List | DeletionStep::NeverSent)
    }
}

/// The deletion job's next step for one record. A name is looked up, and an ID sent, only when of a service database's
/// form ([`is_resource_name`], D1's ID form); anything else is [`DeletionStep::Malformed`]. **Only a name and ID the
/// room's own record holds are ever acted on,** so a database the room never recorded is never this job's.
pub fn deletion_step(record: &DeletionRecord<'_>) -> DeletionStep {
    if record.gone_at.is_some() {
        return if record.place_released {
            DeletionStep::Nothing
        } else {
            DeletionStep::GiveBackPlace
        };
    }
    if !is_resource_name(record.name) {
        return DeletionStep::Malformed;
    }
    match (record.id, record.create_sent_at) {
        (Some(id), _) if !crate::app_store::d1_id_form(id) => DeletionStep::Malformed,
        (Some(id), _) if record.first_gone_at.is_some() => DeletionStep::Read(id.to_owned()),
        (Some(id), _) => DeletionStep::Delete(id.to_owned()),
        (None, Some(_)) => DeletionStep::List,
        (None, None) => DeletionStep::NeverSent,
    }
}

/// **The operators' finding for a service database whose deletion keeps failing** (ruling 117's addendum on F-5), by the
/// database's name, as [`crate::app_store::STORE_DELETE_FAILING`] tells a store's: once its tries have decided nothing
/// [`crate::app_store::DELETE_TOLD_AFTER`] times in a row ([`crate::app_store::delete_told`]). A delete the job stopped
/// because D1 describes the recorded ID under another name counts as such a try, so a record holding another
/// database's ID reaches operators, never a delete.
pub const SERVICE_DELETE_FAILING: &str = "service_delete_failing";

// --- STORE databases in the deployment's ledger (slice 3) -----------------------------------------------------------

/// **Whether the ledger may take one more service database,** with `services` service databases and `stores` app stores
/// (`podster-store-…`) held across the deployment. Since slice 3 a store counts toward [`DEPLOYMENT_DATABASES`] and the
/// owner's ceiling as a service database does (the build plan's question 4): it costs the same. A store is never refused
/// by the ledger, which only notes it, so stores past either limit leave no place for a service.
pub fn ledger_allows_with_stores(services: u64, stores: u64) -> Result<(), LedgerRefusal> {
    ledger_allows(services.saturating_add(stores))
}

/// **Whether the ledger may reserve one more service database** (ruling 117, F-2 of the managed services review): only
/// once `stores_counted`, when a whole walk of the store reconcile has noted every store the rooms record, so stores
/// made before the ledger counted them can't leave room for services past the ceiling. Until then
/// [`LedgerRefusal::StoresUncounted`], which fails closed: nothing is created. Then [`ledger_allows_with_stores`].
pub fn reserve_allows(
    services: u64,
    stores: u64,
    stores_counted: bool,
) -> Result<(), LedgerRefusal> {
    if !stores_counted {
        return Err(LedgerRefusal::StoresUncounted);
    }
    ledger_allows_with_stores(services, stores)
}
