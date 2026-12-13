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
/// Podster's own ID (`pay_…` for a task's payment, `per_…` for a person's payout account, `ird_…` for a room's round of
/// idea rewards, `irw_…` for one idea's reward, slice R7) and the step a fixed lower-case name, so the key carries no email, name or amount. `None` for anything
/// else.
pub fn idempotency_key(record_id: &str, step: &str) -> Option<String> {
    let record_ok = ["pay", "per", "ird", "irw"]
        .iter()
        .any(|p| is_id_with(record_id, p))
        && record_id.len() <= 128;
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
    /// A person's connected account (slice P4).
    Account,
    /// A refund Podster made (slice P7), read back until it settles.
    Refund,
    /// A task's charge (slice P7), read for a dispute: a card's `ch_`, an ACH debit's `py_`.
    Charge,
    /// A dispute a nudge named (slice P8), read only for the charge and PaymentIntent it's on, so the nudge can be routed.
    Dispute,
}

impl ReadKind {
    /// The ID prefix Stripe gives this kind.
    fn prefix(self) -> &'static str {
        match self {
            ReadKind::CheckoutSession => "cs",
            ReadKind::PaymentIntent => "pi",
            ReadKind::Transfer => "tr",
            ReadKind::Account => "acct",
            ReadKind::Refund => "re",
            ReadKind::Charge => "ch",
            ReadKind::Dispute => "dp",
        }
    }

    /// The `object` Stripe answers with for this kind.
    pub fn object(self) -> &'static str {
        match self {
            ReadKind::CheckoutSession => "checkout.session",
            ReadKind::PaymentIntent => "payment_intent",
            ReadKind::Transfer => "transfer",
            ReadKind::Account => "account",
            ReadKind::Refund => "refund",
            ReadKind::Charge => "charge",
            ReadKind::Dispute => "dispute",
        }
    }

    /// The path that reads one object of this kind, or `None` if the ID isn't one.
    pub fn path(self, id: &str) -> Option<String> {
        let shaped = match self {
            // An ACH Direct Debit's charge is a `py_` (ruling 43); it's read at the same path as a card's.
            ReadKind::Charge => is_id_with(id, "ch") || is_id_with(id, "py"),
            _ => is_id_with(id, self.prefix()),
        };
        if !shaped {
            return None;
        }
        Some(match self {
            ReadKind::CheckoutSession => format!("/v1/checkout/sessions/{id}"),
            ReadKind::PaymentIntent => format!("/v1/payment_intents/{id}"),
            ReadKind::Transfer => format!("/v1/transfers/{id}"),
            ReadKind::Account => format!("/v1/accounts/{id}"),
            ReadKind::Refund => format!("/v1/refunds/{id}"),
            ReadKind::Charge => format!("/v1/charges/{id}"),
            ReadKind::Dispute => format!("/v1/disputes/{id}"),
        })
    }
}

/// The lists a room reads for a task's payment record (slice P8): the transfers Stripe holds for its `transfer_group`
/// (the record's own ID), to settle a transfer whose outcome is unknown, and the disputes on its charge, to tell an open
/// dispute from one won or lost. Slice P8b adds the refunds of a charge, so an operator's close sees every refund made in
/// Stripe's Dashboard settled. Each is filtered by one ID of a fixed shape, and at most [`LIST_LIMIT`] long.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ListKind {
    TransfersByGroup,
    DisputesByCharge,
    RefundsByCharge,
}

/// The most items a list asks for. More than one transfer or a handful of disputes is already a case for an operator.
pub const LIST_LIMIT: u32 = 10;

impl ListKind {
    /// The path and query that list this kind for `id`, or `None` if the ID isn't the shape the filter takes.
    pub fn path(self, id: &str) -> Option<String> {
        match self {
            ListKind::TransfersByGroup => is_id_with(id, "pay")
                .then(|| format!("/v1/transfers?transfer_group={id}&limit={LIST_LIMIT}")),
            ListKind::DisputesByCharge => (is_id_with(id, "ch") || is_id_with(id, "py"))
                .then(|| format!("/v1/disputes?charge={id}&limit={LIST_LIMIT}")),
            ListKind::RefundsByCharge => (is_id_with(id, "ch") || is_id_with(id, "py"))
                .then(|| format!("/v1/refunds?charge={id}&limit={LIST_LIMIT}")),
        }
    }

    /// The `object` each item of the list must be.
    pub fn item_object(self) -> &'static str {
        match self {
            ListKind::TransfersByGroup => "transfer",
            ListKind::DisputesByCharge => "dispute",
            ListKind::RefundsByCharge => "refund",
        }
    }
}

/// A list's read, or `None` if the key isn't a test key or the ID isn't one the list takes.
pub fn list(key: Option<&str>, kind: ListKind, id: &str) -> Option<Call> {
    let key = test_key(key)?;
    Some(Call {
        method: "GET",
        url: format!("{BASE}{}", kind.path(id)?),
        headers: headers(key),
        body: None,
    })
}

/// Whether one item of a list is of the kind listed and in test mode. A list holding anything else isn't taken.
pub fn list_item_matches(kind: ListKind, item: &Answer<'_>) -> bool {
    item.object == Some(kind.item_object())
        && item.livemode == Some(false)
        && item.id.is_some_and(|id| match kind {
            ListKind::TransfersByGroup => is_id_with(id, "tr"),
            ListKind::DisputesByCharge => is_id_with(id, "dp"),
            // A card's refund is `re_`; an ACH debit's is taken as `pyr_` too, to confirm against the sandbox at P10.
            ListKind::RefundsByCharge => is_id_with(id, "re") || is_id_with(id, "pyr"),
        })
}

/// Whether a read's answer is the object asked for, of that kind, and in test mode. A live object is never taken.
///
/// An account is the one kind whose answer may leave `livemode` out: Stripe's v1 Account object isn't documented as having
/// it. One that says `livemode: true` is still refused, and only a restricted test key ever reads one, so an account read
/// is a test-mode account either way. Whether Stripe's answer carries it is owed to the first staging run (slice P4).
pub fn read_answer_matches(kind: ReadKind, id: &str, answer: &Answer<'_>) -> bool {
    let test_mode = match kind {
        ReadKind::Account => answer.livemode != Some(true),
        _ => answer.livemode == Some(false),
    };
    answer.id == Some(id) && answer.object == Some(kind.object()) && test_mode
}

/// Where a failed debit's PaymentIntent is canceled (slice P8b), before an operator closes its record, so it can't be
/// confirmed later. `None` if the ID isn't a PaymentIntent's. Canceling moves no money.
pub fn payment_intent_cancel_path(intent: &str) -> Option<String> {
    is_id_with(intent, "pi").then(|| format!("/v1/payment_intents/{intent}/cancel"))
}

/// Whether a cancel's answer is the PaymentIntent asked for, in test mode. Its status is read again before anything is
/// decided on it.
pub fn cancel_answer_matches(intent: &str, answer: &Answer<'_>) -> bool {
    answer.id == Some(intent)
        && answer.object == Some("payment_intent")
        && answer.livemode == Some(false)
}

/// Where a connected account is made (slice P4).
pub const ACCOUNTS_PATH: &str = "/v1/accounts";
/// Where an Account Link is made (slice P4).
pub const ACCOUNT_LINKS_PATH: &str = "/v1/account_links";
/// The only place an Account Link may send a person: Stripe's hosted onboarding.
pub const ACCOUNT_LINK_ORIGIN: &str = "https://connect.stripe.com/";

/// A payee's connected account, as section 2.1 and the owner's answers to questions 2 and 5 make it: a United States
/// account, Express-equivalent by controller properties (Stripe's Express Dashboard, Podster pays Stripe's fees and bears
/// losses, Stripe collects requirements), requesting the `transfers` capability and nothing else. No email, name, metadata
/// or business detail: Stripe's hosted onboarding collects those, and Podster never holds them. The service agreement is
/// Stripe's default, the full one (section 2.1).
pub fn account_fields() -> [(&'static str, &'static str); 6] {
    [
        ("country", "US"),
        ("controller[stripe_dashboard][type]", "express"),
        ("controller[fees][payer]", "application"),
        ("controller[losses][payments]", "application"),
        ("controller[requirement_collection]", "stripe"),
        ("capabilities[transfers][requested]", "true"),
    ]
}

/// Whether a made account is one Podster asked for: an `acct_` ID, an account, in the United States, never a live one.
/// As with a read, `livemode` may be absent.
pub fn account_answer_matches(answer: &Answer<'_>, country: Option<&str>) -> bool {
    answer.id.is_some_and(|id| is_id_with(id, "acct"))
        && answer.object == Some("account")
        && answer.livemode != Some(true)
        && country == Some("US")
}

/// The fields of an Account Link for `account`, sending the person back to `return_url` when they're done and to
/// `refresh_url` when the link has expired or was used. `None` if the account isn't an account ID, or either URL isn't an
/// `http(s)` URL of the same origin with no query or fragment beyond the one Podster sets.
pub fn account_link_fields<'a>(
    account: &'a str,
    refresh_url: &'a str,
    return_url: &'a str,
) -> Option<[(&'static str, &'a str); 4]> {
    let plain = |url: &str| {
        (url.starts_with("https://") || url.starts_with("http://"))
            && url.len() <= 512
            && url.bytes().all(|b| b.is_ascii_graphic())
            && !url.contains('#')
    };
    if !is_id_with(account, "acct") || !plain(refresh_url) || !plain(return_url) {
        return None;
    }
    Some([
        ("account", account),
        ("refresh_url", refresh_url),
        ("return_url", return_url),
        ("type", "account_onboarding"),
    ])
}

/// Whether an Account Link's answer is one to hand the person: an `account_link` whose URL is Stripe's hosted onboarding,
/// with nothing that could leave it, and an expiry. Stripe's Account Link has no ID and no `livemode`; only a test key
/// makes one here.
pub fn account_link_matches(
    object: Option<&str>,
    url: Option<&str>,
    expires_at: Option<i64>,
) -> bool {
    object == Some("account_link")
        && url.is_some_and(|url| {
            url.strip_prefix(ACCOUNT_LINK_ORIGIN).is_some_and(|rest| {
                !rest.is_empty()
                    && url.len() <= 2048
                    && rest
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"/_-.~".contains(&b))
            })
        })
        && expires_at.is_some_and(|at| at > 0)
}

/// The only place an Express Dashboard login link may send a person (slice P9b): Stripe's Express Dashboard.
pub const LOGIN_LINK_ORIGIN: &str = "https://connect.stripe.com/express/";

/// Where a connected account's Express Dashboard login link is made (slice P9b): `/v1/accounts/{account}/login_links`.
/// `None` if the account isn't an account ID.
pub fn login_link_path(account: &str) -> Option<String> {
    is_id_with(account, "acct").then(|| format!("{ACCOUNTS_PATH}/{account}/login_links"))
}

/// Whether a login link's answer is one to hand the person: a `login_link` whose URL is Stripe's Express Dashboard, with
/// nothing that could leave it. Stripe's login link has no ID, no `livemode` and no expiry; only a test key makes one here.
pub fn login_link_matches(object: Option<&str>, url: Option<&str>) -> bool {
    object == Some("login_link")
        && url.is_some_and(|url| {
            url.strip_prefix(LOGIN_LINK_ORIGIN).is_some_and(|rest| {
                !rest.is_empty()
                    && url.len() <= 2048
                    && rest
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"/_-.~".contains(&b))
            })
        })
}

/// Whether a write's answer is a test-mode object, as a read's must be: it names an object, and says `livemode: false`.
/// A live object, or an answer that doesn't say, is never taken.
pub fn write_answer_matches(answer: &Answer<'_>) -> bool {
    answer.id.is_some_and(|id| !id.is_empty()) && answer.livemode == Some(false)
}

/// Where a Checkout Session is made (slice P5).
pub const CHECKOUT_SESSIONS_PATH: &str = "/v1/checkout/sessions";
/// The only place a Checkout Session may send a payer: Stripe-hosted Checkout.
pub const CHECKOUT_ORIGIN: &str = "https://checkout.stripe.com/";
/// The one product name every task's Checkout shows. Never a task's title or anything else someone wrote.
pub const CHECKOUT_PRODUCT_NAME: &str = "Podster task";

/// The fields of a task's Checkout Session (PAID-TASKS.md sections 2.3 and 4.5; slice P5): `payment` mode, one line of
/// `amount_minor` US cents, one payment method (`card`, or `us_bank_account` for ACH Direct Debit over $1,000: ruling 43)
/// named in `allowed_payment_method_types`, which [`STRIPE_VERSION`] requires: `endive` removed `payment_method_types` from
/// a session's create, and refuses it with a 400 (Stripe's changelog, 2026-09-30, "Removes the payment method types
/// parameter from Checkout Sessions"),
/// the record's ID as the PaymentIntent's `transfer_group` and the session's `client_reference_id`, and the two web pages
/// to come back to. No email, name, metadata or customer: Stripe's page collects what it needs, and Podster keeps none of
/// it. `None` if the record isn't a payment's ID, the amount isn't positive, the method isn't one of the two, or either
/// URL isn't a plain `http(s)` URL.
///
/// **Before changing what this sends** (a field, its value, [`CHECKOUT_PRODUCT_NAME`], or the deployment's `APP_URL`, which
/// makes the two URLs): every `checkout_open` record with no `task_payment_checkout_call` row (records from before room
/// step 112) must be resolved, or its attempt's key older than 24 hours. Such a record counts as having sent nothing under
/// its attempt, and Stripe answers a create under the same key with other parameters with `idempotency_error`, which a row
/// would turn into a new attempt and a rowless record can't (PR 1034's review, L1; PAID-TASKS.md's "Fixed in P10").
/// `the_checkout_create_body_is_pinned` below fails on any change here, so the change is a deliberate one.
pub fn checkout_session_fields(
    payment_id: &str,
    amount_minor: i64,
    method: &str,
    success_url: &str,
    cancel_url: &str,
) -> Option<Vec<(&'static str, String)>> {
    let plain = |url: &str| {
        (url.starts_with("https://") || url.starts_with("http://"))
            && url.len() <= 512
            && url.bytes().all(|b| b.is_ascii_graphic())
            && !url.contains('#')
    };
    if !is_id_with(payment_id, "pay")
        || amount_minor <= 0
        || !matches!(method, "card" | "us_bank_account")
        || !plain(success_url)
        || !plain(cancel_url)
    {
        return None;
    }
    Some(vec![
        ("mode", "payment".to_string()),
        ("line_items[0][quantity]", "1".to_string()),
        ("line_items[0][price_data][currency]", "usd".to_string()),
        (
            "line_items[0][price_data][unit_amount]",
            amount_minor.to_string(),
        ),
        (
            "line_items[0][price_data][product_data][name]",
            CHECKOUT_PRODUCT_NAME.to_string(),
        ),
        ("allowed_payment_method_types[0]", method.to_string()),
        (
            "payment_intent_data[transfer_group]",
            payment_id.to_string(),
        ),
        ("client_reference_id", payment_id.to_string()),
        ("success_url", success_url.to_string()),
        ("cancel_url", cancel_url.to_string()),
    ])
}

/// The one product name every round of idea rewards shows in Checkout (issue 919, slice R6). Never a room's name or
/// anything else someone wrote.
pub const ROUND_PRODUCT_NAME: &str = "Podster idea rewards";

/// The fields of a round's Checkout Session (IDEAS.md section 7.3; issue 919, slice R6): as a task's
/// ([`checkout_session_fields`]), `payment` mode, one line of the round's budget in US cents, one payment method (a card,
/// or `us_bank_account` over $1,000: the owner's decision of 2026-12-04), the round's ID as the PaymentIntent's
/// `transfer_group` and the session's `client_reference_id`, and the two web pages to come back to; its product named
/// [`ROUND_PRODUCT_NAME`]. No email, name, metadata or customer. `None` if the record isn't a round's ID, or as a task's.
pub fn round_checkout_session_fields(
    round_id: &str,
    amount_minor: i64,
    method: &str,
    success_url: &str,
    cancel_url: &str,
) -> Option<Vec<(&'static str, String)>> {
    if !is_id_with(round_id, "ird") {
        return None;
    }
    // A task's fields, checked as a task's are, for a stand-in ID of the same shape; then the round's own.
    let mut fields =
        checkout_session_fields("pay_round", amount_minor, method, success_url, cancel_url)?;
    for (name, value) in fields.iter_mut() {
        match *name {
            "line_items[0][price_data][product_data][name]" => {
                *value = ROUND_PRODUCT_NAME.to_string()
            }
            "payment_intent_data[transfer_group]" | "client_reference_id" => {
                *value = round_id.to_string()
            }
            _ => {}
        }
    }
    Some(fields)
}

/// Whether a Checkout Session's answer is one to hand the payer: a test-mode `checkout.session` with a `cs_` ID, a URL on
/// Stripe-hosted Checkout with nothing that could leave it, and an expiry.
pub fn checkout_session_matches(
    answer: &Answer<'_>,
    url: Option<&str>,
    expires_at: Option<i64>,
) -> bool {
    answer.id.is_some_and(|id| is_id_with(id, "cs"))
        && answer.object == Some("checkout.session")
        && answer.livemode == Some(false)
        && url.is_some_and(checkout_url_ok)
        && expires_at.is_some_and(|at| at > 0)
}

/// A URL on Stripe-hosted Checkout, with nothing that could leave it.
pub fn checkout_url_ok(url: &str) -> bool {
    url.strip_prefix(CHECKOUT_ORIGIN).is_some_and(|rest| {
        !rest.is_empty()
            && url.len() <= 2048
            && rest
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"/_-.~#%".contains(&b))
    })
}

/// Where a transfer is made (slice P6).
pub const TRANSFERS_PATH: &str = "/v1/transfers";

/// The fields of a task's transfer (PAID-TASKS.md sections 2.2, 2.3 and 3.5; slice P6): exactly `amount_minor` US cents, to
/// the payee's connected account locked at funding, with `source_transaction` set to the task's charge (a card's `ch_`, an
/// ACH debit's `py_`), so it can't exceed the charge, its currency must match, and the funds reach the payee only once the
/// charge's are available; and the record's ID as its `transfer_group`. No description or metadata. `None` if any ID isn't
/// of its shape or the amount isn't positive.
pub fn transfer_fields(
    payment_id: &str,
    amount_minor: i64,
    account: &str,
    charge: &str,
) -> Option<Vec<(&'static str, String)>> {
    if !is_id_with(payment_id, "pay")
        || amount_minor <= 0
        || !is_id_with(account, "acct")
        || !(is_id_with(charge, "ch") || is_id_with(charge, "py"))
    {
        return None;
    }
    Some(vec![
        ("amount", amount_minor.to_string()),
        ("currency", "usd".to_string()),
        ("destination", account.to_string()),
        ("source_transaction", charge.to_string()),
        ("transfer_group", payment_id.to_string()),
    ])
}

/// What a transfer's answer said, beside its ID, object and mode.
#[derive(Debug, Clone, Copy, Default)]
pub struct TransferAnswer<'a> {
    pub amount: Option<i64>,
    pub currency: Option<&'a str>,
    pub destination: Option<&'a str>,
    pub source_transaction: Option<&'a str>,
}

/// Whether a transfer's answer is the one asked for: a test-mode `transfer` with a `tr_` ID, for exactly that amount in USD,
/// to that account, from that charge.
pub fn transfer_matches(
    answer: &Answer<'_>,
    got: &TransferAnswer<'_>,
    amount_minor: i64,
    account: &str,
    charge: &str,
) -> bool {
    answer.id.is_some_and(|id| is_id_with(id, "tr"))
        && answer.object == Some("transfer")
        && answer.livemode == Some(false)
        && got.amount == Some(amount_minor)
        && got.currency == Some("usd")
        && got.destination == Some(account)
        && got.source_transaction == Some(charge)
}

/// Where a refund is made (slice P7).
pub const REFUNDS_PATH: &str = "/v1/refunds";

/// The fields of a task's refund (PAID-TASKS.md section 2.4; slice P7): the task's PaymentIntent and nothing else, so
/// Stripe refunds the whole charge, before any release. No amount (a full refund), reason, description or metadata.
/// `None` if either ID isn't of its shape.
pub fn refund_fields(payment_id: &str, intent: &str) -> Option<Vec<(&'static str, String)>> {
    if !is_id_with(payment_id, "pay") || !is_id_with(intent, "pi") {
        return None;
    }
    Some(vec![("payment_intent", intent.to_string())])
}

/// The fields of an operator's refund of a partly lost dispute's remainder (PAID-TASKS.md section 2.4; slice P8c): the task's
/// PaymentIntent and the remainder in cents, which the room worked out from Stripe's own read of the charge, its disputes
/// and its refunds. No reason, description or metadata. `None` if either ID isn't of its shape, or the amount isn't
/// positive.
pub fn remainder_refund_fields(
    payment_id: &str,
    intent: &str,
    amount_minor: i64,
) -> Option<Vec<(&'static str, String)>> {
    let mut fields = refund_fields(payment_id, intent)?;
    if amount_minor <= 0 {
        return None;
    }
    fields.push(("amount", amount_minor.to_string()));
    Some(fields)
}

/// The fields of a round's partial refund at its close (IDEAS.md section 7.4; issue 919, slice R6): the round's
/// PaymentIntent and the amount not promised, `funded − committed`, in cents, which the room's own record decided. No
/// reason, description or metadata. `None` if either ID isn't of its shape, or the amount isn't positive.
pub fn round_refund_fields(
    round_id: &str,
    intent: &str,
    amount_minor: i64,
) -> Option<Vec<(&'static str, String)>> {
    if !is_id_with(round_id, "ird") || !is_id_with(intent, "pi") || amount_minor <= 0 {
        return None;
    }
    Some(vec![
        ("payment_intent", intent.to_string()),
        ("amount", amount_minor.to_string()),
    ])
}

/// The fields of one idea reward's transfer (IDEAS.md section 7.5; issue 919, slice R7): `final_minor` in USD to the payee's
/// connected account, from the round's own charge (`source_transaction`, so the round's transfers can never exceed what it
/// charged), with the round's ID as `transfer_group`. The idempotency key names the reward, never this. No description or
/// metadata. `None` if an ID isn't of its shape or the amount isn't positive.
pub fn reward_transfer_fields(
    round_id: &str,
    amount_minor: i64,
    account: &str,
    charge: &str,
) -> Option<Vec<(&'static str, String)>> {
    if !is_id_with(round_id, "ird")
        || amount_minor <= 0
        || !is_id_with(account, "acct")
        || !(is_id_with(charge, "ch") || is_id_with(charge, "py"))
    {
        return None;
    }
    Some(vec![
        ("amount", amount_minor.to_string()),
        ("currency", "usd".to_string()),
        ("destination", account.to_string()),
        ("source_transaction", charge.to_string()),
        ("transfer_group", round_id.to_string()),
    ])
}

/// The fields of an operator's refund of one idea reward to the round's funder (IDEAS.md section 7.5; issue 919, slice R7):
/// the round's PaymentIntent and the reward's `final_minor`, in cents. No reason, description or metadata. `None` if an ID
/// isn't of its shape or the amount isn't positive.
pub fn reward_refund_fields(
    reward_id: &str,
    intent: &str,
    amount_minor: i64,
) -> Option<Vec<(&'static str, String)>> {
    if !is_id_with(reward_id, "irw") || !is_id_with(intent, "pi") || amount_minor <= 0 {
        return None;
    }
    Some(vec![
        ("payment_intent", intent.to_string()),
        ("amount", amount_minor.to_string()),
    ])
}

/// What a refund's answer said, beside its ID, object and mode.
#[derive(Debug, Clone, Copy, Default)]
pub struct RefundAnswer<'a> {
    pub amount: Option<i64>,
    pub currency: Option<&'a str>,
    pub payment_intent: Option<&'a str>,
}

/// Whether a refund's answer, made or read, is the one asked for: a test-mode `refund` with a `re_` ID, of exactly that
/// amount in USD, from that PaymentIntent.
pub fn refund_matches(
    answer: &Answer<'_>,
    got: &RefundAnswer<'_>,
    amount_minor: i64,
    intent: &str,
) -> bool {
    answer.id.is_some_and(|id| is_id_with(id, "re"))
        && answer.object == Some("refund")
        && answer.livemode == Some(false)
        && got.amount == Some(amount_minor)
        && got.currency == Some("usd")
        && got.payment_intent == Some(intent)
}

/// Whether this is an ID of `kind`'s shape, for an ID a read learned from another object (a session's PaymentIntent, a
/// PaymentIntent's charge).
pub fn is_id_of(id: &str, prefix: &str) -> bool {
    is_id_with(id, prefix)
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

/// A fixed label for what a call was, for a failure's log line (issue 846, P10): never its URL, an ID or a field.
impl ReadKind {
    pub fn endpoint(self) -> &'static str {
        match self {
            ReadKind::CheckoutSession => "checkout.sessions.retrieve",
            ReadKind::PaymentIntent => "payment_intents.retrieve",
            ReadKind::Transfer => "transfers.retrieve",
            ReadKind::Account => "accounts.retrieve",
            ReadKind::Refund => "refunds.retrieve",
            ReadKind::Charge => "charges.retrieve",
            ReadKind::Dispute => "disputes.retrieve",
        }
    }
}

impl ListKind {
    /// A fixed label for this list, for a failure's log line.
    pub fn endpoint(self) -> &'static str {
        match self {
            ListKind::TransfersByGroup => "transfers.list",
            ListKind::DisputesByCharge => "disputes.list",
            ListKind::RefundsByCharge => "refunds.list",
        }
    }
}

/// A fixed label for a write to `path`, for a failure's log line: the path's shape, never its IDs. A path of any other
/// shape is `other`.
pub fn write_endpoint(path: &str) -> &'static str {
    let Some(rest) = path.strip_prefix("/v1/") else {
        return "other";
    };
    let segments: Vec<&str> = rest.split('/').collect();
    match segments.as_slice() {
        ["accounts"] => "accounts.create",
        ["account_links"] => "account_links.create",
        ["accounts", _, "login_links"] => "accounts.login_links.create",
        ["checkout", "sessions"] => "checkout.sessions.create",
        ["checkout", "sessions", _, "expire"] => "checkout.sessions.expire",
        ["transfers"] => "transfers.create",
        ["refunds"] => "refunds.create",
        ["payment_intents", _, "cancel"] => "payment_intents.cancel",
        _ => "other",
    }
}

/// One of Stripe's `error.type` or `error.code` values as a log line may carry it: Stripe's are fixed lower-case enums,
/// so only `^[a-z_]{1,64}$` is kept, anything else is `other`, and none is `none`. Never Stripe's message.
pub fn error_word(value: Option<&str>) -> &str {
    match value {
        None => "none",
        Some(word)
            if (1..=64).contains(&word.len())
                && word.bytes().all(|b| b.is_ascii_lowercase() || b == b'_') =>
        {
            word
        }
        Some(_) => "other",
    }
}

/// The lists Podster reads on a payee's own connected account, to tell when a task's transfer reached their bank (issue
/// 846, "Paid out"; docs/spec/PAID-TASKS.md section 2.4): the account's payouts made since the transfer, and the balance
/// transactions one automatic payout carried. Each is sent with the `Stripe-Account` header naming that account, so it
/// reads only that account's objects. Reads only: nothing here makes, changes or pays out anything.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConnectedList<'a> {
    /// The account's payouts created at or after this Unix time in seconds, newest first, at most [`LIST_LIMIT`].
    PayoutsSince(i64),
    /// The next page of the same list: the payouts after (older than) this payout, `starting_after`.
    PayoutsPage(i64, &'a str),
    /// The balance transactions one automatic payout carried, at most [`BALANCE_LIST_LIMIT`].
    BalanceOfPayout(&'a str),
}

/// The most balance transactions one payout's list asks for. A payee's payouts carry Podster's transfers, a few at a time.
pub const BALANCE_LIST_LIMIT: u32 = 100;

impl ConnectedList<'_> {
    /// The path and query, or `None` if the time is negative or the payout's ID isn't one.
    pub fn path(self) -> Option<String> {
        match self {
            // `created[gte]`, its brackets percent-encoded.
            ConnectedList::PayoutsSince(since) => (since >= 0)
                .then(|| format!("/v1/payouts?created%5Bgte%5D={since}&limit={LIST_LIMIT}")),
            ConnectedList::PayoutsPage(since, after) => (since >= 0 && is_id_with(after, "po"))
                .then(|| {
                    format!("/v1/payouts?created%5Bgte%5D={since}&limit={LIST_LIMIT}&starting_after={after}")
                }),
            ConnectedList::BalanceOfPayout(payout) => is_id_with(payout, "po").then(|| {
                format!("/v1/balance_transactions?payout={payout}&limit={BALANCE_LIST_LIMIT}")
            }),
        }
    }

    /// The `object` each item of the list must be.
    pub fn item_object(self) -> &'static str {
        match self {
            ConnectedList::PayoutsSince(_) | ConnectedList::PayoutsPage(..) => "payout",
            ConnectedList::BalanceOfPayout(_) => "balance_transaction",
        }
    }

    /// A fixed label for this list, for a failure's log line.
    pub fn endpoint(self) -> &'static str {
        match self {
            ConnectedList::PayoutsSince(_) | ConnectedList::PayoutsPage(..) => "payouts.list",
            ConnectedList::BalanceOfPayout(_) => "balance_transactions.list",
        }
    }
}

/// A list read on `account`, a connected account's `acct_` ID, or `None` if the key isn't a test key, the account isn't
/// one, or the list's filter isn't of its shape.
pub fn connected_list(key: Option<&str>, account: &str, kind: ConnectedList<'_>) -> Option<Call> {
    let key = test_key(key)?;
    if !is_id_with(account, "acct") {
        return None;
    }
    let mut headers = headers(key);
    headers.push(("stripe-account", account.to_string()));
    Some(Call {
        method: "GET",
        url: format!("{BASE}{}", kind.path()?),
        headers,
        body: None,
    })
}

/// Whether one item of a connected account's list is of the kind listed and not live. A payout says `livemode: false`. A
/// balance transaction isn't documented as having `livemode`, so one that leaves it out is taken, as an account is
/// ([`read_answer_matches`]); one that says `true` never is, and only a restricted test key ever reads one.
pub fn connected_item_matches(kind: ConnectedList<'_>, item: &Answer<'_>) -> bool {
    item.object == Some(kind.item_object())
        && match kind {
            ConnectedList::PayoutsSince(_) | ConnectedList::PayoutsPage(..) => {
                item.livemode == Some(false) && item.id.is_some_and(|id| is_id_with(id, "po"))
            }
            ConnectedList::BalanceOfPayout(_) => {
                item.livemode != Some(true) && item.id.is_some_and(|id| is_id_with(id, "txn"))
            }
        }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod connected_tests {
    use super::*;

    const KEY: &str = concat!("rk_", "test_51Fake0000000000000000000000");

    #[test]
    fn a_connected_list_names_the_account_and_a_fixed_path() {
        let call = connected_list(
            Some(KEY),
            "acct_1Ab",
            ConnectedList::PayoutsSince(1_700_000_000),
        )
        .unwrap();
        assert_eq!(call.method, "GET");
        assert_eq!(
            call.url,
            "https://api.stripe.com/v1/payouts?created%5Bgte%5D=1700000000&limit=10"
        );
        assert!(call
            .headers
            .contains(&("stripe-account", "acct_1Ab".to_string())));
        assert!(call
            .headers
            .contains(&("stripe-version", STRIPE_VERSION.to_string())));
        assert_eq!(call.body, None);
        let call = connected_list(
            Some(KEY),
            "acct_1Ab",
            ConnectedList::PayoutsPage(5, "po_8Y"),
        )
        .unwrap();
        assert_eq!(
            call.url,
            "https://api.stripe.com/v1/payouts?created%5Bgte%5D=5&limit=10&starting_after=po_8Y"
        );
        assert_eq!(
            ConnectedList::PayoutsPage(5, "po_8Y").endpoint(),
            "payouts.list"
        );
        for page in [
            ConnectedList::PayoutsPage(-1, "po_1"),
            ConnectedList::PayoutsPage(1, "tr_1"),
            ConnectedList::PayoutsPage(1, "po_1&limit=100"),
        ] {
            assert_eq!(page.path(), None);
        }
        let call = connected_list(
            Some(KEY),
            "acct_1Ab",
            ConnectedList::BalanceOfPayout("po_9Z"),
        )
        .unwrap();
        assert_eq!(
            call.url,
            "https://api.stripe.com/v1/balance_transactions?payout=po_9Z&limit=100"
        );
    }

    #[test]
    fn a_connected_list_refuses_another_key_account_or_filter() {
        let since = ConnectedList::PayoutsSince(1);
        assert_eq!(connected_list(None, "acct_1", since), None);
        assert_eq!(connected_list(Some("sk_test_x"), "acct_1", since), None);
        let live = concat!("rk_", "live_51Fake0000000000000000000000");
        assert_eq!(connected_list(Some(live), "acct_1", since), None);
        // Each case by its position, so no account-shaped value is formatted into a message.
        let refused: Vec<bool> = ["acct_", "acc_1", "acct_1/../x", "acct_1\r\nx: y"]
            .iter()
            .map(|account| connected_list(Some(KEY), account, since).is_none())
            .collect();
        assert_eq!(refused, [true; 4]);
        assert_eq!(
            connected_list(Some(KEY), "acct_1", ConnectedList::PayoutsSince(-1)),
            None
        );
        for payout in ["tr_1", "po_", "po_1&payout=po_2", "po_1/x"] {
            assert_eq!(
                connected_list(Some(KEY), "acct_1", ConnectedList::BalanceOfPayout(payout)),
                None,
                "{payout}"
            );
        }
    }

    #[test]
    fn only_test_items_of_the_kind_listed_are_taken() {
        let payouts = ConnectedList::PayoutsSince(1);
        let balance = ConnectedList::BalanceOfPayout("po_1");
        let item = |id, object, livemode| Answer {
            id: Some(id),
            object: Some(object),
            livemode,
        };
        assert!(connected_item_matches(
            payouts,
            &item("po_1", "payout", Some(false))
        ));
        assert!(!connected_item_matches(
            payouts,
            &item("po_1", "payout", None)
        ));
        assert!(!connected_item_matches(
            payouts,
            &item("po_1", "payout", Some(true))
        ));
        assert!(!connected_item_matches(
            payouts,
            &item("tr_1", "payout", Some(false))
        ));
        assert!(!connected_item_matches(
            payouts,
            &item("po_1", "transfer", Some(false))
        ));
        assert!(connected_item_matches(
            balance,
            &item("txn_1", "balance_transaction", None)
        ));
        assert!(connected_item_matches(
            balance,
            &item("txn_1", "balance_transaction", Some(false))
        ));
        assert!(!connected_item_matches(
            balance,
            &item("txn_1", "balance_transaction", Some(true))
        ));
        assert!(!connected_item_matches(
            balance,
            &item("po_1", "balance_transaction", None)
        ));
        assert!(!connected_item_matches(
            balance,
            &item("txn_1", "payout", None)
        ));
        assert_eq!(payouts.endpoint(), "payouts.list");
        assert_eq!(balance.endpoint(), "balance_transactions.list");
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    // Made-up keys, split so no line holds a whole key-shaped string for a secret scanner to take for a real one.
    const KEY: &str = concat!("rk_", "test_51Fake0000000000000000000000");

    #[test]
    fn a_refund_and_a_charge_are_read_at_their_own_paths() {
        assert_eq!(
            read(Some(KEY), ReadKind::Refund, "re_9").unwrap().url,
            "https://api.stripe.com/v1/refunds/re_9"
        );
        assert_eq!(
            read(Some(KEY), ReadKind::Charge, "ch_9").unwrap().url,
            "https://api.stripe.com/v1/charges/ch_9"
        );
        // An ACH debit's charge is a `py_`, read where a card's is.
        assert_eq!(
            read(Some(KEY), ReadKind::Charge, "py_9").unwrap().url,
            "https://api.stripe.com/v1/charges/py_9"
        );
        for (kind, id) in [
            (ReadKind::Refund, "ch_9"),
            (ReadKind::Refund, "re_9/../balance"),
            (ReadKind::Charge, "pi_9"),
            (ReadKind::Charge, "ch_9?expand=x"),
        ] {
            assert_eq!(read(Some(KEY), kind, id), None, "{id}");
        }
        let found = Answer {
            id: Some("re_9"),
            object: Some("refund"),
            livemode: Some(false),
        };
        assert!(read_answer_matches(ReadKind::Refund, "re_9", &found));
        assert!(!read_answer_matches(ReadKind::Charge, "re_9", &found));
    }

    #[test]
    fn a_remainder_refund_names_its_payment_intent_and_its_amount() {
        let pay = "pay_0123456789abcdef0123456789abcdef";
        assert_eq!(
            remainder_refund_fields(pay, "pi_1", 1500),
            Some(vec![
                ("payment_intent", "pi_1".to_string()),
                ("amount", "1500".to_string())
            ])
        );
        assert_eq!(remainder_refund_fields(pay, "pi_1", 0), None);
        assert_eq!(remainder_refund_fields(pay, "pi_1", -5), None);
        assert_eq!(remainder_refund_fields(pay, "ch_1", 1500), None);
        assert_eq!(remainder_refund_fields("tsk_1", "pi_1", 1500), None);
    }

    #[test]
    fn a_refund_names_its_payment_intent_and_nothing_else() {
        let pay = "pay_0123456789abcdef0123456789abcdef";
        assert_eq!(
            refund_fields(pay, "pi_1"),
            Some(vec![("payment_intent", "pi_1".to_string())])
        );
        assert_eq!(refund_fields(pay, "ch_1"), None);
        assert_eq!(refund_fields("tsk_1", "pi_1"), None);
        let answer = Answer {
            id: Some("re_1"),
            object: Some("refund"),
            livemode: Some(false),
        };
        let got = RefundAnswer {
            amount: Some(2500),
            currency: Some("usd"),
            payment_intent: Some("pi_1"),
        };
        assert!(refund_matches(&answer, &got, 2500, "pi_1"));
        assert!(!refund_matches(&answer, &got, 2400, "pi_1"));
        assert!(!refund_matches(&answer, &got, 2500, "pi_2"));
        let live = Answer {
            livemode: Some(true),
            ..answer
        };
        assert!(!refund_matches(&live, &got, 2500, "pi_1"));
        let other = Answer {
            object: Some("charge"),
            ..answer
        };
        assert!(!refund_matches(&other, &got, 2500, "pi_1"));
        let dollars = RefundAnswer {
            currency: Some("eur"),
            ..got
        };
        assert!(!refund_matches(&answer, &dollars, 2500, "pi_1"));
    }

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
    fn a_rewards_transfer_and_refund_name_only_ids_and_an_amount() {
        let fields = reward_transfer_fields("ird_1a", 1_500, "acct_1", "ch_1").unwrap_or_default();
        let get = |name: &str| {
            fields
                .iter()
                .find(|(n, _)| *n == name)
                .map(|(_, v)| v.as_str())
        };
        assert_eq!(get("amount"), Some("1500"));
        assert_eq!(get("currency"), Some("usd"));
        assert_eq!(get("destination"), Some("acct_1"));
        assert_eq!(get("source_transaction"), Some("ch_1"));
        assert_eq!(get("transfer_group"), Some("ird_1a"));
        assert!(reward_transfer_fields("ird_1a", 1_500, "acct_1", "py_1").is_some());
        for (round, amount, account, charge) in [
            ("pay_1", 1_500, "acct_1", "ch_1"),
            ("ird_1", 0, "acct_1", "ch_1"),
            ("ird_1", 1_500, "per_1", "ch_1"),
            ("ird_1", 1_500, "acct_1", "pi_1"),
        ] {
            assert_eq!(reward_transfer_fields(round, amount, account, charge), None);
        }
        assert_eq!(
            reward_refund_fields("irw_1", "pi_1", 1_500),
            Some(vec![
                ("payment_intent", "pi_1".to_string()),
                ("amount", "1500".to_string())
            ])
        );
        for (reward, intent, amount) in [
            ("ird_1", "pi_1", 1_500),
            ("irw_1", "ch_1", 1_500),
            ("irw_1", "pi_1", 0),
        ] {
            assert_eq!(reward_refund_fields(reward, intent, amount), None);
        }
    }

    #[test]
    fn an_idempotency_key_is_ids_and_a_step_only() {
        assert!(idempotency_key("per_AbC123", "create_account").is_some());
        // A round of idea rewards (issue 919, slice R6) is a record too.
        assert_eq!(
            idempotency_key("ird_0123abcd", "refund").as_deref(),
            Some("podster:ird_0123abcd:refund")
        );
        // One idea's reward (slice R7) too: its transfer attempts and its refund.
        assert_eq!(
            idempotency_key("irw_0123abcd", "transfer_1").as_deref(),
            Some("podster:irw_0123abcd:transfer_1")
        );
        assert_eq!(idempotency_key("iro_0123abcd", "refund"), None);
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
    fn an_account_is_read_and_made_as_asked() {
        assert_eq!(
            read(Some(KEY), ReadKind::Account, "acct_1Abc").unwrap().url,
            "https://api.stripe.com/v1/accounts/acct_1Abc"
        );
        assert_eq!(read(Some(KEY), ReadKind::Account, "acc_1"), None);
        assert_eq!(
            read(Some(KEY), ReadKind::Account, "acct_1/../balance"),
            None
        );
        let found = Answer {
            id: Some("acct_1"),
            object: Some("account"),
            livemode: None,
        };
        assert!(read_answer_matches(ReadKind::Account, "acct_1", &found));
        assert!(read_answer_matches(
            ReadKind::Account,
            "acct_1",
            &Answer {
                livemode: Some(false),
                ..found
            }
        ));
        assert!(!read_answer_matches(
            ReadKind::Account,
            "acct_1",
            &Answer {
                livemode: Some(true),
                ..found
            }
        ));
        // Another kind still needs `livemode: false` said.
        assert!(!read_answer_matches(
            ReadKind::Transfer,
            "tr_1",
            &Answer {
                id: Some("tr_1"),
                object: Some("transfer"),
                livemode: None
            }
        ));
        assert!(account_answer_matches(&found, Some("US")));
        assert!(!account_answer_matches(&found, Some("GB")));
        assert!(!account_answer_matches(&found, None));
        assert!(!account_answer_matches(
            &Answer {
                livemode: Some(true),
                ..found
            },
            Some("US")
        ));
        assert!(!account_answer_matches(
            &Answer {
                id: Some("obj_1"),
                ..found
            },
            Some("US")
        ));
        assert!(!account_answer_matches(
            &Answer {
                object: Some("fake"),
                ..found
            },
            Some("US")
        ));
    }

    #[test]
    fn an_account_asks_for_transfers_in_the_us_and_nothing_personal() {
        let fields = account_fields();
        assert!(fields.contains(&("country", "US")));
        assert!(fields.contains(&("capabilities[transfers][requested]", "true")));
        assert!(fields.contains(&("controller[stripe_dashboard][type]", "express")));
        assert!(fields.contains(&("controller[losses][payments]", "application")));
        assert!(fields.contains(&("controller[fees][payer]", "application")));
        assert!(fields.contains(&("controller[requirement_collection]", "stripe")));
        // Counted, not printed: no field's name goes into a failure message.
        let personal = fields
            .iter()
            .filter(|(name, _)| {
                name.contains("email")
                    || name.contains("metadata")
                    || name.contains("card_payments")
            })
            .count();
        assert_eq!(personal, 0, "an account asks for nothing personal");
    }

    #[test]
    fn an_account_link_goes_only_to_stripes_onboarding() {
        let ok = account_link_fields(
            "acct_1",
            "https://app.example/account?payouts=refresh",
            "https://app.example/account?payouts=return",
        )
        .unwrap();
        assert!(ok.contains(&("type", "account_onboarding")));
        assert!(account_link_fields("acc_1", "https://a/x", "https://a/y").is_none());
        assert!(account_link_fields("acct_1", "javascript:x", "https://a/y").is_none());
        assert!(account_link_fields("acct_1", "https://a/x", "https://a/y#z").is_none());
        assert!(account_link_fields("acct_1", "https://a/x y", "https://a/y").is_none());
        assert!(account_link_matches(
            Some("account_link"),
            Some("https://connect.stripe.com/setup/e/acct_1/AbC-12"),
            Some(1)
        ));
        for (object, url, at) in [
            (
                Some("account"),
                Some("https://connect.stripe.com/setup/e/acct_1/x"),
                Some(1),
            ),
            (
                Some("account_link"),
                Some("https://connect.stripe.com.evil.example/x"),
                Some(1),
            ),
            (
                Some("account_link"),
                Some("https://evil.example/https://connect.stripe.com/x"),
                Some(1),
            ),
            (
                Some("account_link"),
                Some("https://connect.stripe.com/"),
                Some(1),
            ),
            (
                Some("account_link"),
                Some("https://connect.stripe.com/x?next=https://evil"),
                Some(1),
            ),
            (
                Some("account_link"),
                Some("http://connect.stripe.com/x"),
                Some(1),
            ),
            (
                Some("account_link"),
                Some("https://connect.stripe.com/x"),
                None,
            ),
            (
                Some("account_link"),
                Some("https://connect.stripe.com/x"),
                Some(0),
            ),
            (Some("account_link"), None, Some(1)),
            (None, Some("https://connect.stripe.com/x"), Some(1)),
        ] {
            // No case's values go into a failure message.
            assert!(
                !account_link_matches(object, url, at),
                "a bad link was taken"
            );
        }
    }

    #[test]
    fn a_login_link_is_made_for_an_account_and_goes_only_to_the_express_dashboard() {
        assert_eq!(
            login_link_path("acct_1Ab").as_deref(),
            Some("/v1/accounts/acct_1Ab/login_links")
        );
        for bad in ["acc_1", "acct_", "acct_1/x", "acct_1?x", "per_1", ""] {
            assert!(login_link_path(bad).is_none(), "a bad account was taken");
        }
        // The path is one `write` takes: plain segments under `/v1/`.
        let path = login_link_path("acct_1Ab").unwrap();
        assert!(write(
            Some(concat!("rk_", "test_51Fake0000000000000000000000")),
            &path,
            &[],
            "podster:per_1:dash_ab"
        )
        .is_some());
        assert!(login_link_matches(
            Some("login_link"),
            Some("https://connect.stripe.com/express/Ln7FYZ3S0Kz9")
        ));
        for (object, url) in [
            (
                Some("account_link"),
                Some("https://connect.stripe.com/express/x"),
            ),
            (
                Some("login_link"),
                Some("https://connect.stripe.com/setup/e/acct_1/x"),
            ),
            (
                Some("login_link"),
                Some("https://connect.stripe.com/express/"),
            ),
            (
                Some("login_link"),
                Some("https://connect.stripe.com.evil.example/express/x"),
            ),
            (
                Some("login_link"),
                Some("https://connect.stripe.com/express/x?next=https://evil"),
            ),
            (
                Some("login_link"),
                Some("http://connect.stripe.com/express/x"),
            ),
            (Some("login_link"), None),
            (None, Some("https://connect.stripe.com/express/x")),
        ] {
            // No case's values go into a failure message.
            assert!(!login_link_matches(object, url), "a bad link was taken");
        }
    }

    /// PR 1034's review, L1: changing this body is safe only once every rowless `checkout_open` record is resolved or its
    /// key is older than 24 hours (see [`checkout_session_fields`]). Update the expected body only after checking that.
    #[test]
    fn the_checkout_create_body_is_pinned() {
        let pay = "pay_0123456789abcdef0123456789abcdef";
        let fields =
            checkout_session_fields(pay, 2_500, "card", "https://a/r", "https://a/c").unwrap();
        let expected: Vec<(&str, String)> = [
            ("mode", "payment"),
            ("line_items[0][quantity]", "1"),
            ("line_items[0][price_data][currency]", "usd"),
            ("line_items[0][price_data][unit_amount]", "2500"),
            (
                "line_items[0][price_data][product_data][name]",
                "Podster task",
            ),
            ("allowed_payment_method_types[0]", "card"),
            ("payment_intent_data[transfer_group]", pay),
            ("client_reference_id", pay),
            ("success_url", "https://a/r"),
            ("cancel_url", "https://a/c"),
        ]
        .into_iter()
        .map(|(n, v)| (n, v.to_string()))
        .collect();
        assert_eq!(fields, expected);
    }

    #[test]
    fn a_checkout_session_is_one_method_one_line_and_ids_only() {
        let card = checkout_session_fields(
            "pay_0123456789abcdef0123456789abcdef",
            2_500,
            "card",
            "https://app.example/w/ws_1/tasks/tsk_1?payment=return",
            "https://app.example/w/ws_1/tasks/tsk_1?payment=cancel",
        )
        .unwrap();
        let has = |name: &str, value: &str| card.iter().any(|(n, v)| *n == name && v == value);
        assert!(has("mode", "payment"));
        assert!(has("line_items[0][price_data][currency]", "usd"));
        assert!(has("line_items[0][price_data][unit_amount]", "2500"));
        assert!(has("allowed_payment_method_types[0]", "card"));
        assert!(has(
            "payment_intent_data[transfer_group]",
            "pay_0123456789abcdef0123456789abcdef"
        ));
        assert!(has(
            "line_items[0][price_data][product_data][name]",
            CHECKOUT_PRODUCT_NAME
        ));
        assert_eq!(
            card.iter()
                .filter(|(n, _)| n.starts_with("allowed_payment_method_types"))
                .count(),
            1
        );
        // `endive` refuses `payment_method_types` on a session's create, so it's never sent.
        assert!(!card
            .iter()
            .any(|(n, _)| n.starts_with("payment_method_types")));
        let personal = card
            .iter()
            .filter(|(n, _)| {
                n.contains("email") || n.contains("metadata") || n.contains("customer")
            })
            .count();
        assert_eq!(personal, 0, "a session asks for nothing personal");
        let ach = checkout_session_fields(
            "pay_1",
            150_000,
            "us_bank_account",
            "https://a/x",
            "https://a/y",
        )
        .unwrap();
        assert!(ach.contains(&(
            "allowed_payment_method_types[0]",
            "us_bank_account".to_string()
        )));
        assert!(!ach
            .iter()
            .any(|(n, _)| n.starts_with("payment_method_types")));
        for (id, amount, method, ok, cancel) in [
            ("tsk_1", 1, "card", "https://a/x", "https://a/y"),
            ("pay_1", 0, "card", "https://a/x", "https://a/y"),
            ("pay_1", 1, "sepa_debit", "https://a/x", "https://a/y"),
            ("pay_1", 1, "card", "javascript:x", "https://a/y"),
            ("pay_1", 1, "card", "https://a/x", "https://a/y#z"),
        ] {
            assert!(checkout_session_fields(id, amount, method, ok, cancel).is_none());
        }
    }

    #[test]
    fn a_rounds_checkout_and_refund_name_the_round_and_nothing_else() {
        let fields = round_checkout_session_fields(
            "ird_0123abcd",
            25_000,
            "card",
            "https://app.example/w/ws_1/ideas/rewards?round=return",
            "https://app.example/w/ws_1/ideas/rewards?round=cancel",
        )
        .unwrap();
        let get = |name: &str| {
            fields
                .iter()
                .find(|(n, _)| *n == name)
                .map(|(_, v)| v.as_str())
        };
        assert_eq!(get("mode"), Some("payment"));
        assert_eq!(get("line_items[0][price_data][unit_amount]"), Some("25000"));
        assert_eq!(get("line_items[0][price_data][currency]"), Some("usd"));
        assert_eq!(
            get("line_items[0][price_data][product_data][name]"),
            Some(ROUND_PRODUCT_NAME)
        );
        assert_eq!(get("allowed_payment_method_types[0]"), Some("card"));
        assert_eq!(
            get("payment_intent_data[transfer_group]"),
            Some("ird_0123abcd")
        );
        assert_eq!(get("client_reference_id"), Some("ird_0123abcd"));
        assert!(fields.iter().all(|(_, v)| !v.contains("pay_round")));
        for (id, amount, method) in [
            ("pay_1", 25_000, "card"),
            ("ird_1", 0, "card"),
            ("ird_1", 25_000, "sepa_debit"),
        ] {
            assert!(round_checkout_session_fields(
                id,
                amount,
                method,
                "https://a/x",
                "https://a/y"
            )
            .is_none());
        }
        assert_eq!(
            round_refund_fields("ird_1", "pi_1", 1_500),
            Some(vec![
                ("payment_intent", "pi_1".to_string()),
                ("amount", "1500".to_string())
            ])
        );
        for (id, intent, amount) in [
            ("pay_1", "pi_1", 1),
            ("ird_1", "ch_1", 1),
            ("ird_1", "pi_1", 0),
        ] {
            assert_eq!(round_refund_fields(id, intent, amount), None);
        }
    }

    #[test]
    fn a_checkout_session_is_taken_only_on_stripes_checkout() {
        let good = Answer {
            id: Some("cs_test_a1"),
            object: Some("checkout.session"),
            livemode: Some(false),
        };
        let url = "https://checkout.stripe.com/c/pay/cs_test_a1#fid";
        assert!(checkout_session_matches(&good, Some(url), Some(1)));
        assert!(!checkout_session_matches(&good, Some(url), None));
        assert!(!checkout_session_matches(&good, None, Some(1)));
        for bad in [
            "https://checkout.stripe.com.evil.example/x",
            "https://evil.example/https://checkout.stripe.com/x",
            "http://checkout.stripe.com/x",
            "https://checkout.stripe.com/",
            "https://checkout.stripe.com/x?next=https://evil",
        ] {
            assert!(
                !checkout_session_matches(&good, Some(bad), Some(1)),
                "a bad URL was taken"
            );
        }
        for answer in [
            Answer {
                livemode: Some(true),
                ..good
            },
            Answer {
                livemode: None,
                ..good
            },
            Answer {
                id: Some("pi_1"),
                ..good
            },
            Answer {
                object: Some("payment_intent"),
                ..good
            },
        ] {
            assert!(!checkout_session_matches(&answer, Some(url), Some(1)));
        }
        assert!(is_id_of("pi_3Abc", "pi"));
        assert!(!is_id_of("pi_3Abc/../x", "pi"));
        assert!(!is_id_of("ch_1", "pi"));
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

    #[test]
    fn a_transfer_names_its_charge_its_payee_and_its_record_and_nothing_else() {
        let pay = "pay_0123456789abcdef0123456789abcdef";
        let fields = transfer_fields(pay, 2500, "acct_1Fake", "ch_1Fake").unwrap();
        assert_eq!(
            fields,
            vec![
                ("amount", "2500".to_string()),
                ("currency", "usd".to_string()),
                ("destination", "acct_1Fake".to_string()),
                ("source_transaction", "ch_1Fake".to_string()),
                ("transfer_group", pay.to_string()),
            ]
        );
        assert!(transfer_fields(pay, 150_000, "acct_1Fake", "py_1Fake").is_some());
        for (p, amount, account, charge) in [
            ("per_x", 2500, "acct_1Fake", "ch_1Fake"),
            (pay, 0, "acct_1Fake", "ch_1Fake"),
            (pay, 2500, "acct_", "ch_1Fake"),
            (pay, 2500, "acct_1Fake", "pi_1Fake"),
            (pay, 2500, "acct_1Fake/x", "ch_1Fake"),
        ] {
            assert!(transfer_fields(p, amount, account, charge).is_none());
        }
        let answer = Answer {
            id: Some("tr_1Fake"),
            object: Some("transfer"),
            livemode: Some(false),
        };
        let got = TransferAnswer {
            amount: Some(2500),
            currency: Some("usd"),
            destination: Some("acct_1Fake"),
            source_transaction: Some("ch_1Fake"),
        };
        assert!(transfer_matches(
            &answer,
            &got,
            2500,
            "acct_1Fake",
            "ch_1Fake"
        ));
        assert!(!transfer_matches(
            &answer,
            &got,
            2499,
            "acct_1Fake",
            "ch_1Fake"
        ));
        assert!(!transfer_matches(
            &answer,
            &got,
            2500,
            "acct_2Fake",
            "ch_1Fake"
        ));
        assert!(!transfer_matches(
            &answer,
            &got,
            2500,
            "acct_1Fake",
            "ch_2Fake"
        ));
        let live = Answer {
            livemode: Some(true),
            ..answer
        };
        assert!(!transfer_matches(
            &live,
            &got,
            2500,
            "acct_1Fake",
            "ch_1Fake"
        ));
        let other = Answer {
            object: Some("charge"),
            ..answer
        };
        assert!(!transfer_matches(
            &other,
            &got,
            2500,
            "acct_1Fake",
            "ch_1Fake"
        ));
        let eur = TransferAnswer {
            currency: Some("eur"),
            ..got
        };
        assert!(!transfer_matches(
            &answer,
            &eur,
            2500,
            "acct_1Fake",
            "ch_1Fake"
        ));
    }

    #[test]
    fn a_dispute_is_read_and_lists_are_filtered_by_one_id_of_their_shape() {
        assert_eq!(
            read(Some(KEY), ReadKind::Dispute, "dp_9").unwrap().url,
            "https://api.stripe.com/v1/disputes/dp_9"
        );
        assert_eq!(read(Some(KEY), ReadKind::Dispute, "ch_9"), None);
        assert_eq!(
            list(Some(KEY), ListKind::TransfersByGroup, "pay_0123abcd")
                .unwrap()
                .url,
            "https://api.stripe.com/v1/transfers?transfer_group=pay_0123abcd&limit=10"
        );
        assert_eq!(
            list(Some(KEY), ListKind::DisputesByCharge, "ch_9")
                .unwrap()
                .url,
            "https://api.stripe.com/v1/disputes?charge=ch_9&limit=10"
        );
        assert_eq!(
            list(Some(KEY), ListKind::DisputesByCharge, "py_9")
                .unwrap()
                .url,
            "https://api.stripe.com/v1/disputes?charge=py_9&limit=10"
        );
        let get = list(Some(KEY), ListKind::TransfersByGroup, "pay_1").unwrap();
        assert_eq!(get.method, "GET");
        assert_eq!(get.body, None);
        for (kind, id) in [
            (ListKind::TransfersByGroup, "ch_9"),
            (ListKind::TransfersByGroup, "pay_1&limit=100"),
            (ListKind::TransfersByGroup, "pay_1#x"),
            (ListKind::DisputesByCharge, "pi_9"),
            (ListKind::DisputesByCharge, "ch_9&charge=ch_8"),
            (ListKind::RefundsByCharge, "pi_9"),
            (ListKind::RefundsByCharge, "ch_9&charge=ch_8"),
        ] {
            assert_eq!(list(Some(KEY), kind, id), None, "{id}");
        }
        assert_eq!(list(None, ListKind::TransfersByGroup, "pay_1"), None);
        assert_eq!(
            list(Some("sk_test_x"), ListKind::TransfersByGroup, "pay_1"),
            None
        );
        let item = |id, object, livemode| Answer {
            id: Some(id),
            object: Some(object),
            livemode,
        };
        assert!(list_item_matches(
            ListKind::TransfersByGroup,
            &item("tr_1", "transfer", Some(false))
        ));
        assert!(list_item_matches(
            ListKind::DisputesByCharge,
            &item("dp_1", "dispute", Some(false))
        ));
        assert!(!list_item_matches(
            ListKind::TransfersByGroup,
            &item("tr_1", "transfer", Some(true))
        ));
        assert!(!list_item_matches(
            ListKind::TransfersByGroup,
            &item("tr_1", "transfer", None)
        ));
        assert!(!list_item_matches(
            ListKind::TransfersByGroup,
            &item("po_1", "transfer", Some(false))
        ));
        assert!(!list_item_matches(
            ListKind::DisputesByCharge,
            &item("dp_1", "charge", Some(false))
        ));
    }

    #[test]
    fn a_payment_intent_is_canceled_at_its_own_path() {
        let path = payment_intent_cancel_path("pi_9").unwrap();
        assert_eq!(path, "/v1/payment_intents/pi_9/cancel");
        let call = write(Some(KEY), &path, &[], "podster:pay_1:cancel_intent").unwrap();
        assert_eq!(
            call.url,
            "https://api.stripe.com/v1/payment_intents/pi_9/cancel"
        );
        for bad in ["ch_9", "pi_9/../x", "pi_9?x=1", ""] {
            assert_eq!(payment_intent_cancel_path(bad), None, "{bad}");
        }
        let answer = |id, object, livemode| Answer {
            id: Some(id),
            object: Some(object),
            livemode,
        };
        assert!(cancel_answer_matches(
            "pi_9",
            &answer("pi_9", "payment_intent", Some(false))
        ));
        assert!(!cancel_answer_matches(
            "pi_9",
            &answer("pi_8", "payment_intent", Some(false))
        ));
        assert!(!cancel_answer_matches(
            "pi_9",
            &answer("pi_9", "payment_intent", Some(true))
        ));
        assert!(!cancel_answer_matches(
            "pi_9",
            &answer("pi_9", "charge", Some(false))
        ));
    }

    #[test]
    fn a_charges_refunds_are_listed_by_the_charge() {
        assert_eq!(
            list(Some(KEY), ListKind::RefundsByCharge, "ch_9")
                .unwrap()
                .url,
            "https://api.stripe.com/v1/refunds?charge=ch_9&limit=10"
        );
        assert_eq!(
            list(Some(KEY), ListKind::RefundsByCharge, "py_9")
                .unwrap()
                .url,
            "https://api.stripe.com/v1/refunds?charge=py_9&limit=10"
        );
        assert_eq!(list(Some(KEY), ListKind::RefundsByCharge, "re_9"), None);
        let item = |id, object, livemode| Answer {
            id: Some(id),
            object: Some(object),
            livemode,
        };
        for id in ["re_1", "pyr_1"] {
            assert!(list_item_matches(
                ListKind::RefundsByCharge,
                &item(id, "refund", Some(false))
            ));
        }
        assert!(!list_item_matches(
            ListKind::RefundsByCharge,
            &item("re_1", "refund", Some(true))
        ));
        assert!(!list_item_matches(
            ListKind::RefundsByCharge,
            &item("tr_1", "refund", Some(false))
        ));
        assert!(!list_item_matches(
            ListKind::RefundsByCharge,
            &item("re_1", "transfer", Some(false))
        ));
    }
    #[test]
    fn a_failure_is_labelled_by_the_endpoints_shape_never_its_ids() {
        assert_eq!(write_endpoint(ACCOUNTS_PATH), "accounts.create");
        assert_eq!(write_endpoint(ACCOUNT_LINKS_PATH), "account_links.create");
        assert_eq!(
            write_endpoint(&login_link_path("acct_9").unwrap()),
            "accounts.login_links.create"
        );
        assert_eq!(
            write_endpoint(CHECKOUT_SESSIONS_PATH),
            "checkout.sessions.create"
        );
        assert_eq!(
            write_endpoint("/v1/checkout/sessions/cs_test_9/expire"),
            "checkout.sessions.expire"
        );
        assert_eq!(write_endpoint(TRANSFERS_PATH), "transfers.create");
        assert_eq!(write_endpoint(REFUNDS_PATH), "refunds.create");
        assert_eq!(
            write_endpoint(&payment_intent_cancel_path("pi_9").unwrap()),
            "payment_intents.cancel"
        );
        for other in [
            "/v1/customers",
            "/v2/accounts",
            "accounts",
            "/v1/accounts/acct_9",
            "",
        ] {
            assert_eq!(write_endpoint(other), "other", "{other}");
        }
        assert_eq!(ReadKind::Account.endpoint(), "accounts.retrieve");
        assert_eq!(
            ReadKind::CheckoutSession.endpoint(),
            "checkout.sessions.retrieve"
        );
        assert_eq!(ListKind::DisputesByCharge.endpoint(), "disputes.list");
    }

    #[test]
    fn only_a_stripe_shaped_error_word_is_kept() {
        assert_eq!(
            error_word(Some("more_permissions_required")),
            "more_permissions_required"
        );
        assert_eq!(
            error_word(Some("invalid_request_error")),
            "invalid_request_error"
        );
        assert_eq!(error_word(None), "none");
        let long = "a".repeat(65);
        for odd in [
            "",
            "Bad",
            "has space",
            "rk_test_51Fake0000",
            "https://api.stripe.com",
            "per-1",
            "émoji",
            long.as_str(),
        ] {
            assert_eq!(error_word(Some(odd)), "other", "{odd}");
        }
        assert_eq!(error_word(Some(&"a".repeat(64))), "a".repeat(64));
    }
}
