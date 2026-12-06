//! Runner reference reads (issue 1029, `docs/spec/RUNNER-REFERENCES.md`; the architect's ruling 86): what a running task's
//! references are, and the checks on reading one. Pure: the room hands in its current state, and nothing here is stored.
//!
//! - **The scope** ([`candidates`], decision 1) is one hop from the active task: the task, its own thread, the room's Brief
//!   text, its predecessors and the task it follows up, each with its selected submission, the decisions that name it, the
//!   input assets linked to it, its design references (metadata only), and the Podster links written in its current prompt
//!   inputs ([`parse_text`]), in this room only. Never references of references. Who may read each candidate is
//!   `podster_policy::references`, which applies the least-trusted reader rule; [`cap_listing`] then caps what's listed.
//! - **A link authorizes nothing.** A text link only names a candidate; the room's current state has to hold it, and policy
//!   has to let every reader read it, on every call. Nothing here is cached.
//! - **A file is read at its stored version** (decision 5): its object ID and `sha256`, text only, at most
//!   [`MAX_FILE_BYTES`], in pages of at most [`FILE_PAGE_BYTES`] cut on a character boundary.
//!
//! The figures are the spec's **Proposed** caps (decision 8), named here so the server and its tests share them.

use crate::files::ObjectState;
use crate::task_key::valid_prefix;
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

/// The most entries a listing carries; past it the listing says `complete: false`.
pub const MAX_LISTED: usize = 100;
/// The most text references taken from a task's prompt inputs, in order of first appearance.
pub const MAX_TEXT_REFERENCES: usize = 50;
/// The most messages a page of a thread carries.
pub const MESSAGES_PER_PAGE: usize = 50;
/// The largest file whose text is served; a larger one answers `reference_too_large`, metadata only.
pub const MAX_FILE_BYTES: u64 = 1024 * 1024;
/// The most bytes of UTF-8 a page of a file carries. JSON escaping can grow a page well past this (a control character
/// takes six bytes), so a page with its frame isn't promised to fit Runner's 64 KiB tool limit: the server or Runner step
/// caps the escaped answer and refuses, never truncates, inside the untrusted frame (ruling 86's addendum).
pub const FILE_PAGE_BYTES: usize = 32 * 1024;
/// The longest `ref` and the longest page token.
pub const MAX_TOKEN_CHARS: usize = 200;
/// The server's protective count: at most this many reads per agent per room in [`RATE_WINDOW_MS`]. Not authority.
pub const RATE_READS: u32 = 300;
/// The window of [`RATE_READS`]: 10 minutes.
pub const RATE_WINDOW_MS: i64 = 10 * 60 * 1000;

/// What a reference is. Its name is the `kind` in a listing and a read.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Kind {
    Task,
    Submission,
    Thread,
    Message,
    Decision,
    File,
    Design,
    Brief,
}

impl Kind {
    pub const ALL: [Kind; 8] = [
        Kind::Task,
        Kind::Submission,
        Kind::Thread,
        Kind::Message,
        Kind::Decision,
        Kind::File,
        Kind::Design,
        Kind::Brief,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Kind::Task => "task",
            Kind::Submission => "submission",
            Kind::Thread => "thread",
            Kind::Message => "message",
            Kind::Decision => "decision",
            Kind::File => "file",
            Kind::Design => "design",
            Kind::Brief => "brief",
        }
    }
}

/// Why a reference is in scope. Its name is the `source` in a listing and a read. The order is decision 1's, and the first
/// source found for a reference is the one it keeps.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Source {
    Task,
    Thread,
    Brief,
    Dependency,
    FollowUp,
    DecisionLink,
    AssetLink,
    DesignRef,
    Submission,
    Text,
}

impl Source {
    pub const ALL: [Source; 10] = [
        Source::Task,
        Source::Thread,
        Source::Brief,
        Source::Dependency,
        Source::FollowUp,
        Source::DecisionLink,
        Source::AssetLink,
        Source::DesignRef,
        Source::Submission,
        Source::Text,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Source::Task => "task",
            Source::Thread => "thread",
            Source::Brief => "brief",
            Source::Dependency => "dependency",
            Source::FollowUp => "follow_up",
            Source::DecisionLink => "decision_link",
            Source::AssetLink => "asset_link",
            Source::DesignRef => "design_ref",
            Source::Submission => "submission",
            Source::Text => "text",
        }
    }
}

/// The server's key for a target (decision 2). It never names a room or the active task's ID for its thread: the route
/// already names both, so a model can't point a read anywhere else.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Ref {
    /// `task:{task_id}`
    Task(String),
    /// `submission:{task_id}:{n}`
    Submission(String, u32),
    /// `thread`: the active task's own.
    Thread,
    /// `message:{message_id}`
    Message(String),
    /// `decision:{decision_id}`
    Decision(String),
    /// `file:{object_id}`: the stored object, which never changes, so the ID is its version.
    File(String),
    /// `design:{revision_id}`
    Design(String),
    /// `brief`
    Brief,
}

impl Ref {
    pub fn kind(&self) -> Kind {
        match self {
            Ref::Task(_) => Kind::Task,
            Ref::Submission(..) => Kind::Submission,
            Ref::Thread => Kind::Thread,
            Ref::Message(_) => Kind::Message,
            Ref::Decision(_) => Kind::Decision,
            Ref::File(_) => Kind::File,
            Ref::Design(_) => Kind::Design,
            Ref::Brief => Kind::Brief,
        }
    }

    /// The `ref` as the API writes it.
    pub fn render(&self) -> String {
        match self {
            Ref::Task(id) => format!("task:{id}"),
            Ref::Submission(id, n) => format!("submission:{id}:{n}"),
            Ref::Thread => "thread".to_string(),
            Ref::Message(id) => format!("message:{id}"),
            Ref::Decision(id) => format!("decision:{id}"),
            Ref::File(id) => format!("file:{id}"),
            Ref::Design(id) => format!("design:{id}"),
            Ref::Brief => "brief".to_string(),
        }
    }

    /// A `ref` a caller sent, or `None` when it isn't one: 1 to [`MAX_TOKEN_CHARS`] of `[A-Za-z0-9_:.-]`, one of the forms
    /// above, each ID made of `[A-Za-z0-9_.-]`, and a submission number of at least 1 with no leading zero. Parsing says
    /// nothing about scope: an unknown or out-of-scope ref is `reference_not_found` all the same.
    pub fn parse(raw: &str) -> Option<Ref> {
        if raw.is_empty()
            || raw.len() > MAX_TOKEN_CHARS
            || !raw
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b':' | b'.' | b'-'))
        {
            return None;
        }
        let parts: Vec<&str> = raw.split(':').collect();
        let id = |s: &str| valid_id(s).then(|| s.to_string());
        match parts.as_slice() {
            ["thread"] => Some(Ref::Thread),
            ["brief"] => Some(Ref::Brief),
            ["task", t] => id(t).map(Ref::Task),
            ["submission", t, n] => Some(Ref::Submission(id(t)?, submission_number(n)?)),
            ["message", m] => id(m).map(Ref::Message),
            ["decision", d] => id(d).map(Ref::Decision),
            ["file", f] => id(f).map(Ref::File),
            ["design", r] => id(r).map(Ref::Design),
            _ => None,
        }
    }
}

/// An ID inside a `ref`: `[A-Za-z0-9_.-]`, not empty, and not `.` or `..`.
fn valid_id(s: &str) -> bool {
    !s.is_empty()
        && s != "."
        && s != ".."
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
}

/// A submission number: decimal, at least 1, no leading zero, within `u32`.
fn submission_number(s: &str) -> Option<u32> {
    if s.is_empty() || s.starts_with('0') || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse::<u32>().ok().filter(|n| *n >= 1)
}

/// A reference written in a task's text, before the room resolves it (decision 1, item 8).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TextRef {
    /// `/w/{room}/tasks/{task}`, by the task's ID or key, with an optional anchor.
    Task {
        task: String,
        anchor: Option<Anchor>,
    },
    /// `/w/{room}/decisions/{decision}`, by the decision's ID or key.
    Decision(String),
    /// `/w/{room}/files/{object_id}`
    File(String),
    /// A bare key, a task's (`HW-24`) or a decision's (`ADR-0003`), and for a task an optional `submission {n}`.
    Key {
        key: String,
        submission: Option<u32>,
    },
}

/// A link's anchor on a task page.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Anchor {
    /// `#submission-{n}`
    Submission(u32),
    /// `#message-{message_id}`
    Message(String),
}

/// Characters that end a token: whitespace, and the brackets and quotes Markdown and prose wrap links in.
fn splits(c: char) -> bool {
    c.is_whitespace()
        || matches!(
            c,
            '(' | ')' | '<' | '>' | '[' | ']' | '{' | '}' | '"' | '\'' | '`' | '|' | '*'
        )
}

/// Punctuation that ends a sentence after a link, taken off a token's end.
fn trailing(c: char) -> bool {
    matches!(c, '.' | ',' | ';' | ':' | '!' | '?')
}

/// The Podster references written in `texts` (the task's current prompt inputs, in their order), at most
/// [`MAX_TEXT_REFERENCES`], each once, in order of first appearance. One fixed grammar, and only this room's links:
///
/// - a URL on `web_origin` (the deployment's web origin, such as `https://app-staging.podster.dev`, when the room knows it),
///   or a path starting `/w/`, whose room segment is exactly `room_id`: `/w/{room}/tasks/{task}` with an optional
///   `#submission-{n}` or `#message-{id}`, `/w/{room}/decisions/{decision}`, or `/w/{room}/files/{object_id}`, with an
///   optional trailing `/`;
/// - a bare task key (`HW-24`: a valid board prefix, `-`, a number with no leading zero), optionally followed by
///   `submission {n}` or `submission #{n}`;
/// - a bare decision key (`ADR-0003`, `PDR-0001`, `DDR-0002`).
///
/// Anything else is plain text: another room's link, another host, a query string, a link shortener, an ID-looking string
/// with no prefix. Keys are matched as whole words and case-sensitively; a key inside a URL or a path is never read as a
/// bare key, so another room's link can't name this room's task.
pub fn parse_text(texts: &[&str], room_id: &str, web_origin: Option<&str>) -> Vec<TextRef> {
    let origin = web_origin
        .map(|o| o.trim_end_matches('/'))
        .filter(|o| o.starts_with("https://") || o.starts_with("http://"));
    let mut found: Vec<TextRef> = Vec::new();
    for text in texts {
        let tokens: Vec<&str> = text
            .split(splits)
            .map(|t| t.trim_end_matches(trailing))
            .filter(|t| !t.is_empty())
            .collect();
        let mut at = 0;
        while let Some(token) = tokens.get(at).copied() {
            at += 1;
            let reference = if let Some(path) = link_path(token, origin) {
                parse_path(path, room_id)
            } else if token.contains('/') || token.contains("://") {
                None
            } else if is_task_key(token) || is_decision_key(token) {
                let submission = if is_task_key(token) {
                    submission_after(tokens.get(at..).unwrap_or_default())
                } else {
                    None
                };
                if let Some((_, used)) = submission {
                    at += used;
                }
                Some(TextRef::Key {
                    key: token.to_string(),
                    submission: submission.map(|(n, _)| n),
                })
            } else {
                None
            };
            if let Some(reference) = reference {
                if !found.contains(&reference) {
                    found.push(reference);
                    if found.len() == MAX_TEXT_REFERENCES {
                        return found;
                    }
                }
            }
        }
    }
    found
}

/// The path of a token that is a Podster link: one starting `/w/`, or the web origin followed by `/w/`. Any other URL
/// answers `None`, and the caller treats it as plain text.
fn link_path<'a>(token: &'a str, origin: Option<&str>) -> Option<&'a str> {
    if token.starts_with("/w/") {
        return Some(token);
    }
    let origin = origin?;
    let head = token.get(..origin.len())?;
    let rest = &token[origin.len()..];
    (head.eq_ignore_ascii_case(origin) && rest.starts_with("/w/")).then_some(rest)
}

/// A `/w/…` path in this room, or `None`.
fn parse_path(path: &str, room_id: &str) -> Option<TextRef> {
    if path.contains('?') {
        return None;
    }
    let (path, fragment) = match path.split_once('#') {
        Some((p, f)) => (p, Some(f)),
        None => (path, None),
    };
    let path = path.strip_suffix('/').unwrap_or(path);
    let segments: Vec<&str> = path.split('/').collect();
    let ["", "w", room, section, target] = segments.as_slice() else {
        return None;
    };
    if *room != room_id || !valid_id(target) {
        return None;
    }
    match (*section, fragment) {
        ("tasks", None) => Some(TextRef::Task {
            task: target.to_string(),
            anchor: None,
        }),
        ("tasks", Some(f)) => {
            let anchor = if let Some(n) = f.strip_prefix("submission-") {
                Anchor::Submission(submission_number(n)?)
            } else {
                let m = f.strip_prefix("message-")?;
                valid_id(m).then(|| Anchor::Message(m.to_string()))?
            };
            Some(TextRef::Task {
                task: target.to_string(),
                anchor: Some(anchor),
            })
        }
        ("decisions", None) => Some(TextRef::Decision(target.to_string())),
        ("files", None) => Some(TextRef::File(target.to_string())),
        _ => None,
    }
}

/// `HW-24`: a valid board prefix, a hyphen and a number with no leading zero.
pub fn is_task_key(token: &str) -> bool {
    let Some((prefix, number)) = token.split_once('-') else {
        return false;
    };
    valid_prefix(prefix) && submission_number(number).is_some()
}

/// `ADR-0003`: a decision category's prefix, a hyphen and at least four digits.
pub fn is_decision_key(token: &str) -> bool {
    let Some((prefix, number)) = token.split_once('-') else {
        return false;
    };
    matches!(prefix, "ADR" | "PDR" | "DDR")
        && number.len() >= 4
        && number.bytes().all(|b| b.is_ascii_digit())
}

/// `submission {n}` or `submission #{n}` right after a task key, and how many tokens it took.
fn submission_after(tokens: &[&str]) -> Option<(u32, usize)> {
    let word = tokens.first()?;
    if !word.eq_ignore_ascii_case("submission") {
        return None;
    }
    let number = tokens.get(1)?;
    let number = number.strip_prefix('#').unwrap_or(number);
    submission_number(number).map(|n| (n, 2))
}

/// A task as the scope needs it: its ID, its key, its latest submission's number and its approved one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TaskFacts {
    pub id: String,
    pub submission_no: u32,
    pub approved_submission_no: Option<u32>,
}

/// What the room knows, for resolving candidates. The room answers from its current state, in this room only; an ID or
/// key it doesn't hold answers `None` or `false`.
pub trait Lookup {
    /// A task of this room by its ID.
    fn task_by_id(&self, id: &str) -> Option<TaskFacts>;
    /// A task of this room by its key, as the room's keys resolve.
    fn task_by_key(&self, key: &str) -> Option<TaskFacts>;
    /// A decision's ID, from its ID or its key.
    fn decision_id(&self, id_or_key: &str) -> Option<String>;
    /// The task a message is on, if it's a message of this room.
    fn message_task(&self, message_id: &str) -> Option<String>;
    /// Whether this is an input asset of this room (not a submission's file).
    fn is_input_asset(&self, object_id: &str) -> bool;
}

/// The active task's structured links, read by the room from current state (decision 1, items 4 to 7).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Links {
    /// Predecessors in `task_dependency`.
    pub dependencies: Vec<String>,
    /// `follow_up_of`.
    pub follow_up_of: Option<String>,
    /// Decisions whose `task_ids_json` names the task.
    pub decisions: Vec<String>,
    /// Objects linked to the task by `asset_link`.
    pub assets: Vec<String>,
    /// Revisions in `task_design_ref`.
    pub design_refs: Vec<String>,
}

/// One reference in scope before policy decides who may read it, and why it's there.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Candidate {
    pub reference: Ref,
    pub source: Source,
}

/// Every candidate reference of the active task, each once, in decision 1's order: the task, its thread, the Brief, the
/// predecessors and the task it follows up (each followed by its selected submission), the decisions naming it, its linked
/// files, its design references, then whatever its text names. Who may read each is policy's to decide; nothing here
/// grants a read.
///
/// A predecessor's or followed task's **selected submission** is the one a text link names, or else its approved one, or
/// else none. A submission number that doesn't exist yet is dropped. A text-named task brings only a submission its link
/// names. A message link counts only when the message is on the task the link names. A file named only by text is a
/// candidate only when it's one of this room's input assets; whether it may be read is policy's Brief-only rule.
pub fn candidates(
    active: &TaskFacts,
    links: &Links,
    text: &[TextRef],
    room: &impl Lookup,
) -> Vec<Candidate> {
    let mut out: Vec<Candidate> = Vec::new();
    let mut seen: BTreeSet<Ref> = BTreeSet::new();
    let mut push = |out: &mut Vec<Candidate>, reference: Ref, source: Source| {
        if seen.insert(reference.clone()) {
            out.push(Candidate { reference, source });
        }
    };
    // What the text names, resolved once, so a structured link can take a submission its text names.
    let mut named_submission: Vec<(String, u32)> = Vec::new();
    let mut text_candidates: Vec<Ref> = Vec::new();
    for reference in text {
        match reference {
            TextRef::Task { task, anchor } => {
                let Some(found) = room.task_by_id(task).or_else(|| room.task_by_key(task)) else {
                    continue;
                };
                text_candidates.push(Ref::Task(found.id.clone()));
                match anchor {
                    Some(Anchor::Submission(n)) if *n <= found.submission_no => {
                        named_submission.push((found.id.clone(), *n));
                        text_candidates.push(Ref::Submission(found.id.clone(), *n));
                    }
                    Some(Anchor::Message(m))
                        if room.message_task(m).as_deref() == Some(&found.id) =>
                    {
                        text_candidates.push(Ref::Message(m.clone()));
                    }
                    _ => {}
                }
            }
            TextRef::Decision(d) => {
                if let Some(id) = room.decision_id(d) {
                    text_candidates.push(Ref::Decision(id));
                }
            }
            TextRef::File(f) => {
                if room.is_input_asset(f) {
                    text_candidates.push(Ref::File(f.clone()));
                }
            }
            TextRef::Key { key, submission } => {
                if is_task_key(key) {
                    if let Some(found) = room.task_by_key(key) {
                        text_candidates.push(Ref::Task(found.id.clone()));
                        if let Some(n) = submission.filter(|n| *n <= found.submission_no) {
                            named_submission.push((found.id.clone(), n));
                            text_candidates.push(Ref::Submission(found.id.clone(), n));
                        }
                    }
                }
                if is_decision_key(key) {
                    if let Some(id) = room.decision_id(key) {
                        text_candidates.push(Ref::Decision(id));
                    }
                }
            }
        }
    }

    push(&mut out, Ref::Task(active.id.clone()), Source::Task);
    push(&mut out, Ref::Thread, Source::Thread);
    push(&mut out, Ref::Brief, Source::Brief);
    let linked_tasks = links
        .dependencies
        .iter()
        .map(|id| (id, Source::Dependency))
        .chain(links.follow_up_of.iter().map(|id| (id, Source::FollowUp)));
    for (id, source) in linked_tasks {
        let Some(found) = room.task_by_id(id) else {
            continue;
        };
        push(&mut out, Ref::Task(found.id.clone()), source);
        let named = named_submission
            .iter()
            .find(|(task, _)| *task == found.id)
            .map(|(_, n)| *n);
        let selected = named.or(found
            .approved_submission_no
            .filter(|n| *n >= 1 && *n <= found.submission_no));
        if let Some(n) = selected {
            push(
                &mut out,
                Ref::Submission(found.id.clone(), n),
                Source::Submission,
            );
        }
    }
    for id in &links.decisions {
        if let Some(id) = room.decision_id(id) {
            push(&mut out, Ref::Decision(id), Source::DecisionLink);
        }
    }
    for id in &links.assets {
        push(&mut out, Ref::File(id.clone()), Source::AssetLink);
    }
    for id in &links.design_refs {
        push(&mut out, Ref::Design(id.clone()), Source::DesignRef);
    }
    for reference in text_candidates {
        push(&mut out, reference, Source::Text);
    }
    out
}

/// Where a stored file came from, as the room recorded it: an input asset, or a file of one submission of one task.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FileOrigin {
    Input,
    Submitted { task_id: String, submission_no: u32 },
}

/// Whether `file:{object_id}` is reachable from `scope`, the references policy let through for this read (ruling 86's
/// addendum: decided here, not by the server). An input asset must be in scope itself. A submitted file is reachable only
/// through the submission the room recorded for it, and only while that submission is in scope; listing the file's own
/// ref never stands in for it. The server then asks policy about the file itself (`Target::SubmittedFile`).
pub fn file_in_scope(object_id: &str, origin: &FileOrigin, scope: &[Ref]) -> bool {
    match origin {
        FileOrigin::Input => scope
            .iter()
            .any(|r| matches!(r, Ref::File(id) if id == object_id)),
        FileOrigin::Submitted {
            task_id,
            submission_no,
        } => scope
            .iter()
            .any(|r| matches!(r, Ref::Submission(t, n) if t == task_id && n == submission_no)),
    }
}

/// What a listing shows: at most [`MAX_LISTED`] of the readable entries, in order, and whether that was all of them. Cap
/// only after policy has removed what a reader may not see, so `complete` never counts a hidden record.
pub fn cap_listing<T>(mut readable: Vec<T>) -> (Vec<T>, bool) {
    let complete = readable.len() <= MAX_LISTED;
    readable.truncate(MAX_LISTED);
    (readable, complete)
}

/// Why a read answers without content. Each is the REST error's code; the route answers them the same way whatever the
/// reason a reference is out of scope, so a refusal never shows that a hidden record exists.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReadRefusal {
    /// Out of scope, unknown, unreadable, or a `ref` that isn't one (404).
    NotFound,
    /// The file's bytes were taken down (410).
    FileRemoved,
    /// The file is still uploading or scanning, or blocked, or its scan failed (409).
    FileNotAvailable,
    /// Not a text media type, not UTF-8, or holding NUL (415): metadata only.
    NotText,
    /// Over [`MAX_FILE_BYTES`] (413): metadata only.
    TooLarge,
    /// The stored bytes don't hash to the stored `sha256` (409).
    Changed,
    /// A page token that isn't one this reference gave (400).
    BadPage,
}

impl ReadRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            ReadRefusal::NotFound => "reference_not_found",
            ReadRefusal::FileRemoved => "file_removed",
            ReadRefusal::FileNotAvailable => "file_not_available",
            ReadRefusal::NotText => "reference_not_text",
            ReadRefusal::TooLarge => "reference_too_large",
            ReadRefusal::Changed => "reference_changed",
            ReadRefusal::BadPage => "invalid_argument",
        }
    }

    pub fn status(self) -> u16 {
        match self {
            ReadRefusal::NotFound => 404,
            ReadRefusal::FileRemoved => 410,
            ReadRefusal::FileNotAvailable | ReadRefusal::Changed => 409,
            ReadRefusal::NotText => 415,
            ReadRefusal::TooLarge => 413,
            ReadRefusal::BadPage => 400,
        }
    }
}

/// Whether a media type's text may be served: `text/*`, `application/json`, `application/xml`, `application/yaml`,
/// `application/sql` or `application/x-sql`, with parameters such as `; charset=utf-8` ignored and case ignored.
pub fn is_text_media_type(media_type: &str) -> bool {
    let essence = media_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let Some((top, sub)) = essence.split_once('/') else {
        return false;
    };
    if top == "text" {
        return !sub.is_empty();
    }
    top == "application" && matches!(sub, "json" | "xml" | "yaml" | "sql" | "x-sql")
}

/// The checks before a file's bytes are fetched, in this order: taken down, not available, not text, too large. Call it
/// from current state on every read, after policy has said the file is in scope and the caller's view allows bytes.
pub fn check_file(state: ObjectState, size: u64, media_type: &str) -> Result<(), ReadRefusal> {
    if state == ObjectState::Removed {
        return Err(ReadRefusal::FileRemoved);
    }
    if !state.is_available() {
        return Err(ReadRefusal::FileNotAvailable);
    }
    if !is_text_media_type(media_type) {
        return Err(ReadRefusal::NotText);
    }
    if size > MAX_FILE_BYTES {
        return Err(ReadRefusal::TooLarge);
    }
    Ok(())
}

/// The fetched bytes as text: they must hash to the stored `sha256` (lower-case hex), or the read answers
/// `reference_changed`; and they must be UTF-8 holding no NUL, or it answers `reference_not_text`. Bytes over
/// [`MAX_FILE_BYTES`] are `reference_too_large` whatever the record said.
pub fn checked_text<'a>(bytes: &'a [u8], stored_sha256: &str) -> Result<&'a str, ReadRefusal> {
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(ReadRefusal::TooLarge);
    }
    let digest = Sha256::digest(bytes);
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    if !hex.eq_ignore_ascii_case(stored_sha256) {
        return Err(ReadRefusal::Changed);
    }
    let text = std::str::from_utf8(bytes).map_err(|_| ReadRefusal::NotText)?;
    if text.contains('\0') {
        return Err(ReadRefusal::NotText);
    }
    Ok(text)
}

/// A page token, opaque to the caller: a file's byte offset, or the last message ID of a thread's page.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Page {
    /// `o{offset}`
    Offset(usize),
    /// `m{message_id}`
    After(String),
}

impl Page {
    pub fn render(&self) -> String {
        match self {
            Page::Offset(n) => format!("o{n}"),
            Page::After(id) => format!("m{id}"),
        }
    }

    /// A token a caller sent: 1 to [`MAX_TOKEN_CHARS`] of `[A-Za-z0-9_-]`, in one of the two forms. Anything else is
    /// `invalid_argument`.
    pub fn parse(raw: &str) -> Result<Page, ReadRefusal> {
        if raw.is_empty()
            || raw.len() > MAX_TOKEN_CHARS
            || !raw
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return Err(ReadRefusal::BadPage);
        }
        if let Some(n) = raw.strip_prefix('o') {
            if n.is_empty()
                || (n.len() > 1 && n.starts_with('0'))
                || !n.bytes().all(|b| b.is_ascii_digit())
            {
                return Err(ReadRefusal::BadPage);
            }
            return n
                .parse()
                .map(Page::Offset)
                .map_err(|_| ReadRefusal::BadPage);
        }
        if let Some(id) = raw.strip_prefix('m') {
            if valid_id(id) {
                return Ok(Page::After(id.to_string()));
            }
        }
        Err(ReadRefusal::BadPage)
    }
}

/// One page of a file's text from `offset`: at most [`FILE_PAGE_BYTES`] bytes, cut on a character boundary, and the offset
/// of the next page if there's more. An offset past the end or inside a character is `invalid_argument`.
pub fn file_page(text: &str, offset: usize) -> Result<(&str, Option<usize>), ReadRefusal> {
    if offset > text.len() || !text.is_char_boundary(offset) {
        return Err(ReadRefusal::BadPage);
    }
    let mut end = (offset + FILE_PAGE_BYTES).min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let next = (end < text.len()).then_some(end);
    Ok((&text[offset..end], next))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    const ROOM: &str = "ws_0123456789abcdef0123456789abcdef";
    const ORIGIN: Option<&str> = Some("https://app-staging.podster.dev");

    fn texts(t: &str) -> Vec<TextRef> {
        parse_text(&[t], ROOM, ORIGIN)
    }

    fn key(k: &str, submission: Option<u32>) -> TextRef {
        TextRef::Key {
            key: k.to_string(),
            submission,
        }
    }

    #[test]
    fn refs_round_trip_and_refuse_anything_else() {
        for raw in [
            "task:tsk_1",
            "submission:tsk_1:2",
            "thread",
            "message:msg_1",
            "decision:dec_1",
            "file:obj_1",
            "design:drv_1",
            "brief",
        ] {
            assert_eq!(
                Ref::parse(raw).map(|r| r.render()).as_deref(),
                Some(raw),
                "{raw}"
            );
        }
        for raw in [
            "",
            "task",
            "task:",
            "task:..",
            "task:a/b",
            "task:a:b",
            "submission:tsk_1",
            "submission:tsk_1:0",
            "submission:tsk_1:01",
            "submission:tsk_1:x",
            "workspace:ws_1",
            "thread:tsk_2",
            "file:obj 1",
            "file:obj%2F1",
        ] {
            assert_eq!(Ref::parse(raw), None, "{raw:?}");
        }
        assert_eq!(Ref::parse(&format!("task:{}", "a".repeat(196))), None);
        assert!(Ref::parse(&format!("task:{}", "a".repeat(195))).is_some());
        assert_eq!(
            Ref::parse("submission:tsk_1:3").map(|r| r.kind()),
            Some(Kind::Submission)
        );
    }

    #[test]
    fn names_are_the_spec_s() {
        let kinds: Vec<&str> = Kind::ALL.iter().map(|k| k.name()).collect();
        assert_eq!(
            kinds,
            [
                "task",
                "submission",
                "thread",
                "message",
                "decision",
                "file",
                "design",
                "brief"
            ]
        );
        let sources: Vec<&str> = Source::ALL.iter().map(|s| s.name()).collect();
        assert_eq!(
            sources,
            [
                "task",
                "thread",
                "brief",
                "dependency",
                "follow_up",
                "decision_link",
                "asset_link",
                "design_ref",
                "submission",
                "text"
            ]
        );
    }

    #[test]
    fn this_room_s_links_resolve_by_url_and_by_path() {
        let found = texts(&format!(
            "See https://app-staging.podster.dev/w/{ROOM}/tasks/HW-24#submission-1, \
             (/w/{ROOM}/decisions/ADR-0003) and <https://APP-STAGING.podster.dev/w/{ROOM}/files/obj_9/>. \
             Also /w/{ROOM}/tasks/tsk_5#message-msg_7."
        ));
        assert_eq!(
            found,
            vec![
                TextRef::Task {
                    task: "HW-24".into(),
                    anchor: Some(Anchor::Submission(1))
                },
                TextRef::Decision("ADR-0003".into()),
                TextRef::File("obj_9".into()),
                TextRef::Task {
                    task: "tsk_5".into(),
                    anchor: Some(Anchor::Message("msg_7".into()))
                },
            ]
        );
        // Markdown links.
        assert_eq!(
            texts(&format!("[the schema](/w/{ROOM}/tasks/HW-24)")),
            vec![TextRef::Task {
                task: "HW-24".into(),
                anchor: None
            }]
        );
    }

    #[test]
    fn another_room_another_host_and_odd_forms_are_plain_text() {
        let other = "ws_ffffffffffffffffffffffffffffffff";
        for t in [
            format!("/w/{other}/tasks/HW-24"),
            format!("https://app-staging.podster.dev/w/{other}/decisions/ADR-0003"),
            format!("https://evil.example/w/{ROOM}/tasks/HW-24"),
            format!("https://app-staging.podster.dev.evil.example/w/{ROOM}/tasks/HW-24"),
            format!("http://app-staging.podster.dev:8080/w/{ROOM}/tasks/HW-24"),
            "https://bit.ly/abc".to_string(),
            format!("/w/{ROOM}/tasks/HW-24?x=1"),
            format!("/w/{ROOM}/tasks/HW-24/extra"),
            format!("/w/{ROOM}/tasks/HW-24#comment-1"),
            format!("/w/{ROOM}/tasks/HW-24#submission-0"),
            format!("/w/{ROOM}/activity/HW-24"),
            format!("/w/{ROOM}/decisions/ADR-0003#x"),
            format!("/w/{ROOM}/tasks/.."),
            format!("w/{ROOM}/tasks/HW-24"),
            "tsk_0123456789abcdef0123456789abcdef".to_string(),
            "dec_0123456789abcdef0123456789abcdef".to_string(),
            "hw-24 adr-0003 H-24 HW-024 HW- -24 ADR-003 XDR-0003".to_string(),
        ] {
            assert_eq!(texts(&t), vec![], "{t}");
        }
        // A key inside another room's link is never read as a bare key.
        assert_eq!(
            texts(&format!("https://evil.example/w/{ROOM}/HW-24")),
            vec![]
        );
    }

    #[test]
    fn without_a_known_origin_only_paths_and_keys_resolve() {
        let t = format!(
            "https://app-staging.podster.dev/w/{ROOM}/tasks/HW-1 /w/{ROOM}/tasks/HW-2 HW-3"
        );
        assert_eq!(
            parse_text(&[&t], ROOM, None),
            vec![
                TextRef::Task {
                    task: "HW-2".into(),
                    anchor: None
                },
                key("HW-3", None)
            ]
        );
        // An origin that isn't http(s) is no origin.
        assert_eq!(
            parse_text(
                &[&format!("javascript:alert/w/{ROOM}/tasks/HW-1")],
                ROOM,
                Some("javascript:alert")
            ),
            vec![]
        );
    }

    #[test]
    fn bare_keys_are_whole_words_with_an_optional_submission() {
        assert_eq!(
            texts("Use Cece's schema (HW-24, submission 1), then HW-22 submission #2; see ADR-0003 and PDR-0001."),
            // The HW-23 example: a comma between the key and its submission is punctuation, not a break.
            vec![key("HW-24", Some(1)), key("HW-22", Some(2)), key("ADR-0003", None), key("PDR-0001", None)]
        );
        assert_eq!(texts("HW-24 Submission 3"), vec![key("HW-24", Some(3))]);
        assert_eq!(texts("HW-24 submission"), vec![key("HW-24", None)]);
        assert_eq!(texts("HW-24 submission x"), vec![key("HW-24", None)]);
        // A decision key takes no submission.
        assert_eq!(texts("ADR-0003 submission 1"), vec![key("ADR-0003", None)]);
        // Glued to other words, or inside a path, it isn't a key.
        assert_eq!(texts("xHW-24 HW-24x HW-24/HW-25 a/HW-24 HW-24_b"), vec![]);
    }

    #[test]
    fn each_reference_once_in_order_of_first_appearance_across_inputs_and_at_most_fifty() {
        let found = parse_text(&["HW-2 HW-1", "HW-1 ADR-0001 HW-2"], ROOM, ORIGIN);
        assert_eq!(
            found,
            vec![key("HW-2", None), key("HW-1", None), key("ADR-0001", None)]
        );
        let many: String = (1..=80).map(|n| format!("HW-{n} ")).collect();
        let found = texts(&many);
        assert_eq!(found.len(), MAX_TEXT_REFERENCES);
        assert_eq!(found.first(), Some(&key("HW-1", None)));
        assert_eq!(found.last(), Some(&key("HW-50", None)));
    }

    #[derive(Default)]
    struct Room {
        tasks: BTreeMap<String, (String, TaskFacts)>,
        decisions: BTreeMap<String, String>,
        messages: BTreeMap<String, String>,
        assets: BTreeSet<String>,
    }

    impl Room {
        fn task(&mut self, id: &str, key: &str, latest: u32, approved: Option<u32>) {
            let facts = TaskFacts {
                id: id.into(),
                submission_no: latest,
                approved_submission_no: approved,
            };
            self.tasks.insert(id.into(), (key.into(), facts));
        }
    }

    impl Lookup for Room {
        fn task_by_id(&self, id: &str) -> Option<TaskFacts> {
            self.tasks.get(id).map(|(_, f)| f.clone())
        }
        fn task_by_key(&self, key: &str) -> Option<TaskFacts> {
            self.tasks
                .values()
                .find(|(k, _)| k == key)
                .map(|(_, f)| f.clone())
        }
        fn decision_id(&self, id_or_key: &str) -> Option<String> {
            self.decisions
                .iter()
                .find(|(id, k)| *id == id_or_key || *k == id_or_key)
                .map(|(id, _)| id.clone())
        }
        fn message_task(&self, message_id: &str) -> Option<String> {
            self.messages.get(message_id).cloned()
        }
        fn is_input_asset(&self, object_id: &str) -> bool {
            self.assets.contains(object_id)
        }
    }

    fn hw_room() -> Room {
        let mut room = Room::default();
        room.task("tsk_23", "HW-23", 0, None);
        room.task("tsk_24", "HW-24", 2, Some(1));
        room.task("tsk_22", "HW-22", 3, Some(3));
        room.task("tsk_9", "HW-9", 1, None);
        room.decisions.insert("dec_3".into(), "ADR-0003".into());
        room.decisions.insert("dec_7".into(), "ADR-0007".into());
        room.messages.insert("msg_1".into(), "tsk_24".into());
        room.assets.insert("obj_ddl".into());
        room.assets.insert("obj_brief".into());
        room
    }

    fn active_task() -> TaskFacts {
        TaskFacts {
            id: "tsk_23".into(),
            submission_no: 0,
            approved_submission_no: None,
        }
    }

    fn refs(found: &[Candidate]) -> Vec<(String, &'static str)> {
        found
            .iter()
            .map(|c| (c.reference.render(), c.source.name()))
            .collect()
    }

    #[test]
    fn the_scope_is_one_hop_in_decision_one_s_order() {
        let room = hw_room();
        let active = active_task();
        let links = Links {
            dependencies: vec!["tsk_24".into(), "tsk_gone".into()],
            follow_up_of: Some("tsk_22".into()),
            decisions: vec!["dec_3".into()],
            assets: vec!["obj_ddl".into()],
            design_refs: vec!["drv_1".into()],
        };
        let text = texts(&format!(
            "Implement HW-24 submission 2 with ADR-0003, /w/{ROOM}/files/obj_brief, /w/{ROOM}/files/obj_unknown, \
             /w/{ROOM}/tasks/HW-24#message-msg_1, /w/{ROOM}/tasks/HW-9#message-msg_1, HW-9 and HW-404."
        ));
        let found = candidates(&active, &links, &text, &room);
        assert_eq!(
            refs(&found),
            vec![
                ("task:tsk_23".into(), "task"),
                ("thread".into(), "thread"),
                ("brief".into(), "brief"),
                ("task:tsk_24".into(), "dependency"),
                // The text names submission 2, so it's selected over the approved one.
                ("submission:tsk_24:2".into(), "submission"),
                ("task:tsk_22".into(), "follow_up"),
                ("submission:tsk_22:3".into(), "submission"),
                ("decision:dec_3".into(), "decision_link"),
                ("file:obj_ddl".into(), "asset_link"),
                ("design:drv_1".into(), "design_ref"),
                ("file:obj_brief".into(), "text"),
                // The message is on HW-24, so only the link naming HW-24 brings it.
                ("message:msg_1".into(), "text"),
                ("task:tsk_9".into(), "text"),
            ]
        );
    }

    #[test]
    fn a_selected_submission_is_named_approved_or_none() {
        let room = hw_room();
        let active = active_task();
        let links = Links {
            dependencies: vec!["tsk_24".into(), "tsk_9".into()],
            ..Links::default()
        };
        let found = candidates(&active, &links, &[], &room);
        let names: Vec<String> = found.iter().map(|c| c.reference.render()).collect();
        assert!(names.contains(&"submission:tsk_24:1".to_string()));
        assert!(!names.iter().any(|n| n.starts_with("submission:tsk_9")));
        // A submission that doesn't exist yet is never selected, by text or by a stale approval.
        let found = candidates(&active, &links, &texts("HW-24 submission 5"), &room);
        let names: Vec<String> = found.iter().map(|c| c.reference.render()).collect();
        assert!(names.contains(&"submission:tsk_24:1".to_string()));
        assert!(!names.contains(&"submission:tsk_24:5".to_string()));
        let mut stale = hw_room();
        stale.task("tsk_24", "HW-24", 1, Some(2));
        let found = candidates(&active, &links, &[], &stale);
        assert!(!found
            .iter()
            .any(|c| matches!(c.reference, Ref::Submission(..))));
    }

    #[test]
    fn a_text_named_task_brings_only_the_submission_it_names() {
        let room = hw_room();
        let active = active_task();
        let found = candidates(&active, &Links::default(), &texts("HW-24"), &room);
        assert!(!found
            .iter()
            .any(|c| matches!(c.reference, Ref::Submission(..))));
        let found = candidates(
            &active,
            &Links::default(),
            &texts("HW-24 submission 2"),
            &room,
        );
        assert_eq!(
            refs(&found).into_iter().skip(3).collect::<Vec<_>>(),
            vec![
                ("task:tsk_24".to_string(), "text"),
                ("submission:tsk_24:2".to_string(), "text")
            ]
        );
    }

    #[test]
    fn a_reference_keeps_its_first_source_and_appears_once() {
        let room = hw_room();
        let active = active_task();
        let links = Links {
            decisions: vec!["dec_3".into()],
            assets: vec!["obj_ddl".into()],
            ..Links::default()
        };
        let found = candidates(
            &active,
            &links,
            &texts(&format!("HW-23 ADR-0003 /w/{ROOM}/files/obj_ddl dec_3")),
            &room,
        );
        assert_eq!(
            refs(&found),
            vec![
                ("task:tsk_23".into(), "task"),
                ("thread".into(), "thread"),
                ("brief".into(), "brief"),
                ("decision:dec_3".into(), "decision_link"),
                ("file:obj_ddl".into(), "asset_link"),
            ]
        );
    }

    #[test]
    fn a_key_naming_both_a_task_and_a_decision_names_each() {
        let mut room = hw_room();
        room.task("tsk_adr", "ADR-1000", 0, None);
        room.decisions.insert("dec_1000".into(), "ADR-1000".into());
        let active = active_task();
        let found = candidates(&active, &Links::default(), &texts("ADR-1000"), &room);
        assert_eq!(
            refs(&found).into_iter().skip(3).collect::<Vec<_>>(),
            vec![
                ("task:tsk_adr".to_string(), "text"),
                ("decision:dec_1000".to_string(), "text")
            ]
        );
    }

    #[test]
    fn listing_caps_at_one_hundred() {
        let (shown, complete) = cap_listing((0..100).collect::<Vec<_>>());
        assert_eq!((shown.len(), complete), (100, true));
        let (shown, complete) = cap_listing((0..101).collect::<Vec<_>>());
        assert_eq!(
            (shown.len(), complete, shown.last()),
            (100, false, Some(&99))
        );
    }

    #[test]
    fn refusal_codes_and_statuses() {
        let all = [
            (ReadRefusal::NotFound, "reference_not_found", 404),
            (ReadRefusal::FileRemoved, "file_removed", 410),
            (ReadRefusal::FileNotAvailable, "file_not_available", 409),
            (ReadRefusal::NotText, "reference_not_text", 415),
            (ReadRefusal::TooLarge, "reference_too_large", 413),
            (ReadRefusal::Changed, "reference_changed", 409),
            (ReadRefusal::BadPage, "invalid_argument", 400),
        ];
        for (refusal, code, status) in all {
            assert_eq!((refusal.code(), refusal.status()), (code, status));
        }
    }

    #[test]
    fn only_text_media_types_are_served() {
        for t in [
            "text/plain",
            "text/markdown; charset=utf-8",
            "TEXT/CSV",
            "application/json",
            "application/xml",
            "application/yaml",
            "application/sql",
            "application/x-sql",
            "Application/JSON ; x=y",
        ] {
            assert!(is_text_media_type(t), "{t}");
        }
        for t in [
            "",
            "text",
            "text/",
            "image/png",
            "application/pdf",
            "application/zip",
            "application/octet-stream",
            "application/jsonx",
            "application/vnd.ms-excel",
            "application/x-sh",
        ] {
            assert!(!is_text_media_type(t), "{t}");
        }
    }

    #[test]
    fn a_file_is_checked_removed_then_available_then_text_then_size() {
        assert_eq!(
            check_file(ObjectState::Removed, 10, "image/png"),
            Err(ReadRefusal::FileRemoved)
        );
        for state in [
            ObjectState::Uploading,
            ObjectState::Scanning,
            ObjectState::Blocked,
            ObjectState::Failed,
        ] {
            assert_eq!(
                check_file(state, 10, "text/plain"),
                Err(ReadRefusal::FileNotAvailable)
            );
        }
        assert_eq!(
            check_file(ObjectState::Ready, 10, "application/pdf"),
            Err(ReadRefusal::NotText)
        );
        assert_eq!(
            check_file(ObjectState::Ready, MAX_FILE_BYTES + 1, "text/plain"),
            Err(ReadRefusal::TooLarge)
        );
        assert_eq!(
            check_file(ObjectState::Ready, MAX_FILE_BYTES, "text/plain"),
            Ok(())
        );
    }

    fn sha(bytes: &[u8]) -> String {
        Sha256::digest(bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    }

    #[test]
    fn bytes_must_hash_to_the_stored_sha_and_be_text() {
        let ddl = b"CREATE TABLE todo (id TEXT PRIMARY KEY);\n";
        assert_eq!(
            checked_text(ddl, &sha(ddl)),
            Ok("CREATE TABLE todo (id TEXT PRIMARY KEY);\n")
        );
        assert_eq!(
            checked_text(ddl, &sha(ddl).to_ascii_uppercase()),
            Ok("CREATE TABLE todo (id TEXT PRIMARY KEY);\n")
        );
        assert_eq!(
            checked_text(b"CREATE TABLE evil;", &sha(ddl)),
            Err(ReadRefusal::Changed)
        );
        let nul = b"a\0b";
        assert_eq!(checked_text(nul, &sha(nul)), Err(ReadRefusal::NotText));
        let latin1 = b"caf\xe9";
        assert_eq!(
            checked_text(latin1, &sha(latin1)),
            Err(ReadRefusal::NotText)
        );
        let big = vec![b'a'; MAX_FILE_BYTES as usize + 1];
        assert_eq!(checked_text(&big, &sha(&big)), Err(ReadRefusal::TooLarge));
    }

    #[test]
    fn page_tokens_round_trip_and_refuse_anything_else() {
        for page in [
            Page::Offset(0),
            Page::Offset(32768),
            Page::After("msg_1".into()),
        ] {
            assert_eq!(Page::parse(&page.render()), Ok(page));
        }
        for raw in [
            "",
            "o",
            "o01",
            "o-1",
            "ox",
            "m",
            "m..",
            "x1",
            "o1.5",
            "m msg",
            "o99999999999999999999999",
        ] {
            assert_eq!(Page::parse(raw), Err(ReadRefusal::BadPage), "{raw:?}");
        }
        assert_eq!(Page::parse(&"m".repeat(201)), Err(ReadRefusal::BadPage));
    }

    #[test]
    fn file_pages_are_at_most_32_kib_cut_on_a_character_boundary() {
        /// Every page of `text`, read as a caller would, following `next` from the start.
        fn pages(text: &str) -> Vec<usize> {
            let mut sizes = Vec::new();
            let mut offset = Some(0);
            while let Some(at) = offset {
                match file_page(text, at) {
                    Ok((page, more)) => {
                        sizes.push(page.len());
                        offset = more;
                    }
                    Err(refusal) => return vec![refusal.status() as usize],
                }
            }
            sizes
        }
        // Two-byte characters fill a page exactly.
        let text = "é".repeat(FILE_PAGE_BYTES);
        assert_eq!(pages(&text), vec![FILE_PAGE_BYTES, FILE_PAGE_BYTES]);
        // Three-byte characters don't divide 32 KiB, so each page ends early on a boundary, and the pages cover the text.
        let text = "€".repeat(20_000);
        let sizes = pages(&text);
        let full = FILE_PAGE_BYTES - FILE_PAGE_BYTES % 3;
        assert_eq!(sizes.first(), Some(&full));
        assert!(sizes.iter().all(|n| *n <= FILE_PAGE_BYTES && n % 3 == 0));
        assert_eq!(sizes.iter().sum::<usize>(), text.len());
        assert_eq!(file_page("short", 0), Ok(("short", None)));
        assert_eq!(file_page("", 0), Ok(("", None)));
        assert_eq!(file_page("é", 1), Err(ReadRefusal::BadPage));
        assert_eq!(file_page("ab", 3), Err(ReadRefusal::BadPage));
    }

    #[test]
    fn l2_a_submitted_file_is_in_scope_only_through_its_own_submission() {
        let scope = vec![
            Ref::Task("tsk_24".into()),
            Ref::Submission("tsk_24".into(), 1),
            Ref::File("obj_ddl".into()),
        ];
        let of = |task: &str, n: u32| FileOrigin::Submitted {
            task_id: task.into(),
            submission_no: n,
        };
        assert!(file_in_scope("obj_sub1", &of("tsk_24", 1), &scope));
        // Another submission of the same task, another task's, or one not in scope: out.
        assert!(!file_in_scope("obj_sub2", &of("tsk_24", 2), &scope));
        assert!(!file_in_scope("obj_x", &of("tsk_9", 1), &scope));
        // A submitted file never rides on a ref to itself, even if one were in scope.
        assert!(!file_in_scope("obj_ddl", &of("tsk_9", 1), &scope));
        // An input asset must be in scope itself.
        assert!(file_in_scope("obj_ddl", &FileOrigin::Input, &scope));
        assert!(!file_in_scope("obj_brief", &FileOrigin::Input, &scope));
        assert!(!file_in_scope("obj_sub1", &FileOrigin::Input, &scope));
    }
}
