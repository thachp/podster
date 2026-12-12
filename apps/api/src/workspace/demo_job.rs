//! The Demo job (issue 979, slice G4b-2 of `docs/spec/DESIGN-DEMO.md`): what publishing, making current and retiring
//! recorded in `demo_job` (step 113), worked one row at a time from the room's alarm.
//!
//! **A no-op until every switch and setting is there:** `DESIGN_DEMOS` exactly `true`, the Demo provider
//! (`content_provider::Provider::for_demos`, which needs `CONTENT_DEMO_NAMESPACE` naming a namespace that is neither
//! production's nor the previews'), and, for anything that reads, the release job's read-only App. Unset, a job's row
//! waits as it is, and nothing is asked of GitHub or Cloudflare. Staging alone sets `CONTENT_DEMO_NAMESPACE`.
//!
//! - **An upload** (`upload`): the revision's label taken in the deployment's index (D1's `app_label_index`, kind
//!   `demo`); then, with the release App's one read-only token for the room's repository, **the compare** of the default
//!   branch's head with the revision's commit, read once and never paged: a draft must change only `mockup/` since its
//!   merge base (`podster_core::demo::check_compare`), and a default-branch revision must be on the branch
//!   (`check_default_branch_commit`); **the `mockup` directory's two tree reads alone** (`ReleaseReader::plan_mockup`,
//!   static only); every file fetched and checked against the tree; the build ID over the static path; the upload to
//!   the Demo namespace with Podster's marker; and the revision's own host's serve entry in the `demo:` form, naming the
//!   room's Demo gate ID (`podster_core::demo::demo_gate_id`). Then **the marker, fetched through that host** as a visitor
//!   would reach it, with a marker token on a Room-only host (slice G5), must be this revision's; only then is the
//!   revision `served`, and a draft expires 30 days on. Until it is, the job tries again, the marker first, so nothing is
//!   read or uploaded twice. Every read is reserved from the deployment's budget first.
//! - **A current switch** (`current`): the same commit's `mockup/` uploaded again under the Demo's main label, and the
//!   main host switched only if the build recomputed from what was fetched equals the revision's
//!   (`current_build_check`); otherwise the earlier current revision keeps serving and `demo.current_failed` says why.
//!   Then `demo.current_changed`.
//! - **A retire** (`retire`): the revision's script deleted, its host's entry cleared, and, if the main host names it,
//!   the main host's entry cleared and its script there deleted too. A retired label is never used again: it stays in
//!   the index, and every new label is checked against every label the room ever had.
//! - **Draft expiry:** a served draft whose 30 days have passed is retired, owed its takedown, before any job runs.
//!
//! A job that has nothing to go on waits, its tries counted and backed off (`podster_core::demo::job_backoff_ms`); after
//! [`podster_core::demo::MAX_JOB_ATTEMPTS`] an upload fails `demo_upload_unavailable`, and a switch fails the same way
//! with the earlier current revision still serving. **An upload's and a switch's tries are counted before the pass does
//! anything**, in their own transaction (the security review of PR 1066, MEDIUM), so a pass the runtime kills while it
//! holds a `mockup/` still uses one up. Such a pass keeps each file as the base64 the upload sends, never its raw bytes
//! too, and each file's base64 moves into its bucket's body as that bucket is sent (`EncodedBucket`). **Its peak is still
//! about three times the 25 MB cap, not one copy:** Wasm memory's high-water, about 1.33 to 1.7 times the cap with the
//! base64 and the allocator's growth, never shrinks, and the body outside it is about 1.33 times again. What the
//! repository holds fails a revision at once, by its Demo reason. Logs and events carry IDs and codes only: never a host, a label, a path, a file
//! name or a commit message.
use super::release_recheck::release_now;
use super::*;
use crate::content_provider::upload::{base64_into, EncodedBucket, ManifestFile, Sent};
use crate::content_provider::{Provider, Raw};
use crate::github::release_read::{
    hash_of, reserve, Attempt, DemoCompare, ReadFailure, ReleaseApp, ReleaseReader,
};
use podster_core::demo::{
    check_compare, check_default_branch_commit, current_build_check, demo_build_id,
    demo_entry_script, demo_entry_value, demo_marker_body, demo_script_name, job_backoff_ms,
    may_be_current, served, start_upload, CompareStatus, ComparedFile, DemoGate, DemoProblem,
    RevisionSource, RevisionState, MAX_JOB_ATTEMPTS,
};
use podster_core::preview_build::FetchedFile;
use podster_core::release_tree::{MARKER_PATH, MARKER_TYPE};
use podster_core::release_uncertain::{script_write_outcome, WriteOutcome};
use sha2::{Digest, Sha256};
use std::ops::Not;

/// Who acts when the job does: nobody's ID.
const SYSTEM: &str = "system";
/// A revision is on its own host. Told to the owner, human admins and the design task's assignee and reviewer.
pub(super) const DEMO_REVISION_SERVED: &str = "demo.revision_served";
/// The job failed a revision; its reason is the event's code. Told to the same people.
pub(super) const DEMO_REVISION_FAILED: &str = "demo.revision_failed";
/// The main host now serves this revision. Told to the owner and human admins.
pub(super) const DEMO_CURRENT_CHANGED: &str = "demo.current_changed";
/// The main host's switch to this revision didn't happen; its reason is the event's code, and the earlier current
/// revision keeps serving. Told to the owner and human admins.
pub(super) const DEMO_CURRENT_FAILED: &str = "demo.current_failed";

/// The Demo provider this room may use (`Provider::for_demos`), or `None`. Test builds also read a table a test makes in
/// one room, `test_demo_provider_off`, to show a room whose Demo namespace was unset and is set again.
pub(super) fn provider(env: &Env, sql: &SqlStorage) -> Option<Provider> {
    #[cfg(feature = "failpoints")]
    if rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_demo_provider_off'",
        vec![],
    )
    .is_ok_and(|found| !found.is_empty())
    {
        return None;
    }
    let _ = sql;
    Provider::for_demos(env)
}

/// One job's row.
#[derive(Clone)]
struct Job {
    revision: String,
    kind: String,
    attempts: i64,
    requested_by: String,
}

/// What a job needs of its revision.
struct Revision {
    id: String,
    commit: String,
    label: String,
    task_id: Option<String>,
    source: RevisionSource,
    state: RevisionState,
    build_id: Option<String>,
}

/// What came of one step that talked to GitHub or Cloudflare.
enum Step<T> {
    Done(T),
    /// Nothing to go on now: try again later.
    Retry,
    /// What the repository holds refuses the revision, by its reason.
    Fail(DemoProblem),
}

fn revision(sql: &SqlStorage, id: &str) -> R<Option<Revision>> {
    Ok(rows(
        sql,
        "SELECT id, commit_sha, label, task_id, source, state, build_id FROM demo_revision WHERE id = ?",
        vec![id.into()],
    )?
    .first()
    .and_then(|row| {
        Some(Revision {
            id: text(&row["id"])?,
            commit: text(&row["commit_sha"])?,
            label: text(&row["label"])?,
            task_id: text(&row["task_id"]),
            source: RevisionSource::parse(row["source"].as_str()?)?,
            state: RevisionState::parse(row["state"].as_str()?)?,
            build_id: text(&row["build_id"]),
        })
    }))
}

/// The job owed next of `kinds`: a retire first, then a switch, then an upload, each by when it was asked.
fn due_job(sql: &SqlStorage, now: i64, publishing: bool) -> R<Option<Job>> {
    Ok(rows(
        sql,
        "SELECT revision_id, kind, attempts, requested_by FROM demo_job WHERE (next_at IS NULL OR next_at <= ?1)
            AND (kind = 'retire' OR ?2 = 1)
          ORDER BY CASE kind WHEN 'retire' THEN 0 WHEN 'current' THEN 1 ELSE 2 END, requested_at, revision_id LIMIT 1",
        vec![now.into(), flag(publishing)],
    )?
    .first()
    .and_then(|row| {
        Some(Job {
            revision: text(&row["revision_id"])?,
            kind: text(&row["kind"])?,
            attempts: int(&row["attempts"]),
            requested_by: text(&row["requested_by"])?,
        })
    }))
}

/// When the room's alarm is next owed for its Demo: the soonest served draft's expiry; while the Demo provider is
/// configured (`takedowns`), the soonest retire's or rewrite's try, whatever `DESIGN_DEMOS` says (the security review of
/// PR 1039, H3); and while `DESIGN_DEMOS` is on too (`publishing`), the soonest upload's or switch's.
///
/// **A takedown owed while `CONTENT_DEMO_NAMESPACE` was unset isn't stranded when it's set again.** The room set no alarm
/// for it then, and sets none of its own when the setting comes back; the reconciles' walk of the label index
/// (`reconcile::wake_rooms`, every five minutes and every hour) asks every room with a label there, Demo labels among
/// them, and the room arms from here as it answers. A Demo takedown is only ever owed for a label an upload took in that
/// index first.
pub(super) fn next_due(
    sql: &SqlStorage,
    now: i64,
    takedowns: bool,
    publishing: bool,
) -> R<Option<i64>> {
    let found = rows(
        sql,
        "SELECT min(due) AS due FROM (
           SELECT COALESCE(next_at, ?1) AS due FROM demo_job WHERE (kind = 'retire' AND ?2 = 1) OR (kind <> 'retire' AND ?3 = 1)
           UNION ALL SELECT COALESCE(next_at, ?1) AS due FROM demo_rewrite WHERE ?2 = 1
           UNION ALL SELECT COALESCE(next_at, ?1) AS due FROM demo_orphan WHERE ?2 = 1
           UNION ALL SELECT expires_at AS due FROM demo_revision WHERE state = 'served' AND expires_at IS NOT NULL)",
        vec![now.into(), flag(takedowns), flag(takedowns && publishing)],
    )?;
    let due = found.first().and_then(|row| row["due"].as_i64());
    // A custom Demo host's entry owed (slice G6), written or taken down with the Demo provider alone.
    let custom = if takedowns {
        super::demo_hostname::next_due(sql, now)?
    } else {
        None
    };
    Ok(match (due, custom) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (a, b) => a.or(b),
    })
}

/// What the room's own state says of a script in the Demo namespace (M2, the hourly reconcile).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DemoClaim {
    /// Not a Demo script's name, or not under one of this room's Demo labels: this room says nothing of it.
    NotOurs,
    /// A live revision's own script, or the main label's copy of the current revision or of one a switch is owed for.
    Owns,
    /// Its revision is retired or failed: the revision's retire job takes it down, its main-label copy too.
    Retire,
    /// No revision of that ID, a main-label copy that serves nothing and is owed nothing, or a name under one of the
    /// room's labels that the room never made: owed its deletion.
    Orphan,
}

/// The room's claim on `script`, from its own current state alone. Only a name of a Demo script's form
/// (`podster_core::demo::demo_script_owner`) can be anything but `NotOurs`, so a release's or a preview's script, or
/// anything else, is never owed a deletion here.
fn demo_claim(sql: &SqlStorage, script: &str) -> R<DemoClaim> {
    let Some((label, revision)) = podster_core::demo::demo_script_owner(script) else {
        return Ok(DemoClaim::NotOurs);
    };
    let main = rows(
        sql,
        "SELECT main_label, current_revision_id FROM demo_config",
        vec![],
    )?
    .first()
    .map(|row| (text(&row["main_label"]), text(&row["current_revision_id"])));
    let main_label = main.as_ref().and_then(|(label, _)| label.clone());
    let ours = main_label.as_deref() == Some(label)
        || !rows(
            sql,
            // A revision that failed `demo_label_taken` never held its label: another room's index row has it.
            "SELECT 1 AS ours FROM demo_revision WHERE label = ? AND (failure_code IS NULL OR failure_code <> 'demo_label_taken')",
            vec![label.into()],
        )?
        .is_empty();
    if !ours {
        return Ok(DemoClaim::NotOurs);
    }
    let found = rows(
        sql,
        "SELECT label, state FROM demo_revision WHERE id = ?",
        vec![revision.into()],
    )?;
    let Some(found) = found.first() else {
        return Ok(DemoClaim::Orphan);
    };
    let state = found["state"]
        .as_str()
        .and_then(RevisionState::parse)
        .unwrap_or(RevisionState::Failed);
    if matches!(state, RevisionState::Retired | RevisionState::Failed) {
        return Ok(DemoClaim::Retire);
    }
    if found["label"].as_str() == Some(label) {
        return Ok(DemoClaim::Owns);
    }
    if main_label.as_deref() == Some(label) {
        let current = main.and_then(|(_, current)| current);
        let switch_owed = !rows(
            sql,
            "SELECT 1 AS owed FROM demo_job WHERE revision_id = ? AND kind = 'current'",
            vec![revision.into()],
        )?
        .is_empty();
        if current.as_deref() == Some(revision) || switch_owed {
            return Ok(DemoClaim::Owns);
        }
    }
    Ok(DemoClaim::Orphan)
}

/// **The room's answer to the hourly reconcile for a script in the Demo namespace** (M2), in the caller's transaction:
/// `(known, changed)`. Known only for a Demo script under one of this room's labels. A retired or failed revision's is
/// owed its retire job again; an orphan is recorded in `demo_orphan` for the Demo job to delete; anything the room owns
/// is left alone. Nothing is deleted here.
pub(super) fn check_script(sql: &SqlStorage, script: &str, now: i64) -> R<(bool, bool)> {
    match demo_claim(sql, script)? {
        DemoClaim::NotOurs => Ok((false, false)),
        DemoClaim::Owns => Ok((true, false)),
        DemoClaim::Retire => {
            let revision = podster_core::demo::demo_script_owner(script)
                .map(|(_, revision)| revision)
                .unwrap_or_default();
            let queued = rows(
                sql,
                "SELECT 1 AS q FROM demo_job WHERE revision_id = ? AND kind = 'retire'",
                vec![revision.into()],
            )?
            .is_empty();
            exec(
                sql,
                "INSERT OR IGNORE INTO demo_job (revision_id, kind, requested_by, requested_at) VALUES (?, 'retire', ?, ?)",
                vec![revision.into(), SYSTEM.into(), now.into()],
            )?;
            Ok((true, queued))
        }
        DemoClaim::Orphan => {
            let fresh = rows(
                sql,
                "SELECT 1 AS q FROM demo_orphan WHERE script = ?",
                vec![script.into()],
            )?
            .is_empty();
            exec(
                sql,
                "INSERT OR IGNORE INTO demo_orphan (script, found_at) VALUES (?, ?)",
                vec![script.into(), now.into()],
            )?;
            Ok((true, fresh))
        }
    }
}

/// The parties of a revision's own events: the owner and human admins, and the design task's assignee and reviewer.
fn parties(sql: &SqlStorage, task_id: Option<&str>) -> R<Vec<String>> {
    let mut told = roles::room_approvers(sql, SYSTEM)?;
    if let Some(task) = task_id
        .map(|id| store::load_task(sql, id))
        .transpose()?
        .flatten()
    {
        for principal in task.assignee.into_iter().chain([task.reviewer]) {
            if !told.contains(&principal) {
                told.push(principal);
            }
        }
    }
    Ok(told)
}

/// Retires every served draft whose 30 days have passed, each owed its takedown, in one transaction's writes.
fn expire_drafts(sql: &SqlStorage, now: i64) -> R<()> {
    let expired: Vec<String> = rows(
        sql,
        "SELECT id FROM demo_revision WHERE state = 'served' AND source = 'draft' AND expires_at IS NOT NULL AND expires_at <= ?",
        vec![now.into()],
    )?
    .iter()
    .filter_map(|row| text(&row["id"]))
    .collect();
    for id in expired {
        exec(
            sql,
            "UPDATE demo_revision SET state = 'retired', retired_at = ? WHERE id = ? AND state = 'served'",
            vec![now.into(), id.as_str().into()],
        )?;
        exec(
            sql,
            "UPDATE demo_config SET current_revision_id = NULL WHERE current_revision_id = ?",
            vec![id.as_str().into()],
        )?;
        exec(
            sql,
            "DELETE FROM demo_job WHERE revision_id = ? AND kind <> 'retire'",
            vec![id.as_str().into()],
        )?;
        exec(
            sql,
            "INSERT OR IGNORE INTO demo_job (revision_id, kind, requested_by, requested_at) VALUES (?, 'retire', ?, ?)",
            vec![id.as_str().into(), SYSTEM.into(), now.into()],
        )?;
        store::record_event_about(
            sql,
            design::DEMO_REVISION_RETIRED,
            SYSTEM,
            Some(&id),
            None,
            &Transition::NONE,
            roles::room_approvers(sql, SYSTEM)?,
            now,
        )?;
    }
    Ok(())
}

/// Whether a job's tries are counted before its pass ([`Workspace::count_try`]): an upload's and a switch's, the two
/// that read a revision's `mockup/` and hold it. A retire's are counted after, as before: a takedown never gives up.
fn counted_before(job: &Job) -> bool {
    matches!(job.kind.as_str(), "upload" | "current")
}

/// A job out of tries, in the caller's transaction: an upload fails its revision `demo_upload_unavailable`, and a switch
/// fails the same way, the earlier current revision still serving. Either way its row goes, so the room isn't woken for
/// it again.
fn give_up(sql: &SqlStorage, job: &Job, now: i64) -> R<()> {
    if job.kind == "current" {
        return current_failed(sql, job, DemoProblem::Unavailable, now);
    }
    fail(sql, job, DemoProblem::Unavailable, now)
}

/// A job that came to nothing tries again later, backed off. An upload's or a switch's try was counted, with the time
/// of its next, before its pass began, so nothing is counted here: out of tries, it gives up. A retire's try is counted
/// now.
fn retry(sql: &SqlStorage, job: &Job, now: i64) -> R<()> {
    if counted_before(job) {
        if job.attempts >= MAX_JOB_ATTEMPTS {
            return give_up(sql, job, now);
        }
        return Ok(());
    }
    let attempts = job.attempts.saturating_add(1);
    exec(
        sql,
        "UPDATE demo_job SET attempts = ?, next_at = ? WHERE revision_id = ? AND kind = ?",
        vec![
            attempts.into(),
            now.saturating_add(job_backoff_ms(attempts)).into(),
            job.revision.as_str().into(),
            job.kind.as_str().into(),
        ],
    )
}

/// An upload refused by what the repository holds: the revision fails by its reason, and its job is done.
fn fail(sql: &SqlStorage, job: &Job, problem: DemoProblem, now: i64) -> R<()> {
    let task = rows(
        sql,
        "SELECT task_id FROM demo_revision WHERE id = ?",
        vec![job.revision.as_str().into()],
    )?
    .first()
    .and_then(|row| text(&row["task_id"]));
    // An upload under way may have written its script and its entry already: whatever it wrote is owed its cleanup
    // by the retire job, which takes down a failed revision's host and script (the security review of PR 1041, MEDIUM).
    // Queued for any failure once the upload has started, whatever the reason: a retire that finds nothing to delete
    // costs two calls, and none is left to wonder whether a script was written without its entry.
    let was_uploading = !rows(
        sql,
        "SELECT 1 AS up FROM demo_revision WHERE id = ? AND state = 'uploading'",
        vec![job.revision.as_str().into()],
    )?
    .is_empty();
    exec(
        sql,
        "UPDATE demo_revision SET state = 'failed', failure_code = ? WHERE id = ? AND state IN ('requested', 'uploading')",
        vec![problem.code().into(), job.revision.as_str().into()],
    )?;
    if was_uploading {
        exec(
            sql,
            "INSERT OR IGNORE INTO demo_job (revision_id, kind, requested_by, requested_at) VALUES (?, 'retire', ?, ?)",
            vec![job.revision.as_str().into(), SYSTEM.into(), now.into()],
        )?;
    }
    exec(
        sql,
        "DELETE FROM demo_job WHERE revision_id = ? AND kind = ?",
        vec![job.revision.as_str().into(), job.kind.as_str().into()],
    )?;
    let transition = Transition {
        reason: Some(problem.code()),
        ..Transition::NONE
    };
    store::record_event_about(
        sql,
        DEMO_REVISION_FAILED,
        SYSTEM,
        Some(&job.revision),
        task.as_deref(),
        &transition,
        parties(sql, task.as_deref())?,
        now,
    )
}

/// A switch that didn't happen, in the caller's transaction: its job is done, the earlier current revision keeps serving,
/// and the owner and admins are told why.
fn current_failed(sql: &SqlStorage, job: &Job, problem: DemoProblem, now: i64) -> R<()> {
    exec(
        sql,
        "DELETE FROM demo_job WHERE revision_id = ? AND kind = ?",
        vec![job.revision.as_str().into(), job.kind.as_str().into()],
    )?;
    let transition = Transition {
        reason: Some(problem.code()),
        ..Transition::NONE
    };
    store::record_event_about(
        sql,
        DEMO_CURRENT_FAILED,
        SYSTEM,
        Some(&job.revision),
        None,
        &transition,
        roles::room_approvers(sql, SYSTEM)?,
        now,
    )
}

/// Test builds only: a room a test gave `test_demo_pass_dies` has every upload's and switch's pass stop dead once it
/// holds the revision's `mockup/`, as a pass the runtime killed there (out of memory, say) would: nothing after it runs
/// and nothing more is written. A build without the `failpoints` feature never reads that table.
#[cfg(feature = "failpoints")]
fn test_pass_dies(sql: &SqlStorage) -> R<()> {
    if rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_demo_pass_dies'",
        vec![],
    )?
    .is_empty()
    {
        return Ok(());
    }
    Err(ApiError::internal("test: the Demo pass died"))
}

/// Test builds only: a room a test gave `test_demo_hold_lands` is held down by an operator (its public surface
/// suspended) right after a Demo rewrite pass's first entry write, as a hold that landed while that write was awaited
/// would be. A build without the `failpoints` feature never reads that table.
#[cfg(feature = "failpoints")]
fn test_hold_lands(sql: &SqlStorage, now: i64) -> R<()> {
    if rows(
        sql,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_demo_hold_lands'",
        vec![],
    )?
    .is_empty()
    {
        return Ok(());
    }
    exec(
        sql,
        "UPDATE workspace SET suspended_at = ? WHERE suspended_at IS NULL",
        vec![now.into()],
    )
}

/// The Demo's rewrite owing dropped, up to `now`: a held room has no entry to rewrite.
fn drop_rewrite(sql: &SqlStorage, now: i64) -> R<()> {
    exec(
        sql,
        "DELETE FROM demo_rewrite WHERE owed_at <= ?",
        vec![now.into()],
    )
}

fn done(sql: &SqlStorage, job: &Job) -> R<()> {
    exec(
        sql,
        "DELETE FROM demo_job WHERE revision_id = ? AND kind = ?",
        vec![job.revision.as_str().into(), job.kind.as_str().into()],
    )
}

/// The key a revision's reads are counted under in the deployment's release read budget, which keys by a release's ID's
/// form: `rel_` and the revision's own 32 hexadecimal characters. The reads are charged to the room's owner as a release's
/// are, so a Demo never reads past the budget the room's releases share.
fn budget_key(revision_id: &str) -> String {
    format!("rel_{}", revision_id.trim_start_matches("drv_"))
}

fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// One fetched file, kept for the upload: its path, its type, its manifest hash, its size, and **only its base64**, as
/// the upload sends it, never its raw bytes too (the security review of PR 1066, MEDIUM). The base64 is moved into the
/// upload's body when its bucket is sent, so it is held once.
struct Held {
    path: String,
    served_type: &'static str,
    hash: String,
    sha256: String,
    size: u64,
    encoded: Option<Vec<u8>>,
}

/// Reads a revision's `mockup/` at its commit with the release App's token, the compare first when `compare` is on,
/// and every file fetched and checked: the files, the `mockup` tree's SHA and the build ID. The token is revoked on
/// every way out.
async fn read_mockup(
    env: &Env,
    sql: &SqlStorage,
    revision: &Revision,
    compare: bool,
) -> R<Step<(Vec<Held>, String, String)>> {
    let Some(app) = ReleaseApp::from_env(env) else {
        return Ok(Step::Retry);
    };
    let Some(repo) = rows(
        sql,
        "SELECT provider_repo_id, default_branch FROM repo_link WHERE status = 'ready'",
        vec![],
    )?
    .first()
    .and_then(|row| {
        Some((
            row["provider_repo_id"].as_i64()?,
            text(&row["default_branch"])?,
        ))
    }) else {
        return Ok(Step::Retry);
    };
    let owner = release_driver::read_owner(sql)?;
    let budget_key = budget_key(&revision.id);
    let attempt = Attempt::by_the_clock();
    if reserve(
        env,
        &budget_key,
        &owner,
        if compare { 4 } else { 2 },
        &attempt,
    )
    .await
    .is_err()
    {
        return Ok(Step::Retry);
    }
    let Ok(reader) = ReleaseReader::open(&app, repo.0, &attempt).await else {
        return Ok(Step::Retry);
    };
    let step = read_with(
        env,
        &reader,
        &owner,
        &budget_key,
        revision,
        &repo.1,
        compare,
        &attempt,
    )
    .await;
    reader.close().await;
    Ok(step)
}

#[allow(clippy::too_many_arguments)]
async fn read_with(
    env: &Env,
    reader: &ReleaseReader<'_>,
    owner: &str,
    budget_key: &str,
    revision: &Revision,
    default_branch: &str,
    compare: bool,
    attempt: &Attempt,
) -> Step<(Vec<Held>, String, String)> {
    if compare {
        let Some(Some(head)) = reader.branch_head(default_branch).await else {
            return Step::Retry;
        };
        match reader.compare_files(&head, &revision.commit).await {
            None => return Step::Retry,
            Some(DemoCompare::TooLarge) => return Step::Fail(DemoProblem::CompareTooLarge),
            Some(DemoCompare::Read {
                status,
                ahead_by,
                files,
            }) => {
                let checked = match revision.source {
                    RevisionSource::Draft => {
                        let compared: Vec<ComparedFile> = files
                            .iter()
                            .map(|(filename, previous)| ComparedFile {
                                filename,
                                previous_filename: previous.as_deref(),
                            })
                            .collect();
                        check_compare(&compared, ahead_by)
                    }
                    RevisionSource::DefaultBranch => {
                        check_default_branch_commit(CompareStatus::parse(&status))
                    }
                };
                if let Err(problem) = checked {
                    return Step::Fail(problem);
                }
            }
        }
    }
    let plan = match reader.plan_mockup(&revision.commit).await {
        Ok(plan) => plan,
        Err(Some(problem)) => return Step::Fail(problem),
        Err(None) => return Step::Retry,
    };
    if reserve(env, budget_key, owner, plan.count(), attempt)
        .await
        .is_err()
    {
        return Step::Retry;
    }
    // One file at a time: fetched, hashed, turned into base64, and its raw bytes dropped before the next is fetched.
    let mut held = Vec::new();
    for file in &plan.files {
        match reader.fetch(file).await {
            Ok(fetched) => {
                let mut encoded = Vec::new();
                base64_into(&mut encoded, &fetched.bytes);
                held.push(Held {
                    path: file.path.clone(),
                    served_type: file.served_type,
                    sha256: sha256_hex(&fetched.bytes),
                    size: fetched.bytes.len() as u64,
                    hash: fetched.hash,
                    encoded: Some(encoded),
                });
            }
            Err(failure) if failure.fails_release() => {
                return Step::Fail(DemoProblem::FileMismatch)
            }
            Err(ReadFailure::Budget { .. }) | Err(_) => return Step::Retry,
        }
    }
    let fetched: Vec<FetchedFile> = held
        .iter()
        .map(|file| FetchedFile {
            path: &file.path,
            manifest_hash: &file.hash,
            sha256: &file.sha256,
        })
        .collect();
    let Ok(build) = demo_build_id(&revision.commit, &plan.tree, &fetched) else {
        return Step::Fail(DemoProblem::FileMismatch);
    };
    drop(fetched);
    Step::Done((held, plan.tree, build))
}

/// Uploads the read files as `script` in the Demo namespace, with Podster's marker: the session, each bucket the
/// provider asks for, and the script written from the completion token. Writing the same script again is safe, so an
/// answer that may or may not have landed is tried again. The files are used up: each one's base64 moves into its
/// bucket's body as that bucket is sent.
async fn upload(
    provider: &Provider,
    script: &str,
    revision: &Revision,
    mut files: Vec<Held>,
) -> Step<()> {
    let Some(marker) = demo_marker_body(&revision.id, &revision.commit) else {
        return Step::Fail(DemoProblem::FileMismatch);
    };
    let Some(marker_hash) = hash_of(MARKER_TYPE, marker.as_bytes()) else {
        return Step::Retry;
    };
    let mut manifest: Vec<ManifestFile> = files
        .iter()
        .map(|file| ManifestFile {
            path: format!("/{}", file.path),
            hash: file.hash.clone(),
            size: file.size,
        })
        .collect();
    manifest.push(ManifestFile {
        path: format!("/{MARKER_PATH}"),
        hash: marker_hash.clone(),
        size: marker.len() as u64,
    });
    let attempt = Attempt::by_the_clock();
    let Some(session) = provider.upload_session(script, &manifest, &attempt).await else {
        return Step::Retry;
    };
    let mut completion = session.token.clone();
    for bucket in &session.buckets {
        let mut body = EncodedBucket::new();
        for hash in bucket {
            let added = if *hash == marker_hash {
                let mut encoded = Vec::new();
                base64_into(&mut encoded, marker.as_bytes());
                body.add(hash, MARKER_TYPE, encoded)
            } else {
                files
                    .iter_mut()
                    .find(|file| file.hash == *hash && file.encoded.is_some())
                    .and_then(|file| Some((file.served_type, file.encoded.take()?)))
                    .is_some_and(|(served_type, encoded)| body.add(hash, served_type, encoded))
            };
            if !added {
                return Step::Retry;
            }
        }
        match provider
            .upload_encoded_bucket(&session.token, body, &attempt)
            .await
        {
            Some(Sent::More) => {}
            Some(Sent::Done(token)) => completion = token,
            None => return Step::Retry,
        }
    }
    match script_write_outcome(
        provider
            .write_script(script, &completion, None, &attempt)
            .await,
    ) {
        WriteOutcome::Written => Step::Done(()),
        WriteOutcome::NotWritten | WriteOutcome::Unknown => Step::Retry,
    }
}

/// Takes the label in the deployment's index, kind `demo`, if no room holds it, and reads back whose it is: `Some(true)`
/// this room's, `Some(false)` another room's, `None` not known.
async fn index_label(env: &Env, room: &str, label: &str, now: i64) -> Option<bool> {
    let db = env.d1("DB").ok()?;
    db.prepare("INSERT INTO app_label_index (label, workspace_id, created_at) VALUES (?, ?, ?) ON CONFLICT (label) DO NOTHING")
        .bind(&[label.into(), room.into(), JsValue::from_f64(now as f64)])
        .ok()?
        .run()
        .await
        .ok()?;
    db.prepare(
        "INSERT INTO app_label_kind (label, kind) SELECT ?1, 'demo' WHERE EXISTS
           (SELECT 1 FROM app_label_index WHERE label = ?1 AND workspace_id = ?2) ON CONFLICT (label) DO NOTHING",
    )
    .bind(&[label.into(), room.into()])
    .ok()?
    .run()
    .await
    .ok()?;
    let holder = db
        .prepare("SELECT i.workspace_id, k.kind FROM app_label_index i LEFT JOIN app_label_kind k ON k.label = i.label WHERE i.label = ?")
        .bind(&[label.into()])
        .ok()?
        .first::<Value>(None)
        .await
        .ok()??;
    // This room's, and a Demo's: a label the room holds as another kind (or none, which is production's) is never taken
    // for a Demo (the security review of PR 1039).
    Some(holder["workspace_id"].as_str() == Some(room) && holder["kind"].as_str() == Some("demo"))
}

/// Whether the Demo is public now, and its access epoch.
fn access(sql: &SqlStorage) -> R<(bool, i64)> {
    Ok(
        rows(sql, "SELECT access, access_epoch FROM demo_config", vec![])?
            .first()
            .map_or((false, 0), |row| {
                (
                    row["access"].as_str() == Some("public"),
                    int(&row["access_epoch"]),
                )
            }),
    )
}

/// The room's Demo gate ID (`podster_core::demo::demo_gate_id`), from its own ID: what every Demo entry it writes names,
/// and every token signed for one of its Demo hosts. An empty string while the room has no ID row, which no entry takes.
pub(super) fn gate_id(sql: &SqlStorage) -> R<String> {
    Ok(rows(sql, "SELECT id FROM workspace", vec![])?
        .first()
        .and_then(|row| text(&row["id"]))
        .and_then(|room| podster_core::demo::demo_gate_id(&room))
        .unwrap_or_default())
}

/// The `mockup` tree's SHA recorded on a revision, if any.
fn recorded_tree(sql: &SqlStorage, id: &str) -> R<Option<String>> {
    Ok(rows(
        sql,
        "SELECT mockup_tree_sha FROM demo_revision WHERE id = ?",
        vec![id.into()],
    )?
    .first()
    .and_then(|row| text(&row["mockup_tree_sha"])))
}

/// Whether a script answer says it's gone or deleted.
fn deleted(answer: Option<podster_core::release::ScriptAnswer>) -> bool {
    use podster_core::release::ScriptAnswer;
    answer.is_some_and(|answer| {
        podster_core::release::script_gone(answer)
            || matches!(answer, ScriptAnswer::Delete { status: 200, .. })
    })
}

impl Workspace {
    /// One pass of the Demo job, from the room's alarm: drafts past their 30 days retired, then the one job owed next.
    /// A no-op while `DESIGN_DEMOS` is off or the Demo provider isn't configured: rows wait as they are.
    pub(super) async fn demo_upkeep(&self) -> R<()> {
        let sql = self.state.storage().sql();
        if !store::is_initialized(&sql)? || store::needs_migration(&sql)? {
            return Ok(());
        }
        let now = release_now(&sql);
        // Drafts expire whatever else is configured, so their takedown is owed in time.
        self.in_tx(move |sql| expire_drafts(sql, now))?;
        // Takedowns (retires, cleanups and rewrites) need only the Demo provider, whatever DESIGN_DEMOS says (H3);
        // uploads and switches need DESIGN_DEMOS as well.
        let Some(provider) = provider(&self.env, &sql) else {
            return Ok(());
        };
        let Some(domain) = crate::content_provider::content_domain(&self.env) else {
            return Ok(());
        };
        if let Some(job) = due_job(&sql, now, false)? {
            let Some(found) = revision(&sql, &job.revision)? else {
                return self.in_tx(move |sql| done(sql, &job));
            };
            return self
                .demo_retire(&sql, &provider, &domain, job, &found)
                .await;
        }
        // The custom Demo host's entry (slice G6): written to follow the main host, or taken down, before anything new.
        if self.demo_custom_host_pass(&sql, &provider, now).await? {
            return Ok(());
        }
        // An orphan the hourly reconcile found (M2), takedown first too.
        if let Some(script) = rows(
            &sql,
            "SELECT script FROM demo_orphan WHERE next_at IS NULL OR next_at <= ? ORDER BY found_at, script LIMIT 1",
            vec![now.into()],
        )?
        .first()
        .and_then(|row| text(&row["script"]))
        {
            return self.demo_orphan(&provider, script, now).await;
        }
        if rows(
            &sql,
            "SELECT 1 AS due FROM demo_rewrite WHERE next_at IS NULL OR next_at <= ?",
            vec![now.into()],
        )?
        .is_empty()
        .not()
        {
            return self.demo_rewrite(&sql, &provider, &domain, now).await;
        }
        let publishing = crate::design_demos::switched_on(&self.env).await;
        let Some(job) = due_job(&sql, now, publishing)? else {
            return Ok(());
        };
        let Some(found) = revision(&sql, &job.revision)? else {
            return self.in_tx(move |sql| done(sql, &job));
        };
        let Some(job) = self.count_try(job, &found, now)? else {
            return Ok(());
        };
        match job.kind.as_str() {
            "upload" => {
                self.demo_upload(&sql, &provider, &domain, job, found, now)
                    .await
            }
            "current" => {
                self.demo_switch(&sql, &provider, &domain, job, found, now)
                    .await
            }
            _ => {
                self.demo_retire(&sql, &provider, &domain, job, &found)
                    .await
            }
        }
    }

    /// **An orphan's deletion** (M2): checked again first, in one transaction, so a name the room owns again (a switch
    /// owed meanwhile, say) or whose revision's retire now owes it is never deleted here; then deleted through the Demo
    /// provider, the only one this is ever given, and only for a Demo script's name. Counted gone only on the provider's
    /// answer; otherwise tried again, backed off. The Demo job runs one step at a time from the room's alarm, so a switch
    /// owed after the check runs only after this deletion, and uploads its script again.
    async fn demo_orphan(&self, provider: &Provider, script: String, now: i64) -> R<()> {
        let decided = Rc::new(RefCell::new(DemoClaim::NotOurs));
        let (out, name) = (decided.clone(), script.clone());
        self.in_tx(move |sql| {
            let claim = demo_claim(sql, &name)?;
            *out.borrow_mut() = claim;
            if claim == DemoClaim::Orphan {
                return Ok(());
            }
            // Owned again, or the retire's to take down, or never a Demo script's: nothing for this row to do.
            if claim == DemoClaim::Retire {
                check_script(sql, &name, now)?;
            }
            exec(
                sql,
                "DELETE FROM demo_orphan WHERE script = ?",
                vec![name.as_str().into()],
            )
        })?;
        if *decided.borrow() != DemoClaim::Orphan
            || podster_core::demo::demo_script_owner(&script).is_none()
        {
            return Ok(());
        }
        let gone = deleted(provider.delete_script(&script).await);
        self.in_tx(move |sql| {
            if gone {
                return exec(
                    sql,
                    "DELETE FROM demo_orphan WHERE script = ?",
                    vec![script.as_str().into()],
                );
            }
            exec(
                sql,
                "UPDATE demo_orphan SET attempts = attempts + 1, next_at = ?2 + ?3 WHERE script = ?1",
                vec![
                    script.as_str().into(),
                    now.into(),
                    job_backoff_ms(
                        rows(sql, "SELECT attempts FROM demo_orphan WHERE script = ?", vec![script.as_str().into()])?
                            .first()
                            .map_or(0, |row| int(&row["attempts"]))
                            .saturating_add(1),
                    )
                    .into(),
                ],
            )
        })
    }

    /// **An upload's or a switch's try, counted before its pass does anything** (the security review of PR 1066, MEDIUM),
    /// in its own transaction, with the time of its next: such a pass holds the revision's `mockup/`, up to 25 MB, and
    /// one the runtime kills midway (out of memory, say) must still use up a try, or the alarm would run it, and take
    /// the room down, forever. Out of tries, the job gives up instead ([`give_up`]) and its pass never runs: a revision
    /// no longer waiting for this job's work just has the job done. `None` when no pass is to run. A retire's job is
    /// passed through unchanged.
    fn count_try(&self, job: Job, found: &Revision, now: i64) -> R<Option<Job>> {
        if !counted_before(&job) {
            return Ok(Some(job));
        }
        if job.attempts >= MAX_JOB_ATTEMPTS {
            let waiting = if job.kind == "current" {
                may_be_current(found.source, found.state).is_ok()
            } else {
                matches!(
                    found.state,
                    RevisionState::Requested | RevisionState::Uploading
                )
            };
            self.in_tx(move |sql| {
                if waiting {
                    give_up(sql, &job, now)
                } else {
                    done(sql, &job)
                }
            })?;
            return Ok(None);
        }
        let counted = Job {
            attempts: job.attempts.saturating_add(1),
            ..job
        };
        let written = counted.clone();
        self.in_tx(move |sql| {
            exec(
                sql,
                "UPDATE demo_job SET attempts = ?, next_at = ? WHERE revision_id = ? AND kind = ?",
                vec![
                    written.attempts.into(),
                    now.saturating_add(job_backoff_ms(written.attempts)).into(),
                    written.revision.as_str().into(),
                    written.kind.as_str().into(),
                ],
            )
        })?;
        Ok(Some(counted))
    }

    /// Runs `f` on the room's SQL in one transaction.
    fn in_tx(&self, f: impl FnOnce(&SqlStorage) -> R<()> + 'static) -> R<()> {
        let sql = self.state.storage().sql();
        transaction_sync(&self.state, move || f(&sql))
    }

    /// A revision's upload, then its own host's entry, then `served`.
    async fn demo_upload(
        &self,
        sql: &SqlStorage,
        provider: &Provider,
        domain: &str,
        job: Job,
        found: Revision,
        now: i64,
    ) -> R<()> {
        let state = match found.state {
            RevisionState::Requested => match start_upload(found.state) {
                Ok(next) => {
                    let id = found.id.clone();
                    self.in_tx(move |sql| {
                        exec(
                            sql,
                            "UPDATE demo_revision SET state = ? WHERE id = ? AND state = 'requested'",
                            vec![next.as_str().into(), id.as_str().into()],
                        )
                    })?;
                    next
                }
                Err(_) => return self.in_tx(move |sql| done(sql, &job)),
            },
            RevisionState::Uploading => RevisionState::Uploading,
            // Taken down, failed or already served: nothing left for this job.
            _ => return self.in_tx(move |sql| done(sql, &job)),
        };
        // Held down by an operator (the security review of PR 1041, HIGH): nothing is served, and what it wrote goes.
        if design::serving_held(sql)? {
            return self.in_tx(move |sql| fail(sql, &job, DemoProblem::Unavailable, now));
        }
        let host = format!("{}.{domain}", found.label);
        // A try after the upload and the entry were written, but before the marker came back through the host (slice
        // G5): the marker is fetched first, and if it is already this revision's, nothing is read or uploaded again. Its
        // entry may have been written under an access or epoch that moved since, so every entry is written again.
        if state == RevisionState::Uploading {
            if let (Some(build), Some(tree)) =
                (found.build_id.clone(), recorded_tree(sql, &found.id)?)
            {
                if self.marker_is(&host, &found).await {
                    return self.mark_served(job, &found, state, build, tree, None);
                }
            }
        }
        let room = release_driver::room_id(sql);
        match index_label(&self.env, &room, &found.label, now).await {
            Some(true) => {}
            Some(false) => {
                return self.in_tx(move |sql| fail(sql, &job, DemoProblem::LabelTaken, now))
            }
            None => return self.in_tx(move |sql| retry(sql, &job, now)),
        }
        let (files, tree, build) = match read_mockup(&self.env, sql, &found, true).await? {
            Step::Done(read) => read,
            Step::Retry => return self.in_tx(move |sql| retry(sql, &job, now)),
            Step::Fail(problem) => return self.in_tx(move |sql| fail(sql, &job, problem, now)),
        };
        #[cfg(feature = "failpoints")]
        test_pass_dies(sql)?;
        let Some(script) = demo_script_name(&found.label, &found.id) else {
            return self.in_tx(move |sql| fail(sql, &job, DemoProblem::LabelTaken, now));
        };
        match upload(provider, &script, &found, files).await {
            Step::Done(()) => {}
            Step::Retry => return self.in_tx(move |sql| retry(sql, &job, now)),
            Step::Fail(problem) => return self.in_tx(move |sql| fail(sql, &job, problem, now)),
        }
        let (public, epoch) = access(sql)?;
        let gate_id = gate_id(sql)?;
        let gate = DemoGate::for_revision(found.source == RevisionSource::Draft, public);
        let Some(value) = u64::try_from(epoch)
            .ok()
            .and_then(|epoch| demo_entry_value(gate, &gate_id, epoch, &script))
        else {
            return self.in_tx(move |sql| retry(sql, &job, now));
        };
        // Checked again right before the entry: a suspension since is never served. One that lands after it retires the
        // revision in its own transaction, which owes this upload's writes their cleanup (H1).
        if design::serving_held(sql)? {
            return self.in_tx(move |sql| fail(sql, &job, DemoProblem::Unavailable, now));
        }
        if !provider.write_demo_entry(&host, &value).await {
            return self.in_tx(move |sql| retry(sql, &job, now));
        }
        // What was uploaded, kept on the revision while it is still uploading, so a later try that finds the marker
        // already served needn't read or upload anything again.
        let (kept_id, kept_build, kept_tree) = (found.id.clone(), build.clone(), tree.clone());
        self.in_tx(move |sql| {
            exec(
                sql,
                "UPDATE demo_revision SET build_id = ?, mockup_tree_sha = ? WHERE id = ? AND state = 'uploading'",
                vec![kept_build.as_str().into(), kept_tree.as_str().into(), kept_id.as_str().into()],
            )
        })?;
        // **Served only once the host says so** (slice G5): the marker fetched through the revision's own host, as a
        // visitor would reach it, with a marker token on a Room-only host, must be this revision's. Until then the job
        // tries again, backed off, and after its last try the revision fails `demo_upload_unavailable`.
        if !self.marker_is(&host, &found).await {
            return self.in_tx(move |sql| retry(sql, &job, now));
        }
        self.mark_served(job, &found, state, build, tree, Some((public, epoch)))
    }

    /// Whether the revision's own host serves its marker now: `200` and exactly `demo_marker_body` of its ID and commit.
    async fn marker_is(&self, host: &str, found: &Revision) -> bool {
        let Some(expected) = demo_marker_body(&found.id, &found.commit) else {
            return false;
        };
        matches!(
            crate::content_provider::fetch_marker(&self.env, host).await,
            Some((200, body)) if body == expected.as_bytes()
        )
    }

    /// The revision recorded `served`, in one transaction, unless it was taken down meanwhile. `written` is the access
    /// and epoch its entry was written under, or `None` when that isn't known, and then every entry is written again.
    /// `served_at`, and a draft's 30 days from it, count from now, when the host was seen serving its marker, not from
    /// the start of the pass, which read GitHub and uploaded up to 25 MB first (PR 1039's re-review).
    fn mark_served(
        &self,
        job: Job,
        found: &Revision,
        state: RevisionState,
        build: String,
        tree: String,
        written: Option<(bool, i64)>,
    ) -> R<()> {
        let now = release_now(&self.state.storage().sql());
        let Ok((next, expires)) = served(state, found.source, now) else {
            return self.in_tx(move |sql| done(sql, &job));
        };
        let (sql_tx, id, task) = (
            self.state.storage().sql(),
            found.id.clone(),
            found.task_id.clone(),
        );
        let (job_revision, job_kind) = (job.revision.clone(), job.kind.clone());
        transaction_sync(&self.state, move || {
            exec(
                &sql_tx,
                "DELETE FROM demo_job WHERE revision_id = ? AND kind = ?",
                vec![job_revision.as_str().into(), job_kind.as_str().into()],
            )?;
            // Taken down while it uploaded (archived, deleted, suspended): what it wrote is owed its cleanup, and it is
            // never served (the security review of PR 1039, H1).
            let still = rows(
                &sql_tx,
                "SELECT 1 AS up FROM demo_revision WHERE id = ? AND state = 'uploading'",
                vec![id.as_str().into()],
            )?
            .is_empty()
            .not();
            if !still {
                return exec(
                    &sql_tx,
                    "INSERT OR IGNORE INTO demo_job (revision_id, kind, requested_by, requested_at) VALUES (?, 'retire', ?, ?)",
                    vec![id.as_str().into(), SYSTEM.into(), now.into()],
                );
            }
            // Its entry was written under the access and epoch read before it; if either moved since, every entry is
            // written again (H2).
            if written != Some(access(&sql_tx)?) {
                design::owe_rewrite(&sql_tx, now)?;
            }
            exec(
                &sql_tx,
                "UPDATE demo_revision SET state = ?, served_at = ?, build_id = ?, mockup_tree_sha = ?, expires_at = ? WHERE id = ? AND state = 'uploading'",
                vec![
                    next.as_str().into(),
                    now.into(),
                    build.as_str().into(),
                    tree.as_str().into(),
                    expires.into(),
                    id.as_str().into(),
                ],
            )?;
            store::record_event_about(
                &sql_tx,
                DEMO_REVISION_SERVED,
                SYSTEM,
                Some(&id),
                task.as_deref(),
                &Transition::NONE,
                parties(&sql_tx, task.as_deref())?,
                now,
            )
        })
    }

    /// The main host switched to a revision: its commit uploaded again under the main label, the build checked, then
    /// the main host's entry. A build that doesn't match leaves the earlier current revision serving.
    async fn demo_switch(
        &self,
        sql: &SqlStorage,
        provider: &Provider,
        domain: &str,
        job: Job,
        found: Revision,
        now: i64,
    ) -> R<()> {
        if may_be_current(found.source, found.state).is_err() {
            return self.in_tx(move |sql| done(sql, &job));
        }
        // Held down by an operator (the security review of PR 1041, HIGH): the main host isn't switched.
        if design::serving_held(sql)? {
            return self.switch_failed(&job, DemoProblem::Unavailable, now);
        }
        let Some(recorded) = found.build_id.clone() else {
            return self.in_tx(move |sql| done(sql, &job));
        };
        // The main label: the Demo's, made once and kept, never used by anything else.
        let main = match rows(sql, "SELECT main_label FROM demo_config", vec![])?
            .first()
            .and_then(|row| text(&row["main_label"]))
        {
            Some(label) => label,
            None => {
                let labels: Vec<[u8; 16]> =
                    (0..4).map(|_| uuid::Uuid::new_v4().into_bytes()).collect();
                let label = design::new_label(sql, &labels)?;
                exec(
                    sql,
                    "INSERT INTO demo_config (singleton, main_label, version, set_by, set_at) VALUES (1, ?1, 1, ?2, ?3)
                     ON CONFLICT (singleton) DO UPDATE SET main_label = COALESCE(demo_config.main_label, ?1)",
                    vec![label.as_str().into(), job.requested_by.as_str().into(), now.into()],
                )?;
                label
            }
        };
        let room = release_driver::room_id(sql);
        match index_label(&self.env, &room, &main, now).await {
            Some(true) => {}
            Some(false) => return self.switch_failed(&job, DemoProblem::LabelTaken, now),
            None => return self.in_tx(move |sql| retry(sql, &job, now)),
        }
        let (files, _tree, build) = match read_mockup(&self.env, sql, &found, false).await? {
            Step::Done(read) => read,
            Step::Retry => return self.in_tx(move |sql| retry(sql, &job, now)),
            Step::Fail(problem) => return self.switch_failed(&job, problem, now),
        };
        #[cfg(feature = "failpoints")]
        test_pass_dies(sql)?;
        if let Err(problem) = current_build_check(&recorded, &build) {
            return self.switch_failed(&job, problem, now);
        }
        let Some(script) = demo_script_name(&main, &found.id) else {
            return self.switch_failed(&job, DemoProblem::LabelTaken, now);
        };
        match upload(provider, &script, &found, files).await {
            Step::Done(()) => {}
            Step::Retry => return self.in_tx(move |sql| retry(sql, &job, now)),
            Step::Fail(problem) => return self.switch_failed(&job, problem, now),
        }
        let (public, epoch) = access(sql)?;
        let gate_id = gate_id(sql)?;
        let gate = DemoGate::for_revision(false, public);
        let Some(value) = u64::try_from(epoch)
            .ok()
            .and_then(|epoch| demo_entry_value(gate, &gate_id, epoch, &script))
        else {
            return self.in_tx(move |sql| retry(sql, &job, now));
        };
        if design::serving_held(sql)? {
            return self.switch_failed(&job, DemoProblem::Unavailable, now);
        }
        if !provider
            .write_demo_entry(&format!("{main}.{domain}"), &value)
            .await
        {
            return self.in_tx(move |sql| retry(sql, &job, now));
        }
        let earlier = rows(sql, "SELECT current_revision_id FROM demo_config", vec![])?
            .first()
            .and_then(|row| text(&row["current_revision_id"]));
        let (sql_tx, id) = (self.state.storage().sql(), found.id.clone());
        let (job_revision, job_kind) = (job.revision.clone(), job.kind.clone());
        let switched = Rc::new(RefCell::new(false));
        let switched_tx = switched.clone();
        transaction_sync(&self.state, move || {
            exec(
                &sql_tx,
                "DELETE FROM demo_job WHERE revision_id = ? AND kind = ?",
                vec![job_revision.as_str().into(), job_kind.as_str().into()],
            )?;
            // Retired while it switched: never made current, and the main host's entry just written for it is owed its
            // takedown with the revision's (the security review of PR 1039, H1).
            let servable = rows(
                &sql_tx,
                "SELECT 1 AS ok FROM demo_revision WHERE id = ? AND state IN ('served', 'approved')",
                vec![id.as_str().into()],
            )?
            .is_empty()
            .not();
            if !servable {
                exec(
                    &sql_tx,
                    "INSERT OR IGNORE INTO demo_job (revision_id, kind, requested_by, requested_at) VALUES (?, 'retire', ?, ?)",
                    vec![id.as_str().into(), SYSTEM.into(), now.into()],
                )?;
                // That entry replaced the one naming the revision still current, and the retire takes it down, which
                // would leave the main host serving nothing while the room names a current revision (PR 1039's
                // re-review). A rewrite is owed too: it writes the main host's entry for the current revision again,
                // whichever of the two passes runs first, and its script under the main label was never deleted.
                let current = rows(
                    &sql_tx,
                    "SELECT 1 AS current FROM demo_config WHERE current_revision_id IS NOT NULL AND current_revision_id <> ?",
                    vec![id.as_str().into()],
                )?
                .is_empty()
                .not();
                if current {
                    design::owe_rewrite(&sql_tx, now)?;
                }
                return Ok(());
            }
            if access(&sql_tx)? != (public, epoch) {
                design::owe_rewrite(&sql_tx, now)?;
            }
            exec(
                &sql_tx,
                "UPDATE demo_config SET current_revision_id = ? WHERE singleton = 1",
                vec![id.as_str().into()],
            )?;
            *switched_tx.borrow_mut() = true;
            store::record_event_about(
                &sql_tx,
                DEMO_CURRENT_CHANGED,
                SYSTEM,
                Some(&id),
                None,
                &Transition::NONE,
                roles::room_approvers(&sql_tx, SYSTEM)?,
                now,
            )
        })?;
        if !*switched.borrow() {
            return Ok(());
        }
        // The earlier current revision's copy under the main label serves nothing now: it goes, best effort.
        if let Some(earlier) = earlier.filter(|earlier| *earlier != found.id) {
            if let Some(old) = demo_script_name(&main, &earlier) {
                if !deleted(provider.delete_script(&old).await) {
                    console_error!(
                        "demo: an earlier main script wasn't deleted: code=demo_main_script_left"
                    );
                }
            }
        }
        Ok(())
    }

    /// A switch that didn't happen: the earlier current revision keeps serving, and the owner and admins are told why.
    fn switch_failed(&self, job: &Job, problem: DemoProblem, now: i64) -> R<()> {
        let job = job.clone();
        self.in_tx(move |sql| current_failed(sql, &job, problem, now))
    }

    /// A retired revision taken down: its own host's entry and script, and the main host's if it names this revision.
    async fn demo_retire(
        &self,
        sql: &SqlStorage,
        provider: &Provider,
        domain: &str,
        job: Job,
        found: &Revision,
    ) -> R<()> {
        let now = release_now(sql);
        // A retired revision, or one failed while it uploaded, whose writes are owed their cleanup (H1).
        if !matches!(found.state, RevisionState::Retired | RevisionState::Failed) {
            return self.in_tx(move |sql| done(sql, &job));
        }
        if !provider
            .delete_demo_entry(&format!("{}.{domain}", found.label))
            .await
        {
            return self.in_tx(move |sql| retry(sql, &job, now));
        }
        if let Some(script) = demo_script_name(&found.label, &found.id) {
            if !deleted(provider.delete_script(&script).await) {
                return self.in_tx(move |sql| retry(sql, &job, now));
            }
        }
        // The main host: only while its entry names this revision's script there, so a newer current one is left alone.
        let main = rows(sql, "SELECT main_label FROM demo_config", vec![])?
            .first()
            .and_then(|row| text(&row["main_label"]));
        if let Some(main) = main {
            if let Some(script) = demo_script_name(&main, &found.id) {
                let host = format!("{main}.{domain}");
                match provider.read_raw_entry(&host).await {
                    Raw::Value(value)
                        if demo_entry_script(&value)
                            .is_some_and(|entry| entry.script == script) =>
                    {
                        if !provider.delete_demo_entry(&host).await {
                            return self.in_tx(move |sql| retry(sql, &job, now));
                        }
                    }
                    Raw::Value(_) | Raw::Absent | Raw::NotText => {}
                    Raw::Unknown => return self.in_tx(move |sql| retry(sql, &job, now)),
                }
                if !deleted(provider.delete_script(&script).await) {
                    return self.in_tx(move |sql| retry(sql, &job, now));
                }
            }
        }
        self.in_tx(move |sql| done(sql, &job))
    }
}

impl Workspace {
    /// Every live Demo entry written again with the access and epoch the room holds now (H2): each served or approved
    /// revision's own host, and the main host while a revision is current. Done when every write was taken; otherwise
    /// tried again, backed off.
    async fn demo_rewrite(
        &self,
        sql: &SqlStorage,
        provider: &Provider,
        domain: &str,
        now: i64,
    ) -> R<()> {
        // **Never while an operator holds the room down** (ruling 87 review): the hold takes every Demo entry down, so
        // there is nothing to rewrite, and writing a live revision's entry would serve it again. The owing is dropped,
        // not kept, since lifting the hold serves nothing again by itself.
        if design::serving_held(sql)? {
            return self.in_tx(move |sql| drop_rewrite(sql, now));
        }
        let (public, epoch) = access(sql)?;
        let gate_id = gate_id(sql)?;
        let Ok(epoch_u) = u64::try_from(epoch) else {
            return Ok(());
        };
        let live: Vec<(String, String, bool)> = rows(
            sql,
            // An upload whose entry is written and whose marker hasn't come back yet has a live entry too (the
            // security review of PR 1041, MEDIUM): its build is recorded once the entry is written.
            "SELECT id, label, source FROM demo_revision WHERE state IN ('served', 'approved') OR (state = 'uploading' AND build_id IS NOT NULL)",
            vec![],
        )?
        .iter()
        .filter_map(|row| {
            Some((
                text(&row["id"])?,
                text(&row["label"])?,
                row["source"].as_str()? == "draft",
            ))
        })
        .collect();
        let main = rows(
            sql,
            "SELECT main_label, current_revision_id FROM demo_config",
            vec![],
        )?
        .first()
        .and_then(|row| {
            Some((
                text(&row["main_label"])?,
                text(&row["current_revision_id"])?,
            ))
        });
        // Each host and the entry it is owed, the main host's last; `None` when no entry can be made for it.
        let targets =
            live.iter()
                .map(|(id, label, draft)| (label, id, DemoGate::for_revision(*draft, public)))
                .chain(main.iter().map(|(label, current)| {
                    (label, current, DemoGate::for_revision(false, public))
                }))
                .map(|(label, id, gate)| {
                    (
                        format!("{label}.{domain}"),
                        demo_script_name(label, id)
                            .and_then(|script| demo_entry_value(gate, &gate_id, epoch_u, &script)),
                    )
                })
                .collect::<Vec<_>>();
        let mut all_written = true;
        for (host, value) in targets {
            // Checked again before every write, not only at the start (issue 979 review): a hold can land while an
            // earlier write is awaited, and once it has, no further entry is written. A hold that lands while a write
            // is itself in flight can still let that one write through; the hold's own takedown retires every live
            // revision in its transaction and owes each a retire, which deletes the entry this wrote.
            if design::serving_held(sql)? {
                return self.in_tx(move |sql| drop_rewrite(sql, now));
            }
            let written = match value {
                Some(value) => provider.write_demo_entry(&host, &value).await,
                None => false,
            };
            all_written &= written;
            #[cfg(feature = "failpoints")]
            test_hold_lands(sql, now)?;
        }
        self.in_tx(move |sql| {
            // A newer owing since this pass read the room starts afresh rather than being taken as done.
            let changed = access(sql)? != (public, epoch);
            if all_written && !changed {
                exec(
                    sql,
                    "DELETE FROM demo_rewrite WHERE owed_at <= ?",
                    vec![now.into()],
                )
            } else if all_written {
                Ok(())
            } else {
                let attempts = rows(sql, "SELECT attempts FROM demo_rewrite", vec![])?
                    .first()
                    .map_or(0, |row| int(&row["attempts"]))
                    .saturating_add(1);
                exec(
                    sql,
                    "UPDATE demo_rewrite SET attempts = ?, next_at = ?",
                    vec![
                        attempts.into(),
                        now.saturating_add(job_backoff_ms(attempts)).into(),
                    ],
                )
            }
        })
    }
}
