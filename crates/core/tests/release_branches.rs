use podster_core::release_branches::{
    branch_change, start_commit, validate_branch_name, BranchChange, BranchNameRefusal,
    BranchRefusal, BranchesState, SetupFailure, MAX_BRANCH_NAME,
};

#[test]
fn accepts_ordinary_branch_names() {
    for name in [
        "release",
        "production",
        "main",
        "release/2026-12",
        "Release_v2.1",
        "a",
        "hotfix-1",
        "team/release.next",
    ] {
        assert_eq!(validate_branch_name(name), Ok(()), "{name}");
    }
    assert_eq!(validate_branch_name(&"r".repeat(MAX_BRANCH_NAME)), Ok(()));
}

#[test]
fn refuses_what_git_or_podster_wont_take() {
    let too_long = "r".repeat(MAX_BRANCH_NAME + 1);
    for name in [
        "",
        too_long.as_str(),
        "-release",
        "/release",
        ".release",
        "release/",
        "release.",
        "re..lease",
        "re//lease",
        "re@{lease",
        "release.lock",
        "team/release.lock/x",
        "team/.hidden",
        "HEAD",
        "re lease",
        "re\tlease",
        "re~lease",
        "re^lease",
        "re:lease",
        "re?lease",
        "re*lease",
        "re[lease",
        "re\\lease",
        "relea\u{e9}se",
        "re@lease",
    ] {
        assert_eq!(
            validate_branch_name(name),
            Err(BranchNameRefusal::NotAName),
            "{name:?}"
        );
    }
}

#[test]
fn refuses_runners_task_branches_and_their_parent() {
    for name in [
        "podster",
        "podster/release",
        "podster/tsk_1",
        "Podster/release",
        "PODSTER",
        "Podster",
        "pODSTER/x",
        "PODSTER/tsk_1",
    ] {
        assert_eq!(
            validate_branch_name(name),
            Err(BranchNameRefusal::Reserved),
            "{name}"
        );
    }
    // Only the whole first part: a name that merely starts with the word is a branch like any other.
    assert_eq!(validate_branch_name("podster-release"), Ok(()));
    assert_eq!(validate_branch_name("team/podster"), Ok(()));
    assert_eq!(validate_branch_name("podsterx"), Ok(()));
    assert_eq!(validate_branch_name("podster-site"), Ok(()));
    assert_eq!(validate_branch_name("Podster.next"), Ok(()));
    assert_eq!(validate_branch_name("team/Podster/x"), Ok(()));
}

#[test]
fn states_round_trip_and_nothing_else_parses() {
    for state in [
        BranchesState::Ready,
        BranchesState::SettingUp,
        BranchesState::Failed,
    ] {
        assert_eq!(BranchesState::parse(state.name()), Some(state));
    }
    for other in ["", "Ready", "setting-up", "pending"] {
        assert_eq!(BranchesState::parse(other), None, "{other}");
    }
}

#[test]
fn a_new_release_branch_starts_its_setup_and_the_same_one_is_no_change() {
    let main = Some("main");
    // A room that never set one, or went back, releases from the Preview branch.
    assert_eq!(
        branch_change(None, main, Some("release")),
        Ok(BranchChange::SetUp("release"))
    );
    assert_eq!(branch_change(None, main, None), Ok(BranchChange::Unchanged));
    let ready = Some((Some("release"), BranchesState::Ready));
    assert_eq!(
        branch_change(ready, main, Some("release")),
        Ok(BranchChange::Unchanged)
    );
    assert_eq!(
        branch_change(ready, main, Some("prod")),
        Ok(BranchChange::SetUp("prod"))
    );
    assert_eq!(branch_change(ready, main, None), Ok(BranchChange::GoBack));
    // After a failed setup: the same name starts it again, and going back or another name are allowed.
    let failed = Some((Some("release"), BranchesState::Failed));
    assert_eq!(
        branch_change(failed, main, Some("release")),
        Ok(BranchChange::Retry)
    );
    assert_eq!(branch_change(failed, main, None), Ok(BranchChange::GoBack));
    assert_eq!(
        branch_change(failed, main, Some("prod")),
        Ok(BranchChange::SetUp("prod"))
    );
}

#[test]
fn every_change_waits_while_a_setup_runs_going_back_included() {
    let running = Some((Some("release"), BranchesState::SettingUp));
    for asked in [None, Some("prod")] {
        assert_eq!(
            branch_change(running, Some("main"), asked),
            Err(BranchRefusal::SetupInFlight),
            "{asked:?}"
        );
    }
    assert_eq!(
        branch_change(running, Some("main"), Some("release")),
        Ok(BranchChange::Unchanged)
    );
    assert_eq!(
        BranchRefusal::SetupInFlight.code(),
        "branch_setup_in_flight"
    );
}

#[test]
fn a_bad_name_or_the_preview_branch_itself_is_refused_as_an_argument() {
    for name in ["", "podster/x", "-x", "a..b", "HEAD"] {
        assert_eq!(
            branch_change(None, Some("main"), Some(name)),
            Err(BranchRefusal::NotAName),
            "{name}"
        );
    }
    assert_eq!(
        branch_change(None, Some("main"), Some("main")),
        Err(BranchRefusal::SameAsPreview)
    );
    // Before anything else: a bad name is refused even while a setup runs.
    assert_eq!(
        branch_change(
            Some((Some("release"), BranchesState::SettingUp)),
            Some("main"),
            Some("main")
        ),
        Err(BranchRefusal::SameAsPreview)
    );
    assert_eq!(BranchRefusal::NotAName.code(), "invalid_argument");
    assert_eq!(BranchRefusal::SameAsPreview.code(), "invalid_argument");
}

#[test]
fn a_release_branch_starts_only_at_the_newest_merge_the_room_recorded_and_github_holds() {
    let sha = "ab".repeat(20);
    assert_eq!(start_commit(Some(&sha), &sha), Ok(sha.as_str()));
    assert_eq!(start_commit(None, &sha), Err(SetupFailure::NoReviewedBuild));
    assert_eq!(
        start_commit(Some(""), ""),
        Err(SetupFailure::NoReviewedBuild)
    );
    assert_eq!(
        start_commit(Some(&sha), &"cd".repeat(20)),
        Err(SetupFailure::PreviewBranchUnexpected)
    );
    // Byte for byte: a prefix or another case is another commit.
    assert_eq!(
        start_commit(Some(&sha), &sha.to_uppercase()),
        Err(SetupFailure::PreviewBranchUnexpected)
    );
}

#[test]
fn each_way_a_setup_fails_has_its_own_code() {
    let all = [
        SetupFailure::BranchExists,
        SetupFailure::NoReviewedBuild,
        SetupFailure::PreviewBranchUnexpected,
        SetupFailure::CreateRefused,
        SetupFailure::BranchUnconfirmed,
        SetupFailure::RoomNotReady,
        SetupFailure::Unavailable,
    ];
    let codes: std::collections::BTreeSet<&str> = all.iter().map(|f| f.code()).collect();
    assert_eq!(codes.len(), all.len());
    for code in codes {
        assert!(
            !code.is_empty()
                && code.len() <= 64
                && code.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'),
            "{code}"
        );
    }
    assert_eq!(SetupFailure::BranchExists.code(), "release_branch_exists");
}
