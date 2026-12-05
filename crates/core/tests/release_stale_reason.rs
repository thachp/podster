//! Why a commit isn't the release candidate (issue 951): the `details.reason` beside `release_candidate_stale`. Pure.

use podster_core::release_candidate::{stale_reason, StaleFacts, StaleReason};

fn facts() -> StaleFacts {
    StaleFacts {
        head_known: true,
        separate_release_branch: true,
        asked_preview_seq: Some(7),
        on_release_branch: false,
        carried_preview_seq: Some(5),
    }
}

#[test]
fn a_preview_branch_merge_no_promotion_carried_needs_promoting() {
    // The staging case: the Release branch started at an older merge, and the approved merge landed on the Preview branch.
    assert_eq!(stale_reason(facts()), StaleReason::NotPromoted);
    // No start or promotion recorded at all: still not promoted.
    assert_eq!(
        stale_reason(StaleFacts {
            carried_preview_seq: None,
            ..facts()
        }),
        StaleReason::NotPromoted
    );
}

#[test]
fn a_merge_a_promotion_carried_is_older_than_the_candidate() {
    for carried in [7, 9] {
        assert_eq!(
            stale_reason(StaleFacts {
                carried_preview_seq: Some(carried),
                ..facts()
            }),
            StaleReason::NewerBuild
        );
    }
    // On the Release branch itself (its start, or before it was separate): a newer build is there.
    assert_eq!(
        stale_reason(StaleFacts {
            on_release_branch: true,
            ..facts()
        }),
        StaleReason::NewerBuild
    );
}

#[test]
fn same_branch_rooms_and_commits_no_merge_names_are_newer_build() {
    assert_eq!(
        stale_reason(StaleFacts {
            separate_release_branch: false,
            ..facts()
        }),
        StaleReason::NewerBuild
    );
    assert_eq!(
        stale_reason(StaleFacts {
            asked_preview_seq: None,
            ..facts()
        }),
        StaleReason::NewerBuild
    );
}

#[test]
fn no_head_the_room_can_be_sure_of_is_said_first() {
    assert_eq!(
        stale_reason(StaleFacts {
            head_known: false,
            separate_release_branch: false,
            ..facts()
        }),
        StaleReason::HeadUnknown
    );
    assert_eq!(
        stale_reason(StaleFacts {
            head_known: false,
            ..facts()
        }),
        StaleReason::HeadUnknown
    );
}

#[test]
fn each_reason_has_its_code() {
    let codes: Vec<&str> = [
        StaleReason::NewerBuild,
        StaleReason::NotPromoted,
        StaleReason::HeadUnknown,
    ]
    .into_iter()
    .map(StaleReason::code)
    .collect();
    assert_eq!(codes, ["newer_build", "not_promoted", "head_unknown"]);
}
