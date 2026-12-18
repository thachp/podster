//! Verifies the gateway's signed assertion. It says who the caller is, never what they may do.
//! Only EdDSA over Ed25519 is accepted, and keys are selected by `kid` so the gateway can rotate them.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const AUDIENCE: &str = "podster-api";
pub const ISSUER: &str = "podster-gateway";
pub const MAX_LIFETIME_SECS: i64 = 60;
pub const CLOCK_SKEW_SECS: i64 = 5;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Agent,
    Person,
}

/// A fact from the gateway's directory: the organizations this person belongs to, and when they joined each.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct TargetMember {
    pub person: String,
    pub orgs: HashMap<String, i64>,
}

/// A fact from the gateway's directory: this person left this organization at this time, in milliseconds.
/// Only the gateway's own removal writes it. The dashboard's forwarding can't add it.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct Departure {
    pub person: String,
    pub org: String,
    pub left_at: i64,
}

/// Facts from the gateway's directory for one organization's delete (decision 278), read from its current rows while it
/// holds the delete's lock. Only the gateway's own delete route sets it, never the dashboard's forwarding, and it grants
/// nothing by itself: Rust decides from it (`podster_policy::org_delete`).
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct OrgDeletion {
    pub org: String,
    /// The organization's name as the directory holds it, which the typed name must match exactly.
    pub name: String,
    pub personal: bool,
    pub caller_is_member: bool,
    pub caller_is_admin: bool,
    /// The caller created it, on their original membership, still an admin.
    pub caller_is_original_creator: bool,
    pub admin_count: u32,
    /// The organization's agents, to disconnect.
    #[serde(default)]
    pub agents: Vec<String>,
    /// The gateway's recovery question for a lock it still holds: is it deleted, and by this key? Decides nothing.
    #[serde(default)]
    pub check_only: bool,
}

/// A fact from the gateway's directory: who linked an agent's credential, and when, in milliseconds. A send to the agent's A2A
/// endpoint stops once that person has left the organization since then (ADR 0007). It grants nothing by itself.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct Linker {
    pub person: String,
    pub since: i64,
    /// Whether that person administers the agent's organization now, from the same directory read (issue 972). Only an
    /// agent's workroom creation reads it, to refuse a room whose owner couldn't have created it. Absent, it's false.
    #[serde(default)]
    pub admin: bool,
}

/// A fact from the gateway's directory (issue 887's staging follow-up): the person this assertion is for holds a credential
/// link to this agent, made at `since`, in milliseconds. Only the gateway's own disconnect route sets it, never the
/// dashboard's forwarding. It grants nothing by itself: the agent's Principal checks it names that agent, and that the
/// person is still in the agent's organization on a membership from before the link, and decides
/// (`podster_policy::agent_disconnect`).
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct AgentLink {
    pub agent: String,
    pub since: i64,
}

/// Facts from the gateway's own read with the person's GitHub token (issue 741, EXISTING-REPO.md section 9): the upstream
/// App's installation `GET /user/installations` listed for them, and the repository that installation's list for them
/// holds. Only the gateway's link handler sets it, on its call to the link command, never the dashboard's forwarding. It
/// grants nothing by itself: the room compares it with the command's body and decides.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct UpstreamLink {
    pub installation_id: u64,
    pub upstream_repo_id: u64,
}

/// A fact from the gateway (issue 1046, RUNNER-POLICY.md decision 6): this request is an Agent Auth capability call by the
/// plugin agent `plugin_agent`, on a Runner pairing's host, of `capability`, which the plugin found that agent holds. Only
/// the gateway's own capability run sets it, and only for the Runner rules tools. It grants nothing by itself: the agent's
/// Principal checks that its pairing is activated and links exactly that plugin agent now, and the room decides.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RunnerPairing {
    pub plugin_agent: String,
    pub capability: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Identity {
    pub sub: String,
    pub kind: Kind,
    pub org: String,
    pub gen: Option<u64>,
    /// Every organization a person belongs to. `org` is the one they're acting in.
    #[serde(default)]
    pub orgs: Vec<String>,
    /// The organizations this person administers, as recorded by the gateway.
    #[serde(default)]
    pub admin_orgs: Vec<String>,
    /// When this person joined each of their organizations, in milliseconds. A room role older than that was given
    /// during an earlier membership.
    #[serde(default)]
    pub org_since: HashMap<String, i64>,
    /// Present when a person changes another person's room access and the directory has them in an organization.
    /// The API can't read the directory, and this grants nothing by itself.
    #[serde(default)]
    pub target_member: Option<TargetMember>,
    /// The signed-in person's email, present only on the two person-invitation routes (preview and accept) and only when
    /// the gateway's own account row marks it verified (decision 241). A fact from the gateway's rows, never a client's;
    /// the room compares it with the invitation and decides. It grants nothing by itself.
    #[serde(default)]
    pub verified_email: Option<String>,
    /// Present only on the gateway's own link of an existing repository (issue 741). Absent, the link is refused.
    #[serde(default)]
    pub upstream_link: Option<UpstreamLink>,
    /// Present only when the gateway reports that someone left an organization.
    #[serde(default)]
    pub departure: Option<Departure>,
    /// Present only on the gateway's own organization delete (decision 278).
    #[serde(default)]
    pub org_deletion: Option<OrgDeletion>,
    /// For an agent, who linked the credential this request came with.
    #[serde(default)]
    pub linker: Option<Linker>,
    /// For a person, present only on the gateway's own disconnect of an agent they linked.
    #[serde(default)]
    pub agent_link: Option<AgentLink>,
    /// For an agent, present only on a Runner pairing's call of a Runner rules tool (issue 1046).
    #[serde(default)]
    pub runner_pairing: Option<RunnerPairing>,
    /// An agent token this request spends, so it can't be replayed. Absent for callers without one, such as MCP.
    #[serde(default)]
    pub agent_jti: Option<String>,
    /// When that token expires, in seconds. It can't be accepted after this, so the record can go then.
    #[serde(default)]
    pub agent_jti_exp: Option<i64>,
    pub jti: String,
    pub iat: i64,
    pub exp: i64,
}

#[derive(Debug, PartialEq, Eq)]
pub enum AssertionError {
    Malformed,
    UnsupportedAlgorithm,
    UnknownKey,
    BadSignature,
    WrongAudience,
    WrongIssuer,
    Expired,
    NotYetValid,
    LifetimeTooLong,
}

#[derive(Deserialize)]
struct Header {
    alg: String,
    kid: Option<String>,
}

#[derive(Deserialize)]
struct Audience {
    aud: String,
    iss: Option<String>,
}

#[derive(Default)]
pub struct KeySet(HashMap<String, VerifyingKey>);

impl KeySet {
    /// Parses a JSON object of `kid` to base64url public key.
    pub fn from_json(json: &str) -> Result<KeySet, AssertionError> {
        let raw: HashMap<String, String> =
            serde_json::from_str(json).map_err(|_| AssertionError::Malformed)?;
        let mut keys = HashMap::new();
        for (kid, encoded) in raw {
            let bytes = URL_SAFE_NO_PAD
                .decode(encoded)
                .map_err(|_| AssertionError::Malformed)?;
            let bytes: [u8; 32] = bytes.try_into().map_err(|_| AssertionError::Malformed)?;
            keys.insert(
                kid,
                VerifyingKey::from_bytes(&bytes).map_err(|_| AssertionError::Malformed)?,
            );
        }
        Ok(KeySet(keys))
    }
}

/// The gateway's assertion for a read with nobody signed in: `kind: "public"`, and no subject, organization, generation or
/// anything else. Only the gateway's `PublicReads` mints it, from nothing a client sends. It names no one, so it carries
/// nothing to authorize, and only [`verify_room_page_caller`] accepts it: [`verify`] refuses it, because `public` isn't a
/// [`Kind`].
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PublicAssertion {
    kind: String,
    pub jti: String,
    pub iat: i64,
    pub exp: i64,
    // Checked before this is read. Named so `deny_unknown_fields` lets them through.
    #[serde(rename = "aud")]
    _aud: String,
    #[serde(rename = "iss")]
    _iss: String,
}

/// The gateway's assertion for one provider webhook delivery whose signature it has verified (M5 step 5, ADR 0009, which
/// is proposed). It names no person, agent or organization, so it carries nothing to authorize: it says only that the
/// gateway checked the provider's signature on this delivery, and binds the exact body the gateway passed on. Only
/// [`verify_provider_delivery`] accepts it. [`verify`] and [`verify_room_page_caller`] refuse it, because
/// `provider_delivery` isn't a [`Kind`].
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProviderDelivery {
    kind: String,
    /// Which provider signed the delivery. Today only `github`.
    pub provider: String,
    /// The provider's delivery ID, as the gateway read it.
    pub delivery: String,
    /// Lowercase hex SHA-256 of the body the gateway sent with this assertion.
    pub body_sha256: String,
    pub jti: String,
    pub iat: i64,
    pub exp: i64,
    // Checked before this is read. Named so `deny_unknown_fields` lets them through.
    #[serde(rename = "aud")]
    _aud: String,
    #[serde(rename = "iss")]
    _iss: String,
}

/// Who may be reading a public room's page: nobody signed in, or someone who is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RoomPageCaller {
    Public(PublicAssertion),
    SignedIn(Box<Identity>),
}

/// Verifies the signature, the key, the audience and the issuer, and returns the claims' bytes.
fn verified_claims(token: &str, keys: &KeySet) -> Result<Vec<u8>, AssertionError> {
    let mut parts = token.split('.');
    let (Some(header), Some(payload), Some(signature), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(AssertionError::Malformed);
    };
    let decode = |part: &str| {
        URL_SAFE_NO_PAD
            .decode(part)
            .map_err(|_| AssertionError::Malformed)
    };

    let raw_header = decode(header)?;
    let parsed: Header =
        serde_json::from_slice(&raw_header).map_err(|_| AssertionError::Malformed)?;
    let fields: serde_json::Value =
        serde_json::from_slice(&raw_header).map_err(|_| AssertionError::Malformed)?;
    // This verifier understands no critical extensions, so RFC 7515 requires refusing any.
    if fields.get("crit").is_some() {
        return Err(AssertionError::UnsupportedAlgorithm);
    }
    if parsed.alg != "EdDSA" {
        return Err(AssertionError::UnsupportedAlgorithm);
    }
    let key = parsed
        .kid
        .and_then(|kid| keys.0.get(&kid).copied())
        .ok_or(AssertionError::UnknownKey)?;

    let signature: [u8; 64] = decode(signature)?
        .try_into()
        .map_err(|_| AssertionError::Malformed)?;
    let message = format!("{header}.{payload}");
    key.verify_strict(message.as_bytes(), &Signature::from_bytes(&signature))
        .map_err(|_| AssertionError::BadSignature)?;

    // Claims are only read after the signature checks out.
    let claims = decode(payload)?;
    let audience: Audience =
        serde_json::from_slice(&claims).map_err(|_| AssertionError::Malformed)?;
    if audience.aud != AUDIENCE {
        return Err(AssertionError::WrongAudience);
    }
    if audience.iss.as_deref() != Some(ISSUER) {
        return Err(AssertionError::WrongIssuer);
    }
    Ok(claims)
}

fn check_lifetime(iat: i64, exp: i64, now: i64) -> Result<(), AssertionError> {
    if exp <= iat {
        return Err(AssertionError::Malformed);
    }
    if exp.saturating_sub(iat) > MAX_LIFETIME_SECS {
        return Err(AssertionError::LifetimeTooLong);
    }
    if now >= exp.saturating_add(CLOCK_SKEW_SECS) {
        return Err(AssertionError::Expired);
    }
    if iat > now.saturating_add(CLOCK_SKEW_SECS) {
        return Err(AssertionError::NotYetValid);
    }
    Ok(())
}

fn identity_from(claims: &[u8], now: i64) -> Result<Identity, AssertionError> {
    let identity: Identity =
        serde_json::from_slice(claims).map_err(|_| AssertionError::Malformed)?;
    if identity.sub.is_empty() || identity.org.is_empty() || identity.jti.is_empty() {
        return Err(AssertionError::Malformed);
    }
    if identity.kind == Kind::Agent && identity.gen.is_none() {
        return Err(AssertionError::Malformed);
    }
    check_lifetime(identity.iat, identity.exp, now)?;
    Ok(identity)
}

/// Verifies a compact JWS and its claims, for a signed-in caller. `now` is seconds since the epoch. A public assertion is
/// refused here, as malformed.
pub fn verify(token: &str, keys: &KeySet, now: i64) -> Result<Identity, AssertionError> {
    identity_from(&verified_claims(token, keys)?, now)
}

/// For the public room page's route alone: a signed-in caller, or the public assertion with exactly `kind`, `jti`, `iat`,
/// `exp`, `aud` and `iss`, and nothing else.
pub fn verify_room_page_caller(
    token: &str,
    keys: &KeySet,
    now: i64,
) -> Result<RoomPageCaller, AssertionError> {
    let claims = verified_claims(token, keys)?;
    let kind: serde_json::Value =
        serde_json::from_slice(&claims).map_err(|_| AssertionError::Malformed)?;
    if kind.get("kind").and_then(serde_json::Value::as_str) != Some("public") {
        return identity_from(&claims, now)
            .map(|identity| RoomPageCaller::SignedIn(Box::new(identity)));
    }
    let public: PublicAssertion =
        serde_json::from_slice(&claims).map_err(|_| AssertionError::Malformed)?;
    if public.kind != "public" || public.jti.is_empty() {
        return Err(AssertionError::Malformed);
    }
    check_lifetime(public.iat, public.exp, now)?;
    Ok(RoomPageCaller::Public(public))
}

/// For the provider delivery route alone: the assertion with exactly `kind`, `provider`, `delivery`, `body_sha256`, `jti`,
/// `iat`, `exp`, `aud` and `iss`, and nothing else. An identity or a public assertion is refused here, as malformed.
pub fn verify_provider_delivery(
    token: &str,
    keys: &KeySet,
    now: i64,
) -> Result<ProviderDelivery, AssertionError> {
    let claims = verified_claims(token, keys)?;
    let delivery: ProviderDelivery =
        serde_json::from_slice(&claims).map_err(|_| AssertionError::Malformed)?;
    let is_digest = delivery.body_sha256.len() == 64
        && delivery
            .body_sha256
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    if delivery.kind != "provider_delivery"
        || delivery.provider.is_empty()
        || delivery.delivery.is_empty()
        || delivery.jti.is_empty()
        || !is_digest
    {
        return Err(AssertionError::Malformed);
    }
    check_lifetime(delivery.iat, delivery.exp, now)?;
    Ok(delivery)
}

/// The gateway's assertion for one Runner pairing redemption (M7 step 5; decision 222). It names no person or
/// organization, so it carries nothing to authorize: it says only that the gateway verified a proof signed by the key
/// whose RFC 7638 thumbprint is `key_thumbprint`, over the proof's own fresh `proof_jti` (which the API spends, so the
/// proof can't be replayed, until `proof_exp`), for the session of `agent_id` and no other, and binds the exact body the
/// gateway passed on. The session decides the rest. Only [`verify_pairing_redeem`] accepts it.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PairingRedeem {
    kind: String,
    /// The session the proof was made for: the redemption route refuses it for any other.
    pub agent_id: String,
    pub key_thumbprint: String,
    pub proof_jti: String,
    /// When the proof stops being accepted, in seconds.
    pub proof_exp: i64,
    /// Lowercase hex SHA-256 of the body the gateway sent with this assertion.
    pub body_sha256: String,
    pub jti: String,
    pub iat: i64,
    pub exp: i64,
    // Checked before this is read. Named so `deny_unknown_fields` lets them through.
    #[serde(rename = "aud")]
    _aud: String,
    #[serde(rename = "iss")]
    _iss: String,
}

/// The longest proof ID the API spends.
pub const MAX_PROOF_JTI_BYTES: usize = 128;
/// The furthest ahead a proof may expire, in seconds, so the API never has to remember a spent proof for longer.
pub const MAX_PROOF_LIFETIME_SECS: i64 = 300;
const MAX_AGENT_ID_BYTES: usize = 128;

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// For the pairing redemption route alone: the assertion with exactly `kind`, `agent_id`, `key_thumbprint`, `proof_jti`, `proof_exp`,
/// `body_sha256`, `jti`, `iat`, `exp`, `aud` and `iss`, and nothing else. An identity, a public assertion or a provider
/// delivery is refused here, as malformed, and this one is refused everywhere else.
pub fn verify_pairing_redeem(
    token: &str,
    keys: &KeySet,
    now: i64,
) -> Result<PairingRedeem, AssertionError> {
    let claims = verified_claims(token, keys)?;
    let redeem: PairingRedeem =
        serde_json::from_slice(&claims).map_err(|_| AssertionError::Malformed)?;
    let thumbprint_ok = redeem.key_thumbprint.len() == 43
        && redeem
            .key_thumbprint
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if redeem.kind != "pairing_redeem"
        || !thumbprint_ok
        || redeem.proof_jti.is_empty()
        || redeem.proof_jti.len() > MAX_PROOF_JTI_BYTES
        || redeem.proof_exp <= now
        || redeem.proof_exp > now.saturating_add(MAX_PROOF_LIFETIME_SECS)
        || redeem.agent_id.is_empty()
        || redeem.agent_id.len() > MAX_AGENT_ID_BYTES
        || !redeem
            .agent_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        || redeem.jti.is_empty()
        || !is_sha256_hex(&redeem.body_sha256)
    {
        return Err(AssertionError::Malformed);
    }
    check_lifetime(redeem.iat, redeem.exp, now)?;
    Ok(redeem)
}

/// The gateway's assertion for the pairing expiry sweep (M7 step 5(c), ruling L1 on #453). A service's, not a person's:
/// it names only the person whose own list of pairing sessions the cron asks about or settles, and binds the exact body
/// sent. It carries no organization or role, so it authorizes nothing but those two routes on that person's list. Only
/// [`verify_pairing_sweep`] accepts it.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PairingSweep {
    kind: String,
    /// The person whose list of started sessions is read or settled.
    pub person_id: String,
    /// Lowercase hex SHA-256 of the body the gateway sent with this assertion.
    pub body_sha256: String,
    pub jti: String,
    pub iat: i64,
    pub exp: i64,
    #[serde(rename = "aud")]
    _aud: String,
    #[serde(rename = "iss")]
    _iss: String,
}

/// For the pairing sweep's two routes alone: the assertion with exactly `kind`, `person_id`, `body_sha256`, `jti`, `iat`,
/// `exp`, `aud` and `iss`, and nothing else. Any other assertion is refused here, as malformed, and this one everywhere else.
pub fn verify_pairing_sweep(
    token: &str,
    keys: &KeySet,
    now: i64,
) -> Result<PairingSweep, AssertionError> {
    let claims = verified_claims(token, keys)?;
    let sweep: PairingSweep =
        serde_json::from_slice(&claims).map_err(|_| AssertionError::Malformed)?;
    if sweep.kind != "pairing_sweep"
        || !sweep.person_id.starts_with("per_")
        || sweep.person_id.len() > MAX_AGENT_ID_BYTES
        || !sweep
            .person_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        || sweep.jti.is_empty()
        || !is_sha256_hex(&sweep.body_sha256)
    {
        return Err(AssertionError::Malformed);
    }
    check_lifetime(sweep.iat, sweep.exp, now)?;
    Ok(sweep)
}

/// The gateway's assertion for operator alert emails (docs/spec/OPERATOR-ALERTS.md, ruling 123). A service's, not a
/// person's: it names no one, only which of the two routes it is for, `claim` or `ack`, and binds the exact body sent. The
/// API reads the operators from its own `OPERATORS` at that moment, so this carries nothing to authorize. Only
/// [`verify_operator_alerts`] accepts it.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OperatorAlerts {
    kind: String,
    /// `claim` or `ack`: the one route it is for.
    pub route: String,
    /// Lowercase hex SHA-256 of the body the gateway sent with this assertion.
    pub body_sha256: String,
    pub jti: String,
    pub iat: i64,
    pub exp: i64,
    #[serde(rename = "aud")]
    _aud: String,
    #[serde(rename = "iss")]
    _iss: String,
}

/// For the operator alert routes alone: the assertion with exactly `kind`, `route`, `body_sha256`, `jti`, `iat`, `exp`,
/// `aud` and `iss`, and nothing else. Any other assertion is refused here, as malformed, and this one everywhere else.
pub fn verify_operator_alerts(
    token: &str,
    keys: &KeySet,
    now: i64,
) -> Result<OperatorAlerts, AssertionError> {
    let claims = verified_claims(token, keys)?;
    let alerts: OperatorAlerts =
        serde_json::from_slice(&claims).map_err(|_| AssertionError::Malformed)?;
    if alerts.kind != "operator_alerts"
        || !matches!(alerts.route.as_str(), "claim" | "ack")
        || alerts.jti.is_empty()
        || !is_sha256_hex(&alerts.body_sha256)
    {
        return Err(AssertionError::Malformed);
    }
    check_lifetime(alerts.iat, alerts.exp, now)?;
    Ok(alerts)
}

/// The gateway's assertion for spending one Agent Auth host token (issue 724). It names no person, agent or
/// organization, so it carries nothing to authorize: it says only that a host JWT with this `token_key` reached a route
/// with an effect, and that the plugin accepts such a token until `token_exp` at the latest. The API records the key once
/// and refuses it after that, so a captured host token can't be replayed. Only [`verify_host_token_spend`] accepts it.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HostTokenSpend {
    kind: String,
    /// Lowercase hex SHA-256 of the host token's issuer and ID, so the record's size doesn't depend on what a client wrote.
    pub token_key: String,
    /// When the plugin stops accepting the token, in seconds, with a margin. The record can go then.
    pub token_exp: i64,
    pub jti: String,
    pub iat: i64,
    pub exp: i64,
    #[serde(rename = "aud")]
    _aud: String,
    #[serde(rename = "iss")]
    _iss: String,
}

/// The longest the API keeps a spent host token, in seconds: the plugin's 60-second maximum age, its 30 seconds of clock
/// margin, and 30 more for the gateway's and the API's clocks. A longer record is refused, so the record stays bounded.
pub const MAX_HOST_TOKEN_RECORD_SECS: i64 = 120;

/// For the host token route alone: the assertion with exactly `kind`, `token_key`, `token_exp`, `jti`, `iat`, `exp`, `aud`
/// and `iss`, and nothing else. Any other assertion is refused here, as malformed, and this one everywhere else.
pub fn verify_host_token_spend(
    token: &str,
    keys: &KeySet,
    now: i64,
) -> Result<HostTokenSpend, AssertionError> {
    let claims = verified_claims(token, keys)?;
    let spend: HostTokenSpend =
        serde_json::from_slice(&claims).map_err(|_| AssertionError::Malformed)?;
    if spend.kind != "host_token_spend"
        || !is_sha256_hex(&spend.token_key)
        || spend.token_exp <= now
        || spend.token_exp > now.saturating_add(MAX_HOST_TOKEN_RECORD_SECS)
        || spend.jti.is_empty()
    {
        return Err(AssertionError::Malformed);
    }
    check_lifetime(spend.iat, spend.exp, now)?;
    Ok(spend)
}
