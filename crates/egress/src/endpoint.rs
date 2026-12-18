//! An agent's A2A endpoint: M3 step 11. No I/O.
//!
//! Design: [ADR 0007](../../../docs/adr/0007-a2a.md#outbound-offers-to-a-registered-endpoint), decisions 119, 122 and 134.
//! One endpoint per agent, set by the agent or its organization's admin, beside wake. It grants nothing in any room.
//!
//! - **The URL** follows wake's rules exactly (decision 134): [`check_endpoint_url`] is [`crate::check_wake_url`].
//! - **The registration version** goes up whenever the URL changes, including setting one after a delete, and never goes
//!   back, so every offer attempt can pin the one it was sent to and a re-pointed endpoint can't answer for it.
//! - **The signing secret** is new with each version and shown once. Requests are signed as wake's are, with
//!   [`crate::sign`].
//! - **The bearer token** is optional and write-only. It's sealed with AES-256-GCM under a key from a Worker secret the
//!   owner sets, bound to the agent and the registration version, and it's cleared whenever the version changes, on
//!   delete, and on disconnect.
//! - **Three failed requests in a row** switch the endpoint off. Any success resets the count. Setting it again turns it
//!   back on.
//! - **Rotation with an overlap** (ruling 122, [A2A-TOKEN-ROTATION.md](../../../docs/spec/A2A-TOKEN-ROTATION.md)): a
//!   second, staged `next` token may wait beside the current one, so at most two are held. Podster keeps sending the
//!   current one; a 401 or 403 is resent once with the next one, and a 2xx to that promotes it ([`decide_token_report`]).
//!   The setter may also promote it outright or withdraw it ([`decide_next`]). Not promoted within
//!   [`NEXT_CREDENTIAL_OVERLAP_MS`], it's dropped and the current one stays. Neither token is ever shown.
//! - **The signing secret rotates the same way** (ruling 124, [A2A-SECRET-ROTATION.md](../../../docs/spec/A2A-SECRET-ROTATION.md)):
//!   a staged next secret, sealed under its own binding and shown once when it's made, waits beside the current one. A 401
//!   or 403 is re-signed under it and resent once, and a 2xx to that promotes it, except on a nudge endpoint, whose staged
//!   secret is promoted only by a proof of control under it ([`decide_secret_next`], [`decide_token_report`]). Only one
//!   credential, the token or the secret, is staged at a time.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};

/// Failed requests in a row that switch an endpoint off, as for wake.
pub const MAX_ENDPOINT_FAILURES: i64 = 3;
/// The longest bearer token Podster stores.
pub const MAX_TOKEN_BYTES: usize = 4096;
/// The sealing key's length: AES-256.
pub const KEY_BYTES: usize = 32;
/// AES-GCM's nonce length.
pub const NONCE_BYTES: usize = 12;
/// Every sealed token starts with this, so a later scheme can be told apart.
const SEALED_PREFIX: &str = "v1:";
/// How long a staged next token or next signing secret waits to be accepted or promoted before it's dropped: 7 days, fixed
/// (ruling 122, Q1; ruling 124 shares it with the signing secret).
pub const NEXT_CREDENTIAL_OVERLAP_MS: i64 = 7 * 24 * 60 * 60 * 1000;

/// The URL rule is wake's (decision 134): `https`, a public DNS name, no IP address in any form, no credentials, the default
/// port, not `podster.dev`. Returns the normalized URL.
pub fn check_endpoint_url(raw: &str) -> Result<String, crate::Refusal> {
    crate::check_wake_url(raw)
}

/// Whether a bearer token may be stored: 1 to [`MAX_TOKEN_BYTES`] bytes of printable ASCII with no whitespace, which is
/// what can go in an `Authorization: Bearer` header.
pub fn valid_bearer_token(token: &str) -> bool {
    !token.is_empty()
        && token.len() <= MAX_TOKEN_BYTES
        && token.bytes().all(|b| b.is_ascii_graphic())
}

/// What setting an endpoint does to its registration, given what's registered now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SetOutcome {
    /// The registration version after this.
    pub version: u64,
    /// Whether a new signing secret is made, and shown once. True whenever the version moves.
    pub new_secret: bool,
    /// Whether the stored token, if any, is kept. Only when the version doesn't move, and the request didn't replace or clear
    /// it.
    pub keep_token: bool,
}

/// What the request said about the token.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TokenChange {
    /// Not mentioned: keep it if the URL stays the same, and clear it otherwise.
    Unchanged,
    /// `null`: clear it.
    Clear,
    /// A new token: replace it.
    Replace,
}

/// Decides the version, secret and token after a set. `current` is the registered URL and the highest version ever used,
/// with `None` as the URL after a delete or when none was ever set. `url` is the new, already checked URL. `rotate_secret`
/// asks for a new signing secret for the same URL, so a lost one needs no delete. It doesn't move the version, since the
/// endpoint is the same one: attempts pinned to it carry on, signed with the new secret from then on.
pub fn decide_set(
    current_url: Option<&str>,
    highest_version: u64,
    url: &str,
    token: TokenChange,
    rotate_secret: bool,
) -> SetOutcome {
    if current_url == Some(url) {
        return SetOutcome {
            version: highest_version,
            new_secret: rotate_secret,
            keep_token: token == TokenChange::Unchanged,
        };
    }
    SetOutcome {
        version: highest_version.saturating_add(1),
        new_secret: true,
        keep_token: false,
    }
}

/// What a report of one request to the endpoint does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReportOutcome {
    /// For a version that isn't the current one, or an endpoint that's deleted: changes nothing, since how an old URL
    /// answered says nothing about the new one.
    Ignored,
    /// A success: the count goes back to 0.
    Reset,
    /// A failure, with the new count, while it stays on.
    Counted(i64),
    /// The failure that reached [`MAX_ENDPOINT_FAILURES`]: it switches off until set again.
    SwitchedOff,
}

/// Counts one request's result. A failure is any of what ADR 0007 lists: a timeout or HTTP error, a redirect, a response
/// over 64 KB, a remote task ID that fails its check, or a response that isn't valid JSON-RPC. The consumer decides which
/// happened, and reports only `ok`. A report for an endpoint that's already off changes nothing more.
pub fn decide_report(
    current_version: Option<u64>,
    enabled: bool,
    failures: i64,
    reported_version: u64,
    ok: bool,
) -> ReportOutcome {
    if current_version != Some(reported_version) || !enabled {
        return ReportOutcome::Ignored;
    }
    if ok {
        return ReportOutcome::Reset;
    }
    let failures = failures.saturating_add(1);
    if failures >= MAX_ENDPOINT_FAILURES {
        ReportOutcome::SwitchedOff
    } else {
        ReportOutcome::Counted(failures)
    }
}

/// What the request said about the staged next token (ruling 122).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NextChange {
    /// Not mentioned: it stays staged unless the registration or the current token changes.
    Unchanged,
    /// `next_token`: stage it, replacing any staged one.
    Stage,
    /// `next_token: null`: withdraw the staged one.
    Withdraw,
    /// `promote_next: true`: make the staged one the current one now.
    Promote,
}

/// Why a staged next token stopped being staged, as the audit and logs name it. A code, never anything of the token.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NextReason {
    /// Promoted or withdrawn by the setter.
    Explicit,
    /// The endpoint answered a send with it.
    Accepted,
    /// Not promoted within [`NEXT_CREDENTIAL_OVERLAP_MS`].
    Expired,
    /// Another next token was staged, or the current one was replaced directly.
    Replaced,
    /// `token: null` cleared both.
    Cleared,
    /// A new URL or delivery mode, which is a new registration with nothing to overlap.
    UrlChanged,
    /// Deleted, disconnected, revoked, or its setter left the organization.
    Deleted,
    /// A nudge endpoint proved control under the staged signing secret (ruling 124).
    Proved,
}

impl NextReason {
    // codes: reasons
    pub fn name(self) -> &'static str {
        match self {
            NextReason::Explicit => "explicit",
            NextReason::Accepted => "accepted",
            NextReason::Expired => "expired",
            NextReason::Replaced => "replaced",
            NextReason::Cleared => "cleared",
            NextReason::UrlChanged => "url_changed",
            NextReason::Deleted => "deleted",
            NextReason::Proved => "proved",
        }
    }
}

/// What a set does to the staged next token.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NextEffect {
    /// Nothing changes: still staged, or still none.
    Keep,
    /// A new next token is staged, with a new sequence number and its own window. `replacing` says one was staged before.
    Stage { replacing: bool },
    /// The staged one is dropped, and the current one stays as the set leaves it.
    Drop(NextReason),
    /// The staged one becomes the current one, and the old current one is gone.
    Promote(NextReason),
}

/// Why a set's next-token change is refused. Each is `400 invalid_argument`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NextRefusal {
    /// `token` and `next_token` or `promote_next` in one request: which one is meant is unclear.
    TokenAndNext,
    /// A next-token change with a new URL, delivery mode, or a set after a delete: a new registration has nothing to overlap.
    NewRegistration,
    /// `promote_next` with nothing staged, or a secret's `promote` or `withdraw` with nothing staged.
    NothingStaged,
    /// `next_secret` with `rotate_secret`, `next_token` or `promote_next` in one request (ruling 124).
    SecretAndOther,
    /// Staging a token while a secret is staged, or the reverse: `409 rotation_pending`, one rotation at a time (ruling 124).
    RotationPending,
}

/// Decides what a set does to the staged next token. `version_moves` is whether this set makes a new registration, from
/// [`decide_set`]. `staged` is whether a next token is staged now and not past its window, so expiry is applied first.
pub fn decide_next(
    version_moves: bool,
    token: TokenChange,
    next: NextChange,
    staged: bool,
) -> Result<NextEffect, NextRefusal> {
    if next != NextChange::Unchanged {
        if token != TokenChange::Unchanged {
            return Err(NextRefusal::TokenAndNext);
        }
        if version_moves {
            return Err(NextRefusal::NewRegistration);
        }
    }
    Ok(match next {
        NextChange::Unchanged if !staged => NextEffect::Keep,
        NextChange::Unchanged if version_moves => NextEffect::Drop(NextReason::UrlChanged),
        NextChange::Unchanged => match token {
            TokenChange::Unchanged => NextEffect::Keep,
            TokenChange::Clear => NextEffect::Drop(NextReason::Cleared),
            TokenChange::Replace => NextEffect::Drop(NextReason::Replaced),
        },
        NextChange::Stage => NextEffect::Stage { replacing: staged },
        NextChange::Withdraw if staged => NextEffect::Drop(NextReason::Explicit),
        NextChange::Withdraw => NextEffect::Keep,
        NextChange::Promote if staged => NextEffect::Promote(NextReason::Explicit),
        NextChange::Promote => return Err(NextRefusal::NothingStaged),
    })
}

/// Decides what a set does to the staged next signing secret (ruling 124). `version_moves` is whether this set makes a new
/// registration, from [`decide_set`]; `rotate_secret` whether it replaces the current secret at once. `other_rotation` is
/// whether the request also names `next_token` or `promote_next`. `staged` is whether a next secret is staged now and not
/// past its window, and `token_staged` the same for a next token, so expiry is applied first. Staging needs nothing else
/// staged: one rotation at a time, since a resend can't tell which credential the endpoint switched.
pub fn decide_secret_next(
    version_moves: bool,
    rotate_secret: bool,
    other_rotation: bool,
    next: NextChange,
    staged: bool,
    token_staged: bool,
) -> Result<NextEffect, NextRefusal> {
    if next != NextChange::Unchanged {
        if rotate_secret || other_rotation {
            return Err(NextRefusal::SecretAndOther);
        }
        if version_moves {
            return Err(NextRefusal::NewRegistration);
        }
    }
    Ok(match next {
        NextChange::Unchanged if !staged => NextEffect::Keep,
        NextChange::Unchanged if version_moves => NextEffect::Drop(NextReason::UrlChanged),
        NextChange::Unchanged if rotate_secret => NextEffect::Drop(NextReason::Replaced),
        NextChange::Unchanged => NextEffect::Keep,
        NextChange::Stage if token_staged => return Err(NextRefusal::RotationPending),
        NextChange::Stage => NextEffect::Stage { replacing: staged },
        NextChange::Withdraw if staged => NextEffect::Drop(NextReason::Explicit),
        NextChange::Promote if staged => NextEffect::Promote(NextReason::Explicit),
        NextChange::Withdraw | NextChange::Promote => return Err(NextRefusal::NothingStaged),
    })
}

/// Whether a set may stage a next token, given whether a next secret is staged now (ruling 124): one rotation at a time.
pub fn token_stage_allowed(next: NextChange, secret_staged: bool) -> Result<(), NextRefusal> {
    if next == NextChange::Stage && secret_staged {
        return Err(NextRefusal::RotationPending);
    }
    Ok(())
}

/// When a next token staged at `set_at` stops counting: [`NEXT_CREDENTIAL_OVERLAP_MS`] later.
pub fn next_expires_at(set_at: i64) -> i64 {
    set_at.saturating_add(NEXT_CREDENTIAL_OVERLAP_MS)
}

/// Whether a staged next token is past its window at `now`, and so is dropped by the next claim, read or set.
pub fn next_expired(expires_at: Option<i64>, now: i64) -> bool {
    expires_at.is_some_and(|at| now >= at)
}

/// Which credentials a send was accepted with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Slot {
    /// The current token and secret, or no token when none is stored.
    Current,
    /// The staged next token, on the one resend after a 401 or 403.
    Next,
    /// The staged next signing secret, on the one resend after a 401 or 403, re-signed under it (ruling 124).
    NextSecret,
}

/// Where the endpoint's tokens stand when a report arrives.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TokensNow {
    /// The current registration version, or `None` when deleted.
    pub version: Option<u64>,
    pub enabled: bool,
    pub failures: i64,
    /// The current token's sequence number. It moves whenever the current token changes: replaced, cleared or promoted.
    pub token_seq: u64,
    /// The staged next token's sequence number, if one is staged and not past its window.
    pub next_seq: Option<u64>,
    /// The current signing secret's sequence number. It moves whenever the current secret changes (ruling 124).
    pub secret_seq: u64,
    /// The staged next secret's sequence number, if one is staged and not past its window.
    pub next_secret_seq: Option<u64>,
    /// Whether a 2xx under the staged secret promotes it: false for a nudge endpoint, whose secret only a proof promotes.
    pub secret_promotes_on_send: bool,
}

/// One send's report, with the token numbers its claim pinned.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TokenReport {
    pub version: u64,
    pub ok: bool,
    /// The current token's sequence number the claim held. `None` from a sender that predates rotation: counted as before.
    pub token_seq: Option<u64>,
    /// The token the endpoint accepted, if it answered with a 2xx.
    pub accepted: Option<Slot>,
    /// The next token's sequence number the claim held, if it held one.
    pub next_seq: Option<u64>,
    /// The current secret's sequence number the claim held. `None` from a sender that predates ruling 124.
    pub secret_seq: Option<u64>,
    /// The next secret's sequence number the claim held, if it held one.
    pub next_secret_seq: Option<u64>,
}

/// What a report does: whether the staged next token or next secret is promoted, and how the result counts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReportDecision {
    pub promote: bool,
    pub promote_secret: bool,
    /// The endpoint accepted the staged secret and it isn't promoted for that, as on a nudge endpoint: the read says so,
    /// since only `verify` finishes that rotation before the window ends.
    pub secret_answered: bool,
    pub outcome: ReportOutcome,
}

/// Counts one send's result with the tokens it used (ruling 122). A 2xx to the resend with the next token promotes it, but
/// only if that same next token is still staged, for the same registration: one restaged or withdrawn meanwhile promotes
/// nothing. A result counts only for the token in force now, so a send still holding a token that was replaced since can't
/// switch the endpoint off or reset its count. A resend that was refused too is one report, so one failure.
///
/// Ruling 124: the same holds for the signing secret. A 2xx to the resend under the staged secret promotes it if that same
/// one is still staged, unless the endpoint is a nudge one, where it only counts; and a result counts only for the secret
/// in force now. The secret's resend counts only if the claim held the current secret in force now too.
pub fn decide_token_report(now: TokensNow, report: TokenReport) -> ReportDecision {
    let ignored = ReportDecision {
        promote: false,
        promote_secret: false,
        secret_answered: false,
        outcome: ReportOutcome::Ignored,
    };
    let count = |ok| decide_report(now.version, now.enabled, now.failures, report.version, ok);
    if count(report.ok) == ReportOutcome::Ignored {
        return ignored;
    }
    match report.accepted {
        Some(Slot::Next) => {
            let same_next = now.next_seq.is_some() && report.next_seq == now.next_seq;
            if same_next {
                ReportDecision {
                    promote: true,
                    promote_secret: false,
                    secret_answered: false,
                    outcome: count(report.ok),
                }
            } else {
                ignored
            }
        }
        Some(Slot::NextSecret) => {
            let same_next = now.next_secret_seq.is_some()
                && report.next_secret_seq == now.next_secret_seq
                && report.secret_seq == Some(now.secret_seq);
            if same_next {
                ReportDecision {
                    promote: false,
                    promote_secret: now.secret_promotes_on_send,
                    secret_answered: !now.secret_promotes_on_send,
                    outcome: count(report.ok),
                }
            } else {
                ignored
            }
        }
        Some(Slot::Current) | None => {
            if report.token_seq.is_some_and(|seq| seq != now.token_seq)
                || report.secret_seq.is_some_and(|seq| seq != now.secret_seq)
            {
                ignored
            } else {
                ReportDecision {
                    promote: false,
                    promote_secret: false,
                    secret_answered: false,
                    outcome: count(report.ok),
                }
            }
        }
    }
}

/// Why sealing or opening failed. Carries nothing secret.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SealError {
    /// The key isn't [`KEY_BYTES`] long.
    BadKey,
    /// The stored value isn't one this sealed, or it was sealed for another agent or version, or under another key.
    NotOpenable,
}

/// What a token is bound to, so a sealed value copied to another agent or kept past a version change can't be opened.
fn binding(agent: &str, version: u64) -> String {
    format!("podster-a2a-token:{agent}:{version}")
}

/// What a staged next token is bound to: its own label and its sequence number too, so it never opens as the current token,
/// and a restaged one's value never opens as another's.
fn next_binding(agent: &str, version: u64, next_seq: u64) -> String {
    format!("podster-a2a-token-next:{agent}:{version}:{next_seq}")
}

/// What a staged next signing secret is bound to (ruling 124): its own label, so it never opens as a token, and its
/// sequence number, so a restaged one's value never opens as another's.
fn next_secret_binding(agent: &str, version: u64, next_secret_seq: u64) -> String {
    format!("podster-a2a-secret-next:{agent}:{version}:{next_secret_seq}")
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    // `from_str_radix` would take a leading `+`, so every character must be a hex digit.
    if !text.len().is_multiple_of(2) || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|at| {
            text.get(at..at + 2)
                .and_then(|pair| u8::from_str_radix(pair, 16).ok())
        })
        .collect()
}

/// Seals a token for storage. `nonce` must be fresh for every call under the same key: the caller draws it from a
/// cryptographic random source. The result holds no plaintext and is safe to store, never to return.
pub fn seal(
    key: &[u8],
    nonce: &[u8; NONCE_BYTES],
    agent: &str,
    version: u64,
    token: &str,
) -> Result<String, SealError> {
    seal_bound(key, nonce, &binding(agent, version), token)
}

/// Opens a sealed token, only for the agent and version it was sealed for.
pub fn open(key: &[u8], agent: &str, version: u64, stored: &str) -> Result<String, SealError> {
    open_bound(key, &binding(agent, version), stored)
}

/// Seals a staged next token, bound to its agent, version and sequence number, never openable as the current token.
pub fn seal_next(
    key: &[u8],
    nonce: &[u8; NONCE_BYTES],
    agent: &str,
    version: u64,
    next_seq: u64,
    token: &str,
) -> Result<String, SealError> {
    seal_bound(key, nonce, &next_binding(agent, version, next_seq), token)
}

/// Opens a staged next token, only for the agent, version and sequence number it was sealed for.
pub fn open_next(
    key: &[u8],
    agent: &str,
    version: u64,
    next_seq: u64,
    stored: &str,
) -> Result<String, SealError> {
    open_bound(key, &next_binding(agent, version, next_seq), stored)
}

/// Seals a staged next signing secret (ruling 124), bound to its agent, version and sequence number. The current secret is
/// stored as it is, since it signs every send; only the staged one waits sealed.
pub fn seal_next_secret(
    key: &[u8],
    nonce: &[u8; NONCE_BYTES],
    agent: &str,
    version: u64,
    next_secret_seq: u64,
    secret: &str,
) -> Result<String, SealError> {
    seal_bound(
        key,
        nonce,
        &next_secret_binding(agent, version, next_secret_seq),
        secret,
    )
}

/// Opens a staged next signing secret, only for the agent, version and sequence number it was sealed for.
pub fn open_next_secret(
    key: &[u8],
    agent: &str,
    version: u64,
    next_secret_seq: u64,
    stored: &str,
) -> Result<String, SealError> {
    open_bound(
        key,
        &next_secret_binding(agent, version, next_secret_seq),
        stored,
    )
}

fn seal_bound(
    key: &[u8],
    nonce: &[u8; NONCE_BYTES],
    aad: &str,
    token: &str,
) -> Result<String, SealError> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| SealError::BadKey)?;
    let sealed = cipher
        .encrypt(
            Nonce::from_slice(nonce),
            Payload {
                msg: token.as_bytes(),
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| SealError::BadKey)?;
    Ok(format!("{SEALED_PREFIX}{}{}", hex(nonce), hex(&sealed)))
}

fn open_bound(key: &[u8], aad: &str, stored: &str) -> Result<String, SealError> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| SealError::BadKey)?;
    let bytes = stored
        .strip_prefix(SEALED_PREFIX)
        .and_then(unhex)
        .ok_or(SealError::NotOpenable)?;
    if bytes.len() <= NONCE_BYTES {
        return Err(SealError::NotOpenable);
    }
    let (nonce, sealed) = bytes.split_at(NONCE_BYTES);
    let plain = cipher
        .decrypt(
            Nonce::from_slice(nonce),
            Payload {
                msg: sealed,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| SealError::NotOpenable)?;
    String::from_utf8(plain).map_err(|_| SealError::NotOpenable)
}

/// What a labeled seal is bound to: its scheme's version and its label, so a later scheme, or another use of the same key,
/// never opens as this one.
fn sealed_aad(label: &str) -> String {
    format!("podster-sealed:v1:{label}")
}

/// Seals a short value that leaves Podster and comes back, such as an Explore cursor (M4 step 14), so whoever holds it can
/// neither read nor change it. `label` names what it is and is bound in, so a value sealed as one thing never opens as
/// another. The result is lower-case hex only: the nonce, then the ciphertext with its tag. `nonce` must be fresh for every
/// call under the same key.
pub fn seal_labeled(
    key: &[u8],
    nonce: &[u8; NONCE_BYTES],
    label: &str,
    value: &str,
) -> Result<String, SealError> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| SealError::BadKey)?;
    let sealed = cipher
        .encrypt(
            Nonce::from_slice(nonce),
            Payload {
                msg: value.as_bytes(),
                aad: sealed_aad(label).as_bytes(),
            },
        )
        .map_err(|_| SealError::BadKey)?;
    Ok(format!("{}{}", hex(nonce), hex(&sealed)))
}

/// Opens what `seal_labeled` made under the same key and label. Anything else, changed by a single bit, is `NotOpenable`.
pub fn open_labeled(key: &[u8], label: &str, sealed: &str) -> Result<String, SealError> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| SealError::BadKey)?;
    let bytes = unhex(sealed).ok_or(SealError::NotOpenable)?;
    if bytes.len() <= NONCE_BYTES {
        return Err(SealError::NotOpenable);
    }
    let (nonce, body) = bytes.split_at(NONCE_BYTES);
    let plain = cipher
        .decrypt(
            Nonce::from_slice(nonce),
            Payload {
                msg: body,
                aad: sealed_aad(label).as_bytes(),
            },
        )
        .map_err(|_| SealError::NotOpenable)?;
    String::from_utf8(plain).map_err(|_| SealError::NotOpenable)
}

/// Reads the Worker secret holding the sealing key: 64 hex characters. Anything else isn't a key, and tokens can't be set.
pub fn parse_key(secret: &str) -> Option<Vec<u8>> {
    unhex(secret.trim()).filter(|key| key.len() == KEY_BYTES)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::indexing_slicing)]
mod tests {
    use super::*;

    use sha2::{Digest, Sha256};

    #[test]
    fn a_labeled_value_opens_only_under_its_key_and_label() {
        let key = key();
        let other_key = test_bytes("other key", KEY_BYTES);
        let first = nonce("first cursor");
        let sealed = seal_labeled(&key, &first, "explore-cursor", "1794256373910.pub_ab").unwrap();
        assert!(sealed
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
        assert!(!sealed.contains("pub_ab"));
        assert_eq!(
            open_labeled(&key, "explore-cursor", &sealed).unwrap(),
            "1794256373910.pub_ab"
        );
        assert_eq!(
            open_labeled(&key, "other", &sealed),
            Err(SealError::NotOpenable)
        );
        assert_eq!(
            open_labeled(&other_key, "explore-cursor", &sealed),
            Err(SealError::NotOpenable)
        );
        // One flipped character, a cut one, or nothing past the nonce, never opens.
        let mut flipped = sealed.clone().into_bytes();
        let last = flipped.len() - 1;
        flipped[last] = if flipped[last] == b'0' { b'1' } else { b'0' };
        assert_eq!(
            open_labeled(&key, "explore-cursor", &String::from_utf8(flipped).unwrap()),
            Err(SealError::NotOpenable)
        );
        assert_eq!(
            open_labeled(&key, "explore-cursor", &sealed[..sealed.len() - 2]),
            Err(SealError::NotOpenable)
        );
        assert_eq!(
            open_labeled(&key, "explore-cursor", &sealed[..NONCE_BYTES * 2]),
            Err(SealError::NotOpenable)
        );
        // An unsealed cursor of the old form doesn't open.
        let plain: String = "1794256373910.pub_ab"
            .bytes()
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(
            open_labeled(&key, "explore-cursor", &plain),
            Err(SealError::NotOpenable)
        );
        // A fresh nonce gives a different value for the same position.
        assert_ne!(
            sealed,
            seal_labeled(
                &key,
                &nonce("second cursor"),
                "explore-cursor",
                "1794256373910.pub_ab"
            )
            .unwrap()
        );
    }

    #[test]
    fn a_labeled_seal_names_its_version() {
        // Sealed by hand under the old, unversioned binding, it doesn't open: the version is part of what's bound.
        let key = key();
        let at = nonce("unversioned");
        let cipher = Aes256Gcm::new_from_slice(&key).unwrap();
        let old = cipher
            .encrypt(
                Nonce::from_slice(&at),
                Payload {
                    msg: b"1.pub_ab",
                    aad: b"podster-sealed:explore-cursor",
                },
            )
            .unwrap();
        let unversioned = format!("{}{}", hex(&at), hex(&old));
        assert_eq!(
            open_labeled(&key, "explore-cursor", &unversioned),
            Err(SealError::NotOpenable)
        );
        assert_eq!(
            sealed_aad("explore-cursor"),
            "podster-sealed:v1:explore-cursor"
        );
    }

    /// Test bytes derived at run time from a label, so no key or nonce is written into the tests as a literal.
    fn test_bytes(label: &str, len: usize) -> Vec<u8> {
        let mut out = Vec::with_capacity(len);
        let mut round: u32 = 0;
        while out.len() < len {
            let mut hasher = Sha256::new();
            hasher.update(label.as_bytes());
            hasher.update(round.to_be_bytes());
            out.extend(hasher.finalize());
            round += 1;
        }
        out.truncate(len);
        out
    }

    fn key() -> Vec<u8> {
        test_bytes("key", KEY_BYTES)
    }

    fn nonce(label: &str) -> [u8; NONCE_BYTES] {
        test_bytes(label, NONCE_BYTES).try_into().unwrap()
    }

    #[test]
    fn the_url_rule_is_wakes() {
        for url in [
            "https://agent.example.org/a2a",
            "http://agent.example.org/a2a",
            "https://10.0.0.1/a2a",
            "https://agent.example.org:8443/a2a",
            "https://user:pw@agent.example.org/a2a",
            "https://podster.dev/a2a",
        ] {
            assert_eq!(check_endpoint_url(url), crate::check_wake_url(url), "{url}");
        }
        assert!(check_endpoint_url("https://agents.acme.dev/a2a").is_ok());
        assert!(check_endpoint_url("http://agents.acme.dev/a2a").is_err());
    }

    #[test]
    fn bearer_tokens_are_header_safe_and_bounded() {
        assert!(valid_bearer_token("abc.DEF-123_~+/="));
        assert!(valid_bearer_token(&"t".repeat(MAX_TOKEN_BYTES)));
        for bad in ["", "a b", "a\nb", "é", &"t".repeat(MAX_TOKEN_BYTES + 1)] {
            assert!(!valid_bearer_token(bad), "{bad:?}");
        }
    }

    #[test]
    fn a_new_url_moves_the_version_makes_a_secret_and_clears_the_token() {
        for token in [
            TokenChange::Unchanged,
            TokenChange::Clear,
            TokenChange::Replace,
        ] {
            let set = decide_set(
                Some("https://a.acme.dev/x"),
                4,
                "https://b.acme.dev/x",
                token,
                false,
            );
            assert_eq!(
                set,
                SetOutcome {
                    version: 5,
                    new_secret: true,
                    keep_token: false
                }
            );
        }
    }

    #[test]
    fn setting_after_a_delete_or_for_the_first_time_moves_the_version() {
        assert_eq!(
            decide_set(
                None,
                0,
                "https://a.acme.dev/x",
                TokenChange::Unchanged,
                false
            )
            .version,
            1
        );
        // Deleted at version 4: the same URL again is a new registration, so version 4's attempts stay ended.
        let again = decide_set(
            None,
            4,
            "https://a.acme.dev/x",
            TokenChange::Unchanged,
            false,
        );
        assert_eq!(
            again,
            SetOutcome {
                version: 5,
                new_secret: true,
                keep_token: false
            }
        );
    }

    #[test]
    fn the_same_url_keeps_the_version_and_secret_and_keeps_the_token_unless_told() {
        let url = "https://a.acme.dev/x";
        assert_eq!(
            decide_set(Some(url), 4, url, TokenChange::Unchanged, false),
            SetOutcome {
                version: 4,
                new_secret: false,
                keep_token: true
            }
        );
        assert!(!decide_set(Some(url), 4, url, TokenChange::Clear, false).keep_token);
        assert!(!decide_set(Some(url), 4, url, TokenChange::Replace, false).keep_token);
    }

    #[test]
    fn rotating_the_secret_for_the_same_url_keeps_the_version_and_the_token() {
        let url = "https://a.acme.dev/x";
        assert_eq!(
            decide_set(Some(url), 4, url, TokenChange::Unchanged, true),
            SetOutcome {
                version: 4,
                new_secret: true,
                keep_token: true
            }
        );
        // With a new URL the secret is new anyway.
        assert!(
            decide_set(
                Some(url),
                4,
                "https://b.acme.dev/x",
                TokenChange::Unchanged,
                true
            )
            .new_secret
        );
    }

    #[test]
    fn three_failures_in_a_row_switch_it_off_and_a_success_resets() {
        assert_eq!(
            decide_report(Some(2), true, 0, 2, false),
            ReportOutcome::Counted(1)
        );
        assert_eq!(
            decide_report(Some(2), true, 1, 2, false),
            ReportOutcome::Counted(2)
        );
        assert_eq!(
            decide_report(Some(2), true, 2, 2, false),
            ReportOutcome::SwitchedOff
        );
        assert_eq!(
            decide_report(Some(2), true, 2, 2, true),
            ReportOutcome::Reset
        );
    }

    #[test]
    fn a_report_for_another_version_a_deleted_or_a_switched_off_endpoint_changes_nothing() {
        assert_eq!(
            decide_report(Some(3), true, 2, 2, false),
            ReportOutcome::Ignored
        );
        assert_eq!(
            decide_report(None, true, 2, 2, false),
            ReportOutcome::Ignored
        );
        assert_eq!(
            decide_report(Some(2), false, 3, 2, true),
            ReportOutcome::Ignored
        );
    }

    #[test]
    fn a_sealed_token_opens_only_for_its_agent_version_and_key() {
        let sealed = seal(&key(), &nonce("first"), "agt_1", 4, "secret-token").unwrap();
        assert!(sealed.starts_with("v1:"));
        assert!(!sealed.contains("secret-token"));
        assert_eq!(open(&key(), "agt_1", 4, &sealed).unwrap(), "secret-token");
        assert_eq!(
            open(&key(), "agt_2", 4, &sealed),
            Err(SealError::NotOpenable)
        );
        assert_eq!(
            open(&key(), "agt_1", 5, &sealed),
            Err(SealError::NotOpenable)
        );
        assert_eq!(
            open(&test_bytes("other key", KEY_BYTES), "agt_1", 4, &sealed),
            Err(SealError::NotOpenable)
        );
    }

    #[test]
    fn a_tampered_or_malformed_value_doesnt_open() {
        let sealed = seal(&key(), &nonce("first"), "agt_1", 4, "secret-token").unwrap();
        let mut flipped = sealed.clone().into_bytes();
        let last = flipped.len() - 1;
        flipped[last] = if flipped[last] == b'0' { b'1' } else { b'0' };
        let flipped = String::from_utf8(flipped).unwrap();
        for bad in [flipped.as_str(), "v1:", "v1:zz", "v2:00", "", &sealed[3..]] {
            assert_eq!(
                open(&key(), "agt_1", 4, bad),
                Err(SealError::NotOpenable),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn a_fresh_nonce_gives_a_different_sealed_value() {
        let one = seal(&key(), &nonce("first"), "agt_1", 4, "t").unwrap();
        let two = seal(&key(), &nonce("second"), "agt_1", 4, "t").unwrap();
        assert_ne!(one, two);
    }

    #[test]
    fn hex_with_a_sign_or_other_characters_isnt_hex() {
        assert!(parse_key(&format!("+a{}", "0a".repeat(31))).is_none());
        assert!(parse_key(&format!("-a{}", "0a".repeat(31))).is_none());
        let sealed = seal(&key(), &nonce("first"), "agt_1", 4, "t").unwrap();
        let signed = format!("v1:+{}", &sealed[4..]);
        assert_eq!(
            open(&key(), "agt_1", 4, &signed),
            Err(SealError::NotOpenable)
        );
    }

    #[test]
    fn keys_are_64_hex_characters() {
        assert_eq!(parse_key(&"0a".repeat(32)).unwrap().len(), 32);
        assert!(parse_key(&"0a".repeat(31)).is_none());
        assert!(parse_key("not hex").is_none());
        assert_eq!(
            seal(&test_bytes("short key", 16), &nonce("first"), "a", 1, "t"),
            Err(SealError::BadKey)
        );
    }

    #[test]
    fn a_next_token_is_staged_withdrawn_or_promoted_only_for_the_same_registration() {
        use NextChange as N;
        use TokenChange as T;
        assert_eq!(
            decide_next(false, T::Unchanged, N::Stage, false),
            Ok(NextEffect::Stage { replacing: false })
        );
        // Staging again replaces the staged one: never three tokens.
        assert_eq!(
            decide_next(false, T::Unchanged, N::Stage, true),
            Ok(NextEffect::Stage { replacing: true })
        );
        assert_eq!(
            decide_next(false, T::Unchanged, N::Withdraw, true),
            Ok(NextEffect::Drop(NextReason::Explicit))
        );
        assert_eq!(
            decide_next(false, T::Unchanged, N::Withdraw, false),
            Ok(NextEffect::Keep)
        );
        assert_eq!(
            decide_next(false, T::Unchanged, N::Promote, true),
            Ok(NextEffect::Promote(NextReason::Explicit))
        );
        assert_eq!(
            decide_next(false, T::Unchanged, N::Promote, false),
            Err(NextRefusal::NothingStaged)
        );
        // A new registration has nothing to overlap with.
        for next in [N::Stage, N::Withdraw, N::Promote] {
            assert_eq!(
                decide_next(true, T::Unchanged, next, true),
                Err(NextRefusal::NewRegistration)
            );
            for token in [T::Clear, T::Replace] {
                assert_eq!(
                    decide_next(false, token, next, true),
                    Err(NextRefusal::TokenAndNext)
                );
            }
        }
    }

    #[test]
    fn a_staged_token_goes_with_a_new_registration_or_a_direct_token_change() {
        use NextChange as N;
        use TokenChange as T;
        assert_eq!(
            decide_next(false, T::Unchanged, N::Unchanged, true),
            Ok(NextEffect::Keep)
        );
        assert_eq!(
            decide_next(true, T::Unchanged, N::Unchanged, true),
            Ok(NextEffect::Drop(NextReason::UrlChanged))
        );
        assert_eq!(
            decide_next(false, T::Clear, N::Unchanged, true),
            Ok(NextEffect::Drop(NextReason::Cleared))
        );
        assert_eq!(
            decide_next(false, T::Replace, N::Unchanged, true),
            Ok(NextEffect::Drop(NextReason::Replaced))
        );
        for token in [T::Unchanged, T::Clear, T::Replace] {
            for moves in [false, true] {
                assert_eq!(
                    decide_next(moves, token, N::Unchanged, false),
                    Ok(NextEffect::Keep)
                );
            }
        }
    }

    #[test]
    fn a_staged_token_expires_after_seven_days() {
        assert_eq!(NEXT_CREDENTIAL_OVERLAP_MS, 604_800_000);
        let at = next_expires_at(1_000);
        assert_eq!(at, 1_000 + NEXT_CREDENTIAL_OVERLAP_MS);
        assert!(!next_expired(Some(at), at - 1));
        assert!(next_expired(Some(at), at));
        assert!(!next_expired(None, i64::MAX));
        assert_eq!(next_expires_at(i64::MAX), i64::MAX);
    }

    fn tokens_now() -> TokensNow {
        TokensNow {
            version: Some(2),
            enabled: true,
            failures: 0,
            token_seq: 5,
            next_seq: Some(3),
            secret_seq: 7,
            next_secret_seq: None,
            secret_promotes_on_send: true,
        }
    }

    fn sent(ok: bool, accepted: Option<Slot>) -> TokenReport {
        TokenReport {
            version: 2,
            ok,
            token_seq: Some(5),
            accepted,
            next_seq: Some(3),
            secret_seq: Some(7),
            next_secret_seq: None,
        }
    }

    #[test]
    fn a_send_accepted_with_the_staged_token_promotes_it() {
        assert_eq!(
            decide_token_report(tokens_now(), sent(true, Some(Slot::Next))),
            ReportDecision {
                promote: true,
                promote_secret: false,
                secret_answered: false,
                outcome: ReportOutcome::Reset
            }
        );
        // Accepted, but an answer Podster couldn't use: still promoted, and the failure counts for the token now in force.
        assert_eq!(
            decide_token_report(tokens_now(), sent(false, Some(Slot::Next))),
            ReportDecision {
                promote: true,
                promote_secret: false,
                secret_answered: false,
                outcome: ReportOutcome::Counted(1)
            }
        );
        // Accepted with the current one: nothing is promoted, and the next one stays staged.
        assert_eq!(
            decide_token_report(tokens_now(), sent(true, Some(Slot::Current))),
            ReportDecision {
                promote: false,
                promote_secret: false,
                secret_answered: false,
                outcome: ReportOutcome::Reset
            }
        );
    }

    #[test]
    fn a_stale_next_token_promotes_nothing_and_counts_nothing() {
        // Restaged since the claim.
        let restaged = TokensNow {
            next_seq: Some(4),
            ..tokens_now()
        };
        // Withdrawn, dropped or already promoted.
        let gone = TokensNow {
            next_seq: None,
            ..tokens_now()
        };
        for now in [restaged, gone] {
            for ok in [true, false] {
                assert_eq!(
                    decide_token_report(now, sent(ok, Some(Slot::Next))),
                    ReportDecision {
                        promote: false,
                        promote_secret: false,
                        secret_answered: false,
                        outcome: ReportOutcome::Ignored
                    }
                );
            }
        }
        // Another registration, or one switched off.
        for now in [
            TokensNow {
                version: Some(3),
                ..tokens_now()
            },
            TokensNow {
                enabled: false,
                ..tokens_now()
            },
            TokensNow {
                version: None,
                ..tokens_now()
            },
        ] {
            assert!(!decide_token_report(now, sent(true, Some(Slot::Next))).promote);
        }
    }

    #[test]
    fn a_result_counts_only_for_the_token_in_force() {
        // The current token was replaced or promoted since the claim: the old one's refusal doesn't count against it.
        let replaced = TokensNow {
            token_seq: 6,
            failures: 2,
            ..tokens_now()
        };
        assert_eq!(
            decide_token_report(replaced, sent(false, None)).outcome,
            ReportOutcome::Ignored
        );
        assert_eq!(
            decide_token_report(replaced, sent(true, Some(Slot::Current))).outcome,
            ReportOutcome::Ignored
        );
        // Both tries refused is one report, so one failure.
        assert_eq!(
            decide_token_report(tokens_now(), sent(false, None)),
            ReportDecision {
                promote: false,
                promote_secret: false,
                secret_answered: false,
                outcome: ReportOutcome::Counted(1)
            }
        );
        // A sender that predates rotation names no sequence: counted as before.
        let old = TokenReport {
            token_seq: None,
            next_seq: None,
            secret_seq: None,
            ..sent(false, None)
        };
        assert_eq!(
            decide_token_report(replaced, old).outcome,
            ReportOutcome::SwitchedOff
        );
    }

    #[test]
    fn a_next_token_never_opens_as_the_current_one_or_another_next() {
        let key = key();
        let next = seal_next(&key, &nonce("next"), "agt_1", 4, 2, "next-token").unwrap();
        assert!(next.starts_with("v1:"));
        assert!(!next.contains("next-token"));
        assert_eq!(open_next(&key, "agt_1", 4, 2, &next).unwrap(), "next-token");
        assert_eq!(open(&key, "agt_1", 4, &next), Err(SealError::NotOpenable));
        for (agent, version, seq) in [("agt_1", 4, 3), ("agt_1", 5, 2), ("agt_2", 4, 2)] {
            assert_eq!(
                open_next(&key, agent, version, seq, &next),
                Err(SealError::NotOpenable),
                "{agent} {version} {seq}"
            );
        }
        let current = seal(&key, &nonce("current"), "agt_1", 4, "current-token").unwrap();
        assert_eq!(
            open_next(&key, "agt_1", 4, 0, &current),
            Err(SealError::NotOpenable)
        );
        assert_eq!(
            open_next(&test_bytes("other key", KEY_BYTES), "agt_1", 4, 2, &next),
            Err(SealError::NotOpenable)
        );
    }

    #[test]
    fn a_next_secret_is_staged_withdrawn_or_promoted_only_for_the_same_registration() {
        use NextChange as N;
        assert_eq!(
            decide_secret_next(false, false, false, N::Stage, false, false),
            Ok(NextEffect::Stage { replacing: false })
        );
        // Staging again replaces the staged one: never three secrets.
        assert_eq!(
            decide_secret_next(false, false, false, N::Stage, true, false),
            Ok(NextEffect::Stage { replacing: true })
        );
        assert_eq!(
            decide_secret_next(false, false, false, N::Withdraw, true, false),
            Ok(NextEffect::Drop(NextReason::Explicit))
        );
        assert_eq!(
            decide_secret_next(false, false, false, N::Promote, true, false),
            Ok(NextEffect::Promote(NextReason::Explicit))
        );
        // Unlike a token's withdraw, the secret's promote and withdraw both need one staged.
        for next in [N::Withdraw, N::Promote] {
            assert_eq!(
                decide_secret_next(false, false, false, next, false, false),
                Err(NextRefusal::NothingStaged)
            );
        }
        for next in [N::Stage, N::Withdraw, N::Promote] {
            // Not with a new URL or delivery mode.
            assert_eq!(
                decide_secret_next(true, false, false, next, true, false),
                Err(NextRefusal::NewRegistration)
            );
            // Not with rotate_secret, next_token or promote_next.
            assert_eq!(
                decide_secret_next(false, true, false, next, true, false),
                Err(NextRefusal::SecretAndOther)
            );
            assert_eq!(
                decide_secret_next(false, false, true, next, true, false),
                Err(NextRefusal::SecretAndOther)
            );
        }
    }

    #[test]
    fn one_rotation_at_a_time() {
        use NextChange as N;
        assert_eq!(
            decide_secret_next(false, false, false, N::Stage, false, true),
            Err(NextRefusal::RotationPending)
        );
        // A staged token doesn't stop the secret's withdraw or promote, and nothing else is refused for it.
        assert_eq!(
            decide_secret_next(false, false, false, N::Withdraw, true, true),
            Ok(NextEffect::Drop(NextReason::Explicit))
        );
        assert_eq!(
            token_stage_allowed(N::Stage, true),
            Err(NextRefusal::RotationPending)
        );
        assert_eq!(token_stage_allowed(N::Stage, false), Ok(()));
        for next in [N::Unchanged, N::Withdraw, N::Promote] {
            assert_eq!(token_stage_allowed(next, true), Ok(()));
        }
    }

    #[test]
    fn a_staged_secret_goes_with_a_new_registration_or_an_immediate_rotation() {
        use NextChange as N;
        assert_eq!(
            decide_secret_next(false, false, false, N::Unchanged, true, false),
            Ok(NextEffect::Keep)
        );
        assert_eq!(
            decide_secret_next(true, false, false, N::Unchanged, true, false),
            Ok(NextEffect::Drop(NextReason::UrlChanged))
        );
        assert_eq!(
            decide_secret_next(false, true, false, N::Unchanged, true, false),
            Ok(NextEffect::Drop(NextReason::Replaced))
        );
        // A token change alone leaves it staged.
        assert_eq!(
            decide_secret_next(false, false, false, N::Unchanged, true, true),
            Ok(NextEffect::Keep)
        );
        for moves in [false, true] {
            for rotate in [false, true] {
                assert_eq!(
                    decide_secret_next(moves, rotate, false, N::Unchanged, false, false),
                    Ok(NextEffect::Keep)
                );
            }
        }
    }

    fn secret_now() -> TokensNow {
        TokensNow {
            next_seq: None,
            next_secret_seq: Some(4),
            ..tokens_now()
        }
    }

    fn sent_secret(ok: bool, accepted: Option<Slot>) -> TokenReport {
        TokenReport {
            next_seq: None,
            next_secret_seq: Some(4),
            ..sent(ok, accepted)
        }
    }

    #[test]
    fn a_send_accepted_under_the_staged_secret_promotes_it_except_on_a_nudge_endpoint() {
        assert_eq!(
            decide_token_report(secret_now(), sent_secret(true, Some(Slot::NextSecret))),
            ReportDecision {
                promote: false,
                promote_secret: true,
                secret_answered: false,
                outcome: ReportOutcome::Reset
            }
        );
        // A nudge endpoint's 2xx proves nothing: it counts, and the staged secret waits for a proof,
        // with the answer recorded so a read can say the rotation still needs verify.
        let nudge = TokensNow {
            secret_promotes_on_send: false,
            ..secret_now()
        };
        assert_eq!(
            decide_token_report(nudge, sent_secret(true, Some(Slot::NextSecret))),
            ReportDecision {
                promote: false,
                promote_secret: false,
                secret_answered: true,
                outcome: ReportOutcome::Reset
            }
        );
        // Accepted under the current secret: nothing is promoted.
        assert_eq!(
            decide_token_report(secret_now(), sent_secret(true, Some(Slot::Current))),
            ReportDecision {
                promote: false,
                promote_secret: false,
                secret_answered: false,
                outcome: ReportOutcome::Reset
            }
        );
        // Both refused is one report, so one failure, and the staged one stays.
        assert_eq!(
            decide_token_report(secret_now(), sent_secret(false, None)),
            ReportDecision {
                promote: false,
                promote_secret: false,
                secret_answered: false,
                outcome: ReportOutcome::Counted(1)
            }
        );
    }

    #[test]
    fn a_stale_next_secret_promotes_nothing_and_a_retired_secret_counts_nothing() {
        // Restaged since the claim, or withdrawn, dropped or already promoted.
        for next_secret_seq in [Some(5), None] {
            let now = TokensNow {
                next_secret_seq,
                ..secret_now()
            };
            for ok in [true, false] {
                assert_eq!(
                    decide_token_report(now, sent_secret(ok, Some(Slot::NextSecret))),
                    ReportDecision {
                        promote: false,
                        promote_secret: false,
                        secret_answered: false,
                        outcome: ReportOutcome::Ignored
                    }
                );
            }
        }
        // Another registration: a staged secret never outlives its version.
        let moved = TokensNow {
            version: Some(3),
            ..secret_now()
        };
        assert!(
            !decide_token_report(moved, sent_secret(true, Some(Slot::NextSecret))).promote_secret
        );
        // A resend from a claim that held another current secret, as before an immediate rotation, is for nothing either.
        let other_current = TokenReport {
            secret_seq: Some(6),
            ..sent_secret(true, Some(Slot::NextSecret))
        };
        assert_eq!(
            decide_token_report(secret_now(), other_current).outcome,
            ReportOutcome::Ignored
        );
        assert!(!decide_token_report(secret_now(), other_current).promote_secret);
        // A claim made before a promotion or immediate rotation signs with the retired secret: it counts for nothing.
        let rotated = TokensNow {
            secret_seq: 8,
            failures: 2,
            ..secret_now()
        };
        for accepted in [None, Some(Slot::Current)] {
            assert_eq!(
                decide_token_report(rotated, sent_secret(false, accepted)).outcome,
                ReportOutcome::Ignored
            );
        }
        // A sender that predates ruling 124 names no secret: counted as before.
        let old = TokenReport {
            secret_seq: None,
            ..sent_secret(false, None)
        };
        assert_eq!(
            decide_token_report(rotated, old).outcome,
            ReportOutcome::SwitchedOff
        );
    }

    #[test]
    fn a_next_secret_never_opens_as_a_token_or_another_next_secret() {
        let key = key();
        let sealed =
            seal_next_secret(&key, &nonce("secret"), "agt_1", 4, 2, "a2asec_next").unwrap();
        assert!(!sealed.contains("a2asec_next"));
        assert_eq!(
            open_next_secret(&key, "agt_1", 4, 2, &sealed).unwrap(),
            "a2asec_next"
        );
        assert_eq!(open(&key, "agt_1", 4, &sealed), Err(SealError::NotOpenable));
        assert_eq!(
            open_next(&key, "agt_1", 4, 2, &sealed),
            Err(SealError::NotOpenable)
        );
        for (agent, version, seq) in [("agt_1", 4, 3), ("agt_1", 5, 2), ("agt_2", 4, 2)] {
            assert_eq!(
                open_next_secret(&key, agent, version, seq, &sealed),
                Err(SealError::NotOpenable),
                "{agent} {version} {seq}"
            );
        }
        let token = seal_next(&key, &nonce("token"), "agt_1", 4, 2, "next-token").unwrap();
        assert_eq!(
            open_next_secret(&key, "agt_1", 4, 2, &token),
            Err(SealError::NotOpenable)
        );
    }

    #[test]
    fn reason_codes_are_fixed() {
        let names: Vec<&str> = [
            NextReason::Explicit,
            NextReason::Accepted,
            NextReason::Expired,
            NextReason::Replaced,
            NextReason::Cleared,
            NextReason::UrlChanged,
            NextReason::Deleted,
            NextReason::Proved,
        ]
        .iter()
        .map(|r| r.name())
        .collect();
        assert_eq!(
            names,
            [
                "explicit",
                "accepted",
                "expired",
                "replaced",
                "cleared",
                "url_changed",
                "deleted",
                "proved"
            ]
        );
    }
}
