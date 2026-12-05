//! Asking for a release of a task's merged commit (M6 step 6, `requestRelease`): what the room decides once policy has
//! said who may ask. Pure: every fact is passed in.

use podster_core::release::{
    CommitRecord, CommitRefusal, ReleaseCapRefusal, ReleaseState, ENVIRONMENT,
    MAX_RELEASES_PER_ROOM_PER_DAY, RELEASE_WINDOW_MS,
};
use podster_core::release_candidate::{current_candidate, Candidate, StaleCandidate};
use podster_core::release_request::{
    pending_for_commit, request_release, ReleaseRequest, RequestRefusal,
};

const SHA: &str = "ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12";
const OTHER_SHA: &str = "cd34cd34cd34cd34cd34cd34cd34cd34cd34cd34";
const REPO: i64 = 4242;
const NOW: i64 = 1_800_000_000_000;

fn record(sha: &str) -> CommitRecord<'_> {
    CommitRecord {
        sha,
        provider_repo_id: REPO,
        merged_by_podster: true,
        confirmed_on_default_branch: true,
        task_completed: true,
    }
}

fn open<'a>(commit: Option<&'a CommitRecord<'a>>, asked_at: &'a [i64]) -> ReleaseRequest<'a> {
    ReleaseRequest {
        no_code_task: false,
        merge_pending: false,
        asked_sha: SHA,
        environment: ENVIRONMENT,
        commit,
        candidate: Candidate::Head(Some(SHA)),
        room_repo_id: REPO,
        reviewer_rule_holds: true,
        app_held: false,
        pending_for_commit: false,
        asked_at,
        now: NOW,
    }
}

#[test]
fn a_reviewed_merged_commit_of_a_completed_task_may_be_asked_for() {
    let commit = record(SHA);
    assert_eq!(request_release(&open(Some(&commit), &[])), Ok(()));
}

#[test]
fn a_no_code_task_is_never_released_even_with_a_releasable_commit() {
    let commit = record(SHA);
    let request = ReleaseRequest {
        no_code_task: true,
        ..open(Some(&commit), &[])
    };
    assert_eq!(request_release(&request), Err(RequestRefusal::NoCodeTask));
}

#[test]
fn only_the_commit_podsters_merge_confirmed_for_the_task_is_releasable() {
    let fine = record(SHA);
    let cases = [
        (
            "no merge on record",
            ReleaseRequest {
                commit: None,
                ..open(None, &[])
            },
        ),
        (
            "another sha than the merge's",
            ReleaseRequest {
                asked_sha: OTHER_SHA,
                ..open(Some(&fine), &[])
            },
        ),
        (
            "another repository than the room's",
            ReleaseRequest {
                room_repo_id: REPO + 1,
                ..open(Some(&fine), &[])
            },
        ),
    ];
    for (why, request) in cases {
        assert_eq!(
            request_release(&request),
            Err(RequestRefusal::Commit(CommitRefusal::NotReleasable)),
            "{why}"
        );
    }
    for (why, commit) in [
        (
            "merged by hand",
            CommitRecord {
                merged_by_podster: false,
                ..record(SHA)
            },
        ),
        (
            "not confirmed on the default branch",
            CommitRecord {
                confirmed_on_default_branch: false,
                ..record(SHA)
            },
        ),
        (
            "the task isn't completed",
            CommitRecord {
                task_completed: false,
                ..record(SHA)
            },
        ),
    ] {
        assert_eq!(
            request_release(&open(Some(&commit), &[])),
            Err(RequestRefusal::Commit(CommitRefusal::NotReleasable)),
            "{why}"
        );
    }
}

// Issue 835: Spanish merges as S, then Khmer as K, whose history holds S. Only K, the Release branch's head as the room
// recorded it, may be asked for. Releasing S would drop Khmer for customers, or omit it silently.
#[test]
fn only_the_release_branchs_head_may_be_asked_for() {
    let spanish = record(OTHER_SHA);
    let khmer = record(SHA);
    let head_is_khmer = Candidate::Head(Some(SHA));
    assert_eq!(
        request_release(&ReleaseRequest {
            asked_sha: OTHER_SHA,
            candidate: head_is_khmer,
            ..open(Some(&spanish), &[])
        }),
        Err(RequestRefusal::Stale)
    );
    assert_eq!(
        request_release(&ReleaseRequest {
            candidate: head_is_khmer,
            ..open(Some(&khmer), &[])
        }),
        Ok(())
    );
    // A room with no recorded head makes no commit current.
    assert_eq!(
        request_release(&ReleaseRequest {
            candidate: Candidate::Head(None),
            ..open(Some(&khmer), &[])
        }),
        Err(RequestRefusal::Stale)
    );
    // A rollback goes back on purpose, and isn't held to the head.
    assert_eq!(
        request_release(&ReleaseRequest {
            asked_sha: OTHER_SHA,
            candidate: Candidate::Exempt,
            ..open(Some(&spanish), &[])
        }),
        Ok(())
    );
}

#[test]
fn the_candidate_is_matched_exactly() {
    assert_eq!(current_candidate(SHA, Candidate::Head(Some(SHA))), Ok(()));
    for (why, asked, head) in [
        ("a prefix", &SHA[..12], Some(SHA)),
        (
            "another case",
            "AB12AB12AB12AB12AB12AB12AB12AB12AB12AB12",
            Some(SHA),
        ),
        ("an empty head", "", Some("")),
        ("no head", SHA, None),
    ] {
        assert_eq!(
            current_candidate(asked, Candidate::Head(head)),
            Err(StaleCandidate),
            "{why}"
        );
    }
    assert_eq!(StaleCandidate.code(), "release_candidate_stale");
    assert_eq!(current_candidate("", Candidate::Exempt), Ok(()));
}

#[test]
fn there_is_one_environment() {
    let commit = record(SHA);
    let refused = request_release(&ReleaseRequest {
        environment: "staging",
        ..open(Some(&commit), &[])
    });
    assert_eq!(
        refused,
        Err(RequestRefusal::Commit(CommitRefusal::UnknownEnvironment))
    );
    assert_eq!(
        refused.map_err(RequestRefusal::code),
        Err("invalid_argument")
    );
}

#[test]
fn a_task_reviewed_against_the_rooms_rule_now_is_needed() {
    let commit = record(SHA);
    assert_eq!(
        request_release(&ReleaseRequest {
            reviewer_rule_holds: false,
            ..open(Some(&commit), &[])
        }),
        Err(RequestRefusal::ReviewerRuleChanged)
    );
}

#[test]
fn nothing_is_asked_for_while_the_app_is_held_because_nobody_may_release() {
    let commit = record(SHA);
    let refused = request_release(&ReleaseRequest {
        app_held: true,
        ..open(Some(&commit), &[])
    });
    assert_eq!(refused, Err(RequestRefusal::Held));
    assert_eq!(refused.map_err(RequestRefusal::code), Err("no_releaser"));
}

#[test]
fn a_commit_already_waiting_or_on_its_way_is_not_asked_for_twice() {
    let commit = record(SHA);
    let refused = request_release(&ReleaseRequest {
        pending_for_commit: true,
        ..open(Some(&commit), &[])
    });
    assert_eq!(refused, Err(RequestRefusal::Pending));
    assert_eq!(
        refused.map_err(RequestRefusal::code),
        Err("release_pending")
    );
}

#[test]
fn which_states_hold_a_commit_pending() {
    for state in ReleaseState::ALL {
        let pending = matches!(
            state,
            ReleaseState::AwaitingApproval
                | ReleaseState::Queued
                | ReleaseState::Uploading
                | ReleaseState::Uncertain
        );
        assert_eq!(pending_for_commit(state), pending, "{}", state.name());
    }
}

#[test]
fn twenty_asks_in_a_rolling_day_and_no_more_to_the_millisecond() {
    let commit = record(SHA);
    let max = MAX_RELEASES_PER_ROOM_PER_DAY;
    // The oldest of twenty asks was exactly a day ago less a millisecond: it still counts, so the twenty-first waits.
    let recent: Vec<i64> = std::iter::repeat_n(NOW - 1, max - 1).collect();
    let mut asked: Vec<i64> = vec![NOW - RELEASE_WINDOW_MS + 1];
    asked.extend(&recent);
    let refused = request_release(&open(Some(&commit), &asked));
    assert_eq!(
        refused,
        Err(RequestRefusal::Limit(ReleaseCapRefusal::DailyLimit))
    );
    assert_eq!(refused.map_err(RequestRefusal::code), Err("release_limit"));
    // A millisecond older it is a day old, and no longer counts.
    let mut older: Vec<i64> = vec![NOW - RELEASE_WINDOW_MS];
    older.extend(&recent);
    assert_eq!(request_release(&open(Some(&commit), &older)), Ok(()));
    // The same, seen a millisecond later by the clock.
    assert_eq!(
        request_release(&ReleaseRequest {
            now: NOW + 1,
            ..open(Some(&commit), &asked)
        }),
        Ok(())
    );
    // Nineteen asks leave room for one more.
    assert_eq!(request_release(&open(Some(&commit), &recent)), Ok(()));
}

#[test]
fn the_first_fact_that_fails_is_the_answer_in_order() {
    // A no-code task, then environment and commit, then the candidate, then the reviewer rule, then the hold, then a pending
    // ask, then the cap.
    let fine = record(SHA);
    let full: Vec<i64> = vec![NOW; MAX_RELEASES_PER_ROOM_PER_DAY];
    let no_code = ReleaseRequest {
        no_code_task: true,
        environment: "preview",
        commit: None,
        reviewer_rule_holds: false,
        app_held: true,
        pending_for_commit: true,
        ..open(None, &full)
    };
    assert_eq!(request_release(&no_code), Err(RequestRefusal::NoCodeTask));
    // A merge not yet confirmed comes next, before the commit (issue 951).
    let pending_merge = ReleaseRequest {
        no_code_task: false,
        merge_pending: true,
        ..no_code
    };
    assert_eq!(
        request_release(&pending_merge),
        Err(RequestRefusal::MergePending)
    );
    let everything_wrong = ReleaseRequest {
        environment: "preview",
        commit: None,
        candidate: Candidate::Head(Some(OTHER_SHA)),
        reviewer_rule_holds: false,
        app_held: true,
        pending_for_commit: true,
        ..open(None, &full)
    };
    assert_eq!(
        request_release(&everything_wrong),
        Err(RequestRefusal::Commit(CommitRefusal::UnknownEnvironment))
    );
    let steps = [
        RequestRefusal::Commit(CommitRefusal::NotReleasable),
        RequestRefusal::Stale,
        RequestRefusal::ReviewerRuleChanged,
        RequestRefusal::Held,
        RequestRefusal::Pending,
        RequestRefusal::Limit(ReleaseCapRefusal::DailyLimit),
    ];
    let mut request = ReleaseRequest {
        environment: ENVIRONMENT,
        ..everything_wrong
    };
    for expected in steps {
        assert_eq!(request_release(&request), Err(expected));
        match expected {
            RequestRefusal::Commit(_) => request.commit = Some(&fine),
            RequestRefusal::Stale => request.candidate = Candidate::Head(Some(SHA)),
            RequestRefusal::ReviewerRuleChanged => request.reviewer_rule_holds = true,
            RequestRefusal::Held => request.app_held = false,
            RequestRefusal::Pending => request.pending_for_commit = false,
            RequestRefusal::Limit(_) => request.asked_at = &[],
            RequestRefusal::NoCodeTask | RequestRefusal::MergePending => {
                unreachable!("not a step here")
            }
        }
    }
    assert_eq!(request_release(&request), Ok(()));
}

#[test]
fn every_refusal_has_its_code() {
    let codes: Vec<&str> = [
        RequestRefusal::NoCodeTask,
        RequestRefusal::MergePending,
        RequestRefusal::Commit(CommitRefusal::NotReleasable),
        RequestRefusal::Commit(CommitRefusal::UnknownEnvironment),
        RequestRefusal::Stale,
        RequestRefusal::ReviewerRuleChanged,
        RequestRefusal::Held,
        RequestRefusal::Pending,
        RequestRefusal::Limit(ReleaseCapRefusal::DailyLimit),
    ]
    .into_iter()
    .map(RequestRefusal::code)
    .collect();
    assert_eq!(
        codes,
        [
            "no_code_task",
            "merge_not_confirmed",
            "commit_not_releasable",
            "invalid_argument",
            "release_candidate_stale",
            "reviewer_rule_changed",
            "no_releaser",
            "release_pending",
            "release_limit"
        ]
    );
}

#[test]
fn a_merge_podster_hasnt_confirmed_is_refused_as_pending_whatever_the_rows_hold() {
    // Issue 951: with "Merge when approved" on, the approval completes the task before the room's job reads the merge
    // back. Until it does, the task's merge commit isn't recorded, and the request says to wait rather than that the
    // commit can never be released.
    let request = ReleaseRequest {
        merge_pending: true,
        commit: None,
        candidate: Candidate::Head(Some(OTHER_SHA)),
        ..open(None, &[])
    };
    assert_eq!(request_release(&request), Err(RequestRefusal::MergePending));
    // Once confirmed, it's the candidate like any merge, and the request goes on to wait for a person's approval.
    let commit = record(SHA);
    assert_eq!(request_release(&open(Some(&commit), &[])), Ok(()));
}

#[test]
fn a_request_starts_awaiting_a_persons_approval_and_nothing_else() {
    assert_eq!(
        podster_core::release_request::REQUESTED_STATE,
        ReleaseState::AwaitingApproval
    );
}

// The review of PR 880: a confirmed merge records a head only when the room is sure of the branch's order.
#[test]
fn a_merge_records_a_head_only_when_its_order_is_certain() {
    use podster_core::release_candidate::{merge_move, ConfirmedMerge, MergeMove};
    let clean = ConfirmedMerge {
        merge_sha: Some(SHA),
        from_outcome_unknown: false,
        called_at: Some(5),
        other_move_since_call: false,
    };
    assert_eq!(merge_move(clean), MergeMove::Head(SHA));
    for (why, merge) in [
        (
            "no merge commit named",
            ConfirmedMerge {
                merge_sha: None,
                ..clean
            },
        ),
        (
            "an empty merge commit",
            ConfirmedMerge {
                merge_sha: Some(""),
                ..clean
            },
        ),
        (
            "confirmed after its outcome was unknown",
            ConfirmedMerge {
                from_outcome_unknown: true,
                ..clean
            },
        ),
        (
            "no call on record",
            ConfirmedMerge {
                called_at: None,
                ..clean
            },
        ),
        (
            "another merge landed while it was in flight",
            ConfirmedMerge {
                other_move_since_call: true,
                ..clean
            },
        ),
    ] {
        assert_eq!(merge_move(merge), MergeMove::Ambiguous, "{why}");
    }
}

// Issue 835, slice R3: GitHub's word on the Release branch, decided against the room's rows now.
#[test]
fn github_confirms_the_rows_and_the_live_release_or_nothing_is_released() {
    use podster_core::release_candidate::{
        check_branch, BranchFacts, BranchRefusal, GithubHead, LiveHistory,
    };
    let ok = BranchFacts {
        candidate: Candidate::Head(Some(SHA)),
        read_about: Some(SHA),
        github_head: GithubHead::At(SHA),
        merge_in_flight: false,
        live: LiveHistory::Contains,
    };
    assert_eq!(check_branch(SHA, ok), Ok(()));
    assert_eq!(
        check_branch(
            SHA,
            BranchFacts {
                live: LiveHistory::NoLive,
                ..ok
            }
        ),
        Ok(())
    );
    for (why, asked, facts, refusal) in [
        ("an older merge", OTHER_SHA, ok, BranchRefusal::Stale),
        (
            "no recorded head",
            SHA,
            BranchFacts {
                candidate: Candidate::Head(None),
                ..ok
            },
            BranchRefusal::Stale,
        ),
        (
            "read about another head",
            SHA,
            BranchFacts {
                read_about: Some(OTHER_SHA),
                ..ok
            },
            BranchRefusal::Unverified,
        ),
        (
            "nothing read",
            SHA,
            BranchFacts {
                read_about: None,
                ..ok
            },
            BranchRefusal::Unverified,
        ),
        (
            "GitHub unread",
            SHA,
            BranchFacts {
                github_head: GithubHead::Unread,
                ..ok
            },
            BranchRefusal::Unverified,
        ),
        (
            "GitHub elsewhere",
            SHA,
            BranchFacts {
                github_head: GithubHead::At(OTHER_SHA),
                ..ok
            },
            BranchRefusal::Unexpected,
        ),
        (
            "the branch gone",
            SHA,
            BranchFacts {
                github_head: GithubHead::Missing,
                ..ok
            },
            BranchRefusal::Unexpected,
        ),
        (
            "GitHub elsewhere while a merge is in flight",
            SHA,
            BranchFacts {
                github_head: GithubHead::At(OTHER_SHA),
                merge_in_flight: true,
                ..ok
            },
            BranchRefusal::Unverified,
        ),
        (
            "the live release left out",
            SHA,
            BranchFacts {
                live: LiveHistory::Lacks,
                ..ok
            },
            BranchRefusal::WouldDiscardLive,
        ),
        (
            "the live release not known",
            SHA,
            BranchFacts {
                live: LiveHistory::Unknown,
                ..ok
            },
            BranchRefusal::Unverified,
        ),
    ] {
        assert_eq!(check_branch(asked, facts), Err(refusal), "{why}");
    }
    // A rollback is exempt from all of it, whatever GitHub says.
    assert_eq!(
        check_branch(
            OTHER_SHA,
            BranchFacts {
                candidate: Candidate::Exempt,
                github_head: GithubHead::Unread,
                live: LiveHistory::Lacks,
                ..ok
            }
        ),
        Ok(())
    );
    assert_eq!(
        [
            BranchRefusal::Stale,
            BranchRefusal::Unverified,
            BranchRefusal::Unexpected,
            BranchRefusal::WouldDiscardLive
        ]
        .map(BranchRefusal::code),
        [
            "release_candidate_stale",
            "release_branch_unverified",
            "release_branch_unexpected",
            "release_would_discard_live"
        ]
    );
}

#[test]
fn a_compare_says_whether_the_candidate_holds_the_live_release() {
    use podster_core::release_candidate::LiveHistory;
    for (status, history) in [
        (Some("ahead"), LiveHistory::Contains),
        (Some("identical"), LiveHistory::Contains),
        (Some("behind"), LiveHistory::Lacks),
        (Some("diverged"), LiveHistory::Lacks),
        (Some("sideways"), LiveHistory::Unknown),
        (None, LiveHistory::Unknown),
    ] {
        assert_eq!(LiveHistory::from_compare(status), history, "{status:?}");
    }
    assert_eq!(LiveHistory::Contains.stored(), Some(1));
    assert_eq!(LiveHistory::Lacks.stored(), Some(0));
    assert_eq!(LiveHistory::NoLive.stored(), None);
    assert_eq!(LiveHistory::from_stored(Some(1)), LiveHistory::Contains);
    assert_eq!(LiveHistory::from_stored(Some(0)), LiveHistory::Lacks);
    assert_eq!(LiveHistory::from_stored(Some(2)), LiveHistory::Unknown);
    assert_eq!(LiveHistory::from_stored(None), LiveHistory::Unknown);
}
