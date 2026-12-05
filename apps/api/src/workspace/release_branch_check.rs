//! GitHub's own word on the Release branch (issue 835, slice R3; `docs/spec/RELEASE-BRANCHES.md` 3.1 to 3.3,
//! recommendations accepted by the owner 2026-12-03). The room's rows say which commit should be the branch's head
//! (`release_moves`); this reads GitHub to confirm it, and asks whether the candidate's history holds the live release's
//! commit, at the three points the design names: a request, an approval and commit live. Every pass of the job between
//! them decides from the rows alone (`release_recheck`), since under ADR 0009's rulesets only Podster moves the branch.
//!
//! - **Outside the transaction** ([`Workspace::read_branch`]): the head of the branch releases come from (the ready
//!   separate Release branch, else the repository's default branch, `releasing_branch`), with the release App's own
//!   read-only token, and at most one compare, `compare/{live}...{candidate}`, only when the room has a live release and
//!   no answer about that same release is on record (`release_candidate`). Both are reserved from the deployment's read
//!   budget first, under the release's ID. Anything that doesn't answer is no answer.
//! - **Inside it** ([`check`]): `podster_core::release_candidate::check_branch`, on the room's rows now and what was
//!   read. A read about another head than the rows hold now, or about another live release, decides nothing: it fails
//!   closed as `release_branch_unverified`, as does a read that couldn't be made. A head GitHub names that isn't the
//!   room's is `release_branch_unexpected`, unless a merge of the room's was in flight, when GitHub moves first and the
//!   room records it a moment later: that is unverified too, and asking again settles it.
//! - **Operators are told** of an unexpected head by the finding `release_branch_unexpected`, about the room by its ID,
//!   once the rows read again after GitHub's answer still say no merge was in flight. The room's managers hear of it as
//!   `release.failed` with that code where it ends a release.
//!
//! A rollback and a preview aren't held to any of this, and nothing is read for them. **No branch name or commit goes in
//! a log or an event:** logs carry the room's ID and codes.
use super::*;
use crate::github::release_read::{reserve, Attempt, ReleaseApp, ReleaseReader};
use podster_core::release_candidate::{
    check_branch, BranchFacts, BranchRefusal, Candidate, GithubHead, LiveHistory,
};
use podster_policy::release::{authorize_release_list, lists_release};

/// The finding operators are told by when GitHub's head isn't where Podster left it.
const UNEXPECTED_FINDING: &str = "release_branch_unexpected";
/// How long a candidate read is kept for the room's Ship screen before GitHub is asked again (the design's 4.2).
const CANDIDATE_CACHE_MS: i64 = 30_000;
/// How long a candidate read GitHub didn't answer is kept: shorter, so a passing fault clears soon, but long enough that
/// page views while GitHub is down don't each spend a read (the security review of PR 944, F2).
const UNREAD_CACHE_MS: i64 = 15_000;
/// How long a compare's answer is kept by the two commits it was about. Two commits' histories never change, so this
/// bounds memory, not truth.
const COMPARE_CACHE_MS: i64 = 10 * 60_000;
/// The most compares kept at once, across the isolate's rooms.
const COMPARE_CACHE_MAX: usize = 256;

/// GitHub's head as read, owned.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Head {
    Unread,
    Missing,
    At(String),
}

/// What one read of GitHub was about, and what it found. Never taken from a request.
#[derive(Clone, Debug)]
pub(super) struct BranchRead {
    /// The head the room had recorded when GitHub was read.
    about_head: Option<String>,
    head: Head,
    /// The live release the history answer is about, `None` when nothing was live, and the answer.
    about_live: Option<String>,
    history: LiveHistory,
}

impl BranchRead {
    /// Nothing read: every check on it fails closed.
    pub(super) fn unread() -> BranchRead {
        BranchRead {
            about_head: None,
            head: Head::Unread,
            about_live: None,
            history: LiveHistory::Unknown,
        }
    }

    /// The live release and the answer about it, for the request's record (`release_candidate`).
    pub(super) fn live(&self) -> (Option<&str>, LiveHistory) {
        (self.about_live.as_deref(), self.history)
    }

    fn github_head(&self) -> GithubHead<'_> {
        match &self.head {
            Head::Unread => GithubHead::Unread,
            Head::Missing => GithubHead::Missing,
            Head::At(sha) => GithubHead::At(sha),
        }
    }
}

/// The branch releases come from now: the separate Release branch once a setup read it back ready, else the
/// repository's default branch (`releasing_branch`, PR 940). `None` with no GitHub link.
pub(super) fn releasing_branch(sql: &SqlStorage) -> R<Option<String>> {
    if let Some(branch) = super::release_branch_setup::ready_branch(sql)? {
        return Ok(Some(branch));
    }
    Ok(rows(
        sql,
        "SELECT default_branch FROM repo_link WHERE provider = 'github'",
        vec![],
    )?
    .first()
    .and_then(|row| text(&row["default_branch"])))
}

/// Production's release the room serves now, by its ID and commit: the newest live or served one under a production
/// label. A preview is never it.
pub(super) fn live_release(sql: &SqlStorage) -> R<Option<(String, String)>> {
    Ok(rows(
        sql,
        "SELECT r.id, r.commit_sha FROM release r JOIN app_label l ON l.label = r.label AND l.kind = 'production'
          WHERE r.state IN ('live', 'served') ORDER BY r.seq DESC LIMIT 1",
        vec![],
    )?
    .first()
    .and_then(|row| Some((text(&row["id"])?, text(&row["commit_sha"])?))))
}

/// Whether a merge of the room's was called on GitHub and isn't recorded as ended: GitHub's head can be ahead of the
/// room's record until the job confirms it.
pub(super) fn merge_in_flight(sql: &SqlStorage) -> R<bool> {
    // A promotion's merge called and not yet settled moves the Release branch the same way (issue 835, slice R5).
    if super::release_promotion::called_in_flight(sql)? {
        return Ok(true);
    }
    Ok(!rows(
        sql,
        "SELECT 1 AS found FROM task_change
          WHERE merge_state = 'outcome_unknown' OR (merge_state = 'requested' AND merge_called_at IS NOT NULL) LIMIT 1",
        vec![],
    )?
    .is_empty())
}

/// What the request recorded of the live release when it was asked: its ID and the answer about it.
pub(super) fn recorded_live(
    sql: &SqlStorage,
    release_id: &str,
) -> R<Option<(Option<String>, LiveHistory)>> {
    Ok(rows(
        sql,
        "SELECT live_release_id, contains_live FROM release_candidate WHERE release_id = ?",
        vec![release_id.into()],
    )?
    .first()
    .map(|row| {
        let live = text(&row["live_release_id"]);
        let history = match &live {
            None => LiveHistory::NoLive,
            Some(_) => LiveHistory::from_stored(row["contains_live"].as_i64()),
        };
        (live, history)
    }))
}

/// Whether `asked_sha` is the Release branch's head by the room's rows now and by `read`, in the caller's transaction.
/// `exempt` for a rollback or a preview, which aren't held to it.
pub(super) fn check(
    sql: &SqlStorage,
    asked_sha: &str,
    exempt: bool,
    read: &BranchRead,
) -> R<Result<(), BranchRefusal>> {
    if exempt {
        return Ok(Ok(()));
    }
    let head = super::release_moves::release_head(sql)?;
    let live = live_release(sql)?;
    let history = match (&live, &read.about_live) {
        (None, _) => LiveHistory::NoLive,
        (Some((now, _)), Some(about)) if now == about => read.history,
        _ => LiveHistory::Unknown,
    };
    Ok(check_branch(
        asked_sha,
        BranchFacts {
            candidate: Candidate::Head(head.as_deref()),
            read_about: read.about_head.as_deref(),
            github_head: read.github_head(),
            merge_in_flight: merge_in_flight(sql)?,
            live: history,
        },
    ))
}

/// A refusal as a request answers it: unverified is 503, as nothing about the release is known; the others 409.
pub(super) fn refused(refusal: BranchRefusal) -> ApiError {
    let status = match refusal {
        BranchRefusal::Unverified => 503,
        _ => 409,
    };
    // `BranchRefusal::code` is marked reasons, since its codes are data elsewhere; these are what a request answers.
    let code = refusal.code();
    // error-codes: release_candidate_stale, release_branch_unverified, release_branch_unexpected, release_would_discard_live
    ApiError::api(status, code)
}

/// What the request decided on, beside its release: the candidate, its branch's role, and the live release it was
/// compared with, IDs and a commit only, in the caller's transaction.
pub(super) fn record_candidate(
    sql: &SqlStorage,
    release_id: &str,
    candidate_sha: &str,
    read: &BranchRead,
    now: i64,
) -> R<()> {
    let (live, history) = read.live();
    exec(
        sql,
        "INSERT INTO release_candidate (release_id, candidate_sha, branch_role, live_release_id, contains_live, checked_at)
           VALUES (?, ?, 'release', ?, ?, ?)",
        vec![
            release_id.into(),
            candidate_sha.into(),
            live.map_or(V::Null, V::from),
            match live {
                Some(_) => history.stored().map_or(V::Null, V::from),
                None => V::Null,
            },
            now.into(),
        ],
    )
}

/// One candidate read, as `getReleaseCandidate` keeps it for a short while, per room.
#[derive(Clone)]
struct Cached {
    at: i64,
    about_head: Option<String>,
    about_live: Option<String>,
    read: BranchRead,
    verified_at: Option<i64>,
}

/// A compare kept: the room, the live release and the candidate commit.
type CompareKey = (String, String, String);

thread_local! {
    /// Candidate reads by room ID. Several rooms may share an isolate, so each is kept under its own ID; a read older
    /// than [`CANDIDATE_CACHE_MS`] is dropped when any is kept. A restart forgets them all.
    static CANDIDATES: RefCell<std::collections::HashMap<String, Cached>> = RefCell::new(std::collections::HashMap::new());
    /// Compares' answers by room, live release and candidate commit, with when they were kept.
    static COMPARES: RefCell<std::collections::HashMap<CompareKey, (i64, LiveHistory)>> = RefCell::new(std::collections::HashMap::new());
}

/// What a request recorded of this very live release and candidate, where it holds an answer: reused before a compare.
fn recorded_compare(sql: &SqlStorage, live: &str, candidate: &str) -> R<Option<LiveHistory>> {
    Ok(rows(
        sql,
        "SELECT contains_live FROM release_candidate
          WHERE live_release_id = ? AND candidate_sha = ? AND contains_live IS NOT NULL ORDER BY checked_at DESC LIMIT 1",
        vec![live.into(), candidate.into()],
    )?
    .first()
    .map(|row| LiveHistory::from_stored(row["contains_live"].as_i64()))
    .filter(|history| *history != LiveHistory::Unknown))
}

/// `getReleaseCandidate`: the Release branch's head, as the room and GitHub know it, for a person in the room who isn't
/// a guest. `{ branch, sha, preview_sha, task_id, task_ids_since_live, live_task_ids, live_release_id, verified_at, state }`.
/// `state` is `ready`, `unverified` (GitHub didn't answer, or the room's record names no head), `unexpected` or
/// `would_discard_live`. Only tasks the caller may see are named.
pub(super) fn candidate_view(
    sql: &SqlStorage,
    who: &Participant,
    read: &BranchRead,
    verified_at: Option<i64>,
) -> R<Value> {
    let head = super::release_moves::release_head(sql)?;
    let state = match &head {
        None => "unverified",
        Some(sha) => match check(sql, sha, false, read)? {
            Ok(()) => "ready",
            Err(BranchRefusal::Unexpected) => "unexpected",
            Err(BranchRefusal::WouldDiscardLive) => "would_discard_live",
            Err(BranchRefusal::Stale | BranchRefusal::Unverified) => "unverified",
        },
    };
    let live = live_release(sql)?;
    // A task is named only to whoever is shown its change, as `listReleases` lists a release.
    let visible = |task: &str| -> R<bool> {
        Ok(load_task(sql, task)?.is_some_and(|task| lists_release(&who.caller, Some(&task))))
    };
    // The live release by its ID only to whoever `listReleases` would list it to.
    let live_shown = match &live {
        Some((id, _)) => {
            let task = rows(
                sql,
                "SELECT task_id FROM release WHERE id = ?",
                vec![id.as_str().into()],
            )?
            .first()
            .and_then(|row| text(&row["task_id"]));
            let task = match task {
                Some(task) => load_task(sql, &task)?,
                None => None,
            };
            lists_release(&who.caller, task.as_ref()).then(|| id.clone())
        }
        None => None,
    };
    // The room's own moves on the Release branch since the live release's commit, newest first: the tasks in the
    // candidate that customers don't have yet. With nothing live, every merge on record.
    let since = match &live {
        Some((_, commit)) => rows(
            sql,
            "SELECT max(seq) AS seq FROM release_branch_move WHERE branch_role = 'release' AND sha = ?",
            vec![commit.as_str().into()],
        )?
        .first()
        .and_then(|row| row["seq"].as_i64()),
        None => Some(0),
    };
    // With a separate Release branch (issue 835, slice R5) its moves are its start and promotions, which name no task: the
    // tasks are the Preview branch's merges between the commit what's live came from and the one the head came from.
    let separate = super::release_branch_setup::ready_branch(sql)?.is_some();
    let range = if separate {
        let preview_seq = |sha: &str| -> R<Option<i64>> {
            Ok(rows(
                sql,
                "SELECT max(seq) AS seq FROM release_branch_move WHERE branch_role = 'preview' AND sha = ?",
                vec![sha.into()],
            )?
            .first()
            .and_then(|row| row["seq"].as_i64()))
        };
        let from = match &live {
            Some((_, commit)) => preview_seq(&super::release_promotion::source_of(sql, commit)?)?,
            None => Some(0),
        };
        let to = match super::release_promotion::release_source(sql)? {
            Some(source) => preview_seq(&source)?,
            None => None,
        };
        from.zip(to).map(|(from, to)| ("preview", from, to))
    } else {
        since.map(|since| ("release", since, i64::MAX))
    };
    let mut task_ids = Vec::new();
    if let Some((role, since, upto)) = range {
        for row in rows(
            sql,
            "SELECT DISTINCT task_id FROM release_branch_move
              WHERE branch_role = ? AND kind = 'merge' AND seq > ? AND seq <= ? AND task_id IS NOT NULL ORDER BY seq DESC LIMIT 50",
            vec![role.into(), since.into(), upto.into()],
        )? {
            if let Some(task) = text(&row["task_id"]) {
                if visible(&task)? {
                    task_ids.push(task);
                }
            }
        }
    }
    // The tasks what's live carries (issue 951's staging check), for Ship's "Approved, not live yet": the Preview branch's
    // merges up to the one what's live came from, newest first, at most 50, each one the caller is shown. Every task
    // merge is a Preview branch move, on one branch or two, and under the rulesets each is on top of the one before, so
    // the move what's live came from holds every merge recorded before it. Only plain merges count: an `ambiguous` move,
    // or a merge the record misses, is left out, so a reader shows it as not live yet rather than hide work customers
    // don't have. Nothing live, or a live commit the record can't place, lists none.
    let mut live_task_ids = Vec::new();
    let live_from = match &live {
        Some((_, commit)) => rows(
            sql,
            "SELECT max(seq) AS seq FROM release_branch_move WHERE branch_role = 'preview' AND kind <> 'ambiguous' AND sha = ?",
            vec![super::release_promotion::source_of(sql, commit)?.as_str().into()],
        )?
        .first()
        .and_then(|row| row["seq"].as_i64()),
        None => None,
    };
    if let Some(upto) = live_from {
        for row in rows(
            sql,
            "SELECT DISTINCT task_id FROM release_branch_move
              WHERE branch_role = 'preview' AND kind = 'merge' AND seq <= ? AND task_id IS NOT NULL ORDER BY seq DESC LIMIT 50",
            vec![upto.into()],
        )? {
            if let Some(task) = text(&row["task_id"]) {
                if visible(&task)? {
                    live_task_ids.push(task);
                }
            }
        }
    }
    // The head's own task, when the head is a merge the caller may see: what a request names.
    let head_task = match &head {
        Some(sha) => rows(
            sql,
            "SELECT task_id, kind FROM release_branch_move WHERE branch_role = 'release' ORDER BY seq DESC LIMIT 1",
            vec![],
        )?
        .first()
        .filter(|row| row["kind"].as_str() == Some("merge"))
        .and_then(|row| text(&row["task_id"]))
        .filter(|_| !sha.is_empty()),
        None => None,
    };
    let head_task = match head_task {
        Some(task) if visible(&task)? => Some(task),
        _ => None,
    };
    Ok(json!({
        "branch": releasing_branch(sql)?,
        "sha": head,
        // The Preview branch's head as the room recorded it (issue 835, slice R5): what a promotion names, a commit only.
        "preview_sha": super::release_moves::preview_head(sql)?,
        "task_id": head_task,
        "task_ids_since_live": task_ids,
        "live_task_ids": live_task_ids,
        "live_release_id": live_shown,
        "verified_at": verified_at,
        "state": state,
    }))
}

impl Workspace {
    /// Reads GitHub for the room's Release branch, outside any transaction, reserving the reads under `reserve_as` (a
    /// release's ID). `known` is what the request recorded of the live release, so the compare is made only when the
    /// live release changed since or nothing is on record. Never fails: what couldn't be read is unread.
    pub(super) async fn read_branch(
        &self,
        reserve_as: &str,
        known: Option<(Option<String>, LiveHistory)>,
    ) -> BranchRead {
        let sql = self.state.storage().sql();
        let about = (|| -> R<_> {
            let repo = rows(
                &sql,
                "SELECT provider_repo_id FROM repo_link WHERE provider = 'github'",
                vec![],
            )?
            .first()
            .map(|row| int(&row["provider_repo_id"]));
            Ok((
                repo,
                releasing_branch(&sql)?,
                super::release_moves::release_head(&sql)?,
                live_release(&sql)?,
                super::release_driver::read_owner(&sql).ok(),
            ))
        })();
        let Ok((Some(repo_id), Some(branch), Some(about_head), live, Some(owner))) = about else {
            return BranchRead::unread();
        };
        // The answer about this very live release, if the request kept one.
        let kept = match (&live, known) {
            (None, _) => Some(LiveHistory::NoLive),
            (Some((id, _)), Some((Some(known_id), history)))
                if *id == known_id && history != LiveHistory::Unknown =>
            {
                Some(history)
            }
            _ => None,
        };
        let mut read = BranchRead {
            about_head: Some(about_head.clone()),
            head: Head::Unread,
            about_live: live.as_ref().map(|(id, _)| id.clone()),
            history: kept.unwrap_or(LiveHistory::Unknown),
        };
        let Some(app) = ReleaseApp::from_env(&self.env) else {
            return read;
        };
        let attempt = Attempt::by_the_clock();
        let reads = if kept.is_some() { 1 } else { 2 };
        if reserve(&self.env, reserve_as, &owner, reads, &attempt)
            .await
            .is_err()
        {
            return read;
        }
        let Ok(reader) = ReleaseReader::open(&app, repo_id, &attempt).await else {
            return read;
        };
        read.head = match reader.branch_head(&branch).await {
            None => Head::Unread,
            Some(None) => Head::Missing,
            Some(Some(sha)) => Head::At(sha),
        };
        if let (None, Some((_, live_commit)), Head::At(_)) = (kept, &live, &read.head) {
            read.history = LiveHistory::from_compare(
                reader
                    .compare_status(live_commit, &about_head)
                    .await
                    .as_deref(),
            );
        }
        reader.close().await;
        let elsewhere = match &read.head {
            Head::Missing => true,
            Head::At(sha) => *sha != about_head,
            Head::Unread => false,
        };
        if elsewhere {
            self.tell_unexpected(&about_head).await;
        }
        read
    }

    /// GitHub's word for one release, at its approval or its commit live (slice R3). `None` for a release that isn't held
    /// to the candidate, a rollback or a preview, for which nothing is read. **Read only when the release's commit is the
    /// head the room recorded:** otherwise the rows refuse it already, and an unread answer stands in, which fails closed
    /// should the rows say otherwise by the transaction.
    pub(super) async fn branch_read_for(&self, release_id: &str) -> R<Option<BranchRead>> {
        let sql = self.state.storage().sql();
        if super::preview::is_preview(&sql, release_id)?
            || super::release_rollback::target_of(&sql, release_id)?.is_some()
        {
            return Ok(None);
        }
        let commit = rows(
            &sql,
            "SELECT commit_sha FROM release WHERE id = ?",
            vec![release_id.into()],
        )?
        .first()
        .and_then(|row| text(&row["commit_sha"]));
        let head = super::release_moves::release_head(&sql)?;
        if commit.is_none() || commit != head {
            return Ok(Some(BranchRead::unread()));
        }
        let known = recorded_live(&sql, release_id)?;
        Ok(Some(self.read_branch(release_id, known).await))
    }

    /// Operators are told GitHub's head isn't where Podster left it, about the room by its ID, only if the rows read
    /// again now still hold the head the read was about and no merge of the room's is in flight. Logged by code.
    async fn tell_unexpected(&self, about_head: &str) {
        let sql = self.state.storage().sql();
        let still = super::release_moves::release_head(&sql)
            .ok()
            .flatten()
            .is_some_and(|head| head == about_head);
        if !still || merge_in_flight(&sql).unwrap_or(true) {
            return;
        }
        self.file_unexpected_finding().await;
    }

    /// Files the finding `release_branch_unexpected` about the room, by its ID, for operators, and logs it by code: a
    /// release's check once its rows still agree, and a promotion's job when it reads the Release branch elsewhere than
    /// the room recorded (ruling 46).
    pub(super) async fn file_unexpected_finding(&self) {
        let sql = self.state.storage().sql();
        let room = super::release_driver::room_id(&sql);
        console_error!(
            "release: the Release branch isn't where Podster left it: room={room} code={UNEXPECTED_FINDING}"
        );
        if room.is_empty() {
            return;
        }
        let finding = json!({ "code": UNEXPECTED_FINDING, "subject": room });
        let told = crate::moderation::call(
            &self.env,
            crate::reconcile::FINDING_PATH,
            Method::Post,
            Some(finding),
        )
        .await
        .is_ok_and(|response| response.status_code() == 200);
        if !told {
            console_error!(
                "release: operators weren't told of the Release branch: code=finding_not_kept"
            );
        }
    }

    /// `getReleaseCandidate`'s read: GitHub asked at most once a [`CANDIDATE_CACHE_MS`] per room, for the head and the
    /// live release the room holds now, under a reservation of its own. Then the view, on the rows now.
    pub(super) async fn release_candidate_read(&self, who: &Participant) -> R<Value> {
        // Who first, by the room's rows: nothing is read outside for anyone `listReleases` wouldn't answer.
        authorize_release_list(&who.caller).map_err(super::release_config::denial)?;
        let sql = self.state.storage().sql();
        let room = super::release_driver::room_id(&sql);
        let head = super::release_moves::release_head(&sql)?;
        let live = live_release(&sql)?.map(|(id, _)| id);
        let now = now_ms();
        // A room that can't name itself keeps nothing, so no two rooms ever share a read (F4).
        let cached = (!room.is_empty())
            .then(|| {
                CANDIDATES.with(|all| {
                    all.borrow()
                        .get(&room)
                        .filter(|c| {
                            let keep = if c.verified_at.is_some() {
                                CANDIDATE_CACHE_MS
                            } else {
                                UNREAD_CACHE_MS
                            };
                            now.saturating_sub(c.at) < keep
                                && c.about_head == head
                                && c.about_live == live
                        })
                        .cloned()
                })
            })
            .flatten();
        let (read, verified_at) = match cached {
            Some(cached) => (cached.read, cached.verified_at),
            None if head.is_none() => (BranchRead::unread(), None),
            None => {
                // The compare's answer, where one is known for this live release and candidate: a request's record,
                // then one kept here. Only the head is read then (F2).
                let known = match (&live, &head) {
                    (Some(live_id), Some(sha)) => {
                        let kept = COMPARES.with(|all| {
                            all.borrow()
                                .get(&(room.clone(), live_id.clone(), sha.clone()))
                                .filter(|(at, _)| now.saturating_sub(*at) < COMPARE_CACHE_MS)
                                .map(|(_, history)| *history)
                        });
                        recorded_compare(&sql, live_id, sha)?
                            .or(kept)
                            .map(|history| (Some(live_id.clone()), history))
                    }
                    _ => None,
                };
                let reserve_as = format!("rel_{}", uuid::Uuid::new_v4().simple());
                let read = self.read_branch(&reserve_as, known).await;
                let verified_at = (read.head != Head::Unread).then_some(now);
                if !room.is_empty() {
                    if let (Some(live_id), Some(sha), LiveHistory::Contains | LiveHistory::Lacks) =
                        (&read.about_live, &read.about_head, read.history)
                    {
                        COMPARES.with(|all| {
                            let mut all = all.borrow_mut();
                            all.retain(|_, (at, _)| now.saturating_sub(*at) < COMPARE_CACHE_MS);
                            if all.len() < COMPARE_CACHE_MAX {
                                all.insert(
                                    (room.clone(), live_id.clone(), sha.clone()),
                                    (now, read.history),
                                );
                            }
                        });
                    }
                    CANDIDATES.with(|all| {
                        let mut all = all.borrow_mut();
                        all.retain(|_, c| now.saturating_sub(c.at) < CANDIDATE_CACHE_MS);
                        all.insert(
                            room.clone(),
                            Cached {
                                at: now,
                                about_head: head.clone(),
                                about_live: live.clone(),
                                read: read.clone(),
                                verified_at,
                            },
                        );
                    });
                }
                (read, verified_at)
            }
        };
        candidate_view(&self.state.storage().sql(), who, &read, verified_at)
    }
}
