//! F-6's three rulesets on a link set up before them (the M7 security review's F-6; `docs/spec/AGENT-TOKEN-RULESETS.md`,
//! ruling 130): the backfill, in the read-back that already runs (`Workspace::readiness`: daily, before a token or a
//! send, and an operator's recheck).
//!
//! - **Only while `branch_rules_at` is unset** (room step `repo_link_branch_rules`). A new link has it set at setup,
//!   which made all three. While it is unset, readiness doesn't need the three (`Expected::backfill`), and the read-back
//!   adds whichever are still missing, one call each, and only when everything else reads ready (`core`'s
//!   `missing_steps`). It adds, never edits: one that is there and different is judged as it is.
//! - **Set once all three read back exactly**, judged with the backfill off. After that, a missing or changed one is
//!   `ruleset_missing`, `ruleset_differs` or `bypass_differs`, as for any other ruleset, so a rule someone removed is never
//!   silently put back.
//! - **A failed add** leaves the link as it was judged, logged by IDs and the HTTP status. From the third pass in a row
//!   with one (`core::provisioning::backfill_failing`), operators are told by the finding `branch_rules_backfill_failing`,
//!   about the room by its ID, on each such pass. A pass whose adds all succeeded starts the count again.
//! - **A working copy** gets the same three, but only the copy the room's own request's accepted fork recorded is ever
//!   written, by the provenance rule the read-back's one repair already follows.
use super::*;
use crate::github::{Described, Failure, GitHubApp, Provider};
use podster_core::provisioning::{
    backfill_failing, missing_steps, verify_ready, Expected, Observed,
};

/// Erased with a deleted room's content (`room_delete::erase_if_due`), before the core tables and before `repo_link`,
/// which its rows name: when a link's three rulesets read back, and a count. IDs, times and a count only.
pub(super) const ERASED: &[&str] = &["repo_link_branch_rules"];

/// The finding operators are told of a backfill that keeps failing, about the room by its ID.
const BACKFILL_FAILING: &str = "branch_rules_backfill_failing";

type ReadBack = std::result::Result<(Observed, Described), Failure>;

/// Whether the link on `repo_id` is still being backfilled: it has no row here, or its `branch_rules_at` is unset. A room
/// that can't say answers an error, which its callers take as a read that couldn't be made: never as backfilling, which
/// would stop readiness requiring the three (the architect's review of PR 1323).
pub(super) fn backfill_due(sql: &SqlStorage, repo_id: i64) -> R<bool> {
    // Test builds only: the room can't read its backfill record while it holds `test_branch_rules_unreadable`.
    #[cfg(feature = "failpoints")]
    if !rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_branch_rules_unreadable'",
        vec![],
    )?
    .is_empty()
    {
        return Err(ApiError::internal("test: backfill record unreadable"));
    }
    Ok(rows(
        sql,
        "SELECT 1 AS set_at FROM repo_link_branch_rules b JOIN repo_link l ON l.id = b.link_id
         WHERE l.provider_repo_id = ? AND b.branch_rules_at IS NOT NULL",
        vec![repo_id.into()],
    )?
    .is_empty())
}

thread_local! {
    /// The links a backfill pass is adding to now, by room and repository: a second readiness pass in the same object skips
    /// the backfill while one runs, so two passes never add the same ruleset twice (the architect's review of PR 1323).
    static IN_FLIGHT: std::cell::RefCell<std::collections::HashSet<(String, i64)>> = Default::default();
}

/// A backfill pass's hold on its link, given back when the pass ends however it ends, a dropped future included.
struct InFlight((String, i64));

impl InFlight {
    /// The hold, or `None` while another pass holds the link.
    fn take(room: &str, repo_id: i64) -> Option<InFlight> {
        let key = (room.to_string(), repo_id);
        IN_FLIGHT
            .with(|held| held.borrow_mut().insert(key.clone()))
            .then_some(InFlight(key))
    }
}

impl Drop for InFlight {
    fn drop(&mut self) {
        IN_FLIGHT.with(|held| held.borrow_mut().remove(&self.0));
    }
}

/// Records that the link `link_id` carries all three exactly, now: at setup, which made them, and when a backfill's
/// read-back finds them so.
pub(super) fn mark_set(sql: &SqlStorage, link_id: &str, now: i64) -> R<()> {
    exec(
        sql,
        "INSERT INTO repo_link_branch_rules (link_id, branch_rules_at, failed_passes) VALUES (?1, ?2, 0)
           ON CONFLICT (link_id) DO UPDATE SET branch_rules_at = COALESCE(branch_rules_at, ?2), failed_passes = 0",
        vec![link_id.into(), now.into()],
    )
}

/// What one backfill pass came to.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Pass {
    /// All three read back exactly: `branch_rules_at` is set.
    Complete,
    /// An add failed, with the call's HTTP status (0 for no answer).
    Failed(u16),
    /// Every add asked for succeeded, or none was asked for, and the three don't all read back yet.
    Pending,
}

/// The room's bookkeeping for one pass on the link on `repo_id`. Answers whether operators are told.
fn settle(sql: &SqlStorage, repo_id: i64, pass: Pass, now: i64) -> R<bool> {
    let Some(link) = rows(
        sql,
        "SELECT id FROM repo_link WHERE provider_repo_id = ?",
        vec![repo_id.into()],
    )?
    .first()
    .and_then(|row| text(&row["id"])) else {
        return Ok(false);
    };
    match pass {
        Pass::Complete => {
            mark_set(sql, &link, now)?;
            Ok(false)
        }
        Pass::Pending => {
            exec(
                sql,
                "UPDATE repo_link_branch_rules SET failed_passes = 0 WHERE link_id = ? AND branch_rules_at IS NULL",
                vec![link.as_str().into()],
            )?;
            Ok(false)
        }
        Pass::Failed(_) => {
            exec(
                sql,
                "INSERT INTO repo_link_branch_rules (link_id, branch_rules_at, failed_passes) VALUES (?, NULL, 1)
                   ON CONFLICT (link_id) DO UPDATE SET failed_passes = failed_passes + 1 WHERE branch_rules_at IS NULL",
                vec![link.as_str().into()],
            )?;
            let failed = rows(
                sql,
                "SELECT failed_passes FROM repo_link_branch_rules WHERE link_id = ? AND branch_rules_at IS NULL",
                vec![link.as_str().into()],
            )?
            .first()
            .map_or(0, |row| int(&row["failed_passes"]));
            Ok(backfill_failing(failed))
        }
    }
}

impl Workspace {
    /// One backfill pass on a read-back, when `expected.backfill`: adds whichever of F-6's three are still missing, if
    /// `may_write` and everything else reads ready, then reads back again; and records `branch_rules_at` once all three
    /// read back exactly. Answers the read-back readiness then judges. Anything else is left exactly as read: a read that
    /// failed, a repository gone, or one not otherwise ready adds nothing.
    pub(super) async fn backfill_branch_rules(
        &self,
        provider: &GitHubApp,
        expected: &Expected<'_>,
        may_write: bool,
        room: &str,
        read_back: ReadBack,
    ) -> ReadBack {
        if !expected.backfill {
            return read_back;
        }
        let repo_id = expected.repo_id;
        // Another pass is adding to this link now: this one adds nothing, and readiness judges what it read.
        let Some(_held) = InFlight::take(room, repo_id) else {
            console_log!(
                "{}",
                json!({ "event": "repository.branch_rules_in_flight", "ws": room, "repository": repo_id })
            );
            return read_back;
        };
        let steps = match &read_back {
            Ok((observed, _)) if observed.present => missing_steps(expected, observed),
            _ => return read_back,
        };
        let steps = match steps {
            Ok(steps) if may_write => steps,
            Ok(_) => vec![],
            // Not otherwise ready: nothing is added, and readiness judges it with its reason.
            Err(_) => return read_back,
        };
        let mut failed = None;
        let mut added = 0u32;
        for step in &steps {
            match provider.apply(repo_id, *step).await {
                Ok(()) => added += 1,
                Err(failure) => {
                    failed = Some(failure.status());
                    break;
                }
            }
        }
        if !steps.is_empty() {
            console_log!(
                "{}",
                json!({ "event": "repository.branch_rules_added", "ws": room, "repository": repo_id, "added": added, "failed_status": failed })
            );
        }
        let read_back = if steps.is_empty() {
            read_back
        } else {
            provider.read_back(repo_id).await
        };
        let exactly = Expected {
            backfill: false,
            ..*expected
        };
        let pass = match (&read_back, failed) {
            (Ok((observed, _)), _)
                if observed.present && verify_ready(&exactly, observed).is_ok() =>
            {
                Pass::Complete
            }
            (_, Some(status)) => Pass::Failed(status),
            _ => Pass::Pending,
        };
        let told = self.in_transaction(move |sql| settle(sql, repo_id, pass, now_ms()));
        match told {
            Ok(true) => {
                if let Pass::Failed(status) = pass {
                    self.file_backfill_finding(room, status).await;
                }
            }
            Ok(false) => {}
            Err(_) => console_error!(
                "{}",
                json!({ "event": "repository.branch_rules_unrecorded", "ws": room, "repository": repo_id })
            ),
        }
        if pass == Pass::Complete {
            console_log!(
                "{}",
                json!({ "event": "repository.branch_rules_set", "ws": room, "repository": repo_id })
            );
        }
        read_back
    }

    /// Files `branch_rules_backfill_failing` about the room, by its ID, with the last failed call's HTTP status (`0` for no
    /// answer) as `detail`, and logs it by code.
    async fn file_backfill_finding(&self, room: &str, status: u16) {
        console_error!(
            "{}",
            json!({ "event": "repository.branch_rules_failing", "ws": room, "code": BACKFILL_FAILING, "status": status })
        );
        if room.is_empty() {
            return;
        }
        let finding =
            json!({ "code": BACKFILL_FAILING, "subject": room, "detail": status.to_string() });
        let kept = crate::moderation::call(
            &self.env,
            crate::reconcile::FINDING_PATH,
            Method::Post,
            Some(finding),
        )
        .await
        .is_ok_and(|response| response.status_code() == 200);
        if !kept {
            console_error!(
                "{}",
                json!({ "event": "repository.branch_rules_failing", "ws": room, "code": "finding_not_kept" })
            );
        }
    }
}
