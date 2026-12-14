//! Every call Podster makes to Stripe goes through here, and every Stripe nudge comes in here (issue 846,
//! docs/spec/PAID-TASKS.md sections 3.1, 3.2 and 4.5; slice P3).
//!
//! **The client.** [`Stripe`] sends what `podster_egress::stripe` builds: `https://api.stripe.com` only, a pinned
//! `Stripe-Version`, and on a write an idempotency key from Podster's record ID and the step. It exists only while
//! `STRIPE_API_KEY` is a restricted test key, `rk_test_…`; with any other key, or none, every call is refused before
//! anything is sent. The key never leaves this file: it isn't returned, logged, stored or put in an error, and a failure
//! carries an HTTP status or a fixed word, never Stripe's text. Tests never reach Stripe: the test pool's outbound
//! service answers for it.
//!
//! **A failure's log line.** Every failed call logs one line, `stripe.failed`, so a cause such as a key missing a
//! permission can be seen (P10's staging run saw only `provider_unavailable`). It carries only the Podster IDs the client
//! was given (room, payment, person), a fixed label for the endpoint, the failure's word, Stripe's HTTP status, and
//! Stripe's `error.type` and `error.code`, each kept only if it's a fixed lower-case word (`podster_egress::stripe::
//! error_word`). Never Stripe's message, a body, a URL, the key, or any Stripe object's field or ID. What clients are
//! answered doesn't change.
//!
//! **The nudge.** `POST /v1/stripe/nudges` takes the gateway's delivery assertion for a Stripe event whose signature it
//! verified, and a body of IDs and the event's type. `stripe_object_index` (a read model that authorizes nothing) says
//! which room's task the object belongs to, and that room marks its payment record as due a read, if the object is one of
//! that record's own. The event's payload never reaches here, and its metadata never routes anything. Every nudge past the
//! assertion gets the same `202`, whether anything took it or not, and it keeps working while `PAID_TASKS` is off. A key
//! that isn't a test key answers `payments_off`. A person's object, their connected account, goes to that person's own
//! object instead (slice P4, `crate::payouts`). A dispute's nudge (slice P8) names a dispute Podster never made, so no row
//! routes it: Podster reads the dispute from Stripe with its own key and routes the nudge by the charge or PaymentIntent
//! that read names, each only through its own row. A round of idea rewards' object (issue 919, slice R6) is indexed under
//! [`ROUND_KIND`], the round's ID in the row's task column, and goes to its room as the round's, never as a task's: the
//! room marks the round due its read only if the object is one the round holds. A payout's nudge ("Paid out") names a
//! payout Podster never made: it goes to the person who holds the account, as above, and then the rooms of that person's
//! newest paid work are asked to mark due their records still `transferred` to that account (`workspace::payment_payout`),
//! and the rooms of the idea rewards transferred to it, by their own index rows ([`REWARD_PAYOUT_KIND`]), their rewards
//! (`workspace::idea_reward_paid_out`). A dispute's nudge that reaches no room, because the room was erased (Stripe allows
//! disputes for months) or no index row ever named its charge, is told to operators as a finding
//! ([`DISPUTE_UNROUTED`]), by the dispute's ID with the event's type, one row for each dispute however often it comes. A
//! dispute Podster couldn't read, or a finding that wasn't kept, isn't answered `202`, so Stripe sends it again.
//! Logs carry the event's ID, the room's ID and a fixed code.
use crate::error::ApiError;
use futures_util::future::{select, Either};
use podster_assertion::{verify_provider_delivery, KeySet};
use podster_core::stripe_nudges::{acts_on, is_well_formed, Nudge};
use podster_egress::stripe::{self as policy, Answer, Call, ConnectedList, ListKind, ReadKind};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::Duration;
use wasm_bindgen::JsValue;
use worker::*;

type R<T> = std::result::Result<T, ApiError>;

/// The route, the contract's `receiveStripeNudge`.
pub const NUDGE_PATH: &str = "/v1/stripe/nudges";
/// The room's side of a nudge, reached only from here.
pub const INTERNAL_STRIPE_NUDGE: &str = "/internal/stripe-nudge";
/// The `stripe_object_index` kind of a round of idea rewards' own objects (issue 919, slice R6): its Checkout Session,
/// PaymentIntent, charge and refund. The row's `task_id` holds the round's ID.
pub const ROUND_KIND: &str = "idea_round";
/// The index kind of an idea reward's payout route ("Paid out", IDEAS.md section 11.11): keyed [`reward_payout_key`], the
/// reward's room, and the reward's ID in the row's task column.
pub const REWARD_PAYOUT_KIND: &str = "idea_reward_payout";
/// The operators' finding (`takedown_finding`, read at `GET /v1/moderation/takedown-findings`) for a dispute whose nudge
/// reaches no room: the subject is the dispute's ID, the detail the event's type. Its key is the code and the dispute, so a
/// repeated or later event of the same dispute counts the one row again and never adds another.
pub const DISPUTE_UNROUTED: &str = "stripe_dispute_unrouted";

/// An idea reward's payout route's key: the account its transfer went to, then the reward. No Stripe object ID holds a
/// `/`, so the key never answers a lookup of a real object.
pub fn reward_payout_key(account: &str, reward: &str) -> String {
    format!("{account}/{reward}")
}

/// A nudge is a few IDs. Anything longer isn't one.
const MAX_BODY_BYTES: usize = 1024;
/// The gateway waits five seconds for this, and Stripe longer for the gateway.
const ROOM_TIMEOUT_MS: u64 = 3_000;
/// How long a call to Stripe may take.
const CALL_TIMEOUT_MS: u64 = 10_000;
/// The objects read here are a few kilobytes. A longer answer isn't read.
const MAX_ANSWER_BYTES: usize = 256 * 1024;

/// The configured key, as it is. Only [`policy::test_key`] decides whether it's usable.
fn configured_key(env: &Env) -> Option<String> {
    env.secret("STRIPE_API_KEY").ok().map(|v| v.to_string())
}

/// Whether `STRIPE_API_KEY` is a restricted test key. Anything else switches every payment route and call off.
pub fn key_is_test(env: &Env) -> bool {
    policy::test_key(configured_key(env).as_deref()).is_some()
}

/// The refusal for a key that isn't a test key.
pub fn payments_off() -> ApiError {
    ApiError::api(404, "payments_off")
}

/// Why a call to Stripe didn't give a usable answer. Never Stripe's text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    /// Nothing was sent: the call wasn't one this client makes.
    Refused,
    /// No answer in time, or none at all.
    Unreachable,
    /// Stripe answered with this status.
    Status(u16),
    /// Stripe answered this status with an error of type `idempotency_error` (slice P6): the key was refused, which says
    /// nothing of what the key's first request made.
    Idempotency(u16),
    /// An answer that isn't what was asked for.
    Unreadable,
}

impl Failure {
    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            Failure::Refused => "refused",
            Failure::Unreachable => "unreachable",
            Failure::Status(_) => "status",
            Failure::Idempotency(_) => "idempotency",
            Failure::Unreadable => "unreadable",
        }
    }
}

/// A Stripe client holding a test key. There's no other way to make one.
pub struct Stripe {
    key: String,
    about: About,
}

/// The Podster IDs a failure's log line names, as the caller knows them. Never a Stripe ID.
#[derive(Clone, Default)]
struct About {
    room: Option<String>,
    payment: Option<String>,
    person: Option<String>,
}

/// What Stripe answered a failed call with, as a log line may carry it.
#[derive(Clone, Copy)]
struct Answered<'a> {
    status: Option<u16>,
    error: Option<&'a Value>,
}

const NOT_ANSWERED: Answered<'static> = Answered {
    status: None,
    error: None,
};

impl Stripe {
    /// The client, or `None` unless `STRIPE_API_KEY` is a restricted test key.
    pub fn from_env(env: &Env) -> Option<Stripe> {
        let key = configured_key(env)?;
        policy::test_key(Some(&key))?;
        Some(Stripe {
            key,
            about: About::default(),
        })
    }

    /// The same client, its failures logged as the room's. A room ID that isn't one is left out.
    pub fn in_room(mut self, room: Option<String>) -> Stripe {
        self.about.room = room.filter(|room| crate::valid_id(room));
        self
    }

    /// A client like this one, its failures logged as this payment record's.
    pub fn for_payment(&self, payment: &str) -> Stripe {
        let mut about = self.about.clone();
        about.payment = policy::is_id_of(payment, "pay").then(|| payment.to_string());
        Stripe {
            key: self.key.clone(),
            about,
        }
    }

    /// The same client, its failures logged as this person's.
    pub fn for_person(mut self, person: &str) -> Stripe {
        self.about.person = policy::is_id_of(person, "per").then(|| person.to_string());
        self
    }

    /// The one log line of a failed call: Podster's IDs, the endpoint's label, the failure's word, and Stripe's status,
    /// `error.type` and `error.code` as fixed words. A write's record, a payment's or a person's, names whichever the
    /// client wasn't given.
    fn failed(
        &self,
        endpoint: &'static str,
        record: Option<&str>,
        failure: Failure,
        answered: Answered<'_>,
    ) -> Failure {
        let mut about = self.about.clone();
        if let Some(record) = record {
            if about.payment.is_none() && policy::is_id_of(record, "pay") {
                about.payment = Some(record.to_string());
            }
            if about.person.is_none() && policy::is_id_of(record, "per") {
                about.person = Some(record.to_string());
            }
        }
        let word = |field: &str| {
            policy::error_word(answered.error.and_then(|e| e[field].as_str())).to_string()
        };
        console_log!(
            "{}",
            json!({
                "at": "stripe.failed",
                "endpoint": endpoint,
                "failure": failure.code(),
                "status": answered.status,
                "type": word("type"),
                "code": word("code"),
                "room": about.room,
                "payment": about.payment,
                "person": about.person,
            })
        );
        failure
    }

    /// Reads one object, and takes it only if Stripe answered with that object, of that kind, in test mode.
    pub async fn read(&self, kind: ReadKind, id: &str) -> std::result::Result<Value, Failure> {
        let fail = |failure, answered| self.failed(kind.endpoint(), None, failure, answered);
        let call = policy::read(Some(&self.key), kind, id)
            .ok_or_else(|| fail(Failure::Refused, NOT_ANSWERED))?;
        let (status, answer) = send(call)
            .await
            .map_err(|failure| fail(failure, NOT_ANSWERED))?;
        let answered = Answered {
            status: Some(status),
            error: Some(&answer["error"]),
        };
        if status != 200 {
            return Err(fail(Failure::Status(status), answered));
        }
        let fields = Answer {
            id: answer["id"].as_str(),
            object: answer["object"].as_str(),
            livemode: answer["livemode"].as_bool(),
        };
        if !policy::read_answer_matches(kind, id, &fields) {
            return Err(fail(Failure::Unreadable, answered));
        }
        Ok(answer)
    }

    /// Reads one list (slice P8), and takes it only if Stripe answered a `list` whose every item is of the kind listed, in
    /// test mode. Answers the items and the list's own `has_more`.
    pub async fn list(
        &self,
        kind: ListKind,
        id: &str,
    ) -> std::result::Result<(Vec<Value>, Option<bool>), Failure> {
        let fail = |failure, answered| self.failed(kind.endpoint(), None, failure, answered);
        let call = policy::list(Some(&self.key), kind, id)
            .ok_or_else(|| fail(Failure::Refused, NOT_ANSWERED))?;
        let (status, answer) = send(call)
            .await
            .map_err(|failure| fail(failure, NOT_ANSWERED))?;
        let answered = || Answered {
            status: Some(status),
            error: Some(&answer["error"]),
        };
        if status != 200 {
            return Err(fail(Failure::Status(status), answered()));
        }
        let items = answer["data"]
            .as_array()
            .ok_or_else(|| fail(Failure::Unreadable, answered()))?;
        let taken = answer["object"].as_str() == Some("list")
            && items.iter().all(|item| {
                policy::list_item_matches(
                    kind,
                    &Answer {
                        id: item["id"].as_str(),
                        object: item["object"].as_str(),
                        livemode: item["livemode"].as_bool(),
                    },
                )
            });
        if !taken {
            return Err(fail(Failure::Unreadable, answered()));
        }
        Ok((items.clone(), answer["has_more"].as_bool()))
    }

    /// Reads one list on a payee's connected account ("Paid out"), sent with `Stripe-Account` naming `account`, and takes it
    /// only if Stripe answered a `list` whose every item is of the kind listed and not live. Answers the items and the
    /// list's own `has_more`.
    pub async fn connected_list(
        &self,
        account: &str,
        kind: ConnectedList<'_>,
    ) -> std::result::Result<(Vec<Value>, Option<bool>), Failure> {
        let fail = |failure, answered| self.failed(kind.endpoint(), None, failure, answered);
        let call = policy::connected_list(Some(&self.key), account, kind)
            .ok_or_else(|| fail(Failure::Refused, NOT_ANSWERED))?;
        let (status, answer) = send(call)
            .await
            .map_err(|failure| fail(failure, NOT_ANSWERED))?;
        let answered = || Answered {
            status: Some(status),
            error: Some(&answer["error"]),
        };
        if status != 200 {
            return Err(fail(Failure::Status(status), answered()));
        }
        let items = answer["data"]
            .as_array()
            .ok_or_else(|| fail(Failure::Unreadable, answered()))?;
        let taken = answer["object"].as_str() == Some("list")
            && items.iter().all(|item| {
                policy::connected_item_matches(
                    kind,
                    &Answer {
                        id: item["id"].as_str(),
                        object: item["object"].as_str(),
                        livemode: item["livemode"].as_bool(),
                    },
                )
            });
        if !taken {
            return Err(fail(Failure::Unreadable, answered()));
        }
        Ok((items.clone(), answer["has_more"].as_bool()))
    }

    /// One write to a fixed `/v1/…` path, keyed by Podster's record and the step, so a retry makes one Stripe object.
    /// Its answer is taken only as a test-mode object. Slice P5 expires an orphaned Checkout Session with it; test builds
    /// also call it through `/test/stripe-write`.
    pub async fn write(
        &self,
        path: &str,
        fields: &[(&str, &str)],
        record_id: &str,
        step: &str,
    ) -> std::result::Result<Value, Failure> {
        self.write_taking(path, fields, record_id, step, |answer| {
            policy::write_answer_matches(&Answer {
                id: answer["id"].as_str(),
                object: answer["object"].as_str(),
                livemode: answer["livemode"].as_bool(),
            })
        })
        .await
    }

    /// A write as [`Stripe::write`] makes one, whose answer is taken only if `takes` says it's what was asked for: an
    /// account and an Account Link are checked by their own rules (`podster_egress::stripe`), since neither answers as
    /// other objects do.
    pub async fn write_taking(
        &self,
        path: &str,
        fields: &[(&str, &str)],
        record_id: &str,
        step: &str,
        takes: impl Fn(&Value) -> bool,
    ) -> std::result::Result<Value, Failure> {
        let endpoint = policy::write_endpoint(path);
        let fail = |failure, answered| self.failed(endpoint, Some(record_id), failure, answered);
        let key = policy::idempotency_key(record_id, step)
            .ok_or_else(|| fail(Failure::Refused, NOT_ANSWERED))?;
        let call = policy::write(Some(&self.key), path, fields, &key)
            .ok_or_else(|| fail(Failure::Refused, NOT_ANSWERED))?;
        let (status, answer) = send(call)
            .await
            .map_err(|failure| fail(failure, NOT_ANSWERED))?;
        let answered = || Answered {
            status: Some(status),
            error: Some(&answer["error"]),
        };
        if !(200..300).contains(&status) {
            if answer["error"]["type"].as_str() == Some("idempotency_error") {
                return Err(fail(Failure::Idempotency(status), answered()));
            }
            return Err(fail(Failure::Status(status), answered()));
        }
        if !takes(&answer) {
            return Err(fail(Failure::Unreadable, answered()));
        }
        Ok(answer)
    }
}

/// Whether `PAID_TASKS` is `"true"`, the kill switch (docs/spec/PAID-TASKS.md section 6). Anything else, or nothing, is
/// off: new onboarding, budgets, funding, releases and confirmations answer `payments_off`, and reads, nudges and
/// operators' flags keep working.
pub fn paid_tasks_on(env: &Env) -> bool {
    matches!(crate::setting(env, "PAID_TASKS"), crate::Setting::Text(value) if value == "true")
}

/// Sends one call and reads at most [`MAX_ANSWER_BYTES`] of its JSON answer. No redirect is followed.
async fn send(call: Call) -> std::result::Result<(u16, Value), Failure> {
    let controller = AbortController::default();
    let signal = controller.signal();
    let attempt = async move {
        let headers = Headers::new();
        for (name, value) in &call.headers {
            headers.set(name, value)?;
        }
        let method = if call.method == "POST" {
            Method::Post
        } else {
            Method::Get
        };
        let mut init = RequestInit::new();
        init.with_method(method)
            .with_headers(headers)
            .with_redirect(RequestRedirect::Manual);
        if let Some(body) = call.body {
            init.with_body(Some(body.into()));
        }
        let mut response = Fetch::Request(Request::new_with_init(&call.url, &init)?)
            .send_with_signal(&signal)
            .await?;
        let status = response.status_code();
        let parsed = match crate::github::bounded_body(&mut response, MAX_ANSWER_BYTES).await? {
            Some(bytes) if !bytes.is_empty() => {
                serde_json::from_slice(&bytes).unwrap_or(Value::Null)
            }
            _ => Value::Null,
        };
        Ok::<_, Error>((status, parsed))
    };
    let timeout = Delay::from(Duration::from_millis(CALL_TIMEOUT_MS));
    #[cfg(feature = "failpoints")]
    let timeout = {
        drop(timeout);
        Delay::from(Duration::from_millis(crate::test_clock::call_timeout_ms(
            CALL_TIMEOUT_MS,
        )))
    };
    let answer = match select(Box::pin(attempt), timeout).await {
        Either::Left((Ok(answer), _)) => Ok(answer),
        Either::Left((Err(_), _)) | Either::Right(_) => Err(Failure::Unreachable),
    };
    controller.abort();
    answer
}

/// Test builds only: one write through the client, against the test pool's stand-in for Stripe, since nothing in this
/// slice writes yet. The answer is the status and the stand-in's answer, or the failure's code.
#[cfg(feature = "failpoints")]
pub async fn test_write(env: &Env, body: Value) -> Result<Response> {
    let Some(client) = Stripe::from_env(env) else {
        return Response::from_json(&json!({ "failure": "payments_off" }));
    };
    let fields: Vec<(String, String)> = body["fields"]
        .as_array()
        .map(|all| {
            all.iter()
                .filter_map(|pair| {
                    Some((pair[0].as_str()?.to_string(), pair[1].as_str()?.to_string()))
                })
                .collect()
        })
        .unwrap_or_default();
    let fields: Vec<(&str, &str)> = fields
        .iter()
        .map(|(n, v)| (n.as_str(), v.as_str()))
        .collect();
    let answer = client
        .write(
            body["path"].as_str().unwrap_or_default(),
            &fields,
            body["record"].as_str().unwrap_or_default(),
            body["step"].as_str().unwrap_or_default(),
        )
        .await;
    match answer {
        Ok(answer) => Response::from_json(&json!({ "answer": answer })),
        Err(failure) => Response::from_json(&json!({ "failure": failure.code() })),
    }
}

pub fn is_nudge_route(method: &Method, path: &str) -> bool {
    *method == Method::Post && path == NUDGE_PATH
}

/// Exactly what the gateway sends. An unknown field is refused, so an amount or a name can't ride along.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Sent {
    event_id: String,
    event_type: String,
    object_id: String,
    account_id: Option<String>,
}

fn accepted() -> R<Response> {
    Ok(Response::from_json(&json!({ "accepted": true }))?.with_status(202))
}

fn log(event: &str, room: Option<&str>, outcome: &str) {
    console_log!(
        "{}",
        json!({ "at": "stripe.nudge", "event": event, "room": room, "outcome": outcome })
    );
}

/// One row of `stripe_object_index`, by object ID. `None` when there's none or it doesn't read as one.
async fn indexed(db: &D1Database, object_id: &str) -> R<Option<Value>> {
    Ok(db
        .prepare("SELECT kind, workspace_id, task_id, person_id FROM stripe_object_index WHERE object_id = ?")
        .bind(&[JsValue::from_str(object_id)])?
        .first::<Value>(None)
        .await?)
}

/// Where a dispute's nudge goes, by the dispute as Podster reads it from Stripe.
enum DisputeRoute {
    /// The index row of the charge, or else the PaymentIntent, that the dispute is on, and the object it names.
    Routed(Value, String),
    /// The dispute was read, and no index row routes it: its room was erased, or Podster never indexed its charge.
    Unrouted,
    /// The dispute couldn't be read, so where it goes isn't known. Stripe is asked to send it again.
    Unread,
}

/// Reads the dispute from Stripe and routes it by the charge, or else the PaymentIntent, the read names, each only
/// through its own index row.
async fn dispute_route(env: &Env, db: &D1Database, dispute: &str) -> R<DisputeRoute> {
    let Some(stripe) = Stripe::from_env(env) else {
        return Ok(DisputeRoute::Unread);
    };
    let Ok(read) = stripe.read(ReadKind::Dispute, dispute).await else {
        return Ok(DisputeRoute::Unread);
    };
    let charge = read["charge"]
        .as_str()
        .filter(|id| policy::is_id_of(id, "ch") || policy::is_id_of(id, "py"));
    let intent = read["payment_intent"]
        .as_str()
        .filter(|id| policy::is_id_of(id, "pi"));
    for on in [charge, intent].into_iter().flatten() {
        if let Some(row) = indexed(db, on).await? {
            return Ok(DisputeRoute::Routed(row, on.to_string()));
        }
    }
    Ok(DisputeRoute::Unrouted)
}

/// A payout nudge's fan-out ("Paid out"): the person's index of their paid work (its newest page, routing only) names the
/// records and their rooms; each room is asked, at once and within the nudge's time, to mark due those of them still
/// `transferred` to `account`. The payout itself routes nothing, and each room checks its own records. Answers
/// `marked_due` if any room marked one. A room that fails or doesn't answer in time is left to its six-hourly read.
async fn payout_rooms(env: &Env, person: &str, account: &str, nudge: &Nudge) -> &'static str {
    use crate::principal::paid_work::{call, LIST};
    let Ok(mut answer) = call(
        env,
        person,
        LIST,
        &json!({ "person": person, "before": null }),
    )
    .await
    else {
        return "no_record";
    };
    if answer.status_code() != 200 {
        return "no_record";
    }
    let Ok(index) = answer.json::<Value>().await else {
        return "no_record";
    };
    let mut by_room: std::collections::BTreeMap<String, Vec<Value>> = Default::default();
    for entry in index["items"].as_array().into_iter().flatten() {
        let room = entry["workspace_id"]
            .as_str()
            .filter(|r| crate::valid_id(r));
        let payment = entry["payment_id"]
            .as_str()
            .filter(|p| policy::is_id_of(p, "pay"));
        if let (Some(room), Some(payment)) = (room, payment) {
            by_room
                .entry(room.to_string())
                .or_default()
                .push(Value::from(payment));
        }
    }
    ask_rooms(env, account, nudge, by_room, "payment_ids").await
}

/// Asks each room, at once and within the nudge's time, to mark due its records `field` names that are still
/// `transferred` to `account` (a payout nudge, "Paid out"). Answers `marked_due` if any room marked one. A room that fails
/// or doesn't answer in time is left to its six-hourly read.
async fn ask_rooms(
    env: &Env,
    account: &str,
    nudge: &Nudge,
    by_room: std::collections::BTreeMap<String, Vec<Value>>,
    field: &str,
) -> &'static str {
    let asks = by_room.into_iter().map(|(room, ids)| async move {
        let stub = env
            .durable_object("WORKSPACE")?
            .id_from_name(&room)?
            .get_stub()?;
        let message = json!({
            "event_id": nudge.event_id,
            "event_type": nudge.event_type,
            "object_id": nudge.object_id,
            "payout_account": account,
            field: ids,
        });
        let mut answer = crate::forward(
            stub,
            INTERNAL_STRIPE_NUDGE,
            "",
            Headers::new(),
            Method::Post,
            Some(message.to_string()),
        )
        .await?;
        if answer.status_code() >= 400 {
            log(&nudge.event_id, Some(&room), "room_error");
            return Ok::<bool, ApiError>(false);
        }
        let outcome: Value = answer.json().await?;
        let outcome = outcome["outcome"].as_str().unwrap_or("unknown").to_string();
        log(&nudge.event_id, Some(&room), &outcome);
        Ok(outcome == "marked_due")
    });
    let all = Box::pin(futures_util::future::join_all(asks));
    let limit = Box::pin(Delay::from(Duration::from_millis(ROOM_TIMEOUT_MS)));
    match select(all, limit).await {
        Either::Left((answers, _)) if answers.iter().any(|a| matches!(a, Ok(true))) => "marked_due",
        Either::Left(_) => "no_record",
        Either::Right(_) => "room_unavailable",
    }
}

/// A payout nudge's fan-out to idea rewards ("Paid out", IDEAS.md section 11.11): the index rows a reward's transfer wrote
/// for its account ([`REWARD_PAYOUT_KIND`], keyed [`reward_payout_key`]), newest 50, name the rewards and their rooms; each
/// room marks due only those of its rewards still `transferred` to `account`. The rows authorize nothing.
async fn reward_payout_rooms(
    env: &Env,
    db: &D1Database,
    account: &str,
    nudge: &Nudge,
) -> &'static str {
    // Every key for this account, and no other's: account IDs hold no `/`, which sorts just below `0`.
    let (low, high) = (format!("{account}/"), format!("{account}0"));
    let Ok(statement) = db
        .prepare(
            "SELECT workspace_id, task_id FROM stripe_object_index WHERE object_id >= ? AND object_id < ? AND kind = ?
               ORDER BY created_at DESC, object_id LIMIT 50",
        )
        .bind(&[
            JsValue::from_str(&low),
            JsValue::from_str(&high),
            JsValue::from_str(REWARD_PAYOUT_KIND),
        ])
    else {
        return "no_record";
    };
    let Ok(found) = statement.all().await else {
        return "no_record";
    };
    let Ok(found) = found.results::<Value>() else {
        return "no_record";
    };
    let mut by_room: std::collections::BTreeMap<String, Vec<Value>> = Default::default();
    for entry in &found {
        let room = entry["workspace_id"]
            .as_str()
            .filter(|r| crate::valid_id(r));
        let reward = entry["task_id"].as_str().filter(|id| {
            podster_core::idea_rewards::is_record_id(
                id,
                podster_core::idea_rewards::REWARD_ID_PREFIX,
            )
        });
        if let (Some(room), Some(reward)) = (room, reward) {
            by_room
                .entry(room.to_string())
                .or_default()
                .push(Value::from(reward));
        }
    }
    if by_room.is_empty() {
        return "no_record";
    }
    ask_rooms(env, account, nudge, by_room, "reward_ids").await
}

/// Keeps the operators' [`DISPUTE_UNROUTED`] finding for a dispute's nudge that reaches no room: IDs and the event's type
/// only, never an amount, a name or anything of the room's. Whether the finding was kept: a record that turned it away
/// (its code's own 1,000 rows are full) or didn't answer is not kept, and the nudge then isn't answered `202`.
async fn tell_unrouted_dispute(env: &Env, nudge: &Nudge) -> bool {
    let finding = json!({
        "code": DISPUTE_UNROUTED,
        "subject": nudge.object_id,
        "detail": nudge.event_type,
    });
    let answer = crate::moderation::call(
        env,
        crate::reconcile::FINDING_PATH,
        Method::Post,
        Some(finding),
    )
    .await;
    let Ok(mut answer) = answer else {
        return false;
    };
    if answer.status_code() != 200 {
        return false;
    }
    answer
        .json::<Value>()
        .await
        .is_ok_and(|kept| kept["kept"] == Value::Bool(true))
}

pub async fn nudge(mut req: Request, env: Env) -> R<Response> {
    let token = req
        .headers()
        .get("x-podster-assertion")?
        .ok_or(ApiError::invalid_assertion())?;
    let keys = KeySet::from_json(&env.secret("ASSERTION_KEYS")?.to_string())
        .map_err(|_| ApiError::internal("bad ASSERTION_KEYS"))?;
    let now = (Date::now().as_millis() / 1000) as i64;
    let claim =
        verify_provider_delivery(&token, &keys, now).map_err(|_| ApiError::invalid_assertion())?;
    if claim.provider != "stripe" {
        return Err(ApiError::invalid_assertion());
    }
    let body = req.text().await?;
    // The assertion is for this body and no other.
    if body.len() > MAX_BODY_BYTES
        || format!("{:x}", Sha256::digest(body.as_bytes())) != claim.body_sha256
    {
        return Err(ApiError::invalid_assertion());
    }
    let sent: Sent = serde_json::from_str(&body).map_err(|_| ApiError::invalid_argument())?;
    let nudge = Nudge {
        event_id: sent.event_id,
        event_type: sent.event_type,
        object_id: sent.object_id,
        account_id: sent.account_id,
    };
    if nudge.event_id != claim.delivery || !is_well_formed(&nudge) {
        return Err(ApiError::invalid_argument());
    }
    // A key that isn't a test key switches payments off, nudges included.
    if !key_is_test(&env) {
        return Err(payments_off());
    }
    if !acts_on(&nudge.event_type) {
        log(&nudge.event_id, None, "event_not_used");
        return accepted();
    }

    let db = env.d1("DB")?;
    let mut row = indexed(&db, &nudge.object_id).await?;
    // The object the room is told about: the nudge's own, or, for a dispute, the charge or PaymentIntent it's on.
    let mut object = nudge.object_id.clone();
    if row.is_none() {
        if let Some(account) = &nudge.account_id {
            row = indexed(&db, account).await?;
        }
    }
    // A dispute (slice P8): Podster never made it, so no index row names it. Podster reads it from Stripe with its own
    // key, and routes the nudge by the charge or PaymentIntent the read names, each only through its own index row. The
    // payload still routes nothing.
    if row.is_none() && nudge.event_type.starts_with("charge.dispute.") {
        match dispute_route(&env, &db, &nudge.object_id).await? {
            DisputeRoute::Routed(found, on) => {
                row = Some(found);
                object = on;
            }
            DisputeRoute::Unrouted => {}
            // Not knowing where it goes isn't knowing it goes nowhere: no finding, and Stripe sends it again.
            DisputeRoute::Unread => {
                log(&nudge.event_id, None, "dispute_unread");
                return Err(ApiError::api(502, "provider_unavailable"));
            }
        }
    }
    let room = row
        .as_ref()
        .and_then(|r| r["workspace_id"].as_str())
        .filter(|room| crate::valid_id(room));
    let task = row.as_ref().and_then(|r| r["task_id"].as_str());
    let (Some(room), Some(task)) = (room, task) else {
        // A person's object, their connected account (slice P4), goes to that person's own object, which marks the
        // account due a read only if it's the one it holds.
        let person = row
            .as_ref()
            .and_then(|r| r["person_id"].as_str())
            .filter(|person| crate::payouts::is_person_id(person));
        let outcome = match person {
            Some(person) => {
                let outcome = crate::payouts::nudge(&env, person, &nudge).await?;
                // A payout of the person's account ("Paid out"): the rooms of their latest paid work are asked to read
                // the records transferred to that account, and the rooms its idea rewards' transfers indexed under it are
                // asked for their rewards (IDEAS.md section 11.11). Nothing else routes a payout, which Podster never made.
                match (&nudge.account_id, nudge.event_type.starts_with("payout.")) {
                    (Some(account), true) => {
                        let (tasks, rewards) = futures_util::future::join(
                            payout_rooms(&env, person, account, &nudge),
                            reward_payout_rooms(&env, &db, account, &nudge),
                        )
                        .await;
                        if tasks == "marked_due" || rewards == "marked_due" {
                            "marked_due"
                        } else if tasks == "room_unavailable" || rewards == "room_unavailable" {
                            "room_unavailable"
                        } else {
                            "no_record"
                        }
                    }
                    _ => outcome,
                }
            }
            None if nudge.event_type.starts_with("charge.dispute.") => {
                // Podster can't say whose dispute this is any more, so no room acts on it: an operator has to. Stripe is
                // asked again on a failure to keep the finding, which counts the same one row.
                if !tell_unrouted_dispute(&env, &nudge).await {
                    log(&nudge.event_id, None, "finding_not_kept");
                    return Err(ApiError::api(502, "room_unavailable"));
                }
                "dispute_unrouted"
            }
            None => "no_record",
        };
        log(&nudge.event_id, None, outcome);
        return accepted();
    };

    let stub = env
        .durable_object("WORKSPACE")?
        .id_from_name(room)?
        .get_stub()?;
    // The room is told the object and the task, or the round, the index names, and checks the object against its own
    // record.
    let record = if row.as_ref().and_then(|r| r["kind"].as_str()) == Some(ROUND_KIND) {
        "round_id"
    } else {
        "task_id"
    };
    let message = json!({
        "event_id": nudge.event_id,
        "event_type": nudge.event_type,
        "object_id": object,
        record: task,
    });
    let call = Box::pin(crate::forward(
        stub,
        INTERNAL_STRIPE_NUDGE,
        "",
        Headers::new(),
        Method::Post,
        Some(message.to_string()),
    ));
    let limit = Box::pin(Delay::from(Duration::from_millis(ROOM_TIMEOUT_MS)));
    let mut answer = match select(call, limit).await {
        Either::Left((answer, _)) => answer?,
        // Stripe sends it again, and marking a record due twice is the same as once.
        Either::Right(_) => return Err(ApiError::api(504, "room_unavailable")),
    };
    if answer.status_code() >= 400 {
        log(&nudge.event_id, Some(room), "room_error");
        return Err(ApiError::api(502, "room_unavailable"));
    }
    let outcome: Value = answer.json().await?;
    log(
        &nudge.event_id,
        Some(room),
        outcome["outcome"].as_str().unwrap_or("unknown"),
    );
    accepted()
}
