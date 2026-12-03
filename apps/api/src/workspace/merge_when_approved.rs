//! "Merge when approved" (the owner's decisions of 2026-12-03; ruling 28): a room switch, its owner's alone, that makes
//! approving a task also ask for its merge, or in a room on a working copy its send to GitHub, in the approval's own
//! command transaction.
//!
//! It adds no merge path. The approval asks through [`merges::request`], the same command `merge_task` runs, for the
//! approver, with the approved submission and its commit, so every rule of a merge applies as if the approver had asked
//! right after approving: they must be able to merge themselves (the room's owner, or a live `merge` grant of their own),
//! the review must be independent of the submitter or a self-reviewed merge as decision 186 allows, the commit must be the
//! approved one, and the repository ready. A self-reviewed merge in a public room needs its owner's acknowledgement, which
//! an approval never carries, so it is never asked for this way. Anything refused leaves the approval standing alone,
//! records `merge.not_requested_on_approval` with the refusal's code as its reason, IDs only, and asks for nothing.
//!
//! The switch is a row once the owner changed it. With none, it's on for a working copy of the person's own repository
//! and off for a managed one ([`podster_core::repo_merge::merge_when_approved`]).
use super::*;
use podster_policy::repositories::authorize_merge_setting;

/// The switch's event, for everyone in the room. IDs only.
pub(super) const CHANGED: &str = "room.merge_when_approved_changed";
/// What an approval records when the switch is on and it asked for no merge, with the refusal's code as its reason.
pub(super) const NOT_REQUESTED: &str = "merge.not_requested_on_approval";
/// The reason when what an approval's merge rests on couldn't be read before its transaction.
const STANDING_UNKNOWN: &str = "standing_unknown";

/// Whether the room's "Merge when approved" is on now: its owner's setting, or the default from its link.
pub(super) fn enabled(sql: &SqlStorage) -> R<bool> {
    let set = rows(
        sql,
        "SELECT merge_when_approved FROM merge_approval_setting",
        vec![],
    )?
    .first()
    .map(|row| int(&row["merge_when_approved"]) == 1);
    let upstream = !rows(
        sql,
        "SELECT 1 AS up FROM repo_link_source s JOIN repo_link l ON l.id = s.link_id WHERE l.provider = 'github' AND s.source = 'upstream'",
        vec![],
    )?
    .is_empty();
    Ok(podster_core::repo_merge::merge_when_approved(set, upstream))
}

/// `PUT merge-when-approved { policy_version, merge_when_approved }`: the room's owner switches it, alone. It moves
/// `policy_version` and writes an audit entry, as every room setting does, and records [`CHANGED`] for everyone in the
/// room, notifying the room's managers. Saving the value already there changes nothing. Merges already asked for are
/// untouched either way.
pub(super) fn handle_switch(sql: &SqlStorage, caller: &Caller, body: &Value, now: i64) -> R<Value> {
    authorize_merge_setting(caller).map_err(repositories::denied)?;
    require_policy_version(sql, body)?;
    // No other field is taken, so a misspelled one is never silently ignored.
    if body.as_object().is_none_or(|fields| {
        fields
            .keys()
            .any(|key| key != "policy_version" && key != "merge_when_approved")
    }) {
        return Err(ApiError::invalid_argument());
    }
    let on = body
        .get("merge_when_approved")
        .and_then(Value::as_bool)
        .ok_or_else(ApiError::invalid_argument)?;
    let prior = enabled(sql)?;
    if prior != on {
        exec(
            sql,
            "INSERT INTO merge_approval_setting (singleton, merge_when_approved, changed_by, changed_at) VALUES (1, ?1, ?2, ?3)
               ON CONFLICT (singleton) DO UPDATE SET merge_when_approved = ?1, changed_by = ?2, changed_at = ?3",
            vec![flag(on), caller.id.as_str().into(), now.into()],
        )?;
        audit(
            sql,
            caller,
            "merge_when_approved.changed",
            "workspace",
            Some(json!({ "merge_when_approved": prior }).to_string()),
            Some(json!({ "merge_when_approved": on }).to_string()),
            now,
        )?;
        record_event(
            sql,
            CHANGED,
            &caller.id,
            None,
            &Transition::NONE,
            roles::room_managers(sql, &caller.id)?,
            now,
        )?;
    }
    let version = rows(sql, "SELECT policy_version FROM workspace", vec![])?
        .first()
        .map_or(0, |row| int(&row["policy_version"]));
    Ok(json!({ "merge_when_approved": on, "policy_version": version }))
}

/// What the approval's route read, before its transaction, for a merge the approval may ask for: what `merge_task`'s
/// route reads for the same approver. `NotRead` when nothing was, because the switch was off or managed repositories are,
/// or a read couldn't answer.
#[derive(Default)]
pub(super) enum Reads {
    #[default]
    NotRead,
    Read(merges::Asked),
}

impl Workspace {
    /// The reads for [`after_approval`], spent only on an approval in a room with managed repositories on and the switch
    /// on now. The transaction decides again from its own rows, and a read that couldn't answer asks for nothing.
    pub(super) async fn approval_merge_reads(
        &self,
        identity: &Identity,
        who: &Participant,
        task_id: &str,
        verb: &str,
        switched_on: bool,
    ) -> Reads {
        let sql = self.state.storage().sql();
        if verb != "verify" || !switched_on || !enabled(&sql).unwrap_or(false) {
            return Reads::NotRead;
        }
        let Some(giver) = self.merge_giver(&identity.id, task_id).await else {
            return Reads::NotRead;
        };
        let Ok(controller_holds) = self.controller_holds(identity, who).await else {
            return Reads::NotRead;
        };
        Reads::Read(merges::Asked {
            giver,
            caller_person: changes::controller_of(identity),
            controller_holds,
            configured: self.merge_config(&sql).is_some(),
        })
    }
}

/// After an approval, in its transaction: with the switch on, asks for the approved task's merge as its approver, through
/// `merge_task`'s own command, or records why it didn't. Nothing for a task with no repository or a no-code task, with the
/// switch off, or with managed repositories off. A refusal is never the approval's: only a storage failure ends the command.
pub(super) fn after_approval(
    sql: &SqlStorage,
    who: &Participant,
    task: &Task,
    switched_on: bool,
    reads: Reads,
    now: i64,
) -> R<()> {
    if !switched_on || !task.is_code_task() || !enabled(sql)? {
        return Ok(());
    }
    let reason = match reads {
        Reads::NotRead => STANDING_UNKNOWN,
        Reads::Read(asked) => {
            let body = json!({
                "submission_no": task.approved_submission_no,
                "commit_sha": task.submission_commit,
            });
            match merges::request(sql, who, &task.id, &body, &asked, now) {
                Ok(_) => return Ok(()),
                // A refusal is decided before the merge request writes anything, so nothing of it is left behind.
                Err(error) => match error.code() {
                    Some(code) => code,
                    None => return Err(error),
                },
            }
        }
    };
    record_event(
        sql,
        NOT_REQUESTED,
        &who.caller.id,
        Some(&task.id),
        &Transition {
            reason: Some(reason),
            ..Transition::NONE
        },
        Vec::<String>::new(),
        now,
    )
}
