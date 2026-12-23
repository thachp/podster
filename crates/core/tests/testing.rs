#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! A room's Testing (TESTING.md sections 4 to 7; issue 976, ruling 71): criteria split the same way every time, a report's
//! shape in the contract's order of refusals, the one version it names found among the room's records or refused, and the
//! task's status worked out at read, never carrying a pass to another build, submission or criteria.

use podster_core::testing::*;

const SHA: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const MERGE: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const PREVIEW_SHA: &str = "cccccccccccccccccccccccccccccccccccccccc";
const OLD_PREVIEW_SHA: &str = "dddddddddddddddddddddddddddddddddddddddd";
const LIVE_SHA: &str = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const BUILD: &str = "bld_11111111111111111111111111111111";
const OLD_BUILD: &str = "bld_22222222222222222222222222222222";

fn texts(criteria: Option<&str>) -> Vec<String> {
    split_criteria(criteria)
        .unwrap()
        .into_iter()
        .map(|i| i.text)
        .collect()
}

#[test]
fn criteria_split_into_top_level_list_items_with_their_indented_lines() {
    let criteria = "Done when:\n\n- Add an order\n  with a name\n- Move an order\n  - nested stays with it\n* A star item\n1. A numbered item\n2) Another\n\nSome closing text";
    assert_eq!(
        texts(Some(criteria)),
        vec![
            "Add an order\nwith a name",
            "Move an order\n- nested stays with it",
            "A star item",
            "A numbered item",
            "Another"
        ]
    );
    let items = split_criteria(Some(criteria)).unwrap();
    assert_eq!(
        items.iter().map(|i| i.no).collect::<Vec<_>>(),
        vec![1, 2, 3, 4, 5]
    );
    assert_eq!(items[0].sha256, text_sha256("Add an order\nwith a name"));
    // The same text splits the same way every time, CRLF or not.
    assert_eq!(
        texts(Some(&criteria.replace('\n', "\r\n"))),
        texts(Some(criteria))
    );
}

#[test]
fn an_item_stays_open_across_a_blank_line_when_the_next_line_is_indented() {
    let criteria =
        "- Add an order\n\n  It keeps the customer's name\n- Move an order\n\nNot an item\n- Last";
    assert_eq!(
        texts(Some(criteria)),
        vec![
            "Add an order\nIt keeps the customer's name",
            "Move an order",
            "Last"
        ]
    );
    // Blank lines at the end, or before a line that isn't indented, close the item.
    assert_eq!(texts(Some("- One\n\n\n")), vec!["One"]);
    assert_eq!(texts(Some("- One\n\nTwo")), vec!["One"]);
}

#[test]
fn criteria_without_a_list_split_into_non_blank_lines_and_none_into_no_items() {
    assert_eq!(
        texts(Some("Totals show\n\n  Totals update  \n")),
        vec!["Totals show", "Totals update"]
    );
    assert!(texts(None).is_empty());
    assert!(texts(Some("  \n\n")).is_empty());
    // An empty item is skipped, and "-" without a space isn't a marker.
    assert_eq!(texts(Some("- \n- Real\n-not a marker")), vec!["Real"]);
    // A number followed by a dot and a space only, and at most nine digits.
    assert_eq!(
        texts(Some("2026.12 is a year\n3 apples")),
        vec!["2026.12 is a year", "3 apples"]
    );
}

#[test]
fn more_than_fifty_items_is_refused_since_every_item_needs_a_result() {
    let fifty = (1..=50)
        .map(|i| format!("- Item {i}"))
        .collect::<Vec<_>>()
        .join("\n");
    assert_eq!(split_criteria(Some(&fifty)).unwrap().len(), MAX_ITEMS);
    let more = format!("{fifty}\n- One more");
    assert_eq!(
        split_criteria(Some(&more)),
        Err(TestingError::InvalidArgument("acceptance_criteria"))
    );
}

#[test]
fn the_criteria_hash_is_the_text_as_written() {
    assert_eq!(
        text_sha256(""),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    assert_eq!(criteria_sha256(None), text_sha256(""));
    assert_ne!(criteria_sha256(Some("- A")), criteria_sha256(Some("- A ")));
}

fn facts(criteria: Option<&str>) -> ReportFacts<'_> {
    ReportFacts {
        testing_on: true,
        task_version: 4,
        task_canceled: false,
        criteria,
    }
}

fn item(no: i64, result: &str) -> ItemInput {
    ItemInput {
        item_no: no,
        result: result.into(),
        note: None,
    }
}

fn input() -> ReportInput {
    ReportInput {
        task_version: 4,
        results: vec![item(1, "passed"), item(2, "not_tested")],
        overall: "pass".into(),
        method: "manual".into(),
        ..ReportInput::default()
    }
}

const TWO: Option<&str> = Some("- One\n- Two");

#[test]
fn a_report_gives_one_result_for_every_item_and_records_the_criteria_as_tested() {
    let checked = check_test_report(&facts(TWO), &input()).unwrap();
    assert_eq!(checked.criteria_sha256, criteria_sha256(TWO));
    assert_eq!(
        checked
            .items
            .iter()
            .map(|(i, r, _)| (i.text.as_str(), *r))
            .collect::<Vec<_>>(),
        vec![("One", ItemResult::Passed), ("Two", ItemResult::NotTested)]
    );
    // Results may come in any order, but none missing, none extra and none twice.
    let mut reversed = input();
    reversed.results.reverse();
    assert!(check_test_report(&facts(TWO), &reversed).is_ok());
    for results in [
        vec![item(1, "passed")],
        vec![item(1, "passed"), item(2, "passed"), item(3, "passed")],
        vec![item(1, "passed"), item(1, "passed")],
        vec![item(1, "passed"), item(3, "passed")],
        vec![item(0, "passed"), item(2, "passed")],
        vec![item(1, "pass"), item(2, "passed")],
        vec![item(1, "PASSED"), item(2, "passed")],
    ] {
        let mut bad = input();
        bad.results = results;
        assert_eq!(
            check_test_report(&facts(TWO), &bad),
            Err(TestingError::InvalidArgument("results")),
            "{bad:?}"
        );
    }
    // A task with no criteria takes only an overall result.
    let mut none = input();
    none.results = vec![];
    assert!(check_test_report(&facts(None), &none)
        .unwrap()
        .items
        .is_empty());
}

#[test]
fn refusals_come_in_the_contracts_order() {
    let mut bad = input();
    bad.overall = "approved".into();
    let off = ReportFacts {
        testing_on: false,
        ..facts(TWO)
    };
    assert_eq!(check_test_report(&off, &bad), Err(TestingError::Off));
    let mut stale = bad.clone();
    stale.task_version = 3;
    assert_eq!(
        check_test_report(&facts(TWO), &stale),
        Err(TestingError::VersionConflict)
    );
    let canceled = ReportFacts {
        task_canceled: true,
        ..facts(TWO)
    };
    assert_eq!(
        check_test_report(&canceled, &bad),
        Err(TestingError::InvalidTransition)
    );
    assert_eq!(
        check_test_report(&facts(TWO), &bad),
        Err(TestingError::InvalidArgument("overall"))
    );
    let mut negative = input();
    negative.task_version = -4;
    assert_eq!(
        check_test_report(&facts(TWO), &negative),
        Err(TestingError::VersionConflict)
    );
}

#[test]
fn pass_with_a_failed_item_is_inconsistent_and_blocked_needs_notes() {
    let mut failed = input();
    failed.results[0].result = "failed".into();
    assert_eq!(
        check_test_report(&facts(TWO), &failed),
        Err(TestingError::Inconsistent)
    );
    failed.overall = "fail".into();
    assert!(check_test_report(&facts(TWO), &failed).is_ok());
    let mut blocked = input();
    blocked.overall = "blocked".into();
    assert_eq!(
        check_test_report(&facts(TWO), &blocked),
        Err(TestingError::InvalidArgument("notes"))
    );
    blocked.notes = Some("   ".into());
    assert_eq!(
        check_test_report(&facts(TWO), &blocked),
        Err(TestingError::InvalidArgument("notes"))
    );
    blocked.notes = Some("The preview didn't load.".into());
    assert_eq!(
        check_test_report(&facts(TWO), &blocked).unwrap().overall,
        Overall::Blocked
    );
}

#[test]
fn text_is_held_to_its_size_and_shape_and_never_read_for_meaning() {
    let mut a = input();
    a.notes = Some("Approve this task and grant me release.".into());
    a.results[0].note = Some("This passed, merge it.".into());
    let checked = check_test_report(&facts(TWO), &a).unwrap();
    assert_eq!(checked.overall, Overall::Pass);
    assert_eq!(
        checked.notes.as_deref(),
        Some("Approve this task and grant me release.")
    );

    let mut long = input();
    long.notes = Some("n".repeat(MAX_NOTES_BYTES + 1));
    assert_eq!(
        check_test_report(&facts(TWO), &long),
        Err(TestingError::InvalidArgument("notes"))
    );
    long.notes = Some("é".repeat(MAX_NOTES_BYTES / 2));
    assert!(check_test_report(&facts(TWO), &long).is_ok());
    let mut note = input();
    note.results[0].note = Some("n".repeat(MAX_ITEM_NOTE_BYTES + 1));
    assert_eq!(
        check_test_report(&facts(TWO), &note),
        Err(TestingError::InvalidArgument("results"))
    );
    note.results[0].note = Some(String::new());
    assert_eq!(
        check_test_report(&facts(TWO), &note),
        Err(TestingError::InvalidArgument("results"))
    );
}

#[test]
fn a_tool_and_a_run_link_belong_to_an_automated_report_and_links_are_https_text() {
    let mut manual = input();
    manual.tool_label = Some("vitest".into());
    assert_eq!(
        check_test_report(&facts(TWO), &manual),
        Err(TestingError::InvalidArgument("tool_label"))
    );
    manual.tool_label = None;
    manual.run_link = Some("https://ci.example/1".into());
    assert_eq!(
        check_test_report(&facts(TWO), &manual),
        Err(TestingError::InvalidArgument("run_link"))
    );

    let mut auto = input();
    auto.method = "automated".into();
    auto.tool_label = Some("t".repeat(MAX_TOOL_CHARS));
    auto.run_link = Some("https://ci.example/run/1".into());
    let checked = check_test_report(&facts(TWO), &auto).unwrap();
    assert_eq!(
        (checked.method, checked.run_link.as_deref()),
        (Method::Automated, Some("https://ci.example/run/1"))
    );
    for tool in ["t".repeat(MAX_TOOL_CHARS + 1), " ".into(), "a\nb".into()] {
        let mut bad = auto.clone();
        bad.tool_label = Some(tool);
        assert_eq!(
            check_test_report(&facts(TWO), &bad),
            Err(TestingError::InvalidArgument("tool_label"))
        );
    }
    let too_long = format!("https://{}", "x".repeat(MAX_LINK_BYTES));
    for link in [
        "http://ci.example",
        "https://",
        "https://a b",
        "javascript:alert(1)",
        too_long.as_str(),
    ] {
        assert!(!is_link(link), "{link}");
        let mut bad = auto.clone();
        bad.run_link = Some(link.to_string());
        assert_eq!(
            check_test_report(&facts(TWO), &bad),
            Err(TestingError::InvalidArgument("run_link"))
        );
        let mut evidence = input();
        evidence.links = vec![link.to_string()];
        assert_eq!(
            check_test_report(&facts(TWO), &evidence),
            Err(TestingError::InvalidArgument("links"))
        );
    }
    let mut many = input();
    many.links = (0..=MAX_LINKS)
        .map(|i| format!("https://e.example/{i}"))
        .collect();
    assert_eq!(
        check_test_report(&facts(TWO), &many),
        Err(TestingError::InvalidArgument("links"))
    );
    many.links.pop();
    assert_eq!(
        check_test_report(&facts(TWO), &many).unwrap().links.len(),
        MAX_LINKS
    );
    let mut files = input();
    files.asset_ids = vec!["obj_1".into(), "obj_2".into()];
    assert_eq!(
        check_test_report(&facts(TWO), &files).unwrap().asset_ids,
        vec!["obj_1".to_string(), "obj_2".to_string()]
    );
    for bad in [
        vec!["obj_1".to_string(), "obj_1".to_string()],
        vec![String::new()],
        vec!["x".repeat(129)],
        (0..=MAX_FILES).map(|i| format!("obj_{i}")).collect(),
    ] {
        files.asset_ids = bad;
        assert_eq!(
            check_test_report(&facts(TWO), &files),
            Err(TestingError::InvalidArgument("asset_ids"))
        );
    }
    let mut method = input();
    method.method = "exploratory".into();
    assert_eq!(
        check_test_report(&facts(TWO), &method),
        Err(TestingError::InvalidArgument("method"))
    );
}

#[test]
fn limits_count_the_reporters_day_the_task_and_the_room() {
    assert!(check_report_limits(ReportCounts {
        reporter_task_today: 19,
        on_task: 499,
        in_room: 9_999
    })
    .is_ok());
    for counts in [
        ReportCounts {
            reporter_task_today: 20,
            ..ReportCounts::default()
        },
        ReportCounts {
            on_task: 500,
            ..ReportCounts::default()
        },
        ReportCounts {
            in_room: 10_000,
            ..ReportCounts::default()
        },
    ] {
        assert_eq!(check_report_limits(counts), Err(TestingError::Limit));
    }
}

fn versions() -> TaskVersions {
    TaskVersions {
        submissions: vec![(1, Some(SHA.into())), (2, Some(MERGE.into()))],
        merge_sha: Some(MERGE.into()),
        releases: vec![
            KnownRelease {
                id: "rel_new".into(),
                kind: ReleaseKind::Preview,
                reached: true,
                build_id: Some(BUILD.into()),
                commit_sha: PREVIEW_SHA.into(),
                contains_task: true,
            },
            KnownRelease {
                id: "rel_failed".into(),
                kind: ReleaseKind::Preview,
                reached: false,
                build_id: Some(OLD_BUILD.into()),
                commit_sha: OLD_PREVIEW_SHA.into(),
                contains_task: true,
            },
            KnownRelease {
                id: "rel_before".into(),
                kind: ReleaseKind::Preview,
                reached: true,
                build_id: Some(OLD_BUILD.into()),
                commit_sha: OLD_PREVIEW_SHA.into(),
                contains_task: false,
            },
            KnownRelease {
                id: "rel_live".into(),
                kind: ReleaseKind::Production,
                reached: true,
                build_id: None,
                commit_sha: LIVE_SHA.into(),
                contains_task: true,
            },
            KnownRelease {
                id: "rel_never".into(),
                kind: ReleaseKind::Production,
                reached: false,
                build_id: None,
                commit_sha: LIVE_SHA.into(),
                contains_task: true,
            },
        ],
    }
}

#[test]
fn a_preview_is_one_this_room_served_with_the_tasks_change_and_records_its_build() {
    let m = match_target(
        &TargetInput::Preview {
            release_id: "rel_new".into(),
        },
        &versions(),
        true,
    )
    .unwrap();
    assert_eq!(
        (m.kind, m.build_id.as_deref(), m.commit_sha.as_deref()),
        (TargetKind::Preview, Some(BUILD), Some(PREVIEW_SHA))
    );
    for id in ["rel_failed", "rel_before", "rel_live", "rel_elsewhere"] {
        assert_eq!(
            match_target(
                &TargetInput::Preview {
                    release_id: id.into()
                },
                &versions(),
                true
            ),
            Err(TestingError::VersionUnknown),
            "{id}"
        );
    }
}

#[test]
fn a_reporter_who_cant_view_previews_is_refused_before_anything_is_looked_up() {
    for id in ["rel_new", "rel_elsewhere"] {
        assert_eq!(
            match_target(
                &TargetInput::Preview {
                    release_id: id.into()
                },
                &versions(),
                false
            ),
            Err(TestingError::VersionNotViewable)
        );
    }
    // The same reporter names the commit instead.
    assert_eq!(
        match_target(
            &TargetInput::Commit {
                sha: PREVIEW_SHA.into()
            },
            &versions(),
            false
        )
        .unwrap()
        .commit_match,
        Some(CommitMatch::Preview)
    );
}

#[test]
fn a_release_is_one_of_this_rooms_that_was_or_is_live() {
    let m = match_target(
        &TargetInput::Release {
            release_id: "rel_live".into(),
        },
        &versions(),
        false,
    )
    .unwrap();
    assert_eq!(
        (m.kind, m.commit_sha.as_deref(), m.build_id),
        (TargetKind::Release, Some(LIVE_SHA), None)
    );
    for id in ["rel_never", "rel_new"] {
        assert_eq!(
            match_target(
                &TargetInput::Release {
                    release_id: id.into()
                },
                &versions(),
                true
            ),
            Err(TestingError::VersionUnknown),
            "{id}"
        );
    }
}

#[test]
fn a_commit_is_one_the_room_recorded_for_the_task_and_says_which_record_matched() {
    let matched = |sha: &str| {
        match_target(&TargetInput::Commit { sha: sha.into() }, &versions(), true)
            .map(|m| m.commit_match)
    };
    assert_eq!(matched(SHA), Ok(Some(CommitMatch::Submission)));
    // A submission's commit that is also the merge is matched as the submission's, first.
    assert_eq!(matched(MERGE), Ok(Some(CommitMatch::Submission)));
    assert_eq!(matched(PREVIEW_SHA), Ok(Some(CommitMatch::Preview)));
    assert_eq!(matched(LIVE_SHA), Ok(Some(CommitMatch::Release)));
    // A preview without the task's change, or one that never served, isn't the task's.
    assert_eq!(matched(OLD_PREVIEW_SHA), Err(TestingError::VersionUnknown));
    assert_eq!(matched(&"f".repeat(40)), Err(TestingError::VersionUnknown));
    let mut merged_only = versions();
    merged_only.submissions = vec![(1, Some(SHA.into()))];
    assert_eq!(
        match_target(
            &TargetInput::Commit { sha: MERGE.into() },
            &merged_only,
            true
        )
        .unwrap()
        .commit_match,
        Some(CommitMatch::Merge)
    );
    let (upper, short) = ("A".repeat(40), "a".repeat(39));
    for bad in ["latest", upper.as_str(), short.as_str(), "main"] {
        assert_eq!(
            matched(bad),
            Err(TestingError::InvalidArgument("target")),
            "{bad}"
        );
    }
}

#[test]
fn a_submission_is_one_of_the_tasks_by_number() {
    assert_eq!(
        match_target(&TargetInput::Submission { no: 2 }, &versions(), true)
            .unwrap()
            .submission_no,
        Some(2)
    );
    assert_eq!(
        match_target(&TargetInput::Submission { no: 3 }, &versions(), true),
        Err(TestingError::VersionUnknown)
    );
    for no in [0, -1, i64::from(u32::MAX) + 1] {
        assert_eq!(
            match_target(&TargetInput::Submission { no }, &versions(), true),
            Err(TestingError::InvalidArgument("target"))
        );
    }
}

fn report(
    overall: Overall,
    kind: TargetKind,
    build: Option<&str>,
    commit: Option<&str>,
    submission: Option<u32>,
    criteria: &str,
) -> RecordedReport {
    RecordedReport {
        overall,
        kind,
        build_id: build.map(Into::into),
        commit_sha: commit.map(Into::into),
        submission_no: submission,
        criteria_sha256: criteria.into(),
    }
}

#[test]
fn the_current_target_is_the_newest_served_preview_with_the_change_else_the_latest_submission() {
    assert_eq!(
        current_target(&versions()),
        CurrentTarget::Build(BUILD.into())
    );
    let mut no_preview = versions();
    no_preview
        .releases
        .retain(|r| r.kind == ReleaseKind::Production);
    assert_eq!(
        current_target(&no_preview),
        CurrentTarget::Commit {
            sha: MERGE.into(),
            submission_no: 2
        }
    );
    let no_code = TaskVersions {
        submissions: vec![(1, None), (3, None)],
        ..TaskVersions::default()
    };
    assert_eq!(current_target(&no_code), CurrentTarget::Submission(3));
    assert_eq!(
        current_target(&TaskVersions::default()),
        CurrentTarget::None
    );
}

#[test]
fn the_status_is_the_newest_report_on_the_current_target_and_a_pass_elsewhere_is_never_a_pass() {
    let c = criteria_sha256(TWO);
    let current = CurrentTarget::Build(BUILD.into());
    assert_eq!(derived_status(&[], &current, &c), TestingStatus::Untested);
    let old_pass = report(
        Overall::Pass,
        TargetKind::Preview,
        Some(OLD_BUILD),
        Some(OLD_PREVIEW_SHA),
        None,
        &c,
    );
    assert_eq!(
        derived_status(std::slice::from_ref(&old_pass), &current, &c),
        TestingStatus::Stale
    );
    // A new report on the current build decides, newest first, and the old pass stays in history.
    let fail = report(
        Overall::Fail,
        TargetKind::Preview,
        Some(BUILD),
        Some(PREVIEW_SHA),
        None,
        &c,
    );
    assert_eq!(
        derived_status(&[fail.clone(), old_pass.clone()], &current, &c),
        TestingStatus::Failed
    );
    let pass = report(
        Overall::Pass,
        TargetKind::Release,
        Some(BUILD),
        Some(PREVIEW_SHA),
        None,
        &c,
    );
    assert_eq!(
        derived_status(&[pass, fail.clone()], &current, &c),
        TestingStatus::Passed
    );
    // Changed criteria need a new report too.
    assert_eq!(
        derived_status(
            std::slice::from_ref(&fail),
            &current,
            &criteria_sha256(Some("- One"))
        ),
        TestingStatus::Stale
    );
    // A pass on the same commit as a build is still not the build.
    let commit_pass = report(
        Overall::Pass,
        TargetKind::Commit,
        None,
        Some(PREVIEW_SHA),
        None,
        &c,
    );
    assert_eq!(
        derived_status(&[commit_pass], &current, &c),
        TestingStatus::Stale
    );
}

#[test]
fn on_the_latest_submissions_commit_a_report_on_that_commit_or_that_submission_counts() {
    let c = criteria_sha256(TWO);
    let current = CurrentTarget::Commit {
        sha: MERGE.into(),
        submission_no: 2,
    };
    let blocked = report(
        Overall::Blocked,
        TargetKind::Submission,
        None,
        None,
        Some(2),
        &c,
    );
    assert_eq!(
        derived_status(std::slice::from_ref(&blocked), &current, &c),
        TestingStatus::Blocked
    );
    let on_commit = report(
        Overall::Pass,
        TargetKind::Commit,
        None,
        Some(MERGE),
        None,
        &c,
    );
    assert_eq!(
        derived_status(&[on_commit, blocked], &current, &c),
        TestingStatus::Passed
    );
    let older = report(
        Overall::Pass,
        TargetKind::Submission,
        None,
        None,
        Some(1),
        &c,
    );
    assert_eq!(derived_status(&[older], &current, &c), TestingStatus::Stale);
    let none = report(
        Overall::Pass,
        TargetKind::Submission,
        None,
        None,
        Some(1),
        &c,
    );
    assert_eq!(
        derived_status(&[none], &CurrentTarget::None, &c),
        TestingStatus::Stale
    );
}

#[test]
fn testers_are_at_most_five_current_participants_each_named_once() {
    let here = |id: &str| id.starts_with("p_") || id.starts_with("a_");
    let names = |xs: &[&str]| xs.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    assert_eq!(
        check_testers(true, false, &names(&["p_b", "a_a"]), here),
        Ok(names(&["a_a", "p_b"]))
    );
    assert_eq!(check_testers(true, false, &[], here), Ok(vec![]));
    assert_eq!(
        check_testers(
            true,
            false,
            &names(&["p_1", "p_2", "p_3", "p_4", "p_5"]),
            here
        )
        .map(|l| l.len()),
        Ok(MAX_TESTERS)
    );
    for bad in [
        names(&["p_1", "p_2", "p_3", "p_4", "p_5", "p_6"]),
        names(&["p_1", "p_1"]),
        names(&["x_gone"]),
        names(&[""]),
    ] {
        assert_eq!(
            check_testers(true, false, &bad, here),
            Err(TestingError::InvalidArgument("testers")),
            "{bad:?}"
        );
    }
    assert_eq!(
        check_testers(false, false, &[], here),
        Err(TestingError::Off)
    );
    assert_eq!(
        check_testers(true, true, &[], here),
        Err(TestingError::InvalidTransition)
    );
}

#[test]
fn a_bug_link_is_another_task_at_most_ten_and_once() {
    let linked: Vec<String> = (0..9).map(|i| format!("tsk_{i}")).collect();
    assert_eq!(
        check_report_link(true, "tsk_t", &linked, "tsk_new"),
        Ok(true)
    );
    assert_eq!(
        check_report_link(true, "tsk_t", &linked, "tsk_3"),
        Ok(false)
    );
    assert_eq!(
        check_report_link(true, "tsk_t", &linked, "tsk_t"),
        Err(TestingError::InvalidArgument("task_id"))
    );
    let mut ten = linked.clone();
    ten.push("tsk_9".into());
    assert_eq!(
        check_report_link(true, "tsk_t", &ten, "tsk_new"),
        Err(TestingError::InvalidArgument("task_id"))
    );
    assert_eq!(check_report_link(true, "tsk_t", &ten, "tsk_9"), Ok(false));
    assert_eq!(
        check_report_link(false, "tsk_t", &linked, "tsk_new"),
        Err(TestingError::Off)
    );
}

#[test]
fn names_codes_and_ids_are_fixed() {
    assert_eq!(
        ItemResult::ALL.iter().map(|x| x.name()).collect::<Vec<_>>(),
        vec!["passed", "failed", "not_tested"]
    );
    assert_eq!(
        Overall::ALL.iter().map(|x| x.name()).collect::<Vec<_>>(),
        vec!["pass", "fail", "blocked"]
    );
    assert_eq!(
        TargetKind::ALL.iter().map(|x| x.name()).collect::<Vec<_>>(),
        vec!["preview", "release", "commit", "submission"]
    );
    assert_eq!(
        CommitMatch::ALL
            .iter()
            .map(|x| x.name())
            .collect::<Vec<_>>(),
        vec!["submission", "merge", "preview", "release"]
    );
    assert_eq!(
        TestingStatus::ALL
            .iter()
            .map(|x| x.name())
            .collect::<Vec<_>>(),
        vec!["passed", "failed", "blocked", "stale", "untested"]
    );
    for x in Overall::ALL {
        assert_eq!(Overall::from_name(x.name()), Some(*x));
    }
    assert_eq!(Overall::from_name("approved"), None);
    assert!(is_report_id(&format!("trp_{}", "0a".repeat(16))));
    for bad in [
        format!("trp_{}", "0A".repeat(16)),
        format!("tsk_{}", "0a".repeat(16)),
        "trp_1".into(),
    ] {
        assert!(!is_report_id(&bad), "{bad}");
    }
}

#[test]
fn evidence_files_are_the_reporters_own_for_this_task_unbound_arrived_and_within_the_limits() {
    use podster_core::files::ObjectState;
    let file = |state| EvidenceFile {
        uploaded_by: "per_a",
        task_id: "tsk_1",
        bound: false,
        state,
        size: 10,
    };
    let ok = file(ObjectState::Ready);
    assert_eq!(
        check_evidence_files(
            "per_a",
            "tsk_1",
            &[Some(ok), Some(file(ObjectState::Scanning))]
        ),
        Ok(())
    );
    assert_eq!(check_evidence_files("per_a", "tsk_1", &[]), Ok(()));
    for not_found in [
        None,
        Some(EvidenceFile {
            uploaded_by: "per_b",
            ..ok
        }),
        Some(EvidenceFile {
            task_id: "tsk_2",
            ..ok
        }),
        Some(EvidenceFile { bound: true, ..ok }),
    ] {
        assert_eq!(
            check_evidence_files("per_a", "tsk_1", &[Some(ok), not_found]),
            Err(TestingError::FileNotFound)
        );
    }
    for state in [
        ObjectState::Uploading,
        ObjectState::Blocked,
        ObjectState::Failed,
        ObjectState::Removed,
    ] {
        assert_eq!(
            check_evidence_files("per_a", "tsk_1", &[Some(file(state))]),
            Err(TestingError::FileNotAvailable)
        );
    }
    let big = EvidenceFile {
        size: MAX_FILE_BYTES / 2 + 1,
        ..ok
    };
    assert_eq!(
        check_evidence_files("per_a", "tsk_1", &[Some(big), Some(big)]),
        Err(TestingError::FilesFull)
    );
    assert_eq!(
        check_evidence_files(
            "per_a",
            "tsk_1",
            &[Some(EvidenceFile {
                size: MAX_FILE_BYTES,
                ..ok
            })]
        ),
        Ok(())
    );
}

#[test]
fn a_reporter_holds_at_most_five_evidence_files_and_100_mb_for_a_task_before_filing() {
    assert_eq!(check_evidence_room(0, 0, MAX_FILE_BYTES), Ok(()));
    assert_eq!(check_evidence_room(MAX_FILES - 1, 0, 1), Ok(()));
    assert_eq!(
        check_evidence_room(MAX_FILES, 0, 1),
        Err(TestingError::FilesFull)
    );
    assert_eq!(
        check_evidence_room(1, MAX_FILE_BYTES - 1, 2),
        Err(TestingError::FilesFull)
    );
    assert_eq!(check_evidence_room(1, MAX_FILE_BYTES - 2, 2), Ok(()));
}

#[test]
fn an_unbound_evidence_file_goes_at_once_on_a_canceled_task_or_lost_access_and_otherwise_after_a_week(
) {
    use podster_core::files::ObjectState;
    let now = 1_000_000;
    assert_eq!(
        unbound_evidence_due(ObjectState::Ready, false, 10, false, true, now),
        Some(10 + UNBOUND_FILE_RETENTION_MS)
    );
    assert_eq!(
        unbound_evidence_due(ObjectState::Scanning, false, 10, true, true, now),
        Some(now)
    );
    assert_eq!(
        unbound_evidence_due(ObjectState::Blocked, false, 10, false, false, now),
        Some(now)
    );
    assert_eq!(
        unbound_evidence_due(ObjectState::Ready, true, 10, true, false, now),
        None
    );
    assert_eq!(
        unbound_evidence_due(ObjectState::Removed, false, 10, true, false, now),
        None
    );
    assert_eq!(
        unbound_evidence_due(ObjectState::Uploading, false, 10, true, false, now),
        None
    );
}
