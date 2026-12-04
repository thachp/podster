use podster_core::release_branches::{
    validate_branch_name, BranchNameRefusal, BranchesState, MAX_BRANCH_NAME,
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
