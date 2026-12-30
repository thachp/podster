//! **A secret's sealing** (`docs/spec/APP-ENV.md` section 4, option A; the architect's ruling Q-B of 2026-12-30). Pure:
//! the key and the nonce are arguments, and nothing here reads a clock, a random source or a binding.
//!
//! **Keys.** `APP_ENV_KEY` is 32 bytes, written as 64 hex characters ([`parse_key`]). It is never used directly: each use
//! gets its own subkey, derived with HKDF-SHA256 (RFC 5869), an empty salt (the key is already uniform) and one fixed
//! label as `info` ([`EnvKeys::derive`]):
//!
//! | Use | Label | Bytes |
//! | --- | --- | --- |
//! | AES-256-GCM sealing | [`SEAL_LABEL`] | 32 |
//! | The idempotency fingerprint's HMAC (`crate::app_env::fingerprint_digest`) | [`FINGERPRINT_LABEL`] | 32 |
//! | The key ID written into each sealed value | [`KEY_ID_LABEL`] | 8, as 16 hex characters |
//!
//! **Sealed values.** `v1:<key id>:<hex of nonce, then ciphertext and tag>`, a fresh 12-byte nonce per seal, which the
//! caller draws from a cryptographic random source. The associated data binds the room's ID, the variable's name, the
//! environment (`production` or `preview`) and the set's version at the value's write ([`Bound`]), so a sealed production
//! value never opens as a preview value, nor in another room, under another name, or as an earlier write of the same
//! name, even if a bug copies rows. The set's version only rises, so unlike a row's change number it never repeats after a
//! remove and re-add.
//!
//! **Never** a value in a log, an error or a `Debug`: [`EnvKeys`] prints no key, and [`OpenError`] carries nothing.
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use hkdf::Hkdf;
use sha2::Sha256;

use crate::preview::Environment;

/// The length of `APP_ENV_KEY` and of each 32-byte subkey.
pub const KEY_BYTES: usize = 32;
/// The length of a seal's nonce.
pub const NONCE_BYTES: usize = 12;
/// The length of AES-GCM's tag, after the ciphertext.
pub const TAG_BYTES: usize = 16;
/// The length of a key ID in bytes; it is written as twice as many hex characters.
pub const KEY_ID_BYTES: usize = 8;
/// HKDF's `info` for the sealing subkey.
pub const SEAL_LABEL: &str = "podster-app-env/seal/1";
/// HKDF's `info` for the idempotency fingerprint's HMAC subkey (`crate::app_env::fingerprint_digest`).
pub const FINGERPRINT_LABEL: &str = "podster-app-env/fingerprint/1";
/// HKDF's `info` for the key ID.
pub const KEY_ID_LABEL: &str = "podster-app-env/key-id/1";
/// The sealed format's version, before the first `:`.
pub const SEALED_FORMAT: &str = "v1";
/// The longest a sealed value of a value of at most `crate::app_env::MAX_VALUE_BYTES` can be: the prefix, the key ID,
/// two colons, and the nonce, value and tag in hex. The room's table checks it too.
pub const MAX_SEALED_LEN: usize = SEALED_FORMAT.len()
    + 2
    + 2 * KEY_ID_BYTES
    + 2 * (NONCE_BYTES + crate::app_env::MAX_VALUE_BYTES + TAG_BYTES);

/// The subkeys of one `APP_ENV_KEY`, and its key ID. Clone it freely; it never prints a key.
#[derive(Clone, PartialEq, Eq)]
pub struct EnvKeys {
    seal: [u8; KEY_BYTES],
    fingerprint: [u8; KEY_BYTES],
    key_id: String,
}

impl std::fmt::Debug for EnvKeys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EnvKeys")
            .field("key_id", &self.key_id)
            .finish_non_exhaustive()
    }
}

/// `N` bytes of HKDF-SHA256 output for `label`, from `master` and an empty salt.
fn expand<const N: usize>(master: &[u8; KEY_BYTES], label: &str) -> [u8; N] {
    let mut out = [0u8; N];
    // An HKDF-SHA256 output of at most 255 * 32 bytes can't fail; N is 32 or 8 here.
    let _ = Hkdf::<Sha256>::new(None, master).expand(label.as_bytes(), &mut out);
    out
}

impl EnvKeys {
    /// Every subkey of `master`, by its label.
    pub fn derive(master: &[u8; KEY_BYTES]) -> EnvKeys {
        let id: [u8; KEY_ID_BYTES] = expand(master, KEY_ID_LABEL);
        EnvKeys {
            seal: expand(master, SEAL_LABEL),
            fingerprint: expand(master, FINGERPRINT_LABEL),
            key_id: hex(&id),
        }
    }

    /// The HMAC key for `crate::app_env::fingerprint_digest`.
    pub fn fingerprint_key(&self) -> &[u8; KEY_BYTES] {
        &self.fingerprint
    }

    /// The key ID, 16 lower-case hex characters: safe to store, count and show to operators.
    pub fn key_id(&self) -> &str {
        &self.key_id
    }
}

/// `APP_ENV_KEY` as its 32 bytes: exactly 64 hex characters, either case, nothing else. `None` for anything else,
/// which the API treats as unset.
pub fn parse_key(text: &str) -> Option<[u8; KEY_BYTES]> {
    unhex(text)?.try_into().ok()
}

/// What one sealed value is bound to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bound<'a> {
    /// The room's ID.
    pub room: &'a str,
    /// The variable's name.
    pub name: &'a str,
    /// Which value of the variable: production's, or a preview's own.
    pub environment: Environment,
    /// The set's version at the value's write.
    pub written: u64,
}

impl Bound<'_> {
    fn aad(&self) -> String {
        format!(
            "podster-app-env-secret:{SEALED_FORMAT}\0{}\0{}\0{}\0{}\0",
            self.room,
            self.name,
            self.environment.name(),
            self.written
        )
    }
}

/// Why a sealed value didn't open. Carries nothing of the value or the key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OpenError {
    /// It was sealed under another key ID: try the previous key, if one is set.
    OtherKey,
    /// It isn't a value these keys sealed for this binding, or it isn't of the form.
    NotOpenable,
}

/// Seals `value` for `bound` under `keys` with `nonce`, which must be fresh for every call under the same key. `None` for an
/// all-zero nonce, which is never a drawn one and would be reused by any caller that forgot to draw (defence in depth;
/// the review of PR 1451), or if the cipher refuses, which it doesn't for a value this size. The result holds no
/// plaintext and is safe to store, never to answer.
pub fn seal(
    keys: &EnvKeys,
    nonce: &[u8; NONCE_BYTES],
    bound: &Bound<'_>,
    value: &str,
) -> Option<String> {
    if nonce.iter().all(|b| *b == 0) {
        return None;
    }
    let cipher = Aes256Gcm::new_from_slice(&keys.seal).ok()?;
    let sealed = cipher
        .encrypt(
            Nonce::from_slice(nonce),
            Payload {
                msg: value.as_bytes(),
                aad: bound.aad().as_bytes(),
            },
        )
        .ok()?;
    Some(format!(
        "{SEALED_FORMAT}:{}:{}{}",
        keys.key_id,
        hex(nonce),
        hex(&sealed)
    ))
}

/// The parts of a stored value: its key ID and its nonce, ciphertext and tag. `None` unless it is of the form.
fn parts(stored: &str) -> Option<(&str, Vec<u8>)> {
    let rest = stored.strip_prefix(SEALED_FORMAT)?.strip_prefix(':')?;
    let (key_id, body) = rest.split_once(':')?;
    if key_id.len() != 2 * KEY_ID_BYTES
        || !key_id
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    {
        return None;
    }
    let bytes = unhex(body)?;
    (bytes.len() >= NONCE_BYTES + TAG_BYTES).then_some((key_id, bytes))
}

/// The key ID a stored value was sealed under, if it is of the form.
pub fn key_id_of(stored: &str) -> Option<&str> {
    parts(stored).map(|(key_id, _)| key_id)
}

/// The length in bytes of the value a stored value seals, if it is of the form, read from its length alone: AES-GCM's
/// ciphertext is as long as its plaintext. For the room's limits, which count a secret's bytes without opening it.
pub fn sealed_len(stored: &str) -> Option<usize> {
    parts(stored).map(|(_, bytes)| bytes.len() - NONCE_BYTES - TAG_BYTES)
}

/// Opens a stored value, only under the keys that sealed it and only for the binding it was sealed for.
pub fn open(keys: &EnvKeys, bound: &Bound<'_>, stored: &str) -> Result<String, OpenError> {
    let (key_id, bytes) = parts(stored).ok_or(OpenError::NotOpenable)?;
    if key_id != keys.key_id {
        return Err(OpenError::OtherKey);
    }
    let cipher = Aes256Gcm::new_from_slice(&keys.seal).map_err(|_| OpenError::NotOpenable)?;
    let (nonce, sealed) = bytes.split_at(NONCE_BYTES);
    let plain = cipher
        .decrypt(
            Nonce::from_slice(nonce),
            Payload {
                msg: sealed,
                aad: bound.aad().as_bytes(),
            },
        )
        .map_err(|_| OpenError::NotOpenable)?;
    String::from_utf8(plain).map_err(|_| OpenError::NotOpenable)
}

/// Whether two values are equal, in time that depends only on their lengths: for `env_preview_matches_production`, which
/// compares a preview secret with production's in memory.
pub fn same_value(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(text.get(at..at + 2)?, 16).ok())
        .collect()
}
