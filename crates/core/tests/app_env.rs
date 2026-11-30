#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! An app's plain environment variables (decision 277, stage 1): names, limits, what a change does, what each
//! environment's script is given, the record a release keeps, the approval's version check, and rule 3(b) widened
//! exactly. Each refusal is shown beside the one change that makes it pass (review standard 2).

use podster_core::app_bindings::*;
use podster_core::app_env::*;
use podster_core::app_store::{script_bindings_json, Binding, StoreKind};
use podster_core::preview::Environment;

const NOW: i64 = 10 * CHANGE_WINDOW_MS;

fn plain<'a>(name: &'a str, value: &'a str) -> Variable<'a> {
    Variable {
        name,
        kind: EnvKind::Plain,
        value,
        preview: PreviewMode::Same,
    }
}

fn set<'a>(stored: &[Variable<'a>], v: Variable<'a>) -> Result<Outcome, EnvRefusal> {
    app_env_change(stored, 3, 3, &[], NOW, &Change::Set(v))
}

#[test]
fn names_are_upper_case_and_never_reserved() {
    for good in ["A", "SHOP_TIMEZONE", "X1", &format!("A{}", "B".repeat(63))] {
        assert_eq!(check_name(good), Ok(()), "{good}");
    }
    for bad in [
        "",
        "a",
        "1A",
        "_A",
        "SHOP-TZ",
        "Shop",
        "A B",
        "É",
        &format!("A{}", "B".repeat(64)),
    ] {
        assert_eq!(check_name(bad), Err(EnvRefusal::NameInvalid), "{bad}");
    }
    for reserved in [
        "STORE",
        "ASSETS",
        "PODSTER_X",
        "CF_X",
        "CLOUDFLARE_X",
        "WORKERS_X",
    ] {
        assert_eq!(
            check_name(reserved),
            Err(EnvRefusal::NameReserved),
            "{reserved}"
        );
    }
    // "__" can't start a name of the form anyway; the reservation stands should the form ever widen.
    assert!(name_reserved("__X"));
    assert_eq!(check_name("STORES"), Ok(()));
    assert_eq!(check_name("MY_PODSTER_X"), Ok(()));
}

#[test]
fn a_change_adds_changes_or_removes_and_the_same_again_writes_nothing() {
    let stored = [plain("TZ", "UTC")];
    assert_eq!(
        set(&stored, plain("SUPPORT", "a@b.example")),
        Ok(Outcome::Added)
    );
    assert_eq!(
        set(&stored, plain("TZ", "America/New_York")),
        Ok(Outcome::Changed)
    );
    assert_eq!(set(&stored, plain("TZ", "UTC")), Ok(Outcome::Unchanged));
    let preview = Variable {
        preview: PreviewMode::Different("Europe/Paris"),
        ..plain("TZ", "UTC")
    };
    assert_eq!(set(&stored, preview), Ok(Outcome::Changed));
    assert_eq!(
        app_env_change(&stored, 3, 3, &[], NOW, &Change::Remove("TZ")),
        Ok(Outcome::Removed)
    );
    assert_eq!(
        app_env_change(&stored, 3, 3, &[], NOW, &Change::Remove("OTHER")),
        Err(EnvRefusal::NotFound)
    );
}

#[test]
fn each_refusal_has_its_own_code() {
    let stored = [plain("TZ", "UTC")];
    assert_eq!(
        set(&stored, plain("store", "x")),
        Err(EnvRefusal::NameInvalid)
    );
    assert_eq!(
        set(&stored, plain("STORE", "x")),
        Err(EnvRefusal::NameReserved)
    );
    assert_eq!(
        set(&stored, plain("PODSTER_X", "x")),
        Err(EnvRefusal::NameReserved)
    );
    let big = "x".repeat(MAX_VALUE_BYTES + 1);
    let fits = "x".repeat(MAX_VALUE_BYTES);
    assert_eq!(
        set(&stored, plain("BIG", &big)),
        Err(EnvRefusal::ValueTooLarge)
    );
    assert_eq!(set(&stored, plain("BIG", &fits)), Ok(Outcome::Added));
    let preview_big = Variable {
        preview: PreviewMode::Different(&big),
        ..plain("BIG", "x")
    };
    assert_eq!(set(&stored, preview_big), Err(EnvRefusal::ValueTooLarge));
    assert_eq!(
        set(&stored, plain("NUL", "a\0b")),
        Err(EnvRefusal::InvalidArgument)
    );
    assert_eq!(
        app_env_change(&stored, 3, 2, &[], NOW, &Change::Set(plain("TZ", "x"))),
        Err(EnvRefusal::VersionConflict)
    );
    // An unchanged request with the wrong version is still a conflict, as the release configuration's is.
    assert_eq!(
        app_env_change(&stored, 3, 2, &[], NOW, &Change::Set(plain("TZ", "UTC"))),
        Err(EnvRefusal::VersionConflict)
    );
    let codes = [
        (EnvRefusal::NameInvalid, "env_name_invalid", 400),
        (EnvRefusal::NameReserved, "env_name_reserved", 400),
        (EnvRefusal::ValueTooLarge, "env_value_too_large", 400),
        (EnvRefusal::Limit, "env_limit", 409),
        (EnvRefusal::RateLimited, "env_rate_limited", 429),
        (EnvRefusal::VersionConflict, "version_conflict", 409),
        (EnvRefusal::NotFound, "not_found", 404),
        (
            EnvRefusal::SecretsNotAvailable,
            "env_secrets_not_available",
            409,
        ),
        (EnvRefusal::InvalidArgument, "invalid_argument", 400),
    ];
    for (refusal, code, status) in codes {
        assert_eq!((refusal.code(), refusal.status()), (code, status));
    }
}

#[test]
fn only_plain_is_a_kind_in_this_slice() {
    assert_eq!(EnvKind::parse("plain"), Ok(EnvKind::Plain));
    assert_eq!(
        EnvKind::parse("secret"),
        Err(EnvRefusal::SecretsNotAvailable)
    );
    assert_eq!(EnvKind::parse("Plain"), Err(EnvRefusal::InvalidArgument));
}

#[test]
fn a_33rd_variable_and_64_kib_in_all_are_refused() {
    let names: Vec<String> = (0..MAX_VARIABLES).map(|i| format!("V{i}")).collect();
    let full: Vec<Variable<'_>> = names.iter().map(|n| plain(n, "x")).collect();
    assert_eq!(set(&full, plain("ONE_MORE", "x")), Err(EnvRefusal::Limit));
    // Changing one of the 32 is still allowed.
    assert_eq!(set(&full, plain("V0", "y")), Ok(Outcome::Changed));
    assert_eq!(set(&full[1..], plain("ONE_MORE", "x")), Ok(Outcome::Added));

    let value = "x".repeat(MAX_VALUE_BYTES);
    let names: Vec<String> = (0..15).map(|i| format!("V{i}")).collect();
    let big: Vec<Variable<'_>> = names
        .iter()
        .map(|n| Variable {
            preview: PreviewMode::Different(&value),
            ..plain(n, &value)
        })
        .collect();
    // 15 variables of 8 KiB each is 120 KiB: over the total already, so even a small one more is refused.
    assert_eq!(set(&big[..8], plain("SMALL", "x")), Err(EnvRefusal::Limit));
    // 7 of them is 56 KiB, and 8 KiB more fits exactly.
    let fits = Variable {
        preview: PreviewMode::Different(&value),
        ..plain("ONE", &value)
    };
    assert_eq!(set(&big[..7], fits), Ok(Outcome::Added));
    assert_eq!(
        set(
            &big[..7],
            Variable {
                name: "ONE",
                ..fits
            }
        ),
        Ok(Outcome::Added)
    );
    let over = Variable {
        value: &"x".repeat(MAX_VALUE_BYTES),
        ..plain("TWO", "")
    };
    let mut eight: Vec<Variable<'_>> = big[..7].to_vec();
    eight.push(fits);
    assert_eq!(set(&eight, over), Err(EnvRefusal::Limit));
}

#[test]
fn sixty_changes_an_hour_are_allowed_and_the_61st_waits() {
    let stored = [plain("TZ", "UTC")];
    let recent: Vec<i64> = (0..MAX_CHANGES_PER_HOUR as i64)
        .map(|i| NOW - i * 1000)
        .collect();
    let change = Change::Set(plain("TZ", "x"));
    assert_eq!(
        app_env_change(&stored, 3, 3, &recent, NOW, &change),
        Err(EnvRefusal::RateLimited)
    );
    assert_eq!(
        app_env_change(&stored, 3, 3, &recent[1..], NOW, &change),
        Ok(Outcome::Changed)
    );
    // An hour later the oldest no longer counts.
    let old: Vec<i64> = recent.iter().map(|at| at - CHANGE_WINDOW_MS).collect();
    assert_eq!(
        app_env_change(&stored, 3, 3, &old, NOW, &change),
        Ok(Outcome::Changed)
    );
    // Asking for what is stored is never limited: it writes nothing.
    assert_eq!(
        app_env_change(
            &stored,
            3,
            3,
            &recent,
            NOW,
            &Change::Set(plain("TZ", "UTC"))
        ),
        Ok(Outcome::Unchanged)
    );
}

#[test]
fn production_gets_live_values_and_a_preview_its_own_or_the_same() {
    let vars = [
        Variable {
            preview: PreviewMode::Different("test@x.example"),
            ..plain("SUPPORT", "help@x.example")
        },
        plain("A_TZ", "UTC"),
    ];
    assert_eq!(
        bindings_for(&vars, Environment::Production),
        [
            EnvBinding {
                name: "A_TZ",
                text: "UTC"
            },
            EnvBinding {
                name: "SUPPORT",
                text: "help@x.example"
            }
        ]
    );
    assert_eq!(
        bindings_for(&vars, Environment::Preview),
        [
            EnvBinding {
                name: "A_TZ",
                text: "UTC"
            },
            EnvBinding {
                name: "SUPPORT",
                text: "test@x.example"
            }
        ]
    );
}

#[test]
fn the_metadata_holds_the_store_then_each_plain_variable_escaped() {
    let store = Binding {
        kind: StoreKind::D1,
        id: "0123abcd-4567-89ef-0123-456789abcdef".into(),
    };
    let env = [EnvBinding {
        name: "TZ",
        text: "a\"b\\c\nd\u{1}",
    }];
    assert_eq!(
        script_bindings_json(Some(&store), &env).as_deref(),
        Some(
            r#"[{"type":"d1","name":"STORE","id":"0123abcd-4567-89ef-0123-456789abcdef"},{"type":"plain_text","name":"TZ","text":"a\"b\\c\nd\u0001"}]"#
        )
    );
    assert_eq!(
        script_bindings_json(None, &env).as_deref(),
        Some(r#"[{"type":"plain_text","name":"TZ","text":"a\"b\\c\nd\u0001"}]"#)
    );
    assert_eq!(script_bindings_json(None, &[]).as_deref(), Some("[]"));
    // Nothing a variable can't be ever goes into the bytes.
    for bad in [
        [EnvBinding {
            name: "STORE",
            text: "x",
        }],
        [EnvBinding {
            name: "tz",
            text: "x",
        }],
        [EnvBinding {
            name: "TZ",
            text: "\0",
        }],
    ] {
        assert_eq!(script_bindings_json(None, &bad), None, "{bad:?}");
    }
    let twice = [
        EnvBinding {
            name: "TZ",
            text: "x",
        },
        EnvBinding {
            name: "TZ",
            text: "y",
        },
    ];
    assert_eq!(script_bindings_json(None, &twice), None);
    // The 64 KiB total, checked again at upload: 16 values of 4 KiB fit, a byte more doesn't.
    let full = "x".repeat(MAX_VALUE_BYTES);
    let names: Vec<String> = (0..17).map(|i| format!("V{i:02}")).collect();
    let mut sixteen: Vec<EnvBinding<'_>> = names[..16]
        .iter()
        .map(|n| EnvBinding {
            name: n,
            text: &full,
        })
        .collect();
    assert!(script_bindings_json(None, &sixteen).is_some());
    sixteen.push(EnvBinding {
        name: &names[16],
        text: "x",
    });
    assert_eq!(script_bindings_json(None, &sixteen), None);
}

#[test]
fn a_value_hash_is_keyed_by_release_and_name() {
    let one = value_hash("rel_1", "TZ", "UTC");
    assert_eq!(one.len(), 64);
    assert_eq!(one, value_hash("rel_1", "TZ", "UTC"));
    assert_ne!(one, value_hash("rel_2", "TZ", "UTC"));
    assert_ne!(one, value_hash("rel_1", "TY", "UTC"));
    assert_ne!(one, value_hash("rel_1", "TZ", "UTC "));
}

#[test]
fn an_approval_names_the_version_the_release_was_asked_under() {
    assert_eq!(approval_env(4, true, Some(4)), Ok(()));
    assert_eq!(
        approval_env(4, true, Some(5)),
        Err(ApprovalEnvRefusal::Changed)
    );
    assert_eq!(
        approval_env(4, true, None),
        Err(ApprovalEnvRefusal::Missing)
    );
    assert_eq!(approval_env(0, false, None), Ok(()));
    assert_eq!(approval_env(4, false, Some(4)), Ok(()));
    assert_eq!(ApprovalEnvRefusal::Changed.code(), "release_env_changed");
    assert_eq!(ApprovalEnvRefusal::Missing.code(), "invalid_argument");
}

#[test]
fn the_diff_names_what_was_added_changed_and_removed() {
    let diff = env_diff(
        &[("A", "1"), ("B", "2"), ("C", "3")],
        &[("B", "2"), ("C", "4"), ("D", "5")],
    );
    assert_eq!(diff.added, ["D"]);
    assert_eq!(diff.changed, ["C"]);
    assert_eq!(diff.removed, ["A"]);
    assert_eq!(env_diff(&[("A", "1")], &[("A", "1")]), EnvDiff::default());
}

// Rule 3(b), widened exactly.

const REL: &str = "rel_0123456789abcdef0123456789abcdef";

fn plain_read<'a>(name: &'a str, text: Option<&'a str>) -> ReadBinding<'a> {
    ReadBinding {
        kind: Some("plain_text"),
        name: Some(name),
        text,
        ..ReadBinding::default()
    }
}

#[test]
fn a_plain_binding_is_clean_only_when_its_release_recorded_that_name_and_value() {
    let hash = value_hash(REL, "TZ", "UTC");
    let recorded = [RecordedEnv {
        name: "TZ",
        hash: &hash,
    }];
    let env = OwnEnv::Recorded {
        release_id: REL,
        variables: &recorded,
    };
    let judge =
        |list: &[ReadBinding<'_>], env| check_with_env(Read::List(list), OwnStore::None, None, env);
    assert_eq!(judge(&[plain_read("TZ", Some("UTC"))], env), Verdict::Clean);
    assert_eq!(judge(&[], env), Verdict::Clean);
    assert_eq!(
        judge(&[plain_read("TZ", Some("UTC+1"))], env),
        Verdict::Foreign(Foreign::EnvChanged)
    );
    assert_eq!(
        judge(&[plain_read("OTHER", Some("UTC"))], env),
        Verdict::Foreign(Foreign::EnvUnrecorded)
    );
    assert_eq!(
        judge(
            &[plain_read("TZ", Some("UTC")), plain_read("TZ", Some("UTC"))],
            env
        ),
        Verdict::Foreign(Foreign::EnvTwice)
    );
    // With no variable recorded, as every release before stage 1, any plain binding is foreign.
    assert_eq!(
        check(
            Read::List(&[plain_read("TZ", Some("UTC"))]),
            OwnStore::None,
            None
        ),
        Verdict::Foreign(Foreign::EnvUnrecorded)
    );
    // Another release's record says nothing of this one's: the hash is keyed by the release.
    let other = OwnEnv::Recorded {
        release_id: "rel_ffffffffffffffffffffffffffffffff",
        variables: &recorded,
    };
    assert_eq!(
        judge(&[plain_read("TZ", Some("UTC"))], other),
        Verdict::Foreign(Foreign::EnvChanged)
    );
    // Unknown decides nothing: no text read back, or a record that can't be read.
    assert_eq!(judge(&[plain_read("TZ", None)], env), Verdict::Unknown);
    assert_eq!(
        judge(&[plain_read("TZ", Some("UTC"))], OwnEnv::Unreadable),
        Verdict::Unknown
    );
    // But anything foreign beside it decides.
    let secret = ReadBinding {
        kind: Some("secret_text"),
        name: Some("TZ"),
        ..ReadBinding::default()
    };
    assert_eq!(
        judge(&[plain_read("TZ", None), secret.clone()], env),
        Verdict::Foreign(Foreign::Other)
    );
    // A secret stays foreign until the secret slice records secrets.
    assert_eq!(judge(&[secret], env), Verdict::Foreign(Foreign::Other));
    for (foreign, code) in [
        (Foreign::EnvUnrecorded, "env_unrecorded"),
        (Foreign::EnvChanged, "env_changed"),
        (Foreign::EnvTwice, "env_twice"),
    ] {
        assert_eq!(foreign.code(), code);
    }
}
