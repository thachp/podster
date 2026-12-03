#![allow(clippy::unwrap_used, clippy::indexing_slicing)]
//! Decisions (docs/spec/DECISIONS.md): field rules, the template split, keys and the status lifecycle.
use podster_core::decisions::*;
use DecisionStatus::*;

fn complete() -> Content {
    Content {
        context: "We need storage.".into(),
        outcome: "D1".into(),
        rationale: "It's on the platform.".into(),
        consequences: "Lock-in.".into(),
        ..Content::default()
    }
}

fn replacement(status: DecisionStatus) -> Option<Replacement> {
    Some(Replacement {
        is_same: false,
        status,
        archived: false,
    })
}

#[test]
fn a_title_is_one_trimmed_line_of_1_to_120_characters() {
    assert_eq!(clean_title("  Use D1  ").unwrap(), "Use D1");
    assert_eq!(clean_title(&"é".repeat(120)).unwrap(), "é".repeat(120));
    for bad in ["", "   ", "a\nb", "a\u{2028}b", "a\u{0}b"] {
        assert_eq!(
            clean_title(bad),
            Err(DecisionError::InvalidArgument("title")),
            "{bad:?}"
        );
    }
    assert!(clean_title(&"a".repeat(121)).is_err());
}

#[test]
fn a_body_is_markdown_of_up_to_16_kib_with_line_breaks_and_tabs() {
    assert_eq!(
        clean_body("  ## Context\n\n- a\t b\r\n  ", "context").unwrap(),
        "## Context\n\n- a\t b"
    );
    assert_eq!(clean_body("", "context").unwrap(), "");
    assert!(clean_body(&"a".repeat(MAX_BODY_BYTES), "context").is_ok());
    assert_eq!(
        clean_body(&"a".repeat(MAX_BODY_BYTES + 1), "outcome"),
        Err(DecisionError::InvalidArgument("outcome"))
    );
    assert_eq!(
        clean_body("a\u{0}b", "rationale"),
        Err(DecisionError::InvalidArgument("rationale"))
    );
}

#[test]
fn deciders_are_short_distinct_labels() {
    let labels = |list: &[&str]| list.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    assert_eq!(
        clean_deciders(&labels(&[" Owner ", "Architect agent"])).unwrap(),
        labels(&["Owner", "Architect agent"])
    );
    assert!(clean_deciders(&[]).unwrap().is_empty());
    for bad in [
        labels(&[""]),
        labels(&["a", "a"]),
        labels(&["a\nb"]),
        vec!["x".repeat(81)],
    ] {
        assert_eq!(
            clean_deciders(&bad),
            Err(DecisionError::InvalidArgument("deciders")),
            "{bad:?}"
        );
    }
    let eleven: Vec<String> = (0..11).map(|i| format!("d{i}")).collect();
    assert!(clean_deciders(&eleven).is_err());
}

#[test]
fn references_are_distinct_https_urls_with_a_host() {
    let ok = vec![
        "https://github.com/o/r/pull/1".to_string(),
        " https://example.com/adr/0001.md ".to_string(),
    ];
    assert_eq!(
        clean_references(&ok).unwrap()[1],
        "https://example.com/adr/0001.md"
    );
    for bad in [
        "http://github.com",
        "https://",
        "https:///x",
        "javascript:alert(1)",
        "https://a b",
        "https://user@host/x",
        "ftp://x",
    ] {
        assert_eq!(
            clean_references(&[bad.to_string()]),
            Err(DecisionError::InvalidArgument("references")),
            "{bad}"
        );
    }
    assert!(clean_references(&["https://a".into(), "https://a".into()]).is_err());
    assert!(clean_references(&[format!("https://a/{}", "x".repeat(500))]).is_err());
    let many: Vec<String> = (0..11).map(|i| format!("https://a/{i}")).collect();
    assert!(clean_references(&many).is_err());
}

#[test]
fn task_links_are_distinct_and_at_most_20() {
    assert!(check_task_links(&["t1".into(), "t2".into()]).is_ok());
    assert!(check_task_links(&["t1".into(), "t1".into()]).is_err());
    assert!(check_task_links(&["".into()]).is_err());
    let many: Vec<String> = (0..21).map(|i| format!("t{i}")).collect();
    assert_eq!(
        check_task_links(&many),
        Err(DecisionError::InvalidArgument("task_ids"))
    );
}

#[test]
fn only_an_adr_holds_drivers_and_considered_options() {
    let full = Content {
        drivers: "Cost".into(),
        options: "D1, Postgres".into(),
        ..complete()
    };
    assert!(check_template(Category::Architecture, &full).is_ok());
    for lean in [Category::Product, Category::Delivery] {
        assert!(check_template(lean, &complete()).is_ok());
        assert_eq!(
            check_template(
                lean,
                &Content {
                    drivers: "x".into(),
                    ..complete()
                }
            ),
            Err(DecisionError::InvalidArgument("drivers"))
        );
        assert_eq!(
            check_template(
                lean,
                &Content {
                    options: "x".into(),
                    ..complete()
                }
            ),
            Err(DecisionError::InvalidArgument("options"))
        );
    }
}

#[test]
fn keys_count_per_category_with_four_digits() {
    assert_eq!(key(Category::Architecture, 1), "ADR-0001");
    assert_eq!(key(Category::Product, 42), "PDR-0042");
    assert_eq!(key(Category::Delivery, 12345), "DDR-12345");
    for c in Category::ALL {
        assert_eq!(Category::from_name(c.name()), Some(c));
    }
    for s in DecisionStatus::ALL {
        assert_eq!(DecisionStatus::from_name(s.name()), Some(s));
    }
    assert_eq!(Category::from_name("ADR"), None);
}

#[test]
fn a_room_holds_at_most_500() {
    assert!(check_room_limit(499).is_ok());
    assert_eq!(check_room_limit(500), Err(DecisionError::LimitExceeded));
}

#[test]
fn content_changes_only_while_proposed_and_at_the_current_version() {
    assert!(check_editable(Proposed).is_ok());
    for s in [Accepted, Rejected, Deprecated, Superseded] {
        assert_eq!(
            check_editable(s),
            Err(DecisionError::InvalidTransition),
            "{s:?}"
        );
    }
    assert!(check_version(3, 3).is_ok());
    assert_eq!(check_version(3, 2), Err(DecisionError::VersionConflict));
}

#[test]
fn the_lifecycle_has_only_its_own_moves() {
    let allowed = [
        (Proposed, Accepted),
        (Proposed, Rejected),
        (Rejected, Proposed),
        (Accepted, Deprecated),
        (Accepted, Superseded),
        (Deprecated, Superseded),
    ];
    for from in DecisionStatus::ALL {
        for to in DecisionStatus::ALL {
            assert_eq!(
                can_move(from, to),
                allowed.contains(&(from, to)),
                "{from:?} -> {to:?}"
            );
            if !allowed.contains(&(from, to)) {
                assert_eq!(
                    decide_status(from, to, &complete(), None),
                    Err(DecisionError::InvalidTransition),
                    "{from:?} -> {to:?}"
                );
            }
        }
    }
    assert!(decide_status(Proposed, Rejected, &Content::default(), None).is_ok());
    assert!(decide_status(Accepted, Deprecated, &Content::default(), None).is_ok());
}

#[test]
fn a_rejected_record_reopens_as_proposed_and_nothing_else_goes_back() {
    // Ruling 12: rejected to proposed is the only move back, and it needs nothing written.
    assert!(decide_status(Rejected, Proposed, &Content::default(), None).is_ok());
    for from in [Accepted, Deprecated, Superseded, Proposed] {
        assert_eq!(
            decide_status(from, Proposed, &complete(), None),
            Err(DecisionError::InvalidTransition),
            "{from:?}"
        );
    }
    assert_eq!(
        decide_status(Rejected, Proposed, &complete(), replacement(Accepted)),
        Err(DecisionError::InvalidArgument("superseded_by"))
    );
    // Reopened, it's editable again and accepted as any proposal is.
    assert!(check_editable(Proposed).is_ok());
    assert_eq!(
        decide_status(Proposed, Accepted, &Content::default(), None),
        Err(DecisionError::Incomplete)
    );
}

#[test]
fn a_new_proposal_needs_its_context() {
    assert!(check_proposal(&complete()).is_ok());
    assert_eq!(
        check_proposal(&Content::default()),
        Err(DecisionError::InvalidArgument("context"))
    );
}

#[test]
fn archiving_is_apart_from_status_and_freezes_the_record() {
    assert!(check_archive_change(false, true).is_ok());
    assert!(check_archive_change(true, false).is_ok());
    assert_eq!(
        check_archive_change(true, true),
        Err(DecisionError::InvalidTransition)
    );
    assert_eq!(
        check_archive_change(false, false),
        Err(DecisionError::InvalidTransition)
    );
    assert!(check_not_archived(false).is_ok());
    assert_eq!(check_not_archived(true), Err(DecisionError::Archived));
    // An archived record can't replace another.
    let archived = Some(Replacement {
        is_same: false,
        status: Accepted,
        archived: true,
    });
    assert_eq!(
        decide_status(Accepted, Superseded, &complete(), archived),
        Err(DecisionError::InvalidReplacement)
    );
}

#[test]
fn accepting_needs_the_outcome_rationale_and_consequences() {
    assert!(decide_status(Proposed, Accepted, &complete(), None).is_ok());
    for missing in [
        Content {
            outcome: String::new(),
            ..complete()
        },
        Content {
            rationale: String::new(),
            ..complete()
        },
        Content {
            consequences: String::new(),
            ..complete()
        },
    ] {
        assert_eq!(
            decide_status(Proposed, Accepted, &missing, None),
            Err(DecisionError::Incomplete)
        );
    }
    // Context isn't required: a choice can be recorded before the write-up.
    assert!(decide_status(
        Proposed,
        Accepted,
        &Content {
            context: String::new(),
            ..complete()
        },
        None
    )
    .is_ok());
}

#[test]
fn superseding_needs_another_accepted_record_and_only_it_names_one() {
    assert!(decide_status(Accepted, Superseded, &complete(), replacement(Accepted)).is_ok());
    assert!(decide_status(Deprecated, Superseded, &complete(), replacement(Accepted)).is_ok());
    assert_eq!(
        decide_status(Accepted, Superseded, &complete(), None),
        Err(DecisionError::InvalidReplacement)
    );
    for status in [Proposed, Rejected, Deprecated, Superseded] {
        assert_eq!(
            decide_status(Accepted, Superseded, &complete(), replacement(status)),
            Err(DecisionError::InvalidReplacement),
            "{status:?}"
        );
    }
    let itself = Some(Replacement {
        is_same: true,
        status: Accepted,
        archived: false,
    });
    assert_eq!(
        decide_status(Accepted, Superseded, &complete(), itself),
        Err(DecisionError::InvalidReplacement)
    );
    assert_eq!(
        decide_status(Proposed, Accepted, &complete(), replacement(Accepted)),
        Err(DecisionError::InvalidArgument("superseded_by"))
    );
}

#[test]
fn a_write_goes_ahead_only_while_decisions_is_on() {
    assert_eq!(check_on(true), Ok(()));
    assert_eq!(check_on(false), Err(DecisionError::Off));
}
