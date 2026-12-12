//! A room's Ideas inbox (`docs/spec/IDEAS.md`, phase 1: recognition only; issue 919; the architect's rulings 33 and 35).
//! Policy decides who (`podster_policy::ideas`), core decides what (`podster_core::ideas`), and this reads the rows and
//! writes what core decided, the status record and an ID-only event, in the command's transaction, beside the idempotency
//! record `Workspace::command` keeps.
//!
//! **People only.** Every route here answers an agent, the Coordinator agent included, `person_only` before anything else,
//! so no agent sends, reads, counts or triages an idea, and no Ideas event reaches an agent's inbox. A person who may not
//! read an idea is told it doesn't exist, `idea_not_found`. Reads authorize from this room's current state only.
//!
//! An idea is data. Its title and description are a person's text, stored as written and shown through the inert Markdown
//! path; nothing in them becomes an instruction, a permission, or a task field other than what a triager writes into the
//! accept command. Accepting creates the task through `handle_create_task`, the same path as any task, in this transaction:
//! the idea and its task commit together or not at all. Events carry IDs only: never a title, description or reason.
//!
//! **Agent ideas** (issue 952) are the one write an agent has here, on its own route, `submitAgentIdea`
//! ([`handle_agent_submit`]): while the owner's "Allow agent ideas" switch is on and Ideas itself is on, a member agent sends a
//! title and a description, and gets back only the idea's ID and its own month's count. It's named by its authenticated ID,
//! never by anything it sent; it counts toward its own month, never a person's; and it's triaged as any idea, by a person.
//! It still reads, lists, counts, triages and switches nothing here. A task it can read may name its idea's ID in `from_ideas`,
//! as for anyone who sees that task. The person who controls it never triages its idea, and a blocked person can't send
//! through their agent.
//!
//! The switch is off in a room with no `idea_settings` row. Turning it off refuses new ideas with `ideas_off` and keeps every
//! idea, its triage and its archive. No command deletes an idea: the sender's erasure empties its text and keeps an ID-only
//! row, so the month's count stays right, and only the room's erasure removes the rows (`room_delete::ERASED`).
use super::*;
use podster_core::ideas::{
    agent_remaining, check_agent_submit, check_archive_change, check_editable, check_monthly_limit,
    check_not_own, check_submit, check_version, clean_description, clean_reason, clean_title,
    decide_erase, decide_move, key, month_start, next_month_start, remaining, AgentSubmitFacts,
    IdeaError, IdeaMove, IdeaState, IdeaStatus, SubmitFacts, AGENT_MONTHLY_LIMIT,
    DEFAULT_MONTHLY_LIMIT, HOUR_MS, ID_PREFIX,
};
use podster_core::CoreError;
use podster_policy::ideas::{
    blockable, may_block, may_read, may_submit, may_submit_as_agent, may_switch, may_triage,
    person_only, sees_recognition, IDEAS_SETTINGS_CHANGED, IDEA_ACCEPTED, IDEA_ARCHIVED,
    IDEA_BLOCKED, IDEA_DUPLICATE, IDEA_ERASED, IDEA_REJECTED, IDEA_REOPENED, IDEA_RESTORED,
    IDEA_SUBMITTED, IDEA_UNBLOCKED, IDEA_UPDATED, IDEA_WITHDRAWN,
};

/// Erased with a deleted room's content (`room_delete::erase_if_due`), in this order, before the core tables. The room's Ideas (IDEAS.md, section 10; issue 919, step 93): each link, file, status change and duplicate names an
/// idea, and a link names a task, so they go before the ideas, and the ideas before the tasks. An idea names its duplicate
/// within one statement's delete. The blocks and the switch name people by ID.
pub(super) const ERASED: &[&str] = &[
    "task_from_idea",
    "idea_attachment",
    "idea_status_change",
    "idea_agent_controller",
    "idea",
    "idea_block",
    "idea_settings",
    "idea_agent_settings",
];

/// What an idea command needs for its reward line (idea rewards, slice R6; `idea_reward_lines`): the switches, and for an
/// accept, whether the sender's own object said they're ready for payouts just before the command.
#[derive(Clone, Copy)]
pub(super) struct Rewards {
    pub(super) switches: podster_core::idea_rewards::Switches,
    pub(super) payee_ready: bool,
}

/// A list page's default size, and its largest.
const PAGE_DEFAULT: i64 = 50;
const PAGE_MAX: i64 = 100;
/// The accepted ideas' dates a recognition read names, newest first.
const RECOGNITION_LISTED: i64 = 50;

fn idea_not_found() -> ApiError {
    ApiError::api(404, "idea_not_found")
}

/// Refuses an agent on every Ideas route, before anything about the request is asked.
fn require_person(caller: &Caller) -> R<()> {
    if person_only(caller) {
        Ok(())
    } else {
        Err(ApiError::api(403, "person_only"))
    }
}

/// A refusal from core as its stable code.
fn refused(error: IdeaError) -> ApiError {
    match error {
        IdeaError::InvalidArgument(_) => ApiError::invalid_argument(),
        IdeaError::InvalidTransition => ApiError::from_core(&CoreError::InvalidTransition),
        IdeaError::AlreadyTriaged => ApiError::api(409, "already_triaged"),
        IdeaError::VersionConflict => ApiError::from_core(&CoreError::VersionConflict),
        IdeaError::Off => ApiError::api(409, "ideas_off"),
        IdeaError::AgentsOff => ApiError::api(409, "agent_ideas_off"),
        IdeaError::Blocked => ApiError::api(403, "idea_blocked"),
        IdeaError::Limit { resets_at } => {
            ApiError::api(429, "idea_limit").with_details(json!({ "resets_at": resets_at }))
        }
        IdeaError::Full => ApiError::api(429, "ideas_full"),
        IdeaError::SelfTriage => ApiError::api(403, "self_triage"),
        IdeaError::AttachmentsFull => ApiError::limit_exceeded(),
    }
}

/// Refuses a key the command doesn't take, so a misspelled field is never silently ignored.
fn only_keys(body: &Value, allowed: &[&str]) -> R<()> {
    let object = body.as_object().ok_or_else(ApiError::invalid_argument)?;
    if object.keys().all(|key| allowed.contains(&key.as_str())) {
        Ok(())
    } else {
        Err(ApiError::invalid_argument())
    }
}

/// An optional string. Present, it must be a string.
fn string(body: &Value, name: &str) -> R<Option<String>> {
    match body.get(name) {
        None => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.clone())),
        Some(_) => Err(ApiError::invalid_argument()),
    }
}

fn version_of(body: &Value) -> R<i64> {
    body.get("version")
        .and_then(Value::as_i64)
        .ok_or_else(ApiError::invalid_argument)
}

/// The room's switch and monthly limit. A room with no row has Ideas off and the limit at 3 (IDEAS.md, section 2).
struct Settings {
    enabled: bool,
    monthly_limit: i64,
}

/// The owner's "Allow agent ideas" switch (issue 952, step 101), as stored: off in a room with no row. It counts only while
/// Ideas itself is on, which core's `check_agent_submit` asks first.
fn agents_enabled(sql: &SqlStorage) -> R<bool> {
    Ok(
        rows(sql, "SELECT enabled FROM idea_agent_settings", vec![])?
            .first()
            .is_some_and(|row| int(&row["enabled"]) == 1),
    )
}

/// The person who controlled the agent that sent this idea, as the room recorded it at submission (issue 952), or `None` for
/// a person's idea. That person never triages it.
fn controller(sql: &SqlStorage, idea: &str) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT controller_id FROM idea_agent_controller WHERE idea_id = ?",
        vec![idea.into()],
    )?
    .first()
    .and_then(|row| text(&row["controller_id"])))
}

/// Whether an idea was sent by an agent: its sender's ID is an agent's, as the room stores it from the authenticated caller.
fn sent_by_agent(submitter: &str) -> bool {
    submitter.starts_with(AGENT_ID_PREFIX)
}

fn settings(sql: &SqlStorage) -> R<Settings> {
    Ok(
        match rows(
            sql,
            "SELECT enabled, monthly_limit FROM idea_settings",
            vec![],
        )?
        .first()
        {
            Some(row) => Settings {
                enabled: int(&row["enabled"]) == 1,
                monthly_limit: int(&row["monthly_limit"]),
            },
            None => Settings {
                enabled: false,
                monthly_limit: DEFAULT_MONTHLY_LIMIT,
            },
        },
    )
}

fn count(sql: &SqlStorage, query: &str, bindings: Vec<V>) -> R<i64> {
    Ok(rows(sql, query, bindings)?
        .first()
        .map_or(0, |row| int(&row["n"])))
}

/// Ideas this person sent in the room since this calendar month began, in UTC, in every state: withdrawn, rejected and
/// erased ones count. Read from the rows, never from anything the client sent.
fn sent_this_month(sql: &SqlStorage, person: &str, now: i64) -> R<i64> {
    count(
        sql,
        "SELECT count(*) AS n FROM idea WHERE submitter_id = ? AND created_at >= ?",
        vec![person.into(), month_start(now).into()],
    )
}

/// Whether the room blocked this agent's controlling person (issue 952), and the block applies to them as the room holds them
/// now: never to the owner or a human admin (ruling 35). A block outlives a departure, so someone with no place here stays
/// blocked.
fn controller_blocked(sql: &SqlStorage, person: &str) -> R<bool> {
    if rows(
        sql,
        "SELECT person_id FROM idea_block WHERE person_id = ?",
        vec![person.into()],
    )?
    .is_empty()
    {
        return Ok(false);
    }
    Ok(match participant(sql, person)? {
        Some((kind, role)) => blockable(parse_kind(&kind), parse_role(&role)),
        None => true,
    })
}

/// Whether the room blocked this caller and the block applies: never to the owner or a human admin (ruling 35).
fn blocked(sql: &SqlStorage, caller: &Caller) -> R<bool> {
    Ok(blockable(caller.kind, caller.role)
        && !rows(
            sql,
            "SELECT person_id FROM idea_block WHERE person_id = ?",
            vec![caller.id.as_str().into()],
        )?
        .is_empty())
}

/// An idea as the room holds it.
struct Stored {
    row: Value,
    status: IdeaStatus,
}

impl Stored {
    fn id(&self) -> &str {
        self.row["id"].as_str().unwrap_or_default()
    }

    fn submitter(&self) -> &str {
        self.row["submitter_id"].as_str().unwrap_or_default()
    }

    fn state(&self) -> IdeaState {
        IdeaState {
            status: self.status,
            archived: !self.row["archived_at"].is_null(),
            erased: !self.row["erased_at"].is_null(),
        }
    }
}

fn stored(row: Value) -> R<Stored> {
    let status = row["status"]
        .as_str()
        .and_then(IdeaStatus::from_name)
        .ok_or_else(|| ApiError::internal("idea row without a status"))?;
    Ok(Stored { row, status })
}

/// The idea with this ID in this room, or `idea_not_found`. An ID that isn't one answers the same, so it tells nothing.
fn one(sql: &SqlStorage, id: &str) -> R<Stored> {
    if !crate::valid_id(id) {
        return Err(idea_not_found());
    }
    let found = rows(sql, "SELECT * FROM idea WHERE id = ?", vec![id.into()])?;
    stored(found.into_iter().next().ok_or_else(idea_not_found)?)
}

/// The idea, if this caller may read it: its sender or a triager. Anyone else is told it doesn't exist.
fn visible(sql: &SqlStorage, caller: &Caller, id: &str) -> R<Stored> {
    let idea = one(sql, id)?;
    if may_read(caller, idea.submitter()) {
        Ok(idea)
    } else {
        Err(idea_not_found())
    }
}

/// An idea's summary, as a list shows it to someone who may read it.
fn summary(idea: &Stored) -> Value {
    let row = &idea.row;
    json!({
        "id": row["id"], "key": key(int(&row["number"])), "title": row["title"], "status": idea.status.name(),
        "submitter_id": row["submitter_id"],
        "submitter_kind": if sent_by_agent(idea.submitter()) { "agent" } else { "person" },
        "version": row["version"], "created_at": row["created_at"],
        "updated_at": row["updated_at"], "archived_at": row["archived_at"], "erased": !row["erased_at"].is_null(),
    })
}

/// A task as an idea names it: its ID, key and title, only if this reader can see the task, and null otherwise.
fn task_ref(sql: &SqlStorage, caller: &Caller, id: Option<&str>) -> R<Value> {
    let Some(id) = id else {
        return Ok(Value::Null);
    };
    Ok(match load_task(sql, id)? {
        Some(task) if can_see_task(caller, &task) => {
            json!({ "id": task.id, "key": crate::task_keys::of_task(sql, &task.id)?, "title": task.title })
        }
        _ => Value::Null,
    })
}

/// A whole idea for one who may read it. Who moved its status, who archived it and what this caller may do now are told in
/// full only to triagers; its sender sees their own idea, its status, a reject reason, and what it led to only as far as they
/// can already see that task or idea. `can` authorizes nothing.
fn full(sql: &SqlStorage, caller: &Caller, idea: &Stored) -> R<Value> {
    let row = &idea.row;
    let triager = may_triage(caller);
    let own = caller.id == idea.submitter();
    let state = idea.state();
    let mut answer = summary(idea);
    answer["description"] = row["description"].clone();
    answer["reject_reason"] = row["reject_reason"].clone();
    answer["erased_at"] = row["erased_at"].clone();
    answer["archived_by"] = if triager {
        row["archived_by"].clone()
    } else {
        Value::Null
    };
    answer["task"] = task_ref(sql, caller, row["task_id"].as_str())?;
    answer["duplicate_of"] = if let Some(other) = row["duplicate_of_idea"].as_str() {
        let target = one(sql, other)?;
        if may_read(caller, target.submitter()) {
            json!({ "kind": "idea", "id": target.id(), "key": key(int(&target.row["number"])), "title": target.row["title"] })
        } else {
            json!({ "kind": "idea", "id": null, "key": null, "title": null })
        }
    } else if let Some(task) = row["duplicate_of_task"].as_str() {
        let shown = task_ref(sql, caller, Some(task))?;
        if shown.is_null() {
            json!({ "kind": "task", "id": null, "key": null, "title": null })
        } else {
            json!({ "kind": "task", "id": shown["id"], "key": shown["key"], "title": shown["title"] })
        }
    } else {
        Value::Null
    };
    let history: Vec<Value> = rows(
        sql,
        "SELECT actor_id, old_status, new_status, created_at FROM idea_status_change WHERE idea_id = ? ORDER BY seq",
        vec![idea.id().into()],
    )?
    .iter()
    .map(|change| {
        json!({
            "from": change["old_status"], "to": change["new_status"], "at": change["created_at"],
            "actor_id": if triager { change["actor_id"].clone() } else { Value::Null },
        })
    })
    .collect();
    answer["history"] = json!(history);
    answer["attachments"] = attachments(sql, caller, idea.id())?;
    // Its reward line (slice R6), for those who read it; absent for an idea that never had one.
    if let Some(line) = super::idea_reward_lines::line_json(sql, caller, idea.id())? {
        answer["reward"] = line;
    }
    // The person who controls the agent that sent it (issue 952) never triages it, but may withdraw it while it's new and
    // archive or restore it after, so it never sticks in a room where they are the only triager (PR 973's review).
    let controls = controller(sql, idea.id())?.as_deref() == Some(caller.id.as_str());
    let triages = triager && !own && !controls;
    answer["sent_by_your_agent"] = json!(controls);
    let open = !state.archived && !state.erased;
    answer["can"] = json!({
        "edit": own && check_editable(state).is_ok(),
        "withdraw": (own || (controls && triager)) && decide_move(state, IdeaMove::Withdraw).is_ok(),
        "erase": own && decide_erase(state).is_ok(),
        "triage": triages && open && idea.status == IdeaStatus::New,
        "reopen": triages && decide_move(state, IdeaMove::Reopen).is_ok(),
        "archive": (triages || (controls && triager)) && check_archive_change(state, !state.archived).is_ok(),
    });
    Ok(answer)
}

/// `listIdeas`, people only. `view=mine` (the default): the caller's own ideas. `inbox`: every idea that isn't archived, and
/// `archived`: the archived ones, for triagers only. Newest first, by number, `limit` (1 to 100, default 50) at a time;
/// `next_before` reads the page after.
pub(super) fn read_list(sql: &SqlStorage, caller: &Caller, url: &Url) -> R<Value> {
    require_person(caller)?;
    let (filter, mine) = match query_str(url, "view").as_deref() {
        None | Some("mine") => ("submitter_id = ?2", true),
        Some("inbox") => ("archived_at IS NULL", false),
        Some("archived") => ("archived_at IS NOT NULL", false),
        Some(_) => return Err(ApiError::invalid_argument()),
    };
    if !mine && !may_triage(caller) {
        return Err(ApiError::not_allowed());
    }
    let limit = match query_int(url, "limit")? {
        None => PAGE_DEFAULT,
        Some(asked) if (1..=PAGE_MAX).contains(&asked) => asked,
        Some(_) => return Err(ApiError::invalid_argument()),
    };
    let before = query_int(url, "before")?.unwrap_or(i64::MAX);
    let found = rows(
        sql,
        &format!("SELECT * FROM idea WHERE number < ?1 AND {filter} ORDER BY number DESC LIMIT ?3"),
        vec![before.into(), caller.id.as_str().into(), (limit + 1).into()],
    )?;
    let more = found.len() as i64 > limit;
    let page: Vec<Value> = found.into_iter().take(limit as usize).collect();
    let next_before = if more {
        page.last().map(|row| int(&row["number"]))
    } else {
        None
    };
    let ideas: Vec<Value> = page
        .into_iter()
        .map(|row| stored(row).map(|idea| summary(&idea)))
        .collect::<R<_>>()?;
    let on = settings(sql)?.enabled;
    Ok(json!({
        "ideas": ideas,
        "next_before": next_before,
        "enabled": on,
        "can": { "submit": on && may_submit(caller), "triage": may_triage(caller) },
    }))
}

/// `getIdea`: for its sender and for triagers; anyone else gets `idea_not_found`.
pub(super) fn read_one(sql: &SqlStorage, caller: &Caller, id: &str) -> R<Value> {
    require_person(caller)?;
    full(sql, caller, &visible(sql, caller, id)?)
}

/// `getIdeaSettings`, for any person in the room: the switch, the monthly limit and how many of this month's ideas the caller
/// has left, when that resets, and whether they're blocked. The room's owner and human admins also get who is blocked; the
/// owner gets the policy version the switch is set at.
pub(super) fn read_settings(sql: &SqlStorage, caller: &Caller, now: i64) -> R<Value> {
    require_person(caller)?;
    let found = settings(sql)?;
    let sent = sent_this_month(sql, &caller.id, now)?;
    let left = remaining(found.monthly_limit, sent);
    let is_blocked = blocked(sql, caller)?;
    let mut answer = json!({
        "enabled": found.enabled,
        "agents_enabled": agents_enabled(sql)?,
        "agent_monthly_limit": AGENT_MONTHLY_LIMIT,
        "monthly_limit": found.monthly_limit,
        "sent_this_month": sent,
        "remaining": left,
        "resets_at": next_month_start(now),
        "blocked": is_blocked,
        "can": {
            "submit": found.enabled && may_submit(caller) && !is_blocked && left > 0,
            "triage": may_triage(caller), "switch": may_switch(caller), "block": may_block(caller),
        },
    });
    if may_block(caller) {
        answer["blocks"] = json!(rows(
            sql,
            "SELECT person_id, blocked_by, blocked_at FROM idea_block ORDER BY blocked_at, person_id",
            vec![]
        )?);
    }
    if may_switch(caller) {
        answer["policy_version"] =
            json!(rows(sql, "SELECT policy_version FROM workspace", vec![])?
                .first()
                .map_or(0, |row| int(&row["policy_version"])));
    }
    Ok(answer)
}

/// `getIdeaRecognition`, for any person in the room (ruling 35): how many of a person's ideas this room accepted, and when,
/// for their profile's "Idea accepted in {room}" lines. Only someone who holds a place in this room reaches it, so the lines
/// are filtered per room. Counts and times only: never a title. Kept while Ideas is off.
pub(super) fn read_recognition(sql: &SqlStorage, caller: &Caller, url: &Url) -> R<Value> {
    require_person(caller)?;
    if !sees_recognition(caller) {
        return Err(ApiError::not_allowed());
    }
    let person = query_str(url, "person").ok_or_else(ApiError::invalid_argument)?;
    require_id(&person)?;
    // Recognition is a person's (issue 952): an agent's accepted idea earns nothing, on no profile.
    if sent_by_agent(&person) {
        return Err(ApiError::invalid_argument());
    }
    let accepted = count(
        sql,
        "SELECT count(*) AS n FROM idea WHERE submitter_id = ? AND status = 'accepted'",
        vec![person.as_str().into()],
    )?;
    let dates: Vec<Value> = rows(
        sql,
        "SELECT max(c.created_at) AS at FROM idea i JOIN idea_status_change c ON c.idea_id = i.id AND c.new_status = 'accepted'
           WHERE i.submitter_id = ? AND i.status = 'accepted' GROUP BY i.id ORDER BY at DESC LIMIT ?",
        vec![person.as_str().into(), RECOGNITION_LISTED.into()],
    )?
    .iter()
    .map(|row| row["at"].clone())
    .collect();
    Ok(json!({ "person_id": person, "accepted": accepted, "accepted_at": dates }))
}

/// The task's `from_ideas`: the IDs of the ideas accepted into it, oldest link first. IDs only, so a task never names who
/// sent one, and whoever can see the task sees that much.
pub(super) fn with_task(sql: &SqlStorage, mut read: Value) -> R<Value> {
    if let Some(id) = read["task"]["id"].as_str().map(str::to_string) {
        let ideas: Vec<Value> = rows(
            sql,
            "SELECT l.idea_id FROM task_from_idea l JOIN idea i ON i.id = l.idea_id WHERE l.task_id = ? ORDER BY l.linked_at, i.number",
            vec![id.into()],
        )?
        .iter()
        .map(|row| row["idea_id"].clone())
        .collect();
        read["task"]["from_ideas"] = json!(ideas);
    }
    Ok(read)
}

/// The people who triage here now: the owner, human admins and person Coordinators, as the room holds them.
fn triagers(sql: &SqlStorage) -> R<Vec<String>> {
    let mut people: Vec<String> = rows(
        sql,
        "SELECT owner_person_id AS id FROM workspace WHERE owner_left_at IS NULL",
        vec![],
    )?
    .iter()
    .filter_map(|row| text(&row["id"]))
    .collect();
    people.extend(
        rows(
            sql,
            "SELECT principal_id AS id FROM member WHERE kind = 'person' AND revoked_at IS NULL ORDER BY principal_id",
            vec![],
        )?
        .iter()
        .filter_map(|row| text(&row["id"])),
    );
    let mut found = Vec::new();
    for person in people {
        if !found.contains(&person) && may_triage(&caller_now(sql, &person)?) {
            found.push(person);
        }
    }
    Ok(found)
}

/// An idea's event, IDs only, its subject the idea, to these people. No agent is ever among them.
fn record(
    sql: &SqlStorage,
    kind: &str,
    actor: &str,
    subject: &str,
    to: Vec<String>,
    now: i64,
) -> R<()> {
    let to: Vec<String> = to
        .into_iter()
        .filter(|id| id != actor && !id.starts_with(AGENT_ID_PREFIX))
        .collect();
    let event = store::record_event_with_id(
        sql,
        kind,
        actor,
        Some(subject),
        None,
        &Transition::NONE,
        to.clone(),
        now,
    )?;
    // A new idea and what became of one are also each recipient's personal notification (IDEAS.md section 11.3, step 95),
    // IDs and the kind only. Every other Ideas event is history alone.
    if let Some(notice) = notice_of(kind) {
        for person in &to {
            store::mark_idea_notice(sql, &event, person, notice)?;
        }
    }
    Ok(())
}

/// Whether an Ideas notification still shows to this caller, each time they read their list (`notices::check`): a person who
/// may read the idea now, and, for a new idea, who still triages here. An idea that isn't here shows nothing.
pub(super) fn notice_visible(
    sql: &SqlStorage,
    caller: &Caller,
    kind: &str,
    idea: Option<&str>,
) -> R<bool> {
    let Some(id) = idea.filter(|id| crate::valid_id(id)) else {
        return Ok(false);
    };
    if !person_only(caller) || !store::IDEA_NOTICES.contains(&kind) {
        return Ok(false);
    }
    let Some(row) = rows(
        sql,
        "SELECT submitter_id FROM idea WHERE id = ?",
        vec![id.into()],
    )?
    .into_iter()
    .next() else {
        return Ok(false);
    };
    let submitter = row["submitter_id"].as_str().unwrap_or_default();
    Ok(may_read(caller, submitter)
        && if kind == store::NOTICE_IDEA_SUBMITTED {
            may_triage(caller)
        } else {
            caller.id == submitter
        })
}

/// The personal notification an Ideas event makes for the people it goes to, if any.
fn notice_of(kind: &str) -> Option<&'static str> {
    Some(match kind {
        IDEA_SUBMITTED => store::NOTICE_IDEA_SUBMITTED,
        IDEA_ACCEPTED => store::NOTICE_IDEA_ACCEPTED,
        IDEA_REJECTED => store::NOTICE_IDEA_REJECTED,
        IDEA_DUPLICATE => store::NOTICE_IDEA_DUPLICATE,
        IDEA_REOPENED => store::NOTICE_IDEA_REOPENED,
        _ => return None,
    })
}

/// The idea's sender, if they still hold a place here, to be told what happened to it.
fn sender(sql: &SqlStorage, idea: &Stored) -> R<Vec<String>> {
    Ok(match participant(sql, idea.submitter())? {
        Some(_) => vec![idea.submitter().to_string()],
        None => Vec::new(),
    })
}

fn status_change(
    sql: &SqlStorage,
    idea: &str,
    actor: &str,
    from: IdeaStatus,
    to: IdeaStatus,
    now: i64,
) -> R<()> {
    exec(
        sql,
        "INSERT INTO idea_status_change (idea_id, actor_id, old_status, new_status, created_at) VALUES (?, ?, ?, ?, ?)",
        vec![idea.into(), actor.into(), from.name().into(), to.name().into(), now.into()],
    )
}

/// `setIdeaSettings`: the room's Ideas switch and monthly limit (IDEAS.md, section 2), the owner's alone, as a person, at the
/// room's `policy_version`. Saving what's there changes nothing. A change writes an audit entry, moves the policy version and
/// records `ideas.settings_changed` for triagers' history, notifying nobody. It deletes and changes no idea.
pub(super) fn handle_settings(
    sql: &SqlStorage,
    caller: &Caller,
    body: &Value,
    now: i64,
) -> R<Value> {
    require_person(caller)?;
    if !may_switch(caller) {
        return Err(ApiError::not_allowed());
    }
    require_policy_version(sql, body)?;
    only_keys(
        body,
        &[
            "policy_version",
            "enabled",
            "monthly_limit",
            "agents_enabled",
        ],
    )?;
    let switch = |name: &str| match body.get(name) {
        None => Ok(None),
        Some(Value::Bool(on)) => Ok(Some(*on)),
        Some(_) => Err(ApiError::invalid_argument()),
    };
    let enabled = switch("enabled")?;
    let agents = switch("agents_enabled")?;
    let limit = match body.get("monthly_limit") {
        None => None,
        Some(value) => Some(value.as_i64().ok_or_else(ApiError::invalid_argument)?),
    };
    if enabled.is_none() && limit.is_none() && agents.is_none() {
        return Err(ApiError::invalid_argument());
    }
    if let Some(limit) = limit {
        check_monthly_limit(limit).map_err(refused)?;
    }
    let prior = settings(sql)?;
    let prior_agents = agents_enabled(sql)?;
    let next = Settings {
        enabled: enabled.unwrap_or(prior.enabled),
        monthly_limit: limit.unwrap_or(prior.monthly_limit),
    };
    let next_agents = agents.unwrap_or(prior_agents);
    let ideas_changed = next.enabled != prior.enabled || next.monthly_limit != prior.monthly_limit;
    if ideas_changed || next_agents != prior_agents {
        if ideas_changed {
            exec(sql, "INSERT INTO idea_settings (singleton, enabled, monthly_limit, changed_by, changed_at) VALUES (1, ?, ?, ?, ?)
                ON CONFLICT (singleton) DO UPDATE SET enabled = excluded.enabled, monthly_limit = excluded.monthly_limit,
                  changed_by = excluded.changed_by, changed_at = excluded.changed_at",
                vec![flag(next.enabled), next.monthly_limit.into(), caller.id.as_str().into(), now.into()])?;
        }
        if next_agents != prior_agents {
            exec(sql, "INSERT INTO idea_agent_settings (singleton, enabled, changed_by, changed_at) VALUES (1, ?, ?, ?)
                ON CONFLICT (singleton) DO UPDATE SET enabled = excluded.enabled, changed_by = excluded.changed_by,
                  changed_at = excluded.changed_at",
                vec![flag(next_agents), caller.id.as_str().into(), now.into()])?;
        }
        audit(
            sql,
            caller,
            IDEAS_SETTINGS_CHANGED,
            "workspace",
            Some(
                json!({ "enabled": prior.enabled, "monthly_limit": prior.monthly_limit, "agents_enabled": prior_agents })
                    .to_string(),
            ),
            Some(
                json!({ "enabled": next.enabled, "monthly_limit": next.monthly_limit, "agents_enabled": next_agents })
                    .to_string(),
            ),
            now,
        )?;
        store::record_event_about(
            sql,
            IDEAS_SETTINGS_CHANGED,
            &caller.id,
            None,
            None,
            &Transition::NONE,
            Vec::<String>::new(),
            now,
        )?;
    }
    read_settings(sql, caller, now)
}

/// `submitIdea`: a person in the room sends an idea, `new` at version 1, numbered next. Ideas on, the sender not blocked,
/// within their month and what the room takes, all counted here in this transaction; then a title and a description.
/// Triagers are told, IDs only.
pub(super) fn handle_submit(
    sql: &SqlStorage,
    caller: &Caller,
    body: &Value,
    switches: podster_core::idea_rewards::Switches,
    now: i64,
) -> R<Value> {
    require_person(caller)?;
    if !may_submit(caller) {
        return Err(ApiError::not_allowed());
    }
    only_keys(body, &["title", "description"])?;
    let found = settings(sql)?;
    check_submit(&SubmitFacts {
        on: found.enabled,
        blocked: blocked(sql, caller)?,
        monthly_limit: found.monthly_limit,
        sent_this_month: sent_this_month(sql, &caller.id, now)?,
        room_last_hour: count(
            sql,
            "SELECT count(*) AS n FROM idea WHERE created_at > ?",
            vec![(now - HOUR_MS).into()],
        )?,
        room_new: count(
            sql,
            "SELECT count(*) AS n FROM idea WHERE status = 'new'",
            vec![],
        )?,
        room_total: count(sql, "SELECT count(*) AS n FROM idea", vec![])?,
        now,
    })
    .map_err(refused)?;
    let title = clean_title(&string(body, "title")?.unwrap_or_default()).map_err(refused)?;
    let description =
        clean_description(&string(body, "description")?.unwrap_or_default()).map_err(refused)?;
    // Numbers are never reused, and no row is deleted while the room lives, so the next is one past the highest.
    let number = count(
        sql,
        "SELECT coalesce(max(number), 0) + 1 AS n FROM idea",
        vec![],
    )?;
    let id = format!("{ID_PREFIX}{}", uuid::Uuid::new_v4().simple());
    exec(sql, "INSERT INTO idea (id, number, title, description, status, submitter_id, version, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'new', ?, 1, ?, ?)", vec![
        id.as_str().into(), number.into(), title.as_str().into(), description.as_str().into(),
        caller.id.as_str().into(), now.into(), now.into(),
    ])?;
    // Its reward set aside, if the funded round covers it (slice R6); sending never stops for want of money.
    super::idea_reward_lines::on_submit(sql, caller, &id, switches, now)?;
    record(sql, IDEA_SUBMITTED, &caller.id, &id, triagers(sql)?, now)?;
    full(sql, caller, &one(sql, &id)?)
}

/// `submitAgentIdea` (issue 952): a member agent sends an idea, write-only, while the room's owner allows agent ideas and Ideas
/// is on. The sender is the authenticated agent, `caller.id`; the body carries a title and a description and nothing else, so
/// no name, person or organization it sends is ever taken. Its month is its own, counted here from the room's rows in this
/// transaction; a retry with the same idempotency key replays the first answer before this runs, so it counts once. The idea
/// is `new` and triaged as any idea, by a person; it makes no task, wakes no one and carries no reward. Triagers are told, IDs
/// only. The answer names the idea's ID and this agent's month, never the idea's key, text, status or anything about the inbox.
pub(super) fn handle_agent_submit(
    sql: &SqlStorage,
    caller: &Caller,
    controller: Option<&str>,
    body: &Value,
    now: i64,
) -> R<Value> {
    if !may_submit_as_agent(caller) {
        return Err(ApiError::not_allowed());
    }
    // The person who controls the agent, the linker on its credential from the gateway's assertion. An agent whose credential
    // names nobody is refused: its ideas couldn't be kept from its controller's triage or block.
    let Some(controller) = controller else {
        return Err(ApiError::not_allowed());
    };
    // A person the room blocked from sending ideas can't send them through their own agent either. As for a person's own
    // submission, a block on someone who is now the owner or a human admin doesn't apply.
    if controller_blocked(sql, controller)? {
        return Err(refused(IdeaError::Blocked));
    }
    only_keys(body, &["title", "description"])?;
    let found = settings(sql)?;
    let sent = sent_this_month(sql, &caller.id, now)?;
    let agent_ideas = format!("substr(submitter_id, 1, {}) = ?", AGENT_ID_PREFIX.len());
    check_agent_submit(&AgentSubmitFacts {
        on: found.enabled,
        agents_on: agents_enabled(sql)?,
        sent_this_month: sent,
        agents_last_hour: count(
            sql,
            &format!("SELECT count(*) AS n FROM idea WHERE created_at > ? AND {agent_ideas}"),
            vec![(now - HOUR_MS).into(), AGENT_ID_PREFIX.into()],
        )?,
        agents_new: count(
            sql,
            &format!("SELECT count(*) AS n FROM idea WHERE status = 'new' AND {agent_ideas}"),
            vec![AGENT_ID_PREFIX.into()],
        )?,
        room_last_hour: count(
            sql,
            "SELECT count(*) AS n FROM idea WHERE created_at > ?",
            vec![(now - HOUR_MS).into()],
        )?,
        room_new: count(
            sql,
            "SELECT count(*) AS n FROM idea WHERE status = 'new'",
            vec![],
        )?,
        room_total: count(sql, "SELECT count(*) AS n FROM idea", vec![])?,
        now,
    })
    .map_err(refused)?;
    let title = clean_title(&string(body, "title")?.unwrap_or_default()).map_err(refused)?;
    let description =
        clean_description(&string(body, "description")?.unwrap_or_default()).map_err(refused)?;
    let number = count(
        sql,
        "SELECT coalesce(max(number), 0) + 1 AS n FROM idea",
        vec![],
    )?;
    let id = format!("{ID_PREFIX}{}", uuid::Uuid::new_v4().simple());
    exec(sql, "INSERT INTO idea (id, number, title, description, status, submitter_id, version, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'new', ?, 1, ?, ?)", vec![
        id.as_str().into(), number.into(), title.as_str().into(), description.as_str().into(),
        caller.id.as_str().into(), now.into(), now.into(),
    ])?;
    exec(
        sql,
        "INSERT INTO idea_agent_controller (idea_id, controller_id) VALUES (?, ?)",
        vec![id.as_str().into(), controller.into()],
    )?;
    // The controller is told as any triager would be, unless they are the one who controls it: they never triage it.
    let told: Vec<String> = triagers(sql)?
        .into_iter()
        .filter(|person| person != controller)
        .collect();
    record(sql, IDEA_SUBMITTED, &caller.id, &id, told, now)?;
    Ok(json!({
        "id": id,
        "remaining": agent_remaining(sent + 1),
        "monthly_limit": AGENT_MONTHLY_LIMIT,
        "resets_at": next_month_start(now),
    }))
}

/// `updateIdea`: its sender changes the title or description of their `new` idea, at its current `version`. Saving what's
/// already there changes nothing.
pub(super) fn handle_update(
    sql: &SqlStorage,
    caller: &Caller,
    id: &str,
    body: &Value,
    now: i64,
) -> R<Value> {
    require_person(caller)?;
    let idea = visible(sql, caller, id)?;
    if caller.id != idea.submitter() {
        return Err(ApiError::not_allowed());
    }
    only_keys(body, &["version", "title", "description"])?;
    let version = version_of(body)?;
    let title = string(body, "title")?
        .map(|t| clean_title(&t))
        .transpose()
        .map_err(refused)?;
    let description = string(body, "description")?
        .map(|d| clean_description(&d))
        .transpose()
        .map_err(refused)?;
    if title.is_none() && description.is_none() {
        return Err(ApiError::invalid_argument());
    }
    check_version(int(&idea.row["version"]), version).map_err(refused)?;
    check_editable(idea.state()).map_err(refused)?;
    let title = title.unwrap_or_else(|| text(&idea.row["title"]).unwrap_or_default());
    let description =
        description.unwrap_or_else(|| text(&idea.row["description"]).unwrap_or_default());
    if idea.row["title"].as_str() == Some(title.as_str())
        && idea.row["description"].as_str() == Some(description.as_str())
    {
        return full(sql, caller, &idea);
    }
    exec(
        sql,
        "UPDATE idea SET title = ?, description = ?, version = version + 1, updated_at = ? WHERE id = ?",
        vec![title.as_str().into(), description.as_str().into(), now.into(), id.into()],
    )?;
    record(sql, IDEA_UPDATED, &caller.id, id, Vec::new(), now)?;
    full(sql, caller, &one(sql, id)?)
}

/// Whether the caller may still triage, for `Workspace::command_checked` to ask before a stored answer is replayed, and on
/// every first attempt: an agent is `person_only`, and a person who doesn't triage `not_allowed`, before the idea is looked
/// up, so neither learns whether it exists.
pub(super) fn recheck_triage(caller: &Caller) -> R<()> {
    require_person(caller)?;
    if may_triage(caller) {
        Ok(())
    } else {
        Err(ApiError::not_allowed())
    }
}

/// What an accept takes the idea into: a new task the triager writes, or an existing task in this room.
enum AcceptInto {
    New(Value),
    Existing(String),
}

fn accept_target(body: &Value) -> R<AcceptInto> {
    only_keys(
        body,
        &[
            "version",
            "task_id",
            "title",
            "instructions",
            "acceptance_criteria",
            "attachments",
            "deliverable_types",
            "deliverable_text",
            "reward_minor",
        ],
    )?;
    match string(body, "task_id")? {
        Some(task) => {
            if [
                "title",
                "instructions",
                "acceptance_criteria",
                "deliverable_types",
                "deliverable_text",
            ]
            .iter()
            .any(|field| body.get(*field).is_some())
            {
                return Err(ApiError::invalid_argument());
            }
            require_id(&task)?;
            Ok(AcceptInto::Existing(task))
        }
        // The task's fields are what the triager wrote, prefilled by the web from the idea: nothing is copied here, so an
        // idea's text reaches a task only through a person.
        None => {
            let mut task = json!({
                "title": string(body, "title")?.ok_or_else(ApiError::invalid_argument)?,
                "instructions": string(body, "instructions")?.ok_or_else(ApiError::invalid_argument)?,
            });
            if let Some(criteria) = string(body, "acceptance_criteria")? {
                task["acceptance_criteria"] = json!(criteria);
            }
            // The new task's deliverable (issue 977), as the triager wrote it, checked by `createTask`'s own path: a room
            // that requires one refuses the accept without it, and nothing is made.
            for field in ["deliverable_types", "deliverable_text"] {
                if let Some(value) = body.get(field) {
                    task[field] = value.clone();
                }
            }
            Ok(AcceptInto::New(task))
        }
    }
}

/// `acceptIdea`, `rejectIdea`, `markIdeaDuplicate` and `reopenIdea`: a triager's move, at the idea's current `version`. Never
/// on their own idea (`self_triage`). Accepting creates the task, or links an existing one, in this transaction; the task
/// starts unassigned, in no cycle, with the triager as requester. Every move is kept in the idea's history, and its sender is
/// told, IDs only.
#[allow(clippy::too_many_arguments)]
pub(super) fn handle_move(
    sql: &SqlStorage,
    caller: &Caller,
    id: &str,
    body: &Value,
    step: IdeaMove,
    switched_on: bool,
    rewards: Rewards,
    now: i64,
) -> R<Value> {
    recheck_triage(caller)?;
    let idea = one(sql, id)?;
    check_not_own(
        idea.submitter(),
        controller(sql, idea.id())?.as_deref(),
        &caller.id,
        false,
    )
    .map_err(refused)?;
    let into = match step {
        IdeaMove::Accept => Some(accept_target(body)?),
        IdeaMove::Reject => {
            only_keys(body, &["version", "reason"])?;
            None
        }
        IdeaMove::Duplicate => {
            only_keys(body, &["version", "of_idea", "of_task"])?;
            None
        }
        IdeaMove::Reopen | IdeaMove::Withdraw => {
            only_keys(body, &["version"])?;
            None
        }
    };
    let files = match step {
        IdeaMove::Accept => ticked(body)?,
        _ => Vec::new(),
    };
    let reward_minor = match step {
        IdeaMove::Accept => super::idea_reward_lines::reward_minor_of(body)?,
        _ => None,
    };
    let version = version_of(body)?;
    check_version(int(&idea.row["version"]), version).map_err(refused)?;
    let to = decide_move(idea.state(), step).map_err(refused)?;
    let reason = match step {
        IdeaMove::Reject => match string(body, "reason")? {
            Some(raw) => clean_reason(&raw).map_err(refused)?,
            None => None,
        },
        _ => None,
    };
    let (mut of_idea, mut of_task) = (None, None);
    if step == IdeaMove::Duplicate {
        match (string(body, "of_idea")?, string(body, "of_task")?) {
            (Some(other), None) => {
                // Another idea in this room; the triager sees them all.
                let target = one(sql, &other)?;
                if target.id() == idea.id() {
                    return Err(ApiError::invalid_argument());
                }
                of_idea = Some(target.id().to_string());
            }
            (None, Some(task)) => {
                require_id(&task)?;
                if !load_task(sql, &task)?.is_some_and(|t| can_see_task(caller, &t)) {
                    return Err(ApiError::task_not_found());
                }
                of_task = Some(task);
            }
            _ => return Err(ApiError::invalid_argument()),
        }
    }
    // The idea's reward line (slice R6), decided before the task is made: an accept promises it, gives it back or adds one;
    // reject and duplicate give it back; a reopen takes it again if the same round still covers it.
    match step {
        IdeaMove::Accept => super::idea_reward_lines::on_accept(
            sql,
            caller,
            id,
            idea.submitter(),
            reward_minor,
            rewards.switches,
            rewards.payee_ready,
            now,
        )?,
        IdeaMove::Reject | IdeaMove::Duplicate | IdeaMove::Withdraw => {
            super::idea_reward_lines::on_give_back(sql, id, now)?
        }
        IdeaMove::Reopen => {
            super::idea_reward_lines::on_reopen(sql, id, idea.submitter(), rewards.switches, now)?
        }
    }
    let task_id = match into {
        Some(AcceptInto::Existing(task)) => {
            let found = load_task(sql, &task)?
                .filter(|t| can_see_task(caller, t))
                .ok_or_else(ApiError::task_not_found)?;
            if matches!(found.status, TaskStatus::Completed | TaskStatus::Canceled) {
                return Err(ApiError::api(409, "task_closed"));
            }
            Some(found.id)
        }
        Some(AcceptInto::New(fields)) => {
            let made = handle_create_task(sql, caller, &fields, switched_on, now)?;
            Some(
                text(&made["id"])
                    .ok_or_else(|| ApiError::internal("created task without an ID"))?,
            )
        }
        None => None,
    };
    if let Some(task) = &task_id {
        exec(
            sql,
            "INSERT INTO task_from_idea (idea_id, task_id, linked_at) VALUES (?, ?, ?)",
            vec![id.into(), task.as_str().into(), now.into()],
        )?;
        // Only the files the triager ticked become the task's input assets (IDEAS.md section 6).
        link_ticked(sql, caller, id, &files, task, now)?;
    }
    exec(sql, "UPDATE idea SET status = ?, task_id = ?, duplicate_of_idea = ?, duplicate_of_task = ?, reject_reason = ?,
        version = version + 1, updated_at = ? WHERE id = ?", vec![
        to.name().into(), opt(&task_id), opt(&of_idea), opt(&of_task), opt(&reason), now.into(), id.into(),
    ])?;
    status_change(sql, id, &caller.id, idea.status, to, now)?;
    let kind = match step {
        IdeaMove::Accept => IDEA_ACCEPTED,
        IdeaMove::Reject => IDEA_REJECTED,
        IdeaMove::Duplicate => IDEA_DUPLICATE,
        IdeaMove::Reopen | IdeaMove::Withdraw => IDEA_REOPENED,
    };
    record(sql, kind, &caller.id, id, sender(sql, &idea)?, now)?;
    full(sql, caller, &one(sql, id)?)
}

/// `withdrawIdea` and `eraseIdea`: its sender's own acts; an agent's idea may also be withdrawn by the person who controls the
/// agent, while they triage here (issue 952). Withdrawing a `new` idea ends it and doesn't give back the month's
/// idea. Erasing, in any state, empties its title and description and leaves an ID-only row, its status history and any
/// task made from it, which keeps what the triager wrote; a `new` idea is withdrawn too, since nothing is left to triage.
pub(super) fn handle_own(
    sql: &SqlStorage,
    caller: &Caller,
    id: &str,
    body: &Value,
    erase: bool,
    now: i64,
) -> R<Value> {
    require_person(caller)?;
    let idea = visible(sql, caller, id)?;
    // The sender, or (issue 952, PR 973's review) the person who controls the agent that sent it, while they triage here: they
    // may withdraw it, so it never sticks, but never erase it, since its text isn't theirs.
    let controls = !erase
        && may_triage(caller)
        && controller(sql, idea.id())?.as_deref() == Some(caller.id.as_str());
    if caller.id != idea.submitter() && !controls {
        return Err(ApiError::not_allowed());
    }
    only_keys(body, &["version"])?;
    let version = version_of(body)?;
    check_version(int(&idea.row["version"]), version).map_err(refused)?;
    let to = if erase {
        decide_erase(idea.state())
    } else {
        decide_move(idea.state(), IdeaMove::Withdraw)
    }
    .map_err(refused)?;
    // A withdrawn `new` idea, by withdraw or by an erase that withdraws it, gives its set-aside reward back (slice R6).
    // Erasing an idea past `new` keeps its reward line as it is: a promise stays owed.
    if idea.status == IdeaStatus::New && to == IdeaStatus::Withdrawn {
        super::idea_reward_lines::on_give_back(sql, id, now)?;
    }
    if erase {
        exec(sql, "UPDATE idea SET title = NULL, description = NULL, erased_at = ?, status = ?, version = version + 1, updated_at = ?
            WHERE id = ?", vec![now.into(), to.name().into(), now.into(), id.into()])?;
        // Its files go with its text: removed and purged, names emptied. Their rows stay, naming them the idea's.
        take_off_all(sql, caller, id, now)?;
        scrub_kept_answers(sql, id)?;
    } else {
        exec(
            sql,
            "UPDATE idea SET status = ?, version = version + 1, updated_at = ? WHERE id = ?",
            vec![to.name().into(), now.into(), id.into()],
        )?;
    }
    if to != idea.status {
        status_change(sql, id, &caller.id, idea.status, to, now)?;
    }
    record(
        sql,
        if erase { IDEA_ERASED } else { IDEA_WITHDRAWN },
        &caller.id,
        id,
        Vec::new(),
        now,
    )?;
    full(sql, caller, &one(sql, id)?)
}

/// Scrubs the idea's text from every answer the room keeps for a replay (`idempotency`, 7 days), in the erasure's
/// transaction, so no replay hands it back: each answer about this idea, whoever's key it's kept under (the sender's submit
/// and edits, a triager's moves, archive and restore), loses its title and description and reads as erased, and each answer
/// that names it as a duplicate's target loses that title. The rows stay, so a retry still gets its first answer rather
/// than running again. Every Ideas answer names its idea at `$.id`; a block's answer has no text and no such ID.
fn scrub_kept_answers(sql: &SqlStorage, id: &str) -> R<()> {
    exec(
        sql,
        "UPDATE idempotency SET response_json = json_set(response_json, '$.title', NULL, '$.description', NULL, '$.erased', json('true'), '$.attachments', json('[]'))
           WHERE json_valid(response_json) AND json_extract(response_json, '$.id') = ?",
        vec![id.into()],
    )?;
    exec(
        sql,
        "UPDATE idempotency SET response_json = json_set(response_json, '$.duplicate_of.title', NULL)
           WHERE json_valid(response_json) AND json_extract(response_json, '$.duplicate_of.id') = ?",
        vec![id.into()],
    )
}

/// `archiveIdea` and `restoreIdea`: triagers hide an idea that isn't `new` from the inbox, or bring it back, at its current
/// `version`, never on their own idea (`self_triage`). Its status, history and task never change, and it stays readable by
/// its ID.
pub(super) fn handle_archive(
    sql: &SqlStorage,
    caller: &Caller,
    id: &str,
    body: &Value,
    archive: bool,
    now: i64,
) -> R<Value> {
    recheck_triage(caller)?;
    only_keys(body, &["version"])?;
    let version = version_of(body)?;
    let idea = one(sql, id)?;
    // One rule for every triager's act: never on their own idea.
    // The person who controls the agent that sent it may archive or restore it (PR 973's review), and nothing else.
    check_not_own(
        idea.submitter(),
        controller(sql, idea.id())?.as_deref(),
        &caller.id,
        true,
    )
    .map_err(refused)?;
    check_version(int(&idea.row["version"]), version).map_err(refused)?;
    check_archive_change(idea.state(), archive).map_err(refused)?;
    let (at, by) = if archive {
        (V::from(now), V::from(caller.id.as_str()))
    } else {
        (V::Null, V::Null)
    };
    exec(sql, "UPDATE idea SET archived_at = ?, archived_by = ?, version = version + 1, updated_at = ? WHERE id = ?",
        vec![at, by, now.into(), id.into()])?;
    record(
        sql,
        if archive {
            IDEA_ARCHIVED
        } else {
            IDEA_RESTORED
        },
        &caller.id,
        id,
        Vec::new(),
        now,
    )?;
    full(sql, caller, &one(sql, id)?)
}

/// `blockIdeaSender` and `unblockIdeaSender`: the room's owner or a human admin stops a person sending ideas here, or lets
/// them again. Never the owner or a human admin (ruling 35), and never an agent, which can't send any. It removes no place,
/// hides no idea and changes no triage. A change writes an audit entry and records an ID-only event; asking for what already
/// holds changes nothing.
pub(super) fn handle_block(
    sql: &SqlStorage,
    caller: &Caller,
    person: &str,
    block: bool,
    now: i64,
) -> R<Value> {
    require_person(caller)?;
    if !may_block(caller) {
        return Err(ApiError::not_allowed());
    }
    require_id(person)?;
    if person.starts_with(AGENT_ID_PREFIX) {
        return Err(ApiError::invalid_argument());
    }
    // As the room holds them now. Someone with no place here may still be blocked, so a block outlives a departure. Only a
    // new block asks: lifting one always may, so a block left on someone who has since become the owner or a human admin,
    // which doesn't apply to them, can still be cleared.
    if block {
        if let Some((kind, role)) = participant(sql, person)? {
            if !blockable(parse_kind(&kind), parse_role(&role)) {
                return Err(ApiError::not_allowed());
            }
        }
    }
    let held = !rows(
        sql,
        "SELECT person_id FROM idea_block WHERE person_id = ?",
        vec![person.into()],
    )?
    .is_empty();
    if held != block {
        if block {
            exec(
                sql,
                "INSERT INTO idea_block (person_id, blocked_by, blocked_at) VALUES (?, ?, ?)",
                vec![person.into(), caller.id.as_str().into(), now.into()],
            )?;
        } else {
            exec(
                sql,
                "DELETE FROM idea_block WHERE person_id = ?",
                vec![person.into()],
            )?;
        }
        let kind = if block { IDEA_BLOCKED } else { IDEA_UNBLOCKED };
        audit(
            sql,
            caller,
            kind,
            person,
            Some(json!({ "idea_blocked": held }).to_string()),
            Some(json!({ "idea_blocked": block }).to_string()),
            now,
        )?;
        record(sql, kind, &caller.id, person, Vec::new(), now)?;
    }
    Ok(json!({ "person_id": person, "blocked": block }))
}

// ---------- Attachments (IDEAS.md sections 3, 6 and 10; slice I5) ----------
//
// An idea's files are the room's ordinary uploads, through the same reservation, quota, scan and download path as every
// other, started by `createUpload` with `idea_id`. `idea_attachment` names each one with its idea from the moment its
// reservation is made, and its row stays while the room lives, so the file is always known as an idea's: never listed as
// an input asset and seen only by the idea's readers, its sender and triagers, until a triager links it to the task the idea
// is accepted into. Then whoever sees that task sees it too, as an input asset of the task. People only, as everything here.

/// `idea_id` from a `createUpload` body, if the upload is an idea's. Anything but a string is refused.
pub(super) fn upload_idea(body: &Value) -> R<Option<String>> {
    match body.get("idea_id") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(id)) => Ok(Some(id.clone())),
        Some(_) => Err(ApiError::invalid_argument()),
    }
}

/// The idea a file belongs to, if it's an idea's.
pub(super) fn idea_of_file(sql: &SqlStorage, object: &str) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT idea_id FROM idea_attachment WHERE asset_id = ?",
        vec![object.into()],
    )?
    .first()
    .and_then(|row| text(&row["idea_id"])))
}

/// Whether the caller may add a file to this idea, or go on sending one: its sender, a person, while it's `new`, not
/// archived and not erased, as for editing. Asked when the upload is made and at the start and end of every attempt, so an
/// idea triaged, withdrawn or erased meanwhile stops the upload. Whether Ideas is on isn't asked, as an edit doesn't.
pub(super) fn may_attach(sql: &SqlStorage, caller: &Caller, idea: &str) -> R<()> {
    require_person(caller)?;
    let found = visible(sql, caller, idea)?;
    if caller.id != found.submitter() {
        return Err(ApiError::not_allowed());
    }
    check_editable(found.state()).map_err(refused)
}

/// Refuses a file that would take the idea past 3 files or 100 MB together. Files still arriving count until their grant
/// ends; removed, blocked and failed ones don't.
pub(super) fn require_room_for_file(sql: &SqlStorage, idea: &str, size: u64, now: i64) -> R<()> {
    let held = rows(
        sql,
        "SELECT count(*) AS n, COALESCE(SUM(o.size), 0) AS bytes FROM idea_attachment a JOIN stored_object o ON o.id = a.asset_id
           WHERE a.idea_id = ? AND o.state NOT IN ('removed', 'blocked', 'failed') AND (o.state <> 'uploading' OR o.upload_expires_at > ?)",
        vec![idea.into(), now.into()],
    )?;
    let row = held.first();
    let count = row.map_or(0, |r| int(&r["n"])).max(0) as usize;
    let bytes = row.map_or(0, |r| int(&r["bytes"])).max(0) as u64;
    podster_core::ideas::check_attachment(count, bytes, size).map_err(refused)
}

/// Records the new upload as the idea's, in `createUpload`'s transaction.
pub(super) fn attach(sql: &SqlStorage, idea: &str, object: &str) -> R<()> {
    exec(
        sql,
        "INSERT INTO idea_attachment (idea_id, asset_id) VALUES (?, ?)",
        vec![idea.into(), object.into()],
    )
}

/// How much of an idea's file the caller gets: all of it for whoever may read the idea now, and for whoever can see a task it
/// was linked to on acceptance; nothing for anyone else, an agent included unless such a task shows it to them.
pub(super) fn file_view(
    sql: &SqlStorage,
    caller: &Caller,
    object: &str,
    idea: &str,
) -> R<podster_policy::files::FileView> {
    use podster_policy::files::FileView;
    if caller.role == Role::None {
        return Ok(FileView::Hidden);
    }
    if person_only(caller) {
        if let Some(row) = rows(
            sql,
            "SELECT submitter_id FROM idea WHERE id = ?",
            vec![idea.into()],
        )?
        .first()
        {
            if may_read(caller, row["submitter_id"].as_str().unwrap_or_default()) {
                return Ok(FileView::Full);
            }
        }
    }
    let linked = super::asset_links::linked_tasks(sql, object)?;
    Ok(if linked.iter().any(|task| can_see_task(caller, task)) {
        FileView::Full
    } else {
        FileView::Hidden
    })
}

/// The idea's files that weren't removed, oldest first, as the caller may see each.
fn attachments(sql: &SqlStorage, caller: &Caller, idea: &str) -> R<Value> {
    let found = rows(
        sql,
        "SELECT o.id, o.name, o.size, o.sha256, o.media_type, o.state, o.object_key, o.uploaded_by, o.for_task, o.removed_at, o.removed_by
           FROM idea_attachment a JOIN stored_object o ON o.id = a.asset_id
           WHERE a.idea_id = ? AND o.state <> 'removed' ORDER BY o.created_at, o.id",
        vec![idea.into()],
    )?;
    let mut shown = Vec::new();
    for row in &found {
        if let Some(file) = super::downloads::file_json(sql, caller, row)? {
            shown.push(file);
        }
    }
    Ok(json!(shown))
}

/// Scrubs a file's name from every answer kept for a replay: the `createUpload` answer that names it as `$.id`, and every
/// answer about its idea (`$.id` the idea) that lists it in `$.attachments`, which loses that entry (IDEAS.md section 11.5).
fn scrub_file_answers(sql: &SqlStorage, idea: &str, object: &str) -> R<()> {
    exec(
        sql,
        "UPDATE idempotency SET response_json = json_set(response_json, '$.name', '')
           WHERE json_valid(response_json) AND json_extract(response_json, '$.id') = ?",
        vec![object.into()],
    )?;
    exec(
        sql,
        "UPDATE idempotency SET response_json = json_set(response_json, '$.attachments',
             (SELECT json_group_array(json(value)) FROM json_each(response_json, '$.attachments') WHERE json_extract(value, '$.id') IS NOT ?))
           WHERE json_valid(response_json) AND json_extract(response_json, '$.id') = ? AND json_type(response_json, '$.attachments') = 'array'",
        vec![object.into(), idea.into()],
    )
}

/// Forgets the files of ideas whose upload never finished and was dropped (`objects::drop_upload`, `objects::drop_uploads_of`,
/// `removal::drop_abandoned`): no `stored_object` row is left, so there is no file to mark as an idea's. Each such row goes,
/// and the dropped upload's name is scrubbed from kept answers, in the dropping transaction.
pub(super) fn forget_dropped(sql: &SqlStorage) -> R<()> {
    let gone = rows(
        sql,
        "SELECT idea_id, asset_id FROM idea_attachment a WHERE NOT EXISTS (SELECT 1 FROM stored_object o WHERE o.id = a.asset_id)",
        vec![],
    )?;
    for row in &gone {
        let (idea, object) = (
            row["idea_id"].as_str().unwrap_or_default(),
            row["asset_id"].as_str().unwrap_or_default(),
        );
        scrub_file_answers(sql, idea, object)?;
        exec(
            sql,
            "DELETE FROM idea_attachment WHERE idea_id = ? AND asset_id = ?",
            vec![idea.into(), object.into()],
        )?;
    }
    Ok(())
}

/// Takes one file off the idea: its bytes removed and purged as the upload policy purges, its name emptied, and its name
/// scrubbed from every answer kept for a replay. The row naming it stays, so it's never read as an input asset.
fn take_off(sql: &SqlStorage, caller: &Caller, idea: &str, object: &str, now: i64) -> R<()> {
    super::removal::remove(
        sql,
        &super::removal::Remover {
            id: &caller.id,
            kind: kind_name(caller),
        },
        object,
        now,
    )?;
    exec(
        sql,
        "UPDATE stored_object SET name = '' WHERE id = ?",
        vec![object.into()],
    )?;
    scrub_file_answers(sql, idea, object)
}

/// Takes every file off an erased idea, in the erasure's transaction.
fn take_off_all(sql: &SqlStorage, caller: &Caller, idea: &str, now: i64) -> R<()> {
    // An upload dropped before it finished has no file left to take off; its row goes and its name is scrubbed.
    forget_dropped(sql)?;
    let found = rows(
        sql,
        "SELECT a.asset_id FROM idea_attachment a JOIN stored_object o ON o.id = a.asset_id WHERE a.idea_id = ?",
        vec![idea.into()],
    )?;
    for row in &found {
        take_off(
            sql,
            caller,
            idea,
            row["asset_id"].as_str().unwrap_or_default(),
            now,
        )?;
    }
    Ok(())
}

/// `removeIdeaAttachment`: its sender takes a file off their `new` idea. Taking off one that's already gone answers the same.
pub(super) fn handle_detach(
    sql: &SqlStorage,
    caller: &Caller,
    idea: &str,
    object: &str,
    now: i64,
) -> R<Value> {
    may_attach(sql, caller, idea)?;
    // An upload dropped before it finished has no file left: its row goes first, and it then answers as not the idea's.
    forget_dropped(sql)?;
    if idea_of_file(sql, object)?.as_deref() != Some(idea) {
        return Err(super::downloads::file_not_found());
    }
    take_off(sql, caller, idea, object, now)?;
    full(sql, caller, &one(sql, idea)?)
}

/// The files a triager ticked to link to the task an idea is accepted into: each one of this idea's, at most its three.
fn ticked(body: &Value) -> R<Vec<String>> {
    let Some(listed) = body.get("attachments") else {
        return Ok(Vec::new());
    };
    let listed = listed
        .as_array()
        .filter(|l| l.len() <= podster_core::ideas::MAX_ATTACHMENTS)
        .ok_or_else(ApiError::invalid_argument)?;
    let mut ids: Vec<String> = Vec::new();
    for id in listed {
        let id = id.as_str().ok_or_else(ApiError::invalid_argument)?;
        require_id(id)?;
        if ids.iter().any(|seen| seen == id) {
            return Err(ApiError::invalid_argument());
        }
        ids.push(id.to_string());
    }
    Ok(ids)
}

/// Links the ticked files to the task, as `linkFile` links an input asset, in the accept's transaction.
fn link_ticked(
    sql: &SqlStorage,
    caller: &Caller,
    idea: &str,
    files: &[String],
    task: &str,
    now: i64,
) -> R<()> {
    if files.is_empty() {
        return Ok(());
    }
    let task = load_task(sql, task)?.ok_or_else(ApiError::task_not_found)?;
    for file in files {
        if idea_of_file(sql, file)?.as_deref() != Some(idea) {
            return Err(super::downloads::file_not_found());
        }
        super::asset_links::link_idea_file(sql, caller, file, &task, now)?;
    }
    Ok(())
}
