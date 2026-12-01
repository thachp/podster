//! Linking a room to a working copy of a person's own GitHub repository (issue 741, EXISTING-REPO.md sections 3, 4 and 9,
//! which are proposed; slice E5). No I/O.
//!
//! The room's job lives in the API. What it may conclude is decided here: whether the repository the person picked may be
//! linked, as the job's own read with the upstream App's token finds it; how the fork call's answer is read; whether the
//! fork it made is the copy it asked for; which step comes next; and what the copy is called. After that the copy is set up
//! and read back as a managed repository is (`crate::provisioning`, with [`crate::provisioning::Expected::upstream`]).
//!
//! Everything fails closed. The upstream and its copy are known only by GitHub's IDs: a name is for display, and a fork
//! GitHub answers with under another name than the one asked for is never adopted.

/// The largest upstream that may be linked, in GitHub's reported `size`, which is in kilobytes: 1 GB (question 8, decided
/// by the architect on 2026-11-30, to be revisited after E10).
pub const MAX_UPSTREAM_SIZE_KB: i64 = 1024 * 1024;

/// What the job asks the upstream App's token for, to read the picked repository again: Contents and Metadata to read,
/// narrowed to that one repository. Nothing else is asked for, and nothing else is accepted back.
pub const UPSTREAM_READ_PERMISSIONS: [(&str, &str); 2] =
    [("contents", "read"), ("metadata", "read")];

/// Which App's installation on Podster's organization makes the fork (the owner's open question 2): configured by name in
/// the Worker's `FORK_APP`, and none unless it names one. The App the person installed never forks (spike E1c).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ForkApp {
    /// The provisioning App, which already holds Administration write on Podster's organization. Forking needs Contents
    /// read beside it (spike E1's accepted-permissions header), which the App doesn't hold until the owner adds it: until
    /// then its token is refused, and the request ends `token_refused`. Nothing here adds a permission to any App.
    Provisioning,
}

impl ForkApp {
    /// The setting's value, exactly. Absent, empty, or any other word is no App: the request ends
    /// `fork_app_not_configured`.
    pub fn read(value: Option<&str>) -> Option<ForkApp> {
        match value {
            Some("provisioning") => Some(ForkApp::Provisioning),
            _ => None,
        }
    }

    /// What the fork call's token asks for, and the only answer accepted back: one of the two sets GitHub's
    /// `X-Accepted-GitHub-Permissions` named in spike E1, with Metadata read, which every token holds.
    pub fn permissions(self) -> &'static [(&'static str, &'static str)] {
        match self {
            ForkApp::Provisioning => &[
                ("administration", "write"),
                ("contents", "read"),
                ("metadata", "read"),
            ],
        }
    }
}

/// The reason a request ends `failed` when no fork App is configured.
pub const FORK_APP_NOT_CONFIGURED: &str = "fork_app_not_configured";
/// The reason a request ends `failed` when existing repositories were switched off after it was recorded.
pub const EXISTING_REPOSITORIES_OFF: &str = "existing_repositories_off";

/// The picked repository, as the job's own read with the upstream App's token found it. `present` is false when that
/// token was minted for it and GitHub then said it isn't there.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UpstreamSeen {
    pub present: bool,
    pub repo_id: i64,
    pub private: bool,
    pub archived: bool,
    /// Whether it is itself a fork. A fork's copy would sit in another network than the person expects.
    pub fork: bool,
    /// GitHub's reported size, in kilobytes.
    pub size_kb: i64,
    /// Whether its default branch names a commit. GitHub's list doesn't say, so only this read can.
    pub has_commit: bool,
}

/// Why the job won't link, fork or keep what it forked. Each is a reason code the room's people see on the request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UpstreamRefusal {
    /// `private_upstream_not_supported`: public repositories only (the owner's ruling of 2026-12-01).
    PrivateNotSupported,
    /// `private_upstream_public_room`: a private upstream for a public room (question 5). Kept for when private
    /// repositories are allowed: until then a private upstream is refused first as not supported.
    PrivatePublicRoom,
    /// `repository_too_large`: over [`MAX_UPSTREAM_SIZE_KB`].
    TooLarge,
    /// `upstream_archived`
    Archived,
    /// `upstream_empty`: its default branch has no commit, so there is nothing to fork.
    Empty,
    /// `upstream_is_fork`
    IsFork,
    /// `upstream_gone`: GitHub said the repository isn't there, to a token it had just minted for it.
    Gone,
    /// `upstream_access_lost`: the installation is gone, suspended, or no longer reaches the repository.
    AccessLost,
    /// `wrong_repository`: a read named another repository than asked, or the fork's `parent` isn't the upstream.
    WrongRepository,
    /// `wrong_owner`: the fork isn't in Podster's organization.
    WrongOwner,
    /// `network_changed`: the copy's visibility isn't the upstream's.
    NetworkChanged,
    /// `fork_not_allowed`: GitHub refused the fork as not allowed by the repository's or its organization's policy.
    ForkNotAllowed,
    /// `fork_exists`: GitHub answered with a fork that already was in Podster's organization, under another name than
    /// the one asked for. An organization holds one fork of a network, so another room's copy, or one an earlier
    /// attempt left, would be adopted by its name. It isn't, and it isn't deleted: it may be someone else's.
    ForkExists,
}

impl UpstreamRefusal {
    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            UpstreamRefusal::PrivateNotSupported => "private_upstream_not_supported",
            UpstreamRefusal::PrivatePublicRoom => "private_upstream_public_room",
            UpstreamRefusal::TooLarge => "repository_too_large",
            UpstreamRefusal::Archived => "upstream_archived",
            UpstreamRefusal::Empty => "upstream_empty",
            UpstreamRefusal::IsFork => "upstream_is_fork",
            UpstreamRefusal::Gone => "upstream_gone",
            UpstreamRefusal::AccessLost => "upstream_access_lost",
            UpstreamRefusal::WrongRepository => "wrong_repository",
            UpstreamRefusal::WrongOwner => "wrong_owner",
            UpstreamRefusal::NetworkChanged => "network_changed",
            UpstreamRefusal::ForkNotAllowed => "fork_not_allowed",
            UpstreamRefusal::ForkExists => "fork_exists",
        }
    }
}

/// Whether private upstreams may be linked at all. False: the owner's ruling of 2026-12-01 is public first, and private
/// repositories wait on spike E1b.
pub const PRIVATE_UPSTREAMS: bool = false;

/// The room-visibility rule (question 5, decided by the architect on 2026-11-30): a private upstream only for a private
/// room; a public one for any room. With private upstreams not allowed at all, a private one is refused as that first.
pub fn visibility_allows(
    upstream_private: bool,
    room_public: bool,
    private_allowed: bool,
) -> Result<(), UpstreamRefusal> {
    if !upstream_private {
        return Ok(());
    }
    if !private_allowed {
        return Err(UpstreamRefusal::PrivateNotSupported);
    }
    if room_public {
        return Err(UpstreamRefusal::PrivatePublicRoom);
    }
    Ok(())
}

/// Whether the picked repository may be linked into this room, as the job read it just before forking. In order: it's
/// there and it's the one asked for; visibility, by [`visibility_allows`]; archived; a fork; size; empty.
pub fn judge_upstream(
    asked_repo_id: i64,
    seen: &UpstreamSeen,
    room_public: bool,
    private_allowed: bool,
) -> Result<(), UpstreamRefusal> {
    if !seen.present {
        return Err(UpstreamRefusal::Gone);
    }
    if seen.repo_id != asked_repo_id {
        return Err(UpstreamRefusal::WrongRepository);
    }
    visibility_allows(seen.private, room_public, private_allowed)?;
    if seen.archived {
        return Err(UpstreamRefusal::Archived);
    }
    if seen.fork {
        return Err(UpstreamRefusal::IsFork);
    }
    if seen.size_kb < 0 || seen.size_kb > MAX_UPSTREAM_SIZE_KB {
        return Err(UpstreamRefusal::TooLarge);
    }
    if !seen.has_commit {
        return Err(UpstreamRefusal::Empty);
    }
    Ok(())
}

/// What the upstream App's token request answered, for the reread. GitHub answers `404` for an installation that isn't
/// there, `403` for one that's suspended, and `422` when it won't narrow a token to a repository the installation
/// doesn't reach: each is access lost. Anything else is a read that couldn't be made.
pub fn access_lost(token_status: u16) -> bool {
    matches!(token_status, 403 | 404 | 422)
}

/// How the fork call ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fork {
    /// GitHub accepted it (`202`), and the answer named the fork's ID, under the name asked for.
    Accepted,
    /// GitHub accepted it with a fork under another name: one that already was there. See [`UpstreamRefusal::ForkExists`].
    Existing,
    /// Refused by the repository's or its organization's policy. Nothing was made.
    NotAllowed,
    /// Refused otherwise. Nothing was made.
    Refused,
    /// GitHub limited the rate. Nothing was made, and the same name goes again after the wait.
    RateLimited,
    /// Nobody knows: no answer, a server's error, or an answer that can't be read. A fork may exist.
    Unknown,
}

/// Reads a fork call's outcome. `has_id` is whether a `202` named the fork's ID and its owner, and `same_name` whether its
/// name is the one asked for. **Unverified against GitHub:** which status a fork refused by policy gets. This reads `422`
/// as that, and any other client error as a plain refusal.
pub fn classify_fork(
    status: Option<u16>,
    has_id: bool,
    same_name: bool,
    rate_limited: bool,
) -> Fork {
    match status {
        Some(403 | 429) if rate_limited => Fork::RateLimited,
        Some(202) if has_id && same_name => Fork::Accepted,
        Some(202) if has_id => Fork::Existing,
        Some(422) => Fork::NotAllowed,
        Some(400..=499) => Fork::Refused,
        _ => Fork::Unknown,
    }
}

/// The fork, as read back with the provisioning App's token narrowed to it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ForkSeen {
    pub repo_id: i64,
    pub owner_id: i64,
    pub private: bool,
    /// Whether GitHub calls it a fork, and of which repository: its `parent`'s ID.
    pub fork: bool,
    pub parent_id: Option<i64>,
}

/// What the copy must be: the fork the job recorded, in Podster's organization, of the upstream picked, as visible as it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ForkExpected {
    pub fork_id: i64,
    pub org_id: i64,
    pub upstream_id: i64,
    pub upstream_private: bool,
}

/// `VerifyParent`: the fork's `parent.id` is the upstream picked, its owner is Podster's organization, and its visibility
/// is the upstream's.
pub fn verify_fork(expected: &ForkExpected, seen: &ForkSeen) -> Result<(), UpstreamRefusal> {
    if seen.repo_id != expected.fork_id
        || !seen.fork
        || seen.parent_id != Some(expected.upstream_id)
    {
        return Err(UpstreamRefusal::WrongRepository);
    }
    if seen.owner_id != expected.org_id {
        return Err(UpstreamRefusal::WrongOwner);
    }
    if seen.private != expected.upstream_private {
        return Err(UpstreamRefusal::NetworkChanged);
    }
    Ok(())
}

/// The job's steps for an upstream link, before the copy is set up as a managed repository is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UpstreamStep {
    /// Read the upstream again with the upstream App's token, judge it, then fork it with the fork App's token.
    ForkUpstream,
    /// Forking is asynchronous (`202`): wait until the copy shows by its ID with a commit on its default branch.
    AwaitFork,
    /// Read the copy's `parent` back ([`verify_fork`]), then set it up.
    VerifyParent,
}

/// The next step, from what the request holds: whether a fork's ID is recorded, and, if it was just read, whether it showed
/// with a commit. Setup (`crate::provisioning::missing_steps`) follows `VerifyParent`.
pub fn next_upstream_step(fork_held: bool, fork_ready: bool) -> UpstreamStep {
    match (fork_held, fork_ready) {
        (false, _) => UpstreamStep::ForkUpstream,
        (true, false) => UpstreamStep::AwaitFork,
        (true, true) => UpstreamStep::VerifyParent,
    }
}

/// Whether a request that ended `failed` with a fork recorded has the fork deleted at once (question 6, decided by the
/// architect on 2026-11-30): only one this request made and recorded by its ID, for a request of `upstream` source. A fork
/// call whose answer was lost is `uncertain`, holds no ID, and is never deleted or adopted by name.
pub fn discard_fork(upstream: bool, failed: bool, fork_held: bool) -> bool {
    upstream && failed && fork_held
}

/// Whether a delete of the fork is done: `204`, or `404`, since a copy that isn't there any more needs nothing more.
pub fn fork_deleted(status: u16) -> bool {
    matches!(status, 204 | 404)
}

/// The copy's name in Podster's organization (section 4): the upstream's name, lower-cased, with every character a
/// managed repository's name can't have made a hyphen, runs of hyphens made one, and cut to fit. A name that comes out
/// empty, reserved or invalid is `copy-<upstream ID>`. A clash later gets the server's suffix, as a managed one does.
pub fn copy_name(upstream_name: &str, upstream_id: i64) -> String {
    let mut name = String::new();
    for ch in upstream_name.chars() {
        let ch = ch.to_ascii_lowercase();
        let keep = ch.is_ascii_lowercase() || ch.is_ascii_digit();
        if keep {
            name.push(ch);
        } else if !name.is_empty() && !name.ends_with('-') {
            name.push('-');
        }
        if name.len() >= crate::repositories::MAX_REPO_NAME_BYTES {
            break;
        }
    }
    let name = name.trim_end_matches('-').to_string();
    if crate::repositories::valid_repo_name(&name) && !crate::provisioning::reserved_name(&name) {
        name
    } else {
        fallback_name(upstream_id)
    }
}

/// The name a request carries until the job has read the upstream's: `copy-<upstream ID>`.
pub fn fallback_name(upstream_id: i64) -> String {
    format!("copy-{}", upstream_id.max(0))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seen() -> UpstreamSeen {
        UpstreamSeen {
            present: true,
            repo_id: 55,
            private: false,
            archived: false,
            fork: false,
            size_kb: 2048,
            has_commit: true,
        }
    }

    #[test]
    fn a_public_upstream_with_a_commit_may_be_linked_into_any_room() {
        for room_public in [false, true] {
            assert_eq!(
                judge_upstream(55, &seen(), room_public, PRIVATE_UPSTREAMS),
                Ok(())
            );
        }
    }

    #[test]
    fn public_first_refuses_a_private_upstream_before_anything_else_about_it() {
        let private = UpstreamSeen {
            private: true,
            archived: true,
            size_kb: MAX_UPSTREAM_SIZE_KB + 1,
            ..seen()
        };
        for room_public in [false, true] {
            assert_eq!(
                judge_upstream(55, &private, room_public, PRIVATE_UPSTREAMS),
                Err(UpstreamRefusal::PrivateNotSupported)
            );
        }
        assert_eq!(
            UpstreamRefusal::PrivateNotSupported.code(),
            "private_upstream_not_supported"
        );
    }

    #[test]
    fn once_private_upstreams_are_allowed_they_serve_only_private_rooms() {
        assert_eq!(
            visibility_allows(true, true, true),
            Err(UpstreamRefusal::PrivatePublicRoom)
        );
        assert_eq!(visibility_allows(true, false, true), Ok(()));
        assert_eq!(visibility_allows(false, true, true), Ok(()));
    }

    #[test]
    fn each_reason_the_upstream_cant_be_linked_is_its_own() {
        let cases = [
            (
                UpstreamSeen {
                    present: false,
                    ..seen()
                },
                "upstream_gone",
            ),
            (
                UpstreamSeen {
                    repo_id: 56,
                    ..seen()
                },
                "wrong_repository",
            ),
            (
                UpstreamSeen {
                    archived: true,
                    ..seen()
                },
                "upstream_archived",
            ),
            (
                UpstreamSeen {
                    fork: true,
                    ..seen()
                },
                "upstream_is_fork",
            ),
            (
                UpstreamSeen {
                    size_kb: MAX_UPSTREAM_SIZE_KB + 1,
                    ..seen()
                },
                "repository_too_large",
            ),
            (
                UpstreamSeen {
                    size_kb: -1,
                    ..seen()
                },
                "repository_too_large",
            ),
            (
                UpstreamSeen {
                    has_commit: false,
                    ..seen()
                },
                "upstream_empty",
            ),
        ];
        for (seen, code) in cases {
            assert_eq!(
                judge_upstream(55, &seen, false, PRIVATE_UPSTREAMS).map_err(UpstreamRefusal::code),
                Err(code)
            );
        }
        // Exactly the limit is still linked.
        let at_limit = UpstreamSeen {
            size_kb: MAX_UPSTREAM_SIZE_KB,
            ..seen()
        };
        assert_eq!(judge_upstream(55, &at_limit, false, false), Ok(()));
    }

    #[test]
    fn only_the_installation_or_repository_being_out_of_reach_is_access_lost() {
        for status in [403, 404, 422] {
            assert!(access_lost(status), "{status}");
        }
        for status in [401, 500, 502, 201] {
            assert!(!access_lost(status), "{status}");
        }
    }

    #[test]
    fn a_fork_is_adopted_only_by_the_id_and_name_of_its_own_answer() {
        assert_eq!(classify_fork(Some(202), true, true, false), Fork::Accepted);
        assert_eq!(classify_fork(Some(202), true, false, false), Fork::Existing);
        assert_eq!(classify_fork(Some(202), false, true, false), Fork::Unknown);
        assert_eq!(
            classify_fork(Some(422), false, false, false),
            Fork::NotAllowed
        );
        assert_eq!(classify_fork(Some(403), false, false, false), Fork::Refused);
        assert_eq!(classify_fork(Some(404), false, false, false), Fork::Refused);
        assert_eq!(
            classify_fork(Some(403), false, false, true),
            Fork::RateLimited
        );
        assert_eq!(
            classify_fork(Some(429), false, false, true),
            Fork::RateLimited
        );
        assert_eq!(classify_fork(Some(500), true, true, false), Fork::Unknown);
        assert_eq!(classify_fork(None, false, false, false), Fork::Unknown);
        // A 201 isn't what a fork answers: nobody knows what it made.
        assert_eq!(classify_fork(Some(201), true, true, false), Fork::Unknown);
    }

    #[test]
    fn the_fork_must_be_the_upstreams_in_podsters_organization_and_as_visible() {
        let expected = ForkExpected {
            fork_id: 900,
            org_id: 42,
            upstream_id: 55,
            upstream_private: false,
        };
        let right = ForkSeen {
            repo_id: 900,
            owner_id: 42,
            private: false,
            fork: true,
            parent_id: Some(55),
        };
        assert_eq!(verify_fork(&expected, &right), Ok(()));
        let cases = [
            (
                ForkSeen {
                    parent_id: Some(56),
                    ..right
                },
                "wrong_repository",
            ),
            (
                ForkSeen {
                    parent_id: None,
                    ..right
                },
                "wrong_repository",
            ),
            (
                ForkSeen {
                    fork: false,
                    ..right
                },
                "wrong_repository",
            ),
            (
                ForkSeen {
                    repo_id: 901,
                    ..right
                },
                "wrong_repository",
            ),
            (
                ForkSeen {
                    owner_id: 1,
                    ..right
                },
                "wrong_owner",
            ),
            (
                ForkSeen {
                    private: true,
                    ..right
                },
                "network_changed",
            ),
        ];
        for (seen, code) in cases {
            assert_eq!(
                verify_fork(&expected, &seen).map_err(UpstreamRefusal::code),
                Err(code)
            );
        }
    }

    #[test]
    fn the_planner_forks_then_waits_then_verifies_the_parent() {
        assert_eq!(next_upstream_step(false, false), UpstreamStep::ForkUpstream);
        assert_eq!(next_upstream_step(false, true), UpstreamStep::ForkUpstream);
        assert_eq!(next_upstream_step(true, false), UpstreamStep::AwaitFork);
        assert_eq!(next_upstream_step(true, true), UpstreamStep::VerifyParent);
    }

    #[test]
    fn only_a_failed_upstream_request_holding_its_own_fork_deletes_it() {
        assert!(discard_fork(true, true, true));
        assert!(!discard_fork(false, true, true));
        assert!(!discard_fork(true, false, true));
        assert!(!discard_fork(true, true, false));
        assert!(fork_deleted(204) && fork_deleted(404));
        assert!(!fork_deleted(403) && !fork_deleted(500));
    }

    #[test]
    fn the_fork_app_is_none_unless_named_exactly() {
        assert_eq!(ForkApp::read(None), None);
        for value in [
            "",
            "Provisioning",
            "provisioning ",
            "merge",
            "true",
            "upstream",
        ] {
            assert_eq!(ForkApp::read(Some(value)), None, "{value}");
        }
        assert_eq!(
            ForkApp::read(Some("provisioning")),
            Some(ForkApp::Provisioning)
        );
        assert_eq!(
            ForkApp::Provisioning.permissions(),
            &[
                ("administration", "write"),
                ("contents", "read"),
                ("metadata", "read")
            ]
        );
    }

    #[test]
    fn the_copy_is_named_from_the_upstream_by_the_managed_rules() {
        assert_eq!(copy_name("my-app", 7), "my-app");
        assert_eq!(copy_name("My_App.js", 7), "my-app-js");
        assert_eq!(copy_name("--Weird__Name--", 7), "weird-name");
        assert_eq!(copy_name("", 7), "copy-7");
        assert_eq!(copy_name("___", 7), "copy-7");
        assert_eq!(copy_name("podster", 7), "copy-7");
        assert_eq!(copy_name("podster-site", 7), "copy-7");
        let long = "a".repeat(200);
        let named = copy_name(&long, 7);
        assert!(crate::repositories::valid_repo_name(&named));
        assert!(named.len() <= crate::repositories::MAX_REPO_NAME_BYTES);
        assert!(crate::repositories::valid_repo_name(&fallback_name(123)));
    }
}
