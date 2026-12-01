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
//! Tokens and keys stay here. A failure carries a status and none of GitHub's text.
use super::*;
use podster_core::upstream_link::{
    access_lost, classify_fork, Fork, ForkApp, ForkSeen, UpstreamSeen, UPSTREAM_READ_PERMISSIONS,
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

    /// `None` unless both are set and well-formed, and the App is none of the three roles' Apps: its ID and key differ from
    /// the provisioning, agent-token and merge Apps'. The caller says only that it isn't configured.
    pub fn from_lookup(get: &dyn Fn(&str) -> Option<String>) -> Option<UpstreamConfig> {
        let (app_name, key_name) = UPSTREAM_APP_NAMES;
        let app_id = get(app_name)?.parse::<i64>().ok().filter(|n| *n > 0)?;
        let key_pem = get(key_name)?;
        let key = pkcs8_from_pem(&key_pem)?;
        // The three roles' Apps. The release App reads one repository's tree at a commit and is never configured beside it
        // in a way that matters here; it isn't compared.
        let others = Role::ALL.map(|role| {
            let (id, _, pem) = role.names();
            (id, pem)
        });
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
}

/// How the reread ended.
pub enum UpstreamAnswer {
    Read(UpstreamRead),
    /// The installation is gone or suspended, or doesn't reach the repository.
    AccessLost(u16),
    /// No answer to go on: the reread is the job's to try again, or a limit to wait for.
    Failed(Failure),
}

/// Reads the picked repository again, by its ID, with a token from `installation_id` narrowed to it. The token is revoked
/// at the end, on every way out; `false` beside the answer says it couldn't be, and it lives out its hour reading one
/// public repository.
pub async fn read_upstream(
    config: &UpstreamConfig,
    installation_id: i64,
    repo_id: i64,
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
        read_with(&token, repo_id).await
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
        &format!("{base}/branches/{branch}"),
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
    })
}

/// How the fork call ended, as the job records it.
pub enum ForkAnswer {
    /// GitHub accepted it, with the copy's ID and owner, under the name asked for.
    Accepted {
        fork_id: i64,
        owner_id: i64,
    },
    /// GitHub answered with a fork that was already there. Not adopted, and not deleted.
    Existing,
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
        let made = id(&answer["id"]).zip(id(&answer["owner"]["id"]));
        let same_name = answer["name"].as_str() == Some(name);
        match (
            classify_fork(Some(status), made.is_some(), same_name, false),
            made,
        ) {
            (Fork::Accepted, Some((fork_id, owner_id))) => {
                ForkAnswer::Accepted { fork_id, owner_id }
            }
            (Fork::Existing, _) => ForkAnswer::Existing,
            (Fork::NotAllowed, _) => ForkAnswer::NotAllowed(status),
            (Fork::Refused, _) => ForkAnswer::Refused(status),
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
    /// narrowed to it. The status GitHub answered; a token GitHub won't narrow to it reads as `404`, since the
    /// installation no longer reaches a copy that isn't there.
    pub(crate) async fn delete_copy(&self, fork_id: i64) -> std::result::Result<u16, Failure> {
        let token = match self.token_for(fork_id).await {
            Ok(token) => token,
            Err(Failure::Status(422)) => return Ok(404),
            Err(failure) => return Err(failure),
        };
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
}
