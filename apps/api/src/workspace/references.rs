//! Runner reference reads (issue 1029, `docs/spec/RUNNER-REFERENCES.md`, rollout step 4; the architect's ruling 86 and its
//! addenda): `listTaskReferences` and `readTaskReference`, two queries a running task's accepted assignee agent calls to read
//! exactly what its task references, at the version it references, and nothing else in the room.
//!
//! On every call, from current state, and with nothing stored or cached:
//!
//! 1. `podster_policy::references::authorize_reference_call`: only the task's accepted assignee, an agent, with the task
//!    `accepted`. People keep the existing reads.
//! 2. The room's protective count ([`count_read`]): at most `RATE_READS` calls, listings and reads on one budget, per agent
//!    per room in `RATE_WINDOW_MS`, in this Durable Object's memory. It is not authority, so it is kept nowhere durable.
//! 3. The scope: `podster_core::references::candidates` from the task's structured links and the Podster links in its current
//!    prompt inputs (parsed with `APP_URL` as the web origin), resolved through [`RoomLookup`] in this room only; then
//!    `podster_policy::references::readable` for every reader: the agent, the task's named reviewer, its requester and every
//!    author of every prompt input, each as the room holds them now. An author the room has no record of reads nothing.
//! 4. A read finds its `ref` in that scope (a submitted file only through `file_in_scope`), and answers the least-trusted
//!    projection: a decision names actors only if every reader may be told them, and lists only the linked tasks every
//!    reader sees. Anything out of scope, unknown or unreadable answers `reference_not_found`, the same way.
//! 5. Every answer is capped at [`MAX_ANSWER_BYTES`] once escaped as JSON. A file or a thread pages shorter to fit, which
//!    loses nothing, and a message too large alone is a placeholder; anything else that wouldn't fit, such as a decision, is
//!    refused `reference_too_large`, never cut (ruling 86's addendum, L3).
//!
//! Agent content (titles, bodies, names, labels) is data in the answer only. Nothing here logs: the request log already
//! carries the route's IDs and status.
use super::*;
use podster_core::files::ObjectState;
use podster_core::references::{
    candidates, cap_listing, check_file, checked_text, file_in_scope, file_page, parse_text,
    Candidate, FileOrigin, Kind, Links, Lookup, Page, ReadRefusal, Ref, Source, TaskFacts,
    MESSAGES_PER_PAGE, RATE_READS, RATE_WINDOW_MS,
};
use podster_core::write_budget::{admit_write, retry_after_seconds, StoredCount, WriteCap};
use podster_policy::references::{
    authorize_reference_call, projection, readable, shows_linked_task, Readers, Target,
};
use std::collections::HashMap;

/// The most bytes a read's answer may take once serialized as JSON, so that Runner's frame and wrapper still fit its 64 KiB
/// tool limit (`MAX_TOOL_OUTPUT_BYTES`). **Proposed**, as the spec's other caps are.
pub(super) const MAX_ANSWER_BYTES: usize = 60 * 1024;

thread_local! {
    /// Reads counted per room and agent: the start of the window and the reads in it. Memory only (decision 8).
    static READS: RefCell<HashMap<(String, String), (i64, u32)>> = RefCell::new(HashMap::new());
}

/// Counts one read by `agent` in `room` at `now`, or answers when the window frees up if it's full. Fixed windows, from
/// `podster_core::write_budget`'s arithmetic. Windows long past are dropped as it goes, so the map stays small.
fn count_read(room: &str, agent: &str, now: i64) -> Result<(), i64> {
    let Some(cap) = WriteCap::new(RATE_READS, RATE_WINDOW_MS) else {
        return Err(RATE_WINDOW_MS);
    };
    READS.with(|reads| {
        let mut reads = reads.borrow_mut();
        reads.retain(|_, (start, _)| start.saturating_add(2 * RATE_WINDOW_MS) > now);
        let key = (room.to_string(), agent.to_string());
        let stored = match reads.get(&key) {
            None => StoredCount::Nothing,
            Some((window_start_ms, writes)) => StoredCount::Counted {
                window_start_ms: *window_start_ms,
                writes: *writes,
            },
        };
        match admit_write(cap, stored, now) {
            Ok(admitted) => {
                reads.insert(key, (admitted.window_start_ms, admitted.writes));
                Ok(())
            }
            Err(podster_core::write_budget::BudgetRefusal::Spent { retry_after_ms }) => {
                Err(retry_after_ms)
            }
            Err(podster_core::write_budget::BudgetRefusal::Unknown) => Err(RATE_WINDOW_MS),
        }
    })
}

/// Counts one call, a listing or a read, against the agent's one budget in this room (the security review of PR 1058),
/// after the call was authorized, and answers the time it was counted at. Past the budget it's `rate_limited`.
fn counted(sql: &SqlStorage, who: &Participant) -> R<i64> {
    let now = now_ms();
    // Test builds only: `test_clock` and this line don't exist without the `failpoints` feature.
    #[cfg(feature = "failpoints")]
    let now = crate::test_clock::references_now(sql)
        .ok()
        .flatten()
        .unwrap_or(now);
    count_read(&objects::room_id(sql)?, &who.caller.id, now).map_err(|wait_ms| {
        ApiError::api(429, "rate_limited").retry_after(retry_after_seconds(wait_ms))
    })?;
    Ok(now)
}

fn refused(refusal: ReadRefusal) -> ApiError {
    ApiError::api(refusal.status(), refusal.code())
}

fn not_found() -> ApiError {
    refused(ReadRefusal::NotFound)
}

/// What a read answers past [`MAX_ANSWER_BYTES`]: refused, never cut.
fn too_large() -> ApiError {
    refused(ReadRefusal::TooLarge)
}

fn task_facts(task: &Task) -> TaskFacts {
    TaskFacts {
        id: task.id.clone(),
        submission_no: task.submission_no,
        approved_submission_no: task.approved_submission_no,
    }
}

/// The room's current state as `podster_core::references` asks for it, in this room only. A row that can't be read answers
/// `None` or `false`, so a failure drops a candidate rather than adding one.
struct RoomLookup<'a> {
    sql: &'a SqlStorage,
    prefix: Option<String>,
}

impl Lookup for RoomLookup<'_> {
    fn task_by_id(&self, id: &str) -> Option<TaskFacts> {
        load_task(self.sql, id)
            .ok()
            .flatten()
            .map(|t| task_facts(&t))
    }

    fn task_by_key(&self, key: &str) -> Option<TaskFacts> {
        let (prefix, number) = key.split_once('-')?;
        if Some(prefix) != self.prefix.as_deref() {
            return None;
        }
        let number: i64 = number.parse().ok()?;
        let found = rows(
            self.sql,
            "SELECT task_id FROM task_key WHERE number = ?",
            vec![number.into()],
        )
        .ok()?;
        let id = found.first().and_then(|r| text(&r["task_id"]))?;
        self.task_by_id(&id)
    }

    fn decision_id(&self, id_or_key: &str) -> Option<String> {
        decisions::id_of(self.sql, id_or_key).ok().flatten()
    }

    fn message_task(&self, message_id: &str) -> Option<String> {
        rows(
            self.sql,
            "SELECT task_id FROM message WHERE id = ?",
            vec![message_id.into()],
        )
        .ok()?
        .first()
        .and_then(|r| text(&r["task_id"]))
    }

    fn is_input_asset(&self, object_id: &str) -> bool {
        input_asset_row(self.sql, object_id)
            .ok()
            .flatten()
            .is_some()
    }
}

/// An input asset's row: a stored object with no task it was uploaded for, and not an idea's file or a test report's
/// evidence, whose readers are the idea's or the report's (they follow their own rules and aren't references).
fn input_asset_row(sql: &SqlStorage, object_id: &str) -> R<Option<Value>> {
    let Some(row) = stored_row(sql, object_id)? else {
        return Ok(None);
    };
    if !row["for_task"].is_null()
        || ideas::idea_of_file(sql, object_id)?.is_some()
        || super::testing::evidence_of_file(sql, object_id)?.is_some()
    {
        return Ok(None);
    }
    Ok(Some(row))
}

fn stored_row(sql: &SqlStorage, object_id: &str) -> R<Option<Value>> {
    Ok(rows(
        sql,
        "SELECT id, name, size, sha256, media_type, state, object_key, uploaded_by, for_task FROM stored_object WHERE id = ?",
        vec![object_id.into()],
    )?
    .into_iter()
    .next())
}

/// Someone the room has no record of, such as an author whose words it never recorded: they read nothing.
fn nobody() -> Caller {
    Caller {
        id: String::new(),
        kind: PrincipalKind::Person,
        role: Role::None,
        scopes: Scopes::GUEST,
    }
}

/// One running task's call: the task, the readers whose least trust decides, and what its text names.
struct Run<'a> {
    sql: &'a SqlStorage,
    who: &'a Participant,
    active: Task,
    reviewer: Caller,
    others: Vec<Caller>,
    texts: Vec<String>,
}

impl<'a> Run<'a> {
    /// Authorizes the call (`authorize_reference_call`) and reads the readers from current state. A task the room doesn't
    /// hold answers as policy would for a hidden one: `not_allowed` to a person, `task_not_found` to an agent.
    fn start(sql: &'a SqlStorage, who: &'a Participant, task_id: &str) -> R<Run<'a>> {
        let Some(active) = load_task(sql, task_id)? else {
            return Err(if who.caller.kind == PrincipalKind::Agent {
                ApiError::task_not_found()
            } else {
                ApiError::not_allowed()
            });
        };
        authorize_reference_call(&who.caller, &active)
            .map_err(|refusal| ApiError::api(refusal.status(), refusal.code()))?;
        // A departed reviewer is `Role::None` (ruling 86's addendum 2), which `caller_now` gives.
        let reviewer = caller_now(sql, &active.reviewer)?;
        let inputs = provenance::prompt_inputs(sql, &active)?;
        let mut others = vec![caller_now(sql, &active.requester)?];
        for author in &inputs.authors {
            others.push(caller_now(sql, author)?);
        }
        if inputs.unknown_author {
            others.push(nobody());
        }
        Ok(Run {
            sql,
            who,
            active,
            reviewer,
            others,
            texts: inputs.texts,
        })
    }

    fn readers(&self) -> Readers<'_> {
        Readers {
            agent: &self.who.caller,
            reviewer: &self.reviewer,
            others: &self.others,
        }
    }

    /// Every reference in scope now, in decision 1's order, each with why it's there: core's candidates, kept only where
    /// every reader may read them.
    fn scope(&self, web_origin: Option<&str>, design_on: bool) -> R<Vec<Candidate>> {
        let sql = self.sql;
        let id = self.active.id.as_str();
        let ids = |query: &str| -> R<Vec<String>> {
            Ok(rows(sql, query, vec![id.into()])?
                .iter()
                .filter_map(|r| text(&r["id"]))
                .collect())
        };
        let decisions_naming: Vec<String> = rows(
            sql,
            "SELECT id, task_ids_json FROM decision ORDER BY category, number",
            vec![],
        )?
        .iter()
        .filter(|r| {
            r["task_ids_json"]
                .as_str()
                .and_then(|t| serde_json::from_str::<Vec<String>>(t).ok())
                .is_some_and(|tasks| tasks.iter().any(|t| t == id))
        })
        .filter_map(|r| text(&r["id"]))
        .collect();
        let links = Links {
            dependencies: ids("SELECT predecessor_id AS id FROM task_dependency WHERE successor_id = ? ORDER BY created_at, predecessor_id")?,
            follow_up_of: self.active.follow_up_of.clone(),
            decisions: decisions_naming,
            assets: ids("SELECT object_id AS id FROM asset_link WHERE task_id = ? ORDER BY linked_at, object_id")?,
            // A task's design references are read only while `DESIGN_DEMOS` is on, as in its task read.
            design_refs: if design_on {
                ids("SELECT revision_id AS id FROM task_design_ref WHERE task_id = ? ORDER BY linked_at, revision_id")?
            } else {
                Vec::new()
            },
        };
        let room = objects::room_id(sql)?;
        let texts: Vec<&str> = self.texts.iter().map(String::as_str).collect();
        let text = parse_text(&texts, &room, web_origin);
        let lookup = RoomLookup {
            sql,
            prefix: crate::task_keys::prefix(sql)?,
        };
        let mut kept = Vec::new();
        for candidate in candidates(&task_facts(&self.active), &links, &text, &lookup) {
            if self.allowed(&candidate.reference, design_on)? {
                kept.push(candidate);
            }
        }
        Ok(kept)
    }

    /// Whether every reader may read a candidate now (`podster_policy::references::readable`). A submitted file isn't a
    /// candidate: it's reached through its submission ([`Run::file_reachable`]).
    fn allowed(&self, reference: &Ref, design_on: bool) -> R<bool> {
        let sql = self.sql;
        let readers = self.readers();
        let active = &self.active;
        Ok(match reference {
            Ref::Thread | Ref::Brief => readable(readers, active, Target::Own),
            Ref::Task(id) if *id == active.id => readable(readers, active, Target::Own),
            Ref::Task(id) => match load_task(sql, id)? {
                Some(task) => readable(readers, active, Target::Task(&task)),
                None => false,
            },
            Ref::Submission(id, n) => match (load_task(sql, id)?, submitter(sql, id, *n)?) {
                (Some(task), Some(by)) => readable(
                    readers,
                    active,
                    Target::Submission {
                        task: &task,
                        submitted_by: &by,
                    },
                ),
                _ => false,
            },
            Ref::Message(m) => match message_row(sql, m)?
                .and_then(|row| text(&row["task_id"]))
                .map(|task| load_task(sql, &task))
                .transpose()?
                .flatten()
            {
                Some(task) => readable(readers, active, Target::Message { task: &task }),
                None => false,
            },
            Ref::Decision(d) => {
                decisions::reference_entry(sql, d)?.is_some()
                    && readable(readers, active, Target::Decision)
            }
            Ref::File(o) => {
                if input_asset_row(sql, o)?.is_none() {
                    return Ok(false);
                }
                let linked = asset_links::linked_tasks(sql, o)?;
                let refs: Vec<&Task> = linked.iter().collect();
                readable(
                    readers,
                    active,
                    Target::InputFile {
                        linked_tasks: &refs,
                        linked_to_active: linked.iter().any(|t| t.id == active.id),
                    },
                )
            }
            Ref::Design(r) => {
                design_on
                    && match design_row(sql, &active.id, r)? {
                        None => false,
                        Some(row) => {
                            // A draft's design task is named by the reference, so every reader must see that task too.
                            let source_seen = match text(&row["task_id"]) {
                                None => true,
                                Some(source) => load_task(sql, &source)?
                                    .is_some_and(|task| shows_linked_task(readers, &task)),
                            };
                            source_seen && readable(readers, active, Target::Design)
                        }
                    }
            }
        })
    }

    /// Whether a file of a submission is reachable now: its submission is in `scope` (`file_in_scope`), and every reader may
    /// read the file itself (`Target::SubmittedFile`). The stored row, and where it came from, are the room's.
    fn file_reachable(&self, row: &Value, scope: &[Ref]) -> R<bool> {
        let object_id = row["id"].as_str().unwrap_or_default();
        let Some(task_id) = row["for_task"].as_str() else {
            return Ok(file_in_scope(object_id, &FileOrigin::Input, scope));
        };
        // One object may be in several submissions of its task: it's reachable through any of them that's in scope.
        let in_scope = rows(
            self.sql,
            "SELECT submission_no FROM submission_file WHERE object_id = ? AND task_id = ? ORDER BY submission_no",
            vec![object_id.into(), task_id.into()],
        )?
        .iter()
        .any(|found| {
            let origin = FileOrigin::Submitted {
                task_id: task_id.to_string(),
                submission_no: u32::try_from(int(&found["submission_no"])).unwrap_or(0),
            };
            file_in_scope(object_id, &origin, scope)
        });
        if !in_scope {
            return Ok(false);
        }
        let Some(task) = load_task(self.sql, task_id)? else {
            return Ok(false);
        };
        Ok(readable(
            self.readers(),
            &self.active,
            Target::SubmittedFile {
                task: &task,
                uploaded_by: row["uploaded_by"].as_str().unwrap_or_default(),
            },
        ))
    }
}

fn submitter(sql: &SqlStorage, task: &str, n: u32) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT submitted_by FROM submission WHERE task_id = ? AND submission_no = ?",
        vec![task.into(), i64::from(n).into()],
    )?
    .first()
    .and_then(|r| text(&r["submitted_by"])))
}

fn message_row(sql: &SqlStorage, id: &str) -> R<Option<Value>> {
    Ok(rows(
        sql,
        "SELECT seq, id, task_id, sender_id, sender_org, body, created_at FROM message WHERE id = ?",
        vec![id.into()],
    )?
    .into_iter()
    .next())
}

/// A design reference of the active task: the revision it names, with its commit and the design task a draft came from.
fn design_row(sql: &SqlStorage, task_id: &str, revision: &str) -> R<Option<Value>> {
    Ok(rows(
        sql,
        "SELECT r.id, r.commit_sha, r.task_id FROM task_design_ref d JOIN demo_revision r ON r.id = d.revision_id WHERE d.task_id = ? AND d.revision_id = ?",
        vec![task_id.into(), revision.into()],
    )?
    .into_iter()
    .next())
}

/// A message as `listMessages` gives it, to the agent: `external` is against the agent's organization.
fn message_json(row: &Value, reader_org: &str) -> Value {
    json!({
        "id": row["id"], "from": { "id": row["sender_id"], "org": row["sender_org"] },
        "external": row["sender_org"].as_str() != Some(reader_org), "created_at": row["created_at"], "body": row["body"],
    })
}

fn serialized_len(value: &Value) -> usize {
    serde_json::to_string(value).map_or(usize::MAX, |s| s.len())
}

/// A ref from the path: its one segment, percent-decoded. Anything that doesn't decode is no ref.
fn decode_segment(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = raw.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

impl Workspace {
    /// `APP_URL`, the deployment's web origin, which a text link must name to count (decision 1, item 8).
    fn web_origin(&self) -> Option<String> {
        self.env.var("APP_URL").ok().map(|v| v.to_string())
    }

    /// `listTaskReferences`.
    pub(super) async fn list_task_references(
        &self,
        sql: &SqlStorage,
        who: &Participant,
        task_id: &str,
    ) -> R<Value> {
        let run = Run::start(sql, who, task_id)?;
        counted(sql, who)?;
        let design_on = crate::design_demos::switched_on(&self.env).await;
        let scope = run.scope(self.web_origin().as_deref(), design_on)?;
        let mut entries = Vec::with_capacity(scope.len());
        for candidate in &scope {
            if let Some(entry) = entry(sql, &run, candidate)? {
                entries.push(entry);
            }
        }
        let (mut entries, mut complete) = cap_listing(entries);
        let mut out = json!({
            "task": {
                "ref": Ref::Task(run.active.id.clone()).render(),
                "key": crate::task_keys::of_task(sql, &run.active.id)?,
                "version": run.active.version,
                "status": run.active.status.name(),
            },
            "entries": entries,
            "complete": complete,
        });
        // Past `MAX_ANSWER_BYTES` once escaped, the last entries are left out and `complete` says so, as past
        // `MAX_LISTED`: every entry shown is whole, and none is cut (ruling 86's addendum, L3).
        while serialized_len(&out) > MAX_ANSWER_BYTES && !entries.is_empty() {
            entries.pop();
            complete = false;
            out["entries"] = json!(entries);
            out["complete"] = json!(complete);
        }
        Ok(out)
    }

    /// `readTaskReference`.
    pub(super) async fn read_task_reference(
        &self,
        sql: &SqlStorage,
        who: &Participant,
        task_id: &str,
        raw_ref: &str,
        url: &Url,
    ) -> R<Value> {
        let run = Run::start(sql, who, task_id)?;
        let now = counted(sql, who)?;
        let page = match query_str(url, "page") {
            None => None,
            Some(raw) => Some(Page::parse(&raw).map_err(refused)?),
        };
        let reference = decode_segment(raw_ref)
            .as_deref()
            .and_then(Ref::parse)
            .ok_or_else(not_found)?;
        let design_on = crate::design_demos::switched_on(&self.env).await;
        let scope = run.scope(self.web_origin().as_deref(), design_on)?;
        let refs: Vec<Ref> = scope.iter().map(|c| c.reference.clone()).collect();
        let source = match scope.iter().find(|c| c.reference == reference) {
            Some(candidate) => candidate.source,
            None => match &reference {
                // A submission's file is named by its submission's read, not listed.
                Ref::File(object) => {
                    let row = stored_row(sql, object)?.ok_or_else(not_found)?;
                    if row["for_task"].is_null() || !run.file_reachable(&row, &refs)? {
                        return Err(not_found());
                    }
                    Source::Submission
                }
                _ => return Err(not_found()),
            },
        };
        // Only a file and the thread page; a token anywhere else is one this reference never gave.
        if page.is_some() && !matches!(reference.kind(), Kind::File | Kind::Thread) {
            return Err(refused(ReadRefusal::BadPage));
        }
        let head = json!({
            "ref": reference.render(), "kind": reference.kind().name(), "source": source.name(), "read_at": now,
        });
        let answer = match &reference {
            Ref::File(object) => {
                let offset = match page {
                    None => 0,
                    Some(Page::Offset(n)) => n,
                    Some(Page::After(_)) => return Err(refused(ReadRefusal::BadPage)),
                };
                return self.read_file(sql, head, object, offset).await;
            }
            Ref::Thread => {
                let after = match page {
                    None => None,
                    Some(Page::After(id)) => Some(id),
                    Some(Page::Offset(_)) => return Err(refused(ReadRefusal::BadPage)),
                };
                return thread_page(sql, &run, head, after);
            }
            _ => content(sql, &run, &reference, &refs)?,
        };
        let (content, version) = answer.ok_or_else(not_found)?;
        let mut out = head;
        out["version"] = version;
        out["content"] = content;
        out["next_page"] = Value::Null;
        if serialized_len(&out) > MAX_ANSWER_BYTES {
            return Err(too_large());
        }
        Ok(out)
    }

    /// A file's one page, at its stored object: checked against current state, then its bytes against the stored `sha256`.
    /// A refusal names the object, its hash and size, and never its bytes.
    async fn read_file(
        &self,
        sql: &SqlStorage,
        head: Value,
        object: &str,
        offset: usize,
    ) -> R<Value> {
        let row = stored_row(sql, object)?.ok_or_else(not_found)?;
        let sha256 = row["sha256"].as_str().unwrap_or_default().to_string();
        let size = row["size"].as_u64().unwrap_or(u64::MAX);
        let metadata = json!({ "object_id": object, "sha256": sha256, "size": size });
        let file_refused = |refusal: ReadRefusal| refused(refusal).with_details(metadata.clone());
        // An unknown state counts as not available, so a later state can't be read by being new.
        let state = row["state"]
            .as_str()
            .and_then(ObjectState::from_name)
            .ok_or_else(|| file_refused(ReadRefusal::FileNotAvailable))?;
        check_file(state, size, row["media_type"].as_str().unwrap_or_default())
            .map_err(file_refused)?;
        let key = row["object_key"]
            .as_str()
            .filter(|key| !key.is_empty())
            .ok_or_else(|| file_refused(ReadRefusal::FileNotAvailable))?;
        let bucket = self.env.bucket(crate::objects::BUCKET)?;
        let found = bucket
            .get(key)
            .execute()
            .await
            .map_err(|_| ApiError::api(502, "storage_unavailable"))?;
        let Some(stored) = found else {
            return Err(file_refused(ReadRefusal::FileNotAvailable));
        };
        let bytes = match stored.body() {
            Some(body) => body.bytes().await?,
            None => return Err(ApiError::api(502, "storage_unavailable")),
        };
        let text = checked_text(&bytes, &sha256).map_err(file_refused)?;
        let (page, next) = file_page(text, offset).map_err(refused)?;
        let mut out = head;
        out["version"] = json!({ "object_id": object, "sha256": sha256 });
        out["content"] = json!({
            "name": row["name"], "size": size, "sha256": sha256, "media_type": row["media_type"],
            "total_bytes": text.len(), "text": "",
        });
        out["next_page"] = json!(next.map(|n| Page::Offset(n).render()));
        // The page as core cut it, or shorter so that its escaped answer fits; the next page starts where this one ends.
        // `base` holds the text as `""`; a shortened page also gains a `next_page` token where null was, which
        // `TOKEN_ROOM` covers.
        const TOKEN_ROOM: usize = 32;
        let base = serialized_len(&out) + TOKEN_ROOM;
        let floor = |mut at: usize| {
            while !page.is_char_boundary(at) {
                at -= 1;
            }
            at
        };
        let fits = |len: usize| {
            let escaped = serde_json::to_string(&page[..len]).map_or(usize::MAX, |s| s.len());
            base.saturating_add(escaped).saturating_sub(2) <= MAX_ANSWER_BYTES
        };
        let mut end = page.len();
        if !fits(end) {
            // The longest prefix, on a character boundary, that fits. `low` always fits; `high` is the most that might.
            let (mut low, mut high) = (0usize, end);
            while low < high {
                let mid = (low + high).div_ceil(2);
                if fits(floor(mid)) {
                    low = mid;
                } else {
                    high = mid - 1;
                }
            }
            end = floor(low);
            if end == 0 {
                return Err(too_large());
            }
            out["next_page"] = json!(Page::Offset(offset + end).render());
        }
        out["content"]["text"] = json!(&page[..end]);
        Ok(out)
    }
}

/// One listing entry for a reference in scope: its key and label where it has them (other participants' text, as data),
/// and what versions it. `None` for a record that went between the scope and this read.
fn entry(sql: &SqlStorage, run: &Run<'_>, candidate: &Candidate) -> R<Option<Value>> {
    let reference = &candidate.reference;
    let (key, label, version) = match reference {
        Ref::Task(id) => match load_task(sql, id)? {
            Some(task) => (
                json!(crate::task_keys::of_task(sql, id)?),
                json!(task.title),
                json!({ "task_version": task.version }),
            ),
            None => return Ok(None),
        },
        Ref::Submission(id, n) => match submission_row(sql, id, *n)? {
            Some(row) => (
                Value::Null,
                Value::Null,
                json!({ "submission_no": n, "commit_sha": row["commit_sha"] }),
            ),
            None => return Ok(None),
        },
        Ref::Thread | Ref::Brief => (Value::Null, Value::Null, json!({})),
        Ref::Message(m) => (Value::Null, Value::Null, json!({ "message_id": m })),
        Ref::Decision(d) => match decisions::reference_entry(sql, d)? {
            Some((key, title, version)) => (json!(key), title, version),
            None => return Ok(None),
        },
        Ref::File(o) => match stored_row(sql, o)? {
            Some(row) => (
                Value::Null,
                row["name"].clone(),
                json!({ "object_id": o, "sha256": row["sha256"] }),
            ),
            None => return Ok(None),
        },
        Ref::Design(r) => match design_row(sql, &run.active.id, r)? {
            Some(row) => (
                Value::Null,
                Value::Null,
                json!({ "revision_id": r, "commit_sha": row["commit_sha"] }),
            ),
            None => return Ok(None),
        },
    };
    Ok(Some(json!({
        "ref": reference.render(), "kind": reference.kind().name(), "source": candidate.source.name(),
        "key": key, "label": label, "version": version,
    })))
}

fn submission_row(sql: &SqlStorage, task: &str, n: u32) -> R<Option<Value>> {
    Ok(rows(
        sql,
        "SELECT submission_no, task_version, note, commit_sha, submitted_by FROM submission WHERE task_id = ? AND submission_no = ?",
        vec![task.into(), i64::from(n).into()],
    )?
    .into_iter()
    .next())
}

/// A reference's content and version, in the least-trusted projection, for every kind but a file and the thread, which page.
/// `None` for a record that went between the scope and this read.
fn content(
    sql: &SqlStorage,
    run: &Run<'_>,
    reference: &Ref,
    scope: &[Ref],
) -> R<Option<(Value, Value)>> {
    let readers = run.readers();
    Ok(match reference {
        // The task's own record, as `getTask` holds it: its parties, prompt inputs and state. Its thread, history,
        // submissions' work and pull request aren't part of it: each is its own reference, or out of scope.
        Ref::Task(id) => {
            let Some(task) = load_task(sql, id)? else {
                return Ok(None);
            };
            let selected = scope.iter().find_map(|r| match r {
                Ref::Submission(t, _) if *t == task.id => Some(r.render()),
                _ => None,
            });
            let mut read = task_json_in(sql, &task)?;
            read["selected_submission"] = json!(selected);
            Some((read, json!({ "task_version": task.version })))
        }
        // Every reader may read this submission whole (`readable`), so its note and links show; its files are listed only
        // where every reader may read each one.
        Ref::Submission(id, n) => {
            let (Some(task), Some(row)) = (load_task(sql, id)?, submission_row(sql, id, *n)?)
            else {
                return Ok(None);
            };
            let artifacts: Vec<Value> = rows(
                sql,
                "SELECT uri, label FROM artifact WHERE task_id = ? AND submission_no = ? ORDER BY id",
                vec![id.as_str().into(), i64::from(*n).into()],
            )?
            .iter()
            .map(|a| json!({ "uri": a["uri"], "label": a["label"] }))
            .collect();
            let mut files = Vec::new();
            for file in rows(
                sql,
                "SELECT o.id, o.name, o.size, o.sha256, o.media_type, o.uploaded_by FROM submission_file f JOIN stored_object o ON o.id = f.object_id
                  WHERE f.task_id = ? AND f.submission_no = ? ORDER BY f.created_at, f.object_id",
                vec![id.as_str().into(), i64::from(*n).into()],
            )? {
                let target = Target::SubmittedFile {
                    task: &task,
                    uploaded_by: file["uploaded_by"].as_str().unwrap_or_default(),
                };
                if readable(readers, &run.active, target) {
                    files.push(json!({
                        "ref": Ref::File(file["id"].as_str().unwrap_or_default().to_string()).render(),
                        "name": file["name"], "size": file["size"], "sha256": file["sha256"], "media_type": file["media_type"],
                    }));
                }
            }
            Some((
                json!({
                    "submission_no": n, "task_version": row["task_version"],
                    "approved": task.approved_submission_no == Some(*n),
                    "note": row["note"], "commit_sha": row["commit_sha"], "artifacts": artifacts, "files": files,
                }),
                json!({ "submission_no": n, "commit_sha": row["commit_sha"] }),
            ))
        }
        Ref::Message(m) => message_row(sql, m)?.map(|row| {
            (
                json!({ "messages": [message_json(&row, &run.who.org)] }),
                json!({ "message_id": m }),
            )
        }),
        Ref::Decision(d) => {
            let names = projection(readers, None).names_actors;
            decisions::reference_content(sql, d, names, |task| shows_linked_task(readers, task))?
        }
        Ref::Design(r) => design_row(sql, &run.active.id, r)?.map(|row| {
            (
                json!({ "revision_id": r, "commit_sha": row["commit_sha"], "path": format!("{}/", podster_core::demo::MOCKUP_DIRECTORY) }),
                json!({ "revision_id": r, "commit_sha": row["commit_sha"] }),
            )
        }),
        // The Brief's words, without who last wrote them.
        Ref::Brief => {
            let room = rows(sql, "SELECT name, goal, context FROM workspace", vec![])?;
            let room = room.first().ok_or_else(ApiError::workspace_not_found)?;
            Some((
                json!({ "name": room["name"], "goal": room["goal"], "context": room["context"], "tags": room_tags::read(sql)? }),
                json!({}),
            ))
        }
        Ref::Thread | Ref::File(_) => None,
    })
}

/// One page of the active task's own thread, oldest first: at most `MESSAGES_PER_PAGE` messages, or fewer so that the
/// escaped answer fits. A page token must be a message on this thread (ruling 86's addendum, L4), or it's
/// `invalid_argument`. A message too large to fit even alone is a placeholder, `{ id, too_large: true }`.
fn thread_page(sql: &SqlStorage, run: &Run<'_>, head: Value, after: Option<String>) -> R<Value> {
    let task = run.active.id.as_str();
    // The agent reads its own task's thread as `listMessages` would let it.
    if !task_view(&run.who.caller, &run.active).conversation {
        return Err(not_found());
    }
    let from = match after {
        None => 0,
        Some(id) => match message_row(sql, &id)? {
            Some(row) if row["task_id"].as_str() == Some(task) => int(&row["seq"]),
            _ => return Err(refused(ReadRefusal::BadPage)),
        },
    };
    let found = rows(
        sql,
        "SELECT seq, id, task_id, sender_id, sender_org, body, created_at FROM message WHERE task_id = ? AND seq > ? ORDER BY seq LIMIT ?",
        vec![task.into(), from.into(), (MESSAGES_PER_PAGE as i64 + 1).into()],
    )?;
    let more = found.len() > MESSAGES_PER_PAGE;
    let mut messages: Vec<Value> = found
        .iter()
        .take(MESSAGES_PER_PAGE)
        .map(|row| message_json(row, &run.who.org))
        .collect();
    let mut out = head;
    out["version"] = json!({});
    let mut shortened = false;
    loop {
        let next = (more || shortened)
            .then(|| messages.last().and_then(|m| m["id"].as_str()))
            .flatten()
            .map(|id| Page::After(id.to_string()).render());
        out["content"] = json!({ "messages": messages });
        out["next_page"] = json!(next);
        if serialized_len(&out) <= MAX_ANSWER_BYTES {
            return Ok(out);
        }
        if messages.len() <= 1 {
            // One message too large to fit even alone stands as a placeholder with its ID, never cut, and `next_page`
            // goes on past it, so it can't block the thread (the security review of PR 1058).
            let Some(only) = messages.first() else {
                return Err(too_large());
            };
            if only.get("too_large").is_some() {
                return Err(too_large());
            }
            messages = vec![json!({ "id": only["id"].clone(), "too_large": true })];
            continue;
        }
        messages.pop();
        shortened = true;
    }
}
