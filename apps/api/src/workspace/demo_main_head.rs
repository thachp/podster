//! **The default branch's head, for "Publish from main"** (issue 979, owed by the review of PR 1090; DESIGN-DEMO.md
//! section 4 and the demo's "Publish mockup/ from main at {commit}?"). `GET demo/main-head` names the commit at the head of
//! the room's linked repository's default branch, so the owner or a human admin can publish it without pasting a commit.
//! It's a convenience: the Demo job checks the commit against the branch again when it publishes
//! (`demo_not_on_default_branch`), so an answer that went stale since grants nothing.
//!
//! - **Rows first** ([`super::design::main_head_standing`]): who may publish from the default branch, then the Design
//!   switch and an operator's hold, before GitHub is asked. A room with no ready repository link answers `commit_sha: null`
//!   and reads nothing.
//! - **One read, reserved first:** `git/ref/heads/{default}` with the release App's read-only token, one read reserved
//!   from the deployment's budget under a key of its own, charged to the room's owner's share, as the release candidate's
//!   read is (`release_branch_check`).
//! - **Kept per room** for [`HEAD_CACHE_MS`], or [`UNREAD_CACHE_MS`] when GitHub didn't answer, by the repository and branch
//!   it was about, so page views can't drain the budget (the cross-component rule on external reads). A restart forgets it.
//! - **No branch name or commit goes in a log.**
use super::*;
use crate::github::release_read::{reserve, Attempt, ReleaseApp, ReleaseReader};

/// How long a head read is kept for the room's Design page before GitHub is asked again.
const HEAD_CACHE_MS: i64 = 30_000;
/// How long a read GitHub didn't answer is kept: shorter, so a passing fault clears soon, but long enough that page views
/// while GitHub is down don't each spend a read.
const UNREAD_CACHE_MS: i64 = 15_000;

#[derive(Clone)]
struct Kept {
    at: i64,
    /// The repository and branch the read was about.
    about: (i64, String),
    /// The head GitHub named, or `None` when it didn't answer or the branch wasn't there.
    head: Option<String>,
}

thread_local! {
    /// Head reads by room ID. Several rooms may share an isolate, so each is kept under its own ID; an old one is dropped
    /// whenever one is kept.
    static HEADS: RefCell<std::collections::HashMap<String, Kept>> = RefCell::new(std::collections::HashMap::new());
}

/// The room's ready GitHub repository and its default branch, from its rows.
fn repository(sql: &SqlStorage) -> R<Option<(i64, String)>> {
    Ok(rows(
        sql,
        "SELECT provider_repo_id, default_branch FROM repo_link WHERE provider = 'github' AND status = 'ready'",
        vec![],
    )?
    .first()
    .and_then(|row| Some((row["provider_repo_id"].as_i64()?, text(&row["default_branch"])?))))
}

fn view(head: Option<String>, read_at: Option<i64>) -> Value {
    json!({ "commit_sha": head, "read_at": read_at })
}

impl Workspace {
    /// `getDemoMainHead`: the rows' checks, then GitHub asked at most once a [`HEAD_CACHE_MS`] per room.
    pub(super) async fn demo_main_head_read(&self, who: &Participant) -> R<Value> {
        let sql = self.state.storage().sql();
        super::design::main_head_standing(&sql, who)?;
        let Some(about) = repository(&sql)? else {
            return Ok(view(None, None));
        };
        let room = super::release_driver::room_id(&sql);
        let now = now_ms();
        // A room that can't name itself keeps nothing, so no two rooms ever share a read.
        let kept = (!room.is_empty())
            .then(|| {
                HEADS.with(|all| {
                    all.borrow()
                        .get(&room)
                        .filter(|kept| {
                            let keep = if kept.head.is_some() {
                                HEAD_CACHE_MS
                            } else {
                                UNREAD_CACHE_MS
                            };
                            now.saturating_sub(kept.at) < keep && kept.about == about
                        })
                        .cloned()
                })
            })
            .flatten();
        if let Some(kept) = kept {
            let at = kept.head.as_ref().map(|_| kept.at);
            return Ok(view(kept.head, at));
        }
        let head = self.read_main_head(&sql, &about).await;
        if !room.is_empty() {
            HEADS.with(|all| {
                let mut all = all.borrow_mut();
                all.retain(|_, kept| now.saturating_sub(kept.at) < HEAD_CACHE_MS);
                all.insert(
                    room.clone(),
                    Kept {
                        at: now,
                        about,
                        head: head.clone(),
                    },
                );
            });
        }
        let at = head.as_ref().map(|_| now);
        Ok(view(head, at))
    }

    /// One read of the default branch's head, reserved from the budget first. `None` for anything that isn't a commit.
    async fn read_main_head(&self, sql: &SqlStorage, about: &(i64, String)) -> Option<String> {
        let owner = super::release_driver::read_owner(sql).ok()?;
        let app = ReleaseApp::from_env(&self.env)?;
        let attempt = Attempt::by_the_clock();
        let key = format!("rel_{}", uuid::Uuid::new_v4().simple());
        if reserve(&self.env, &key, &owner, 1, &attempt).await.is_err() {
            console_error!("design: the default branch's head wasn't read: code=read_budget");
            return None;
        }
        let reader = ReleaseReader::open(&app, about.0, &attempt).await.ok()?;
        let head = reader.branch_head(&about.1).await.flatten();
        reader.close().await;
        head
    }
}
