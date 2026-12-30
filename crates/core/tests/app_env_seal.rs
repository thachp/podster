#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! A secret's sealing (APP-ENV.md section 4; the architect's ruling Q-B of 2026-12-30): HKDF-SHA256 subkeys of
//! `APP_ENV_KEY` under their fixed labels, AES-256-GCM bound to the room, name, environment and write, and the key ID.
//! The known answers were computed apart from this crate, with Node's `crypto.hkdfSync`, `createCipheriv` and
//! `createHmac`, and the HKDF ones again with Python's `hmac`.

use podster_core::app_env::{fingerprint_digest, EnvKind, MAX_VALUE_BYTES};
use podster_core::app_env_seal::*;
use podster_core::preview::Environment;

fn master() -> [u8; KEY_BYTES] {
    std::array::from_fn(|i| i as u8)
}

fn nonce() -> [u8; NONCE_BYTES] {
    std::array::from_fn(|i| 0xa0 + i as u8)
}

const BOUND: Bound<'static> = Bound {
    room: "ws_test",
    name: "API_KEY",
    environment: Environment::Production,
    written: 3,
};

const SEALED: &str = "v1:5051f7cd17998361:a0a1a2a3a4a5a6a7a8a9aaabdbae4b2a17bc4ca8bbf30f14247a04e69b01c88d5a56c1130f3e2f173afa9a";

#[test]
fn subkeys_and_the_key_id_are_hkdf_sha256_under_their_labels() {
    assert_eq!(SEAL_LABEL, "podster-app-env/seal/1");
    assert_eq!(FINGERPRINT_LABEL, "podster-app-env/fingerprint/1");
    assert_eq!(KEY_ID_LABEL, "podster-app-env/key-id/1");
    let keys = EnvKeys::derive(&master());
    assert_eq!(keys.key_id(), "5051f7cd17998361");
    // The fingerprint subkey, through the digest it keys (PR 1445's `fingerprint_digest`).
    assert_eq!(
        fingerprint_digest(
            Some(EnvKind::Secret),
            "API_KEY",
            "canary-secret-1",
            Some(keys.fingerprint_key())
        )
        .as_deref(),
        Some("dafb8892bf3180cf32b6b90346192fe8edfcd464d830884e77128b6f85d9c1c0")
    );
    // No key is ever printed.
    let shown = format!("{keys:?}");
    assert!(shown.contains("5051f7cd17998361"));
    assert!(!shown.contains("c6d156406fc9"), "{shown}");
    assert!(!shown.contains("c05207f6834a"), "{shown}");
}

#[test]
fn a_value_seals_to_its_known_answer_and_opens_only_where_it_was_sealed() {
    let keys = EnvKeys::derive(&master());
    let sealed = seal(&keys, &nonce(), &BOUND, "canary-secret-1").unwrap();
    assert_eq!(sealed, SEALED);
    assert!(!sealed.contains("canary"));
    assert_eq!(
        open(&keys, &BOUND, &sealed).as_deref(),
        Ok("canary-secret-1")
    );
    assert_eq!(key_id_of(&sealed), Some("5051f7cd17998361"));
    assert_eq!(sealed_len(&sealed), Some("canary-secret-1".len()));
    // Bound to everything it was sealed for: another room, name, environment or write never opens it.
    for (what, other) in [
        (
            "another room",
            Bound {
                room: "ws_other",
                ..BOUND
            },
        ),
        (
            "another name",
            Bound {
                name: "API_KEZ",
                ..BOUND
            },
        ),
        (
            "a preview",
            Bound {
                environment: Environment::Preview,
                ..BOUND
            },
        ),
        (
            "another write",
            Bound {
                written: 4,
                ..BOUND
            },
        ),
    ] {
        assert_eq!(
            open(&keys, &other, &sealed),
            Err(OpenError::NotOpenable),
            "{what}"
        );
    }
    // Another key: its ID differs, so the previous key is tried, and nothing opens under the wrong one.
    let other = EnvKeys::derive(&[0x6b; 32]);
    assert_ne!(other.key_id(), keys.key_id());
    assert_eq!(open(&other, &BOUND, &sealed), Err(OpenError::OtherKey));
    // A value sealed under that key's ID but with another key's cipher is still refused.
    let forged = sealed.replace(keys.key_id(), other.key_id());
    assert_eq!(open(&other, &BOUND, &forged), Err(OpenError::NotOpenable));
    // A changed byte, a cut tag or anything not of the form never opens.
    let mut flipped = sealed.clone().into_bytes();
    let last = flipped.len() - 1;
    flipped[last] = if flipped[last] == b'a' { b'b' } else { b'a' };
    let flipped = String::from_utf8(flipped).unwrap();
    for bad in [
        flipped.as_str(),
        &sealed[..sealed.len() - 2],
        "v2:5051f7cd17998361:00",
        "v1:5051F7CD17998361:a0a1",
        "v1::a0",
        "",
        "canary-secret-1",
    ] {
        assert!(open(&keys, &BOUND, bad).is_err(), "{bad}");
    }
    assert_eq!(sealed_len("v1:5051f7cd17998361:00"), None);
}

#[test]
fn an_all_zero_nonce_is_refused() {
    let keys = EnvKeys::derive(&master());
    assert_eq!(
        seal(&keys, &[0; NONCE_BYTES], &BOUND, "canary-secret-1"),
        None
    );
    let mut one = [0; NONCE_BYTES];
    one[NONCE_BYTES - 1] = 1;
    assert!(seal(&keys, &one, &BOUND, "canary-secret-1").is_some());
}

#[test]
fn a_fresh_nonce_gives_a_fresh_seal_of_the_same_value() {
    let keys = EnvKeys::derive(&master());
    let again = seal(&keys, &[7; NONCE_BYTES], &BOUND, "canary-secret-1").unwrap();
    assert_ne!(again, SEALED);
    assert_eq!(
        open(&keys, &BOUND, &again).as_deref(),
        Ok("canary-secret-1")
    );
}

#[test]
fn the_longest_value_fits_the_longest_seal() {
    let keys = EnvKeys::derive(&master());
    let value = "x".repeat(MAX_VALUE_BYTES);
    let sealed = seal(&keys, &nonce(), &BOUND, &value).unwrap();
    assert_eq!(sealed.len(), MAX_SEALED_LEN);
    assert_eq!(sealed_len(&sealed), Some(MAX_VALUE_BYTES));
    assert_eq!(
        seal(&keys, &nonce(), &BOUND, "").map(|s| sealed_len(&s)),
        Some(Some(0))
    );
}

#[test]
fn the_key_is_exactly_64_hex_characters() {
    let hex: String = master().iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!(parse_key(&hex), Some(master()));
    assert_eq!(parse_key(&hex.to_uppercase()), Some(master()));
    for bad in [
        String::new(),
        hex[..62].to_owned(),
        format!("{hex}00"),
        format!("{}zz", &hex[..62]),
        format!(" {}", &hex[..63]),
        format!("+{}", &hex[..63]),
    ] {
        assert_eq!(parse_key(&bad), None, "{bad}");
    }
}
