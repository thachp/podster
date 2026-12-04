//! What Podster may send to Stripe, and what it takes back (issue 846, docs/spec/PAID-TASKS.md sections 3.1 and 4.5;
//! slice P3). No I/O: `apps/api/src/stripe.rs` sends what this builds.
//!
//! - **One host, one version.** Every call goes to [`BASE`], `https://api.stripe.com`, with [`STRIPE_VERSION`] pinned in
//!   the `Stripe-Version` header, so the Dashboard's default version never changes what Podster reads. Nothing a client
//!   or a payload sends can name another host: a path is built here from a fixed template and an ID of a fixed shape.
//! - **Test keys only.** [`test_key`] takes a key only if it's a restricted test key, `rk_test_…`. Any other key, a live
//!   one, a secret `sk_…` one or none, refuses every call. Taking that out is a code change that needs the owner's live
//!   ruling.
//! - **Idempotent writes.** Every write carries an `Idempotency-Key` built by [`idempotency_key`] from Podster's own record
//!   ID and a step's name, never from an email or a name, so a retried step makes one Stripe object, and Stripe refuses a
//!   retry whose parameters changed.
//! - **Answers are checked.** [`read_answer_matches`] takes a read only if Stripe answered with the object asked for, of
//!   the kind asked for, in test mode.
//!
//! The pinned version is the newest the docs named on 2026-12-03. The spike of that day saw Stripe's test mode accept it,
//! and an idempotency key of this shape, colons included (docs/spec/PAID-TASKS.md section 9).

/// Stripe's API. The only host this module builds a URL for.
pub const BASE: &str = "https://api.stripe.com";
/// The API version every call pins.
pub const STRIPE_VERSION: &str = "2026-11-18.endive";
/// The only key prefix taken: a restricted key in a sandbox or test mode.
pub const TEST_KEY_PREFIX: &str = "rk_test_";
/// Stripe's keys are a few dozen to a little over a hundred characters. Anything outside this isn't a key.
const MIN_KEY_BYTES: usize = 24;
const MAX_KEY_BYTES: usize = 255;
/// Stripe keeps an idempotency key up to 255 characters.
const MAX_IDEMPOTENCY_KEY_BYTES: usize = 255;
const MAX_ID_BYTES: usize = 255;

/// The key, if it's a restricted test key and nothing else. A live key, a secret key, a padded or malformed key, or
/// none, is `None`, and every call refuses.
pub fn test_key(key: Option<&str>) -> Option<&str> {
    let key = key?;
    let rest = key.strip_prefix(TEST_KEY_PREFIX)?;
    ((MIN_KEY_BYTES..=MAX_KEY_BYTES).contains(&key.len())
        && rest.bytes().all(|b| b.is_ascii_alphanumeric()))
    .then_some(key)
}

/// `<prefix>_<letters, digits, _>`, the shape of a Stripe or Podster ID. Nothing that could leave a URL path segment.
fn is_id_with(value: &str, prefix: &str) -> bool {
    value.len() <= MAX_ID_BYTES
        && value.strip_prefix(prefix).is_some_and(|rest| {
            rest.strip_prefix('_').is_some_and(|rest| {
                !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
            })
        })
}

/// The Stripe-side idempotency key for one step of one of Podster's records: `podster:<record>:<step>`. The record is
/// Podster's own ID (`pay_…` for a task's payment, `per_…` for a person's payout account) and the step a fixed lower-case
/// name, so the key carries no email, name or amount. `None` for anything else.
pub fn idempotency_key(record_id: &str, step: &str) -> Option<String> {
    let record_ok =
        ["pay", "per"].iter().any(|p| is_id_with(record_id, p)) && record_id.len() <= 128;
    let step_ok = (1..=32).contains(&step.len())
        && step.bytes().next().is_some_and(|b| b.is_ascii_lowercase())
        && step
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_');
    let key = format!("podster:{record_id}:{step}");
    (record_ok && step_ok && key.len() <= MAX_IDEMPOTENCY_KEY_BYTES).then_some(key)
}

/// The objects a room reads back for a task's payment record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReadKind {
    CheckoutSession,
    PaymentIntent,
    Transfer,
}

impl ReadKind {
    /// The ID prefix Stripe gives this kind.
    fn prefix(self) -> &'static str {
        match self {
            ReadKind::CheckoutSession => "cs",
            ReadKind::PaymentIntent => "pi",
            ReadKind::Transfer => "tr",
        }
    }

    /// The `object` Stripe answers with for this kind.
    pub fn object(self) -> &'static str {
        match self {
            ReadKind::CheckoutSession => "checkout.session",
            ReadKind::PaymentIntent => "payment_intent",
            ReadKind::Transfer => "transfer",
        }
    }

    /// The path that reads one object of this kind, or `None` if the ID isn't one.
    pub fn path(self, id: &str) -> Option<String> {
        if !is_id_with(id, self.prefix()) {
            return None;
        }
        Some(match self {
            ReadKind::CheckoutSession => format!("/v1/checkout/sessions/{id}"),
            ReadKind::PaymentIntent => format!("/v1/payment_intents/{id}"),
            ReadKind::Transfer => format!("/v1/transfers/{id}"),
        })
    }
}

/// Whether a read's answer is the object asked for, of that kind, and in test mode. A live object is never taken.
pub fn read_answer_matches(kind: ReadKind, id: &str, answer: &Answer<'_>) -> bool {
    answer.id == Some(id) && answer.object == Some(kind.object()) && answer.livemode == Some(false)
}

/// Whether a write's answer is a test-mode object, as a read's must be: it names an object, and says `livemode: false`.
/// A live object, or an answer that doesn't say, is never taken.
pub fn write_answer_matches(answer: &Answer<'_>) -> bool {
    answer.id.is_some_and(|id| !id.is_empty()) && answer.livemode == Some(false)
}

/// The three fields a read's answer is checked by, taken out of Stripe's JSON by the caller, so this crate needs no JSON
/// library.
#[derive(Debug, Clone, Copy, Default)]
pub struct Answer<'a> {
    pub id: Option<&'a str>,
    pub object: Option<&'a str>,
    pub livemode: Option<bool>,
}

/// A form body as Stripe takes one, `application/x-www-form-urlencoded`, with every byte outside the unreserved set
/// percent-encoded.
pub fn form_body(fields: &[(&str, &str)]) -> String {
    fn encode(out: &mut String, text: &str) {
        for b in text.bytes() {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                out.push(b as char);
            } else {
                out.push_str(&format!("%{b:02X}"));
            }
        }
    }
    let mut out = String::new();
    for (i, (name, value)) in fields.iter().enumerate() {
        if i > 0 {
            out.push('&');
        }
        encode(&mut out, name);
        out.push('=');
        encode(&mut out, value);
    }
    out
}

/// One call to Stripe, ready to send: the full URL and the headers, the key's included. A write has a body and an
/// idempotency key; a read has neither.
#[derive(Debug, PartialEq, Eq)]
pub struct Call {
    pub method: &'static str,
    pub url: String,
    pub headers: Vec<(&'static str, String)>,
    pub body: Option<String>,
}

fn headers(key: &str) -> Vec<(&'static str, String)> {
    vec![
        ("authorization", format!("Bearer {key}")),
        ("stripe-version", STRIPE_VERSION.to_string()),
        ("user-agent", "podster-payments".to_string()),
    ]
}

/// A read of one object, or `None` if the key isn't a test key or the ID isn't one of that kind.
pub fn read(key: Option<&str>, kind: ReadKind, id: &str) -> Option<Call> {
    let key = test_key(key)?;
    Some(Call {
        method: "GET",
        url: format!("{BASE}{}", kind.path(id)?),
        headers: headers(key),
        body: None,
    })
}

/// A write to a fixed path, or `None` if the key isn't a test key, the path isn't one of Stripe's `/v1/…` paths made of
/// plain segments, or there's no idempotency key. Slices P4 to P7 make the writes.
pub fn write(
    key: Option<&str>,
    path: &str,
    fields: &[(&str, &str)],
    idempotency_key: &str,
) -> Option<Call> {
    let key = test_key(key)?;
    let path_ok = path.strip_prefix("/v1/").is_some_and(|rest| {
        !rest.is_empty()
            && rest.split('/').all(|seg| {
                !seg.is_empty() && seg.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
            })
    });
    let key_ok = idempotency_key.starts_with("podster:")
        && idempotency_key.len() <= MAX_IDEMPOTENCY_KEY_BYTES;
    if !path_ok || !key_ok {
        return None;
    }
    let mut headers = headers(key);
    headers.push((
        "content-type",
        "application/x-www-form-urlencoded".to_string(),
    ));
    headers.push(("idempotency-key", idempotency_key.to_string()));
    Some(Call {
        method: "POST",
        url: format!("{BASE}{path}"),
        headers,
        body: Some(form_body(fields)),
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    // Made-up keys, split so no line holds a whole key-shaped string for a secret scanner to take for a real one.
    const KEY: &str = concat!("rk_", "test_51Fake0000000000000000000000");

    #[test]
    fn only_a_restricted_test_key_is_taken() {
        assert_eq!(test_key(Some(KEY)), Some(KEY));
        for bad in [
            None,
            Some(""),
            Some(concat!("rk_", "live_51Fake0000000000000000000000")),
            Some(concat!("sk_", "test_51Fake0000000000000000000000")),
            Some(concat!("sk_", "live_51Fake0000000000000000000000")),
            Some(concat!("pk_", "test_51Fake0000000000000000000000")),
            Some(concat!(" rk_", "test_51Fake0000000000000000000000")),
            Some(concat!("rk_", "test_51Fake0000000000000000000000\n")),
            Some(concat!("rk_", "test_51Fake 000000000000000000000")),
            Some(concat!("RK_", "TEST_51Fake0000000000000000000000")),
            Some("rk_test_"),
            Some(concat!("rk_", "test_short")),
        ] {
            assert_eq!(test_key(bad), None, "{bad:?}");
        }
        let long = format!("rk_test_{}", "a".repeat(300));
        assert_eq!(test_key(Some(&long)), None);
    }

    #[test]
    fn no_call_is_made_without_a_test_key() {
        for bad in [
            None,
            Some(concat!("rk_", "live_51Fake0000000000000000000000")),
            Some(concat!("sk_", "test_51Fake0000000000000000000000")),
        ] {
            assert_eq!(read(bad, ReadKind::PaymentIntent, "pi_1"), None);
            assert_eq!(
                write(bad, "/v1/accounts", &[], "podster:per_A1:create_account"),
                None
            );
        }
    }

    #[test]
    fn a_read_goes_to_stripe_with_the_pinned_version() {
        let call = read(Some(KEY), ReadKind::CheckoutSession, "cs_test_a1B2").unwrap();
        assert_eq!(call.method, "GET");
        assert_eq!(
            call.url,
            "https://api.stripe.com/v1/checkout/sessions/cs_test_a1B2"
        );
        assert_eq!(call.body, None);
        assert!(call
            .headers
            .contains(&("stripe-version", STRIPE_VERSION.to_string())));
        assert!(call
            .headers
            .contains(&("authorization", format!("Bearer {KEY}"))));
        assert!(!call.headers.iter().any(|(n, _)| *n == "idempotency-key"));
        assert_eq!(
            read(Some(KEY), ReadKind::PaymentIntent, "pi_9")
                .unwrap()
                .url,
            "https://api.stripe.com/v1/payment_intents/pi_9"
        );
        assert_eq!(
            read(Some(KEY), ReadKind::Transfer, "tr_9").unwrap().url,
            "https://api.stripe.com/v1/transfers/tr_9"
        );
    }

    #[test]
    fn an_id_of_another_kind_or_shape_makes_no_read() {
        for (kind, id) in [
            (ReadKind::CheckoutSession, "pi_1"),
            (ReadKind::PaymentIntent, "pi_"),
            (ReadKind::PaymentIntent, "pi_1/../../v1/balance"),
            (ReadKind::PaymentIntent, "pi_1?expand=x"),
            (ReadKind::PaymentIntent, "pi_1%2F"),
            (ReadKind::Transfer, "tr_1.evil.example"),
            (ReadKind::Transfer, ""),
        ] {
            assert_eq!(read(Some(KEY), kind, id), None, "{id}");
        }
    }

    #[test]
    fn a_write_is_idempotent_and_form_encoded() {
        let key = idempotency_key("pay_0123456789abcdef0123456789abcdef", "checkout").unwrap();
        assert_eq!(key, "podster:pay_0123456789abcdef0123456789abcdef:checkout");
        let call = write(
            Some(KEY),
            "/v1/checkout/sessions",
            &[("mode", "payment"), ("metadata[a b]", "x&y=z")],
            &key,
        )
        .unwrap();
        assert_eq!(call.method, "POST");
        assert_eq!(call.url, "https://api.stripe.com/v1/checkout/sessions");
        assert_eq!(
            call.body.as_deref(),
            Some("mode=payment&metadata%5Ba%20b%5D=x%26y%3Dz")
        );
        assert!(call.headers.contains(&("idempotency-key", key.clone())));
        assert!(call.headers.contains(&(
            "content-type",
            "application/x-www-form-urlencoded".to_string()
        )));
        // No key, a key Podster didn't make, or a path that isn't Stripe's plain `/v1/…`.
        assert_eq!(write(Some(KEY), "/v1/checkout/sessions", &[], ""), None);
        assert_eq!(
            write(
                Some(KEY),
                "/v1/checkout/sessions",
                &[],
                "someone@example.com"
            ),
            None
        );
        for path in [
            "/v2/core/accounts",
            "/v1/",
            "/v1//x",
            "/v1/../x",
            "https://evil.example/v1/x",
            "/v1/x?y=1",
        ] {
            assert_eq!(write(Some(KEY), path, &[], &key), None, "{path}");
        }
    }

    #[test]
    fn an_idempotency_key_is_ids_and_a_step_only() {
        assert!(idempotency_key("per_AbC123", "create_account").is_some());
        for (record, step) in [
            ("someone@example.com", "checkout"),
            ("pay_1", ""),
            ("pay_1", "Checkout"),
            ("pay_1", "check out"),
            ("pay_1", "1checkout"),
            ("acct_1", "checkout"),
            ("pay_", "checkout"),
            ("pay_1:x", "checkout"),
        ] {
            assert_eq!(idempotency_key(record, step), None, "{record} {step}");
        }
        // The same record and step always make the same key, so a retry is the same Stripe request.
        assert_eq!(
            idempotency_key("pay_1", "transfer"),
            idempotency_key("pay_1", "transfer")
        );
        assert_ne!(
            idempotency_key("pay_1", "transfer"),
            idempotency_key("pay_1", "refund")
        );
    }

    #[test]
    fn a_read_is_taken_only_as_the_test_mode_object_asked_for() {
        let good = Answer {
            id: Some("pi_1"),
            object: Some("payment_intent"),
            livemode: Some(false),
        };
        assert!(read_answer_matches(ReadKind::PaymentIntent, "pi_1", &good));
        assert!(!read_answer_matches(ReadKind::PaymentIntent, "pi_2", &good));
        assert!(!read_answer_matches(ReadKind::Transfer, "pi_1", &good));
        assert!(!read_answer_matches(
            ReadKind::PaymentIntent,
            "pi_1",
            &Answer {
                livemode: Some(true),
                ..good
            }
        ));
        assert!(!read_answer_matches(
            ReadKind::PaymentIntent,
            "pi_1",
            &Answer {
                livemode: None,
                ..good
            }
        ));
        assert!(!read_answer_matches(
            ReadKind::PaymentIntent,
            "pi_1",
            &Answer::default()
        ));
    }

    #[test]
    fn a_write_is_taken_only_as_a_test_mode_object() {
        let good = Answer {
            id: Some("tr_1"),
            object: Some("transfer"),
            livemode: Some(false),
        };
        assert!(write_answer_matches(&good));
        for bad in [
            Answer {
                livemode: Some(true),
                ..good
            },
            Answer {
                livemode: None,
                ..good
            },
            Answer { id: None, ..good },
            Answer {
                id: Some(""),
                ..good
            },
            Answer::default(),
        ] {
            assert!(!write_answer_matches(&bad), "{bad:?}");
        }
    }
}
