//! An app's environment variables, **stage 1: plain variables only** (`docs/spec/APP-ENV.md`, decision 277). Pure: the
//! names a variable may have, the limits on a room's set, what a change does to it, what each environment's script is
//! given at upload, the record a release keeps of what it was given, and the approval's check of the set's version.
//!
//! **What a variable is.** A name and a value that an app's code reads at run time as a Worker binding on `env`, written
//! by Podster into the script's metadata at upload as a `plain_text` binding beside `STORE`, and never into a file.
//! Values are set by the room's owner and human admins in Podster, never by an agent and never from a repository
//! (decision 220 stands: `vars` and `secrets` in a manifest are still refused, `crate::app_code::CONFIG_KEYS`).
//!
//! **Values bind at release time, never live** (the design's section 5). The room's set has a version that rises on
//! every add, change and remove; a release records the version it was asked under, its approval names it, and the
//! recheck on every pass fails the release `release_env_changed` once the version moves ([`crate::release::recheck`]).
//! So what was approved is what is uploaded.
//!
//! **Previews** (section 6) get the same value or a value of their own, per variable ([`PreviewMode`]).
//!
//! **Secrets are the next slice.** [`EnvKind`] names only `plain`; a request for a secret is refused
//! [`EnvRefusal::SecretsNotAvailable`] until the secret slice adds its sealing key, `secret_text` bindings and its own
//! preview modes. The seams are marked where they go: [`EnvKind`], [`bindings_for`] and [`value_hash`].
//!
//! **Codes.** A refusal of a change reaches a caller as `error.code` (`setAppEnvVar`, `removeAppEnvVar`,
//! `approveRelease`), so those are marked `errors`.
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};

use crate::preview::Environment;

/// The most variables an app may have. The architect's, reviewable.
pub const MAX_VARIABLES: usize = 32;
/// The longest value, live or preview, in bytes of UTF-8.
pub const MAX_VALUE_BYTES: usize = 4 * 1024;
/// The most bytes every value together may hold, live and preview values both.
pub const MAX_TOTAL_BYTES: usize = 64 * 1024;
/// The most changes a room may make to its set in a rolling hour.
pub const MAX_CHANGES_PER_HOUR: usize = 60;
/// The rolling window [`MAX_CHANGES_PER_HOUR`] counts in.
pub const CHANGE_WINDOW_MS: i64 = 60 * 60 * 1000;
/// The longest name: a letter and up to 63 more.
pub const MAX_NAME_LEN: usize = 64;
/// Names no variable may have: `STORE` is the app's store (`crate::app_code::STORE_BINDING_NAME`), and `ASSETS` the
/// platform's usual assets binding.
pub const RESERVED_NAMES: [&str; 2] = ["STORE", "ASSETS"];
/// Prefixes no name may start with: room for Podster's own later bindings and the platform's.
pub const RESERVED_PREFIXES: [&str; 5] = ["PODSTER_", "CF_", "CLOUDFLARE_", "WORKERS_", "__"];
/// The binding type a plain variable is written as.
pub const PLAIN_TEXT_BINDING_TYPE: &str = "plain_text";

/// What kind of variable it is. **Only `plain` in this slice;** the secret slice adds `Secret`, bound as `secret_text`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EnvKind {
    Plain,
}

impl EnvKind {
    pub fn name(self) -> &'static str {
        match self {
            EnvKind::Plain => "plain",
        }
    }

    /// The kind a request names. `secret` is [`EnvRefusal::SecretsNotAvailable`] until the secret slice; anything else
    /// is [`EnvRefusal::InvalidArgument`].
    pub fn parse(value: &str) -> Result<EnvKind, EnvRefusal> {
        match value {
            "plain" => Ok(EnvKind::Plain),
            "secret" => Err(EnvRefusal::SecretsNotAvailable),
            _ => Err(EnvRefusal::InvalidArgument),
        }
    }
}

/// What a preview's script is given for a plain variable (the design's section 6).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PreviewMode<'a> {
    /// The live value. The default.
    Same,
    /// A value of the preview's own.
    Different(&'a str),
}

impl PreviewMode<'_> {
    pub fn name(&self) -> &'static str {
        match self {
            PreviewMode::Same => "same",
            PreviewMode::Different(_) => "different",
        }
    }

    fn bytes(&self) -> usize {
        match self {
            PreviewMode::Same => 0,
            PreviewMode::Different(value) => value.len(),
        }
    }
}

/// One variable as the room stores it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Variable<'a> {
    pub name: &'a str,
    pub kind: EnvKind,
    pub value: &'a str,
    pub preview: PreviewMode<'a>,
}

impl Variable<'_> {
    fn bytes(&self) -> usize {
        self.value.len() + self.preview.bytes()
    }
}

/// A change a person asks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Change<'a> {
    /// Add a variable, or replace the one of that name whole.
    Set(Variable<'a>),
    /// Remove the variable of this name.
    Remove(&'a str),
}

/// What a change does to the set.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Added,
    Changed,
    /// Exactly what is stored already: nothing is written, the version doesn't move, and no change is counted.
    Unchanged,
    Removed,
}

/// Why a change is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EnvRefusal {
    /// `env_name_invalid`: not `^[A-Z][A-Z0-9_]{0,63}$`.
    NameInvalid,
    /// `env_name_reserved`: `STORE`, `ASSETS`, or a reserved prefix.
    NameReserved,
    /// `env_value_too_large`: a value over [`MAX_VALUE_BYTES`].
    ValueTooLarge,
    /// `env_limit`: a 33rd variable, or every value together over [`MAX_TOTAL_BYTES`].
    Limit,
    /// `env_rate_limited`: [`MAX_CHANGES_PER_HOUR`] changes in the rolling hour already.
    RateLimited,
    /// `version_conflict`: the set's version isn't the one the caller read.
    VersionConflict,
    /// `not_found`: removing a variable the room doesn't have.
    NotFound,
    /// `env_secrets_not_available`: a secret, before the secret slice.
    SecretsNotAvailable,
    /// `invalid_argument`: a value holding NUL, a kind or preview mode that isn't one, a different preview value missing.
    InvalidArgument,
}

impl EnvRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            EnvRefusal::NameInvalid => "env_name_invalid",
            EnvRefusal::NameReserved => "env_name_reserved",
            EnvRefusal::ValueTooLarge => "env_value_too_large",
            EnvRefusal::Limit => "env_limit",
            EnvRefusal::RateLimited => "env_rate_limited",
            EnvRefusal::VersionConflict => "version_conflict",
            EnvRefusal::NotFound => "not_found",
            EnvRefusal::SecretsNotAvailable => "env_secrets_not_available",
            EnvRefusal::InvalidArgument => "invalid_argument",
        }
    }

    /// The HTTP status the code is answered with.
    pub fn status(self) -> u16 {
        match self {
            EnvRefusal::NameInvalid
            | EnvRefusal::NameReserved
            | EnvRefusal::ValueTooLarge
            | EnvRefusal::InvalidArgument => 400,
            EnvRefusal::NotFound => 404,
            EnvRefusal::RateLimited => 429,
            EnvRefusal::Limit | EnvRefusal::VersionConflict | EnvRefusal::SecretsNotAvailable => {
                409
            }
        }
    }
}

/// Whether a name is of the form: an upper-case letter, then up to 63 upper-case letters, digits and `_`.
pub fn name_form(name: &str) -> bool {
    let bytes = name.as_bytes();
    bytes.len() <= MAX_NAME_LEN
        && bytes.first().is_some_and(u8::is_ascii_uppercase)
        && bytes
            .iter()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || *b == b'_')
}

/// Whether a name of the form is reserved.
pub fn name_reserved(name: &str) -> bool {
    RESERVED_NAMES.contains(&name) || RESERVED_PREFIXES.iter().any(|p| name.starts_with(p))
}

/// A name a variable may have: of the form, and not reserved.
pub fn check_name(name: &str) -> Result<(), EnvRefusal> {
    if !name_form(name) {
        return Err(EnvRefusal::NameInvalid);
    }
    if name_reserved(name) {
        return Err(EnvRefusal::NameReserved);
    }
    Ok(())
}

/// A value a variable may hold: no NUL, and at most [`MAX_VALUE_BYTES`].
pub fn check_value(value: &str) -> Result<(), EnvRefusal> {
    if value.contains('\0') {
        return Err(EnvRefusal::InvalidArgument);
    }
    if value.len() > MAX_VALUE_BYTES {
        return Err(EnvRefusal::ValueTooLarge);
    }
    Ok(())
}

/// How many changes in `changed_at` count in the rolling hour at `now`.
fn changes_this_hour(changed_at: &[i64], now: i64) -> usize {
    let since = now.saturating_sub(CHANGE_WINDOW_MS);
    changed_at.iter().filter(|at| **at > since).count()
}

/// **What a change does,** from the set as stored, its version now, the version the caller read and when the room's
/// changes in the last hour were made. In this order, the first that applies being the answer: the name's form, then
/// whether it is reserved (a removal of a reserved name is `not_found`, since none can exist); each value; the version;
/// whether a removal names a variable; then, for a change that would write, the count, the total and the hour's changes.
/// Asking for exactly what is stored is [`Outcome::Unchanged`], which writes nothing and isn't counted.
pub fn app_env_change(
    stored: &[Variable<'_>],
    version_now: u64,
    expected_version: u64,
    changed_at: &[i64],
    now: i64,
    change: &Change<'_>,
) -> Result<Outcome, EnvRefusal> {
    let name = match change {
        Change::Set(variable) => variable.name,
        Change::Remove(name) => *name,
    };
    if !name_form(name) {
        return Err(EnvRefusal::NameInvalid);
    }
    if let Change::Set(variable) = change {
        if name_reserved(name) {
            return Err(EnvRefusal::NameReserved);
        }
        check_value(variable.value)?;
        if let PreviewMode::Different(value) = variable.preview {
            check_value(value)?;
        }
    }
    if expected_version != version_now {
        return Err(EnvRefusal::VersionConflict);
    }
    let existing = stored.iter().find(|v| v.name == name);
    let outcome = match (change, existing) {
        (Change::Remove(_), None) => return Err(EnvRefusal::NotFound),
        (Change::Remove(_), Some(_)) => Outcome::Removed,
        (Change::Set(variable), Some(found)) if found == variable => Outcome::Unchanged,
        (Change::Set(_), Some(_)) => Outcome::Changed,
        (Change::Set(_), None) => Outcome::Added,
    };
    if outcome == Outcome::Unchanged {
        return Ok(outcome);
    }
    if let Change::Set(variable) = change {
        if outcome == Outcome::Added && stored.len() >= MAX_VARIABLES {
            return Err(EnvRefusal::Limit);
        }
        let others: usize = stored
            .iter()
            .filter(|v| v.name != variable.name)
            .map(Variable::bytes)
            .sum();
        if others + variable.bytes() > MAX_TOTAL_BYTES {
            return Err(EnvRefusal::Limit);
        }
    }
    if changes_this_hour(changed_at, now) >= MAX_CHANGES_PER_HOUR {
        return Err(EnvRefusal::RateLimited);
    }
    Ok(outcome)
}

/// One binding a script is given: a name and its text, for the environment the script is uploaded to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EnvBinding<'a> {
    pub name: &'a str,
    pub text: &'a str,
}

/// **What a script of `environment` is given,** from the room's set: every plain variable, with its live value for
/// production, and for a preview its own value or the live one, by its [`PreviewMode`]. Sorted by name, so the same
/// set writes the same metadata. *The secret slice adds its own function, given preview rows only, so a production
/// secret can't reach a preview by a type mix-up (the design's section 6).*
pub fn bindings_for<'a>(
    variables: &[Variable<'a>],
    environment: Environment,
) -> Vec<EnvBinding<'a>> {
    let mut bindings: Vec<EnvBinding<'a>> = variables
        .iter()
        .map(|v| EnvBinding {
            name: v.name,
            text: match (environment, v.preview) {
                (Environment::Preview, PreviewMode::Different(value)) => value,
                _ => v.value,
            },
        })
        .collect();
    bindings.sort_by(|a, b| a.name.cmp(b.name));
    bindings
}

/// A string as JSON writes it, quoted, with `"`, `\` and every control character escaped.
pub fn json_string(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 || c == '\u{2028}' || c == '\u{2029}' => {
                out.push_str(&format!("\\u{:04x}", c as u32))
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// The `plain_text` entries of a script's `bindings`, each `{"type":"plain_text","name":…,"text":…}`, joined by
/// commas with no brackets. `None`, and nothing is sent, unless every name is one a variable may have, no name is
/// given twice, every text is a value a variable may hold, there are at most [`MAX_VARIABLES`], and the texts together
/// are at most [`MAX_TOTAL_BYTES`], checked again here at upload whatever the room's rows say.
pub fn plain_entries_json(bindings: &[EnvBinding<'_>]) -> Option<String> {
    if bindings.len() > MAX_VARIABLES
        || bindings.iter().map(|b| b.text.len()).sum::<usize>() > MAX_TOTAL_BYTES
    {
        return None;
    }
    let mut names: Vec<&str> = Vec::with_capacity(bindings.len());
    let mut entries = Vec::with_capacity(bindings.len());
    for binding in bindings {
        if check_name(binding.name).is_err()
            || check_value(binding.text).is_err()
            || names.contains(&binding.name)
        {
            return None;
        }
        names.push(binding.name);
        entries.push(format!(
            r#"{{"type":"{PLAIN_TEXT_BINDING_TYPE}","name":"{}","text":{}}}"#,
            binding.name,
            json_string(binding.text)
        ));
    }
    Some(entries.join(","))
}

/// Before every [`value_hash`]'s text, so it can never be read as another hash's.
pub const VALUE_HASH_FORMAT: &str = "podster-app-env/1";

/// **What a release records of a plain value it was given,** for rule 3(b)'s check and the approval's diff: a SHA-256,
/// lower-case hexadecimal, over the format, the release's ID, the name and the value, each ended by NUL, which none
/// holds. **Before secrets** (the security review of PR 700, nit 2): this unkeyed hash is fine for plain values, which
/// the room's people read anyway, but the secret slice must switch it to an HMAC under a subkey of `APP_ENV_KEY` before
/// any secret is hashed, so a kept hash can never confirm a guessed low-entropy secret. Keyed by the release's ID so one release's record says nothing of another's, and kept only in the room's own
/// rows, never in a read. *The secret slice keys it with a subkey of its sealing key, as the design's rule 4 asks, so
/// a kept hash can't confirm a guessed secret.*
pub fn value_hash(release_id: &str, name: &str, value: &str) -> String {
    let text = format!("{VALUE_HASH_FORMAT}\0{release_id}\0{name}\0{value}\0");
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Before every [`fingerprint_digest`]'s text, so it can never be read as a [`value_hash`] or another hash's.
pub const FINGERPRINT_FORMAT: &str = "podster-app-env-fingerprint/1";

/// The length, in bytes, of the subkey a secret's fingerprint digest is keyed with.
pub const FINGERPRINT_KEY_BYTES: usize = 32;

/// **What a request's idempotency fingerprint keeps of one value** (the design's rule 4; APP-ENV.md "Before secrets",
/// item 1): never the value itself, only a digest over the format, the name and the value, each ended by NUL, as
/// lower-case hexadecimal. `kind` is the kind the request names, `None` for anything not a kind the room knows.
///
/// - **A plain value** gets an unkeyed SHA-256. The room's people read it anyway, and the whole fingerprint was already an
///   unkeyed hash of the body holding it.
/// - **Anything else** (a secret, once the secret slice adds it, or a kind the room doesn't know) gets an HMAC-SHA256
///   under `key`, a subkey of the sealing key, so a kept fingerprint can never confirm a guessed low-entropy value.
///   With no key it gets **no digest at all** (`None`): the value is left out, never hashed unkeyed. That is the design's
///   way before `APP_ENV_KEY` exists, when no secret can be set, so no record of one is ever kept; and after it, a
///   retry made while the key is missing can never match a record made under it, which answers
///   `idempotency_mismatch` rather than replay.
///
/// The match on the kind is exhaustive on purpose: a kind added later must say here which way it goes.
pub fn fingerprint_digest(
    kind: Option<EnvKind>,
    name: &str,
    value: &str,
    key: Option<&[u8; FINGERPRINT_KEY_BYTES]>,
) -> Option<String> {
    let text = format!("{FINGERPRINT_FORMAT}\0{name}\0{value}\0");
    let bytes: Vec<u8> = match kind {
        Some(EnvKind::Plain) => Sha256::digest(text.as_bytes()).to_vec(),
        // **A hard rule for the secret slice.** With no key this arm gives `None` for every value, so two sets of
        // different secrets under one name share a fingerprint, and a retry with another secret would replay the first
        // answer. That is safe only because no secret can be set without the key: the secret slice MUST refuse a secret
        // set before `command_checked` runs whenever the subkey is missing, and must never store one without it.
        None => {
            let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key?).ok()?;
            mac.update(text.as_bytes());
            mac.finalize().into_bytes().to_vec()
        }
    };
    Some(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// Whether a variable of this kind has its value given back in any answer, the stored replay of a change included
/// (APP-ENV.md "Before secrets", item 1). A plain value is; a secret, once the secret slice adds it, never is. Exhaustive
/// on purpose, so a kind added later must say.
pub fn value_answered(kind: EnvKind) -> bool {
    match kind {
        EnvKind::Plain => true,
    }
}

/// Why an approval's `env_version` is refused (the design's section 5).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ApprovalEnvRefusal {
    /// `invalid_argument` (400): the room has variables and the approval names no version.
    Missing,
    /// `release_env_changed` (409): the version named isn't the one the release was asked under.
    Changed,
}

impl ApprovalEnvRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            ApprovalEnvRefusal::Missing => "invalid_argument",
            ApprovalEnvRefusal::Changed => "release_env_changed",
        }
    }
}

/// The approval's check of the set's version: required while the room has any variable, and when sent, exactly the
/// version the release recorded. Whether the release's version is still the room's is the recheck's
/// (`release_env_changed` too), so a person approves exactly the set the dialog showed.
pub fn approval_env(
    recorded: u64,
    room_has_variables: bool,
    sent: Option<u64>,
) -> Result<(), ApprovalEnvRefusal> {
    match sent {
        None if room_has_variables => Err(ApprovalEnvRefusal::Missing),
        None => Ok(()),
        Some(version) if version == recorded => Ok(()),
        Some(_) => Err(ApprovalEnvRefusal::Changed),
    }
}

/// What differs between two sets of names with their values' fingerprints, for the approval dialog: names added,
/// changed and removed, each sorted. A fingerprint is anything that is equal exactly when the value is.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct EnvDiff {
    pub added: Vec<String>,
    pub changed: Vec<String>,
    pub removed: Vec<String>,
}

/// [`EnvDiff`] from `before` (what the live release was given) to `after` (what this release will be given).
pub fn env_diff(before: &[(&str, &str)], after: &[(&str, &str)]) -> EnvDiff {
    let mut diff = EnvDiff::default();
    for (name, print) in after {
        match before.iter().find(|(n, _)| n == name) {
            None => diff.added.push((*name).to_owned()),
            Some((_, was)) if was != print => diff.changed.push((*name).to_owned()),
            Some(_) => {}
        }
    }
    for (name, _) in before {
        if !after.iter().any(|(n, _)| n == name) {
            diff.removed.push((*name).to_owned());
        }
    }
    diff.added.sort();
    diff.changed.sort();
    diff.removed.sort();
    diff
}
