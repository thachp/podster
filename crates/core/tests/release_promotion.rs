use podster_core::release_promotion::{
    decide_landed, heads_before, promotion_request, pull_fits, AfterMerge, PromotionAsk,
    PromotionFailure, PromotionPull, PromotionRefusal, PromotionStep, PromotionTarget,
};
use podster_core::repo_merge::PullState;

const SOURCE: &str = "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";
const OLDER: &str = "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2";
const RELEASE: &str = "c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3";
const MERGED: &str = "d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4";

fn ask() -> PromotionAsk<'static> {
    PromotionAsk {
        separate_branch: true,
        setup_in_flight: false,
        in_flight: false,
        expected_sha: SOURCE,
        preview_head: Some(SOURCE),
        release_source: Some(OLDER),
    }
}

#[test]
fn a_promotion_of_the_recorded_preview_head_is_accepted() {
    assert_eq!(promotion_request(&ask()), Ok(()));
    assert_eq!(
        promotion_request(&PromotionAsk {
            release_source: None,
            ..ask()
        }),
        Ok(())
    );
}

#[test]
fn a_promotion_is_refused_in_order() {
    let all_wrong = PromotionAsk {
        separate_branch: false,
        setup_in_flight: true,
        in_flight: true,
        expected_sha: SOURCE,
        preview_head: None,
        release_source: Some(SOURCE),
    };
    assert_eq!(
        promotion_request(&all_wrong),
        Err(PromotionRefusal::SameBranch)
    );
    let a = PromotionAsk {
        separate_branch: true,
        ..all_wrong
    };
    assert_eq!(promotion_request(&a), Err(PromotionRefusal::SetupInFlight));
    let a = PromotionAsk {
        setup_in_flight: false,
        ..a
    };
    assert_eq!(promotion_request(&a), Err(PromotionRefusal::InFlight));
    let a = PromotionAsk {
        in_flight: false,
        ..a
    };
    assert_eq!(promotion_request(&a), Err(PromotionRefusal::SourceMoved));
    let a = PromotionAsk {
        preview_head: Some(SOURCE),
        ..a
    };
    assert_eq!(promotion_request(&a), Err(PromotionRefusal::UpToDate));
}

#[test]
fn a_source_that_isnt_the_recorded_head_is_refused_exactly() {
    for head in [
        None,
        Some(""),
        Some(OLDER),
        Some("A1A1A1A1A1A1A1A1A1A1A1A1A1A1A1A1A1A1A1A1"),
    ] {
        assert_eq!(
            promotion_request(&PromotionAsk {
                preview_head: head,
                ..ask()
            }),
            Err(PromotionRefusal::SourceMoved),
            "{head:?}"
        );
    }
    assert_eq!(
        promotion_request(&PromotionAsk {
            expected_sha: "",
            preview_head: Some(""),
            ..ask()
        }),
        Err(PromotionRefusal::SourceMoved)
    );
}

#[test]
fn refusal_codes() {
    assert_eq!(PromotionRefusal::SameBranch.code(), "release_branch_same");
    assert_eq!(
        PromotionRefusal::SetupInFlight.code(),
        "branch_setup_in_flight"
    );
    assert_eq!(PromotionRefusal::InFlight.code(), "promotion_in_flight");
    assert_eq!(
        PromotionRefusal::SourceMoved.code(),
        "promotion_source_moved"
    );
    assert_eq!(PromotionRefusal::UpToDate.code(), "promotion_up_to_date");
    assert_eq!(
        PromotionFailure::BranchUnexpected.code(),
        "release_branch_unexpected"
    );
    assert_eq!(
        PromotionFailure::Unavailable.code(),
        "promotion_unavailable"
    );
}

#[test]
fn the_release_branch_must_be_where_the_room_left_it() {
    assert_eq!(
        heads_before(Some(RELEASE), Some(RELEASE), SOURCE, Some(SOURCE)),
        Ok(())
    );
    // GitHub's head differs from the recorded head: refused, whatever the Preview branch says (the 940 delta review).
    for (recorded, on_github) in [
        (Some(RELEASE), Some(OLDER)),
        (Some(RELEASE), None),
        (None, Some(RELEASE)),
        (Some(""), Some("")),
        (None, None),
    ] {
        assert_eq!(
            heads_before(recorded, on_github, SOURCE, Some(SOURCE)),
            Err(PromotionFailure::BranchUnexpected),
            "{recorded:?} {on_github:?}"
        );
    }
    assert_eq!(
        heads_before(Some(RELEASE), Some(OLDER), SOURCE, Some(OLDER)),
        Err(PromotionFailure::BranchUnexpected)
    );
    for preview in [None, Some(OLDER)] {
        assert_eq!(
            heads_before(Some(RELEASE), Some(RELEASE), SOURCE, preview),
            Err(PromotionFailure::SourceMoved)
        );
    }
}

fn target() -> PromotionTarget<'static> {
    PromotionTarget {
        repo_id: 7,
        release_branch: "release",
        preview_branch: "main",
        expected_sha: SOURCE,
    }
}

fn pull(state: PullState) -> PromotionPull<'static> {
    PromotionPull {
        state,
        repo_id: Some(7),
        head_repo_id: Some(7),
        base_ref: Some("release"),
        head_ref: Some("main"),
        head_sha: SOURCE,
        merge_sha: (state == PullState::Merged).then_some(MERGED),
    }
}

#[test]
fn only_the_promotions_own_open_pull_request_is_merged() {
    assert_eq!(pull_fits(&pull(PullState::Open), &target()), Ok(()));
    assert_eq!(
        pull_fits(&pull(PullState::Closed), &target()),
        Err(PromotionFailure::PullClosed)
    );
    assert_eq!(
        pull_fits(&pull(PullState::Merged), &target()),
        Err(PromotionFailure::BranchUnexpected)
    );
    assert_eq!(
        pull_fits(
            &PromotionPull {
                head_sha: OLDER,
                ..pull(PullState::Open)
            },
            &target()
        ),
        Err(PromotionFailure::SourceMoved)
    );
    for wrong in [
        PromotionPull {
            repo_id: Some(8),
            ..pull(PullState::Open)
        },
        PromotionPull {
            head_repo_id: Some(8),
            ..pull(PullState::Open)
        },
        PromotionPull {
            head_repo_id: None,
            ..pull(PullState::Open)
        },
        PromotionPull {
            base_ref: Some("main"),
            ..pull(PullState::Open)
        },
        PromotionPull {
            head_ref: Some("podster/tsk_1"),
            ..pull(PullState::Open)
        },
        PromotionPull {
            base_ref: None,
            ..pull(PullState::Open)
        },
    ] {
        assert_eq!(
            pull_fits(&wrong, &target()),
            Err(PromotionFailure::PullUnexpected),
            "{wrong:?}"
        );
    }
}

fn after(state: PullState) -> AfterMerge<'static> {
    AfterMerge {
        pull: Some(pull(state)),
        release_head: Some(MERGED),
        head_parents: Some((RELEASE, SOURCE)),
    }
}

#[test]
fn merged_only_with_the_head_and_its_parents_read_back() {
    assert_eq!(
        decide_landed(
            &target(),
            RELEASE,
            Some(Some(200)),
            &after(PullState::Merged)
        ),
        PromotionStep::Merged(MERGED)
    );
    // An earlier pass's call, read now.
    assert_eq!(
        decide_landed(&target(), RELEASE, None, &after(PullState::Merged)),
        PromotionStep::Merged(MERGED)
    );
    // Parents in the other order, another first parent, or a head that isn't the merge commit: never recorded.
    for seen in [
        AfterMerge {
            head_parents: Some((SOURCE, RELEASE)),
            ..after(PullState::Merged)
        },
        AfterMerge {
            head_parents: Some((OLDER, SOURCE)),
            ..after(PullState::Merged)
        },
        AfterMerge {
            release_head: Some(OLDER),
            ..after(PullState::Merged)
        },
    ] {
        assert_eq!(
            decide_landed(&target(), RELEASE, None, &seen),
            PromotionStep::Failed(PromotionFailure::BranchUnexpected)
        );
    }
}

#[test]
fn what_couldnt_be_read_is_read_again() {
    for seen in [
        AfterMerge {
            pull: None,
            ..after(PullState::Merged)
        },
        AfterMerge {
            release_head: None,
            ..after(PullState::Merged)
        },
        AfterMerge {
            head_parents: None,
            ..after(PullState::Merged)
        },
    ] {
        assert_eq!(
            decide_landed(&target(), RELEASE, Some(None), &seen),
            PromotionStep::ReadAgain
        );
    }
    // No answer to the call, and still open: GitHub may still be at it.
    for status in [None, Some(502)] {
        assert_eq!(
            decide_landed(&target(), RELEASE, Some(status), &after(PullState::Open)),
            PromotionStep::ReadAgain
        );
    }
}

#[test]
fn an_open_or_closed_pull_request_after_the_call_isnt_merged() {
    assert_eq!(
        decide_landed(&target(), RELEASE, Some(Some(405)), &after(PullState::Open)),
        PromotionStep::Failed(PromotionFailure::NotMerged)
    );
    assert_eq!(
        decide_landed(&target(), RELEASE, Some(Some(200)), &after(PullState::Open)),
        PromotionStep::Failed(PromotionFailure::NotMerged)
    );
    assert_eq!(
        decide_landed(&target(), RELEASE, None, &after(PullState::Open)),
        PromotionStep::Failed(PromotionFailure::NotMerged)
    );
    assert_eq!(
        decide_landed(&target(), RELEASE, Some(Some(409)), &after(PullState::Open)),
        PromotionStep::Failed(PromotionFailure::SourceMoved)
    );
    assert_eq!(
        decide_landed(&target(), RELEASE, None, &after(PullState::Closed)),
        PromotionStep::Failed(PromotionFailure::PullClosed)
    );
}

#[test]
fn a_pull_request_read_about_something_else_is_never_merged() {
    let moved = AfterMerge {
        pull: Some(PromotionPull {
            head_sha: OLDER,
            ..pull(PullState::Merged)
        }),
        ..after(PullState::Merged)
    };
    assert_eq!(
        decide_landed(&target(), RELEASE, None, &moved),
        PromotionStep::Failed(PromotionFailure::BranchUnexpected)
    );
    let other_base = AfterMerge {
        pull: Some(PromotionPull {
            base_ref: Some("main"),
            ..pull(PullState::Open)
        }),
        ..after(PullState::Open)
    };
    assert_eq!(
        decide_landed(&target(), RELEASE, None, &other_base),
        PromotionStep::Failed(PromotionFailure::SourceMoved)
    );
}
