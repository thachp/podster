//! The one place the API talks to the provider that serves rooms' apps (M6 step 4(a), ADR 0010).
//!
//! Two things live there, and both are derived: the dispatch namespace's scripts, one for each release, and the serve
//! entries, one for each host, which say which script a host serves. This module reads and deletes a script, and
//! writes, deletes and reads a serve entry. It decides nothing. What a host should serve is the room's state, and
//! whether an answer means a script is gone is `podster_core::release::script_gone`.
//!
//! **Staging alone is configured.** [`Provider::from_env`] answers `None` unless all six settings are bound and
//! well-formed. The owner set all six as staging's secrets (`docs/staging.md`, "Setting up release (M6)"), and
//! `wrangler.jsonc` binds none of them in any environment: the two tokens are the owner's to make, on an account that is
//! the owner's to choose. With no provider, the room's applier and its delete job do nothing, and say so.
//!
//! - **Scripts,** with the scripts token: `GET` and `DELETE` on the namespace's script. Spike A recorded what they
//!   answer (`spikes/m6-namespace-app`): a read of a deleted script is `200` with `"script": null`, and a second
//!   delete is `404` with code `10007`. Spike B recorded the delete's path, with `force=true`.
//! - **Serve entries,** with the routing token: the KV namespace's value for the host, by Cloudflare's documented REST
//!   paths. **Spike G confirmed these on 2026-11-23** (`spikes/m6-spike-g/RESULTS.md`): a write and a delete answer
//!   `200` with `"success": true`, a read answers `200` with the value, and a missing key's read answers `404` with
//!   code `10009`; a delete of a missing key answers `200` too. Every read back, from 0 to 65 seconds after a write or
//!   a delete, already matched it, from one location. They stay strict: an entry counts as written only on `200` with
//!   `"success": true`, and as absent only on `404` with code `10009`, so a changed answer leaves the applier retrying,
//!   which shows, and never lets it record a removal that didn't happen.
//!
//! - **The two lists, for the reconciles** (third PR). The namespace's scripts, with the scripts token: one `GET`, as
//!   spike A saw it, an array of objects of which only `id` is trusted. Spike G (2026-11-23) saw 8 scripts come back
//!   in one answer with `result_info.cursor` empty; `per_page` and `page` were ignored. How many one answer holds at
//!   most wasn't seen, so anything in the answer that hints at more makes the list incomplete, and the caller is
//!   told. The serve entries' keys, with the routing token: Cloudflare's documented KV list, a page at a time with a
//!   cursor. Spike G confirmed it: `result_info` holds `count` and `cursor`, the cursor is empty on the last page, a
//!   `limit` under 10 is refused, and a cursor still worked 10.5 minutes after it was given. Both are strict: an
//!   answer that isn't exactly the expected shape is no list at all.
//!
//! A client never names an account, a namespace, a script or a host here: all come from configuration or from the
//! room's own state, and each name is checked against its form before it goes into a path. Logs carry nothing from
//! this module: no host, no script, no ID of the account or the namespaces, and no token. Its one log line is a code:
//! a content domain refused as Podster's own ([`content_domain`]).
use crate::{secret, Setting};
use futures_util::future::{select, Either};
use podster_core::app_requests::HostKind;
use podster_core::release::{is_label, script_owner, ScriptAnswer, ScriptOwner};
use podster_core::serve_entry::{
    custom_entry_script_kind, custom_entry_value_kind, default_entry_script, default_entry_value,
};
use serde_json::Value;
use std::time::Duration;
use worker::*;

/// Uploading a release's static files, as its own script (M6 step 5).
pub(crate) mod upload;

const API: &str = "https://api.cloudflare.com/client/v4";
/// How long one call may take. The room's alarm waits on it.
const CALL_TIMEOUT_MS: u64 = 5_000;
/// No answer this module reads is longer: a script's read, an error, or a serve entry of at most 63 characters.
const MAX_ANSWER_BYTES: usize = 64 * 1024;
/// The code Cloudflare's delete gave for a script that isn't there, as spike A recorded it, is core's to judge. This
/// one is the KV read's for a key that isn't there, as spike G recorded it on 2026-11-23.
const KV_KEY_NOT_FOUND: i64 = 10009;

/// The settings a provider needs, each a Worker secret the owner sets (docs/staging.md, "Setting up release (M6)").
/// None is set in any environment's configuration.
const ACCOUNT: &str = "CONTENT_ACCOUNT_ID";
const NAMESPACE: &str = "CONTENT_DISPATCH_NAMESPACE";
const KV_NAMESPACE: &str = "CONTENT_KV_NAMESPACE_ID";
const DOMAIN: &str = "CONTENT_DOMAIN";
const SCRIPTS_TOKEN: &str = "CONTENT_SCRIPTS_TOKEN";
const ROUTING_TOKEN: &str = "CONTENT_ROUTING_TOKEN";
/// The preview dispatch namespace's name (M8 step 6; the preview plan's 3.1 and section 8; decision 258): a plain
/// setting, not a secret, since a name grants nothing. **Set for staging alone,** in `wrangler.jsonc`, since the owner
/// made the namespace through the wizard on 2026-11-28. With it unset, or not a
/// namespace's name, or the same name as production's, there is no preview provider ([`Provider::for_previews`]), and
/// nothing is uploaded to, deleted from or listed in any namespace for a preview.
pub(crate) const PREVIEW_NAMESPACE: &str = "CONTENT_PREVIEW_NAMESPACE";

/// No list this module reads is longer. A longer one is no list: the reconcile says so and tries again later.
const MAX_LIST_BYTES: usize = 1024 * 1024;
/// Serve-entry keys asked for in one page.
pub(crate) const KEY_PAGE: usize = 50;

/// One page of the serve entries' keys, as the provider named them: hosts, the stop key, and anything else that is
/// there. Nothing about a key is trusted but its name.
pub(crate) struct KeyPage {
    pub(crate) keys: Vec<String>,
    /// Where the next page starts, or `None` at the end of the list.
    pub(crate) cursor: Option<String>,
}

/// The dispatch namespace's scripts, by name. Nothing else in the provider's list is trusted.
pub(crate) struct ScriptList {
    pub(crate) ids: Vec<String>,
    /// `false` when anything in the answer hinted at more than it held. How the list pages was never seen.
    pub(crate) complete: bool,
}

/// A cursor as it goes back into a query: printable ASCII, and not long. Anything else is no cursor.
fn cursor_form(cursor: &str) -> bool {
    (1..=2048).contains(&cursor.len()) && cursor.bytes().all(|b| b.is_ascii_graphic())
}

/// Percent-encodes everything but letters, digits, `-`, `_`, `.` and `~`.
fn escaped(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}
/// The longest answer a script's bindings read may give: Podster writes at most the store and 32 plain variables of at
/// most 64 KiB in all (decision 277), so a list anywhere near this is not one it wrote. Longer, from a `200`, is [`Bindings::Oversized`].
pub(crate) const MAX_BINDINGS_BYTES: usize = 256 * 1024;

/// What a script's bindings read gave (rule 3(b)).
pub(crate) enum Bindings {
    List(Vec<Value>),
    Oversized,
    Unread,
}

/// A configured provider. Its fields never leave this module, except the content domain's name and, for rule 3(b)'s
/// check in a room, the serve entries' namespace ID.
pub(crate) struct Provider {
    account: String,
    namespace: String,
    kv_namespace: String,
    domain: String,
    scripts_token: String,
    routing_token: String,
    /// Which scripts' names this provider will put in a path: a release's, or, for the Demo namespace alone, a Demo's
    /// (issue 979). Neither ever names the other's.
    scripts: ScriptRule,
}

/// Which script names a provider takes.
#[derive(Clone, Copy, PartialEq, Eq)]
enum ScriptRule {
    /// A release's or a preview's: `podster_core::release::script_owner`.
    Release,
    /// A Demo's: `podster_core::demo::demo_script_owner`.
    Demo,
}

/// The Demo dispatch namespace's name (issue 979, the owner's answer to Q1): a plain setting, not a secret, since a name
/// grants nothing. **Set in no environment** until the owner has made the namespace through `scripts/wizards/demo-setup.sh`
/// and the architect's PR names it. With it unset, not a namespace's name, or the same name as production's or the
/// previews', there is no Demo provider ([`Provider::for_demos`]) and the Demo job does nothing.
pub(crate) const DEMO_NAMESPACE: &str = "CONTENT_DEMO_NAMESPACE";

/// The key that stops the whole content domain, in the same KV namespace as the serve entries. A host is lower-case
/// letters, digits, `-` and `.`, so no host can ever be this key. **Proposed here, for step 4(b):** the content
/// Worker refuses every host while the key is there, and when it can't read it.
pub(crate) const STOP_KEY: &str = "_stop";
/// What the key holds while the domain is stopped. Its presence is the stop; the value says nothing more.
const STOP_VALUE: &str = "stopped";

/// What a read of the stop key found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum StopKey {
    /// The key is there: every host is refused.
    Set,
    /// The provider said, in so many words, that the key isn't there.
    Absent,
    /// Anything else. Never read as either.
    Unknown,
}

/// The content domain this deployment is configured with, if it is: read alone, since telling an app's default host
/// from a custom hostname needs only this and neither token.
///
/// **A content domain that is Podster's own is no content domain** (the security review of PR #563, 2026-11-23):
/// `podster.dev` or a name under it, or the registrable domain of `APP_URL` or `GATEWAY_URL`, by
/// `podster_core::hostnames::content_domain_is_podsters`. Then there is no provider at all, which fails closed, and
/// the isolate logs one line with a code and nothing else.
pub(crate) fn content_domain(env: &Env) -> Option<String> {
    let domain = well_formed(secret(env, DOMAIN), plain_host)?;
    if podster_core::hostnames::normalize(&domain).ok().as_deref() != Some(domain.as_str()) {
        return None;
    }
    let own: Vec<String> = ["APP_URL", "GATEWAY_URL"]
        .into_iter()
        .filter_map(|name| match crate::setting(env, name) {
            Setting::Text(address) => Some(address),
            Setting::Absent | Setting::Unreadable => None,
        })
        .collect();
    let own: Vec<&str> = own.iter().map(String::as_str).collect();
    if podster_core::hostnames::content_domain_is_podsters(&domain, &own) {
        if !DOMAIN_REFUSAL_LOGGED.swap(true, std::sync::atomic::Ordering::Relaxed) {
            console_error!("content_provider: no provider: code=content_domain_is_podsters");
        }
        return None;
    }
    Some(domain)
}

/// Whether this isolate has logged the content domain's refusal, so it is logged once and not on every read.
static DOMAIN_REFUSAL_LOGGED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// The label of the app whose default host this is on `domain`: `<label>.<domain>`, exactly one label deep.
pub(crate) fn default_host_label_on<'a>(domain: &str, host: &'a str) -> Option<&'a str> {
    host.strip_suffix(domain)
        .and_then(|rest| rest.strip_suffix('.'))
        .filter(|label| is_label(label))
}

/// Whether a host is `domain` itself or anything under it, at any depth.
pub(crate) fn on_domain(domain: &str, host: &str) -> bool {
    host == domain
        || host
            .strip_suffix(domain)
            .is_some_and(|rest| rest.ends_with('.'))
}

/// What a read of a serve entry found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Entry {
    /// The host's entry names this script, with no mark: a static release's.
    Present(String),
    /// The host's entry names this script, marked as carrying code (`podster_core::serve_entry`, M6 stage 1). The
    /// applier writes one only for a script the room recorded as carrying code, and reads either back by its kind.
    Code(String),
    /// The provider said, in so many words, that the host has no entry.
    Absent,
    /// The provider answered with a value, and it isn't a script's name Rust made. Something else wrote it.
    Foreign,
    /// Anything else: no answer, an error, or an answer that isn't one of the three above. Never read as absent.
    Unknown,
}

/// A serve entry read back as written (M8 step 6), for a preview host, whose value the room compares whole.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Raw {
    Value(String),
    /// The provider answered with a value that isn't text: something else wrote it.
    NotText,
    /// The provider said, in so many words, that the host has no entry.
    Absent,
    /// No answer that says either. Never read as absent.
    Unknown,
}

impl Entry {
    /// The kind and the script an entry names, for `podster_core::serve_entry::entry_is` to compare with what the room
    /// wants. `None` for an entry that names no script of Podster's.
    pub(crate) fn named(&self) -> Option<(HostKind, &str)> {
        match self {
            Entry::Present(script) => Some((HostKind::Static, script)),
            Entry::Code(script) => Some((HostKind::Code, script)),
            Entry::Absent | Entry::Foreign | Entry::Unknown => None,
        }
    }
}

pub(crate) fn hex32(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn namespace_name(value: &str) -> bool {
    (1..=63).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
}

pub(crate) fn token(value: &str) -> bool {
    (20..=256).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.')
}

/// A host as it goes into a path and a key: lower-case letters, digits, `-` and `.`, with a `.` inside it, and no
/// longer than a hostname may be. The room's state holds only such hosts; this is the guard at the door.
fn plain_host(host: &str) -> bool {
    (4..=253).contains(&host.len())
        && host
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'.')
        && host.contains('.')
        && !host.starts_with('.')
        && !host.ends_with('.')
        && !host.contains("..")
}

/// A secret's text when it is bound as text and well-formed, or `None`.
fn well_formed(found: Setting, form: fn(&str) -> bool) -> Option<String> {
    match found {
        Setting::Text(value) if form(&value) => Some(value),
        _ => None,
    }
}

struct Answer {
    status: u16,
    body: Vec<u8>,
}

impl Answer {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }

    /// The first error's code in Cloudflare's envelope, if there is one.
    fn first_code(&self) -> Option<i64> {
        self.json()["errors"]
            .as_array()
            .and_then(|errors| errors.first())
            .and_then(|error| error["code"].as_i64())
    }
}

/// One call. `None` when there was no answer to read: unreachable, timed out, or longer than any answer this module
/// expects. A redirect is never followed.
async fn call(method: Method, url: String, bearer: &str, body: Option<String>) -> Option<Answer> {
    call_bounded(method, url, bearer, body, MAX_ANSWER_BYTES).await
}

/// The same call, for an answer that may be as long as `max`: a list.
async fn call_bounded(
    method: Method,
    url: String,
    bearer: &str,
    body: Option<String>,
    max: usize,
) -> Option<Answer> {
    match call_sized(method, url, bearer, body, max).await? {
        Sized::Within(answer) => Some(answer),
        Sized::Longer(_) => None,
    }
}

/// An answer that came, told apart by whether its body fit the bound.
enum Sized {
    Within(Answer),
    /// The status of an answer whose body was longer than the bound. Nothing of the body is kept.
    Longer(u16),
}

/// The call itself: `None` when there was no answer at all (unreachable, timed out), and otherwise whether the body
/// fit `max`. A redirect is never followed.
async fn call_sized(
    method: Method,
    url: String,
    bearer: &str,
    body: Option<String>,
    max: usize,
) -> Option<Sized> {
    let controller = AbortController::default();
    let signal = controller.signal();
    let bearer = bearer.to_owned();
    let attempt = async move {
        let headers = Headers::new();
        headers.set("authorization", &format!("Bearer {bearer}"))?;
        headers.set("accept", "application/json")?;
        if body.is_some() {
            headers.set("content-type", "text/plain")?;
        }
        let mut init = RequestInit::new();
        init.with_method(method)
            .with_headers(headers)
            .with_redirect(RequestRedirect::Manual);
        if let Some(body) = body {
            init.with_body(Some(body.into()));
        }
        let mut response = Fetch::Request(Request::new_with_init(&url, &init)?)
            .send_with_signal(&signal)
            .await?;
        let status = response.status_code();
        let body = crate::github::bounded_body(&mut response, max).await?;
        Ok::<_, Error>(match body {
            Some(body) => Sized::Within(Answer { status, body }),
            None => Sized::Longer(status),
        })
    };
    let timeout = Delay::from(Duration::from_millis(CALL_TIMEOUT_MS));
    let answer = match select(Box::pin(attempt), timeout).await {
        Either::Left((Ok(answer), _)) => Some(answer),
        Either::Left((Err(_), _)) | Either::Right(_) => None,
    };
    controller.abort();
    answer
}

/// The header a marker fetch carries its marker token in, as the content Worker reads it (`MARKER_HEADER` in
/// `apps/content/src/preview.ts`, M8 step 8).
pub(crate) const MARKER_TOKEN_HEADER: &str = "x-podster-marker-token";

/// **The marker token for a preview host** (M8 step 8; the preview plan's 3.2), or `None` for every other host. Only
/// while previews are configured (the preview provider and the owner's `PREVIEW_TICKET_KEY`), only for a default host
/// on the content domain, and only when that host's serve entry, read back from the provider, is in the preview form
/// and names a script under the host's own label: then a token for that host, the slot and epoch the entry names, and
/// 60 seconds (`podster_egress::preview_key::PreviewKey::marker_token`). The entry is what the content Worker's gate
/// compares the token with, so it is read rather than assumed. A production host's entry is never in that form, so a
/// production fetch carries nothing, as before. The token opens the marker's path with `GET` and nothing else.
async fn marker_token(env: &Env, host: &str) -> Option<String> {
    if let Some(token) = demo_marker_token(env, host).await {
        return Some(token);
    }
    let provider = Provider::for_previews(env)?;
    let label = provider.default_host_label(host)?.to_owned();
    let key = crate::preview_access::signing_key(env).await?;
    let Raw::Value(value) = provider.read_raw_entry(host).await else {
        return None;
    };
    let entry = podster_core::serve_entry::preview_entry_script(&value)?;
    let owned = matches!(script_owner(entry.script), ScriptOwner::Podster { label: owner, .. } if owner == label);
    let now = i64::try_from(Date::now().as_millis()).ok()?;
    owned
        .then(|| key.marker_token(host, entry.slot, entry.epoch, now))
        .flatten()
}

/// **The marker token for a Room-only Demo host** (issue 979, slice G5), or `None`: only while the Demo provider and the
/// owner's `PREVIEW_TICKET_KEY` are configured, only for a default host on the content domain, and only when that host's
/// serve entry, read back from the Demo provider, is in the Demo form (`podster_core::demo::demo_entry_script`), behind
/// the gate, and names a Demo script under the host's own label: then a token for that host, the room's Demo gate ID and
/// the epoch the entry names, for 60 seconds, which the content Worker's gate checks exactly as a preview's. An open
/// Demo host has no gate, so its marker fetch carries nothing.
async fn demo_marker_token(env: &Env, host: &str) -> Option<String> {
    let provider = Provider::for_demos(env)?;
    let label = provider.default_host_label(host)?.to_owned();
    let Raw::Value(value) = provider.read_raw_entry(host).await else {
        return None;
    };
    let entry = podster_core::demo::demo_entry_script(&value)?;
    let owned = podster_core::demo::demo_script_owner(entry.script)
        .is_some_and(|(owner, _)| owner == label);
    if !owned || entry.gate != podster_core::demo::DemoGate::Room {
        return None;
    }
    let key = crate::preview_access::signing_key(env).await?;
    let now = i64::try_from(Date::now().as_millis()).ok()?;
    key.marker_token(host, entry.gate_id, entry.epoch, now)
}

/// Fetches a release's marker through an app's own host, as a visitor would (M6 step 5; ADR 0010's "The release job",
/// step 6). `(status, body)`, or `None` when there was no answer to read: unreachable, timed out, or longer than any
/// marker. **No credential of any kind is sent,** but on a preview host, or a Room-only Demo host (slice G5), its marker
/// token ([`marker_token`], M8 step 8),
/// which opens that one path through the gate; no redirect is followed, and nothing is read but the status and at
/// most `MARKER_MAX_BYTES` of body. The host is the room's own, checked against its form here; it is never logged,
/// and nor is the token.
pub(crate) async fn fetch_marker(env: &Env, host: &str) -> Option<(u16, Vec<u8>)> {
    if !plain_host(host) {
        return None;
    }
    let marker = marker_token(env, host).await;
    fetch_marker_with(host, marker).await
}

/// **Fetches the Demo's marker through the room's custom Demo hostname** (issue 979, G6 decision 8), as a visitor would
/// reach it: as [`fetch_marker`], and on a Room-only name with a marker token for exactly that name, only when the name's
/// entry, read back from the Demo provider, is exactly `value`, the entry the check is for, a custom Demo entry for
/// exactly this host (`demo_custom_entry_script`) naming the room's own Demo gate ID, `gate_id`: so no token is signed for another room's gate. The token is for that
/// gate and the epoch the entry names, for 60 seconds, and opens the marker's path with `GET` alone. An open name has no
/// gate, so its fetch carries nothing. The host is never logged, nor the token.
pub(crate) async fn fetch_demo_custom_marker(
    env: &Env,
    host: &str,
    value: &str,
    gate_id: &str,
) -> Option<(u16, Vec<u8>)> {
    if !plain_host(host) {
        return None;
    }
    let provider = Provider::for_demos(env)?;
    if provider.on_content_domain(host) {
        return None;
    }
    let Raw::Value(live) = provider.read_raw_entry(host).await else {
        return None;
    };
    // Only for exactly the entry the check is for (the security review of PR 1100): anything else there answers nothing.
    if live != value {
        return None;
    }
    let entry = podster_core::demo::demo_custom_entry_script(host, &live)?;
    if entry.gate_id != gate_id {
        return None;
    }
    let marker = if entry.gate == podster_core::demo::DemoGate::Room {
        let key = crate::preview_access::signing_key(env).await?;
        let now = i64::try_from(Date::now().as_millis()).ok()?;
        Some(key.marker_token(host, entry.gate_id, entry.epoch, now)?)
    } else {
        None
    };
    fetch_marker_with(host, marker).await
}

/// One `GET` of the marker's path on `host`, with `marker` as its marker token if any: see [`fetch_marker`].
async fn fetch_marker_with(host: &str, marker: Option<String>) -> Option<(u16, Vec<u8>)> {
    use podster_core::release_marker::{MARKER_FETCH_TIMEOUT_MS, MARKER_MAX_BYTES};
    use podster_core::release_tree::MARKER_PATH;
    let url = format!("https://{host}/{MARKER_PATH}");
    let controller = AbortController::default();
    let signal = controller.signal();
    let attempt = async move {
        let headers = Headers::new();
        headers.set("accept", "application/json")?;
        headers.set("cache-control", "no-cache")?;
        if let Some(marker) = &marker {
            headers.set(MARKER_TOKEN_HEADER, marker)?;
        }
        let mut init = RequestInit::new();
        init.with_method(Method::Get)
            .with_headers(headers)
            .with_redirect(RequestRedirect::Manual);
        let mut response = Fetch::Request(Request::new_with_init(&url, &init)?)
            .send_with_signal(&signal)
            .await?;
        let status = response.status_code();
        let body = crate::github::bounded_body(&mut response, MARKER_MAX_BYTES).await?;
        Ok::<_, Error>(body.map(|body| (status, body)))
    };
    let timeout = Delay::from(Duration::from_millis(
        u64::try_from(MARKER_FETCH_TIMEOUT_MS).unwrap_or(0),
    ));
    let answer = match select(Box::pin(attempt), timeout).await {
        Either::Left((Ok(answer), _)) => answer,
        Either::Left((Err(_), _)) | Either::Right(_) => None,
    };
    controller.abort();
    answer
}

impl Provider {
    /// The provider this deployment is configured with, or `None`. All six settings must be bound as text and
    /// well-formed. One missing or malformed means no provider at all, never half of one.
    pub(crate) fn from_env(env: &Env) -> Option<Provider> {
        let domain = content_domain(env)?;
        Some(Provider {
            account: well_formed(secret(env, ACCOUNT), hex32)?,
            namespace: well_formed(secret(env, NAMESPACE), namespace_name)?,
            kv_namespace: well_formed(secret(env, KV_NAMESPACE), hex32)?,
            domain,
            scripts_token: well_formed(secret(env, SCRIPTS_TOKEN), token)?,
            routing_token: well_formed(secret(env, ROUTING_TOKEN), token)?,
            scripts: ScriptRule::Release,
        })
    }

    /// **The Demo provider** (issue 979, Q1): production's in every way but its dispatch namespace, the Demo namespace
    /// named by [`DEMO_NAMESPACE`], and the scripts it names, Demo scripts only. So a Demo's script is uploaded, read and
    /// deleted only there, and no release's or preview's script ever is. `None` when production's provider isn't
    /// configured, when the setting is unset or isn't a namespace's name, **and when it names production's or the
    /// previews' namespace,** which fails closed rather than mixing them.
    pub(crate) fn for_demos(env: &Env) -> Option<Provider> {
        let production = Provider::from_env(env)?;
        let namespace = well_formed(crate::setting(env, DEMO_NAMESPACE), namespace_name)?;
        let previews = well_formed(crate::setting(env, PREVIEW_NAMESPACE), namespace_name);
        podster_core::demo::demo_namespace_allowed(
            &namespace,
            &production.namespace,
            previews.as_deref(),
        )
        .then_some(Provider {
            namespace,
            scripts: ScriptRule::Demo,
            ..production
        })
    }

    /// Whether a name is one this provider may put in a path.
    fn takes_script(&self, name: &str) -> bool {
        match self.scripts {
            ScriptRule::Release => matches!(script_owner(name), ScriptOwner::Podster { .. }),
            ScriptRule::Demo => podster_core::demo::demo_script_owner(name).is_some(),
        }
    }

    /// **Writes a Demo host's serve entry** (issue 979), exactly `value`, which must be a Demo entry
    /// (`podster_core::demo::demo_entry_script`) whose script is under the host's own label. Only the Demo provider writes
    /// one, so no release's or preview's provider ever does. `true` only when the provider said it was written.
    pub(crate) async fn write_demo_entry(&self, host: &str, value: &str) -> bool {
        if self.scripts != ScriptRule::Demo {
            return false;
        }
        let Some(label) = self.default_host_label(host) else {
            return false;
        };
        let own = podster_core::demo::demo_entry_script(value)
            .and_then(|entry| podster_core::demo::demo_script_owner(entry.script))
            .is_some_and(|(owner, _)| owner == label);
        let Some(url) = self.entry_url(host).filter(|_| own) else {
            return false;
        };
        call(
            Method::Put,
            url,
            &self.routing_token,
            Some(value.to_owned()),
        )
        .await
        .is_some_and(|answer| answer.status == 200 && answer.json()["success"] == true)
    }

    /// Deletes a Demo host's serve entry, **only while it holds a Demo entry** (the security review of PR 1039): `true` once
    /// none of the Demo's is there, read as absent, or holding something that isn't a Demo's, which is left alone. Only the
    /// Demo provider deletes one. `false` when that can't be told, or the delete wasn't taken.
    pub(crate) async fn delete_demo_entry(&self, host: &str) -> bool {
        if self.scripts != ScriptRule::Demo || self.default_host_label(host).is_none() {
            return false;
        }
        match self.read_raw_entry(host).await {
            Raw::Absent | Raw::NotText => true,
            Raw::Value(value) if podster_core::demo::demo_entry_script(&value).is_none() => true,
            Raw::Value(_) => self.delete_entry(host).await,
            Raw::Unknown => false,
        }
    }

    /// **Writes a custom Demo hostname's serve entry** (issue 979, slice G6), exactly `value`, which must be a custom Demo
    /// entry for exactly this host (`podster_core::demo::demo_custom_entry_script`) whose script is under the Demo's main
    /// `label`. The host is off the content domain, so no default host's entry is ever written here. Only the Demo
    /// provider writes one. `true` only when the provider said it was written.
    pub(crate) async fn write_demo_custom_entry(
        &self,
        host: &str,
        value: &str,
        label: &str,
    ) -> bool {
        if self.scripts != ScriptRule::Demo || self.on_content_domain(host) {
            return false;
        }
        let own = podster_core::demo::demo_custom_entry_script(host, value)
            .and_then(|entry| podster_core::demo::demo_script_owner(entry.script))
            .is_some_and(|(owner, _)| owner == label);
        let Some(url) = self.entry_url(host).filter(|_| own) else {
            return false;
        };
        call(
            Method::Put,
            url,
            &self.routing_token,
            Some(value.to_owned()),
        )
        .await
        .is_some_and(|answer| answer.status == 200 && answer.json()["success"] == true)
    }

    /// Deletes a custom Demo hostname's serve entry (slice G6), **only while it holds a custom Demo entry for exactly this
    /// host**: `true` once none is there, read as absent, or holding something else, which is left alone. Only the Demo
    /// provider deletes one, and never on the content domain. `false` when that can't be told, or the delete wasn't taken.
    pub(crate) async fn delete_demo_custom_entry(&self, host: &str) -> bool {
        if self.scripts != ScriptRule::Demo || self.on_content_domain(host) {
            return false;
        }
        match self.read_raw_entry(host).await {
            Raw::Absent | Raw::NotText => true,
            Raw::Value(value)
                if podster_core::demo::demo_custom_entry_script(host, &value).is_none() =>
            {
                true
            }
            Raw::Value(_) => self.delete_entry(host).await,
            Raw::Unknown => false,
        }
    }

    /// **The preview provider** (M8 step 6; the preview plan's 3.1, "Namespace"): production's provider in every way
    /// but its dispatch namespace, which is the preview namespace named by [`PREVIEW_NAMESPACE`]. So a preview's script
    /// is uploaded, read, listed and deleted only there, and never in production's namespace. The tokens are shared,
    /// since neither can be scoped below the account (the plan's section 8). `None` when production's provider isn't
    /// configured, when the setting is unset or isn't a namespace's name, **and when it names production's own
    /// namespace,** which fails closed rather than ever mixing the two.
    pub(crate) fn for_previews(env: &Env) -> Option<Provider> {
        let production = Provider::from_env(env)?;
        let namespace = well_formed(crate::setting(env, PREVIEW_NAMESPACE), namespace_name)?;
        (namespace != production.namespace).then_some(Provider {
            namespace,
            ..production
        })
    }

    /// The label of the app whose default host this is: `<label>.<content domain>`, exactly one label deep. `None`
    /// for any other host, a custom hostname among them.
    pub(crate) fn default_host_label<'a>(&self, host: &'a str) -> Option<&'a str> {
        default_host_label_on(&self.domain, host)
    }

    /// Whether a host is the content domain itself or anything under it, at any depth. Only `<label>.<content domain>`
    /// is ever an app's host there ([`Provider::default_host_label`]); every other such name is nobody's.
    pub(crate) fn on_content_domain(&self, host: &str) -> bool {
        on_domain(&self.domain, host)
    }

    fn stop_url(&self) -> String {
        format!(
            "{API}/accounts/{}/storage/kv/namespaces/{}/values/{STOP_KEY}",
            self.account, self.kv_namespace
        )
    }

    /// Sets the stop key. `true` only when the provider said it was written.
    pub(crate) async fn write_stop(&self) -> bool {
        call(
            Method::Put,
            self.stop_url(),
            &self.routing_token,
            Some(STOP_VALUE.to_owned()),
        )
        .await
        .is_some_and(|answer| answer.status == 200 && answer.json()["success"] == true)
    }

    /// Removes the stop key. `true` only when the provider said it was done.
    pub(crate) async fn delete_stop(&self) -> bool {
        call(Method::Delete, self.stop_url(), &self.routing_token, None)
            .await
            .is_some_and(|answer| answer.status == 200 && answer.json()["success"] == true)
    }

    /// Reads the stop key back.
    pub(crate) async fn read_stop(&self) -> StopKey {
        let Some(answer) = call(Method::Get, self.stop_url(), &self.routing_token, None).await
        else {
            return StopKey::Unknown;
        };
        match answer.status {
            200 if answer.body == STOP_VALUE.as_bytes() => StopKey::Set,
            404 if answer.first_code() == Some(KV_KEY_NOT_FOUND) => StopKey::Absent,
            _ => StopKey::Unknown,
        }
    }

    /// The storage-cap key of `label` (issue 892, `podster_core::app_storage`), or `None` for anything not a label.
    fn storage_full_url(&self, label: &str) -> Option<String> {
        podster_core::app_storage::storage_full_key(label).map(|key| {
            format!(
                "{API}/accounts/{}/storage/kv/namespaces/{}/values/{}",
                self.account,
                self.kv_namespace,
                escaped(&key)
            )
        })
    }

    /// **Sets the storage-cap key of `label`** (issue 892): while it is there, the content Worker refuses that label's
    /// writes, `app_storage_full`, and its reads go on. `true` only when the provider said it was written. Only the
    /// room's size job (`workspace/service_size.rs`) calls it, for one of the room's own labels.
    pub(crate) async fn write_storage_full(&self, label: &str) -> bool {
        let Some(url) = self.storage_full_url(label) else {
            return false;
        };
        call(
            Method::Put,
            url,
            &self.routing_token,
            Some(podster_core::app_storage::STORAGE_FULL_VALUE.to_owned()),
        )
        .await
        .is_some_and(|answer| answer.status == 200 && answer.json()["success"] == true)
    }

    /// Removes the storage-cap key of `label`. `true` only when the provider said it was done, which a key that isn't
    /// there answers too (spike G).
    pub(crate) async fn delete_storage_full(&self, label: &str) -> bool {
        let Some(url) = self.storage_full_url(label) else {
            return false;
        };
        call(Method::Delete, url, &self.routing_token, None)
            .await
            .is_some_and(|answer| answer.status == 200 && answer.json()["success"] == true)
    }

    /// Whether the storage-cap key of `label` is there now: `Some(false)` only when the provider said, in so many words, that
    /// it has no such key; `None` for no answer that says either. The serve reconcile reads it again before it tells an
    /// orphan, so a key the room removed after the list was read is never told (issue 892).
    pub(crate) async fn storage_full_present(&self, label: &str) -> Option<bool> {
        let url = self.storage_full_url(label)?;
        let answer = call(Method::Get, url, &self.routing_token, None).await?;
        match answer.status {
            200 => Some(true),
            404 if answer.first_code() == Some(KV_KEY_NOT_FOUND) => Some(false),
            _ => None,
        }
    }

    /// One page of the serve entries' keys. `None` when there was no answer, or one that isn't exactly a page.
    pub(crate) async fn list_entries(&self, cursor: Option<&str>) -> Option<KeyPage> {
        let mut url = format!(
            "{API}/accounts/{}/storage/kv/namespaces/{}/keys?limit={KEY_PAGE}",
            self.account, self.kv_namespace
        );
        if let Some(cursor) = cursor {
            if !cursor_form(cursor) {
                return None;
            }
            url.push_str("&cursor=");
            url.push_str(&escaped(cursor));
        }
        let answer =
            call_bounded(Method::Get, url, &self.routing_token, None, MAX_LIST_BYTES).await?;
        let body = answer.json();
        if answer.status != 200 || body["success"] != true {
            return None;
        }
        let keys = body["result"]
            .as_array()?
            .iter()
            .map(|key| key["name"].as_str().map(str::to_owned))
            .collect::<Option<Vec<_>>>()?;
        // The end of the list is said in so many words: `result_info` with an empty cursor. An answer with no
        // `result_info`, or none of that shape, is no page at all, and never read as the end.
        let cursor = match &body["result_info"].as_object()?.get("cursor")? {
            Value::String(next) if next.is_empty() => None,
            Value::String(next) if cursor_form(next) => Some(next.clone()),
            _ => return None,
        };
        Some(KeyPage { keys, cursor })
    }

    /// The namespace's scripts. `None` when there was no answer, or one that isn't exactly a list.
    pub(crate) async fn list_scripts(&self) -> Option<ScriptList> {
        let url = format!(
            "{API}/accounts/{}/workers/dispatch/namespaces/{}/scripts",
            self.account, self.namespace
        );
        let answer =
            call_bounded(Method::Get, url, &self.scripts_token, None, MAX_LIST_BYTES).await?;
        let body = answer.json();
        if answer.status != 200 || body["success"] != true {
            return None;
        }
        let ids = body["result"]
            .as_array()?
            .iter()
            .map(|script| script["id"].as_str().map(str::to_owned))
            .collect::<Option<Vec<_>>>()?;
        // Spike A saw the whole list in one answer and never more than five scripts. Anything here that says there
        // is more than this answer holds makes the list incomplete, which the caller reports and never acts past.
        let info = &body["result_info"];
        let more = info["cursor"].as_str().is_some_and(|next| !next.is_empty())
            || info["total_count"]
                .as_u64()
                .is_some_and(|total| total > ids.len() as u64)
            || info["total_pages"].as_u64().is_some_and(|pages| pages > 1);
        Some(ScriptList {
            ids,
            complete: !more,
        })
    }

    fn script_url(&self, name: &str) -> Option<String> {
        // Only a name Rust made, of this provider's kind: nothing else goes into the path, so nothing needs escaping.
        self.takes_script(name).then(|| {
            format!(
                "{API}/accounts/{}/workers/dispatch/namespaces/{}/scripts/{name}",
                self.account, self.namespace
            )
        })
    }

    fn entry_url(&self, host: &str) -> Option<String> {
        plain_host(host).then(|| {
            format!(
                "{API}/accounts/{}/storage/kv/namespaces/{}/values/{host}",
                self.account, self.kv_namespace
            )
        })
    }

    /// Reads a script. `None` when there was no answer, or a `200` that doesn't say whether the script is there.
    pub(crate) async fn read_script(&self, name: &str) -> Option<ScriptAnswer> {
        self.read_script_named(name).await.map(|(answer, _)| answer)
    }

    /// Reads a script, with the `id` its script object answered, if it answered one: the name the provider gives the
    /// script it found, for settling to compare with the name it asked for (`settle_read`). `None` as [`read_script`].
    ///
    /// [`read_script`]: Self::read_script
    pub(crate) async fn read_script_named(
        &self,
        name: &str,
    ) -> Option<(ScriptAnswer, Option<String>)> {
        let answer = call(
            Method::Get,
            self.script_url(name)?,
            &self.scripts_token,
            None,
        )
        .await?;
        if answer.status != 200 {
            return Some((
                ScriptAnswer::Read {
                    status: answer.status,
                    script_null: false,
                },
                None,
            ));
        }
        // The read answers the namespace's own fields and the script: `null` for one that isn't there, an object
        // for one that is. A `200` with neither says nothing.
        let body = answer.json();
        let script = body["result"].as_object()?.get("script")?;
        match script {
            Value::Null => Some((
                ScriptAnswer::Read {
                    status: 200,
                    script_null: true,
                },
                None,
            )),
            Value::Object(found) => Some((
                ScriptAnswer::Read {
                    status: 200,
                    script_null: false,
                },
                found.get("id").and_then(Value::as_str).map(str::to_owned),
            )),
            _ => None,
        }
    }

    /// A script's bindings, with the scripts token (rule 3(b), S5 of the store plan): the entries of the list as the
    /// provider gave them; [`Bindings::Oversized`] for a `200` whose body is longer than [`MAX_BINDINGS_BYTES`], which
    /// no list Podster writes comes near, so padding can't hide a binding (the review of PR #420); and
    /// [`Bindings::Unread`] when there was no answer, or one that isn't a `200` with `"success": true` and an array.
    /// The store spike read this path with a read token and saw `{ type, name }` in each entry; a `404` (10007) or an
    /// empty list straight after an upload is the read lagging, which the room judges as core says. What each entry
    /// means is `podster_core::app_bindings`'s, in the room.
    pub(crate) async fn read_bindings(&self, name: &str) -> Bindings {
        let Some(url) = self.script_url(name).map(|url| format!("{url}/bindings")) else {
            return Bindings::Unread;
        };
        let answer = match call_sized(
            Method::Get,
            url,
            &self.scripts_token,
            None,
            MAX_BINDINGS_BYTES,
        )
        .await
        {
            Some(Sized::Within(answer)) => answer,
            Some(Sized::Longer(200)) => return Bindings::Oversized,
            Some(Sized::Longer(_)) | None => return Bindings::Unread,
        };
        let body = answer.json();
        if answer.status != 200 || body["success"] != true {
            return Bindings::Unread;
        }
        body["result"]
            .as_array()
            .cloned()
            .map_or(Bindings::Unread, Bindings::List)
    }

    /// The ID of the KV namespace that holds the serve entries, for rule 3(b) to tell a binding to it from any other.
    /// It goes only to a room's check, never into a log or an answer.
    pub(crate) fn serve_entries_namespace(&self) -> &str {
        &self.kv_namespace
    }

    /// Deletes a script. `None` when there was no answer: the delete may or may not have happened.
    pub(crate) async fn delete_script(&self, name: &str) -> Option<ScriptAnswer> {
        let url = format!("{}?force=true", self.script_url(name)?);
        let answer = call(Method::Delete, url, &self.scripts_token, None).await?;
        Some(ScriptAnswer::Delete {
            status: answer.status,
            code: answer.first_code(),
        })
    }

    /// What a host's serve entry holds for one script: on the content domain, an app's default host, the script's name
    /// alone; anywhere else, a custom hostname, the script's name and the host it is written under
    /// (`podster_core::hostnames::custom_entry_value`, M6 step 8c), so a value under any other key serves nothing.
    /// Either is after the mark that the script carries code when `kind` says so (`podster_core::serve_entry`).
    /// `None` for a script that isn't a name Podster makes, or a host on the content domain that isn't that script's
    /// app's default host: a host there takes only its own app's scripts, and a host two labels deep is nobody's.
    fn entry_value(&self, host: &str, script: &str, kind: HostKind) -> Option<String> {
        let ScriptOwner::Podster { label, .. } = script_owner(script) else {
            return None;
        };
        if self.on_content_domain(host) {
            return if self.default_host_label(host) == Some(label) {
                default_entry_value(kind, script)
            } else {
                None
            };
        }
        custom_entry_value_kind(kind, host, script)
    }

    /// Writes a host's serve entry, naming one script of `kind`, in the form [`Provider::entry_value`] gives: marked
    /// when it carries code, and exactly as every static entry has always been written when it doesn't. `true` only
    /// when the provider said it was written. **The applier is its only caller** (`workspace::takedown`), with the
    /// kind the room recorded for the script before it wrote it; and a test build's route. A test reads every source
    /// for any other.
    pub(crate) async fn write_entry_as(&self, host: &str, script: &str, kind: HostKind) -> bool {
        let Some(value) = self.entry_value(host, script, kind) else {
            return false;
        };
        let Some(url) = self.entry_url(host) else {
            return false;
        };
        call(Method::Put, url, &self.routing_token, Some(value))
            .await
            .is_some_and(|answer| answer.status == 200 && answer.json()["success"] == true)
    }

    /// Deletes a host's serve entry. `true` only when the provider said it was done. The applier still reads the
    /// entry back before it records anything.
    pub(crate) async fn delete_entry(&self, host: &str) -> bool {
        let Some(url) = self.entry_url(host) else {
            return false;
        };
        call(Method::Delete, url, &self.routing_token, None)
            .await
            .is_some_and(|answer| answer.status == 200 && answer.json()["success"] == true)
    }

    /// **Writes a default preview host's serve entry** (M8 step 6; the preview plan's 3.1, "Serve entry"), exactly
    /// `value`, which must be a preview entry ([`podster_core::serve_entry::preview_entry_script`]) whose script is
    /// under the host's own label: so this never writes a production form, and never a script of another label, under
    /// any host. `true` only when the provider said it was written. **The room's preview applier is its only caller**
    /// (`workspace::preview_apply`), with the value core wrote for the room's own slot.
    pub(crate) async fn write_preview_entry(&self, host: &str, value: &str) -> bool {
        let Some(label) = self.default_host_label(host) else {
            return false;
        };
        let own = podster_core::serve_entry::preview_entry_script(value).is_some_and(|entry| {
            matches!(script_owner(entry.script), ScriptOwner::Podster { label: owner, .. } if owner == label)
        });
        let Some(url) = self.entry_url(host).filter(|_| own) else {
            return false;
        };
        call(
            Method::Put,
            url,
            &self.routing_token,
            Some(value.to_owned()),
        )
        .await
        .is_some_and(|answer| answer.status == 200 && answer.json()["success"] == true)
    }

    /// **Writes a custom preview hostname's serve entry** (M8 step 10; the preview plan's section 7), exactly `value`,
    /// which must be a custom preview entry naming this very host
    /// ([`podster_core::serve_entry::preview_custom_entry_script_kind`]) whose script is under `label`, the slot's own
    /// preview label; and the host must be off the content domain, so this never writes a default host's entry, a
    /// production form, or a script of another label. `true` only when the provider said it was written. **The room's
    /// preview applier is its only caller**, after routing's checks, with the value core wrote for the room's own slot.
    pub(crate) async fn write_preview_custom_entry(
        &self,
        host: &str,
        label: &str,
        value: &str,
    ) -> bool {
        if self.default_host_label(host).is_some() || on_domain(&self.domain, host) {
            return false;
        }
        let own = podster_core::serve_entry::preview_custom_entry_script_kind(host, value)
            .is_some_and(|entry| {
                matches!(script_owner(entry.script), ScriptOwner::Podster { label: owner, .. } if owner == label)
            });
        let Some(url) = self.entry_url(host).filter(|_| own) else {
            return false;
        };
        call(
            Method::Put,
            url,
            &self.routing_token,
            Some(value.to_owned()),
        )
        .await
        .is_some_and(|answer| answer.status == 200 && answer.json()["success"] == true)
    }

    /// Reads a host's serve entry back as written, for a preview host: [`Raw::Value`] with the text, which the caller
    /// compares whole with what it wants, [`Raw::Absent`] only on the provider's own word, and [`Raw::Unknown`]
    /// otherwise.
    pub(crate) async fn read_raw_entry(&self, host: &str) -> Raw {
        let Some(url) = self.entry_url(host) else {
            return Raw::Unknown;
        };
        let Some(answer) = call(Method::Get, url, &self.routing_token, None).await else {
            return Raw::Unknown;
        };
        match answer.status {
            200 => String::from_utf8(answer.body).map_or(Raw::NotText, Raw::Value),
            404 if answer.first_code() == Some(KV_KEY_NOT_FOUND) => Raw::Absent,
            _ => Raw::Unknown,
        }
    }

    /// Reads a host's serve entry back.
    pub(crate) async fn read_entry(&self, host: &str) -> Entry {
        let raw = self.read_raw_entry(host).await;
        self.entry_of(host, &raw)
    }

    /// A serve entry read back as written, read as production's forms for `host`: a default host's script alone, a
    /// custom hostname's naming that very host, either after the mark that it carries code. Anything else there is
    /// foreign, a value in the other form among it, a preview entry included, and so is anything that looks like a
    /// mark but isn't exactly it.
    pub(crate) fn entry_of(&self, host: &str, raw: &Raw) -> Entry {
        match raw {
            Raw::Value(value) => {
                let read = if self.on_content_domain(host) {
                    default_entry_script(value)
                } else {
                    custom_entry_script_kind(host, value)
                };
                match read {
                    Some((HostKind::Static, script)) => Entry::Present(script.to_owned()),
                    Some((HostKind::Code, script)) => Entry::Code(script.to_owned()),
                    None => Entry::Foreign,
                }
            }
            Raw::NotText => Entry::Foreign,
            Raw::Absent => Entry::Absent,
            Raw::Unknown => Entry::Unknown,
        }
    }
}

/// **One read of a Worker's deployments on the content account** (ruling 121; `docs/spec/WORKER-VERSION-RECONCILE.md`):
/// `GET /accounts/<account>/workers/scripts/<worker>/deployments`, the call spike G read and `scripts/deploy-content`
/// makes, with the version check's own read token. `worker` is one of `podster_core::worker_version::WORKERS`, fixed in
/// Rust, and `account` and `token` are the configuration's, each checked against its form here: anything else is
/// [`Answer::Nothing`](podster_core::worker_version::Answer::Nothing) and nothing is sent. What the answer means is
/// `podster_core::worker_version::live`'s; this keeps its status and, only when the body is exactly the shape expected,
/// its deployments. Nothing is logged: no version ID, no account and no token.
pub(crate) async fn read_worker_deployments(
    account: &str,
    token_text: &str,
    worker: &str,
) -> podster_core::worker_version::Answer {
    use podster_core::worker_version::{Answer, WORKERS};
    if !WORKERS.contains(&worker) || !hex32(account) || !token(token_text) {
        return Answer::Nothing;
    }
    let url = format!("{API}/accounts/{account}/workers/scripts/{worker}/deployments");
    let Some(answer) = call(Method::Get, url, token_text, None).await else {
        return Answer::Nothing;
    };
    Answer::Status {
        status: answer.status,
        deployments: deployments_of(&answer.json()),
    }
}

/// The deployments in a deployments read's body, as `scripts/deploy-content`'s `DEPLOYMENTS_SHAPE` reads them, with
/// Cloudflare's `success: true` besides: `result.deployments` a list of objects, each with `versions` a list of objects,
/// each with a string `version_id` and a number `percentage`. `None` for any other body. An empty list is a list.
fn deployments_of(body: &Value) -> Option<Vec<Vec<podster_core::worker_version::Share>>> {
    if body["success"] != true {
        return None;
    }
    body["result"]
        .as_object()?
        .get("deployments")?
        .as_array()?
        .iter()
        .map(|deployment| {
            deployment
                .as_object()?
                .get("versions")?
                .as_array()?
                .iter()
                .map(|version| {
                    let version = version.as_object()?;
                    Some(podster_core::worker_version::Share {
                        version_id: version.get("version_id")?.as_str()?.to_owned(),
                        percentage: version.get("percentage")?.as_f64()?,
                    })
                })
                .collect()
        })
        .collect()
}

/// Test builds only: one write or read of a serve entry by the provider, against the stand-in, of either kind, so the
/// provider's own forms are shown apart from the applier (M6 stage 1). The answers are the stand-in's.
#[cfg(feature = "failpoints")]
pub(crate) async fn test_route(env: &Env, body: Value) -> Result<Response> {
    let Some(provider) = Provider::from_env(env) else {
        return Response::from_json(&serde_json::json!({ "configured": false }));
    };
    let host = body["host"].as_str().unwrap_or_default();
    let answer = match body["op"].as_str() {
        Some("write") => {
            let kind = if body["code"] == true {
                HostKind::Code
            } else {
                HostKind::Static
            };
            let script = body["script"].as_str().unwrap_or_default();
            serde_json::json!({ "written": provider.write_entry_as(host, script, kind).await })
        }
        Some("read") => {
            let (entry, script) = match provider.read_entry(host).await {
                Entry::Present(script) => ("present", Some(script)),
                Entry::Code(script) => ("code", Some(script)),
                Entry::Absent => ("absent", None),
                Entry::Foreign => ("foreign", None),
                Entry::Unknown => ("unknown", None),
            };
            serde_json::json!({ "entry": entry, "script": script })
        }
        _ => return Response::error("unknown op", 400),
    };
    Response::from_json(&answer)
}
