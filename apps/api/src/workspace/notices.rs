//! A room's side of personal notifications (issue 790, proposed in ARCHITECTURE.md "Personal notifications"): who a
//! message mentions, decided when it's sent, and whether a person may still see each item from this room, decided
//! each time they read their list. The items themselves live in the person's own Principal, as IDs only.

use super::*;

/// The Worker's call when a person reads their notifications. Never a public route: the Worker sets this path.
pub(super) const INTERNAL_NOTICE_CHECK: &str = "/internal/notice-check";

/// People one message may mention, so a message can't notify a crowd.
const MAX_MENTIONS: usize = 10;
/// Items one check may ask about: a page's worth.
const MAX_CHECKED: usize = 50;

/// The people a message mentions, from its optional `mentions` list of principal IDs. The body is never parsed for names.
/// Only a person who is a current participant, isn't the sender, and may read this task's thread now counts. Anyone
/// else is dropped without saying so, so the list can't be used to learn who sees a task.
pub(super) fn mentioned(
    sql: &SqlStorage,
    sender: &str,
    task: &Task,
    body: &Value,
) -> R<Vec<String>> {
    let Some(listed) = body.get("mentions").filter(|v| !v.is_null()) else {
        return Ok(Vec::new());
    };
    let listed = listed.as_array().ok_or_else(ApiError::invalid_argument)?;
    if listed.len() > MAX_MENTIONS {
        return Err(ApiError::invalid_argument());
    }
    let mut people: Vec<String> = Vec::new();
    for id in listed {
        let id = id.as_str().ok_or_else(ApiError::invalid_argument)?;
        if !crate::valid_id(id) {
            return Err(ApiError::invalid_argument());
        }
        if id == sender || id.starts_with(crate::AGENT_ID_PREFIX) || people.iter().any(|p| p == id)
        {
            continue;
        }
        if reads_thread(&caller_now(sql, id)?, task) {
            people.push(id.to_string());
        }
    }
    Ok(people)
}

/// Whether someone may read the task and its thread, as `get_task` would show it to them now.
fn reads_thread(caller: &Caller, task: &Task) -> bool {
    caller.kind == PrincipalKind::Person
        && caller.role != Role::None
        && authorize_task(caller, task, TaskAction::Read) == Verdict::Allow
        && task_view(caller, task).conversation
}

/// For each item asked about, in order, whether the caller may see it now. A review request needs the task to be readable;
/// a mention, its thread too; an approval, that the caller still holds release authority here and the release exists.
/// An Ideas item needs the idea to be one the caller may read now, as `ideas::notice_visible` says. A paid-task item (issue
/// 846, slice P9b) needs the caller to be its record's payer while it still asks for something they can do, and a fund
/// item the event of the task's current offer, as `payment_notices::notice_visible` says; `payments` is `PAID_TASKS`, or `None` while the key isn't a test key, when none
/// shows. A `test_report` needs the caller to be the task's requester who may read its reports now, as
/// `testing::notice_visible` says. Anything else, or an item naming nothing here, isn't visible. The room resolved the caller already, as any read
/// does, so someone no longer in it never gets here.
pub(super) fn check(
    sql: &SqlStorage,
    who: &Participant,
    body: &Value,
    payments: Option<bool>,
) -> R<Value> {
    let items = body["items"]
        .as_array()
        .filter(|items| items.len() <= MAX_CHECKED)
        .ok_or_else(ApiError::invalid_argument)?;
    let caller = &who.caller;
    let mut visible = Vec::with_capacity(items.len());
    for item in items {
        let task = match item["task_id"].as_str() {
            Some(id) if crate::valid_id(id) => load_task(sql, id)?,
            _ => None,
        };
        let shown = match item["kind"].as_str() {
            Some(store::NOTICE_REVIEW_REQUEST) => task.as_ref().is_some_and(|task| {
                caller.role != Role::None
                    && authorize_task(caller, task, TaskAction::Read) == Verdict::Allow
            }),
            Some(store::NOTICE_MENTION) => {
                task.as_ref().is_some_and(|task| reads_thread(caller, task))
            }
            Some(store::NOTICE_APPROVAL) => {
                podster_policy::release::holds_release_authority(caller.kind, caller.role, true)
                    && match item["release_id"].as_str() {
                        Some(release) if crate::valid_id(release) => !rows(
                            sql,
                            "SELECT id FROM release WHERE id = ?",
                            vec![release.into()],
                        )?
                        .is_empty(),
                        _ => false,
                    }
            }
            Some(store::NOTICE_WORK_LOG_REVIEW) => {
                super::work_log::notice_visible(sql, caller, task.as_ref(), now_ms())?
            }
            Some(store::NOTICE_TEST_REPORT) => {
                super::testing::notice_visible(sql, caller, task.as_ref())?
            }
            Some(kind) if store::IDEA_NOTICES.contains(&kind) => {
                super::ideas::notice_visible(sql, caller, kind, item["idea_id"].as_str())?
            }
            Some(kind) if podster_core::payment_notices::Notice::from_kind(kind).is_some() => {
                match payments {
                    Some(on) => super::payment_notices::notice_visible(
                        sql,
                        caller,
                        kind,
                        item["event_id"].as_str(),
                        task.as_ref(),
                        on && !super::payments::is_public(sql)?,
                    )?,
                    None => false,
                }
            }
            _ => false,
        };
        visible.push(shown);
    }
    Ok(json!({ "visible": visible }))
}
