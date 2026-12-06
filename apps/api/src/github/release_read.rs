//! Reading a release from the room's repository (M6 step 5, the release job's steps 2 to 4; ADR 0010, "The release
//! job" and "How the tree is read").
//!
//! **The read half of the job, and only that.** It reads the release directory, `site`, at one exact commit, with a
//! token for that one repository, and gives back what may be published: each file's path, size, type and manifest
//! hash, and then each file's bytes, checked against the tree. It uploads nothing and changes nothing in any room.
//! The room's upload command drives it (`workspace/release_upload.rs`), and a test-only path runs it alone (`probe`).
//!
//! - **Its own App.** A fourth GitHub App, read-only, with Contents read and Metadata read, named in the Worker's
//!   configuration as `GITHUB_RELEASE_APP_ID`, `GITHUB_RELEASE_INSTALLATION_ID` and `GITHUB_RELEASE_APP_KEY`, all three
//!   Worker secrets read through [`lookup`] (docs/staging.md, "Setting up release (M6)"). **None of the three is set
//!   in any deployment, and the App doesn't exist:** each is the owner's. Unconfigured, a read is
//!   refused as `release_read_not_configured` before anything is asked of anyone. Its ID, installation and key must
//!   differ from the other three Apps', or it is treated as unconfigured.
//! - **One token, for one repository, for the two permissions,** and revoked when the read is over, on every way out:
//!   [`ReleaseReader::close`] is the caller's last step whatever came of the read, and it has its own time, apart
//!   from the attempt's deadline. A token whose answer doesn't name exactly that repository and exactly those
//!   permissions is revoked and never used. **A mint whose answer never arrived can't be revoked, and that can
//!   happen:** GitHub revokes a token only when the call carries that token, and a token Podster never received is
//!   one it can't present. No ID stands in for it. Such a token was sent to nobody else, can read two things in one
//!   repository, and ends within the hour.
//! - **Two tree reads, then one read for each file.** The commit's top tree, where the directory's entry must be a
//!   directory; then that entry's own tree, recursively. Never `{commit}:{path}`, which would follow a submodule.
//!   Both answers are capped before they are parsed. `podster_core::release_tree` judges the entries. An answer past
//!   the cap fails the release; a `200` that isn't JSON is no answer, and the read is tried again.
//! - **A preview's merge checks** (2026-11-29, `podster_core::preview_merges`): for a preview release only, at most a
//!   few compares of its commit with other recorded merges' commits, with the same token and reserved from the same
//!   budget. They never fail or hold the release: an answer that isn't clear leaves the merge not known.
//! - **Every read is reserved from the deployment's budget before it is made** ([`reserve`]): the two tree reads
//!   before the token is asked for, so a read that ends at the trees is still counted, and the file reads from the
//!   tree, before any file is fetched. Each attempt reserves its own. A release that doesn't fit waits; it isn't
//!   failed.
//! - **Each file is fetched by itself, as raw bytes,** capped at one file's size, and checked: its length against the
//!   tree's size, and its git blob sha against the tree's. GitHub's `Content-Type` is never read. **Its manifest
//!   hash is a SHA-256 over its type and its own bytes,** taken as it is fetched, and never over the blob sha.
//! - **One attempt has one deadline,** by a clock it is given ([`Attempt`]). Past it nothing more is asked, and the
//!   release waits. Each call's own time is the shorter of its limit and what the attempt has left.
//! - **Nothing in the repository configures any of this.** Agent content is data.
//!
//! Tokens and the key stay here. A failure carries a code and none of the provider's text. Logs carry codes.
use super::*;
use podster_core::release::{attempt_left_ms, ReleaseCapRefusal};
use podster_core::release_tree::{
    check_fetched, check_release_tree, git_blob_header, looks_like_html_page, manifest_hash,
    manifest_hash_prefix, release_directory, served_type, ContentProblem, EntryKind, FetchMismatch,
    PlannedFile, ReadProblem, TreeEntry, MAX_FILE_BYTES, MAX_TREE_ANSWER_BYTES,
};
use podster_core::repo_access::installation_token_ok;
use sha2::{Digest, Sha256};

/// The names of the read-only App's ID, installation ID and key in the Worker's configuration. None is set anywhere.
pub(crate) const RELEASE_APP_NAMES: (&str, &str, &str) = (
    "GITHUB_RELEASE_APP_ID",
    "GITHUB_RELEASE_INSTALLATION_ID",
    "GITHUB_RELEASE_APP_KEY",
);
/// What the read's token may do: read contents and metadata. Nothing else is asked for, and nothing else is accepted.
pub(crate) const READ_PERMISSIONS: [(&str, &str); 2] = [("contents", "read"), ("metadata", "read")];

/// The longest compare answer a preview's merge check parses. One whose preview holds the merge lists no commits and no
/// files, so it is short; a longer one is not known.
const MAX_COMPARE_ANSWER_BYTES: usize = 256 * 1024;
/// The longest compare answer a Demo revision's check parses (issue 979): its files, each with its patch, so longer than a
/// preview's. A longer answer is a compare too large to judge, never a guess.
const MAX_DEMO_COMPARE_BYTES: usize = 4 * 1024 * 1024;

/// What a Demo revision's compare read: GitHub's `status` and `ahead_by`, and each changed file's name and earlier name.
pub(crate) enum DemoCompare {
    Read {
        status: String,
        ahead_by: u64,
        files: Vec<(String, Option<String>)>,
    },
    /// An answer longer than [`MAX_DEMO_COMPARE_BYTES`].
    TooLarge,
}

/// The longest ref answer the Release branch's head read parses (issue 835): a ref is a few hundred bytes.
const MAX_REF_ANSWER_BYTES: usize = 16 * 1024;

/// Why a read gave nothing to publish.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ReadFailure {
    /// No answer to go on, no App to read with, or a commit that isn't there.
    Read(ReadProblem),
    /// The directory's contents fail the release: every problem found, in order.
    Content(Vec<ContentProblem>),
    /// A fetched file isn't what the tree said it was.
    Mismatch(FetchMismatch),
    /// The deployment's read budget doesn't have room now. `retry_at` is when it would, if known.
    Budget { retry_at: Option<i64> },
}

impl ReadFailure {
    /// The code a release is failed or held with.
    // codes: reasons
    pub(crate) fn code(&self) -> &'static str {
        match self {
            ReadFailure::Read(problem) => problem.code(),
            ReadFailure::Content(problems) => problems
                .first()
                .map_or("release_tree_too_large", ContentProblem::code),
            ReadFailure::Mismatch(mismatch) => mismatch.code(),
            ReadFailure::Budget { .. } => ReleaseCapRefusal::ReadBudget.code(),
        }
    }

    /// Whether it ends the release. Otherwise the release waits and the read is tried again.
    pub(crate) fn fails_release(&self) -> bool {
        match self {
            ReadFailure::Read(problem) => problem.fails_release(),
            ReadFailure::Content(_) | ReadFailure::Mismatch(_) => true,
            ReadFailure::Budget { .. } => false,
        }
    }
}

const UNAVAILABLE: ReadFailure = ReadFailure::Read(ReadProblem::Unavailable);

/// One attempt's time: when it started, and the clock it is read by, which the caller passes in. Everything an
/// attempt asks of GitHub and of the provider is asked under it.
pub(crate) struct Attempt {
    started: i64,
    now: Box<dyn Fn() -> i64>,
}

impl Attempt {
    /// An attempt starting now, by `now`.
    pub(crate) fn starting(now: Box<dyn Fn() -> i64>) -> Attempt {
        Attempt {
            started: now(),
            now,
        }
    }

    /// What is left of the attempt's time now, in milliseconds.
    pub(crate) fn left_ms(&self) -> i64 {
        attempt_left_ms(self.started, (self.now)())
    }

    /// An attempt by the Worker's own clock.
    pub(crate) fn by_the_clock() -> Attempt {
        Attempt::starting(Box::new(|| Date::now().as_millis() as i64))
    }

    /// How long one call may take: the shorter of its own limit and what the attempt has left. `None` once the
    /// attempt's deadline has passed: the call isn't made.
    pub(crate) fn call_ms(&self, limit_ms: u64) -> Option<u64> {
        let left = u64::try_from(attempt_left_ms(self.started, (self.now)())).unwrap_or(0);
        // Test builds only: a room's shorter timeout for calls, as every other call here takes it.
        #[cfg(feature = "failpoints")]
        let limit_ms = crate::test_clock::call_timeout_ms(limit_ms);
        (left > 0).then(|| left.min(limit_ms))
    }
}

/// One file a release will publish, known from the tree alone.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ReadFile {
    /// Relative to the release directory, as the tree gave it.
    pub path: String,
    pub size: u64,
    /// Its git blob sha, which its bytes are checked against when they are fetched.
    pub sha: String,
    /// The type it is served with, by Podster's own list.
    pub served_type: &'static str,
}

/// One file as it was fetched: its bytes, checked against the tree, and its hash in the upload's manifest.
pub(crate) struct Fetched {
    pub bytes: Vec<u8>,
    /// 32 hexadecimal characters: a SHA-256 over the file's type and these bytes, cut.
    pub hash: String,
}

/// A file's hash in the upload's manifest, from its type and its bytes.
pub(crate) fn hash_of(served_type: &str, bytes: &[u8]) -> Option<String> {
    let mut hasher = Sha256::new();
    hasher.update(manifest_hash_prefix(served_type));
    hasher.update(bytes);
    manifest_hash(&format!("{:x}", hasher.finalize()))
}

/// What a release holds, from the two tree reads: its files in path order, their bytes in all, and the git tree SHA of
/// the release directory, which a build is named by (M8 step 9; `podster_core::preview_build`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ReadPlan {
    pub files: Vec<ReadFile>,
    pub total_bytes: u64,
    pub tree: String,
}

impl ReadPlan {
    /// How many files it holds, as the budget counts them.
    pub(crate) fn count(&self) -> u32 {
        u32::try_from(self.files.len()).unwrap_or(u32::MAX)
    }
}

/// The read-only App's configuration, if all three values are set, well formed, and its own.
pub(crate) struct ReleaseApp {
    app_id: i64,
    installation_id: i64,
    key_pem: String,
}

impl ReleaseApp {
    /// The App this deployment is configured with, or `None`: `release_read_not_configured`.
    pub(crate) fn from_env(env: &Env) -> Option<ReleaseApp> {
        ReleaseApp::from_settings(&|name: &str| lookup(env, name))
    }

    /// The same, from any reading of the settings.
    fn from_settings(get: &dyn Fn(&str) -> Option<String>) -> Option<ReleaseApp> {
        let (app, installation, key) = RELEASE_APP_NAMES;
        let positive = |name: &str| get(name)?.parse::<i64>().ok().filter(|n| *n > 0);
        let key_pem = get(key)?;
        let own = AppRole {
            app_id: positive(app),
            installation_id: positive(installation),
            key: pkcs8_from_pem(&key_pem),
        };
        // Its own App, installation and key: shared with none of the other three (the M5 security review's F7).
        let others: Vec<AppRole> = Role::ALL.into_iter().map(|role| role.read(get)).collect();
        if own.key.is_none() || !role_is_distinct(&own, &others) {
            return None;
        }
        Some(ReleaseApp {
            app_id: own.app_id?,
            installation_id: own.installation_id?,
            key_pem,
        })
    }
}

/// One read of one release's repository: a token for it, held here and nowhere else, and the attempt it is made in.
pub(crate) struct ReleaseReader<'a> {
    repo_id: i64,
    token: String,
    attempt: &'a Attempt,
}

/// A tree answer's entries, as core takes them. `None` if the answer isn't a tree.
fn entries(answer: &Value) -> Option<Vec<TreeEntry<'_>>> {
    answer["tree"]
        .as_array()?
        .iter()
        .map(|entry| {
            Some(TreeEntry {
                path: entry["path"].as_str()?,
                mode: entry["mode"].as_str()?,
                kind: EntryKind::parse(entry["type"].as_str()?),
                size: entry["size"].as_u64(),
                sha: entry["sha"].as_str()?,
            })
        })
        .collect()
}

/// SHA-1 of `bytes`, by the runtime's own, as lower-case hexadecimal. Git names a blob by it.
async fn sha1_hex(bytes: &[u8]) -> Option<String> {
    let subtle = Reflect::get(
        &Reflect::get(&js_sys::global(), &"crypto".into()).ok()?,
        &"subtle".into(),
    )
    .ok()?;
    let digest = Reflect::get(&subtle, &"digest".into())
        .ok()?
        .dyn_into::<Function>()
        .ok()?;
    let promise = digest
        .call2(&subtle, &"SHA-1".into(), &Uint8Array::from(bytes))
        .ok()?
        .dyn_into::<Promise>()
        .ok()?;
    let out = JsFuture::from(promise).await.ok()?;
    Some(
        Uint8Array::new(&out)
            .to_vec()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect(),
    )
}

impl<'a> ReleaseReader<'a> {
    /// Mints the read's token for `repo_id`, with the App. `unavailable` for anything that doesn't end with exactly
    /// the token asked for, and once the attempt's deadline has passed.
    pub(crate) async fn open(
        app: &ReleaseApp,
        repo_id: i64,
        attempt: &'a Attempt,
    ) -> std::result::Result<ReleaseReader<'a>, ReadFailure> {
        if attempt.call_ms(CALL_TIMEOUT_MS).is_none() {
            return Err(UNAVAILABLE);
        }
        let jwt = app_jwt(app.app_id, &app.key_pem)
            .await
            .map_err(|_| UNAVAILABLE)?;
        let wanted: serde_json::Map<String, Value> = READ_PERMISSIONS
            .iter()
            .map(|(name, level)| ((*name).to_string(), Value::from(*level)))
            .collect();
        let path = format!("/app/installations/{}/access_tokens", app.installation_id);
        let body = json!({ "repository_ids": [repo_id], "permissions": wanted });
        let (status, answer) = call(Method::Post, &path, &jwt, Some(body))
            .await
            .map_err(|_| UNAVAILABLE)?;
        if status != 201 {
            return Err(UNAVAILABLE);
        }
        let token = answer["token"]
            .as_str()
            .filter(|token| installation_token_ok(token))
            .ok_or(UNAVAILABLE)?
            .to_string();
        let reader = ReleaseReader {
            repo_id,
            token,
            attempt,
        };
        // Exactly this repository and exactly these permissions, or the token is revoked and never used.
        let repositories: Vec<i64> = answer["repositories"]
            .as_array()
            .map(|repos| {
                repos
                    .iter()
                    .filter_map(|repo| repo["id"].as_i64())
                    .collect()
            })
            .unwrap_or_default();
        let mut granted: Vec<(String, String)> = answer["permissions"]
            .as_object()
            .map(|granted| {
                granted
                    .iter()
                    .map(|(name, level)| (name.clone(), level.as_str().unwrap_or("").to_string()))
                    .collect()
            })
            .unwrap_or_default();
        granted.sort();
        let exact = repositories == [repo_id]
            && granted
                .iter()
                .map(|(name, level)| (name.as_str(), level.as_str()))
                .eq(READ_PERMISSIONS);
        if !exact {
            reader.close().await;
            return Err(UNAVAILABLE);
        }
        Ok(reader)
    }

    /// One `GET` with the read's token, its answer capped at `cap` bytes, under the attempt's deadline. `None` when
    /// there was no answer: unreachable, timed out, or the deadline already passed. `Some((status, None))` for an
    /// answer longer than the cap. A redirect is never followed.
    async fn get(&self, path: &str, accept: &str, cap: usize) -> Option<(u16, Option<Vec<u8>>)> {
        self.get_within(path, accept, cap, CALL_TIMEOUT_MS).await
    }

    /// [`ReleaseReader::get`] with its own call limit, still under the attempt's deadline.
    async fn get_within(
        &self,
        path: &str,
        accept: &str,
        cap: usize,
        limit_ms: u64,
    ) -> Option<(u16, Option<Vec<u8>>)> {
        let wait_ms = self.attempt.call_ms(limit_ms)?;
        let url = format!("{API}{path}");
        let controller = AbortController::default();
        let signal = controller.signal();
        let bearer = self.token.clone();
        let accept = accept.to_string();
        let attempt = async move {
            let headers = Headers::new();
            headers.set("accept", &accept)?;
            headers.set("x-github-api-version", "2022-11-28")?;
            headers.set("user-agent", USER_AGENT)?;
            headers.set("authorization", &format!("Bearer {bearer}"))?;
            let mut init = RequestInit::new();
            init.with_method(Method::Get)
                .with_headers(headers)
                .with_redirect(RequestRedirect::Manual);
            let mut response = Fetch::Request(Request::new_with_init(&url, &init)?)
                .send_with_signal(&signal)
                .await?;
            let status = response.status_code();
            let bytes = bounded_body(&mut response, cap).await?;
            Ok::<_, Error>((status, bytes))
        };
        let timeout = Delay::from(Duration::from_millis(wait_ms));
        let answer = match select(Box::pin(attempt), timeout).await {
            Either::Left((Ok(answer), _)) => Some(answer),
            _ => None,
        };
        controller.abort();
        answer
    }

    /// One tree, by its sha or a commit's, capped before it is parsed. A tree that isn't there is
    /// `commit_unreadable`. An answer too long to parse fails the release as a tree too large. **A `200` that isn't
    /// JSON is no answer at all:** something between GitHub and here answered in its place, and the read is tried
    /// again.
    async fn tree(&self, sha: &str, recursive: bool) -> std::result::Result<Value, ReadFailure> {
        let path = format!(
            "/repositories/{}/git/trees/{}{}",
            self.repo_id,
            sha,
            if recursive { "?recursive=1" } else { "" }
        );
        let cap = usize::try_from(MAX_TREE_ANSWER_BYTES).unwrap_or(usize::MAX);
        match self.get(&path, "application/vnd.github+json", cap).await {
            // An answer past the cap: the release never publishes part of a directory.
            Some((200, None)) => Err(ReadFailure::Content(vec![ContentProblem::TreeTooLarge])),
            Some((200, Some(bytes))) => serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE),
            Some((404 | 409 | 422, _)) => Err(ReadFailure::Read(ReadProblem::CommitUnreadable)),
            _ => Err(UNAVAILABLE),
        }
    }

    /// What the release holds, from two reads: the commit's top tree, then the release directory's own, recursively.
    pub(crate) async fn plan(
        &self,
        commit_sha: &str,
    ) -> std::result::Result<ReadPlan, ReadFailure> {
        if !valid_commit_sha(commit_sha) {
            return Err(ReadFailure::Read(ReadProblem::CommitUnreadable));
        }
        let top = self.tree(commit_sha, false).await?;
        let top_entries = entries(&top).ok_or(UNAVAILABLE)?;
        // The top tree is never read recursively, so a truncated one would be the provider's fault, not the room's.
        if top["truncated"] == true {
            return Err(ReadFailure::Content(vec![ContentProblem::TreeTooLarge]));
        }
        let directory = release_directory(&top_entries)
            .map_err(|problem| ReadFailure::Content(vec![problem]))?
            .to_string();
        if !valid_commit_sha(&directory) {
            return Err(UNAVAILABLE);
        }
        let tree = self.tree(&directory, true).await?;
        let tree_entries = entries(&tree).ok_or(UNAVAILABLE)?;
        let plan = check_release_tree(&tree_entries, tree["truncated"] == true)
            .map_err(ReadFailure::Content)?;
        let files = plan
            .files
            .into_iter()
            .map(|file| ReadFile {
                served_type: served_type(&file.path),
                path: file.path,
                size: file.size,
                sha: file.sha,
            })
            .collect();
        Ok(ReadPlan {
            files,
            total_bytes: plan.total_bytes,
            tree: directory,
        })
    }

    /// One file's bytes, fetched raw and capped at one file's size, and checked against its tree entry: its length,
    /// and its git blob sha. Bytes that don't match fail the release; a fetch with no answer leaves it to wait. Its
    /// manifest hash is taken over the bytes here.
    pub(crate) async fn fetch(&self, file: &ReadFile) -> std::result::Result<Fetched, ReadFailure> {
        if !valid_commit_sha(&file.sha) {
            return Err(UNAVAILABLE);
        }
        let path = format!("/repositories/{}/git/blobs/{}", self.repo_id, file.sha);
        let cap = usize::try_from(MAX_FILE_BYTES).unwrap_or(usize::MAX);
        let planned = PlannedFile {
            path: file.path.clone(),
            size: file.size,
            sha: file.sha.clone(),
        };
        // The file's own bytes. Whatever type the provider gives them is never read.
        match self
            .get(&path, "application/vnd.github.raw+json", cap)
            .await
        {
            // Longer than one file may be: longer than the tree said, whatever it said.
            Some((200, None)) => Err(ReadFailure::Mismatch(FetchMismatch::Size)),
            Some((200, Some(bytes))) => {
                let length = bytes.len() as u64;
                let mut named = git_blob_header(length);
                named.extend_from_slice(&bytes);
                let sha = sha1_hex(&named).await.ok_or(UNAVAILABLE)?;
                drop(named);
                // Bytes that aren't the file's fail the release. **A page in the file's place doesn't:** something
                // between GitHub and here answered `200` for it, and the read is tried again, as for a tree.
                check_fetched(&planned, length, &sha).map_err(|mismatch| {
                    if looks_like_html_page(&bytes) {
                        UNAVAILABLE
                    } else {
                        ReadFailure::Mismatch(mismatch)
                    }
                })?;
                let hash = hash_of(file.served_type, &bytes).ok_or(UNAVAILABLE)?;
                Ok(Fetched { bytes, hash })
            }
            _ => Err(UNAVAILABLE),
        }
    }

    /// **Whether a preview's commit holds a merge's commit** (`podster_core::preview_merges`): one compare,
    /// `compare/{preview}...{merge}`, with the read's own token, which reads contents and nothing more. Only the answer's
    /// `status` is read; nothing else in it (commit messages, authors, files) is kept, logged or parsed further. `None` for
    /// anything that isn't a readable `200` within [`MAX_COMPARE_ANSWER_BYTES`], so a long answer is not known, never a
    /// guess. The caller reserves the read from the budget first.
    pub(crate) async fn compare(
        &self,
        preview_sha: &str,
        merge_sha: &str,
    ) -> Option<podster_core::preview_merges::Compared> {
        if !valid_commit_sha(preview_sha) || !valid_commit_sha(merge_sha) {
            return None;
        }
        let path = format!(
            "/repositories/{}/compare/{preview_sha}...{merge_sha}?per_page=1",
            self.repo_id
        );
        match self
            .get_within(
                &path,
                "application/vnd.github+json",
                MAX_COMPARE_ANSWER_BYTES,
                podster_core::preview_merges::COMPARE_CALL_MS,
            )
            .await
        {
            Some((200, Some(bytes))) => {
                let answer: Value = serde_json::from_slice(&bytes).ok()?;
                podster_core::preview_merges::Compared::from_status(answer["status"].as_str())
            }
            _ => None,
        }
    }

    /// The head of `branch` (issue 835, slice R3): `git/ref/heads/{branch}`, with the read's own token. `Some(Some(sha))`
    /// for a ref naming a commit, `Some(None)` for GitHub's `404`, the branch not there, and `None` for anything else,
    /// which is no answer. Only the ref's `object.sha` and `object.type` are read. A name with a byte a branch name of
    /// Podster's can't hold is never put in a path: no answer. The caller reserves the read from the budget first.
    pub(crate) async fn branch_head(&self, branch: &str) -> Option<Option<String>> {
        let plain = (1..=255).contains(&branch.len())
            && !branch.contains("..")
            && branch
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'/' | b'-'));
        if !plain {
            return None;
        }
        let path = format!("/repositories/{}/git/ref/heads/{branch}", self.repo_id);
        match self
            .get_within(
                &path,
                "application/vnd.github+json",
                MAX_REF_ANSWER_BYTES,
                CALL_TIMEOUT_MS,
            )
            .await
        {
            Some((200, Some(bytes))) => {
                let answer: Value = serde_json::from_slice(&bytes).ok()?;
                let sha = answer["object"]["sha"]
                    .as_str()
                    .filter(|sha| valid_commit_sha(sha))?;
                (answer["object"]["type"].as_str() == Some("commit")).then(|| Some(sha.to_owned()))
            }
            Some((404, _)) => Some(None),
            _ => None,
        }
    }

    /// `compare/{base}...{head}`'s `status` alone (issue 835, slice R3), as [`ReleaseReader::compare`] reads it, for
    /// whether the candidate's history holds the live release's commit. `None` for anything that isn't a readable `200`.
    pub(crate) async fn compare_status(&self, base: &str, head: &str) -> Option<String> {
        if !valid_commit_sha(base) || !valid_commit_sha(head) {
            return None;
        }
        let path = format!(
            "/repositories/{}/compare/{base}...{head}?per_page=1",
            self.repo_id
        );
        match self
            .get_within(
                &path,
                "application/vnd.github+json",
                MAX_COMPARE_ANSWER_BYTES,
                podster_core::preview_merges::COMPARE_CALL_MS,
            )
            .await
        {
            Some((200, Some(bytes))) => {
                let answer: Value = serde_json::from_slice(&bytes).ok()?;
                answer["status"].as_str().map(str::to_owned)
            }
            _ => None,
        }
    }

    /// **A Demo revision's plan** (issue 979, DESIGN-DEMO.md section 3): exactly [`ReleaseReader::plan`]'s two reads,
    /// but of the fixed `mockup` directory alone (`podster_core::demo::mockup_directory`), judged by
    /// `podster_core::demo::plan_mockup`: the release tree's rules and limits, and static only. Nothing outside `mockup/`
    /// is read, so nothing outside it can be published. A refusal is its Demo reason; no answer is `Err(None)`.
    pub(crate) async fn plan_mockup(
        &self,
        commit_sha: &str,
    ) -> std::result::Result<ReadPlan, Option<podster_core::demo::DemoProblem>> {
        use podster_core::demo::{mockup_directory, plan_mockup, DemoProblem};
        let content = |failure: ReadFailure| match failure {
            ReadFailure::Content(problems) => problems.into_iter().next().map(DemoProblem::Content),
            ReadFailure::Read(problem) if problem.fails_release() => {
                Some(DemoProblem::CommitUnreadable)
            }
            _ => None,
        };
        if !valid_commit_sha(commit_sha) {
            return Err(None);
        }
        let top = self.tree(commit_sha, false).await.map_err(content)?;
        let top_entries = entries(&top).ok_or(None)?;
        if top["truncated"] == true {
            return Err(Some(DemoProblem::Content(ContentProblem::TreeTooLarge)));
        }
        let directory = mockup_directory(&top_entries).map_err(Some)?.to_string();
        if !valid_commit_sha(&directory) {
            return Err(None);
        }
        let tree = self.tree(&directory, true).await.map_err(content)?;
        let tree_entries = entries(&tree).ok_or(None)?;
        let plan = plan_mockup(&tree_entries, tree["truncated"] == true)
            .map_err(|problems| problems.into_iter().next())?;
        let files = plan
            .files
            .into_iter()
            .map(|file| ReadFile {
                served_type: served_type(&file.path),
                path: file.path,
                size: file.size,
                sha: file.sha,
            })
            .collect();
        Ok(ReadPlan {
            files,
            total_bytes: plan.total_bytes,
            tree: directory,
        })
    }

    /// **A Demo revision's compare** (issue 979, the "What G4 must do" list): `compare/{base}...{head}`, read once, never
    /// paged, with the read's own token. Only `status`, `ahead_by` and each file's `filename` and `previous_filename` are
    /// read; nothing else (commit messages, authors, patches) is kept, logged or parsed further. `None` for anything that
    /// isn't a readable `200`; an answer longer than [`MAX_DEMO_COMPARE_BYTES`] is a compare too large to judge.
    pub(crate) async fn compare_files(&self, base: &str, head: &str) -> Option<DemoCompare> {
        if !valid_commit_sha(base) || !valid_commit_sha(head) {
            return None;
        }
        let path = format!("/repositories/{}/compare/{base}...{head}", self.repo_id);
        match self
            .get(&path, "application/vnd.github+json", MAX_DEMO_COMPARE_BYTES)
            .await
        {
            Some((200, None)) => Some(DemoCompare::TooLarge),
            Some((200, Some(bytes))) => {
                let answer: Value = serde_json::from_slice(&bytes).ok()?;
                let files = answer["files"]
                    .as_array()?
                    .iter()
                    .map(|file| {
                        Some((
                            file["filename"].as_str()?.to_owned(),
                            file["previous_filename"].as_str().map(str::to_owned),
                        ))
                    })
                    .collect::<Option<Vec<_>>>()?;
                Some(DemoCompare::Read {
                    status: answer["status"].as_str()?.to_owned(),
                    ahead_by: answer["ahead_by"].as_u64()?,
                    files,
                })
            }
            _ => None,
        }
    }

    /// Revokes the read's token. Only GitHub's `204` counts. A token that couldn't be revoked is logged by a code,
    /// reads two things only, and lasts an hour at most. **It has its own time, whatever the attempt has left:** a
    /// read that ran out of time still revokes.
    pub(crate) async fn close(self) {
        if !matches!(
            call(Method::Delete, "/installation/token", &self.token, None).await,
            Ok((204, _))
        ) {
            console_error!("release read: a token wasn't revoked: code=revoke_not_confirmed");
        }
    }
}

/// Reserves `reads` more of a release's reads from the deployment's budget, in the `Moderation` object, which is its
/// home, **before they are made.** Each attempt reserves its own: the two tree reads, then the file reads. `Budget`
/// when there isn't room now, and nothing is reserved. **It is asked under the attempt's deadline, as every other
/// call is:** past it nothing is asked, and an answer that doesn't come in a call's time is no answer.
///
/// `owner` is the room's owner key, which the room's Rust makes from its own row (`release_driver::read_owner_key`):
/// the budget charges the reads to that owner's share as well as the hour's total.
pub(crate) async fn reserve(
    env: &Env,
    release_id: &str,
    owner: &str,
    reads: u32,
    attempt: &Attempt,
) -> std::result::Result<(), ReadFailure> {
    if reads == 0 {
        return Ok(());
    }
    let wait_ms = attempt.call_ms(CALL_TIMEOUT_MS).ok_or(UNAVAILABLE)?;
    let asked = async {
        let stub = env
            .durable_object("MODERATION")?
            .id_from_name("moderation")?
            .get_stub()?;
        let mut init = RequestInit::new();
        init.with_method(Method::Post).with_body(Some(
            json!({ "release_id": release_id, "reads": reads, "owner_key": owner, "more": true })
                .to_string()
                .into(),
        ));
        let mut response = stub
            .fetch_with_request(Request::new_with_init(
                &format!("https://do{}", crate::moderation::RELEASE_READS_PATH),
                &init,
            )?)
            .await?;
        if response.status_code() != 200 {
            return Err(Error::RustError("release reads not answered".into()));
        }
        response.json::<Value>().await
    };
    let timeout = Delay::from(Duration::from_millis(wait_ms));
    let answer = match select(Box::pin(asked), timeout).await {
        Either::Left((Ok(answer), _)) => answer,
        _ => return Err(UNAVAILABLE),
    };
    match answer["fits"].as_bool() {
        Some(true) => Ok(()),
        Some(false) => Err(ReadFailure::Budget {
            retry_at: answer["retry_at"].as_i64(),
        }),
        None => Err(UNAVAILABLE),
    }
}

/// **Test builds only.** Runs one whole read for a test and says what came of it: the plan, the reservations, every
/// file fetched and checked, ten at a time, and the token revoked. It publishes nothing and writes nothing to a room.
///
/// A test may pass in what a deployment's configuration can't be changed to show: `settings`, values that stand in
/// for the Worker's own by name, `null` for one that is unset; and `clock_step_ms`, a clock that moves on by that
/// much each time it is read, so a deadline is reached without waiting for one.
#[cfg(feature = "failpoints")]
pub(crate) async fn probe(env: &Env, body: &Value) -> Value {
    use podster_core::release::{file_reads, FETCH_CONCURRENCY, TREE_READS};
    use std::cell::Cell;
    let (Some(release_id), Some(repo_id), Some(commit)) = (
        body["release_id"].as_str(),
        body["repo_id"].as_i64(),
        body["commit_sha"].as_str(),
    ) else {
        return json!({ "failed": "invalid_argument" });
    };
    let failed = |failure: &ReadFailure| {
        let problems: Vec<&str> = match failure {
            ReadFailure::Content(problems) => problems.iter().map(ContentProblem::code).collect(),
            _ => Vec::new(),
        };
        let retry_at = match failure {
            ReadFailure::Budget { retry_at } => *retry_at,
            _ => None,
        };
        json!({ "failed": failure.code(), "fails_release": failure.fails_release(), "problems": problems, "retry_at": retry_at })
    };
    let settings = body["settings"].as_object().cloned().unwrap_or_default();
    let get = |name: &str| match settings.get(name) {
        Some(Value::String(value)) => Some(value.clone()),
        Some(_) => None,
        None => lookup(env, name),
    };
    let Some(app) = ReleaseApp::from_settings(&get) else {
        return failed(&ReadFailure::Read(ReadProblem::NotConfigured));
    };
    let attempt = match body["clock_step_ms"].as_i64() {
        Some(step) => {
            let read = Cell::new(0_i64);
            let base = Date::now().as_millis() as i64;
            Attempt::starting(Box::new(move || {
                read.set(read.get() + 1);
                base + step * (read.get() - 1)
            }))
        }
        None => Attempt::by_the_clock(),
    };
    // A test names the owner its reads are charged to, as a room's Rust does from its row.
    let owner = body["owner_key"]
        .as_str()
        .unwrap_or("room:ws_test_release_read");
    if let Err(failure) = reserve(env, release_id, owner, TREE_READS, &attempt).await {
        return failed(&failure);
    }
    let reader = match ReleaseReader::open(&app, repo_id, &attempt).await {
        Ok(reader) => reader,
        Err(failure) => return failed(&failure),
    };
    let outcome = async {
        let plan = reader.plan(commit).await?;
        reserve(
            env,
            release_id,
            owner,
            file_reads(plan.count(), 1),
            &attempt,
        )
        .await?;
        let mut fetched = 0_u64;
        let mut hashes = Vec::new();
        for batch in plan.files.chunks(FETCH_CONCURRENCY) {
            let results =
                futures_util::future::join_all(batch.iter().map(|file| reader.fetch(file))).await;
            for file in results {
                let file = file?;
                fetched += file.bytes.len() as u64;
                hashes.push(file.hash);
            }
        }
        Ok::<_, ReadFailure>((plan, fetched, hashes))
    }
    .await;
    reader.close().await;
    match outcome {
        Ok((plan, fetched, hashes)) => json!({
            "files": plan.files.iter().zip(&hashes).map(|(file, hash)| json!({ "path": file.path, "size": file.size, "type": file.served_type, "hash": hash })).collect::<Vec<Value>>(),
            "total_bytes": plan.total_bytes,
            "reads": TREE_READS + file_reads(plan.count(), 1),
            "fetched_bytes": fetched,
        }),
        Err(failure) => failed(&failure),
    }
}
