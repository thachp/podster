//! The room's own release records, newest first (`listReleases`, `GET /v1/workspaces/{ws}/releases`; the architect's
//! ruling of 2026-11-29), for Ship's History.
//!
//! **Who** is `podster_policy::release::authorize_release_list`: a person in the room who isn't a guest. An agent never
//! gets here, since the Worker refuses it by its kind first. **Which records** is `lists_release`, record by record:
//! only a release of a task whose change the caller is shown, exactly as a task's release status decides
//! (`podster_policy::repositories::sees_task_change`). **Release numbers** (r1, r2…), from the release table's own order,
//! only to whoever sees the whole room, who is listed every record, so no gap between two numbers counts a release
//! hidden from them. As every read here, nobody's `Principal` is asked and nothing is granted: a rollback is still
//! `rollbackRelease`'s, which decides again.
//!
//! **What** is production's releases only, never a preview's (the preview is `getPreview`'s): IDs, a commit, codes and
//! times, and nothing anyone wrote. A state is said as a task's release status says it (`live` is
//! `awaiting_confirmation`), and `served` is that status's own rule for one release
//! (`podster_core::release_status::attempt_served`), on the content domain's stop, read only when some release could be
//! served. A read: nothing is written or logged.
use super::*;
use podster_core::release::ReleaseState;
use podster_core::release_status::{
    attempt_served, release_state_from_name, HostHeld, ReleaseStatusState, StopSeen,
};
use podster_policy::release::{authorize_release_list, lists_release, ReleaseListView};

/// Before the first page: newer than any release a room could hold.
const NEWEST: i64 = 9_007_199_254_740_991;

/// The room's default host, as its own rows set it: the script it serves.
fn default_script(sql: &SqlStorage) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT script_name FROM serve_state WHERE kind = 'default' AND host NOT IN (SELECT host FROM serve_retired)",
        vec![],
    )?
    .first()
    .and_then(|row| text(&row["script_name"])))
}

fn room_release_on(sql: &SqlStorage) -> R<bool> {
    Ok(rows(sql, "SELECT enabled FROM release_config", vec![])?
        .first()
        .is_some_and(|row| int(&row["enabled"]) == 1))
}

fn room_public(sql: &SqlStorage) -> R<bool> {
    Ok(rows(sql, "SELECT visibility FROM workspace", vec![])?
        .first()
        .is_some_and(|row| row["visibility"].as_str() == Some("public")))
}

/// Whether any production release could be said served now, by the room's rows: release on in the room, the room
/// public, and a release recorded `served` whose script the default host is set to. Only then is the stop read.
pub(super) fn could_be_served(sql: &SqlStorage) -> R<bool> {
    let Some(script) = default_script(sql)? else {
        return Ok(false);
    };
    Ok(room_release_on(sql)?
        && room_public(sql)?
        && !rows(
            sql,
            &format!(
                "SELECT id FROM release WHERE state = 'served' AND script_name = ? AND {} LIMIT 1",
                super::preview::NOT_PREVIEW
            ),
            vec![script.as_str().into()],
        )?
        .is_empty())
}

/// What says whether one production release is what the room serves now, read once a request: the room's own rows and
/// the content domain's stop as read (or not). `listReleases`' `served` and `listTaskTestVersions`' `live` both ask it,
/// so the two never disagree about one release.
pub(super) struct ServedNow {
    script: Option<String>,
    held: bool,
    app_suspended: bool,
    room_public: bool,
    room_on: bool,
    stop: StopSeen,
}

impl ServedNow {
    pub(super) fn read(sql: &SqlStorage, stop: StopSeen) -> R<ServedNow> {
        Ok(ServedNow {
            script: default_script(sql)?,
            held: rows(sql, "SELECT cause FROM release_hold", vec![])?
                .first()
                .is_some_and(|row| !row["cause"].is_null()),
            app_suspended: super::takedown::app_suspended(sql)?,
            room_public: room_public(sql)?,
            room_on: room_release_on(sql)?,
            stop,
        })
    }

    /// Whether a release in `state` with `script_name` is served now: release on in the room, and core's
    /// `attempt_served` on the room's default host.
    pub(super) fn of(&self, state: ReleaseState, script_name: Option<&str>) -> bool {
        let host = HostHeld {
            default_script: self.script.as_deref(),
            held: self.held,
            app_suspended: self.app_suspended,
            room_public: self.room_public,
            stop: self.stop,
        };
        self.room_on && attempt_served(state, script_name, &host)
    }
}

impl Workspace {
    /// The content domain's stop, for `served`: read only for a caller who may list releases, and only while some
    /// release could be served; unasked, it reads as stopped, so nothing is said served on a guess.
    pub(super) async fn release_list_stop(
        &self,
        sql: &SqlStorage,
        who: &Participant,
    ) -> R<StopSeen> {
        authorize_release_list(&who.caller).map_err(super::release_config::denial)?;
        if !could_be_served(sql).unwrap_or(true) {
            return Ok(StopSeen::Unread);
        }
        Ok(match crate::content_stop::read_from(&self.env).await {
            crate::content_stop::Stop::Clear => StopSeen::Clear,
            crate::content_stop::Stop::Stopped => StopSeen::Stopped,
            crate::content_stop::Stop::Unreadable => StopSeen::Unread,
        })
    }
}

/// Whether one release record is listed to the caller, by its task as the room holds it now.
fn listed(sql: &SqlStorage, who: &Participant, task_id: Option<&str>) -> R<bool> {
    let task = match task_id {
        Some(id) => load_task(sql, id)?,
        None => None,
    };
    Ok(lists_release(&who.caller, task.as_ref()))
}

/// `GET releases`: a page of 50, newest first, as `{ releases, next_cursor }`. The cursor is the last release's ID,
/// which resumes only a release this list would show the caller; anything else is `invalid_argument`.
pub(super) fn read(sql: &SqlStorage, who: &Participant, url: &Url, stop: StopSeen) -> R<Value> {
    let view = authorize_release_list(&who.caller).map_err(super::release_config::denial)?;
    let cursor = super::cursor::resume(sql, url, "cursor", "release", "-seq", None, |id| {
        let found = rows(
            sql,
            &format!(
                "SELECT task_id FROM release WHERE id = ? AND {}",
                super::preview::NOT_PREVIEW
            ),
            vec![id.into()],
        )?;
        match found.first() {
            Some(row) => listed(sql, who, text(&row["task_id"]).as_deref()),
            None => Ok(false),
        }
    })?;
    let start = match cursor {
        super::cursor::Resume::Start => -NEWEST,
        super::cursor::Resume::After(position) => position,
    };
    let served_now = ServedNow::read(sql, stop)?;
    let numbered = view == ReleaseListView::Numbered;
    // Narrowed to the caller's own tasks when they don't see the whole room, and checked again row by row.
    let query = format!(
        "SELECT -r.seq AS position, r.id, r.task_id, r.commit_sha, r.state, r.script_name, r.requested_at, r.approved_at,
                r.served_at, r.finished_at, r.failure_code,
                b.rollback_to, (SELECT task_id FROM release WHERE id = b.rollback_to) AS rollback_task,
                (SELECT COUNT(*) FROM release p WHERE p.seq <= r.seq
                    AND p.id NOT IN (SELECT release_id FROM release_environment WHERE environment = 'preview')) AS number
           FROM release r LEFT JOIN release_rollback b ON b.release_id = r.id
          WHERE r.seq < ? AND {}
            AND (? = 0 OR r.task_id IN (SELECT id FROM task WHERE requester_id = ? OR assignee_id = ? OR reviewer_id = ?))
          ORDER BY r.seq DESC LIMIT ?",
        super::preview::NOT_PREVIEW_R
    );
    let caller = who.caller.id.as_str();
    let (releases, next) = super::cursor::page(
        sql,
        start,
        |position| {
            rows(
                sql,
                &query,
                vec![
                    (-position).into(),
                    i64::from(!numbered).into(),
                    caller.into(),
                    caller.into(),
                    caller.into(),
                    (PAGE_SIZE + 1).into(),
                ],
            )
        },
        |row| {
            if !listed(sql, who, row["task_id"].as_str())? {
                return Ok(None);
            }
            // A stored state the room doesn't recognise refuses the read: it is never guessed at, and never served.
            let state = row["state"]
                .as_str()
                .and_then(release_state_from_name)
                .ok_or_else(|| ApiError::internal("release state unknown"))?;
            // The release a rollback rolls back to is named only to whoever is listed it too. A rollback releases its
            // target's task, so this only matters for rows no command writes, and keeps every ID to the same rule.
            let rollback_to = match text(&row["rollback_to"]) {
                Some(target) if listed(sql, who, row["rollback_task"].as_str())? => Some(target),
                _ => None,
            };
            let served = served_now.of(state, row["script_name"].as_str());
            Ok(Some(json!({
                "id": text(&row["id"]),
                "number": if numbered { json!(int(&row["number"])) } else { Value::Null },
                "task_id": text(&row["task_id"]),
                "commit_sha": text(&row["commit_sha"]),
                "state": ReleaseStatusState::of(state).name(),
                "served": served,
                "requested_at": int(&row["requested_at"]),
                "approved_at": row["approved_at"].as_i64(),
                // When Podster saw it served, its marker back on the app's address: when it went live. Kept after it is
                // replaced or taken off, whose time is `finished_at`.
                "served_at": row["served_at"].as_i64(),
                "finished_at": row["finished_at"].as_i64(),
                "rollback_to": rollback_to,
                "failure_code": text(&row["failure_code"]).filter(|_| state == ReleaseState::Failed),
            })))
        },
    )?;
    Ok(json!({ "releases": releases, "next_cursor": next }))
}
