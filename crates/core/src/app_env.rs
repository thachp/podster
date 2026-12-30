//! An app's environment variables, **plain variables and secrets** (`docs/spec/APP-ENV.md`, decision 277). Pure: the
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
//! **Secrets** (section 4; the architect's ruling Q-B of 2026-12-30, option B1). A secret's value is sealed in the room
//! (`crate::app_env_seal`) and written only to a script's metadata at upload, as `secret_text` ([`secret_entries_json`]);
//! it is never answered ([`value_answered`]). Its preview gets a placeholder or its own value, never production's
//! ([`PreviewMode::Placeholder`], [`preview_secret_bindings`]). A release records a secret by its name, kind and the set's
//! version at its last write, never a hash of its value ([`secret_print`]), so nothing kept can confirm a guessed secret;
//! plain values stay recorded by the unkeyed [`value_hash`], so every comparison of what a release recorded works without
//! the key. A secret is refused [`EnvRefusal::SecretStorageUnavailable`] while no key is set ([`secret_set_allowed`]).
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
/// The binding type a secret is written as.
pub const SECRET_TEXT_BINDING_TYPE: &str = "secret_text";
/// What a preview's script is given for a secret whose preview mode is [`PreviewMode::Placeholder`] (section 6): the
/// binding is there, so `env.NAME` is defined, with this fixed text.
pub const PREVIEW_PLACEHOLDER: &str = "podster-preview-placeholder";

/// What kind of variable it is: plain, bound as `plain_text`, or a secret, bound as `secret_text` and never answered.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EnvKind {
    Plain,
    Secret,
}

impl EnvKind {
    pub fn name(self) -> &'static str {
        match self {
            EnvKind::Plain => "plain",
            EnvKind::Secret => "secret",
        }
    }

    /// The kind a request names; anything else is [`EnvRefusal::InvalidArgument`].
    pub fn parse(value: &str) -> Result<EnvKind, EnvRefusal> {
        match value {
            "plain" => Ok(EnvKind::Plain),
            "secret" => Ok(EnvKind::Secret),
            _ => Err(EnvRefusal::InvalidArgument),
        }
    }

    /// The preview mode a set that names none gets: the live value for a plain variable, the placeholder for a secret.
    pub fn default_preview(self) -> PreviewMode<'static> {
        match self {
            EnvKind::Plain => PreviewMode::Same,
            EnvKind::Secret => PreviewMode::Placeholder,
        }
    }
}

/// What a preview's script is given for a variable (the design's section 6): for a plain variable the live value or its
/// own; for a secret the placeholder or its own, **never production's**.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PreviewMode<'a> {
    /// The live value. Plain variables only; their default.
    Same,
    /// A value of the preview's own.
    Different(&'a str),
    /// [`PREVIEW_PLACEHOLDER`]. Secrets only; their default.
    Placeholder,
}

impl PreviewMode<'_> {
    pub fn name(&self) -> &'static str {
        match self {
            PreviewMode::Same => "same",
            PreviewMode::Different(_) => "different",
            PreviewMode::Placeholder => "placeholder",
        }
    }

    fn bytes(&self) -> usize {
        match self {
            PreviewMode::Same | PreviewMode::Placeholder => 0,
            PreviewMode::Different(value) => value.len(),
        }
    }

    /// Whether a variable of `kind` may have this mode.
    fn fits(&self, kind: EnvKind) -> bool {
        !matches!(
            (kind, self),
            (EnvKind::Plain, PreviewMode::Placeholder) | (EnvKind::Secret, PreviewMode::Same)
        )
    }
}

/// One variable as the room stores it. **For a stored secret, `value` and a preview's own value are never the secret:**
/// the room passes text of the sealed value's length (`crate::app_env_seal::sealed_len`) so the limits count it, and
/// nothing here reads a secret's stored text: a secret set is never [`Outcome::Unchanged`], and [`bindings_for`] binds
/// plain variables only.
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
    /// `env_secret_to_plain`: a secret set as plain, which would show its value. Remove it and add it again instead.
    SecretToPlain,
    /// `env_preview_matches_production`: a secret's own preview value equal to its production value.
    PreviewMatchesProduction,
    /// `secret_storage_unavailable`: a secret while `APP_ENV_KEY` is unset or malformed. Refused before anything is
    /// kept, the idempotency record included ([`secret_set_allowed`]).
    SecretStorageUnavailable,
    /// `invalid_argument`: a value holding NUL, a kind or preview mode that isn't one, a different preview value missing,
    /// or a preview mode the kind doesn't take (`placeholder` for plain, `same` for a secret).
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
            EnvRefusal::SecretToPlain => "env_secret_to_plain",
            EnvRefusal::PreviewMatchesProduction => "env_preview_matches_production",
            EnvRefusal::SecretStorageUnavailable => "secret_storage_unavailable",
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
            EnvRefusal::Limit
            | EnvRefusal::VersionConflict
            | EnvRefusal::SecretToPlain
            | EnvRefusal::PreviewMatchesProduction => 409,
            EnvRefusal::SecretStorageUnavailable => 503,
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

/// Whether a set of `kind` may go on with the keys it would be sealed under: a plain variable always; a secret only
/// while a key is set (`keys`, `APP_ENV_KEY`'s subkeys, `None` while it is unset or malformed). The API asks this
/// **before `command_checked`**, so with no key nothing is kept, not even the idempotency record (APP-ENV.md "Before
/// secrets", item 1: with no key every secret's fingerprint would be the same).
pub fn secret_set_allowed(
    kind: EnvKind,
    keys: Option<&crate::app_env_seal::EnvKeys>,
) -> Result<(), EnvRefusal> {
    match (kind, keys) {
        (EnvKind::Secret, None) => Err(EnvRefusal::SecretStorageUnavailable),
        _ => Ok(()),
    }
}

/// **What a change does,** from the set as stored, its version now, the version the caller read and when the room's
/// changes in the last hour were made. In this order, the first that applies being the answer: the name's form, then
/// whether it is reserved (a removal of a reserved name is `not_found`, since none can exist); each value; the preview
/// mode for the kind; the version; whether a removal names a variable; a secret set as plain (`env_secret_to_plain`); a
/// secret's preview value equal to its value (`env_preview_matches_production`, compared in constant time); then, for a
/// change that would write, the count, the total and the hour's changes. Asking for exactly what is stored is
/// [`Outcome::Unchanged`], which writes nothing and isn't counted; **a secret set never is**, since its stored value isn't
/// read here: setting a secret again is a Replace.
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
        if !variable.preview.fits(variable.kind) {
            return Err(EnvRefusal::InvalidArgument);
        }
    }
    if expected_version != version_now {
        return Err(EnvRefusal::VersionConflict);
    }
    let existing = stored.iter().find(|v| v.name == name);
    if let (Change::Set(variable), Some(found)) = (change, existing) {
        if found.kind == EnvKind::Secret && variable.kind == EnvKind::Plain {
            return Err(EnvRefusal::SecretToPlain);
        }
    }
    if let Change::Set(Variable {
        kind: EnvKind::Secret,
        value,
        preview: PreviewMode::Different(preview),
        ..
    }) = change
    {
        if crate::app_env_seal::same_value(value, preview) {
            return Err(EnvRefusal::PreviewMatchesProduction);
        }
    }
    let outcome = match (change, existing) {
        (Change::Remove(_), None) => return Err(EnvRefusal::NotFound),
        (Change::Remove(_), Some(_)) => Outcome::Removed,
        (Change::Set(variable), Some(found))
            if variable.kind == EnvKind::Plain && found == variable =>
        {
            Outcome::Unchanged
        }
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

/// **What a script of `environment` is given of the plain variables,** from the room's set: every plain variable, with
/// its live value for production, and for a preview its own value or the live one, by its [`PreviewMode`]. Sorted by
/// name, so the same set writes the same metadata. **Secrets are never bound here**, whatever their rows say: they go
/// through [`production_secret_bindings`] or [`preview_secret_bindings`], each given only its own environment's values.
pub fn bindings_for<'a>(
    variables: &[Variable<'a>],
    environment: Environment,
) -> Vec<EnvBinding<'a>> {
    let mut bindings: Vec<EnvBinding<'a>> = variables
        .iter()
        .filter(|v| v.kind == EnvKind::Plain)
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
    entries_json(bindings, PLAIN_TEXT_BINDING_TYPE)
}

fn entries_json(bindings: &[EnvBinding<'_>], binding_type: &str) -> Option<String> {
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
            r#"{{"type":"{binding_type}","name":"{}","text":{}}}"#,
            binding.name,
            json_string(binding.text)
        ));
    }
    Some(entries.join(","))
}

/// One secret's production value, opened from its production seal for one upload.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProductionSecret<'a> {
    pub name: &'a str,
    pub value: &'a str,
}

/// What a preview's script is given for one secret: the placeholder, or the preview's own value, opened from its preview
/// seal. There is no way to put a production value here: production's is a different type, sealed under production's
/// associated data (the design's section 6).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PreviewSecret<'a> {
    Placeholder(&'a str),
    Own { name: &'a str, value: &'a str },
}

/// **What a production script is given of the secrets:** each one's value, sorted by name.
pub fn production_secret_bindings<'a>(secrets: &[ProductionSecret<'a>]) -> Vec<EnvBinding<'a>> {
    let mut bindings: Vec<EnvBinding<'a>> = secrets
        .iter()
        .map(|s| EnvBinding {
            name: s.name,
            text: s.value,
        })
        .collect();
    bindings.sort_by(|a, b| a.name.cmp(b.name));
    bindings
}

/// **What a preview script is given of the secrets,** given preview values only: the placeholder or its own value, sorted
/// by name.
pub fn preview_secret_bindings<'a>(secrets: &[PreviewSecret<'a>]) -> Vec<EnvBinding<'a>> {
    let mut bindings: Vec<EnvBinding<'a>> = secrets
        .iter()
        .map(|s| match *s {
            PreviewSecret::Placeholder(name) => EnvBinding {
                name,
                text: PREVIEW_PLACEHOLDER,
            },
            PreviewSecret::Own { name, value } => EnvBinding { name, text: value },
        })
        .collect();
    bindings.sort_by(|a, b| a.name.cmp(b.name));
    bindings
}

/// The `secret_text` entries of a script's `bindings`, each `{"type":"secret_text","name":…,"text":…}`, joined by commas
/// with no brackets, under the same checks as [`plain_entries_json`]. The answer holds the secrets' values: it lives for
/// one write and is never stored or logged.
pub fn secret_entries_json(bindings: &[EnvBinding<'_>]) -> Option<String> {
    entries_json(bindings, SECRET_TEXT_BINDING_TYPE)
}

/// Before every [`value_hash`]'s text, so it can never be read as another hash's.
pub const VALUE_HASH_FORMAT: &str = "podster-app-env/1";

/// **What a release records of a plain value it was given,** for rule 3(b)'s check and the approval's diff: a SHA-256,
/// lower-case hexadecimal, over the format, the release's ID, the name and the value, each ended by NUL, which none
/// holds. Salted by the release's ID so one release's record says nothing of another's, and kept only in the room's own
/// rows, never in a read. **Unkeyed for good** (the architect's ruling Q-B of 2026-12-30, option B1): plain values are
/// read by the room's people anyway, and a hash needing no key keeps every comparison of what a release recorded (the
/// approval's diff, the rollback dialog and the reconcile) working while `APP_ENV_KEY` is missing or rotated. **A secret's
/// value is never hashed into a release's record:** a secret is recorded by [`secret_print`] instead.
pub fn value_hash(release_id: &str, name: &str, value: &str) -> String {
    let text = format!("{VALUE_HASH_FORMAT}\0{release_id}\0{name}\0{value}\0");
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Before a [`secret_print`]'s version, so it is never read as a [`value_hash`], which is hexadecimal only.
pub const SECRET_PRINT_PREFIX: &str = "secret:";

/// **What a release records of a secret it was given** (ruling Q-B, option B1), in place of a hash: the set's version at
/// the secret's last write. It says when the value was written, never anything of the value, so it can't confirm a
/// guess. Two prints are equal exactly when the secret wasn't written since, so the approval's diff names a replaced
/// secret as changed, and a plain value's hash never equals one.
pub fn secret_print(written: u64) -> String {
    format!("{SECRET_PRINT_PREFIX}{written}")
}

/// The version a [`secret_print`] holds, or `None` for anything else, a plain value's hash included.
pub fn secret_written(print: &str) -> Option<u64> {
    let digits = print.strip_prefix(SECRET_PRINT_PREFIX)?;
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok()
}

/// **The rollback rule for secrets** (the design's section 5): whether any secret a release recorded, by name and print,
/// was replaced or removed since, judged against the room's secrets now, each by name and the set's version at its last
/// write. A secret that is now plain, or gone, was removed. A secret added since doesn't count: the kept script never
/// had it. While this holds, a rollback to that release may not switch back to its kept script.
pub fn secret_replaced_since(recorded: &[(&str, &str)], secrets_now: &[(&str, u64)]) -> bool {
    recorded
        .iter()
        .any(|(name, print)| match secret_written(print) {
            None => false,
            Some(written) => !secrets_now
                .iter()
                .any(|(now, at)| now == name && *at == written),
        })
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
/// - **Anything else** (a secret, or a kind the room doesn't know) gets an HMAC-SHA256 under `key`, the fingerprint
///   subkey of `APP_ENV_KEY` (`crate::app_env_seal::EnvKeys::fingerprint_key`), so a kept fingerprint can never
///   confirm a guessed low-entropy value.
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
        // **A hard rule.** With no key this arm gives `None` for every value, so two sets of different secrets under one
        // name share a fingerprint, and a retry with another secret would replay the first answer. That is safe only
        // because no secret can be set without the key: the API refuses a secret set before `command_checked` runs
        // whenever the subkey is missing ([`secret_set_allowed`]), and never stores one without it.
        Some(EnvKind::Secret) | None => {
            let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key?).ok()?;
            mac.update(text.as_bytes());
            mac.finalize().into_bytes().to_vec()
        }
    };
    Some(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// Whether a variable of this kind has its value given back in any answer, the stored replay of a change included
/// (APP-ENV.md "Before secrets", item 1). A plain value is; a secret never is. Exhaustive on purpose, so a kind added
/// later must say.
pub fn value_answered(kind: EnvKind) -> bool {
    match kind {
        EnvKind::Plain => true,
        EnvKind::Secret => false,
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
