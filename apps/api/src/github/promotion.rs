//! The merge App's calls for a promotion (issue 835, slice R5; `docs/spec/RELEASE-BRANCHES.md` 3.4 and spike R1): open or
//! find the pull request from the Preview branch into the separate Release branch, merge it at exactly `expected_sha`, and
//! read back what that did. Marking `expected_sha` is the merge job's own [`super::Merger::mark`].
//!
//! Each call mints its own token for the one repository, checked to be exactly as narrow as asked, and revokes it on
//! every way out, as every merge App call does. What is read is GitHub's answer, never trusted beyond its shape: the job
//! decides on it with `podster_core::release_promotion`. Branch names go only into GitHub's paths and bodies, encoded;
//! never into a log, which carries the room's ID and statuses only.
use super::*;

/// The most open pull requests read into the Release branch when looking for the promotion's own.
const MAX_OPEN_PULLS: usize = 30;

/// A pull request as a promotion needs it, owned. Names longer than a branch of ours are kept as none.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PromotionPullSeen {
    pub number: i64,
    pub state: PullState,
    pub repo_id: Option<i64>,
    pub head_repo_id: Option<i64>,
    pub base_ref: Option<String>,
    pub head_ref: Option<String>,
    pub head_sha: String,
    pub merge_sha: Option<String>,
}

impl PromotionPullSeen {
    pub fn view(&self) -> podster_core::release_promotion::PromotionPull<'_> {
        podster_core::release_promotion::PromotionPull {
            state: self.state,
            repo_id: self.repo_id,
            head_repo_id: self.head_repo_id,
            base_ref: self.base_ref.as_deref(),
            head_ref: self.head_ref.as_deref(),
            head_sha: &self.head_sha,
            merge_sha: self.merge_sha.as_deref(),
        }
    }
}

/// What a read after the merge showed, owned. `None` for what couldn't be read.
#[derive(Clone, Debug, Default)]
pub struct PromotionSeen {
    pub pull: Option<PromotionPullSeen>,
    pub release_head: Option<String>,
    pub head_parents: Option<(String, String)>,
}

impl PromotionSeen {
    pub fn view(&self) -> podster_core::release_promotion::AfterMerge<'_> {
        podster_core::release_promotion::AfterMerge {
            pull: self.pull.as_ref().map(PromotionPullSeen::view),
            release_head: self.release_head.as_deref(),
            head_parents: self
                .head_parents
                .as_ref()
                .map(|(first, second)| (first.as_str(), second.as_str())),
        }
    }
}

/// A pull request's answer, kept only when every field the promotion decides on is of its form.
fn promotion_pull(answer: &Value) -> Option<PromotionPullSeen> {
    let sha = |value: &Value| {
        value
            .as_str()
            .filter(|sha| valid_commit_sha(sha))
            .map(str::to_string)
    };
    let state = match (answer["state"].as_str()?, answer["merged"].as_bool()) {
        ("open", _) => PullState::Open,
        ("closed", Some(true)) => PullState::Merged,
        ("closed", _) => PullState::Closed,
        _ => return None,
    };
    // A list's entry has no `merged` field: an entry that's closed there is never taken for a merge.
    let name = |value: &Value| plain(value, MAX_BRANCH_NAME_BYTES);
    Some(PromotionPullSeen {
        number: id(&answer["number"])?,
        state,
        repo_id: id(&answer["base"]["repo"]["id"]),
        head_repo_id: id(&answer["head"]["repo"]["id"]),
        base_ref: name(&answer["base"]["ref"]),
        head_ref: name(&answer["head"]["ref"]),
        head_sha: sha(&answer["head"]["sha"])?,
        merge_sha: (state == PullState::Merged)
            .then(|| sha(&answer["merge_commit_sha"]))
            .flatten(),
    })
}

impl MergeApp {
    /// The open pull request from `preview` into `release` in the room's own repository, or a new one the merge App opens.
    /// Looked for first, so a pass that died after opening one never opens a second (GitHub allows one open pull request a
    /// pair of branches anyway). The search asks GitHub for that pair alone (`head=<owner>:<preview>` and `base`), so agents'
    /// pull requests into the Release branch can't push the promotion's off the page (ruling 46). An open one an agent's
    /// token made is the same pair of branches, and is merged only at `expected_sha` with Podster's own commit title and
    /// message ([`MergeApp::merge_promotion`]), so none of its text reaches the merge commit. `Ok(None)` when GitHub refused
    /// to open one and none is open. `owner` is the repository's owner's login, from the room's link.
    pub async fn open_promotion(
        &self,
        repo_id: i64,
        owner: &str,
        release: &str,
        preview: &str,
        promotion_id: &str,
    ) -> MergeStepRead<std::result::Result<Option<PromotionPullSeen>, Failure>> {
        let (Some(owner), Some(release), Some(preview)) = (
            plain(&Value::from(owner), MAX_BRANCH_NAME_BYTES).filter(|o| !o.contains('/')),
            plain(&Value::from(release), MAX_BRANCH_NAME_BYTES),
            plain(&Value::from(preview), MAX_BRANCH_NAME_BYTES),
        ) else {
            return MergeStepRead {
                answer: Err(Failure::Unreadable),
                failed_at_mint: true,
                revoked: true,
            };
        };
        let token = match self.narrow(repo_id, TokenPermissions::MERGER).await {
            Ok(token) => token,
            Err((failure, revoked)) => {
                return MergeStepRead {
                    answer: Err(failure),
                    failed_at_mint: true,
                    revoked,
                }
            }
        };
        let find = |token: String, release: String, preview: String| {
            let owner = owner.clone();
            async move {
                let path = format!(
                "/repositories/{repo_id}/pulls?state=open&head={}:{}&base={}&per_page={MAX_OPEN_PULLS}",
                segment(&owner),
                segment(&preview),
                segment(&release)
            );
                match call_within(Method::Get, &path, &token, None, MAX_PULL_ANSWER_BYTES).await? {
                    (200, Value::Array(pulls)) => Ok(pulls
                        .iter()
                        .take(MAX_OPEN_PULLS)
                        .filter_map(promotion_pull)
                        .find(|pull| {
                            pull.state == PullState::Open
                                && pull.repo_id == Some(repo_id)
                                && pull.head_repo_id == Some(repo_id)
                                && pull.base_ref.as_deref() == Some(release.as_str())
                                && pull.head_ref.as_deref() == Some(preview.as_str())
                        })),
                    (200, _) => Err(Failure::Unreadable),
                    (status, _) => Err(Failure::Status(status)),
                }
            }
        };
        let answer = match find(token.clone(), release.clone(), preview.clone()).await {
            Ok(Some(found)) => Ok(Some(found)),
            Ok(None) => {
                let body = json!({
                    "title": format!("Podster promotion {promotion_id}"),
                    "head": preview,
                    "base": release,
                    "body": "Opened by Podster to promote the Preview branch into the Release branch. Podster merges it only at the commit a person promoted.",
                    "maintainer_can_modify": false,
                });
                let path = format!("/repositories/{repo_id}/pulls");
                match call_within(
                    Method::Post,
                    &path,
                    &token,
                    Some(body),
                    MAX_PULL_ANSWER_BYTES,
                )
                .await
                {
                    Ok((201, made)) => promotion_pull(&made).map(Some).ok_or(Failure::Unreadable),
                    // Opened in between, or refused: whatever is open now decides.
                    Ok((422, _)) => find(token.clone(), release.clone(), preview.clone()).await,
                    Ok((status, _)) => Err(Failure::Status(status)),
                    Err(failure) => Err(failure),
                }
            }
            Err(failure) => Err(failure),
        };
        let revoked = self.tokens.revoke_token(&token).await == Revoked::Gone;
        MergeStepRead {
            answer,
            failed_at_mint: false,
            revoked,
        }
    }

    /// Asks GitHub to merge the promotion's pull request as a merge commit, only if its head is still `sha`, with Podster's
    /// own title; then reads back what that did with the same token. The call's status is `None` when no answer came. What
    /// it says is never the outcome: the read is.
    pub async fn merge_promotion(
        &self,
        repo_id: i64,
        number: i64,
        sha: &str,
        release: &str,
        promotion_id: &str,
    ) -> MergeStepRead<(Option<u16>, std::result::Result<PromotionSeen, Failure>)> {
        if !valid_commit_sha(sha) {
            return MergeStepRead {
                answer: (None, Err(Failure::Unreadable)),
                failed_at_mint: true,
                revoked: true,
            };
        }
        let token = match self.narrow(repo_id, TokenPermissions::MERGER).await {
            Ok(token) => token,
            Err((failure, revoked)) => {
                return MergeStepRead {
                    answer: (None, Err(failure)),
                    failed_at_mint: true,
                    revoked,
                }
            }
        };
        let path = format!("/repositories/{repo_id}/pulls/{number}/merge");
        let body = json!({
            "sha": sha,
            "merge_method": "merge",
            "commit_title": format!("Podster promotion {promotion_id}"),
            // Fixed, so an adopted pull request's own text never reaches the merge commit (ruling 46).
            "commit_message": "Merged by Podster's merge App: a person promoted the Preview branch at this pull request's head.",
        });
        let status = match call(Method::Put, &path, &token, Some(body)).await {
            Ok((status, _)) | Err(Failure::RateLimited { status, .. }) => Some(status),
            Err(_) => None,
        };
        let seen = Self::read_promotion_with(&token, repo_id, number, release).await;
        let revoked = self.tokens.revoke_token(&token).await == Revoked::Gone;
        MergeStepRead {
            answer: (status, seen),
            failed_at_mint: false,
            revoked,
        }
    }

    /// Reads the promotion's pull request, the Release branch's head and that head's parents, with a token that can only
    /// read: a later pass's look at a merge whose call is on record.
    pub async fn observe_promotion(
        &self,
        repo_id: i64,
        number: i64,
        release: &str,
    ) -> MergeStepRead<std::result::Result<PromotionSeen, Failure>> {
        let token = match self.narrow(repo_id, TokenPermissions::OBSERVER).await {
            Ok(token) => token,
            Err((failure, revoked)) => {
                return MergeStepRead {
                    answer: Err(failure),
                    failed_at_mint: true,
                    revoked,
                }
            }
        };
        let answer = Self::read_promotion_with(&token, repo_id, number, release).await;
        let revoked = self.tokens.revoke_token(&token).await == Revoked::Gone;
        MergeStepRead {
            answer,
            failed_at_mint: false,
            revoked,
        }
    }

    /// The reads after a merge, with `token`. A pull request that can't be read is a failure; a head or parents that can't
    /// be read are `None`, which settles nothing.
    async fn read_promotion_with(
        token: &str,
        repo_id: i64,
        number: i64,
        release: &str,
    ) -> std::result::Result<PromotionSeen, Failure> {
        let path = format!("/repositories/{repo_id}/pulls/{number}");
        let pull = match call_within(Method::Get, &path, token, None, MAX_PULL_ANSWER_BYTES).await?
        {
            (200, body) => Some(promotion_pull(&body).ok_or(Failure::Unreadable)?),
            (status, _) => return Err(Failure::Status(status)),
        };
        let Some(release) = plain(&Value::from(release), MAX_BRANCH_NAME_BYTES) else {
            return Ok(PromotionSeen {
                pull,
                ..PromotionSeen::default()
            });
        };
        let path = format!(
            "/repositories/{repo_id}/git/ref/{}",
            segment(&format!("heads/{release}"))
        );
        let release_head = match call(Method::Get, &path, token, None).await {
            Ok((200, found)) if found["ref"].as_str() == Some(&format!("refs/heads/{release}")) => {
                found["object"]["sha"]
                    .as_str()
                    .filter(|sha| valid_commit_sha(sha))
                    .map(str::to_string)
            }
            _ => None,
        };
        let head_parents = match &release_head {
            Some(head) => {
                let path = format!("/repositories/{repo_id}/git/commits/{head}");
                match call(Method::Get, &path, token, None).await {
                    Ok((200, commit)) => {
                        let parents: Vec<String> = commit["parents"]
                            .as_array()
                            .map(|all| {
                                all.iter()
                                    .filter_map(|p| p["sha"].as_str())
                                    .filter(|sha| valid_commit_sha(sha))
                                    .map(str::to_string)
                                    .collect()
                            })
                            .unwrap_or_default();
                        // Read, and not a merge commit of two parents: no parents a promotion leaves, which
                        // `decide_landed` refuses rather than reads again.
                        match parents.as_slice() {
                            [first, second] => Some((first.clone(), second.clone())),
                            _ => Some((String::new(), String::new())),
                        }
                    }
                    _ => None,
                }
            }
            None => None,
        };
        Ok(PromotionSeen {
            pull,
            release_head,
            head_parents,
        })
    }
}
