//! A person's own GitHub repository and its working copy (issue 741, EXISTING-REPO.md sections 4, 6 and 9, which are
//! proposed; slice E5).
//!
//! - **The upstream App reads, and only reads.** Before anything is forked, the job reads the picked repository again by
//!   its ID, with a token from the upstream App's installation the person chose, narrowed to that one repository and to
//!   Contents and Metadata read ([`read_upstream`]). Its ID and key are Worker secrets, `GITHUB_UPSTREAM_APP_ID` and
//!   `GITHUB_UPSTREAM_APP_KEY`, which no deployment sets: the App is the owner's to make (question 2). The installation's
//!   ID comes from the room's request, which the gateway's own read with the person's token verified; a token GitHub
//!   won't mint for it, or won't narrow to the repository, is access lost. **The App the person installed never forks.**
//! - **The fork App forks.** It's an App installed only on Podster's organization, chosen by the Worker's `FORK_APP`
//!   (`podster_core::upstream_link::ForkApp`), which no deployment sets: which App it is, is the owner's open question 2.
//!   Today it can name only the provisioning App. Its fork token is asked for the whole installation, since the copy
//!   doesn't exist yet, for exactly the permissions the fork needs, and revoked as soon as the call ends.
//! - **The copy is the provisioning App's to set up and, on a failure, to delete**, with its token narrowed to the copy,
//!   as for a managed repository. It's the one App that holds Administration write on Podster's organization.
//! - **Unverified against GitHub:** addressing the fork call and the delete as `/repositories/{id}/…`, which the
//!   provisioning job already does for everything else and which the spikes made by name; which status a fork refused by
//!   policy gets; and that GitHub answers a fork into an organization that already holds one of that network with the
//!   existing fork, under its own name.
//!
//! - **Sending (slice E7).** The upstream App's token, narrowed to the person's repository and to Pull requests write, opens
//!   the send's pull request from the copy's `podster/pr/<task_id>` ([`send_pull`]), and one narrowed to Pull requests
//!   read reads it again ([`read_pull`]). Neither can push or merge, and nothing else is ever written to that repository.
//!
//! Tokens and keys stay here. A failure carries a status and none of GitHub's text.
use super::*;
use podster_core::upstream_link::{
    access_lost, classify_fork, Fork, ForkApp, ForkSeen, UpstreamSeen, MAX_FORK_PAGES,
    UPSTREAM_READ_PERMISSIONS,
};
use podster_core::upstream_send::{
    adoptable, bot_login, classify_open, judge_listed, FoundPull, Listed, Opened, Ours,
    UpstreamPrState, UPSTREAM_OBSERVE_PERMISSIONS, UPSTREAM_SEND_PERMISSIONS,
};
use podster_egress::app_key::pkcs8_from_pem;

/// The names of the upstream App's ID and key in the Worker's configuration. Neither is set anywhere.
pub(crate) const UPSTREAM_APP_NAMES: (&str, &str) =
    ("GITHUB_UPSTREAM_APP_ID", "GITHUB_UPSTREAM_APP_KEY");

/// The upstream App, as the room's job reads with it. Never the fork App.
pub struct UpstreamConfig {
    app_id: i64,
    key_pem: String,
}

impl UpstreamConfig {
    pub fn from_env(env: &Env) -> Option<UpstreamConfig> {
        UpstreamConfig::from_lookup(&|name: &str| lookup(env, name))
    }

    /// `None` unless both are set and well-formed, and the App is none of the other four: its ID and key differ from the
    /// provisioning, agent-token, merge and release Apps'. The caller says only that it isn't configured.
    pub fn from_lookup(get: &dyn Fn(&str) -> Option<String>) -> Option<UpstreamConfig> {
        let (app_name, key_name) = UPSTREAM_APP_NAMES;
        let app_id = get(app_name)?.parse::<i64>().ok().filter(|n| *n > 0)?;
        let key_pem = get(key_name)?;
        let key = pkcs8_from_pem(&key_pem)?;
        // The three roles' Apps. The release App reads one repository's tree at a commit and is never configured beside it
        // in a way that matters here; it isn't compared.
        // The three roles' Apps, and the release App, by the names its own module gives them.
        let (release_id, _, release_key) = super::release_read::RELEASE_APP_NAMES;
        let mut others: Vec<(&str, &str)> = Role::ALL
            .iter()
            .map(|role| {
                let (id, _, pem) = role.names();
                (id, pem)
            })
            .collect();
        others.push((release_id, release_key));
        let shared = others.iter().any(|(id, pem)| {
            get(id).and_then(|v| v.parse::<i64>().ok()) == Some(app_id)
                || get(pem).and_then(|pem| pkcs8_from_pem(&pem)).as_ref() == Some(&key)
        });
        if shared {
            console_error!("upstream.app_not_distinct");
            return None;
        }
        Some(UpstreamConfig { app_id, key_pem })
    }
}

/// The picked repository as the upstream App's token read it.
pub struct UpstreamRead {
    pub seen: UpstreamSeen,
    /// Its name, for naming the copy, and `owner/name`, for display. Neither identifies it.
    pub name: String,
    pub full_name: String,
    pub owner_id: i64,
    pub default_branch: String,
    /// When asked for, the owners of the upstream's forks, and whether that list was read to its end
    /// (`podster_core::upstream_link::forks_listed`).
    pub forks: Option<(Vec<i64>, bool)>,
}

/// How the reread ended.
pub enum UpstreamAnswer {
    Read(UpstreamRead),
    /// The installation is gone or suspended, or doesn't reach the repository.
    AccessLost(u16),
    /// No answer to go on: the reread is the job's to try again, or a limit to wait for.
    Failed(Failure),
}

/// Reads the picked repository again, by its ID, with a token from `installation_id` narrowed to it, and, with
/// `list_forks`, the owners of its forks, before a fork call. The token is revoked at the end, on every way out; `false`
/// beside the answer says it couldn't be, and it lives out its hour reading one public repository.
pub async fn read_upstream(
    config: &UpstreamConfig,
    installation_id: i64,
    repo_id: i64,
    list_forks: bool,
) -> (UpstreamAnswer, bool) {
    let jwt = match app_jwt(config.app_id, &config.key_pem).await {
        Ok(jwt) => jwt,
        Err(failure) => return (UpstreamAnswer::Failed(failure), true),
    };
    let permissions: serde_json::Map<String, Value> = UPSTREAM_READ_PERMISSIONS
        .iter()
        .map(|(name, level)| ((*name).to_string(), Value::from(*level)))
        .collect();
    let minted = call(
        Method::Post,
        &format!("/app/installations/{installation_id}/access_tokens"),
        &jwt,
        Some(json!({ "repository_ids": [repo_id], "permissions": permissions })),
    )
    .await;
    let answer = match minted {
        Ok((201, answer)) => answer,
        Ok((status, _)) if access_lost(status) => {
            return (UpstreamAnswer::AccessLost(status), true)
        }
        Ok((status, _)) => return (UpstreamAnswer::Failed(Failure::Status(status)), true),
        Err(failure) => return (UpstreamAnswer::Failed(failure), true),
    };
    let Some(token) = answer["token"]
        .as_str()
        .filter(|token| podster_core::repo_access::installation_token_ok(token))
        .map(str::to_string)
    else {
        return (UpstreamAnswer::Failed(Failure::Unreadable), true);
    };
    let (repo_ids, granted) = granted(&answer);
    let granted: Vec<(&str, &str)> = granted
        .iter()
        .map(|(name, level)| (name.as_str(), level.as_str()))
        .collect();
    let read = if token_answer_matches(
        Some(repo_id),
        &repo_ids,
        &granted,
        &UPSTREAM_READ_PERMISSIONS,
        parse_time(&answer["expires_at"]),
        Date::now().as_millis() as i64,
    ) {
        match read_with(&token, repo_id).await {
            UpstreamAnswer::Read(mut read) if list_forks && read.seen.present => {
                match fork_owners(&token, repo_id).await {
                    Ok(forks) => {
                        read.forks = Some(forks);
                        UpstreamAnswer::Read(read)
                    }
                    Err(failure) => UpstreamAnswer::Failed(failure),
                }
            }
            other => other,
        }
    } else {
        console_error!("{}", json!({ "event": "upstream.token_mismatch" }));
        UpstreamAnswer::Failed(Failure::Unreadable)
    };
    let revoked = matches!(
        call(Method::Delete, "/installation/token", &token, None).await,
        Ok((204, _))
    );
    (read, revoked)
}

async fn read_with(token: &str, repo_id: i64) -> UpstreamAnswer {
    let base = format!("/repositories/{repo_id}");
    let (status, repo) = match call(Method::Get, &base, token, None).await {
        Ok(answer) => answer,
        Err(failure) => return UpstreamAnswer::Failed(failure),
    };
    // The token was minted for this repository a moment ago, so a `404` by its ID is the repository gone.
    if repository_gone(true, status) {
        return UpstreamAnswer::Read(UpstreamRead {
            seen: UpstreamSeen {
                present: false,
                repo_id,
                private: false,
                archived: false,
                fork: false,
                size_kb: 0,
                has_commit: false,
            },
            name: String::new(),
            full_name: String::new(),
            owner_id: 0,
            default_branch: String::new(),
            forks: None,
        });
    }
    if status != 200 {
        return UpstreamAnswer::Failed(Failure::Status(status));
    }
    let parsed = (|| {
        Some((
            id(&repo["id"])?,
            id(&repo["owner"]["id"])?,
            repo["private"].as_bool()?,
            repo["archived"].as_bool()?,
            repo["fork"].as_bool()?,
            repo["size"].as_i64()?,
            plain(&repo["name"], 100)?,
            plain(&repo["full_name"], 140)?,
            plain(&repo["default_branch"], 100)?,
        ))
    })();
    let Some((seen_id, owner_id, private, archived, fork, size_kb, name, full_name, branch)) =
        parsed
    else {
        return UpstreamAnswer::Failed(Failure::Unreadable);
    };
    // Whether there's anything to fork: GitHub's list can't say, so the default branch is read.
    let has_commit = match call(
        Method::Get,
        &format!("{base}/branches/{}", segment(&branch)),
        token,
        None,
    )
    .await
    {
        Ok((200, found)) => found["commit"]["sha"]
            .as_str()
            .is_some_and(podster_core::repositories::valid_commit_sha),
        Ok((404, _)) => false,
        Ok((status, _)) => return UpstreamAnswer::Failed(Failure::Status(status)),
        Err(failure) => return UpstreamAnswer::Failed(failure),
    };
    UpstreamAnswer::Read(UpstreamRead {
        seen: UpstreamSeen {
            present: true,
            repo_id: seen_id,
            private,
            archived,
            fork,
            size_kb,
            has_commit,
        },
        name,
        full_name,
        owner_id,
        default_branch: branch,
        forks: None,
    })
}

/// The owners of the upstream's forks, up to `MAX_FORK_PAGES` pages of 100, and whether the list ended within them.
async fn fork_owners(token: &str, repo_id: i64) -> std::result::Result<(Vec<i64>, bool), Failure> {
    let mut owners = vec![];
    for page in 1..=MAX_FORK_PAGES {
        let (status, listed) = call(
            Method::Get,
            &format!("/repositories/{repo_id}/forks?per_page=100&page={page}"),
            token,
            None,
        )
        .await?;
        if status != 200 {
            return Err(Failure::Status(status));
        }
        let listed = listed.as_array().ok_or(Failure::Unreadable)?;
        for fork in listed {
            owners.push(id(&fork["owner"]["id"]).ok_or(Failure::Unreadable)?);
        }
        if listed.len() < 100 {
            return Ok((owners, true));
        }
    }
    Ok((owners, false))
}

/// How the fork call ended, before the job judges whose its answer is.
pub enum ForkAnswer {
    /// GitHub answered `202`, with what it said of the repository: its ID and owner, its name, and when it was created.
    /// Whether it's this attempt's is the job's to decide (`podster_core::upstream_link::fork_is_ours`): GitHub answers
    /// a fork into an organization that already holds one of the network with that one.
    Answered {
        fork_id: Option<i64>,
        owner_id: Option<i64>,
        name: Option<String>,
        created_at_ms: Option<i64>,
    },
    NotAllowed(u16),
    Refused(u16),
    /// No token could be had, so no fork call went out.
    NotSent(u16),
    RateLimited {
        failure: Failure,
        at_mint: bool,
    },
    /// Nobody knows whether a fork was made.
    Unknown,
}

impl GitHubApp {
    /// Forks the upstream into the configured organization under `name`, with only its default branch, using a token from
    /// the fork App's installation for exactly `app`'s permissions. That token is revoked as soon as the call ends.
    pub(crate) async fn fork_upstream(
        &self,
        app: ForkApp,
        upstream_id: i64,
        name: &str,
    ) -> ForkAnswer {
        let token = match self.mint_with(None, app.permissions()).await {
            Ok(token) => token,
            Err(failure @ Failure::RateLimited { .. }) => {
                return ForkAnswer::RateLimited {
                    failure,
                    at_mint: true,
                }
            }
            Err(failure) => return ForkAnswer::NotSent(failure.status()),
        };
        let body = json!({ "organization": self.config.org_login, "name": name, "default_branch_only": true });
        let sent = self
            .send(
                Method::Post,
                &format!("/repositories/{upstream_id}/forks"),
                &token,
                Some(body),
            )
            .await;
        if !self.revoke(&token).await {
            self.unrevoked.set(self.unrevoked.get().saturating_add(1));
        }
        let (status, answer) = match sent {
            Ok(answer) => answer,
            Err(failure @ Failure::RateLimited { status, .. }) => {
                return match classify_fork(Some(status), false, false, true) {
                    Fork::RateLimited => ForkAnswer::RateLimited {
                        failure,
                        at_mint: false,
                    },
                    _ => ForkAnswer::Refused(status),
                }
            }
            Err(_) => return ForkAnswer::Unknown,
        };
        if status == 202 {
            return ForkAnswer::Answered {
                fork_id: id(&answer["id"]),
                owner_id: id(&answer["owner"]["id"]),
                name: plain(&answer["name"], 100),
                created_at_ms: parse_time(&answer["created_at"]),
            };
        }
        match classify_fork(Some(status), false, false, false) {
            Fork::NotAllowed => ForkAnswer::NotAllowed(status),
            Fork::Refused => ForkAnswer::Refused(status),
            _ => ForkAnswer::Unknown,
        }
    }

    /// The copy, read by its ID with the token narrowed to it: whose fork it is, whose it is, and how visible.
    pub(crate) async fn read_fork(&self, fork_id: i64) -> std::result::Result<ForkSeen, Failure> {
        let (status, repo) = self
            .get(fork_id, &format!("/repositories/{fork_id}"))
            .await?;
        if status != 200 {
            return Err(Failure::Status(status));
        }
        Ok(ForkSeen {
            repo_id: id(&repo["id"]).ok_or(Failure::Unreadable)?,
            owner_id: id(&repo["owner"]["id"]).ok_or(Failure::Unreadable)?,
            private: repo["private"].as_bool().ok_or(Failure::Unreadable)?,
            fork: repo["fork"].as_bool().ok_or(Failure::Unreadable)?,
            parent_id: id(&repo["parent"]["id"]),
        })
    }

    /// Deletes a copy this room's request made and recorded by its ID (question 6), with the provisioning App's token
    /// narrowed to it. The status GitHub answered. A token GitHub won't narrow to it (`422`) is a failure like any other:
    /// it says nothing definite about the copy, so the ID is kept and the delete is tried again.
    pub(crate) async fn delete_copy(&self, fork_id: i64) -> std::result::Result<u16, Failure> {
        let token = self.token_for(fork_id).await?;
        let (status, _) = self
            .send(
                Method::Delete,
                &format!("/repositories/{fork_id}"),
                &token,
                None,
            )
            .await?;
        Ok(status)
    }

    /// Archives or unarchives a copy this room's request made and recorded by its ID (slice E8, section 7), with the
    /// provisioning App's token narrowed to it, which holds Administration write. The status GitHub answered: `200` is
    /// done. Never called for any other repository, and never for the person's own.
    pub(crate) async fn set_copy_archived(
        &self,
        fork_id: i64,
        archived: bool,
    ) -> std::result::Result<u16, Failure> {
        let token = self.token_for(fork_id).await?;
        let (status, answer) = self
            .send(
                Method::Patch,
                &format!("/repositories/{fork_id}"),
                &token,
                Some(json!({ "archived": archived })),
            )
            .await?;
        // A `200` that doesn't show the copy as asked isn't done.
        if status == 200 && answer["archived"].as_bool() != Some(archived) {
            return Err(Failure::Unreadable);
        }
        Ok(status)
    }

    /// Makes `branch` the copy's default branch (slice E8: the person's repository's default branch was renamed, and the
    /// copy follows it), with the provisioning App's token narrowed to the copy. The branch must already be there, made
    /// by the merge App at the copy's last synced head. The copy's rulesets name the default branch as `~DEFAULT_BRANCH`,
    /// so they protect the new one from this call on. `200` naming that branch is done.
    pub(crate) async fn set_copy_default_branch(
        &self,
        fork_id: i64,
        branch: &str,
    ) -> std::result::Result<u16, Failure> {
        let token = self.token_for(fork_id).await?;
        let (status, answer) = self
            .send(
                Method::Patch,
                &format!("/repositories/{fork_id}"),
                &token,
                Some(json!({ "default_branch": branch })),
            )
            .await?;
        if status == 200 && plain(&answer["default_branch"], 255).as_deref() != Some(branch) {
            return Err(Failure::Unreadable);
        }
        Ok(status)
    }
}

/// A token from the upstream App's installation, narrowed to one repository and to exactly `wanted`, or why there's none.
enum UpstreamToken {
    Held(String),
    /// The installation is gone or suspended, or doesn't reach the repository.
    AccessLost(u16),
    Failed(Failure),
}

async fn upstream_token(
    config: &UpstreamConfig,
    installation_id: i64,
    repo_id: i64,
    wanted: &[(&str, &str)],
) -> UpstreamToken {
    let jwt = match app_jwt(config.app_id, &config.key_pem).await {
        Ok(jwt) => jwt,
        Err(failure) => return UpstreamToken::Failed(failure),
    };
    let permissions: serde_json::Map<String, Value> = wanted
        .iter()
        .map(|(name, level)| ((*name).to_string(), Value::from(*level)))
        .collect();
    let answer = match call(
        Method::Post,
        &format!("/app/installations/{installation_id}/access_tokens"),
        &jwt,
        Some(json!({ "repository_ids": [repo_id], "permissions": permissions })),
    )
    .await
    {
        Ok((201, answer)) => answer,
        Ok((status, _)) if access_lost(status) => return UpstreamToken::AccessLost(status),
        Ok((status, _)) => return UpstreamToken::Failed(Failure::Status(status)),
        Err(failure) => return UpstreamToken::Failed(failure),
    };
    let Some(token) = answer["token"]
        .as_str()
        .filter(|token| podster_core::repo_access::installation_token_ok(token))
        .map(str::to_string)
    else {
        return UpstreamToken::Failed(Failure::Unreadable);
    };
    let (repo_ids, granted) = granted(&answer);
    let granted: Vec<(&str, &str)> = granted
        .iter()
        .map(|(name, level)| (name.as_str(), level.as_str()))
        .collect();
    if token_answer_matches(
        Some(repo_id),
        &repo_ids,
        &granted,
        wanted,
        parse_time(&answer["expires_at"]),
        Date::now().as_millis() as i64,
    ) {
        return UpstreamToken::Held(token);
    }
    // Wider than asked, or for another repository: never used, and taken back at once.
    console_error!("{}", json!({ "event": "upstream.token_mismatch" }));
    let _ = call(Method::Delete, "/installation/token", &token, None).await;
    UpstreamToken::Failed(Failure::Unreadable)
}

/// Revokes an upstream token, and says whether GitHub confirmed it.
async fn give_back(token: &str) -> bool {
    matches!(
        call(Method::Delete, "/installation/token", token, None).await,
        Ok((204, _))
    )
}

/// One pull request from GitHub's answer, keeping only its number, its head's repository and commit, its base's name and
/// its state. Never its title, body, branch names or author.
fn found_pull(answer: &Value) -> Option<FoundPull> {
    Some(FoundPull {
        number: id(&answer["number"])?,
        head_repo_id: id(&answer["head"]["repo"]["id"]),
        head_ref: plain(&answer["head"]["ref"], 255),
        head_sha: answer["head"]["sha"]
            .as_str()
            .filter(|sha| podster_core::repositories::valid_commit_sha(sha))?
            .to_string(),
        base_ref: plain(&answer["base"]["ref"], 255),
        state: UpstreamPrState::from_github(
            answer["state"].as_str()?,
            answer["merged"]
                .as_bool()
                .or_else(|| Some(!answer["merged_at"].is_null())),
        )?,
        author_login: answer["user"]["login"]
            .as_str()
            .filter(|login| login.len() <= 140)
            .map(str::to_string),
        author_is_bot: answer["user"]["type"].as_str() == Some("Bot"),
    })
}

/// The upstream App's own bot's login, `<slug>[bot]`, from GitHub's answer about the App itself (`GET /app`, with the
/// App's JWT): what a pull request the App opened names as its author. Never configured or taken from a request.
async fn own_bot(config: &UpstreamConfig) -> std::result::Result<String, Failure> {
    let jwt = app_jwt(config.app_id, &config.key_pem).await?;
    match call(Method::Get, "/app", &jwt, None).await? {
        (200, app) if id(&app["id"]) == Some(config.app_id) => app["slug"]
            .as_str()
            .and_then(bot_login)
            .ok_or(Failure::Unreadable),
        (200, _) => Err(Failure::Unreadable),
        (status, _) => Err(Failure::Status(status)),
    }
}

/// What a send to the person's repository came to.
pub enum SendAnswer {
    /// A pull request from the copy's branch at the reviewed commit into the default branch: one this call opened, or
    /// one an earlier pass did, found by its head.
    Opened(FoundPull),
    /// The installation no longer reaches the repository: `upstream_access_lost`.
    AccessLost(u16),
    /// A token was minted for it, and GitHub then said it isn't there: `upstream_gone`.
    Gone,
    /// It's archived, so no pull request can open: `upstream_archived`.
    Archived,
    /// A pull request from the send's head is there that isn't exactly Podster's own: someone else opened it, or it
    /// isn't from the send's branch at the reviewed commit into the default branch. Nothing is adopted or opened:
    /// `upstream_pr_conflict`.
    Conflict,
    /// Nothing to go on: the next pass tries again.
    Failed(Failure),
}

/// What the room's job sends, all of it from the room's own rows and the deployment's configuration.
pub struct SendRequest<'a> {
    pub installation_id: i64,
    pub upstream_id: i64,
    pub copy_id: i64,
    /// `<organization>:podster/pr/<task_id>`: the copy's owner, from the Worker's configuration, and the task's branch.
    pub head: &'a str,
    /// `podster/pr/<task_id>` alone, which a pull request found by that head must name as its own head's branch.
    pub branch: &'a str,
    /// The upstream's default branch, as the link recorded it.
    pub base: &'a str,
    pub commit: &'a str,
    pub title: &'a str,
    pub body: &'a str,
}

/// Opens the send's pull request on the person's repository (issue 741, slice E7), with a token from the upstream App's
/// installation narrowed to that repository and to Pull requests write (`UPSTREAM_SEND_PERMISSIONS`). It can't push or
/// merge. First the repository is read, so a repository that's gone or archived ends the send with that reason, and a
/// default branch that isn't the one recorded sends nothing. Then the pull requests from the send's head are listed: one
/// from the copy at the reviewed commit into the default branch is an earlier pass's, and is answered as it is. Only
/// with none is one opened, with `maintainer_can_modify: false` (spike E1), and a `422` lists again. Adopting is exact
/// (`podster_core::upstream_send::adoptable`): from the copy's own branch at the reviewed commit into the default branch,
/// opened by the upstream App's own bot, read from `GET /app`. Anyone may open a pull request on a public repository
/// from a public fork's branch, so any other from that head ends the send `upstream_pr_conflict`. The token is revoked
/// on every way out; `false` beside the answer says it couldn't be. Unverified against GitHub: listing by `head` across
/// a fork addressed by the repository's ID, as spike E1 did by name.
pub async fn send_pull(config: &UpstreamConfig, send: &SendRequest<'_>) -> (SendAnswer, bool) {
    // Who a pull request Podster opened is by, before anything is asked of the person's repository.
    let bot = match own_bot(config).await {
        Ok(bot) => bot,
        Err(failure) => return (SendAnswer::Failed(failure), true),
    };
    let token = match upstream_token(
        config,
        send.installation_id,
        send.upstream_id,
        &UPSTREAM_SEND_PERMISSIONS,
    )
    .await
    {
        UpstreamToken::Held(token) => token,
        UpstreamToken::AccessLost(status) => return (SendAnswer::AccessLost(status), true),
        UpstreamToken::Failed(failure) => return (SendAnswer::Failed(failure), true),
    };
    let answer = send_with(&token, send, &bot).await;
    (answer, give_back(&token).await)
}

async fn send_with(token: &str, send: &SendRequest<'_>, bot: &str) -> SendAnswer {
    let base = format!("/repositories/{}", send.upstream_id);
    match call(Method::Get, &base, token, None).await {
        // Minted for this repository a moment ago, so a `404` by its ID is the repository gone.
        Ok((status, _)) if repository_gone(true, status) => return SendAnswer::Gone,
        Ok((200, repo)) => {
            if repo["archived"].as_bool() == Some(true) {
                return SendAnswer::Archived;
            }
            if plain(&repo["default_branch"], 255).as_deref() != Some(send.base) {
                console_error!("{}", json!({ "event": "upstream.default_branch_differs" }));
                return SendAnswer::Failed(Failure::Unreadable);
            }
        }
        Ok((status, _)) => return SendAnswer::Failed(Failure::Status(status)),
        Err(failure) => return SendAnswer::Failed(failure),
    }
    let listed = || async {
        let path = format!(
            "{base}/pulls?head={}&state=all&per_page=30",
            segment(send.head)
        );
        match call_within(Method::Get, &path, token, None, MAX_PULL_ANSWER_BYTES * 4).await? {
            (200, Value::Array(pulls)) => {
                Ok(pulls.iter().filter_map(found_pull).collect::<Vec<_>>())
            }
            (200, _) => Err(Failure::Unreadable),
            (status, _) => Err(Failure::Status(status)),
        }
    };
    let ours = Ours {
        copy_id: send.copy_id,
        branch: send.branch,
        commit: send.commit,
        default_branch: send.base,
        bot_login: bot,
    };
    // Only exactly Podster's own is adopted; any other from that head ends the send, and none is opened beside it.
    match listed().await.map(|found| judge_listed(&found, &ours)) {
        Ok(Listed::Ours(pull)) => return SendAnswer::Opened(pull),
        Ok(Listed::Conflict) => return SendAnswer::Conflict,
        Ok(Listed::Empty) => {}
        Err(failure) => return SendAnswer::Failed(failure),
    }
    let body = json!({
        "title": send.title,
        "body": send.body,
        "head": send.head,
        "base": send.base,
        "maintainer_can_modify": false,
    });
    let opened = call_within(
        Method::Post,
        &format!("{base}/pulls"),
        token,
        Some(body),
        MAX_PULL_ANSWER_BYTES,
    )
    .await;
    let (status, answer) = match opened {
        Ok((status, answer)) => (Some(status), answer),
        Err(Failure::RateLimited { .. }) | Err(_) => (None, Value::Null),
    };
    match classify_open(status, id(&answer["number"])) {
        Opened::Made(_) => match found_pull(&answer) {
            Some(pull) if adoptable(&pull, &ours) => SendAnswer::Opened(pull),
            // An answer that isn't the pull request asked for is no answer: the next pass lists again, and finds it.
            _ => SendAnswer::Failed(Failure::Unreadable),
        },
        Opened::Refused => match listed().await.map(|found| judge_listed(&found, &ours)) {
            Ok(Listed::Ours(pull)) => SendAnswer::Opened(pull),
            Ok(Listed::Conflict) => SendAnswer::Conflict,
            Ok(Listed::Empty) => SendAnswer::Failed(Failure::Status(422)),
            Err(failure) => SendAnswer::Failed(failure),
        },
        Opened::NotMade => SendAnswer::Failed(status.map_or(Failure::Unreachable, Failure::Status)),
    }
}

/// How a read of a sent pull request ended.
pub enum UpstreamPullRead {
    Read(FoundPull),
    /// The installation no longer reaches the repository. Nothing about the pull request is concluded.
    AccessLost(u16),
    Failed(Failure),
}

/// Reads a sent pull request by its number, with a token from the upstream App's installation narrowed to the person's
/// repository and to Pull requests read (`UPSTREAM_OBSERVE_PERMISSIONS`), revoked at the end; `false` beside the answer
/// says it couldn't be. Webhooks would only nudge this: GitHub's answer to Podster's own read is what's recorded.
pub async fn read_pull(
    config: &UpstreamConfig,
    installation_id: i64,
    upstream_id: i64,
    number: i64,
) -> (UpstreamPullRead, bool) {
    let token = match upstream_token(
        config,
        installation_id,
        upstream_id,
        &UPSTREAM_OBSERVE_PERMISSIONS,
    )
    .await
    {
        UpstreamToken::Held(token) => token,
        UpstreamToken::AccessLost(status) => return (UpstreamPullRead::AccessLost(status), true),
        UpstreamToken::Failed(failure) => return (UpstreamPullRead::Failed(failure), true),
    };
    let path = format!("/repositories/{upstream_id}/pulls/{number}");
    let read = match call_within(Method::Get, &path, &token, None, MAX_PULL_ANSWER_BYTES).await {
        Ok((200, answer)) => match found_pull(&answer) {
            Some(pull) if pull.number == number => UpstreamPullRead::Read(pull),
            _ => UpstreamPullRead::Failed(Failure::Unreadable),
        },
        Ok((status, _)) => UpstreamPullRead::Failed(Failure::Status(status)),
        Err(failure) => UpstreamPullRead::Failed(failure),
    };
    (read, give_back(&token).await)
}
