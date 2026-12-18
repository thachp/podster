#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]

use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use ed25519_dalek::{Signer, SigningKey};
use podster_assertion::*;
use serde_json::{json, Value};

const NOW: i64 = 1_800_000_000;

fn key(seed: u8) -> SigningKey {
    SigningKey::from_bytes(&[seed; 32])
}

fn keys() -> KeySet {
    let public = B64.encode(key(1).verifying_key().to_bytes());
    KeySet::from_json(&json!({ "k1": public }).to_string()).unwrap()
}

fn claims() -> Value {
    json!({ "iss": ISSUER, "aud": AUDIENCE, "sub": "agt_1", "kind": "agent", "org": "org_1", "gen": 3, "jti": "j1", "iat": NOW, "exp": NOW + 60 })
}

fn sign_raw(header: &Value, claims: &Value, signer: &SigningKey) -> String {
    let body = format!(
        "{}.{}",
        B64.encode(header.to_string()),
        B64.encode(claims.to_string())
    );
    format!(
        "{body}.{}",
        B64.encode(signer.sign(body.as_bytes()).to_bytes())
    )
}

fn sign(claims: &Value) -> String {
    sign_raw(&json!({ "alg": "EdDSA", "kid": "k1" }), claims, &key(1))
}

fn with(field: &str, value: Value) -> Value {
    let mut c = claims();
    c[field] = value;
    c
}

#[test]
fn accepts_a_valid_assertion() {
    let identity = verify(&sign(&claims()), &keys(), NOW).unwrap();
    assert_eq!(
        (
            identity.sub.as_str(),
            identity.kind,
            identity.org.as_str(),
            identity.gen
        ),
        ("agt_1", Kind::Agent, "org_1", Some(3))
    );
}

#[test]
fn rejects_forgeries() {
    let header = json!({ "alg": "EdDSA", "kid": "k1" });
    assert_eq!(
        verify(&sign_raw(&header, &claims(), &key(2)), &keys(), NOW),
        Err(AssertionError::BadSignature)
    );
    assert_eq!(
        verify(
            &sign_raw(
                &json!({ "alg": "EdDSA", "kid": "other" }),
                &claims(),
                &key(1)
            ),
            &keys(),
            NOW
        ),
        Err(AssertionError::UnknownKey)
    );
    assert_eq!(
        verify(
            &sign_raw(&json!({ "alg": "EdDSA" }), &claims(), &key(1)),
            &keys(),
            NOW
        ),
        Err(AssertionError::UnknownKey)
    );
    assert_eq!(
        verify(
            &sign_raw(&json!({ "alg": "none", "kid": "k1" }), &claims(), &key(1)),
            &keys(),
            NOW
        ),
        Err(AssertionError::UnsupportedAlgorithm)
    );
    assert_eq!(
        verify(
            &sign_raw(&json!({ "alg": "HS256", "kid": "k1" }), &claims(), &key(1)),
            &keys(),
            NOW
        ),
        Err(AssertionError::UnsupportedAlgorithm)
    );
}

#[test]
fn rejects_an_edited_payload() {
    let token = sign(&claims());
    let parts: Vec<&str> = token.split('.').collect();
    let edited = format!(
        "{}.{}.{}",
        parts[0],
        B64.encode(with("sub", json!("agt_admin")).to_string()),
        parts[2]
    );
    assert_eq!(
        verify(&edited, &keys(), NOW),
        Err(AssertionError::BadSignature)
    );
}

#[test]
fn rejects_bad_claims() {
    assert_eq!(
        verify(&sign(&with("aud", json!("other"))), &keys(), NOW),
        Err(AssertionError::WrongAudience)
    );
    assert_eq!(
        verify(&sign(&with("exp", json!(NOW + 61))), &keys(), NOW),
        Err(AssertionError::LifetimeTooLong)
    );
    assert_eq!(
        verify(&sign(&with("kind", json!("admin"))), &keys(), NOW),
        Err(AssertionError::Malformed)
    );
    assert_eq!(
        verify(&sign(&with("sub", json!(""))), &keys(), NOW),
        Err(AssertionError::Malformed)
    );
    assert_eq!(
        verify(&sign(&claims()), &keys(), NOW + 60 + CLOCK_SKEW_SECS),
        Err(AssertionError::Expired)
    );
    assert!(verify(&sign(&claims()), &keys(), NOW + 60 + CLOCK_SKEW_SECS - 1).is_ok());
    assert_eq!(
        verify(&sign(&claims()), &keys(), NOW - CLOCK_SKEW_SECS - 1),
        Err(AssertionError::NotYetValid)
    );
}

#[test]
fn rejects_missing_issuer_and_bad_shapes() {
    assert_eq!(
        verify(&sign(&with("iss", json!("someone"))), &keys(), NOW),
        Err(AssertionError::WrongIssuer)
    );
    let mut no_iss = claims();
    no_iss.as_object_mut().unwrap().remove("iss");
    assert_eq!(
        verify(&sign(&no_iss), &keys(), NOW),
        Err(AssertionError::WrongIssuer)
    );
    assert_eq!(
        verify(&sign(&with("exp", json!(NOW))), &keys(), NOW),
        Err(AssertionError::Malformed)
    );
    let mut no_gen = claims();
    no_gen.as_object_mut().unwrap().remove("gen");
    assert_eq!(
        verify(&sign(&no_gen), &keys(), NOW),
        Err(AssertionError::Malformed)
    );
    let mut person = with("kind", json!("person"));
    person.as_object_mut().unwrap().remove("gen");
    assert!(verify(&sign(&person), &keys(), NOW).is_ok());
    let null_crit = json!({ "alg": "EdDSA", "kid": "k1", "crit": null });
    assert_eq!(
        verify(&sign_raw(&null_crit, &claims(), &key(1)), &keys(), NOW),
        Err(AssertionError::UnsupportedAlgorithm)
    );
    let crit = json!({ "alg": "EdDSA", "kid": "k1", "crit": ["x"], "x": 1 });
    assert_eq!(
        verify(&sign_raw(&crit, &claims(), &key(1)), &keys(), NOW),
        Err(AssertionError::UnsupportedAlgorithm)
    );
}

#[test]
fn rejects_malformed_input() {
    for token in ["", "a", "a.b", "a.b.c", "a.b.c.d", "!!.!!.!!"] {
        assert!(verify(token, &keys(), NOW).is_err(), "{token}");
    }
    assert!(KeySet::from_json("not json").is_err());
    assert!(KeySet::from_json(r#"{"k":"short"}"#).is_err());
}

#[test]
fn a_target_member_claim_is_read_and_is_optional() {
    let without = verify(&sign(&claims()), &keys(), NOW).unwrap();
    assert_eq!(without.target_member, None);
    let mut body = claims();
    body["target_member"] = json!({ "person": "per_x", "orgs": { "org_y": 5 } });
    body["org_since"] = json!({ "org_y": 7 });
    let with = verify(&sign(&body), &keys(), NOW).unwrap();
    assert_eq!(
        with.target_member,
        Some(TargetMember {
            person: "per_x".into(),
            orgs: [("org_y".to_string(), 5)].into()
        })
    );
    assert_eq!(with.org_since.get("org_y"), Some(&7));
    assert_eq!(with.departure, None);
    body["departure"] = json!({ "person": "per_x", "org": "org_y", "left_at": 9 });
    let leaving = verify(&sign(&body), &keys(), NOW).unwrap();
    assert_eq!(
        leaving.departure,
        Some(Departure {
            person: "per_x".into(),
            org: "org_y".into(),
            left_at: 9
        })
    );
}

#[test]
fn a_verified_email_claim_is_read_and_is_optional() {
    let without = verify(&sign(&claims()), &keys(), NOW).unwrap();
    assert_eq!(without.verified_email, None);
    let mut body = claims();
    body["verified_email"] = json!("long@example.com");
    let with = verify(&sign(&body), &keys(), NOW).unwrap();
    assert_eq!(with.verified_email.as_deref(), Some("long@example.com"));
}

#[test]
fn an_upstream_link_claim_is_read_and_is_optional() {
    let without = verify(&sign(&claims()), &keys(), NOW).unwrap();
    assert_eq!(without.upstream_link, None);
    let mut body = claims();
    body["upstream_link"] =
        json!({ "installation_id": 111, "upstream_repo_id": 9_007_199_254_u64 });
    let with = verify(&sign(&body), &keys(), NOW).unwrap();
    assert_eq!(
        with.upstream_link,
        Some(UpstreamLink {
            installation_id: 111,
            upstream_repo_id: 9_007_199_254
        })
    );
    // Its shape is exact: a name, a missing ID or a negative one is no claim at all.
    for bad in [
        json!({ "installation_id": 111 }),
        json!({ "installation_id": -1, "upstream_repo_id": 2 }),
        json!({ "installation_id": "111", "upstream_repo_id": 2 }),
        json!({ "installation_id": 111, "upstream_repo_id": 2, "full_name": "a/b" }),
    ] {
        let mut c = claims();
        c["upstream_link"] = bad.clone();
        assert_eq!(
            verify(&sign(&c), &keys(), NOW),
            Err(AssertionError::Malformed),
            "{bad}"
        );
    }
}

#[test]
fn an_agent_link_claim_is_read_and_is_optional() {
    let without = verify(&sign(&claims()), &keys(), NOW).unwrap();
    assert_eq!(without.agent_link, None);
    let mut body = claims();
    body["agent_link"] = json!({ "agent": "agt_1", "since": 5 });
    let with = verify(&sign(&body), &keys(), NOW).unwrap();
    assert_eq!(
        with.agent_link,
        Some(AgentLink {
            agent: "agt_1".into(),
            since: 5
        })
    );
    // Its shape is exact: a missing field, a wrong type or an extra one is no claim at all.
    for bad in [
        json!({ "agent": "agt_1" }),
        json!({ "agent": 1, "since": 5 }),
        json!({ "agent": "agt_1", "since": 5, "admin": true }),
    ] {
        let mut c = claims();
        c["agent_link"] = bad.clone();
        assert_eq!(
            verify(&sign(&c), &keys(), NOW),
            Err(AssertionError::Malformed),
            "{bad}"
        );
    }
}

#[test]
fn a_runner_pairing_claim_is_read_and_is_optional() {
    let without = verify(&sign(&claims()), &keys(), NOW).unwrap();
    assert_eq!(without.runner_pairing, None);
    let mut body = claims();
    body["runner_pairing"] =
        json!({ "plugin_agent": "pa_1", "capability": "confirm_runner_rules" });
    let with = verify(&sign(&body), &keys(), NOW).unwrap();
    assert_eq!(
        with.runner_pairing,
        Some(RunnerPairing {
            plugin_agent: "pa_1".into(),
            capability: "confirm_runner_rules".into()
        })
    );
    // Its shape is exact: a missing field, a wrong type or an extra one is no claim at all.
    for bad in [
        json!({ "plugin_agent": "pa_1" }),
        json!({ "plugin_agent": 1, "capability": "confirm_runner_rules" }),
        json!({ "plugin_agent": "pa_1", "capability": "confirm_runner_rules", "held": true }),
    ] {
        let mut c = claims();
        c["runner_pairing"] = bad.clone();
        assert_eq!(
            verify(&sign(&c), &keys(), NOW),
            Err(AssertionError::Malformed),
            "{bad}"
        );
    }
}

fn public_claims() -> Value {
    json!({ "iss": ISSUER, "aud": AUDIENCE, "kind": "public", "jti": "p1", "iat": NOW, "exp": NOW + 60 })
}

#[test]
fn only_the_room_page_takes_a_public_assertion() {
    let token = sign(&public_claims());
    // Every other route verifies with `verify`, which refuses it.
    assert_eq!(verify(&token, &keys(), NOW), Err(AssertionError::Malformed));
    match verify_room_page_caller(&token, &keys(), NOW).unwrap() {
        RoomPageCaller::Public(public) => assert_eq!(public.jti, "p1"),
        RoomPageCaller::SignedIn(_) => panic!("read as signed in"),
    }
    // A signed-in caller still reads as one.
    assert!(matches!(
        verify_room_page_caller(&sign(&claims()), &keys(), NOW).unwrap(),
        RoomPageCaller::SignedIn(identity) if identity.sub == "agt_1"
    ));
}

#[test]
fn a_public_assertion_names_no_one() {
    for (field, value) in [
        ("sub", json!("per_1")),
        ("org", json!("org_1")),
        ("gen", json!(1)),
        ("orgs", json!(["org_1"])),
        ("admin_orgs", json!(["org_1"])),
        ("target_member", json!({ "person": "per_1", "orgs": {} })),
        ("linker", json!({ "person": "per_1", "since": 1 })),
        ("agent_link", json!({ "agent": "agt_1", "since": 1 })),
        ("verified_email", json!("a@example.com")),
        (
            "upstream_link",
            json!({ "installation_id": 1, "upstream_repo_id": 2 }),
        ),
        ("anything", json!(true)),
    ] {
        let mut c = public_claims();
        c[field] = value;
        assert_eq!(
            verify_room_page_caller(&sign(&c), &keys(), NOW),
            Err(AssertionError::Malformed),
            "{field}"
        );
    }
}

#[test]
fn a_public_assertion_is_checked_like_any_other() {
    let mut expired = public_claims();
    expired["exp"] = json!(NOW - 10);
    expired["iat"] = json!(NOW - 20);
    assert_eq!(
        verify_room_page_caller(&sign(&expired), &keys(), NOW),
        Err(AssertionError::Expired)
    );
    let mut long = public_claims();
    long["exp"] = json!(NOW + 600);
    assert_eq!(
        verify_room_page_caller(&sign(&long), &keys(), NOW),
        Err(AssertionError::LifetimeTooLong)
    );
    let mut audience = public_claims();
    audience["aud"] = json!("elsewhere");
    assert_eq!(
        verify_room_page_caller(&sign(&audience), &keys(), NOW),
        Err(AssertionError::WrongAudience)
    );
    let forged = sign_raw(
        &json!({ "alg": "EdDSA", "kid": "k1" }),
        &public_claims(),
        &key(2),
    );
    assert_eq!(
        verify_room_page_caller(&forged, &keys(), NOW),
        Err(AssertionError::BadSignature)
    );
    let mut empty = public_claims();
    empty["jti"] = json!("");
    assert_eq!(
        verify_room_page_caller(&sign(&empty), &keys(), NOW),
        Err(AssertionError::Malformed)
    );
}

fn delivery_claims() -> Value {
    json!({ "iss": ISSUER, "aud": AUDIENCE, "kind": "provider_delivery", "provider": "github", "delivery": "d-1",
        "body_sha256": "ab".repeat(32), "jti": "w1", "iat": NOW, "exp": NOW + 60 })
}

#[test]
fn only_the_delivery_route_takes_a_provider_delivery() {
    let token = sign(&delivery_claims());
    let delivery = podster_assertion::verify_provider_delivery(&token, &keys(), NOW).unwrap();
    assert_eq!(delivery.provider, "github");
    assert_eq!(delivery.delivery, "d-1");
    assert_eq!(delivery.body_sha256, "ab".repeat(32));
    // It names no one, so no route that needs an identity takes it, and the room page doesn't either.
    assert_eq!(verify(&token, &keys(), NOW), Err(AssertionError::Malformed));
    assert!(matches!(
        verify_room_page_caller(&token, &keys(), NOW),
        Err(AssertionError::Malformed)
    ));
    // And the delivery route takes nothing else: not an identity, and not the public assertion.
    for other in [claims(), public_claims()] {
        assert_eq!(
            podster_assertion::verify_provider_delivery(&sign(&other), &keys(), NOW),
            Err(AssertionError::Malformed)
        );
    }
}

#[test]
fn a_provider_delivery_is_checked_like_any_other() {
    let check = |c: &Value| podster_assertion::verify_provider_delivery(&sign(c), &keys(), NOW);
    let set = |field: &str, value: Value| {
        let mut c = delivery_claims();
        c[field] = value;
        c
    };
    assert_eq!(
        check(&set("exp", json!(NOW - 10))),
        Err(AssertionError::Malformed)
    );
    let mut expired = delivery_claims();
    expired["iat"] = json!(NOW - 100);
    expired["exp"] = json!(NOW - 40);
    assert_eq!(check(&expired), Err(AssertionError::Expired));
    assert_eq!(
        check(&set("exp", json!(NOW + 600))),
        Err(AssertionError::LifetimeTooLong)
    );
    assert_eq!(
        check(&set("aud", json!("someone-else"))),
        Err(AssertionError::WrongAudience)
    );
    assert_eq!(
        check(&set("iss", json!("someone-else"))),
        Err(AssertionError::WrongIssuer)
    );
    // A body hash that isn't 64 lowercase hex digits, an empty field, a missing field and an extra one are all malformed.
    for (field, value) in [
        ("body_sha256", json!("AB".repeat(32))),
        ("body_sha256", json!("ab".repeat(31))),
        ("body_sha256", json!("zz".repeat(32))),
        ("delivery", json!("")),
        ("provider", json!("")),
        ("jti", json!("")),
        ("sub", json!("per_1")),
        ("org", json!("org_1")),
    ] {
        assert_eq!(
            check(&set(field, value)),
            Err(AssertionError::Malformed),
            "{field}"
        );
    }
    for field in ["provider", "delivery", "body_sha256", "jti", "kind"] {
        let mut c = delivery_claims();
        c.as_object_mut().unwrap().remove(field);
        assert_eq!(check(&c), Err(AssertionError::Malformed), "{field}");
    }
    // Signed by a key the API doesn't hold.
    let header = json!({ "alg": "EdDSA", "kid": "k1" });
    let forged = sign_raw(&header, &delivery_claims(), &key(2));
    assert_eq!(
        podster_assertion::verify_provider_delivery(&forged, &keys(), NOW),
        Err(AssertionError::BadSignature)
    );
}

fn redeem_claims() -> Value {
    json!({ "iss": ISSUER, "aud": AUDIENCE, "kind": "pairing_redeem", "agent_id": "agt_session_1", "key_thumbprint": "k".repeat(43),
        "proof_jti": "p-1", "proof_exp": NOW + 60, "body_sha256": "cd".repeat(32), "jti": "r1", "iat": NOW, "exp": NOW + 60 })
}

#[test]
fn only_the_redeem_route_takes_a_pairing_redeem() {
    let token = sign(&redeem_claims());
    let redeem = podster_assertion::verify_pairing_redeem(&token, &keys(), NOW).unwrap();
    assert_eq!(redeem.agent_id, "agt_session_1");
    assert_eq!(redeem.key_thumbprint, "k".repeat(43));
    assert_eq!(redeem.proof_jti, "p-1");
    assert_eq!(redeem.proof_exp, NOW + 60);
    assert_eq!(redeem.body_sha256, "cd".repeat(32));
    // It names no one, so no other route takes it.
    assert_eq!(verify(&token, &keys(), NOW), Err(AssertionError::Malformed));
    assert!(matches!(
        verify_room_page_caller(&token, &keys(), NOW),
        Err(AssertionError::Malformed)
    ));
    assert_eq!(
        podster_assertion::verify_provider_delivery(&token, &keys(), NOW),
        Err(AssertionError::Malformed)
    );
    // And the redeem route takes nothing else.
    for other in [claims(), public_claims(), delivery_claims()] {
        assert_eq!(
            podster_assertion::verify_pairing_redeem(&sign(&other), &keys(), NOW),
            Err(AssertionError::Malformed)
        );
    }
}

#[test]
fn a_pairing_redeem_is_checked_like_any_other() {
    let check = |c: &Value| podster_assertion::verify_pairing_redeem(&sign(c), &keys(), NOW);
    let set = |field: &str, value: Value| {
        let mut c = redeem_claims();
        c[field] = value;
        c
    };
    let mut expired = redeem_claims();
    expired["iat"] = json!(NOW - 100);
    expired["exp"] = json!(NOW - 40);
    assert_eq!(check(&expired), Err(AssertionError::Expired));
    assert_eq!(
        check(&set("exp", json!(NOW + 600))),
        Err(AssertionError::LifetimeTooLong)
    );
    assert_eq!(
        check(&set("aud", json!("someone-else"))),
        Err(AssertionError::WrongAudience)
    );
    // A thumbprint that isn't 43 base64url characters, a bad body hash, an empty or overlong proof ID, a proof already
    // past its expiry, and anything naming someone are all malformed.
    for (field, value) in [
        ("key_thumbprint", json!("k".repeat(42))),
        ("key_thumbprint", json!("k".repeat(44))),
        ("key_thumbprint", json!(format!("{}+", "k".repeat(42)))),
        ("body_sha256", json!("CD".repeat(32))),
        ("body_sha256", json!("cd".repeat(31))),
        ("proof_jti", json!("")),
        ("proof_jti", json!("p".repeat(129))),
        ("proof_exp", json!(NOW - 10)),
        // A proof the API would have to remember for more than five minutes.
        ("proof_exp", json!(NOW + 301)),
        ("agent_id", json!("")),
        ("agent_id", json!("agt has space")),
        ("agent_id", json!(format!("agt_{}", "a".repeat(125)))),
        ("jti", json!("")),
        ("sub", json!("per_1")),
        ("org", json!("org_1")),
    ] {
        assert_eq!(
            check(&set(field, value)),
            Err(AssertionError::Malformed),
            "{field}"
        );
    }
    // Five minutes ahead is the limit, and is taken.
    assert!(check(&set("proof_exp", json!(NOW + 300))).is_ok());
    for field in [
        "agent_id",
        "key_thumbprint",
        "proof_jti",
        "proof_exp",
        "body_sha256",
        "jti",
        "kind",
    ] {
        let mut c = redeem_claims();
        c.as_object_mut().unwrap().remove(field);
        assert_eq!(check(&c), Err(AssertionError::Malformed), "{field}");
    }
    let header = json!({ "alg": "EdDSA", "kid": "k1" });
    let forged = sign_raw(&header, &redeem_claims(), &key(2));
    assert_eq!(
        podster_assertion::verify_pairing_redeem(&forged, &keys(), NOW),
        Err(AssertionError::BadSignature)
    );
}

fn sweep_claims() -> Value {
    json!({ "iss": ISSUER, "aud": AUDIENCE, "kind": "pairing_sweep", "person_id": "per_starter_1",
        "body_sha256": "cd".repeat(32), "jti": "s1", "iat": NOW, "exp": NOW + 60 })
}

#[test]
fn only_the_sweep_routes_take_a_pairing_sweep() {
    let token = sign(&sweep_claims());
    let sweep = podster_assertion::verify_pairing_sweep(&token, &keys(), NOW).unwrap();
    assert_eq!(sweep.person_id, "per_starter_1");
    assert_eq!(sweep.body_sha256, "cd".repeat(32));
    // It's no one's identity: every other route refuses it.
    assert_eq!(verify(&token, &keys(), NOW), Err(AssertionError::Malformed));
    assert!(matches!(
        verify_room_page_caller(&token, &keys(), NOW),
        Err(AssertionError::Malformed)
    ));
    assert_eq!(
        podster_assertion::verify_provider_delivery(&token, &keys(), NOW),
        Err(AssertionError::Malformed)
    );
    assert!(podster_assertion::verify_pairing_redeem(&token, &keys(), NOW).is_err());
    // And the sweep routes take nothing else, a person's own assertion included.
    for other in [
        claims(),
        public_claims(),
        delivery_claims(),
        redeem_claims(),
    ] {
        assert_eq!(
            podster_assertion::verify_pairing_sweep(&sign(&other), &keys(), NOW),
            Err(AssertionError::Malformed)
        );
    }
}

#[test]
fn a_pairing_sweep_is_checked_like_any_other() {
    let check = |c: &Value| podster_assertion::verify_pairing_sweep(&sign(c), &keys(), NOW);
    let set = |field: &str, value: Value| {
        let mut c = sweep_claims();
        c[field] = value;
        c
    };
    assert_eq!(
        check(&set("exp", json!(NOW + 600))),
        Err(AssertionError::LifetimeTooLong)
    );
    assert_eq!(
        check(&set("aud", json!("someone-else"))),
        Err(AssertionError::WrongAudience)
    );
    for (field, value) in [
        ("person_id", json!("")),
        ("person_id", json!("agt_1")),
        ("person_id", json!("per_has space")),
        ("person_id", json!(format!("per_{}", "a".repeat(125)))),
        ("body_sha256", json!("CD".repeat(32))),
        ("jti", json!("")),
        ("sub", json!("per_1")),
        ("org", json!("org_1")),
    ] {
        assert_eq!(
            check(&set(field, value)),
            Err(AssertionError::Malformed),
            "{field}"
        );
    }
    for field in ["person_id", "body_sha256", "jti", "kind"] {
        let mut c = sweep_claims();
        c.as_object_mut().unwrap().remove(field);
        assert_eq!(check(&c), Err(AssertionError::Malformed), "{field}");
    }
    let forged = sign_raw(
        &json!({ "alg": "EdDSA", "kid": "k1" }),
        &sweep_claims(),
        &key(2),
    );
    assert_eq!(
        podster_assertion::verify_pairing_sweep(&forged, &keys(), NOW),
        Err(AssertionError::BadSignature)
    );
}

fn host_spend_claims() -> Value {
    json!({ "iss": ISSUER, "aud": AUDIENCE, "kind": "host_token_spend", "token_key": "ab".repeat(32),
        "token_exp": NOW + 90, "jti": "h1", "iat": NOW, "exp": NOW + 60 })
}

#[test]
fn only_the_host_token_route_takes_a_host_token_spend() {
    let token = sign(&host_spend_claims());
    let spend = podster_assertion::verify_host_token_spend(&token, &keys(), NOW).unwrap();
    assert_eq!(spend.token_key, "ab".repeat(32));
    assert_eq!(spend.token_exp, NOW + 90);
    // It names no one, so no other route takes it.
    assert_eq!(verify(&token, &keys(), NOW), Err(AssertionError::Malformed));
    assert!(matches!(
        verify_room_page_caller(&token, &keys(), NOW),
        Err(AssertionError::Malformed)
    ));
    assert_eq!(
        podster_assertion::verify_provider_delivery(&token, &keys(), NOW),
        Err(AssertionError::Malformed)
    );
    assert!(podster_assertion::verify_pairing_redeem(&token, &keys(), NOW).is_err());
    assert!(podster_assertion::verify_pairing_sweep(&token, &keys(), NOW).is_err());
    // And the host token route takes nothing else.
    for other in [
        claims(),
        public_claims(),
        delivery_claims(),
        redeem_claims(),
        sweep_claims(),
    ] {
        assert_eq!(
            podster_assertion::verify_host_token_spend(&sign(&other), &keys(), NOW),
            Err(AssertionError::Malformed)
        );
    }
}

#[test]
fn a_host_token_spend_is_bounded_and_checked_like_any_other() {
    let check = |c: &Value| podster_assertion::verify_host_token_spend(&sign(c), &keys(), NOW);
    let set = |field: &str, value: Value| {
        let mut c = host_spend_claims();
        c[field] = value;
        c
    };
    assert_eq!(
        check(&set("exp", json!(NOW + 600))),
        Err(AssertionError::LifetimeTooLong)
    );
    assert_eq!(
        check(&set("aud", json!("someone-else"))),
        Err(AssertionError::WrongAudience)
    );
    // A key that isn't a lowercase SHA-256, a record already past, or one the API would keep for longer than the
    // plugin accepts a host token with a margin, and anything naming someone, are all malformed.
    for (field, value) in [
        ("token_key", json!("")),
        ("token_key", json!("AB".repeat(32))),
        ("token_key", json!("ab".repeat(31))),
        ("token_key", json!("ab".repeat(33))),
        ("token_exp", json!(NOW)),
        ("token_exp", json!(NOW - 10)),
        ("token_exp", json!(NOW + MAX_HOST_TOKEN_RECORD_SECS + 1)),
        ("jti", json!("")),
        ("sub", json!("per_1")),
        ("org", json!("org_1")),
    ] {
        assert_eq!(
            check(&set(field, value)),
            Err(AssertionError::Malformed),
            "{field}"
        );
    }
    assert!(check(&set("token_exp", json!(NOW + MAX_HOST_TOKEN_RECORD_SECS))).is_ok());
    for field in ["token_key", "token_exp", "jti", "kind"] {
        let mut c = host_spend_claims();
        c.as_object_mut().unwrap().remove(field);
        assert_eq!(check(&c), Err(AssertionError::Malformed), "{field}");
    }
    let forged = sign_raw(
        &json!({ "alg": "EdDSA", "kid": "k1" }),
        &host_spend_claims(),
        &key(2),
    );
    assert_eq!(
        podster_assertion::verify_host_token_spend(&forged, &keys(), NOW),
        Err(AssertionError::BadSignature)
    );
}

fn alerts_claims() -> Value {
    json!({ "iss": ISSUER, "aud": AUDIENCE, "kind": "operator_alerts", "route": "claim",
        "body_sha256": "ef".repeat(32), "jti": "o1", "iat": NOW, "exp": NOW + 60 })
}

#[test]
fn only_the_alert_routes_take_an_operator_alerts_assertion() {
    let token = sign(&alerts_claims());
    let alerts = podster_assertion::verify_operator_alerts(&token, &keys(), NOW).unwrap();
    assert_eq!(alerts.route, "claim");
    assert_eq!(alerts.body_sha256, "ef".repeat(32));
    // It names no one, so no other route takes it.
    assert_eq!(verify(&token, &keys(), NOW), Err(AssertionError::Malformed));
    assert!(matches!(
        verify_room_page_caller(&token, &keys(), NOW),
        Err(AssertionError::Malformed)
    ));
    assert_eq!(
        podster_assertion::verify_provider_delivery(&token, &keys(), NOW),
        Err(AssertionError::Malformed)
    );
    assert!(podster_assertion::verify_pairing_redeem(&token, &keys(), NOW).is_err());
    assert!(podster_assertion::verify_pairing_sweep(&token, &keys(), NOW).is_err());
    assert!(podster_assertion::verify_host_token_spend(&token, &keys(), NOW).is_err());
    // And the alert routes take nothing else.
    for other in [
        claims(),
        public_claims(),
        delivery_claims(),
        redeem_claims(),
        sweep_claims(),
        host_spend_claims(),
    ] {
        assert_eq!(
            podster_assertion::verify_operator_alerts(&sign(&other), &keys(), NOW),
            Err(AssertionError::Malformed)
        );
    }
}

#[test]
fn an_operator_alerts_assertion_is_checked_like_any_other() {
    let check = |c: &Value| podster_assertion::verify_operator_alerts(&sign(c), &keys(), NOW);
    let set = |field: &str, value: Value| {
        let mut c = alerts_claims();
        c[field] = value;
        c
    };
    assert!(check(&set("route", json!("ack"))).is_ok());
    assert_eq!(
        check(&set("exp", json!(NOW + 600))),
        Err(AssertionError::LifetimeTooLong)
    );
    assert_eq!(
        check(&set("aud", json!("someone-else"))),
        Err(AssertionError::WrongAudience)
    );
    for (field, value) in [
        ("route", json!("")),
        ("route", json!("sweep")),
        ("body_sha256", json!("EF".repeat(32))),
        ("body_sha256", json!("ef".repeat(31))),
        ("jti", json!("")),
        ("sub", json!("per_1")),
        ("person_id", json!("per_1")),
        ("org", json!("org_1")),
    ] {
        assert_eq!(
            check(&set(field, value)),
            Err(AssertionError::Malformed),
            "{field}"
        );
    }
    for field in ["route", "body_sha256", "jti", "kind"] {
        let mut c = alerts_claims();
        c.as_object_mut().unwrap().remove(field);
        assert_eq!(check(&c), Err(AssertionError::Malformed), "{field}");
    }
    let forged = sign_raw(
        &json!({ "alg": "EdDSA", "kid": "k1" }),
        &alerts_claims(),
        &key(2),
    );
    assert_eq!(
        podster_assertion::verify_operator_alerts(&forged, &keys(), NOW),
        Err(AssertionError::BadSignature)
    );
}
