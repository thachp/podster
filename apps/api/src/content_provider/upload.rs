//! Uploading a release's static files to the provider, as that release's own script (M6 step 5, the release job's
//! step 4; ADR 0010, "The release job").
//!
//! Three calls, **exactly as spike A recorded wrangler making them** (`spikes/m6-namespace-app/README.md`, "The
//! upload's calls"), and nothing the spike didn't see:
//!
//! 1. **The upload session,** with the scripts token: the manifest, every path with its hash and size. The answer
//!    is a session token and the hashes the provider wants, in buckets. For files it already has under this script's
//!    name the buckets are empty and the token is already the completion token, which is what makes a retry cheap.
//! 2. **The files,** one call for each bucket, with the session token and no other: each file a part named by its
//!    hash, as base64, with the type it is served with. `202` while buckets remain, then `201` with the completion
//!    token.
//! 3. **The script,** with the scripts token: one `metadata` part naming the completion token; for a static release
//!    nothing more, no module, no binding and no store. *Since S3 of the store plan:* a release that carries code adds
//!    `bindings` (exactly none or its one store, `STORE`, from the room's record) and `main_module` to the metadata,
//!    and its modules as parts ([`script_body`]). The script exists from this call on, and nothing serves it: no serve
//!    entry names it until the room has committed the release live.
//!
//! **Nothing partial is ever a script.** The provider gives the completion token only once it holds every file the
//!   manifest names, and the script is written from that token alone.
//!
//! **Strict on every answer.** A session counts only on `200`, `"success": true`, a token of a token's form, and
//! buckets that name only hashes the manifest holds, each once. A bucket counts only on the two answers above. The
//! script counts as written only on `200`, `"success": true` and the script's own name in the answer. Anything else
//! at the session or a bucket is no answer, and the room tries again. At the script, a `4xx` other than a timeout's
//! (`408`, `499`) is a refusal and the room tries again; anything else, no answer among it, leaves the release `uncertain` until the provider's own read of
//! the script settles it (`podster_core::release_uncertain`). An upload is never recorded on a guess.
//!
//! **What no spike has shown,** and a wrong assumption here leaves the room retrying, which shows: what any of the
//! three answers on an error; whether the script's call needs wrangler's two query parameters, which are sent as
//! wrangler sent them; and whether it checks a hash against the bytes. *Spike G (2026-11-23) saw how it sizes a
//! bucket: 100 files each for a 300-file release, one of them 11.6 MB, so a bucket can be larger than one request.*
//!
//! **The assets configuration is Podster's own, fixed, and written out** ([`ASSETS_CONFIG`]): how HTML paths are
//! served and what a missing path answers, and nothing else. The platform's rules for headers and redirects arrive
//! only in that object, and nothing from a repository is ever put in it. *Spike A saw wrangler send the empty
//! object; whether the provider takes these two fields as its documentation says wasn't run.*
//!
//! The session and completion tokens stay in this module and the caller's hands for one attempt, and are never
//! stored or logged. Logs carry nothing from here.
use super::*;
use crate::github::release_read::Attempt;
use js_sys::Uint8Array;
use podster_core::release_uncertain::ScriptWriteAnswer;
use serde_json::json;

/// How long one of the three calls may take. A bucket carries files.
const UPLOAD_TIMEOUT_MS: u64 = 30_000;
/// No answer here is longer: a session's token and its buckets, at most a thousand hashes.
const MAX_UPLOAD_ANSWER_BYTES: usize = 1024 * 1024;
/// A token the provider gave, as it goes back in a header or a body: printable ASCII, and no longer than this.
const MAX_TOKEN_BYTES: usize = 256 * 1024;
/// The compatibility date every release's script is written with, static or with code: core's one constant, moved only
/// by a PR (S3 of the store plan, question 1). Nothing in a release's files sets it, and no compatibility flag is ever
/// written.
const COMPATIBILITY_DATE: &str = podster_core::app_code::COMPATIBILITY_DATE;
/// How every release's files are served, written out in every script: **explicit and fixed** (the architect's
/// ruling of 2026-11-14, as amended that day), so that a change in the provider's defaults can't change how an app is
/// served. Never an empty object, and never anything from a repository. Core's one constant
/// (`podster_core::app_code::ASSETS_CONFIG`): `html_handling` `auto-trailing-slash`, so `/index.html` is served at `/`;
/// `not_found_handling` `none`, so a path with no file is not-found.
///
/// **Never `run_worker_first`, or anything else that runs an app's script before its files** (since 2026-11-25, from
/// spike H): the release marker's static file is served before an app's script only while the upload never sends it.
/// Core doesn't compile if its constant gains it, and nothing here adds a key to it.
const ASSETS_CONFIG: &str = podster_core::app_code::ASSETS_CONFIG;
/// What separates the parts of a body. Base64 holds no `-`, and no part's name or type holds a line break, so no
/// part can hold it.
const BOUNDARY: &str = "podster-release-upload";

/// One file as the manifest names it.
pub(crate) struct ManifestFile {
    /// The path it is served at, beginning with `/`.
    pub(crate) path: String,
    /// 32 hexadecimal characters.
    pub(crate) hash: String,
    pub(crate) size: u64,
}

/// An upload session: its token, and the hashes the provider wants, in the buckets it wants them in.
pub(crate) struct Session {
    pub(crate) token: String,
    pub(crate) buckets: Vec<Vec<String>>,
}

/// What the provider said of one bucket.
pub(crate) enum Sent {
    /// Taken, and buckets remain.
    More,
    /// Taken, and it was the last: the completion token.
    Done(String),
}

fn token_form(token: &str) -> bool {
    (1..=MAX_TOKEN_BYTES).contains(&token.len()) && token.bytes().all(|b| b.is_ascii_graphic())
}

/// Standard base64, padded, as the files' call takes it.
pub(crate) fn base64_into(out: &mut Vec<u8>, bytes: &[u8]) {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let letter = |index: u32| ALPHABET.get((index & 63) as usize).copied().unwrap_or(b'=');
    out.reserve(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let mut group = 0_u32;
        for (i, byte) in chunk.iter().enumerate() {
            group |= u32::from(*byte) << (16 - 8 * i);
        }
        out.push(letter(group >> 18));
        out.push(letter(group >> 12));
        out.push(if chunk.len() > 1 {
            letter(group >> 6)
        } else {
            b'='
        });
        out.push(if chunk.len() > 2 { letter(group) } else { b'=' });
    }
}

/// One bucket's body, built a file at a time so no file is held twice: each file's bytes go in as base64 and are the
/// caller's to drop.
pub(crate) struct BucketBody {
    body: Vec<u8>,
}

impl BucketBody {
    pub(crate) fn new() -> BucketBody {
        BucketBody { body: Vec::new() }
    }

    /// Adds one file. `false`, and nothing added, unless the hash is a hash and the type is one line of printable
    /// ASCII: both go into the part's headers.
    pub(crate) fn add(&mut self, hash: &str, served_type: &str, bytes: &[u8]) -> bool {
        let Some(header) = part_header(hash, served_type) else {
            return false;
        };
        self.body.extend_from_slice(header.as_bytes());
        base64_into(&mut self.body, bytes);
        self.body.extend_from_slice(b"\r\n");
        true
    }

    fn finish(mut self) -> Vec<u8> {
        self.body
            .extend_from_slice(format!("--{BOUNDARY}--\r\n").as_bytes());
        self.body
    }
}

/// A part's headers, for a file of `hash` served as `served_type`: `None` unless the hash is a hash and the type is one
/// line of printable ASCII, since both go into the headers.
fn part_header(hash: &str, served_type: &str) -> Option<String> {
    let plain = |text: &str| text.bytes().all(|b| b.is_ascii_graphic() || b == b' ');
    (hex32(hash) && !served_type.is_empty() && plain(served_type)).then(|| {
        format!(
            "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"{hash}\"; filename=\"{hash}\"\r\nContent-Type: {served_type}\r\n\r\n"
        )
    })
}

/// One bucket's body made of files **already base64**, each moved in and written straight into one buffer outside
/// Rust's memory, of exactly the body's length, and dropped as soon as it is copied (the Demo job; the security review of
/// PR 1066, MEDIUM). A file is then never held as raw bytes and base64 at once, nor the body twice inside Wasm.
///
/// **That doesn't make the peak one copy.** Wasm linear memory only grows: whatever high-water the files' base64 (about
/// 1.33 times their size) and the allocator's growth and fragmentation reached, about 1.33 to 1.7 times a pass's 25 MB
/// cap, stays reserved after each part is dropped. The body is a second buffer outside it, the base64 again at about
/// 1.33 times. So a pass at the cap peaks at about **three times the cap**, some 75 MB of the isolate's 128 MB.
pub(crate) struct EncodedBucket {
    parts: Vec<(String, Vec<u8>)>,
}

impl EncodedBucket {
    pub(crate) fn new() -> EncodedBucket {
        EncodedBucket { parts: Vec::new() }
    }

    /// Adds one file's base64, moved in. `false`, and nothing added, on the terms of [`BucketBody::add`].
    pub(crate) fn add(&mut self, hash: &str, served_type: &str, encoded: Vec<u8>) -> bool {
        let Some(header) = part_header(hash, served_type) else {
            return false;
        };
        self.parts.push((header, encoded));
        true
    }

    /// The body, each part dropped as it is copied. `None` if it would be longer than one buffer may be.
    fn finish(self) -> Option<Uint8Array> {
        let end = format!("--{BOUNDARY}--\r\n");
        let length = self
            .parts
            .iter()
            .try_fold(end.len(), |sum, (header, encoded)| {
                sum.checked_add(header.len())?
                    .checked_add(encoded.len())?
                    .checked_add(2)
            })
            .and_then(|length| u32::try_from(length).ok())?;
        let body = Uint8Array::new_with_length(length);
        let mut at = 0_u32;
        let mut put = |bytes: &[u8]| -> Option<()> {
            let next = at.checked_add(u32::try_from(bytes.len()).ok()?)?;
            body.subarray(at, next).copy_from(bytes);
            at = next;
            Some(())
        };
        for (header, encoded) in self.parts {
            put(header.as_bytes())?;
            put(&encoded)?;
            drop(encoded);
            put(b"\r\n")?;
        }
        put(end.as_bytes())?;
        (at == length).then_some(body)
    }
}

/// What a call sends: bytes in Rust's memory, copied out as the call is made, or a body already outside it.
enum CallBody {
    Bytes(Vec<u8>),
    Js(Uint8Array),
}

/// One call with a body, under the attempt's deadline. `None` when there was no answer to read: unreachable, timed
/// out, the deadline already passed, or longer than any answer expected. A redirect is never followed.
async fn send(
    method: Method,
    url: String,
    bearer: &str,
    content_type: &str,
    body: Vec<u8>,
    attempt: &Attempt,
) -> Option<Answer> {
    send_told(
        method,
        url,
        bearer,
        content_type,
        CallBody::Bytes(body),
        attempt,
    )
    .await
    .ok()
    .flatten()
}

/// The call was never made: the attempt's deadline had passed.
struct NotSent;

/// [`send`], telling a call that was never made from one whose answer was lost: `Err(NotSent)` only when the deadline
/// had passed before anything was sent. The script's write needs the difference; nothing else does.
async fn send_told(
    method: Method,
    url: String,
    bearer: &str,
    content_type: &str,
    body: CallBody,
    attempt: &Attempt,
) -> std::result::Result<Option<Answer>, NotSent> {
    let wait_ms = attempt.call_ms(UPLOAD_TIMEOUT_MS).ok_or(NotSent)?;
    let controller = AbortController::default();
    let signal = controller.signal();
    let bearer = bearer.to_owned();
    let content_type = content_type.to_owned();
    let call = async move {
        let headers = Headers::new();
        headers.set("authorization", &format!("Bearer {bearer}"))?;
        headers.set("accept", "application/json")?;
        headers.set("content-type", &content_type)?;
        let mut init = RequestInit::new();
        init.with_method(method)
            .with_headers(headers)
            .with_redirect(RequestRedirect::Manual)
            .with_body(Some(
                match body {
                    CallBody::Bytes(bytes) => Uint8Array::from(bytes.as_slice()),
                    CallBody::Js(body) => body,
                }
                .into(),
            ));
        let mut response = Fetch::Request(Request::new_with_init(&url, &init)?)
            .send_with_signal(&signal)
            .await?;
        let status = response.status_code();
        let body = crate::github::bounded_body(&mut response, MAX_UPLOAD_ANSWER_BYTES).await?;
        Ok::<_, Error>(body.map(|body| Answer { status, body }))
    };
    let timeout = Delay::from(Duration::from_millis(wait_ms));
    let answer = match select(Box::pin(call), timeout).await {
        Either::Left((Ok(answer), _)) => answer,
        Either::Left((Err(_), _)) | Either::Right(_) => None,
    };
    controller.abort();
    Ok(answer)
}

/// What a release that carries code adds to its script's write (S3 of the store plan): its modules, its entry module,
/// and its bindings, **each Podster's own**. Nothing here comes from a release's files but the modules' names and
/// bytes, which core has checked (`podster_core::app_code`); the bindings come only from the room's record of its
/// store (`podster_core::app_store::script_binding`, rule 3(a)).
pub(crate) struct ScriptCode<'a> {
    /// The entry module's name, one of `modules`.
    pub(crate) main: &'a str,
    /// Every module, by its name, with its bytes as fetched and checked against the tree.
    pub(crate) modules: &'a [(String, Vec<u8>)],
    /// The store's binding, or none: `podster_core::app_store::bindings_json` writes it.
    pub(crate) binding: Option<&'a podster_core::app_store::Binding>,
    /// The room's managed service databases for the script's environment, each a binding name and D1's ID, from the
    /// room's rows alone (decision 279, issue 892 slice 2): written after the store's, before the plain variables.
    pub(crate) services: &'a [(String, String)],
    /// The room's plain variables for the script's environment, each a name and its text, from the room's rows alone
    /// (decision 277): `podster_core::app_store::script_bindings_json` writes them after the store's.
    pub(crate) env: &'a [(String, String)],
    /// The room's secrets for the script's environment, each a name and its text, opened from the room's seals for this
    /// one write (APP-ENV.md section 4): written last, as `secret_text`. Never logged.
    pub(crate) secrets: &'a [(String, String)],
    /// What separates the parts: drawn at random for each write, since a module's bytes are agent content and may hold
    /// any fixed text.
    pub(crate) boundary: &'a str,
}

/// The script's body and the boundary that separates its parts, written out byte by byte so what is sent is exactly
/// these bytes whatever a library orders or adds. The completion token is the only part of a static script's that
/// isn't a constant, and it goes in as a JSON string.
///
/// **A static release** (`code` is none) is exactly what it has always been: one `metadata` part, with the fixed
/// assets configuration, the compatibility date and no flag, and no module, no binding and no store.
///
/// **A release that carries code** adds, in the metadata, `bindings` (none or the one store, then the room's service
/// databases as `d1` (decision 279), then the room's plain variables as `plain_text` and its secrets as `secret_text`, by
/// core; decision 277), and
/// `main_module`; and after it, each module as its own part, named by its name, typed as a JavaScript module. Nothing
/// else: no migration, no compatibility flag, no other binding, no placement, no limit. `None`, and nothing is sent,
/// unless every module's name is of core's form, the entry module is one of them, the binding's ID is of its form, and
/// the boundary holds no character a header can't and appears in no module and not in the metadata.
pub(crate) fn script_body(
    completion_token: &str,
    code: Option<&ScriptCode<'_>>,
) -> Option<(String, Vec<u8>)> {
    use podster_core::app_code::{module_name_form, MODULE_UPLOAD_TYPE};
    let token = Value::from(completion_token).to_string();
    let assets = format!("\"assets\":{{\"config\":{ASSETS_CONFIG},\"jwt\":{token}}}");
    let Some(code) = code else {
        let metadata = format!(
            "{{{assets},\"compatibility_date\":\"{COMPATIBILITY_DATE}\",\"compatibility_flags\":[]}}"
        );
        let body = format!(
            "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"metadata\"\r\nContent-Type: application/json\r\n\r\n{metadata}\r\n--{BOUNDARY}--\r\n"
        );
        return Some((BOUNDARY.to_owned(), body.into_bytes()));
    };
    let boundary = code.boundary;
    let plain = |b: u8| b.is_ascii_alphanumeric() || b == b'-';
    if !(16..=70).contains(&boundary.len()) || !boundary.bytes().all(plain) {
        return None;
    }
    if code.modules.is_empty()
        || !code.modules.iter().all(|(name, _)| module_name_form(name))
        || !code.modules.iter().any(|(name, _)| name == code.main)
    {
        return None;
    }
    let env: Vec<podster_core::app_env::EnvBinding<'_>> = code
        .env
        .iter()
        .map(|(name, text)| podster_core::app_env::EnvBinding { name, text })
        .collect();
    let services: Vec<podster_core::app_services::ServiceBinding<'_>> = code
        .services
        .iter()
        .map(|(name, id)| podster_core::app_services::ServiceBinding { name, id })
        .collect();
    let secrets: Vec<podster_core::app_env::EnvBinding<'_>> = code
        .secrets
        .iter()
        .map(|(name, text)| podster_core::app_env::EnvBinding { name, text })
        .collect();
    let bindings = podster_core::app_store::script_bindings_with_secrets(
        code.binding,
        &services,
        &env,
        &secrets,
    )?;
    let main = Value::from(code.main).to_string();
    let metadata = format!(
        "{{{assets},\"bindings\":{bindings},\"compatibility_date\":\"{COMPATIBILITY_DATE}\",\"compatibility_flags\":[],\"main_module\":{main}}}"
    );
    let marker = format!("--{boundary}");
    let holds = |bytes: &[u8]| {
        bytes
            .windows(marker.len())
            .any(|window| window == marker.as_bytes())
    };
    if holds(metadata.as_bytes()) || code.modules.iter().any(|(_, bytes)| holds(bytes)) {
        return None;
    }
    let mut body = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"metadata\"\r\nContent-Type: application/json\r\n\r\n{metadata}\r\n"
    )
    .into_bytes();
    for (name, bytes) in code.modules {
        body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{name}\"\r\nContent-Type: {MODULE_UPLOAD_TYPE}\r\n\r\n"
            )
            .as_bytes(),
        );
        body.extend_from_slice(bytes);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    Some((boundary.to_owned(), body))
}

impl Provider {
    /// Opens an upload session for a script, with its manifest. `None` unless the provider answered with exactly a
    /// session: a token, and buckets naming only the manifest's own hashes, each once.
    pub(crate) async fn upload_session(
        &self,
        script: &str,
        manifest: &[ManifestFile],
        attempt: &Attempt,
    ) -> Option<Session> {
        let url = format!("{}/assets-upload-session", self.script_url(script)?);
        let mut files = serde_json::Map::new();
        for file in manifest {
            if !file.path.starts_with('/') || !hex32(&file.hash) {
                return None;
            }
            files.insert(
                file.path.clone(),
                json!({ "hash": file.hash, "size": file.size }),
            );
        }
        // Two files at one path would be one entry: the manifest must hold as many as it was given.
        if files.len() != manifest.len() {
            return None;
        }
        let body = json!({ "manifest": files }).to_string().into_bytes();
        let answer = send(
            Method::Post,
            url,
            &self.scripts_token,
            "application/json",
            body,
            attempt,
        )
        .await?;
        let body = answer.json();
        if answer.status != 200 || body["success"] != true {
            return None;
        }
        let token = body["result"]["jwt"]
            .as_str()
            .filter(|token| token_form(token))?
            .to_owned();
        let mut wanted: Vec<&str> = Vec::new();
        let mut buckets = Vec::new();
        for bucket in body["result"]["buckets"].as_array()? {
            let mut hashes = Vec::new();
            for hash in bucket.as_array()? {
                let hash = hash.as_str()?;
                if wanted.contains(&hash) || !manifest.iter().any(|file| file.hash == hash) {
                    return None;
                }
                wanted.push(hash);
                hashes.push(hash.to_owned());
            }
            if hashes.is_empty() {
                return None;
            }
            buckets.push(hashes);
        }
        Some(Session { token, buckets })
    }

    /// Sends one bucket's files, with the session's token. `None` unless the provider answered that it took them.
    pub(crate) async fn upload_bucket(
        &self,
        session_token: &str,
        bucket: BucketBody,
        attempt: &Attempt,
    ) -> Option<Sent> {
        self.send_bucket(session_token, CallBody::Bytes(bucket.finish()), attempt)
            .await
    }

    /// [`Provider::upload_bucket`] for a bucket of files already base64 ([`EncodedBucket`]).
    pub(crate) async fn upload_encoded_bucket(
        &self,
        session_token: &str,
        bucket: EncodedBucket,
        attempt: &Attempt,
    ) -> Option<Sent> {
        if !token_form(session_token) {
            return None;
        }
        let body = bucket.finish()?;
        self.send_bucket(session_token, CallBody::Js(body), attempt)
            .await
    }

    async fn send_bucket(
        &self,
        session_token: &str,
        body: CallBody,
        attempt: &Attempt,
    ) -> Option<Sent> {
        if !token_form(session_token) {
            return None;
        }
        let url = format!(
            "{API}/accounts/{}/workers/assets/upload?base64=true",
            self.account
        );
        let answer = send_told(
            Method::Post,
            url,
            session_token,
            &format!("multipart/form-data; boundary={BOUNDARY}"),
            body,
            attempt,
        )
        .await
        .ok()
        .flatten()?;
        let body = answer.json();
        if body["success"] != true {
            return None;
        }
        match answer.status {
            202 => Some(Sent::More),
            201 => body["result"]["jwt"]
                .as_str()
                .filter(|token| token_form(token))
                .map(|token| Sent::Done(token.to_owned())),
            _ => None,
        }
    }

    /// Writes the script from a completion token: its static files, and, for a release that carries code, its modules
    /// and its one binding (`code`). Answers what came back, for core's `script_write_outcome` to judge: the script may
    /// exist after this whatever it answers, unless nothing was sent. **Nothing was sent** only when the name, the
    /// token or the code isn't of its form, or the attempt's deadline had passed before the call: anything that goes
    /// wrong after that is no answer, and the release becomes `uncertain`.
    pub(crate) async fn write_script(
        &self,
        script: &str,
        completion_token: &str,
        code: Option<&ScriptCode<'_>>,
        attempt: &Attempt,
    ) -> ScriptWriteAnswer {
        let Some(url) = self.script_url(script) else {
            return ScriptWriteAnswer::NotSent;
        };
        if !token_form(completion_token) {
            return ScriptWriteAnswer::NotSent;
        }
        let Some((boundary, body)) = script_body(completion_token, code) else {
            return ScriptWriteAnswer::NotSent;
        };
        let answer = send_told(
            Method::Put,
            format!("{url}?excludeScript=true&bindings_inherit=strict"),
            &self.scripts_token,
            &format!("multipart/form-data; boundary={boundary}"),
            CallBody::Bytes(body),
            attempt,
        )
        .await;
        match answer {
            Err(NotSent) => ScriptWriteAnswer::NotSent,
            Ok(Some(answer)) => {
                let body = answer.json();
                ScriptWriteAnswer::Answered {
                    status: answer.status,
                    success: body["success"] == true,
                    names_script: body["result"]["id"].as_str() == Some(script),
                }
            }
            Ok(None) => ScriptWriteAnswer::NoAnswer,
        }
    }
}
