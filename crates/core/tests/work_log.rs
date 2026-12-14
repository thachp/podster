#![allow(clippy::unwrap_used, clippy::indexing_slicing)]
//! Agent work log (docs/spec/AGENT-WORK-LOG.md, issue 980): the closed fields and their limits, refusal for secrets and
//! hidden characters, the shared secret-shape fixture, when a log may be attached, and draft expiry.
use podster_core::work_log::*;

fn said(items: &[&str]) -> LogBody {
    LogBody {
        reported: Reported {
            instructions: items.iter().map(|s| s.to_string()).collect(),
            ..Reported::default()
        },
        excerpts: vec![],
    }
}

/// The shared fixture: `secret` and `clean` lines, with `\n` for a line break.
fn fixture() -> Vec<(bool, String)> {
    include_str!("secret-shapes.txt")
        .lines()
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .map(|l| {
            let (kind, text) = l.split_once('\t').unwrap();
            assert!(kind == "secret" || kind == "clean", "{l}");
            (kind == "secret", text.replace("\\n", "\n"))
        })
        .collect()
}

#[test]
fn every_fixture_line_is_found_or_not_as_it_says() {
    let cases = fixture();
    assert!(cases.iter().filter(|(s, _)| *s).count() >= 20);
    assert!(cases.iter().filter(|(s, _)| !*s).count() >= 10);
    for (secret, text) in cases {
        assert_eq!(holds_secret(&text), secret, "{text:?}");
        assert_eq!(
            holds_secret(&format!("before {text} after")),
            secret,
            "{text:?} inside words"
        );
    }
}

#[test]
fn a_combining_mark_inside_a_token_doesnt_hide_it() {
    assert!(holds_secret("ghp_0123456789\u{0301}abcdefghijABCDEFGHIJ"));
    assert!(holds_secret("AKIAIOSFODNN7\u{20DD}EXAMPLE"));
    assert!(!holds_secret("caf\u{0065}\u{0301} au lait"));
}

#[test]
fn a_log_holding_a_secret_is_refused_whole_in_any_list_or_excerpt() {
    let mut body = said(&["Kept it short."]);
    body.reported.checked = vec!["Ran it with Bearer abcdefghijklmnopqrstuvwxyz012345".into()];
    assert_eq!(check(&body), Err(WorkLogError::Secret));
    let mut body = said(&["Kept it short."]);
    body.excerpts = vec!["my key is sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv\nuse it".into()];
    assert_eq!(check(&body), Err(WorkLogError::Secret));
}

#[test]
fn a_hidden_or_control_character_is_invalid_and_checked_before_secrets() {
    for c in [
        '\u{200B}',
        '\u{202E}',
        '\u{FEFF}',
        '\u{2066}',
        '\u{0007}',
        '\t',
        '\u{00A0}',
        '\u{2028}',
        '\u{E000}',
        '\u{2800}',
        '\u{200D}',
        '\u{E0041}',
    ] {
        let item = format!("fine{c}text");
        assert_eq!(
            check(&said(&[&item])),
            Err(WorkLogError::InvalidArgument("instructions")),
            "U+{:04X}",
            c as u32
        );
    }
    // A zero-width space can't split a token past the check: the item is refused before secrets are looked for.
    assert_eq!(
        check(&said(&["ghp_0123456789\u{200B}abcdefghijABCDEFGHIJ"])),
        Err(WorkLogError::InvalidArgument("instructions"))
    );
    // An item is one line; an excerpt may have line breaks, but nothing else hidden.
    assert_eq!(
        check(&said(&["two\nlines"])),
        Err(WorkLogError::InvalidArgument("instructions"))
    );
    let mut body = said(&["ok"]);
    body.excerpts = vec!["line one\nline two".into()];
    assert!(check(&body).is_ok());
    body.excerpts = vec!["line\u{200B}one".into()];
    assert_eq!(check(&body), Err(WorkLogError::InvalidArgument("excerpts")));
    // Combining marks are text.
    assert!(check(&said(&["Nghi\u{0303}a la\u{0300} ti\u{0301}nh"])).is_ok());
}

#[test]
fn fields_are_closed_and_limited() {
    assert_eq!(
        check(&LogBody::default()),
        Err(WorkLogError::InvalidArgument("work_log"))
    );
    let ten: Vec<String> = (0..MAX_ITEMS).map(|i| format!("item {i}")).collect();
    let mut body = LogBody::default();
    body.reported.choices = ten.clone();
    assert!(check(&body).is_ok());
    body.reported.choices.push("one more".into());
    assert_eq!(check(&body), Err(WorkLogError::InvalidArgument("choices")));
    let long = "é".repeat(MAX_ITEM_CHARS);
    let mut body = LogBody::default();
    body.reported.unverified = vec![long.clone()];
    assert!(
        check(&body).is_ok(),
        "{MAX_ITEM_CHARS} characters, whatever their bytes"
    );
    body.reported.unverified = vec![format!("{long}x")];
    assert_eq!(
        check(&body),
        Err(WorkLogError::InvalidArgument("unverified"))
    );
    body.reported.unverified = vec!["   ".into()];
    assert_eq!(
        check(&body),
        Err(WorkLogError::InvalidArgument("unverified"))
    );
    let mut body = said(&["ok"]);
    body.excerpts = vec!["a".into(); MAX_EXCERPTS + 1];
    assert_eq!(check(&body), Err(WorkLogError::InvalidArgument("excerpts")));
    body.excerpts = vec!["a".repeat(MAX_EXCERPT_BYTES)];
    assert!(check(&body).is_ok());
    body.excerpts = vec!["é".repeat(MAX_EXCERPT_BYTES / 2 + 1)];
    assert_eq!(check(&body), Err(WorkLogError::InvalidArgument("excerpts")));
}

#[test]
fn a_checked_log_is_trimmed() {
    let mut body = said(&["  Read the brief first.  "]);
    body.reported.checked = vec!["\nRan it at phone width ".into()];
    let out = check(&body).unwrap();
    assert_eq!(out.reported.instructions, vec!["Read the brief first."]);
    assert_eq!(out.reported.checked, vec!["Ran it at phone width"]);
}

#[test]
fn one_log_per_submission_only_while_it_is_latest_and_waiting() {
    let open = AttachFacts {
        latest: true,
        awaiting_review: true,
        existing: None,
        has_excerpts: false,
        excerpts_on: false,
        share_without_review: false,
    };
    assert_eq!(decide_attach(open), Ok(WorkLogState::Draft));
    assert_eq!(
        decide_attach(AttachFacts {
            latest: false,
            ..open
        }),
        Err(WorkLogError::Closed)
    );
    assert_eq!(
        decide_attach(AttachFacts {
            awaiting_review: false,
            ..open
        }),
        Err(WorkLogError::Closed)
    );
    for state in WorkLogState::ALL {
        assert_eq!(
            decide_attach(AttachFacts {
                existing: Some(state),
                ..open
            }),
            Err(WorkLogError::Exists)
        );
    }
    // Closed wins over an existing log: a reviewed submission says so either way.
    assert_eq!(
        decide_attach(AttachFacts {
            latest: false,
            existing: Some(WorkLogState::Shared),
            ..open
        }),
        Err(WorkLogError::Closed)
    );
    assert_eq!(
        decide_attach(AttachFacts {
            has_excerpts: true,
            ..open
        }),
        Err(WorkLogError::ExcerptsOff)
    );
    assert_eq!(
        decide_attach(AttachFacts {
            has_excerpts: true,
            excerpts_on: true,
            ..open
        }),
        Ok(WorkLogState::Draft)
    );
}

#[test]
fn share_without_review_shares_at_once_but_never_a_log_with_excerpts() {
    let open = AttachFacts {
        latest: true,
        awaiting_review: true,
        existing: None,
        has_excerpts: false,
        excerpts_on: true,
        share_without_review: true,
    };
    assert_eq!(decide_attach(open), Ok(WorkLogState::Shared));
    // Excerpts are always reviewed, whatever the setting.
    assert_eq!(
        decide_attach(AttachFacts {
            has_excerpts: true,
            ..open
        }),
        Ok(WorkLogState::Draft)
    );
    // Off, a log waits for its controller.
    assert_eq!(
        decide_attach(AttachFacts {
            share_without_review: false,
            ..open
        }),
        Ok(WorkLogState::Draft)
    );
    // The setting never opens a closed submission or a second log.
    assert_eq!(
        decide_attach(AttachFacts {
            latest: false,
            ..open
        }),
        Err(WorkLogError::Closed)
    );
    assert_eq!(
        decide_attach(AttachFacts {
            existing: Some(WorkLogState::Omitted),
            ..open
        }),
        Err(WorkLogError::Exists)
    );
}

#[test]
fn settings_are_off_by_default_and_excerpts_are_mcp_only() {
    let off = WorkLogSettings::default();
    assert!(!off.share_without_review && !off.prompt_excerpts);
    let both = WorkLogSettings {
        share_without_review: true,
        prompt_excerpts: true,
    };
    assert_eq!(
        decide_settings(off, both, false),
        Ok(SettingsChange::Changed(both))
    );
    assert_eq!(
        decide_settings(both, both, false),
        Ok(SettingsChange::Unchanged)
    );
    assert_eq!(
        decide_settings(off, off, true),
        Ok(SettingsChange::Unchanged)
    );
    // A Runner-paired agent has neither on (architect 2026-12-14): it never quotes a person, and its sharing follows its
    // owner's review on their machine. Either can be turned off.
    let share_only = WorkLogSettings {
        share_without_review: true,
        prompt_excerpts: false,
    };
    let excerpts_only = WorkLogSettings {
        share_without_review: false,
        prompt_excerpts: true,
    };
    for requested in [both, share_only, excerpts_only] {
        assert_eq!(
            decide_settings(off, requested, true),
            Err(WorkLogError::ExcerptsOff)
        );
        assert_eq!(
            decide_settings(requested, requested, true),
            Err(WorkLogError::ExcerptsOff)
        );
    }
    assert_eq!(
        decide_settings(both, off, true),
        Ok(SettingsChange::Changed(off))
    );
}

#[test]
fn a_controller_only_removes_excerpts() {
    let had = vec![
        "Keep it to one page.".to_string(),
        "No screenshots.".to_string(),
    ];
    assert!(excerpts_only_removed(&had, &had));
    assert!(excerpts_only_removed(&had, &[]));
    assert!(excerpts_only_removed(&had, &had[1..]));
    assert!(excerpts_only_removed(&had, &had[..1]));
    // Changing, adding, repeating or reordering one is writing a person's words.
    assert!(!excerpts_only_removed(
        &had,
        &["Keep it to two pages.".to_string()]
    ));
    assert!(!excerpts_only_removed(&[], &["New.".to_string()]));
    assert!(!excerpts_only_removed(
        &had,
        &[had[0].clone(), had[0].clone()]
    ));
    assert!(!excerpts_only_removed(
        &had,
        &[had[1].clone(), had[0].clone()]
    ));
}

#[test]
fn states_and_sources_round_trip_and_only_draft_and_shared_hold_text() {
    for state in WorkLogState::ALL {
        assert_eq!(WorkLogState::from_name(state.name()), Some(state));
    }
    let holding: Vec<_> = WorkLogState::ALL
        .into_iter()
        .filter(|s| s.holds_content())
        .map(WorkLogState::name)
        .collect();
    assert_eq!(holding, ["draft", "shared"]);
    for source in WorkLogSource::ALL {
        assert_eq!(WorkLogSource::from_name(source.name()), Some(source));
    }
    assert_eq!(WorkLogState::from_name("published"), None);
}

#[test]
fn a_draft_expires_after_seven_days() {
    let at = 1_796_385_600_000;
    assert!(!draft_expired(at, at + DRAFT_TTL_MS - 1));
    assert!(draft_expired(at, at + DRAFT_TTL_MS));
    assert!(
        !draft_expired(at, at - 5),
        "a clock behind the attach time never expires one"
    );
}

#[test]
fn the_sweep_is_due_when_the_oldest_draft_ends_its_week_and_backs_off_after_failures() {
    let at = 1_796_385_600_000;
    assert_eq!(sweep_due(None, at, 0), None, "no draft, no sweep");
    assert_eq!(sweep_due(None, at, 3), None);
    assert_eq!(sweep_due(Some(at), at, 0), Some(at + DRAFT_TTL_MS));
    let late = at + DRAFT_TTL_MS + 60_000;
    assert_eq!(
        sweep_due(Some(at), late, 0),
        Some(late),
        "an overdue sweep is due now"
    );
    assert_eq!(sweep_due(Some(at), late, 1), Some(late + 2_000));
    assert_eq!(sweep_due(Some(at), late, 2), Some(late + 4_000));
    assert_eq!(
        sweep_due(Some(at), late, 40),
        Some(late + SWEEP_BACKOFF_MAX_MS),
        "the backoff stops at five minutes"
    );
    assert_eq!(
        sweep_due(Some(at), at, 5),
        Some(at + DRAFT_TTL_MS),
        "a backoff never brings a sweep earlier than the week"
    );
}

#[test]
fn a_token_hidden_by_a_spacing_mark_fullwidth_letters_or_a_look_alike_is_still_refused() {
    for text in [
        "ghp_0123456789\u{0903}abcdefghijABCDEFGHIJ",
        "\u{FF53}\u{FF4B}-ant-api03-AbCdEfGhIjKlMnOpQrStUv",
        "p\u{0430}ssword: hunter2hunter2",
    ] {
        assert!(holds_secret(text), "{text:?}");
        assert_eq!(check(&said(&[text])), Err(WorkLogError::Secret), "{text:?}");
    }
    // The table pairs each look-alike with one Latin letter.
    assert_eq!(CONFUSABLES.chars().count() % 2, 0);
    assert!(CONFUSABLES
        .chars()
        .skip(1)
        .step_by(2)
        .all(|c| c.is_ascii_alphabetic()));
    assert_eq!(
        fold_for_secrets("\u{0440}\u{0430}ss\u{FF57}\u{0301}ord")
            .into_iter()
            .collect::<String>(),
        "password"
    );
}

#[test]
fn only_a_full_commit_id_is_copied() {
    let sha = "ab".repeat(20);
    assert_eq!(recorded_commit(Some(&sha)), Some(sha.as_str()));
    assert_eq!(
        recorded_commit(Some(&"0".repeat(64))),
        Some("0".repeat(64).as_str())
    );
    for bad in [
        "ABCD".repeat(10),
        "ab".repeat(19),
        "g".repeat(40),
        "a".repeat(65),
        String::new(),
    ] {
        assert_eq!(recorded_commit(Some(&bad)), None, "{bad}");
    }
    assert_eq!(recorded_commit(None), None);
}

fn moving(state: WorkLogState) -> MoveFacts {
    MoveFacts {
        state,
        version: 2,
        asked_version: 2,
        open: true,
        expired: false,
    }
}

#[test]
fn a_draft_is_edited_shared_or_omitted_only_while_open_and_fresh() {
    use WorkLogMove::*;
    for (mv, to) in [
        (Edit, WorkLogState::Draft),
        (Share, WorkLogState::Shared),
        (Omit, WorkLogState::Omitted),
    ] {
        assert_eq!(decide_move(mv, moving(WorkLogState::Draft)), Ok(to));
        assert_eq!(
            decide_move(
                mv,
                MoveFacts {
                    open: false,
                    ..moving(WorkLogState::Draft)
                }
            ),
            Err(WorkLogError::Closed)
        );
        assert_eq!(
            decide_move(
                mv,
                MoveFacts {
                    expired: true,
                    ..moving(WorkLogState::Draft)
                }
            ),
            Err(WorkLogError::Closed)
        );
        for state in [
            WorkLogState::Shared,
            WorkLogState::Omitted,
            WorkLogState::Withdrawn,
            WorkLogState::Removed,
        ] {
            assert_eq!(
                decide_move(mv, moving(state)),
                Err(WorkLogError::InvalidTransition),
                "{mv:?} from {state:?}"
            );
        }
        assert_eq!(
            decide_move(
                mv,
                MoveFacts {
                    asked_version: 1,
                    ..moving(WorkLogState::Draft)
                }
            ),
            Err(WorkLogError::VersionConflict)
        );
    }
}

#[test]
fn a_shared_log_is_immutable_and_only_withdrawn_or_removed_at_any_time() {
    use WorkLogMove::*;
    for (mv, to) in [
        (Withdraw, WorkLogState::Withdrawn),
        (Remove, WorkLogState::Removed),
    ] {
        // At any time: after review too.
        assert_eq!(
            decide_move(
                mv,
                MoveFacts {
                    open: false,
                    expired: true,
                    ..moving(WorkLogState::Shared)
                }
            ),
            Ok(to)
        );
        for state in [
            WorkLogState::Draft,
            WorkLogState::Omitted,
            WorkLogState::Withdrawn,
            WorkLogState::Removed,
        ] {
            assert_eq!(
                decide_move(mv, moving(state)),
                Err(WorkLogError::InvalidTransition),
                "{mv:?} from {state:?}"
            );
        }
        assert_eq!(
            decide_move(
                mv,
                MoveFacts {
                    asked_version: 3,
                    ..moving(WorkLogState::Shared)
                }
            ),
            Err(WorkLogError::VersionConflict)
        );
    }
    assert_eq!(
        decide_move(Edit, moving(WorkLogState::Shared)),
        Err(WorkLogError::InvalidTransition)
    );
    // Every ending move lands in a state that holds no text.
    for mv in [Omit, Withdraw, Remove] {
        assert!(!mv.to().holds_content());
    }
}

fn lists(instructions: &[&str], checked: &[&str]) -> Reported {
    Reported {
        instructions: instructions.iter().map(|s| s.to_string()).collect(),
        checked: checked.iter().map(|s| s.to_string()).collect(),
        ..Reported::default()
    }
}

#[test]
fn an_edit_marks_only_the_changed_items() {
    let agent = lists(&["a", "b", "c"], &["x"]);
    let marks = EditMarks::none_for(&agent);
    assert!(!marks.any());
    let edited = lists(&["a", "B", "c"], &["x"]);
    let after = edit_marks(&agent, &marks, &edited);
    assert_eq!(after.instructions, vec![false, true, false]);
    assert_eq!(after.checked, vec![false]);
    assert!(after.any());
}

#[test]
fn removing_or_reordering_items_marks_nothing_and_keeps_marks() {
    let agent = lists(&["a", "b", "c"], &[]);
    let once = edit_marks(
        &agent,
        &EditMarks::none_for(&agent),
        &lists(&["a", "B", "c"], &[]),
    );
    // Remove "a": "B" keeps its mark, "c" stays unmarked.
    let twice = edit_marks(
        &lists(&["a", "B", "c"], &[]),
        &once,
        &lists(&["B", "c"], &[]),
    );
    assert_eq!(twice.instructions, vec![true, false]);
    // Reorder: marks follow their items.
    let thrice = edit_marks(&lists(&["B", "c"], &[]), &twice, &lists(&["c", "B"], &[]));
    assert_eq!(thrice.instructions, vec![false, true]);
}

#[test]
fn duplicate_items_are_claimed_once_and_missing_marks_read_unmarked() {
    let before = lists(&["same", "same"], &[]);
    let marks = EditMarks {
        instructions: vec![true],
        ..EditMarks::default()
    };
    let after = edit_marks(&before, &marks, &lists(&["same", "same", "same"], &[]));
    assert_eq!(after.instructions, vec![true, false, true]);
}
