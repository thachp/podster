#![allow(clippy::unwrap_used, clippy::indexing_slicing)]
//! Ideas (docs/spec/IDEAS.md, phase 1): field rules, the status lifecycle, archive and erase, months and submission limits.
use podster_core::ideas::*;
use IdeaStatus::*;

fn idea(status: IdeaStatus) -> IdeaState {
    IdeaState {
        status,
        archived: false,
        erased: false,
    }
}

/// 2026-12-04T12:00:00Z.
const DEC_4: i64 = 1_796_385_600_000;
/// 2026-12-01T00:00:00Z.
const DEC_1: i64 = 1_796_083_200_000;
/// 2027-01-01T00:00:00Z.
const JAN_1: i64 = 1_798_761_600_000;

#[test]
fn a_title_is_one_trimmed_line_of_1_to_120_characters() {
    assert_eq!(clean_title("  Search by name  ").unwrap(), "Search by name");
    assert_eq!(clean_title(&"é".repeat(120)).unwrap(), "é".repeat(120));
    for bad in [
        "".to_string(),
        "   ".into(),
        "a\nb".into(),
        "a\u{2028}b".into(),
        "é".repeat(121),
    ] {
        assert_eq!(clean_title(&bad), Err(IdeaError::InvalidArgument("title")));
    }
}

#[test]
fn a_description_is_required_markdown_of_at_most_8192_bytes() {
    assert_eq!(
        clean_description("  - one\n- two\t\n ").unwrap(),
        "- one\n- two"
    );
    assert_eq!(clean_description(&"a".repeat(8192)).unwrap().len(), 8192);
    for bad in [
        "".to_string(),
        "  \n ".into(),
        "a".repeat(8193),
        "a\u{0}b".into(),
    ] {
        assert_eq!(
            clean_description(&bad),
            Err(IdeaError::InvalidArgument("description"))
        );
    }
}

#[test]
fn a_reason_is_optional_and_one_line_of_at_most_280_characters() {
    assert_eq!(clean_reason("  ").unwrap(), None);
    assert_eq!(
        clean_reason(" Not now ").unwrap(),
        Some("Not now".to_string())
    );
    assert!(clean_reason(&"x".repeat(280)).is_ok());
    assert_eq!(
        clean_reason(&"x".repeat(281)),
        Err(IdeaError::InvalidArgument("reason"))
    );
    assert_eq!(
        clean_reason("a\nb"),
        Err(IdeaError::InvalidArgument("reason"))
    );
}

#[test]
fn the_monthly_limit_is_1_to_20() {
    assert!(check_monthly_limit(1).is_ok());
    assert!(check_monthly_limit(20).is_ok());
    assert!(check_monthly_limit(DEFAULT_MONTHLY_LIMIT).is_ok());
    for bad in [0, 21, -1] {
        assert_eq!(
            check_monthly_limit(bad),
            Err(IdeaError::InvalidArgument("monthly_limit"))
        );
    }
}

#[test]
fn keys_have_at_least_four_digits() {
    assert_eq!(key(1), "IDEA-0001");
    assert_eq!(key(12345), "IDEA-12345");
}

#[test]
fn only_a_new_idea_is_triaged_edited_or_withdrawn() {
    assert_eq!(decide_move(idea(New), IdeaMove::Accept), Ok(Accepted));
    assert_eq!(decide_move(idea(New), IdeaMove::Reject), Ok(Rejected));
    assert_eq!(decide_move(idea(New), IdeaMove::Duplicate), Ok(Duplicate));
    assert_eq!(decide_move(idea(New), IdeaMove::Withdraw), Ok(Withdrawn));
    assert!(check_editable(idea(New)).is_ok());
    for from in [Accepted, Rejected, Duplicate] {
        for step in [
            IdeaMove::Accept,
            IdeaMove::Reject,
            IdeaMove::Duplicate,
            IdeaMove::Withdraw,
        ] {
            assert_eq!(
                decide_move(idea(from), step),
                Err(IdeaError::AlreadyTriaged)
            );
        }
        assert_eq!(check_editable(idea(from)), Err(IdeaError::AlreadyTriaged));
    }
    for step in [IdeaMove::Accept, IdeaMove::Withdraw, IdeaMove::Reopen] {
        assert_eq!(
            decide_move(idea(Withdrawn), step),
            Err(IdeaError::InvalidTransition)
        );
    }
}

#[test]
fn accepted_is_final_and_only_rejected_or_duplicate_reopen() {
    assert_eq!(decide_move(idea(Rejected), IdeaMove::Reopen), Ok(New));
    assert_eq!(decide_move(idea(Duplicate), IdeaMove::Reopen), Ok(New));
    for from in [New, Accepted, Withdrawn] {
        assert_eq!(
            decide_move(idea(from), IdeaMove::Reopen),
            Err(IdeaError::InvalidTransition)
        );
    }
}

#[test]
fn an_archived_or_erased_idea_takes_no_move() {
    let archived = IdeaState {
        archived: true,
        ..idea(Rejected)
    };
    let erased = IdeaState {
        erased: true,
        ..idea(Rejected)
    };
    for state in [archived, erased] {
        assert_eq!(
            decide_move(state, IdeaMove::Reopen),
            Err(IdeaError::InvalidTransition)
        );
        assert_eq!(check_editable(state), Err(IdeaError::InvalidTransition));
    }
}

#[test]
fn a_new_idea_is_never_archived_and_archive_toggles() {
    assert_eq!(
        check_archive_change(idea(New), true),
        Err(IdeaError::InvalidTransition)
    );
    for status in [Accepted, Rejected, Duplicate, Withdrawn] {
        assert!(check_archive_change(idea(status), true).is_ok());
        assert_eq!(
            check_archive_change(idea(status), false),
            Err(IdeaError::InvalidTransition)
        );
        let archived = IdeaState {
            archived: true,
            ..idea(status)
        };
        assert!(check_archive_change(archived, false).is_ok());
        assert_eq!(
            check_archive_change(archived, true),
            Err(IdeaError::InvalidTransition)
        );
    }
}

#[test]
fn erasing_works_once_in_any_state_and_withdraws_a_new_idea() {
    assert_eq!(decide_erase(idea(New)), Ok(Withdrawn));
    for status in [Accepted, Rejected, Duplicate, Withdrawn] {
        assert_eq!(decide_erase(idea(status)), Ok(status));
        let archived = IdeaState {
            archived: true,
            ..idea(status)
        };
        assert_eq!(decide_erase(archived), Ok(status));
    }
    let erased = IdeaState {
        erased: true,
        ..idea(Accepted)
    };
    assert_eq!(decide_erase(erased), Err(IdeaError::InvalidTransition));
}

#[test]
fn a_triager_never_triages_their_own_idea() {
    for archiving in [false, true] {
        assert_eq!(
            check_not_own("per_a", None, "per_a", archiving),
            Err(IdeaError::SelfTriage)
        );
        assert!(check_not_own("per_a", None, "per_b", archiving).is_ok());
        assert!(check_not_own("agt_a", Some("per_c"), "per_b", archiving).is_ok());
    }
    // Issue 952: nor one the triager's own agent sent, except to archive or restore it (PR 973's review).
    assert_eq!(
        check_not_own("agt_a", Some("per_b"), "per_b", false),
        Err(IdeaError::SelfTriage)
    );
    assert!(check_not_own("agt_a", Some("per_b"), "per_b", true).is_ok());
    assert!(IdeaMove::Accept.is_triage() && IdeaMove::Reopen.is_triage());
    assert!(!IdeaMove::Withdraw.is_triage());
}

#[test]
fn versions_must_match() {
    assert!(check_version(3, 3).is_ok());
    assert_eq!(check_version(3, 2), Err(IdeaError::VersionConflict));
}

#[test]
fn months_are_calendar_months_in_utc() {
    assert_eq!(month_start(DEC_4), DEC_1);
    assert_eq!(month_start(DEC_1), DEC_1);
    assert_eq!(month_start(DEC_1 - 1), 1_793_491_200_000); // 2026-11-01
    assert_eq!(next_month_start(DEC_4), JAN_1);
    assert_eq!(next_month_start(JAN_1 - 1), JAN_1);
    assert_eq!(month_start(0), 0);
    // A leap February: 2028-02-29T23:59:59.999Z is still in February, which began 2028-02-01.
    assert_eq!(month_start(1_835_481_599_999), 1_832_976_000_000);
    assert_eq!(next_month_start(1_835_481_599_999), 1_835_481_600_000);
}

fn facts() -> SubmitFacts {
    SubmitFacts {
        on: true,
        blocked: false,
        monthly_limit: 3,
        sent_this_month: 0,
        room_last_hour: 0,
        room_new: 0,
        room_total: 0,
        now: DEC_4,
    }
}

#[test]
fn a_submission_is_refused_off_then_blocked_then_over_the_month_then_full() {
    assert!(check_submit(&facts()).is_ok());
    let all = SubmitFacts {
        on: false,
        blocked: true,
        sent_this_month: 3,
        room_last_hour: 30,
        ..facts()
    };
    assert_eq!(check_submit(&all), Err(IdeaError::Off));
    assert_eq!(
        check_submit(&SubmitFacts { on: true, ..all }),
        Err(IdeaError::Blocked)
    );
    assert_eq!(
        check_submit(&SubmitFacts {
            on: true,
            blocked: false,
            ..all
        }),
        Err(IdeaError::Limit { resets_at: JAN_1 })
    );
    assert_eq!(
        check_submit(&SubmitFacts {
            sent_this_month: 2,
            ..facts()
        }),
        Ok(())
    );
    for full in [
        SubmitFacts {
            room_last_hour: ROOM_HOURLY,
            ..facts()
        },
        SubmitFacts {
            room_new: MAX_NEW,
            ..facts()
        },
        SubmitFacts {
            room_total: MAX_IDEAS,
            ..facts()
        },
    ] {
        assert_eq!(check_submit(&full), Err(IdeaError::Full));
    }
}

#[test]
fn remaining_never_goes_below_zero() {
    assert_eq!(remaining(3, 1), 2);
    assert_eq!(remaining(3, 5), 0);
}

#[test]
fn statuses_round_trip_by_name() {
    for status in IdeaStatus::ALL {
        assert_eq!(IdeaStatus::from_name(status.name()), Some(status));
    }
    assert_eq!(IdeaStatus::from_name("under_review"), None);
}

#[test]
fn an_idea_carries_at_most_three_files_of_100_mb_together() {
    assert_eq!(check_attachment(0, 0, 1), Ok(()));
    assert_eq!(check_attachment(2, 10, MAX_ATTACHMENT_BYTES - 10), Ok(()));
    assert_eq!(check_attachment(3, 0, 1), Err(IdeaError::AttachmentsFull));
    assert_eq!(
        check_attachment(1, MAX_ATTACHMENT_BYTES - 10, 11),
        Err(IdeaError::AttachmentsFull)
    );
    assert_eq!(
        check_attachment(0, u64::MAX, 1),
        Err(IdeaError::AttachmentsFull)
    );
}

fn agent_facts() -> AgentSubmitFacts {
    AgentSubmitFacts {
        on: true,
        agents_on: true,
        sent_this_month: 0,
        agents_last_hour: 0,
        agents_new: 0,
        room_last_hour: 0,
        room_new: 0,
        room_total: 0,
        now: DEC_4,
    }
}

#[test]
fn an_agent_sends_only_while_ideas_and_the_agent_switch_are_both_on() {
    assert_eq!(check_agent_submit(&agent_facts()), Ok(()));
    let off = AgentSubmitFacts {
        on: false,
        ..agent_facts()
    };
    assert_eq!(check_agent_submit(&off), Err(IdeaError::Off));
    // Ideas off wins over the agent switch: the agent switch counts only while Ideas is on.
    let both_off = AgentSubmitFacts {
        on: false,
        agents_on: false,
        ..agent_facts()
    };
    assert_eq!(check_agent_submit(&both_off), Err(IdeaError::Off));
    let agents_off = AgentSubmitFacts {
        agents_on: false,
        ..agent_facts()
    };
    assert_eq!(check_agent_submit(&agents_off), Err(IdeaError::AgentsOff));
}

#[test]
fn an_agents_month_is_its_own_fixed_allowance() {
    let at = |sent| AgentSubmitFacts {
        sent_this_month: sent,
        ..agent_facts()
    };
    assert_eq!(check_agent_submit(&at(AGENT_MONTHLY_LIMIT - 1)), Ok(()));
    assert_eq!(
        check_agent_submit(&at(AGENT_MONTHLY_LIMIT)),
        Err(IdeaError::Limit { resets_at: JAN_1 })
    );
    assert_eq!(agent_remaining(0), AGENT_MONTHLY_LIMIT);
    assert_eq!(agent_remaining(AGENT_MONTHLY_LIMIT + 4), 0);
}

#[test]
fn agents_take_a_smaller_share_of_what_the_room_takes() {
    const _: () = assert!(AGENT_ROOM_HOURLY < ROOM_HOURLY && AGENT_MAX_NEW < MAX_NEW);
    for full in [
        AgentSubmitFacts {
            agents_last_hour: AGENT_ROOM_HOURLY,
            ..agent_facts()
        },
        AgentSubmitFacts {
            agents_new: AGENT_MAX_NEW,
            ..agent_facts()
        },
        AgentSubmitFacts {
            room_last_hour: ROOM_HOURLY,
            ..agent_facts()
        },
        AgentSubmitFacts {
            room_new: MAX_NEW,
            ..agent_facts()
        },
        AgentSubmitFacts {
            room_total: MAX_IDEAS,
            ..agent_facts()
        },
    ] {
        assert_eq!(check_agent_submit(&full), Err(IdeaError::Full));
    }
}

#[test]
fn only_a_persons_idea_may_carry_a_reward() {
    assert!(reward_eligible(false));
}

#[test]
fn an_agents_idea_is_never_eligible_for_a_reward() {
    // Pinned (issue 952; rulings 44 and 51): the rewards slices rely on this being false for every agent idea.
    assert!(!reward_eligible(true));
}
