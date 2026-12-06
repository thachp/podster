//! A task's provenance for Runner's run policy (M7 step 4; decision 228; the M7 security review's S-29): the requester's
//! organization, the room's visibility, and every author of each prompt input, with their organization, each marked
//! `external` for the reader and `active` while still held here in that organization. Which inputs a command wrote is
//! `podster_core::task_inputs`; who may read this, what counts as external and who is active is `podster_policy::provenance`.
//!
//! Every author is the actor of a command that wrote the input, recorded in that command's transaction. Nothing a client
//! sends names one. Every author and organization pair is kept, so a later writer can't hide an earlier one (the
//! architect's rulings F1 and G3 on #443's reviews). A write over words nobody recorded first adds a lasting unknown author
//! (G1), and a read over such words shows one too: the latest write counts only while the input's words still hash to what
//! it wrote, or for a change request while its event is the task's latest (F2). An input or requester is external to a
//! reader if any author is external, unknown or no longer active (G2). The requester's organization is the one recorded
//! when they took the part (F3).
//!
//! It's a read only: nothing in the room authorizes from it. The texts themselves are never in it, an event or a log.
use super::*;
use podster_core::deliverables::Deliverable;
use podster_core::task_inputs::{
    recordable_author, requester_set, written_with_deliverable, PromptInput,
};
use podster_core::{Decision, EventKind};
use podster_policy::provenance::{
    author_active, input_external, is_external, requester_external, sees_provenance,
};

fn sha256_hex(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

/// The words a deliverable's hash is taken over (issue 977): its labels and its text together, as one input is. The codes
/// hold no line break, so the first one ends them, and a text is never empty, so none and one can't read alike.
fn deliverable_words(deliverable: &Deliverable) -> Option<String> {
    deliverable.is_specified().then(|| {
        format!(
            "{}\n{}",
            deliverable.stored_types(),
            deliverable.text.as_deref().unwrap_or("")
        )
    })
}

/// The words of a text input as `task` and its deliverable hold them. `None` for criteria the task doesn't have, a
/// deliverable that's Not specified, and a change request, whose words are its event's.
fn current_text(task: &Task, deliverable: &Deliverable, input: PromptInput) -> Option<String> {
    match input {
        PromptInput::Title => Some(task.title.clone()),
        PromptInput::Instructions => Some(task.instructions.clone()),
        PromptInput::AcceptanceCriteria => task.acceptance_criteria.clone(),
        PromptInput::Deliverable => deliverable_words(deliverable),
        PromptInput::ChangeRequest => None,
    }
}

/// The task before a command, for [`record`].
pub(super) enum Before<'a> {
    /// The command created the task.
    Created,
    /// The task as it was, with its deliverable when the command read it: only an update does, and only an update may
    /// write one. Another command leaves the deliverable as it was, so its words aren't needed.
    Task(&'a Task, Option<&'a Deliverable>),
}

/// The task's change requests' events, latest first, at most `n`.
fn change_requests(sql: &SqlStorage, task: &str, n: i64) -> R<Vec<String>> {
    Ok(rows(
        sql,
        "SELECT id FROM event WHERE task_id = ? AND type = ? ORDER BY seq DESC LIMIT ?",
        vec![
            task.into(),
            EventKind::TaskChangesRequested.name().into(),
            n.into(),
        ],
    )?
    .iter()
    .filter_map(|r| text(&r["id"]))
    .collect())
}

/// The latest recorded write of an input: its words' hash, or a change request's event.
fn recorded_text(sql: &SqlStorage, task: &str, input: PromptInput) -> R<Option<Value>> {
    Ok(rows(
        sql,
        "SELECT text_sha256, event_id FROM task_input_text WHERE task_id = ? AND input = ?",
        vec![task.into(), input.name().into()],
    )?
    .into_iter()
    .next())
}

/// Adds the lasting unknown author to an input, once (G1).
fn add_unknown(sql: &SqlStorage, task: &str, input: PromptInput, now: i64) -> R<()> {
    exec(sql, "INSERT OR IGNORE INTO task_input_author (task_id, input, author_id, author_org, unknown, first_written_at, written_at) VALUES (?, ?, '', '', 1, ?, ?)",
        vec![task.into(), input.name().into(), now.into(), now.into()])
}

/// Records `actor` as an author of each input `decision` wrote, and the requester's organization when the decision made
/// someone requester. `before` is the task as it was, or [`Before::Created`]. `deliverable` is the deliverable the command
/// stored: a created task's, or an update's when it changed, and `None` when it stored none. Runs in the command's
/// transaction, after `record_decision`, so a change request names its own event. A write over words whose author isn't
/// recorded first adds the lasting unknown author, so a recorded edit can't wash out an unrecorded change (G1). An author
/// the room can't record refuses the command before anything here is written, and the whole command with it.
pub(super) fn record(
    sql: &SqlStorage,
    before: Before<'_>,
    decision: &Decision,
    deliverable: Option<&Deliverable>,
    actor: &str,
    now: i64,
) -> R<()> {
    let task = &decision.task;
    let none = Deliverable::default();
    let (before, before_deliverable) = match before {
        Before::Created => (None, &none),
        Before::Task(task, held) => (Some(task), held.unwrap_or(&none)),
    };
    // A deliverable is written when the command stored one that's specified: one cleared has no words left to author.
    let wrote_deliverable = deliverable.is_some_and(Deliverable::is_specified);
    let after_deliverable = deliverable.unwrap_or(before_deliverable);
    let inputs = written_with_deliverable(before, decision, wrote_deliverable);
    let requester = requester_set(before, decision);
    if inputs.is_empty() && !requester {
        return Ok(());
    }
    let org = store::principal_org(sql, actor)?.filter(|o| !o.is_empty());
    let requester_org = if requester {
        store::principal_org(sql, &task.requester)?.filter(|o| !o.is_empty())
    } else {
        None
    };
    if (!inputs.is_empty() && !recordable_author(actor, org.as_deref()))
        || (requester && !recordable_author(&task.requester, requester_org.as_deref()))
    {
        return Err(ApiError::invalid_argument());
    }
    for input in inputs {
        let recorded = recorded_text(sql, &task.id, input)?;
        let (hash, event) = match input {
            PromptInput::ChangeRequest => {
                let events = change_requests(sql, &task.id, 2)?;
                let id = events
                    .first()
                    .cloned()
                    .ok_or_else(|| ApiError::internal("change request without its event"))?;
                // The request before this one, if any, must be the one recorded.
                if let Some(prior) = events.get(1) {
                    if recorded.as_ref().and_then(|r| r["event_id"].as_str()) != Some(prior) {
                        add_unknown(sql, &task.id, input, now)?;
                    }
                }
                (None, Some(id))
            }
            _ => {
                // The words before this write, if the task had any, must be the ones recorded.
                if let Some(prior) = before.and_then(|b| current_text(b, before_deliverable, input))
                {
                    let hash = sha256_hex(&prior);
                    if recorded.as_ref().and_then(|r| r["text_sha256"].as_str())
                        != Some(hash.as_str())
                    {
                        add_unknown(sql, &task.id, input, now)?;
                    }
                }
                (
                    current_text(task, after_deliverable, input).map(|w| sha256_hex(&w)),
                    None,
                )
            }
        };
        exec(sql, "INSERT INTO task_input_author (task_id, input, author_id, author_org, first_written_at, written_at) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT (task_id, input, author_id, author_org) DO UPDATE SET written_at = excluded.written_at", vec![
            task.id.as_str().into(), input.name().into(), actor.into(), org.as_deref().unwrap_or("").into(), now.into(), now.into(),
        ])?;
        exec(sql, "INSERT OR REPLACE INTO task_input_text (task_id, input, text_sha256, event_id, written_at) VALUES (?, ?, ?, ?, ?)", vec![
            task.id.as_str().into(), input.name().into(), opt(&hash), opt(&event), now.into(),
        ])?;
    }
    if requester {
        exec(sql, "INSERT OR REPLACE INTO task_requester_org (task_id, requester_id, org, recorded_at) VALUES (?, ?, ?, ?)", vec![
            task.id.as_str().into(), task.requester.as_str().into(), opt(&requester_org), now.into(),
        ])?;
    }
    Ok(())
}

/// The tables [`erase_all`] empties, in order.
pub(super) const ERASED: &[&str] = &["task_input_author", "task_input_text", "task_requester_org"];

/// Erases every task's provenance, in the caller's transaction: only a deleted room's erasure calls it (decision 276), when
/// the tasks it was about are erased too.
pub(super) fn erase_all(sql: &SqlStorage) -> R<()> {
    for table in ERASED {
        exec(sql, &format!("DELETE FROM {table}"), vec![])?;
    }
    Ok(())
}

/// Whether someone is active: a current participant, held now in the organization recorded for them.
fn active(sql: &SqlStorage, id: &str, recorded_org: Option<&str>) -> R<bool> {
    let participant = participant(sql, id)?.is_some();
    let held = store::principal_org(sql, id)?;
    Ok(author_active(participant, held.as_deref(), recorded_org))
}

/// An author the room has no record of: always external, never active.
fn unknown_author() -> Value {
    json!({ "id": null, "org": null, "external": true, "active": false, "written_at": null })
}

/// What `get_task` shows of the task's provenance, or null for someone who may not read the task.
pub(super) fn of_task(sql: &SqlStorage, who: &Participant, task: &Task) -> R<Value> {
    if !sees_provenance(&who.caller, task) {
        return Ok(Value::Null);
    }
    let visibility = rows(sql, "SELECT visibility FROM workspace", vec![])?
        .first()
        .and_then(|r| text(&r["visibility"]))
        .ok_or_else(|| ApiError::internal("room without visibility"))?;
    // The requester's organization as recorded when they took the part, and only for the requester the task has now.
    let requester_org = rows(
        sql,
        "SELECT org FROM task_requester_org WHERE task_id = ? AND requester_id = ?",
        vec![task.id.as_str().into(), task.requester.as_str().into()],
    )?
    .first()
    .and_then(|r| text(&r["org"]));
    let requester_active = active(sql, &task.requester, requester_org.as_deref())?;
    let authors = rows(sql, "SELECT input, author_id, author_org, unknown, written_at FROM task_input_author WHERE task_id = ? ORDER BY first_written_at, author_id, author_org",
        vec![task.id.as_str().into()])?;
    let latest_request = change_requests(sql, &task.id, 1)?.into_iter().next();
    // Its deliverable, listed while it has one (issue 977). A corrupt row refuses the read, as every task read does.
    let deliverable = super::deliverables::of_task(sql, &task.id)?;
    let mut inputs = Vec::new();
    for input in PromptInput::ALL {
        let text_row = recorded_text(sql, &task.id, input)?;
        // Whether the latest recorded write is what the task holds now.
        let counted = match input {
            PromptInput::ChangeRequest => match &latest_request {
                // A change request is shown once the task has one.
                None => continue,
                Some(latest) => text_row
                    .as_ref()
                    .is_some_and(|r| r["event_id"].as_str() == Some(latest.as_str())),
            },
            _ => match current_text(task, &deliverable, input) {
                None => continue,
                Some(words) => text_row.as_ref().is_some_and(|r| {
                    r["text_sha256"].as_str() == Some(sha256_hex(&words).as_str())
                }),
            },
        };
        let mut listed = Vec::new();
        let mut flags = Vec::new();
        let mut unknown = !counted;
        let mut unknown_listed = false;
        for row in authors
            .iter()
            .filter(|r| r["input"].as_str() == Some(input.name()))
        {
            if int(&row["unknown"]) == 1 {
                unknown = true;
                unknown_listed = true;
                listed.push(unknown_author());
                continue;
            }
            let id = text(&row["author_id"]).unwrap_or_default();
            let org = text(&row["author_org"]).filter(|o| !o.is_empty());
            let external = is_external(org.as_deref(), &who.org);
            let is_active = active(sql, &id, org.as_deref())?;
            flags.push((external, is_active));
            listed.push(json!({
                "id": id, "org": org, "external": external, "active": is_active, "written_at": row["written_at"],
            }));
        }
        if (unknown || listed.is_empty()) && !unknown_listed {
            unknown = true;
            listed.push(unknown_author());
        }
        let mut entry = json!({
            "input": input.name(),
            "external": input_external(&flags, unknown),
            "authors": listed,
        });
        if input == PromptInput::ChangeRequest {
            entry["event_id"] = json!(latest_request);
        }
        inputs.push(entry);
    }
    Ok(json!({
        "room_visibility": visibility,
        "requester": {
            "id": task.requester, "org": requester_org,
            "external": requester_external(requester_org.as_deref(), &who.org, requester_active),
            "active": requester_active,
        },
        "inputs": inputs,
    }))
}

/// A running task's prompt inputs as Runner reference reads need them (issue 1029, RUNNER-REFERENCES.md decision 1, item
/// 8): the words of each input the task holds now, in [`PromptInput::ALL`]'s order (a change request's words are its latest
/// event's reason), every recorded author of those inputs by ID, and whether any input has an author the room doesn't know,
/// by the same rules as [`of_task`] (G1, F2). Read only: the caller decides scope from it, and it authorizes nothing.
pub(super) struct PromptInputs {
    pub texts: Vec<String>,
    pub authors: Vec<String>,
    pub unknown_author: bool,
}

pub(super) fn prompt_inputs(sql: &SqlStorage, task: &Task) -> R<PromptInputs> {
    let authors = rows(
        sql,
        "SELECT input, author_id, unknown FROM task_input_author WHERE task_id = ? ORDER BY first_written_at, author_id, author_org",
        vec![task.id.as_str().into()],
    )?;
    let latest_request = change_requests(sql, &task.id, 1)?.into_iter().next();
    let deliverable = super::deliverables::of_task(sql, &task.id)?;
    let mut out = PromptInputs {
        texts: Vec::new(),
        authors: Vec::new(),
        unknown_author: false,
    };
    for input in PromptInput::ALL {
        let text_row = recorded_text(sql, &task.id, input)?;
        let (words, counted) = match input {
            PromptInput::ChangeRequest => {
                let Some(latest) = &latest_request else {
                    continue;
                };
                let reason = rows(
                    sql,
                    "SELECT reason FROM event WHERE id = ?",
                    vec![latest.as_str().into()],
                )?
                .first()
                .and_then(|r| text(&r["reason"]))
                .unwrap_or_default();
                let counted = text_row
                    .as_ref()
                    .is_some_and(|r| r["event_id"].as_str() == Some(latest.as_str()));
                (reason, counted)
            }
            _ => {
                let Some(words) = current_text(task, &deliverable, input) else {
                    continue;
                };
                let counted = text_row.as_ref().is_some_and(|r| {
                    r["text_sha256"].as_str() == Some(sha256_hex(&words).as_str())
                });
                // The deliverable's prompt words are its text; its labels are codes, never a link.
                let words = if input == PromptInput::Deliverable {
                    deliverable.text.clone().unwrap_or_default()
                } else {
                    words
                };
                (words, counted)
            }
        };
        let mut listed = false;
        for row in authors
            .iter()
            .filter(|r| r["input"].as_str() == Some(input.name()))
        {
            if int(&row["unknown"]) == 1 {
                out.unknown_author = true;
                continue;
            }
            listed = true;
            if let Some(id) = text(&row["author_id"]).filter(|id| !id.is_empty()) {
                if !out.authors.contains(&id) {
                    out.authors.push(id);
                }
            }
        }
        if !counted || !listed {
            out.unknown_author = true;
        }
        out.texts.push(words);
    }
    Ok(out)
}
